// UI/TUI/src/lib/pasted-image-path.ts
/**
 * 保守地识别“终端恰好粘贴了一个本地图像文件路径”——这是 Finder/桌面拖放
 * 可靠到达 TUI 的唯一形态。Ghostty（及大多数终端）通过 PTY 将拖放作为
 * shell 转义的纯文本转发，没有 MIME 或拖放边界，因此任何有歧义的内容必须保持
 * 原文文本：除非整个粘贴是单个语法上无歧义的本地图像路径，否则此解析器返回 null。
 * 存在性是调用方的异步检查；仅解析成功不会暂存任何内容。
 */

import { constants as fsConstants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 按文件扩展名给出的图片媒体类型，非图片路径为 undefined。
 *  所有输入框暂存路径共享的唯一扩展名→类型表。 */
export function imagePathMediaType(
  path: string,
): 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif' | undefined {
  if (/\.png$/iu.test(path)) return 'image/png';
  if (/\.jpe?g$/iu.test(path)) return 'image/jpeg';
  if (/\.webp$/iu.test(path)) return 'image/webp';
  if (/\.gif$/iu.test(path)) return 'image/gif';
  return undefined;
}

const MAX_PASTED_PATH_CHARS = 4096;

/**
 * 将括号粘贴载荷解析为一条无歧义的本地图像路径。
 *
 * 接受的形式（去除外层空白后）：
 * - 完全由单引号或双引号包裹的路径：`'/a/b c.png'`、`"/a/b c.png"`
 * - 一个以反斜杠转义分隔符的裸 token（Ghostty 的 `Shell.escape`）：
 *   `/a/b\ c.png`
 * - Windows 盘符绝对路径，带引号或裸写：`D:\shots\a.png`、
 *   `D:/shots/a.png`（资源管理器文件复制的终端文本粘贴形态——Warp 及同类
 *   将文件复制作为纯路径文本转发；反斜杠分隔符在裸 token 分支中按字面解码）
 * - `file://` URL，带引号或裸写：Windows 拖放发出的 OSC 8 超链接的 URI 半段。
 *   拖放帧在此解析器运行之前已被识别并解码——`ink/parse-keypress.ts` 中的
 *   `readOsc8Frame` / `osc8DropPath` / `localPathOfFileUri` 要求完整的帧集
 *   并交给编辑器一个已解码的本地路径——因此本分支覆盖的是作为字面文本到达
 *   粘贴的 URI；在此解码会重新把拖放接回图像管线，而不是把 `file:///C:/…`
 *   当作普通文本插入。
 *
 * 解码出的路径必须是绝对路径（或 `~/…`，展开后）并带有受支持的图像扩展名。
 * 其他一切——多个 token、相对路径、内嵌换行、未闭合引号、非图像扩展名——
 * 都返回 null，让调用方原样插入粘贴内容。
 */
export function parsePastedImagePath(text: string): string | null {
  if (text.length > MAX_PASTED_PATH_CHARS) return null;
  const trimmed = text.trim();
  if (trimmed === '' || trimmed.includes('\n') || trimmed.includes('\r')) return null;

  let path: string | null;
  const quote = trimmed[0];
  if (quote === "'" || quote === '"') {
    if (trimmed.length < 3 || !trimmed.endsWith(quote)) return null;
    const inner = trimmed.slice(1, -1);
    if (quote === "'") {
      // POSIX 单引号内完全是字面量，不能包含单引号。
      if (inner.includes(quote)) return null;
      path = decodeFileUrl(inner) ?? inner;
    } else if (isDriveLetterPath(inner)) {
      // 带引号的 Windows 路径已是字面量：反斜杠
      // 分隔符，而不是 shell 转义（引号本身不能出现在
      // 路径，因此此处无需反转义）。
      path = inner;
    } else {
      path = decodeFileUrl(inner) ?? unescapeDoubleQuoted(inner);
    }
  } else {
    path =
      decodeFileUrl(trimmed) ??
      (isDriveLetterPath(trimmed) ? unescapeWindowsPath(trimmed) : unescapeBackslashes(trimmed));
  }
  if (path === null) return null;

  if (path.startsWith('~/')) path = homedir() + path.slice(1);
  if (!isAbsolutePath(path)) return null;
  if (imagePathMediaType(path) === undefined) return null;
  return path;
}

/**
 * 将 `file://` URL 解码为原生路径；当 `text` 不是此类 URL 或
 * URL 不是本地文件时返回 null（UNC/authority 形式留给调用方
 * 原样插入——暂存它需要网络读取）。
 */
function decodeFileUrl(text: string): string | null {
  if (!/^file:\/\//iu.test(text)) return null;
  try {
    return fileURLToPath(text);
  } catch {
    return null;
  }
}

/** 对 `X:\…` / `X:/…`（Windows 绝对路径，盘符在前）为 true。 */
function isDriveLetterPath(path: string): boolean {
  return /^[A-Za-z]:[/\\]/u.test(path);
}

/** 在 POSIX（`/…`）与 Windows（`X:\…` / `X:/…`）上的绝对路径。
 *  无需平台分支：POSIX 路径从不以盘符开头，而 Windows 绝对路径总是以
 *  盘符开头，因此两种形式互不相交。存在性仍由调用方异步检查。 */
function isAbsolutePath(path: string): boolean {
  if (path.startsWith('/')) return true;
  return isDriveLetterPath(path);
}

/**
 * 解码裸 Windows 盘符 token：反斜杠是字面路径分隔符，而非 shell 转义。
 * 空格/制表符（多个 shell token）、双反斜杠（类 UNC）或悬空的尾随反斜杠
 * 仍会失败关闭，粘贴保持原样。
 */
function unescapeWindowsPath(text: string): string | null {
  let out = '';
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (char === '\\') {
      const next = text[index + 1];
      if (next === undefined) return null;
      if (next === ' ' || next === '\t' || next === '\\') return null;
      out += char;
      continue;
    }
    if (char === ' ' || char === '\t') return null;
    out += char;
  }
  return out;
}

/** 仅解码 shell 双引号 token 内两种无歧义的转义。
 * 将每个 `\x` 都当作 x 会悄悄把粘贴的路径重定向到
 * 另一个已存在的文件，因此未知转义和裸引号一律按失败关闭处理。 */
function unescapeDoubleQuoted(text: string): string | null {
  let out = '';
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (char === '"') return null;
    if (char !== '\\') {
      out += char;
      continue;
    }
    if (index + 1 >= text.length) return null;
    const escaped = text[index + 1]!;
    if (escaped !== '\\' && escaped !== '"') return null;
    out += escaped;
    index += 1;
  }
  return out;
}

/** 用一次线性扫描解析 `\x` 转义。未转义的空格/制表符
 *  （多个 shell token）或末尾悬空的反斜杠会失败。 */
function unescapeBackslashes(text: string): string | null {
  let out = '';
  for (let index = 0; index < text.length; index++) {
    const char = text[index]!;
    if (char === '\\') {
      if (index + 1 >= text.length) return null;
      out += text[index + 1]!;
      index += 1;
      continue;
    }
    if (char === ' ' || char === '\t') {
      return null;
    }
    out += char;
  }
  return out;
}

/**
 * 划分文件管理器剪贴板提供的内容：图像路径通过 `stage`
 * 解析为不透明的暂存值，而其他或失败的路径保留
 * `formatPath` 的普通插入，同时保持提供顺序。调用方
 * 仅在此批次结算后将所有暂存值绑定到可见 token。`failure`
 * 携带最后的暂存错误消息（无错误时为 ''），用于一次警告。
 */
type StagedClipboardFilePart<T> =
  | { readonly kind: 'staged'; readonly value: T }
  | { readonly kind: 'text'; readonly value: string };

export async function stageClipboardFilePaths<T>(
  paths: readonly string[],
  stage: (path: string) => Promise<T>,
  formatPath: (path: string) => string,
  maxStaged = Number.POSITIVE_INFINITY,
): Promise<{
  readonly parts: readonly StagedClipboardFilePart<T>[];
  readonly staged: readonly T[];
  readonly failure: string;
  readonly failureCode?: 'image-limit';
}> {
  const parts: StagedClipboardFilePart<T>[] = [];
  const staged: T[] = [];
  let failure = '';
  let failureCode: 'image-limit' | undefined;
  for (const path of paths) {
    if (imagePathMediaType(path) === undefined) {
      parts.push({ kind: 'text', value: formatPath(path) });
      continue;
    }
    if (staged.length >= maxStaged) {
      failure = "image count exceeds this profile's per-message limit";
      failureCode = 'image-limit';
      parts.push({ kind: 'text', value: formatPath(path) });
      continue;
    }
    try {
      const value = await stage(path);
      parts.push({ kind: 'staged', value });
      staged.push(value);
    } catch (error: unknown) {
      failure = error instanceof Error ? error.message : String(error);
      failureCode = undefined;
      parts.push({ kind: 'text', value: formatPath(path) });
    }
  }
  return { parts, staged, failure, ...(failureCode ? { failureCode } : {}) };
}

/** 通过单个描述符读取一个普通文件，上限为 `maxBytes + 1`。
 * 多出的一个字节用于检测 fstat 之后增长的文件；短读用于检测
 * 文件缩小。这避免了 stat(path) → readFile(path) 的路径交换 TOCTOU，
 * 并且在检查配置上限之前绝不按不可信的大小分配内存。 */
export async function readBoundedRegularFile(path: string, maxBytes: number): Promise<Uint8Array> {
  // O_NONBLOCK 可防止粘贴的 FIFO/设备路径在……之前阻塞 UI
  // fstat 可能拒绝它；常规文件读取不变。
  const file = await open(path, fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
  try {
    const info = await file.stat();
    if (!info.isFile()) throw new Error(`${basename(path)} is not a regular file`);
    if (info.size > maxBytes) throw new Error(`image exceeds this profile's per-image size limit`);
    const data = Buffer.allocUnsafe(info.size + 1);
    let offset = 0;
    while (offset < data.byteLength) {
      const { bytesRead } = await file.read(data, offset, data.byteLength - offset, offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw new Error(`${basename(path)} changed while it was being read`);
    return data.subarray(0, offset);
  } finally {
    await file.close();
  }
}
