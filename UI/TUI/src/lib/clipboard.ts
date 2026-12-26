// UI/TUI/src/lib/clipboard.ts
/**
 * 面向 Ctrl+V 粘贴的跨平台剪贴板访问。TUI 运行在 raw 模式下，因此终端
 * 从不为 Ctrl+V 执行自己的粘贴——按键到达应用，剪贴板在此按平台读取：
 *
 * - **Windows**：PowerShell `Get-Clipboard`（零依赖）。文件拖放（资源管理器
 *   复制）以 FileDropList 返回，原始图像（截图）通过 System.Drawing 保存
 *   为 PNG，其余内容作为文本。
 * - **macOS**：一次 JXA `osascript` 直接从 NSPasteboard 读取文件和
 *   PNG/TIFF 图像；`pbpaste` 仍是文本回退。
 * - **Linux/其他**：按会话顺序依次尝试粘贴工具 `wl-paste`（Wayland）、
 *   `xclip`（X11）和 `xsel`（X11，仅文本），直到某个能连上——已安装但
 *   会话不可达的工具（过期的 WAYLAND_DISPLAY/DISPLAY）会落到下一个候选。
 *   `text/uri-list` 提供项变为文件路径，`image/*` 提供项导出到临时文件并
 *   插入其路径。以 `image/bmp` 提供的 Windows 位图复制（WSLg）会先转换为
 *   PNG。
 * - **WSL**：当 Linux 工具找不到可用内容时，由 `powershell.exe` 读取
 *   Windows 剪贴板（资源管理器文件 → `wslpath`，位图 → 经 stdout 输出
 *   PNG，否则文本）。
 *
 * 优先级始终是 文件 → 图像 → 文本（截图复制只提供图像；文件管理器复制提供
 * 文件列表；其余都落到文本）。导出的图像进入 OS 临时目录下每进程私有的
 * 目录（mkdtemp，模式 0700），并以模式 0600 创建——剪贴板截图常含敏感
 * 内容，在共享的 /tmp 中绝不可被全局可读。该目录存活至 OS 清理临时文件；
 * 文件由提示词以路径引用，因此必须比读取本身活得更久。当目录无法创建
 * （TMPDIR 错误、权限不足）时，图像提供项降级到文本分支而非读取失败——
 * 且该失败不会被缓存，下次粘贴会重试。
 *
 * 文本在 PowerShell 侧做 base64 编码，使面向行的 stdout 解析能承受多行
 * 剪贴板内容（原始写入会把每一行放到各自输出行上，只保留第一行）；CJK
 * 能存活是因为 base64 是纯 ASCII。Linux/macOS 工具向 stdout 写原始
 * UTF-8，由 Node 直接解码。
 */

import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, rmSync, statSync } from 'node:fs';
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { bmpToPng } from './bmp';
import { execFileNoThrow } from './exec-file-no-throw';
import { imagePathMediaType } from './pasted-image-path';

/** 每次剪贴板辅助程序调用的超时时间（毫秒）。 */
const CLIPBOARD_TIMEOUT = 3000;

/**
 * {@link readClipboard} 读取的剪贴板内容：文件管理器复制文件时为
 * 文件路径，剪贴板保存原始图片（截图）时为导出的临时文件路径，
 * 否则为纯文本。
 */
type ClipboardContent =
  | { kind: 'files'; paths: string[] }
  | { kind: 'image'; path: string }
  | { kind: 'text'; text: string };

/**
 * {@link readClipboard} 的结果：剪贴板 {@link ClipboardContent}，
 * 当剪贴板中没有可用内容（为空或读取失败）时为 `null`，
 * 当完全无法触达任何剪贴板后端时为 `{ kind: 'unavailable' }`
 * （Linux/Unix 未安装 wl-paste/xclip/xsel，或已安装的后端都无法连接到
 * 活动会话）。`wsl` 标记 WSL 变体，其中
 * Windows 侧的 PowerShell 回退同样无法触达。
 */
export type ClipboardRead = ClipboardContent | { kind: 'unavailable'; wsl?: boolean } | null;

/**
 * 将 `text/uri-list` 剪贴板内容解析为本地文件路径。各行
 * 按真实 URL 解析：注释行（`#…`）、非 `file:` URI 以及远程
 * authority（`file://server/share`——网络共享绝不能静默
 * 变成本地 `/share` 路径）都会被跳过；只接受空 authority 或
 * `localhost`。百分号转义通过 fileURLToPath 解码，
 * 单斜杠形式 `file:/path` 也可用，查询/片段部分绝不
 * 泄漏到文件名中。转义格式错误的条目保留其
 * 未解码路径而不是被丢弃。GNOME/KDE 的
 * `x-special/gnome-copied-files` 的第一行（`copy`/`cut`）不是 URL，
 * 会被同一过滤器跳过，因此该格式可以原样传入。
 * @param uriList - 原始 `text/uri-list` 负载（CRLF 或 LF 分隔）。
 * @returns 解码后的本地路径，按提供顺序。
 */
function parseUriList(uriList: string): string[] {
  const paths: string[] = [];
  for (const raw of uriList.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    let url: URL;
    try {
      url = new URL(line);
    } catch {
      continue;
    }
    if (url.protocol !== 'file:') continue;
    const host = url.hostname.toLowerCase();
    if (host !== '' && host !== 'localhost') continue;
    try {
      paths.push(fileURLToPath(url));
    } catch {
      // POSIX 文件 URI 没有盘符，因此 fileURLToPath() 会拒绝它
      // 当此纯解析器在 Windows 上被使用时。解码该路径名
      // 我们自己处理，同时保留已编码的分隔符和格式错误的转义。
      try {
        if (/%(?:2f|5c)/iu.test(url.pathname)) throw new URIError('encoded path separator');
        paths.push(decodeURIComponent(url.pathname));
      } catch {
        paths.push(url.pathname);
      }
    }
  }
  return paths;
}

/**
 * 从提供的剪贴板目标列表中选择要捕获的图像 MIME 类型：
 * 提供 `image/png` 时选它（截图是无损 PNG），否则
 * 选第一个 `image/*`。
 * @param targets - 剪贴板所有者公布的 MIME 类型。
 * @returns 选中的 MIME 类型；未提供任何图像时为 null。
 */
function pickImageMime(targets: readonly string[]): string | null {
  const images = targets.map((t) => t.trim()).filter((t) => /^image\//i.test(t));
  if (images.length === 0) return null;
  return images.find((t) => t.toLowerCase() === 'image/png') ?? images[0];
}

/** 按优先级排列的文本 MIME 类型（UTF-8 变体优先）。 */
const TEXT_MIME_PRIORITY = [
  'text/plain;charset=utf-8',
  'utf8_string',
  'text/plain',
  'text',
  'string',
] as const;

/**
 * 从提供的剪贴板目标列表中选择要读取的文本 MIME 类型：
 * {@link TEXT_MIME_PRIORITY} 的第一个匹配项，否则选择其他
 * `text/*` 提供项，但排除 `text/uri-list`（已由文件
 * 分支消费——回退到它会将原始 URI 作为文本插入）。
 * @param targets - 剪贴板所有者声明的 MIME 类型。
 * @returns 选中的 MIME 类型；未提供文本时返回 null。
 */
function pickTextMime(targets: readonly string[]): string | null {
  const lowered = targets.map((t) => t.trim().toLowerCase()).filter(Boolean);
  for (const want of TEXT_MIME_PRIORITY) {
    if (lowered.includes(want)) {
      return targets[lowered.indexOf(want)].trim();
    }
  }
  const anyText = targets.find((t) => {
    const mime = t.trim().toLowerCase();
    return /^text\//.test(mime) && mime !== 'text/uri-list';
  });
  return anyText ? anyText.trim() : null;
}

/** 每种图像 MIME 类型对应导出临时文件的文件扩展名。 */
const IMAGE_EXTENSIONS: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/gif': '.gif',
  'image/webp': '.webp',
  'image/bmp': '.bmp',
  'image/x-bmp': '.bmp',
  'image/x-ms-bmp': '.bmp',
  'image/vnd.microsoft.bitmap': '.bmp',
  'image/tiff': '.tiff',
  'image/svg+xml': '.svg',
};

/** 位图复制到达时可能使用的所有 MIME 拼写——Windows、WSLg 和 X11
 *  所有者对此意见不一，它们全部进入无依赖的
 *  转换器，因此粘贴不依赖哪种拼写胜出。 */
const BMP_MEDIA_TYPES = /^image\/(?:x-ms-|x-|vnd\.microsoft\.)?bmp$/iu;

// 用于导出剪贴板图像的每进程私有目录，创建
// 在首次图像粘贴时惰性创建。mkdtemp 保证一个全新的、
// 名称不可预测的目录；0700 模式让其他本地用户无法
// 截图包含的任何内容。只有成功才被缓存——失败的
// 创建（错误的 TMPDIR、权限）绝不能禁用图像粘贴，对
// 进程的其余部分，且从不拒绝：调用方降级到它们的
// 改为文本分支。
let imageDir: string | undefined;

/**
 * 延迟创建（每个进程一次）并返回存放导出的剪贴板图像的私有目录。
 * @returns 位于操作系统临时目录内、权限为 0700 的目录的绝对路径；
 *   本次无法创建时返回 null（不缓存——下次粘贴会重试）。
 */
async function ensureImageDir(): Promise<string | null> {
  if (imageDir !== undefined) return imageDir;
  let dir: string;
  try {
    dir = await mkdtemp(join(tmpdir(), 'moss-tui-paste-'));
  } catch {
    return null;
  }
  try {
    // mkdtemp(3) 已经创建 0700；在平台的……处强制执行
    // 临时目录继承可能放宽它。Windows ACL 忽略 mode——
    // 那里 %TEMP% 是按用户的，因此 chmod 是尽力而为。
    await chmod(dir, 0o700);
  } catch {
    // Best-effort hardening only.
  }
  imageDir = dir;
  return dir;
}

/** 使导出图像名称唯一的每进程计数器。 */
let imageCounter = 0;

/**
 * 在私有图像目录（首次使用时创建）内为导出的剪贴板图像
 * 构建唯一路径。
 * @param mime - 正在导出的图像 MIME 类型。
 * @returns 用于导出的绝对且尚不存在的路径；当私有目录不可用时
 *   返回 null（见 {@link ensureImageDir}）。
 */
async function imageTempPath(mime: string): Promise<string | null> {
  const dir = await ensureImageDir();
  if (dir === null) return null;
  const ext =
    IMAGE_EXTENSIONS[mime.toLowerCase()] ??
    `.${
      mime
        .split('/')[1]
        ?.replace(/[^a-z0-9]/gi, '')
        .toLowerCase() || 'img'
    }`;
  imageCounter += 1;
  return join(dir, `paste-${imageCounter}${ext}`);
}

/**
 * 运行命令并将 stdout 捕获为原始 Buffer（二进制安全，不同于
 * 会按字符串解码的 {@link execFileNoThrow}）。从不 reject：spawn
 * 失败、非零退出和超时都会以部分缓冲区和
 * 非零/null 代码 resolve。
 * @param file - 要 spawn 的可执行文件。
 * @param args - 命令行参数。
 * @param timeout - 终止期限（毫秒）。
 * @returns 退出代码和捕获的 stdout 字节。
 */
function spawnForBuffer(
  file: string,
  args: readonly string[],
  timeout = CLIPBOARD_TIMEOUT,
): Promise<{ code: number | null; stdout: Buffer }> {
  return new Promise((resolve) => {
    const child = spawn(file, [...args], { timeout });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.stderr.resume(); // 已满的 stderr 管道绝不能阻塞子进程。
    // Node 的 spawn 超时只发送 SIGTERM；不配合的辅助进程可能
    // 否则会使粘贴 Promise 永远挂起。
    const hardKill = setTimeout(() => child.kill('SIGKILL'), timeout + 1000);
    child.on('error', () => {
      clearTimeout(hardKill);
      resolve({ code: 1, stdout: Buffer.concat(chunks) });
    });
    child.on('close', (code) => {
      clearTimeout(hardKill);
      resolve({ code, stdout: Buffer.concat(chunks) });
    });
    child.stdin.end();
  });
}

/**
 * 通过 Linux 粘贴工具将提供的剪贴板图像捕获到
 * 私有图像目录。文件以独占方式创建（`wx`，模式 0600）——
 * 绝不跟随已存在的路径。
 * @param tool - 用于读取的粘贴工具。
 * @param mime - 要请求的图像 MIME 类型。
 * @returns 写入的临时路径；捕获失败时为 null。
 */
async function captureLinuxImage(tool: 'wl-paste' | 'xclip', mime: string): Promise<string | null> {
  const args =
    tool === 'wl-paste' ? ['--type', mime] : ['-selection', 'clipboard', '-o', '-t', mime];
  const result = await spawnForBuffer(tool, args);
  if (result.code !== 0 || result.stdout.length === 0) return null;
  // 位图复制（Windows/WSLg 所有者或 X11 所有者）会以以下之一到达
  // 位图拼写，附件配置均不接受：
  // 转换为 PNG，转换无法进行时保留位图字节。
  const png = BMP_MEDIA_TYPES.test(mime) ? await bmpToPng(result.stdout) : null;
  return writeImageExport(png === null ? mime : 'image/png', png ?? result.stdout);
}

/**
 * 将导出的图像字节以独占方式（`wx`，模式 0600）写入私有图像目录中的
 * 新路径。
 * @param mime - 决定文件扩展名的 MIME 类型。
 * @param bytes - 图像字节。
 * @returns 写入的路径；目录创建或写入失败时返回 null。
 */
async function writeImageExport(mime: string, bytes: Buffer): Promise<string | null> {
  const path = await imageTempPath(mime);
  if (path === null) return null;
  try {
    await writeFile(path, bytes, { flag: 'wx', mode: 0o600 });
  } catch {
    return null;
  }
  return path;
}

/** 按探测顺序排列的 Linux 粘贴工具，最佳会话匹配优先。 */
type LinuxPasteTool = 'wl-paste' | 'xclip' | 'xsel';

// Linux 粘贴工具缓存：undefined = 尚未确定，null = 没有
// 上次探测时已安装/可连接。只有成功列出过
// 剪贴板（或通过报告为空证明了其会话）的工具才会被缓存；
// 连接失败的工具会被淘汰，以便下次读取重新探测。
let linuxPaste: LinuxPasteTool | null | undefined;

/**
 * 按会话类型排列 Linux 粘贴候选工具：Wayland 优先 wl-paste，
 * X11 优先 xclip/xsel；另一侧的工具保留作为回退，因为存在混合环境
 * （仅 XWayland 的应用、转发会话）。
 * @returns 候选工具，最可能可用的排在最前。
 */
function linuxCandidateOrder(): LinuxPasteTool[] {
  const wayland = Boolean(process.env.WAYLAND_DISPLAY);
  const x11 = Boolean(process.env.DISPLAY);
  if (wayland && !x11) return ['wl-paste', 'xclip', 'xsel'];
  if (x11 && !wayland) return ['xclip', 'xsel', 'wl-paste'];
  return ['wl-paste', 'xclip', 'xsel'];
}

/**
 * 检查是否安装了粘贴工具（其版本查询以 0 退出）。
 * @param tool - 要探测的工具。
 * @returns 二进制存在且可运行时为 true。
 */
async function isPasteToolInstalled(tool: LinuxPasteTool): Promise<boolean> {
  const versionArg = tool === 'xclip' ? '-version' : '--version';
  const r = await execFileNoThrow(tool, [versionArg], { timeout: 2000 });
  return r.code === 0;
}

/**
 * 识别各粘贴工具已知的“选区为空”失败。
 * 其他任何出错情况——显示会话死亡、缺少
 * 权限、协议错误、超时被杀（退出码 null）、
 * 二进制在会话中途消失——都属于后端失败，下一个
 * 候选工具获得机会；把这些当作“空”既会
 * 向用户误报，也会把损坏的工具钉在缓存中。
 * @param tool - 产生 stderr 的工具。
 * @param stderr - 捕获的 stderr 文本。
 * @returns 仅当匹配工具稳定的空选区措辞时为 true。
 */
function isKnownEmptySelection(tool: LinuxPasteTool, stderr: string): boolean {
  // wl-paste 在空剪贴板时输出："Nothing is copied"。
  if (tool === 'wl-paste') return /nothing is copied|clipboard is empty/i.test(stderr);
  // 没有选区所有者的 xclip："Error: target TARGETS not available"；
  // xsel：某些构建上出现 "xsel: No selection"。
  return /target \S+ not available|no selection/i.test(stderr);
}

/**
 * 用一个特定的 Linux 粘贴工具读取剪贴板：`text/uri-list`
 * （或 GNOME/KDE 的 `x-special/gnome-copied-files`）变为文件路径，
 * `image/*` 提供项导出到私有图像目录，文本提供项以文本返回。
 * @param tool - 用于读取的工具。
 * @returns 剪贴板内容，选择为空或没有可用内容时为 null，
 *   工具自身失败时为 'backend-error'（区分方式见 {@link isKnownEmptySelection}）。
 */
async function readWithLinuxTool(
  tool: LinuxPasteTool,
): Promise<ClipboardContent | null | 'backend-error'> {
  const opts = { timeout: CLIPBOARD_TIMEOUT };

  // 常见构建中的 xsel 没有目标协商 — 仅文本。
  if (tool === 'xsel') {
    const text = await execFileNoThrow('xsel', ['--clipboard', '--output'], opts);
    if (text.code !== 0) {
      return isKnownEmptySelection(tool, text.stderr) ? null : 'backend-error';
    }
    return text.stdout.length > 0 ? { kind: 'text', text: text.stdout } : null;
  }

  const listArgs =
    tool === 'wl-paste' ? ['--list-types'] : ['-selection', 'clipboard', '-o', '-t', 'TARGETS'];
  const offered = await execFileNoThrow(tool, listArgs, opts);
  // 非零退出（或超时终止后的 null）分为已知
  // 空选区措辞（→ null）以及所有其他失败（→ 尝试
  // 下一个候选工具）。
  if (offered.code !== 0) {
    return isKnownEmptySelection(tool, offered.stderr) ? null : 'backend-error';
  }
  const targets = offered.stdout.split(/\r?\n/).filter((t) => t.trim().length > 0);

  // 文件优先：文件管理器复制提供 URI 列表。
  const uriMime = targets.some((t) => t.trim().toLowerCase() === 'text/uri-list')
    ? 'text/uri-list'
    : targets.some((t) => t.trim().toLowerCase() === 'x-special/gnome-copied-files')
      ? 'x-special/gnome-copied-files'
      : null;
  if (uriMime !== null) {
    const args =
      tool === 'wl-paste' ? ['--type', uriMime] : ['-selection', 'clipboard', '-o', '-t', uriMime];
    const uriList = await execFileNoThrow(tool, args, opts);
    if (uriList.code === 0) {
      const paths = parseUriList(uriList.stdout);
      if (paths.length > 0) return { kind: 'files', paths };
    }
  }

  // 然后是原始图像（截图）——导出到临时文件，插入其路径。
  const imageMime = pickImageMime(targets);
  if (imageMime !== null) {
    const path = await captureLinuxImage(tool, imageMime);
    if (path !== null) return { kind: 'image', path };
  }

  // 最后是纯文本。
  const textMime = pickTextMime(targets);
  if (textMime !== null) {
    const args =
      tool === 'wl-paste'
        ? ['--no-newline', '--type', textMime]
        : ['-selection', 'clipboard', '-o', '-t', textMime];
    const text = await execFileNoThrow(tool, args, opts);
    if (text.code === 0 && text.stdout.length > 0) {
      return { kind: 'text', text: text.stdout };
    }
  }
  return null;
}

/**
 * 在 Linux/Unix 上通过粘贴工具读取剪贴板，在 WSL 中运行时还会通过
 * PowerShell 读取 Windows 剪贴板。
 * @returns 剪贴板内容；为空/不可读时为 null，所有已安装工具都失败时为
 *   'unavailable'。
 */
async function readClipboardLinux(): Promise<ClipboardRead> {
  const outcome = await readClipboardLinuxTools();
  if (!isWsl()) return outcome;
  // WSL：Linux 工具只能看到 WSLg 桥接的内容（文本，以及图像作为
  // BMP）。当它们什么也没找到、无法连接或
  // 导出了附件配置无法暂存的图像。
  const usable =
    outcome !== null &&
    outcome.kind !== 'unavailable' &&
    !(outcome.kind === 'image' && imagePathMediaType(outcome.path) === undefined);
  if (usable) return outcome;
  const windows = await readClipboardWsl();
  if (windows !== null) {
    // 无法暂存的 Linux 导出已被取代；只有返回的路径
    // 暂存后解除链接。
    if (outcome !== null && outcome.kind === 'image') rmSync(outcome.path, { force: true });
    return windows;
  }
  return outcome !== null && outcome.kind === 'unavailable'
    ? { kind: 'unavailable', wsl: true }
    : outcome;
}

/**
 * 按会话顺序尝试每个候选粘贴工具，跳过未安装的，
 * 并对因“选区确实为空”以外任何原因失败的工具
 * 继续尝试下一个。
 * @returns 剪贴板内容；为空/不可读时为 null；当所有已安装工具都失败时为
 *   'unavailable'。
 */
async function readClipboardLinuxTools(): Promise<ClipboardRead> {
  const order = linuxCandidateOrder();
  // 缓存的胜出者优先；后端错误会在下方将其逐出，而
  // 重新探测剩余候选。
  const candidates =
    linuxPaste != null && order.includes(linuxPaste)
      ? [linuxPaste, ...order.filter((t) => t !== linuxPaste)]
      : order;
  for (const tool of candidates) {
    if (tool !== linuxPaste && !(await isPasteToolInstalled(tool))) continue;
    const outcome = await readWithLinuxTool(tool);
    if (outcome === 'backend-error') {
      if (tool === linuxPaste) linuxPaste = undefined;
      continue;
    }
    linuxPaste = tool;
    return outcome;
  }
  // 什么都没安装，或者每个已安装工具都失败——两者都读作
  // 作为“无可用剪贴板”告知调用方。
  return { kind: 'unavailable' };
}

// WSL 的 /proc 内核特征，只读取一次；环境标记在
// 每次调用，因为 sudo/ssh 会话可能会丢弃它们。
let wslKernel: boolean | undefined;
let wslOverride: boolean | undefined;

/** 在 WSL 内运行时为 true（先看环境标记，否则看内核版本）。 */
function isWsl(): boolean {
  if (wslOverride !== undefined) return wslOverride;
  if (process.env.WSL_DISTRO_NAME || process.env.WSL_INTEROP) return true;
  if (wslKernel === undefined) {
    try {
      wslKernel = /microsoft|wsl/iu.test(readFileSync('/proc/sys/kernel/osrelease', 'utf8'));
    } catch {
      wslKernel = false;
    }
  }
  return wslKernel;
}

/** 通过 WSL 互操作时，Windows PowerShell 冷启动可能需要一段时间。 */
const WSL_POWERSHELL_TIMEOUT = 10_000;

/**
 * WSL 回退方案的 PowerShell 脚本：Explorer 文件拖放输出为 `FILE:` 行，
 * 位图输出为一行 `IMAGE64:` PNG（字节经 stdout 传输，因此导出无需
 * Windows↔WSL 路径转换），否则为 `TEXT64:` 文本。
 * @returns 完整的 -Command 脚本。
 */
function buildWslPsScript(): string {
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
    // 只有 CLIPBRD_E_CANT_OPEN 可重试。缺少格式或为空
    // 剪贴板不是冷启动 PowerShell 三次的理由。
    'function Test-ClipboardBusy($e){while($e){if($e.HResult -eq -2147221040){return $true};$e=$e.InnerException};return $false}',
    '$files=$null',
    'try { $files = Get-Clipboard -Format FileDropList -ErrorAction Stop } catch { if(Test-ClipboardBusy $_.Exception){exit 75} }',
    'if($files){foreach($f in $files){Write-Output ("FILE:"+$f.FullName)}}',
    '$saved=$false',
    'if(-not $files){try { Add-Type -AssemblyName System.Drawing; $img=Get-Clipboard -Format Image -ErrorAction Stop; if($img){$ms=New-Object System.IO.MemoryStream; $img.Save($ms,[System.Drawing.Imaging.ImageFormat]::Png); $img.Dispose(); Write-Output ("IMAGE64:"+[Convert]::ToBase64String($ms.ToArray())); $saved=$true} } catch { if(Test-ClipboardBusy $_.Exception){exit 75} } }',
    'if(-not $files -and -not $saved){try { $t=Get-Clipboard -Raw -ErrorAction Stop; if($null -ne $t){Write-Output ("TEXT64:"+[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($t)))} } catch { if(Test-ClipboardBusy $_.Exception){exit 75} } }',
  ].join('; ');
}

/**
 * 在 WSL 内通过 `powershell.exe`（Windows 互操作）读取 Windows 剪贴板。
 * 复制的文件会经 `wslpath` 转回 WSL 路径。
 * @returns 剪贴板内容；互操作不可用或剪贴板中没有可用内容时返回 null。
 */
async function readClipboardWsl(): Promise<ClipboardContent | null> {
  let result: Awaited<ReturnType<typeof spawnForBuffer>>;
  for (let attempt = 0; ; attempt += 1) {
    result = await spawnForBuffer(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', buildWslPsScript()],
      WSL_POWERSHELL_TIMEOUT,
    );
    if (result.code !== 75 || attempt >= 2) break;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  if (result.code !== 0) return null;
  const files: string[] = [];
  const texts: string[] = [];
  let image: Buffer | null = null;
  for (const line of result.stdout.toString('utf8').split(/\r?\n/)) {
    if (line.startsWith('FILE:')) files.push(line.slice(5));
    else if (line.startsWith('IMAGE64:')) image = Buffer.from(line.slice(8), 'base64');
    else if (line.startsWith('TEXT64:'))
      texts.push(Buffer.from(line.slice(7), 'base64').toString('utf8'));
  }
  if (files.length > 0) {
    const paths: string[] = [];
    for (const file of files) {
      const converted = await execFileNoThrow('wslpath', ['-u', file], { timeout: 2000 });
      const path = converted.stdout.trim();
      if (converted.code === 0 && path.length > 0) paths.push(path);
    }
    return paths.length > 0 ? { kind: 'files', paths } : null;
  }
  if (image !== null && image.length > 0) {
    const path = await writeImageExport('image/png', image);
    if (path !== null) return { kind: 'image', path };
  }
  return texts.length > 0 ? { kind: 'text', text: texts.join('\n') } : null;
}

/** 导出 JXA 辅助程序仅为让回归测试能执行精确的
 * 脚本，包括在具名、隔离的 macOS 剪贴板上。@internal */
const DARWIN_CLIPBOARD_SCRIPT = `
ObjC.import('AppKit');
function run(argv) {
  var pb = $.NSPasteboard.generalPasteboard;
  var file = pb.stringForType('public.file-url');
  if (!file.isNil()) {
    var url = $.NSURL.URLWithString(file);
    if (!url.isNil() && url.isFileURL) {
      var host = url.host.isNil() ? '' : ObjC.unwrap(url.host);
      var path = ObjC.unwrap(url.path);
      if ((!host || host.toLowerCase() === 'localhost') && path) {
        return JSON.stringify({kind: 'files', paths: [path]});
      }
    }
  }
  var types = ['public.png', 'public.tiff'];
  for (var i = 0; i < types.length; i++) {
    if (!argv[i]) continue;
    var data = pb.dataForType(types[i]);
    if (!data.isNil() && data.length > 0 && data.writeToFileAtomically(argv[i], false)) {
      return JSON.stringify({kind: 'image', format: i === 0 ? 'png' : 'tiff'});
    }
  }
  return 'null';
}
`;

/**
 * 在一个 NSPasteboard 辅助进程中读取文件和位图数据。避免使用
 * AppleScript 剪贴板脚本扩展：每次强制转换都可能重新同步所有
 * 提供的位图表示（#1882）。文本仍使用 pbpaste。
 * @returns 剪贴板内容；为空/不可读时为 null。
 */
async function readClipboardDarwin(): Promise<ClipboardRead> {
  const opts = { timeout: CLIPBOARD_TIMEOUT };
  const pngPath = await imageTempPath('image/png');
  const paths = pngPath === null ? [] : [pngPath, pngPath.replace(/\.png$/, '.tiff')];
  let imagePaths: string[] = [];
  let keep: string | undefined;
  try {
    // 以独占方式预留两个候选，在 NSData 写入时保留 0600
    // 就地写入。JXA 接收 argv，绝不接收插值的剪贴板/路径源码。
    try {
      for (const path of paths) await writeFile(path, '', { flag: 'wx', mode: 0o600 });
      imagePaths = paths;
    } catch {
      // Files and text remain readable even when image export is unavailable.
    }
    const result = await execFileNoThrow(
      'osascript',
      ['-l', 'JavaScript', '-e', DARWIN_CLIPBOARD_SCRIPT, ...imagePaths],
      opts,
    );
    if (result.code === 0) {
      const content: unknown = JSON.parse(result.stdout);
      if (content !== null && typeof content === 'object' && 'kind' in content) {
        if (
          content.kind === 'files' &&
          'paths' in content &&
          Array.isArray(content.paths) &&
          content.paths.length === 1 &&
          typeof content.paths[0] === 'string' &&
          content.paths[0]
        ) {
          return { kind: 'files', paths: [content.paths[0]] };
        }
        if (content.kind === 'image' && 'format' in content) {
          const path =
            imagePaths[content.format === 'png' ? 0 : content.format === 'tiff' ? 1 : -1];
          if (path !== undefined && statSync(path).size > 0) {
            keep = path;
            return { kind: 'image', path };
          }
        }
      }
    }
  } catch {
    // A failed/partial helper response must still reach the text fallback.
  } finally {
    for (const path of paths) {
      if (path !== keep) {
        try {
          rmSync(path, { force: true });
        } catch {
          /* Best-effort private export cleanup. */
        }
      }
    }
  }

  const text = await execFileNoThrow('pbpaste', [], opts);
  if (text.code === 0 && text.stdout.length > 0) {
    return { kind: 'text', text: text.stdout };
  }
  return null;
}

/**
 * 构建 Windows 的 PowerShell 读取脚本，将目标图像导出路径烘焙为单引号字面量
 * （那里只需转义 `''`——`-Command` 将尾部 argv 视为更多命令文本，
 * 因此 `$args` 传递不可靠）。空路径禁用图像分支：文件和文本读取必须在
 * 临时目录不可用时仍能工作。
 * @param imagePath - 剪贴板图像应保存为 PNG 的位置，或 null 跳过图像尝试。
 * @returns 完整的 -Command 脚本。
 */
function buildPsScript(imagePath: string | null): string {
  const imageLiteral = imagePath === null ? "''" : `'${imagePath.replace(/'/g, "''")}'`;
  return [
    "$ErrorActionPreference='SilentlyContinue'",
    '[Console]::OutputEncoding=[System.Text.Encoding]::UTF8',
    `$imagePath=${imageLiteral}`,
    '$files=$null',
    'try { $files = Get-Clipboard -Format FileDropList -ErrorAction Stop } catch {}',
    'if($files){foreach($f in $files){Write-Output ("FILE:"+$f.FullName)}}',
    '$saved=$false',
    "if(-not $files -and $imagePath -ne ''){try { Add-Type -AssemblyName System.Drawing; $img=Get-Clipboard -Format Image -ErrorAction Stop; if($img){$img.Save($imagePath,[System.Drawing.Imaging.ImageFormat]::Png); $img.Dispose(); $saved=$true} } catch {}}",
    'if($saved){Write-Output ("IMAGE:"+$imagePath)}',
    'if(-not $files -and -not $saved){$t=Get-Clipboard -Raw; if($null -ne $t){Write-Output ("TEXT64:"+[Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($t)))}}',
  ].join('; ');
}

/**
 * 读取 Windows 剪贴板：资源管理器复制文件时返回文件路径；
 * 原始图像（截图）保存为 PNG 到私有图像目录；
 * 否则返回纯文本。剪贴板访问会重试——
 * 其他进程（例如资源管理器）短暂占用剪贴板
 * 会导致 OpenClipboard 因瞬时错误而失败。
 * @returns 剪贴板内容；为空或被阻塞时返回 null。
 */
function readClipboardWindows(): Promise<ClipboardRead> {
  return new Promise((resolve) => {
    let attempts = 0;
    const attempt = (): void => {
      attempts += 1;
      void imageTempPath('image/png').then((imagePath) => {
        const child = execFile(
          'powershell',
          ['-NoProfile', '-NonInteractive', '-Command', buildPsScript(imagePath)],
          { encoding: 'utf8', windowsHide: true, timeout: CLIPBOARD_TIMEOUT },
          (error, stdout) => {
            if (error) {
              if (attempts < 3) {
                // 临时剪贴板锁 —— 稍后重试。
                setTimeout(attempt, 150);
                return;
              }
              resolve(null);
              return;
            }
            const files: string[] = [];
            const texts: string[] = [];
            let image: string | null = null;
            for (const line of stdout.split(/\r?\n/)) {
              if (line.startsWith('FILE:')) files.push(line.slice(5));
              else if (line.startsWith('IMAGE:')) image = line.slice(6);
              else if (line.startsWith('TEXT64:')) {
                texts.push(Buffer.from(line.slice(7), 'base64').toString('utf8'));
              }
            }
            if (files.length > 0) resolve({ kind: 'files', paths: files });
            else if (image !== null && existsSync(image)) {
              resolve({ kind: 'image', path: image });
            } else if (texts.length > 0) {
              resolve({ kind: 'text', text: texts.join('\n') });
            } else resolve(null);
          },
        );
        // 应用绝不能因卡住的 PowerShell 而受制。
        child.unref();
      });
    };
    attempt();
  });
}

/**
 * 读取系统剪贴板以支持 Ctrl+V 粘贴，按平台分派：
 * Windows 上用 PowerShell，macOS 上用 osascript/pbpaste，Linux 及其他 Unix
 * 上用 wl-paste/xclip/xsel。
 * @returns 剪贴板内容；为空/不可读时为 null；当无法到达任何剪贴板后端时
 *   为 'unavailable'。
 */
export function readClipboard(): Promise<ClipboardRead> {
  switch (process.platform) {
    case 'win32':
      return readClipboardWindows();
    case 'darwin':
      return readClipboardDarwin();
    default:
      return readClipboardLinux();
  }
}

/**
 * 渲染粘贴的剪贴板内容以便插入提示词。图像文件
 * 会变成 `@` 引用，使发送管道可以附加其字节；普通
 * 文件保持为带引号的路径，文本则规范化行尾。
 * @param content - 由 {@link readClipboard} 读取的剪贴板内容。
 * @returns 可直接用于提示词的文本：带引号、空格连接的路径，或
 *   已规范化行尾的文本。
 */
export function formatClipboardInsert(content: ClipboardContent): string {
  if (content.kind === 'files') {
    return content.paths
      .map((path) => {
        const rendered = /\s/.test(path) ? `"${path}"` : path;
        return /\.(?:png|jpe?g|webp|gif)$/iu.test(path) ? `@${rendered}` : rendered;
      })
      .join(' ');
  }
  if (content.kind === 'image') {
    const rendered = /\s/.test(content.path) ? `"${content.path}"` : content.path;
    return `@${rendered}`;
  }
  return content.text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}
