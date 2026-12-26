// UI/TUI/src/lib/file-target.ts
/**
 * 可点击的文件目标：把 AI 输出中形似路径的文本变为
 * 可点击目标，并在点击时将这些目标解析回绝对路径。
 *
 * 产出/接受两种 URL 形态：
 * - `moss-file:<encodeURIComponent(path)>`——我们自己的 scheme。负载是
 *   原始显示路径（可能相对，可能是 Windows 风格），因此
 *   传输中不丢失任何信息，点击时相对当前工作区解析
 *   （长生命周期会话中的路径可能早已不在写入时的
 *   cwd 下）。
 * - `file://…`——模型可能在 markdown 中发出的真实文件 URL；用
 *   node:url 解码并按同样方式处理。
 *
 * `looksLikeFilePath` 刻意保守：它必须明显是
 * 路径（斜杠 + 无空白 + 锚点或扩展名），否则像
 * “and/or”或“2024/01/15”这样的普通文本到处都会被点亮为可点击。
 */
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** 我们自定义的 OSC 8 scheme，携带原始显示路径（经 URI 编码）。 */
const FILE_LINK_SCHEME = 'moss-file:';

/** 将显示路径编码为 `moss-file:` 链接 URL。 */
export function fileLinkUrl(path: string): string {
  return FILE_LINK_SCHEME + encodeURIComponent(path);
}

/**
 * 将 `moss-file:` 链接 URL 解码回原始显示路径。对于不是
 * 格式良好的 moss-file URL 的任何内容返回 undefined。
 */
export function parseFileLinkUrl(url: string): string | undefined {
  if (!url.startsWith(FILE_LINK_SCHEME)) return undefined;
  try {
    return decodeURIComponent(url.slice(FILE_LINK_SCHEME.length));
  } catch {
    return undefined;
  }
}

/**
 * 相对于会话的基础目录解析目标（原始显示路径）：
 * 绝对路径和 `~` 原样通过（~ 会展开），其余内容
 * 拼接到基础目录上。纯函数，因此无需工作区即可进行单元测试。
 */
export function resolveTargetPath(path: string, baseDir: string): string {
  if (path === '') return path;
  if (path.startsWith('~/')) return resolve(homedir(), path.slice(2));
  if (path === '~') return homedir();
  // Windows 驱动器绝对路径（`C:\…`、`C:/…`）无论……都是绝对的
  // 平台；node:path.isAbsolute 只处理当前平台，因此
  // 显式探测两种分隔符。
  if (/^[A-Za-z]:[\\/]/.test(path) || path.startsWith('/') || path.startsWith('\\')) {
    return path;
  }
  return resolve(baseDir, path);
}

/**
 * 将 `file://` URL 转换为本地路径。封装 node:url.fileURLToPath——
 * URL 不是有效文件 URL 时为 undefined。
 */
export function fileUrlToPath(url: string): string | undefined {
  try {
    return fileURLToPath(url);
  } catch {
    return undefined;
  }
}

/** 已知源码/配置/数据文件扩展名——保守的白名单。 */
const FILE_EXTENSION_RE = /\.([A-Za-z0-9]{1,6})$/u;

/** 路径带有这些锚点之一或具有已知扩展名尾部时
 *  值得链接。 */
const PATH_ANCHOR_RE = /^(\.{1,2}[\\/]|[\\/]|~[\\/]|[A-Za-z]:[\\/])/u;

/** 类扩展名尾部的停用列表，这些尾部是 TLD 或普通词，而非
 *  文件扩展名（`github.com/foo` 不能作为文件链接）。 */
const NON_EXTENSION_TAILS = new Set([
  'com',
  'org',
  'net',
  'io',
  'dev',
  'app',
  'edu',
  'gov',
  'mil',
  'co',
  'uk',
  'cn',
]);

/** 最多 6 个字母数字的点后缀在其前面至少有 4 个字符时
 *  才算可能的扩展名（`a/b.x` 风格的散文片段和简短的
 *  `x/y.ts` 猜测不得误报）。 */
function hasPlausibleExtension(stripped: string): boolean {
  const extMatch = FILE_EXTENSION_RE.exec(stripped);
  if (extMatch === null) return false;
  const ext = extMatch[1]!.toLowerCase();
  if (NON_EXTENSION_TAILS.has(ext)) return false;
  return stripped.slice(0, extMatch.index).length >= 4;
}

/**
 * 保守的启发式判断：这段文本看起来像值得设为可点击的
 * 文件路径吗？要求包含斜杠分隔符、不含空白、不具备 URL/邮箱
 * 形态，并且要么具有路径锚点（`./`、`../`、`/`、`~/`、盘符）
 * 和真实路径形态（另一个分隔符或扩展名——像 `/a` 或 `x.com/a`
 * 这样仅带锚点的单词过于模糊），要么具有看似合理的
 * 文件扩展名。限制长度，避免超大 token（base64、日志）
 * 被链接化。
 */
export function looksLikeFilePath(text: string): boolean {
  const t = text.trim();
  if (t.length < 2 || t.length > 200) return false;
  if (!t.includes('/') && !t.includes('\\')) return false;
  if (/\s/u.test(t)) return false;
  if (/[<>"'`|?*]/.test(t)) return false;
  // URL（任何 scheme://，包括 file://）和电子邮件由其……处理
  // 自己的链接器。
  if (/^[a-z][a-z0-9+.-]*:\/\//iu.test(t) || /^www\./iu.test(t)) return false;
  if (t.includes('@')) return false;
  if (/[#\u0000-\u001f]/u.test(t)) return false;

  // 去掉一层尾随标点，这样 "foo/bar.ts." 仍能生成链接。
  const stripped = t.replace(/[.,;:!?]+$/u, '');
  if (stripped === '') return false;
  const separators = (stripped.match(/[\\/]/gu) ?? []).length;
  if (PATH_ANCHOR_RE.test(stripped)) {
    return separators >= 2 || hasPlausibleExtension(stripped);
  }
  return hasPlausibleExtension(stripped);
}

/**
 * 候选跨度扫描器：锚定路径（`./`、`../`、`/`、`~/`、盘符）
 * 延伸到单词末尾；其他内容必须同时包含斜杠和
 * 点号扩展名尾部。这只是预过滤——每个跨度随后都会
 * 在变为可点击之前由 `looksLikeFilePath` 验证。只对
 * 该函数 200 字符预算内的单词运行此搜索：
 * 搜索不可断开的日志/base64 token 的每个后缀是二次复杂度的。
 */
const PATH_SPAN_RE =
  /(?:\.{1,2}[\\/]|[\\/]|~[\\/]|[A-Za-z]:[\\/])[^\s<>"'`|?#]*|(?:[^\s<>"'`|?#]*[\\/][^\s<>"'`|?#]*\.[A-Za-z0-9]{1,6})/gu;
// 单个字符类对每个词访问一次，无需后缀重试。
const PATH_WORD_RE = /[^\s<>"'`|?#]+/gu;
const LEADING_PATH_BOUNDARY_RE = /^[([{=]+/u;
const TRAILING_PATH_PUNCTUATION_RE = /[.,;:!?]/u;

/**
 * 通过 `wrap(path, display)` 替换 `text` 中每个看起来像路径的片段。
 * 尾随句子标点保留在包裹显示之外（因此
 * "src/foo.ts." 链接 `src/foo.ts` 并保留句号）。未通过
 * `looksLikeFilePath` 的片段原样返回。
 * @param text - 要扫描的纯文本（无 ANSI）。
 * @param wrap - 为单个路径构建可点击渲染。
 */
export function linkifyFilePaths(
  text: string,
  wrap: (path: string, display: string) => string,
): string {
  if (!text.includes('/') && !text.includes('\\')) return text;
  const link = (segment: string, baseOffset: number): string =>
    segment.replace(PATH_SPAN_RE, (match, offset) => {
      // 内部斜杠不得变成绝对路径（#1181），也不
      // URL 内部可能成为文件目标。保留原始边界
      // 当长单词已被缩减为有界候选时。
      const absoluteOffset = baseOffset + offset;
      if (absoluteOffset > 0 && !/[\s<>"'`|([{=]/u.test(text[absoluteOffset - 1]!)) return match;
      const display = match.replace(/[.,;:!?]+$/u, '');
      if (display === '' || !looksLikeFilePath(display)) return match;
      return wrap(display, display) + match.slice(display.length);
    });
  return text.replace(PATH_WORD_RE, (word, wordOffset) => {
    const firstSeparator = word.search(/[\\/]/u);
    if (firstSeparator === -1) return word;
    // 开头的散文/赋值分隔符和尾随标点
    // 超出路径预算。拒绝整个过长单词，绝不
    // 它的短前缀，在调用更昂贵的路径搜索之前。
    const leading = LEADING_PATH_BOUNDARY_RE.exec(word)?.[0].length ?? 0;
    let start = 0;
    if (leading > 0) {
      // 第一个斜杠之前的闭括号将其开括号保留在目录中：
      // [slug]/page.tsx、[[...slug]]/page.tsx 和 (app)/page.tsx。扫描每个
      // 闭括号一次，因此一长串不匹配的开括号也保持线性。
      const closers = [...')]}'].map((char) => word.lastIndexOf(char, firstSeparator - 1));
      while (start < leading) {
        const opener = '([{'.indexOf(word[start]!);
        if (opener !== -1 && closers[opener]! > start) break;
        start++;
      }
    }
    let end = word.length;
    // 赋值前缀在锚点之外（DIR=./app/(admin)）。
    const anchorStart = Math.max(start, word.lastIndexOf('=', firstSeparator - 1) + 1);
    const anchored = PATH_ANCHOR_RE.test(word.slice(anchorStart));
    // 相对跨度正则结束于扩展名，因此闭合的散文
    // 括号超出其预算。锚定路径可能包含该括号。
    while (
      end > start &&
      (TRAILING_PATH_PUNCTUATION_RE.test(word[end - 1]!) ||
        (!anchored && ')]}'.includes(word[end - 1]!)))
    )
      end--;
    if (end - start > 200) return word;
    const linked = link(word.slice(start, end), wordOffset + start);
    return word.slice(0, start) + linked + word.slice(end);
  });
}
