// UI/TUI/src/lib/external-editor.ts
/**
 * 提示词输入的外部编辑器往返（issue #123）：Ctrl+G 将当前草稿转储到临时
 * 文件，把终端交给 `$VISUAL` / `$EDITOR`（nvim、vim、nano、`code --wait`……），
 * 并返回保存的文本供输入采纳。
 *
 * 终端交接复用 Ink 核心的编辑器交接对——`enterAlternateScreen()` 暂停渲染、
 * 挂起 raw 模式 stdin，并关闭非 CSI-u 编辑器（nano）无法承受的扩展按键
 * 上报；`exitAlternateScreen()` 重新进入备用屏幕（vim 的 rmcup 在退出时
 * 弹回主屏幕）、重绘并恢复 stdin。见 ink.tsx。保存的文件在 stdin 恢复之前
 * 读回：更早恢复会让恰好在编辑器退出时键入的按键与提示词的 `setValue`
 * 竞争并被覆盖。只要尝试过交接就会尝试恢复（即使进入部分失败也仍会执行
 * 一次退出），且恢复失败从不覆盖最终结果。
 *
 * 编辑器解析顺序仿照 readline 的 edit-and-execute-command：
 * `$VISUAL` → `$EDITOR`。刻意没有回退编辑器：未解析到编辑器时报告
 * `unavailable`，UI 请用户设置 `$VISUAL` 或 `$EDITOR`（把用户丢进未配置的
 * `vi` 对不知道怎么退出的人来说是个陷阱）。该变量可以携带参数
 * （`EDITOR="code --wait"`），因此 spawn 前会以引号感知方式拆分命令行。
 *
 * Windows 启动：libuv 会把裸名称解析为 PATH 上的 `.exe`，但不会执行
 * `.cmd`/`.bat` 垫片（PATH 上 VS Code 的 `code` 是 `code.cmd`），而带参数
 * 的 `spawn(..., {shell: true})` 在 Node 24+ 会触发 DEP0190。因此裸命令
 * 预先按 PATH/PATHEXT 解析，垫片脚本走显式的 `$comspec /d /s /c`，其载荷
 * 用 cross-spawn 引号协议（内置于 shellQuote.ts）构造，并以
 * `windowsVerbatimArguments: true` 传入——没有 verbatim，libuv 会对已经
 * 加引号的载荷再次加引号，破坏含空格的路径（标准 VS Code 安装路径就含
 * 空格）。
 */

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, win32 } from 'node:path';

import { instances } from '../ink/instances';
import { splitCommandLine } from './command-line';
import { cmdEscapeArgument, cmdEscapeCommand } from './shell-quote';

/**
 * 一次编辑器往返的结果；调用方将其映射为 UI 反馈：
 * - `edited`：保存的内容与草稿不同——采用 `text`
 * - `unchanged`：文件与草稿匹配（除换行惯例差异外），或编辑器以非零退出
 *   （`:cq` 中止语义）——保留草稿
 * - `unavailable`：无法解析出编辑器（`$VISUAL` 和 `$EDITOR` 都未设置）
 * - `failed`：编辑器进程或临时文件往返出错
 *   （`message` 指明失败的命令或携带 fs 错误）
 */
type EditorOutcome =
  | { kind: 'edited'; text: string }
  | { kind: 'unchanged' }
  | { kind: 'unavailable' }
  | { kind: 'failed'; message: string };

/** `$EDITOR` 风格的命令行拆分（与终端启动器共享）。 */
export { splitCommandLine as splitEditorCommand } from './command-line';

/**
 * 从环境变量解析编辑器 argv。`$VISUAL` 优先于
 * `$EDITOR`（readline 约定）；两者都未设置时没有回退
 * 编辑器——返回 undefined，调用方报告 `unavailable`。
 */
function resolveEditorCommand(env: NodeJS.ProcessEnv = process.env): string[] | undefined {
  const raw = (env.VISUAL ?? '').trim() || (env.EDITOR ?? '').trim();
  if (raw !== '') {
    const args = splitCommandLine(raw);
    return args.length > 0 ? args : undefined;
  }
  return undefined;
}

/**
 * Windows shim 解析：像 `code` 这样的裸命令通常以 `code.cmd` 存在于 PATH 上，
 * 而 libuv 拒绝直接执行它。使用 PATHEXT 遍历 PATH（Windows 上不区分大小写；
 * 为在区分大小写的文件系统上测试会尝试两种大小写），并报告解析出的文件
 * 是否需要 cmd.exe 来运行。带显式扩展名的命令按原样使用；无法解析的名称
 * 回退到裸命令（spawn 随后解析 `.exe`，或失败进入 `failed` 结果）。
 */
function resolveWindowsShim(
  command: string,
  env: NodeJS.ProcessEnv = process.env,
): { command: string; viaCmd: boolean } {
  if (/\.[a-z0-9]+$/i.test(command)) {
    return { command, viaCmd: /\.(cmd|bat)$/i.test(command) };
  }
  const extensions = (env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD')
    .split(';')
    .map((ext) => ext.trim())
    .filter((ext) => ext !== '');
  const pathValue = env.PATH ?? env.Path ?? env.path ?? '';
  for (const dir of pathValue.split(delimiter)) {
    if (dir === '') continue;
    for (const ext of extensions) {
      for (const casing of [ext, ext.toLowerCase()]) {
        const candidate = join(dir, command + casing);
        if (existsSync(candidate)) {
          return { command: candidate, viaCmd: /\.(cmd|bat)$/i.test(candidate) };
        }
      }
    }
  }
  return { command, viaCmd: false };
}

/** npm 生成的 node shim 会重新调用 node，再次解析该行。 */
const CMD_SHIM_RE = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i;

/**
 * 为 `.cmd`/`.bat` 编辑器构建 `comspec /d /s /c` spawn 描述符，
 * 遵循 cross-spawn 协议：先规范化命令
 * （像 `C:/Program Files/.../code.cmd` 这样显式的正斜杠路径必须
 * 变为反斜杠形式——即 cross-spawn 的 path.normalize 步骤，缺少它
 * Windows 可能 ENOENT），然后转义命令与参数、拼接，
 * 并用一对引号包裹（`/s` 会恰好剥掉这对引号），再带上
 * `windowsVerbatimArguments` 传入，使 libuv 不会重新加引号。
 * 为测试而导出——该组装过程是纯函数。
 */
function buildCmdExeSpawn(
  command: string,
  args: readonly string[],
  env: NodeJS.ProcessEnv = process.env,
): { file: string; args: string[]; verbatim: true } {
  const normalized = win32.normalize(command);
  const line = [
    cmdEscapeCommand(normalized),
    ...args.map((arg) => cmdEscapeArgument(arg, CMD_SHIM_RE.test(normalized))),
  ].join(' ');
  return {
    // 用 `||` 而非 `??`：存在但为空的 ComSpec 也必须回退
    // （cross-spawn 语义）；启动空文件名会直接失败。
    file: env.comspec || 'cmd.exe',
    args: ['/d', '/s', '/c', `"${line}"`],
    verbatim: true,
  };
}

/**
 * 在附加终端的情况下运行编辑器直至结束；解析为退出码，进程无法启动时
 * 为 -1——包括同步的 spawn 失败（例如空命令字符串），否则该失败会让
 * promise 被拒绝并跳过所有清理步骤。
 */
function runEditor(argv: readonly string[], file: string): Promise<number> {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (code: number): void => {
      if (settled) return;
      settled = true;
      resolve(code);
    };
    let child;
    try {
      if (process.platform === 'win32') {
        const shim = resolveWindowsShim(argv[0]!);
        if (shim.viaCmd) {
          const cmd = buildCmdExeSpawn(shim.command, [...argv.slice(1), file]);
          child = spawn(cmd.file, cmd.args, {
            stdio: 'inherit',
            windowsVerbatimArguments: cmd.verbatim,
          });
        } else {
          child = spawn(shim.command, [...argv.slice(1), file], { stdio: 'inherit' });
        }
      } else {
        child = spawn(argv[0]!, [...argv.slice(1), file], { stdio: 'inherit' });
      }
    } catch {
      finish(-1);
      return;
    }
    child.once('error', () => finish(-1));
    child.once('close', (code) => finish(code ?? 1));
  });
}

/** `failed` 结果的错误文本，可用时为 err.message。 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 在用户编辑器中编辑 `draft` 并报告发生了什么。从不抛出：
 * 每个文件系统、spawn 或终端恢复失败都映射为 `failed` 结果
 * （或在 finally 中被吞掉），使 UI 发出通知而不是
 * 因未处理的拒绝而崩溃。
 *
 * Ink 实例延迟查找（与 Chat 的 Ctrl+L 重绘相同模式），
 * 使该工具在测试和非 TTY 环境中仍可用：没有活动实例时
 * 跳过交接转义序列，编辑器直接继承 stdio。
 *
 * 换行处理：将保存的文件与草稿比较时，*双方*都规范化 CRLF，
 * 因此仅转换行尾的编辑器（或已经携带 `\r\n` 的草稿）绝不会算作编辑。
 * 否则，当规范化后的草稿不以换行结尾时，剥掉*一个*尾部换行——
 * 那是编辑器保存时追加的终止换行，而非用户内容。
 * 用户实际添加的（或草稿中已有的，例如来自 Shift+Enter）尾部空行
 * 原样保留。
 */
export async function editInExternalEditor(draft: string): Promise<EditorOutcome> {
  const argv = resolveEditorCommand();
  if (argv === undefined) return { kind: 'unavailable' };

  const ink =
    instances.get(process.stdout) ??
    // 测试框架渲染到假的 stdout 上——回退到进程的
    // 单一活动实例，以便交接路径在那里保持可测试。
    (instances.size === 1 ? [...instances.values()][0] : undefined);
  let handed = false;
  let dir: string | undefined;
  try {
    dir = await mkdtemp(join(tmpdir(), 'moss-tui-prompt-'));
    // .md，使支持 markdown 的编辑器像聊天消息一样高亮草稿。
    const file = join(dir, 'input.md');
    await writeFile(file, draft, 'utf8');

    // 在进入之前将交接标记为已尝试：如果 enter 在……后失败
    // 挂起 stdin，finally 仍必须执行恢复过程。
    handed = ink !== undefined;
    ink?.enterAlternateScreen();
    const code = await runEditor(argv, file);
    // 在 finally 恢复 stdin 之前读回——键入的按键
    // 编辑器退出的时刻绝不能与提示采纳结果发生竞争。
    const saved = await readFile(file, 'utf8').catch(() => null);

    if (code === -1) return { kind: 'failed', message: argv[0]! };
    if (code !== 0 || saved === null) return { kind: 'unchanged' };
    const normalized = saved.replace(/\r\n/g, '\n');
    const draftNormalized = draft.replace(/\r\n/g, '\n');
    if (normalized === draftNormalized) return { kind: 'unchanged' };
    const text =
      !draftNormalized.endsWith('\n') && normalized.endsWith('\n')
        ? normalized.slice(0, -1)
        : normalized;
    return text === draftNormalized ? { kind: 'unchanged' } : { kind: 'edited', text };
  } catch (error) {
    return { kind: 'failed', message: errorMessage(error) };
  } finally {
    // 清理在恢复之前运行：当 finally 结束时，stdin 必须
    // 回到完全稳定的状态。两个步骤都是尽力而为——一个
    // 此处失败绝不覆盖上面产生的结果。
    if (dir !== undefined) {
      await rm(dir, { recursive: true, force: true }).catch(() => {});
    }
    if (handed) {
      try {
        ink?.exitAlternateScreen();
      } catch {
        // A stuck alt screen is visible to the user; a rejection on top of
        // a valid outcome is strictly worse — swallow and keep the outcome.
      }
    }
  }
}
