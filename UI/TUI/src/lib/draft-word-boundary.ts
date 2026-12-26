// UI/TUI/src/lib/draft-word-boundary.ts
import { getWordSegmenter } from './intl';

/**
 * 提示词草稿的词边界。`Intl.Segmenter`（`granularity:
 * 'word'`，UAX #29 + ICU 词典）是事实来源；其前方有一层廉价的
 * 硬规则层，无需付出分词代价即可回答常见情况
 * （边缘、空白、CJK 标点、文字体系变化）。
 *
 * 两个调用方：
 *
 * - `Ctrl+Z`/输入分组询问某个接缝（`text[offset-1] |
 *   text[offset]`）是否为词边界——{@link isDraftWordBoundary}。
 * - 删除连击询问其首个被删字符所属的词区间，
 *   使该连击可以继续吞掉那个词而不吞其他内容——
 *   {@link draftWordRangeAt}。
 *
 * 空闲合并刻意不在此处：撤销栈应用自己的
 * 700ms 规则，以便在该调用点注入测试时钟。
 */

/** ICU 层的窗口半径（字符数）及其扫描预算。 */
const DRAFT_WORD_WINDOW = 32;

const WHITESPACE = /\s/u;
const HAN = /\p{Script=Han}/u;
const KANA = /[\p{Script=Hiragana}\p{Script=Katakana}]/u;
const HANGUL = /\p{Script=Hangul}/u;
const LATIN = /\p{Script=Latin}/u;
const DIGIT = /\p{N}/u;
/**
 * CJK/全角标点总会切断单词：，。！？、；：“”‘’（）《》【】
 * 以及 CJK Symbols、Halfwidth/Fullwidth Forms 和
 * 弯引号/省略号/破折号区块的其余部分。
 */
const CJK_PUNCT =
  /[\u2014\u2018\u2019\u201c\u201d\u2026\u3000-\u303f\uff01-\uff0f\uff1a-\uff20\uff3b-\uff40\uff5b-\uff65]/u;
/** 字素簇延续：组合标记、ZWJ、变体选择符。 */
const JOINER = /[\p{M}\u200d\ufe00-\ufe0f]/u;

const CLASS_OTHER = 0;
const CLASS_LATIN = 1;
const CLASS_DIGIT = 2;
const CLASS_HAN = 3;
const CLASS_KANA = 4;
const CLASS_HANGUL = 5;

/** 终止于 `index` 的码点，可识别代理对。 */
function codePointBefore(text: string, index: number): number {
  const low = text.charCodeAt(index - 1);
  if (low >= 0xdc00 && low <= 0xdfff && index >= 2) {
    const high = text.charCodeAt(index - 2);
    if (high >= 0xd800 && high <= 0xdbff) {
      return (high - 0xd800) * 0x400 + (low - 0xdc00) + 0x10000;
    }
  }
  return low;
}

function scriptClass(codePoint: number): number {
  const char = String.fromCodePoint(codePoint);
  if (HAN.test(char)) return CLASS_HAN;
  if (KANA.test(char)) return CLASS_KANA;
  if (HANGUL.test(char)) return CLASS_HANGUL;
  if (DIGIT.test(char)) return CLASS_DIGIT;
  if (LATIN.test(char)) return CLASS_LATIN;
  return CLASS_OTHER;
}

/** 字素簇的延续：组合标记、ZWJ、变体选择符。 */
function isClusterJoiner(codePoint: number): boolean {
  return JOINER.test(String.fromCodePoint(codePoint));
}

/**
 * `offset` 之前字符的文字类别，跳过任何尾部的
 * 簇连接符，使 `e` + U+0301 归类为拉丁而非 "other"。
 */
function leftClassAt(text: string, offset: number): number {
  let index = offset;
  while (index > 0) {
    const codePoint = codePointBefore(text, index);
    if (!isClusterJoiner(codePoint)) return scriptClass(codePoint);
    index = stepBackward(text, index);
  }
  return CLASS_OTHER;
}

/** 仅第 1 层：廉价的、无上下文的断词规则（边缘视为断点）。 */
function hardBoundaryAt(text: string, offset: number): boolean {
  if (offset <= 0 || offset >= text.length) return true;
  const right = text.codePointAt(offset)!;
  // 右侧有连接标记意味着接缝位于字素内部
  // 簇——绝不是词边界，无论基础字符的类别是什么。
  if (isClusterJoiner(right)) return false;
  const left = codePointBefore(text, offset);
  const leftChar = String.fromCodePoint(left);
  const rightChar = String.fromCodePoint(right);
  if (WHITESPACE.test(leftChar) || WHITESPACE.test(rightChar)) return true;
  if (CJK_PUNCT.test(leftChar) || CJK_PUNCT.test(rightChar)) return true;
  return leftClassAt(text, offset) !== scriptClass(right);
}

/** `index` 之前的前一个码点索引（绝不拆分代理对）。 */
function stepBackward(text: string, index: number): number {
  const codePoint = codePointBefore(text, index);
  return codePoint > 0xffff ? index - 2 : index - 1;
}

/**
 * `offset` 处的接缝（`text[offset-1] | text[offset]`）是否为词
 * 边界。`offset` 是码元索引，由输入框的
 * 字素归一化光标产生。
 */
export function isDraftWordBoundary(text: string, offset: number): boolean {
  if (hardBoundaryAt(text, offset)) return true;
  // 第 1 层拒绝了这个偏移，因此 0 < offset < text.length，这意味着
  // 窗口自身的边缘绝不会伪装成接缝边界，且查询的
  // offset 始终严格位于内部。
  const start = Math.max(0, offset - DRAFT_WORD_WINDOW);
  const end = Math.min(text.length, offset + DRAFT_WORD_WINDOW);
  for (const part of getWordSegmenter().segment(text.slice(start, end))) {
    if (start + part.index === offset) return true;
  }
  return false;
}

/**
 * 包含 `index` 处字符的词区间 `[start, end)`：当该字符
 * 类似词字符时取 ICU 分段，否则仅为该字符本身
 * （空白和标点是边界，绝不属于多字符词的一部分）。
 * 删除连续操作以此为可继续消费的范围。
 *
 * 窗口会扩大直到分段不再触碰其边缘：ICU 分词
 * 依赖长度，因此重复汉字串的截断副本与完整草稿
 * 可能切分不同（否则 ±32 的窗口会在接缝处
 * 读到错误的词）。
 */
export function draftWordRangeAt(text: string, index: number): { start: number; end: number } {
  const single = { start: index, end: index + 1 };
  if (index < 0 || index >= text.length) return single;
  const segmenter = getWordSegmenter();
  let radius = DRAFT_WORD_WINDOW;
  for (;;) {
    const windowStart = Math.max(0, index - radius);
    const windowEnd = Math.min(text.length, index + radius);
    for (const part of segmenter.segment(text.slice(windowStart, windowEnd))) {
      const start = windowStart + part.index;
      const end = start + part.segment.length;
      if (start > index || index >= end) continue;
      const clipped =
        (start === windowStart && windowStart > 0) ||
        (end === windowEnd && windowEnd < text.length);
      if (!clipped) return part.isWordLike === true ? { start, end } : single;
      break;
    }
    if (windowStart === 0 && windowEnd === text.length) return single;
    radius = Math.min(radius * 2, text.length);
  }
}
