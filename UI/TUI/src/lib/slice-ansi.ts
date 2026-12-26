// UI/TUI/src/lib/slice-ansi.ts
import {
  type AnsiCode,
  ansiCodesToString,
  reduceAnsiCodes,
  tokenize,
  undoAnsiCodes,
} from '@alcalzone/ansi-tokenize';

import { stringWidth } from '../ink/string-width';

// 如果某 code 的 code 等于其 endCode，则它是“结束码”（例如超链接关闭）
function isEndCode(code: AnsiCode): boolean {
  return code.code === code.endCode;
}

// 过滤为仅包含 "start codes"（不含 end codes）
function filterStartCodes(codes: AnsiCode[]): AnsiCode[] {
  return codes.filter((c) => !isEndCode(c));
}

/**
 * 对包含 ANSI 转义码的字符串进行切片。
 *
 * 与 slice-ansi 包不同，此实现能正确处理 OSC 8 超链接
 * 序列，因为 @alcalzone/ansi-tokenize 会正确分词它们。
 * @param str - 要切片的 ANSI 字符串。
 * @param start - 以显示单元为单位的起始偏移。
 * @param end - 以显示单元为单位的结束偏移；默认为 `str` 的末尾。
 * @returns 切片后的字符串，保留其 ANSI 样式。
 */
export function sliceAnsi(str: string, start: number, end?: number): string {
  // 不要向 tokenize 传 `end`——它按码元计数，而非显示单元格，
  // 因此对含零宽组合标记的文本会提前丢弃 token。
  const tokens = tokenize(str);
  let activeCodes: AnsiCode[] = [];
  let position = 0;
  let result = '';
  let include = false;

  for (const token of tokens) {
    // 按显示宽度推进，而非码元。组合标记（天城文
    // matras、virama、变音符号）宽度为 0——通过 .length 计数它们
    // 提前越过 `end` 推进位置并截断切片。调用方
    // 以显示单元格传入 start/end（通过 stringWidth），因此位置必须
    // 跟踪相同的单位。
    const width =
      token.type === 'ansi' || token.type === 'control'
        ? 0
        : token.fullWidth
          ? 2
          : stringWidth(token.value);

    // 在尾随零宽标记之后断行——组合标记附着到
    // 前一个基础字符，因此 "भा"（भ + ा，1 个显示单元格）在……切片
    // end=1 必须包含 ा。在……之前按 position >= end 断开会
    // 零宽检查会丢弃它并让 भ 单独渲染。ANSI 码是
    // 宽度 0 但绝不能在 end 之后包含（它们开启新的样式运行
    // 会泄漏进撤销序列），因此也要按字符类型设门控。该
    // !include 保护确保空切片（start===end）即使……仍为空
    // 当字符串以零宽字符开头（BOM、ZWJ）时。
    if (end !== undefined && position >= end) {
      if (token.type === 'ansi' || width > 0 || !include) break;
    }

    if (token.type === 'ansi') {
      activeCodes.push(token);
      if (include) {
        // 在切片期间发出所有 ANSI 码
        result += token.code;
      }
    } else {
      if (!include && position >= start) {
        // 跳过起始边界处的前导零宽标记——它们属于
        // 到左半部分的前一个基字符。没有这一点，
        // 标记会出现在两半中：left+right ≠ original。仅适用于
        // 当 start > 0 时（否则没有前一个字符来拥有它）。
        if (start > 0 && width === 0) continue;
        include = true;
        // 归约并过滤，只保留活动的起始码
        activeCodes = filterStartCodes(reduceAnsiCodes(activeCodes));
        result = ansiCodesToString(activeCodes);
      }

      if (include) {
        // 控制码携带 `code`（而非 `value`）；逐字节保留它们。
        result += token.type === 'control' ? token.code : token.value;
      }

      position += width;
    }
  }

  // 仅撤销仍然活动的起始码
  const activeStartCodes = filterStartCodes(reduceAnsiCodes(activeCodes));
  result += ansiCodesToString(undoAnsiCodes(activeStartCodes));
  return result;
}

/**
 * 将 ANSI 字符串切到最多 `maxWidth` 个显示单元格。不同于裸
 * `sliceAnsi(str, 0, maxWidth)`，跨越结束边界的宽簇会
 * 被丢弃，而不是返回 `maxWidth + 1` 个单元格。
 * @param str - 要切片的 ANSI 字符串。
 * @param maxWidth - 允许的最大显示单元格数。
 * @returns 适配后的切片（可能为空）。
 */
export function sliceAnsiFit(str: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  const sliced = sliceAnsi(str, 0, maxWidth);
  return stringWidth(sliced) > maxWidth ? sliceAnsi(str, 0, maxWidth - 1) : sliced;
}
