// UI/TUI/src/lib/open-external.ts
/**
 * 用平台默认处理程序打开 URL、文件和文件夹，与 TUI 进程完全分离（即发即弃：
 * 无 stdio 管道、不等待、子进程 unref，使 TUI 无需等待处理程序即可退出）。
 *
 * 各平台的启动策略：
 * - Windows 文件/URL：`start` 是 cmd.exe 内建命令，因此一切经由
 *   `$comspec /d /s /c start "" "<target>"`，使用内嵌的 cross-spawn 引号
 *   （shellQuote.ts）并带 windowsVerbatimArguments——与 externalEditor.ts
 *   对 .cmd 垫片所用的协议相同。
 * - Windows 目录：`powershell (New-Object -ComObject
 *   Shell.Application).Open('<dir>')`。资源管理器的单实例转发在许多系统上
 *   会静默吞掉“打开文件夹”请求（现场诊断：`start`、原始 explorer 和
 *   `/select,` 全部失效，而 COM API 可用），因此文件夹完全绕过
 *   ShellExecute。这个 powershell 子进程绝不能以 detached 方式 spawn：
 *   libuv 将 `detached: true` 映射为 DETACHED_PROCESS（无控制台的进程），
 *   在该状态下 Shell.Application 的 Open 调用会静默什么都不做（经 spawn
 *   矩阵现场诊断：detached+hide 失效，仅 hide 可用）——单独使用
 *   `windowsHide`（CREATE_NO_WINDOW）既不可见又能工作。
 * - macOS：`open`（reveal 加 `-R`）。
 * - Linux/其他：`xdg-open`，除非某个本地文件解析出的处理程序为
 *   `Terminal=true`（例如 `vim.desktop`）。通用 `xdg-open` 路径直接执行
 *   `Exec=` 而没有终端包装，此类应用会继承 TUI 的非 tty stdio 并立即退出。
 *   对这些目标，默认条目通过 `xdg-mime` 解析，展开其 Exec，并在终端内
 *   spawn 该命令（desktopEntry.ts / terminalLaunch.ts）。工具缺失、不支持的
 *   Exec 或终端启动错误会回退到 `xdg-open`。非空的 `Path=` 超出本包装器
 *   范围，仍交给系统启动器；对这些条目，通用 xdg-open 仍可能缺少 tty 并
 *   忽略工作目录。
 */
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname } from 'node:path';

import type { DesktopEntry } from './desktop-entry';
import { expandExec, findDesktopEntry, parseDesktopEntry } from './desktop-entry';
import { execFileNoThrow } from './exec-file-no-throw';
import { logError } from './log';
import { cmdEscapeArgument } from './shell-quote';
import { buildTerminalSpawn, isExecutableOnPath, resolveTerminal } from './terminal-launch';

/**
 * 派生一个即发即忘的子进程：无 stdio 管道、不等待、unref，使 TUI 无需等待
 * 处理程序即可退出。在 Windows 上 `detach` 控制 DETACHED_PROCESS 标志——
 * 对 Shell.Application COM 通道必须保持 false（无控制台的 PowerShell 会吞掉
 * Open 调用；见 buildWin32OpenSpawn）。失败只记录日志，从不抛出——
 * 无法打开的目标（缺少处理程序、沙箱桌面）不得干扰 TUI。
 * `onError` 让调用方降级（例如 reveal → 打开父文件夹）。
 */
function spawnDetached(
  file: string,
  args: readonly string[],
  opts: { verbatim?: boolean; detach?: boolean; onError?: () => void } = {},
): void {
  const { verbatim = false, detach = true, onError } = opts;
  try {
    const child = spawn(file, [...args], {
      stdio: 'ignore',
      detached: detach,
      windowsHide: true,
      windowsVerbatimArguments: verbatim,
    });
    child.on('error', (error) => {
      logError(error);
      onError?.();
    });
    child.unref();
  } catch (error) {
    logError(error);
    onError?.();
  }
}

/**
 * 通过 cmd.exe 调用 Windows `start`：`start "" "<target>"`（带引号的
 * 空标题是必需的——否则 start 会把带引号的目标当作
 * 窗口标题）。导出供测试：组装过程是纯函数。
 */
function buildWin32StartSpawn(target: string): {
  file: string;
  args: string[];
  verbatim: true;
  detach: true;
} {
  const line = ['start', cmdEscapeArgument(''), cmdEscapeArgument(target)].join(' ');
  return {
    file: process.env.ComSpec || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${line}"`],
    verbatim: true,
    detach: true,
  };
}

/** `target` 在磁盘上是否作为目录存在（决定打开
 *  通道：文件夹绕过 ShellExecute 动词，改走
 *  Shell.Application COM API）。永不抛出。 */
function isDirectory(target: string): boolean {
  try {
    return statSync(target).isDirectory();
  } catch {
    return false;
  }
}

/**
 * 用于打开 `target` 的 Windows spawn 描述符（纯函数、可测试）：
 * 目录走 `powershell (New-Object -ComObject
 * Shell.Application).Open('<dir>')`，其余（文件、URL）走
 * `start`。Explorer 的单实例转发在许多系统上会静默吞掉
 * “打开文件夹”请求（现场诊断：`start`、
 * 裸 explorer 和 `/select,` 全部失效，而 COM API 正常），因此
 * COM 通道是可靠的文件夹打开方式；路径中的单引号
 * 为 PowerShell 字面量做双写转义。COM 描述符还带有
 * `detach: false`——DETACHED_PROCESS（无控制台）的 PowerShell 会静默
 * 丢弃 Shell.Application 的 Open 调用，因此该通道仅在
 * 单独使用 `windowsHide`（CREATE_NO_WINDOW）时有效（现场诊断的 spawn 矩阵：
 * detached+hide → 失效，仅 hide → 有效；start 在 detached 下仍有效）。
 */
function buildWin32OpenSpawn(target: string): {
  file: string;
  args: string[];
  verbatim: boolean;
  detach: boolean;
} {
  if (isDirectory(target)) {
    const literal = target.replace(/'/g, "''");
    return {
      file: 'powershell.exe',
      args: [
        '-NoProfile',
        '-Command',
        `(New-Object -ComObject Shell.Application).Open('${literal}')`,
      ],
      verbatim: false,
      detach: false,
    };
  }
  return buildWin32StartSpawn(target);
}

const URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/** Linux 目标是 URL 而非本地路径。 */
function isUrlTarget(target: string): boolean {
  return URL_SCHEME.test(target) || /^mailto:/i.test(target);
}

/** 一次有界的 `xdg-mime query` 调用；失败/空输出时为 undefined。 */
async function queryXdgMime(
  kind: 'filetype' | 'default',
  value: string,
): Promise<string | undefined> {
  const result = await execFileNoThrow('xdg-mime', ['query', kind, value], { timeout: 800 });
  if (result.code !== 0) return undefined;
  const line = result.stdout.trim().split(/\r?\n/, 1)[0]?.trim();
  return line === undefined || line === '' ? undefined : line;
}

/**
 * 解析本地文件的默认处理程序，并在其为 `Terminal=true` 时
 * 构建终端包裹的 spawn 描述符。导出供回归
 * 脚本使用；`undefined` 表示“继续使用 xdg-open”。
 */
async function resolveLinuxFileOpen(
  target: string,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ file: string; args: string[] } | undefined> {
  if (target === '' || isUrlTarget(target) || isDirectory(target)) return undefined;
  const mime = await queryXdgMime('filetype', target);
  if (mime === undefined) return undefined;
  const id = await queryXdgMime('default', mime);
  if (id === undefined) return undefined;
  const path = findDesktopEntry(id, env);
  if (path === undefined) return undefined;
  let entry: DesktopEntry | undefined;
  try {
    entry = parseDesktopEntry(readFileSync(path, 'utf8'), id, path);
  } catch {
    return undefined;
  }
  if (entry === undefined || entry.hidden || !entry.terminal) return undefined;
  // Path= 在此包装器的范围之外。保留系统启动器的
  // 现有行为，而不是替换为 TUI 的工作目录。
  if (entry.workingDirectory !== undefined) return undefined;
  if (entry.tryExec !== undefined && !isExecutableOnPath(entry.tryExec, env)) {
    logError(
      `moss-tui: ${entry.id} is Terminal=true but TryExec "${entry.tryExec}" is not available; falling back to xdg-open`,
    );
    return undefined;
  }
  const argv = expandExec(entry.exec, target, entry);
  if (argv === undefined) {
    logError(
      `moss-tui: ${entry.id} is Terminal=true but its Exec line is unsupported; falling back to xdg-open`,
    );
    return undefined;
  }
  const terminal = resolveTerminal(env);
  if (terminal === undefined) {
    logError(
      `moss-tui: ${entry.id} is Terminal=true but no terminal emulator was found; falling back to xdg-open`,
    );
    return undefined;
  }
  return buildTerminalSpawn(terminal, argv);
}

/** 使用平台默认处理器打开 URL、文件或目录。 */
export function openExternal(target: string): void {
  if (target === '') return;
  if (process.platform === 'win32') {
    const cmd = buildWin32OpenSpawn(target);
    // 如果主通道甚至无法启动（例如在……上缺少 PowerShell
    // 特殊系统），回退到 `start`——在健康的机器上可靠。
    spawnDetached(cmd.file, cmd.args, {
      verbatim: cmd.verbatim,
      detach: cmd.detach,
      onError: () => {
        if (cmd.file !== (process.env.ComSpec || 'cmd.exe')) {
          const fb = buildWin32StartSpawn(target);
          spawnDetached(fb.file, fb.args, { verbatim: fb.verbatim });
        }
      },
    });
  } else if (process.platform === 'darwin') {
    spawnDetached('open', [target]);
  } else if (isDirectory(target) || isUrlTarget(target)) {
    spawnDetached('xdg-open', [target]);
  } else {
    void resolveLinuxFileOpen(target).then(
      (spec) => {
        if (spec === undefined) spawnDetached('xdg-open', [target]);
        else
          spawnDetached(spec.file, spec.args, {
            onError: () => spawnDetached('xdg-open', [target]),
          });
      },
      (error) => {
        logError(error);
        spawnDetached('xdg-open', [target]);
      },
    );
  }
}

/** 用关联应用打开文件（对文件调用 openExternal）。 */
export function openFile(path: string): void {
  openExternal(path);
}

/**
 * 在平台文件管理器中打开包含 `filePath` 的文件夹。
 *
 * Windows 和 Linux 通过 openExternal 打开父目录——
 * Windows 通过 Shell.Application COM 通道路由文件夹（参见
 * buildWin32OpenSpawn）。macOS 使用 `open -R` 选中该文件，文件不存在时
 * 降级为打开其文件夹。当文件及其父目录都不存在时
 * 为空操作（过期/幻觉路径不得弹出错误对话框）。
 */
export function revealInFileManager(filePath: string): void {
  if (filePath === '') return;
  const dir = dirname(filePath);
  if (process.platform === 'darwin') {
    if (existsSync(filePath)) {
      spawnDetached('open', ['-R', filePath], {
        onError: () => {
          if (existsSync(dir)) openExternal(dir);
        },
      });
      return;
    }
    if (existsSync(dir)) openExternal(dir);
    return;
  }
  if (existsSync(dir)) openExternal(dir);
}
