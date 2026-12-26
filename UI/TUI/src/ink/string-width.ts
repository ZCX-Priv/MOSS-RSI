// UI/TUI/src/ink/string-width.ts
import emojiRegex from 'emoji-regex';
import { eastAsianWidth } from 'get-east-asian-width';
import stripAnsi from 'strip-ansi';

import { getGraphemeSegmenter } from '../lib/intl';

const EMOJI_REGEX = emojiRegex();
const EAW_OPTS = { ambiguousAsWide: false } as const;

/**
 * 码点是否可以开始或加入需要 Intl.Segmenter 的
 * 多码点字素簇（emoji、区域指示符、变体选择符、ZWJ）。
 * 导出供同级文本辅助函数使用（例如 truncateToWidth）。
 */
export function isSegmentationTrigger(cp: number): boolean {
  if (cp >= 0x1f300 && cp <= 0x1faff) return true;
  if (cp >= 0x2600 && cp <= 0x27bf) return true;
  if (cp >= 0x1f1e6 && cp <= 0x1f1ff) return true;
  if (cp >= 0xfe00 && cp <= 0xfe0f) return true;
  if (cp === 0x200d) return true;
  return false;
}

/**
 * 单个不触发分段的码点的显示宽度。
 * 当 `!isSegmentationTrigger(cp)` 时等价于 `stringWidth(String.fromCodePoint(cp))`。
 */
export function codePointSimpleWidth(cp: number): number {
  if (cp >= 0x20 && cp < 0x7f) return 1;
  if (cp >= 0x4e00 && cp <= 0x9fff) return 2;
  return isZeroWidth(cp) ? 0 : eastAsianWidth(cp, EAW_OPTS);
}

/**
 * 某个码点能否扩展前一个字素簇（组合标记、变体选择符、ZWJ、肤色修饰、
 * 标签字符……）。宽度截断用它判断何时简单的单码点步进会拆裂字素簇，
 * 此时必须回退到 Intl.Segmenter。
 */
export function isGraphemeExtend(cp: number): boolean {
  // 控制字符绝不加入簇（换行等保持简单步骤）。
  if (cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f)) return false;
  return isSegmentationTrigger(cp) || isZeroWidth(cp);
}

/**
 * 使用 Unicode 和 ANSI 规则测量可见终端单元。
 *
 * 获取字符串在终端中显示时的显示宽度。
 *
 * 这是 string-width 包更准确的替代品，能正确处理像 ⚠ (U+26A0) 这样的字符，
 * 而 string-width 会错误地将其报告为宽度 2。
 *
 * 实现直接使用 eastAsianWidth 并设置 ambiguousAsWide: false，
 * 按 Unicode 标准对西方语境的建议，正确地将歧义宽度字符视为窄（宽度 1）。
 */
function stringWidthJavaScript(str: string): number {
  if (typeof str !== 'string') {
    return 0;
  }
  const len = str.length;
  if (len === 0) {
    return 0;
  }

  // 单遍快速路径：纯 ASCII 字符串（无 ANSI 码、无宽字符）
  let asciiWidth = 0;
  let nonAsciiAt = -1;
  let hasEsc = false;
  for (let i = 0; i < len; i++) {
    const code = str.charCodeAt(i);
    if (code >= 0x20 && code < 0x7f) {
      asciiWidth++;
    } else if (code === 0x1b) {
      hasEsc = true;
      nonAsciiAt = i;
      break;
    } else if (code >= 0x7f) {
      nonAsciiAt = i;
      break;
    }
    // 控制字符 0x00..0x1f（不含 0x1b）贡献 0 宽度。
  }
  if (nonAsciiAt === -1) {
    return asciiWidth;
  }

  // 若存在转义字符则去除 ANSI
  let startIndex = nonAsciiAt;
  let width = asciiWidth;
  if (hasEsc || str.indexOf('\x1b', nonAsciiAt + 1) !== -1) {
    str = stripAnsi(str);
    if (str.length === 0) {
      return 0;
    }
    startIndex = 0;
    width = 0;
  }

  // 单遍快速路径：简单 Unicode（无 emoji、变体选择符或连接符）。
  // 遍历 UTF-16 代码单元，不做逐字符字符串分配；回退到
  // 仅在遇到触发分段的码点时才使用 Intl.Segmenter。
  const cleanLen = str.length;
  let needsSeg = false;
  for (let i = startIndex; i < cleanLen;) {
    const cu = str.charCodeAt(i);
    if (cu >= 0x20 && cu < 0x7f) {
      width += 1;
      i += 1;
      continue;
    }
    if (cu >= 0x4e00 && cu <= 0x9fff) {
      width += 2;
      i += 1;
      continue;
    }
    let cp: number;
    let step: number;
    if (cu >= 0xd800 && cu <= 0xdbff && i + 1 < cleanLen) {
      const next = str.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        cp = ((cu - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        step = 2;
      } else {
        cp = cu;
        step = 1;
      }
    } else {
      cp = cu;
      step = 1;
    }
    if (isSegmentationTrigger(cp)) {
      needsSeg = true;
      break;
    }
    if (!isZeroWidth(cp)) {
      width += eastAsianWidth(cp, EAW_OPTS);
    }
    i += step;
  }
  if (!needsSeg) {
    return width;
  }

  width = 0;

  for (const { segment: grapheme } of getGraphemeSegmenter().segment(str)) {
    // 先检查 emoji（大多数 emoji 序列宽度为 2）
    EMOJI_REGEX.lastIndex = 0;
    if (EMOJI_REGEX.test(grapheme)) {
      width += getEmojiWidth(grapheme);
      continue;
    }

    // 计算非 emoji 字素的宽度
    // 对于字素簇（如带 virama+ZWJ 的天城文连写），只计数
    // 第一个非零宽度字符的宽度，因为该簇渲染为一个字形
    const gLen = grapheme.length;
    for (let i = 0; i < gLen;) {
      const cp = grapheme.codePointAt(i)!;
      if (!isZeroWidth(cp)) {
        width += eastAsianWidth(cp, EAW_OPTS);
        break;
      }
      i += cp > 0xffff ? 2 : 1;
    }
  }

  return width;
}

function getEmojiWidth(grapheme: string): number {
  const first = grapheme.codePointAt(0)!;
  const isSingleCodePoint = grapheme.length === (first > 0xffff ? 2 : 1);
  // 区域指示符：单个 = 1，成对 = 2
  if (first >= 0x1f1e6 && first <= 0x1f1ff) {
    return isSingleCodePoint ? 1 : 2;
  }

  // VS15 (U+FE0E) 显式请求文本呈现：终端渲染
  // 序列为一格宽，即使基础码点是默认 emoji
  // （例如 U+2764 U+FE0E）。将其视为 2 会使布局光标失同步。
  if (grapheme.includes('\ufe0e')) {
    return 1;
  }

  // 不完整的键帽：数字/符号 + VS16 而无 U+20E3
  if (grapheme.length === 2) {
    const second = grapheme.codePointAt(1);
    if (
      second === 0xfe0f &&
      ((first >= 0x30 && first <= 0x39) || first === 0x23 || first === 0x2a)
    ) {
      return 1;
    }
  }

  // 不带 VS16 的单个码点：只有 Emoji_Presentation=Yes 的字符
  // 实际渲染为宽 emoji。文本默认 emoji（✳ U+2733、⚠ U+26A0、
  // ❤ U+2764、❄ U+2744、✂ U+2702 …）在终端中渲染宽度为 1
  // （ghostty/kitty/iTerm2/xterm.js 均一致），除非 VS16 强制 emoji
  // 呈现。emoji-regex 匹配两个类别，因此将每个
  // 匹配计为 2 会使布局与终端不同步：spinner 字形 ✳
  // 测量为 2 但绘制为 1，每帧让整行 spinner 偏移 1 列
  // 动画周期碰到它时——留下杂散单元格（"tthinking"、
  // 孤立的 "t" 残留）。VS16 序列在下方落到宽度 2。
  if (isSingleCodePoint && first !== 0xfe0f && !hasEmojiPresentation(first)) {
    return 1;
  }

  return 2;
}

/**
 * Emoji_Presentation=Yes 的码点（Unicode emoji-data.txt，合并
 * 区间）。这些无需 VS16 即渲染为宽 emoji；emoji-regex 匹配的
 * 其他所有内容都是文本默认，渲染为窄字符。
 */
const EMOJI_PRESENTATION_RANGES: Array<number | [number, number]> = [
  [0x231a, 0x231b],
  [0x23e9, 0x23ec],
  0x23f0,
  0x23f3,
  [0x25fd, 0x25fe],
  [0x2614, 0x2615],
  [0x2648, 0x2653],
  0x267f,
  0x2693,
  0x26a1,
  [0x26aa, 0x26ab],
  [0x26bd, 0x26be],
  [0x26c4, 0x26c5],
  0x26ce,
  0x26d4,
  0x26ea,
  [0x26f2, 0x26f3],
  0x26f5,
  0x26fa,
  0x26fd,
  0x2705,
  [0x270a, 0x270b],
  0x2728,
  0x274c,
  0x274e,
  [0x2753, 0x2755],
  0x2757,
  [0x2795, 0x2797],
  0x27b0,
  0x27bf,
  [0x2b1b, 0x2b1c],
  0x2b50,
  0x2b55,
  0x1f004,
  0x1f0cf,
  0x1f18e,
  [0x1f191, 0x1f19a],
  [0x1f1e6, 0x1f1ff],
  0x1f201,
  0x1f21a,
  0x1f22f,
  [0x1f232, 0x1f236],
  [0x1f238, 0x1f23a],
  [0x1f250, 0x1f251],
  [0x1f300, 0x1f320],
  [0x1f32d, 0x1f335],
  [0x1f337, 0x1f37c],
  [0x1f37e, 0x1f393],
  [0x1f3a0, 0x1f3ca],
  [0x1f3cf, 0x1f3d3],
  [0x1f3e0, 0x1f3f0],
  0x1f3f4,
  [0x1f3f8, 0x1f43e],
  0x1f440,
  [0x1f442, 0x1f4fc],
  [0x1f4ff, 0x1f53d],
  [0x1f54b, 0x1f54e],
  [0x1f550, 0x1f567],
  0x1f57a,
  [0x1f595, 0x1f596],
  0x1f5a4,
  [0x1f5fb, 0x1f64f],
  [0x1f680, 0x1f6c5],
  0x1f6cc,
  [0x1f6d0, 0x1f6d2],
  [0x1f6d5, 0x1f6d8],
  [0x1f6dc, 0x1f6df],
  [0x1f6eb, 0x1f6ec],
  [0x1f6f4, 0x1f6fc],
  [0x1f7e0, 0x1f7eb],
  0x1f7f0,
  [0x1f90c, 0x1f93a],
  [0x1f93c, 0x1f945],
  [0x1f947, 0x1f9ff],
  [0x1fa70, 0x1fa7c],
  [0x1fa80, 0x1fa8a],
  [0x1fa8e, 0x1fac6],
  0x1fac8,
  [0x1facd, 0x1fadc],
  [0x1fadf, 0x1faea],
  [0x1faef, 0x1faf8],
];

/** 在合并排序后的 Emoji_Presentation 范围上二分查找。 */
function hasEmojiPresentation(cp: number): boolean {
  let lo = 0;
  let hi = EMOJI_PRESENTATION_RANGES.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const entry = EMOJI_PRESENTATION_RANGES[mid]!;
    const start = typeof entry === 'number' ? entry : entry[0];
    const end = typeof entry === 'number' ? entry : entry[1];
    if (cp < start) hi = mid - 1;
    else if (cp > end) lo = mid + 1;
    else return true;
  }
  return false;
}

// Unicode 通用零宽回退。大多数组合标记 (Mn)、包围
// 标记（Me）和格式控制符（Cf——双向控制符、ZWJ/ZWNJ、Prepended
// Concatenation Marks、标签字符……）不占终端单元格。旧的手写
// 枚举的范围遗漏了其中大部分（希伯来语 niqqud、阿拉伯语 harakat、
// 西里尔/印度标记、双向控制符……），因此布局光标前进越过了
// 真实终端光标，后续字形会互相覆盖。
const ZERO_WIDTH_UNKNOWN = 0;
const ZERO_WIDTH_NO = 1;
const ZERO_WIDTH_YES = 2;
const zeroWidthByCodePoint = new Uint8Array(0x110000);
const ZERO_WIDTH_PROPERTY_RE = /^[\p{Mn}\p{Me}\p{Cf}]$/u;

function isZeroWidth(codePoint: number): boolean {
  // 常见可打印范围的快速路径
  if (codePoint >= 0x20 && codePoint < 0x7f) return false;
  if (codePoint >= 0xa0 && codePoint < 0x0300) return codePoint === 0x00ad;

  // 控制字符
  if (codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f)) return true;

  // 代理项、标签字符、Hangul Jamo 中/尾辅音
  if (codePoint >= 0xd800 && codePoint <= 0xdfff) return true;
  if (codePoint >= 0xe0000 && codePoint <= 0xe007f) return true;
  if (codePoint >= 0x1160 && codePoint <= 0x11ff) return true;

  // 零宽和不可见字符
  if (
    (codePoint >= 0x200b && codePoint <= 0x200d) || // 零宽空格/连接符
    codePoint === 0xfeff || // BOM
    (codePoint >= 0x2060 && codePoint <= 0x2064) // 词连接符等
  ) {
    return true;
  }

  // 变体选择符
  if (
    (codePoint >= 0xfe00 && codePoint <= 0xfe0f) ||
    (codePoint >= 0xe0100 && codePoint <= 0xe01ef)
  ) {
    return true;
  }

  // 组合变音符号
  if (
    (codePoint >= 0x0300 && codePoint <= 0x036f) ||
    (codePoint >= 0x1ab0 && codePoint <= 0x1aff) ||
    (codePoint >= 0x1dc0 && codePoint <= 0x1dff) ||
    (codePoint >= 0x20d0 && codePoint <= 0x20ff) ||
    (codePoint >= 0xfe20 && codePoint <= 0xfe2f)
  ) {
    return true;
  }

  // 印度文字组合标记（涵盖天城文到马拉雅拉姆文）
  if (codePoint >= 0x0900 && codePoint <= 0x0d4f) {
    // 每个文字块起始处的符号和元音标记
    const offset = codePoint & 0x7f;
    if (offset <= 0x03) return true; // 块起始处的符号
    if (offset >= 0x3a && offset <= 0x4f) return true; // 元音符号、毗罗摩
    if (offset >= 0x51 && offset <= 0x57) return true; // 重音符号
    if (offset >= 0x62 && offset <= 0x63) return true; // 元音符号
  }

  // 泰语/老挝语组合标记
  // 注：U+0E32 (SARA AA)、U+0E33 (SARA AM)、U+0EB2、U+0EB3 是间距元音（宽度 1），不是组合标记
  if (
    codePoint === 0x0e31 || // 泰语 MAI HAN-AKAT
    (codePoint >= 0x0e34 && codePoint <= 0x0e3a) || // 泰语元音符号（跳过 U+0E32、U+0E33）
    (codePoint >= 0x0e47 && codePoint <= 0x0e4e) || // 泰语元音符号与标记
    codePoint === 0x0eb1 || // 老挝语 MAI KAN
    (codePoint >= 0x0eb4 && codePoint <= 0x0ebc) || // 老挝语元音符号（跳过 U+0EB2、U+0EB3）
    (codePoint >= 0x0ec8 && codePoint <= 0x0ecd) // 老挝语声调符号
  ) {
    return true;
  }

  // 阿拉伯语格式字符
  if (
    (codePoint >= 0x0600 && codePoint <= 0x0605) ||
    codePoint === 0x06dd ||
    codePoint === 0x070f ||
    codePoint === 0x08e2
  ) {
    return true;
  }

  if (!Number.isInteger(codePoint) || codePoint < 0 || codePoint > 0x10ffff) {
    return false;
  }
  let cached = zeroWidthByCodePoint[codePoint]!;
  if (cached === ZERO_WIDTH_UNKNOWN) {
    cached = ZERO_WIDTH_PROPERTY_RE.test(String.fromCodePoint(codePoint))
      ? ZERO_WIDTH_YES
      : ZERO_WIDTH_NO;
    zeroWidthByCodePoint[codePoint] = cached;
  }
  return cached === ZERO_WIDTH_YES;
}

/** 终端显示单元格，包括 ANSI、emoji 和组合标记。 */
export const stringWidth: (str: string) => number = stringWidthJavaScript;

/** 终端网格中为已分段字素存储的宽度。 */
export function graphemeGridWidth(grapheme: string): number {
  const width = stringWidth(grapheme);
  // 由 virama 分隔的未连接天城文辅音每个占一个单元格
  // xterm 中的基准。其他簇保留现有的单个窄/宽单元格。
  return width > 2 && !/^(?:\p{Letter}\u094d){2,}\p{Letter}$/u.test(grapheme) ? 2 : width;
}

/**
 * Windows ConPTY 对持有多个码点簇（组合标记、VS16、ZWJ、孤立代理项…）的单元
 * 额外收取的列步数。ConPTY 将每个码点计为一个列步，而单元网格将零宽标记
 * 折叠进前一个单元：包含此类簇的行在其右边缘损失这么多可写单元，
 * 行内光标移动也会偏移。单码点（包括星形平面代理对）返回 0。
 */
export function zeroWidthSteps(char: string): number {
  if (char.length <= 1) return 0;
  let codePoints = 0;
  for (let i = 0; i < char.length;) {
    const cp = char.codePointAt(i)!;
    i += cp > 0xffff ? 2 : 1;
    codePoints++;
  }
  return Math.max(0, codePoints - 1);
}
