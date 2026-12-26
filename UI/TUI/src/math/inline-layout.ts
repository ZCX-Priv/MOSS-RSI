// UI/TUI/src/math/inline-layout.ts
/**
 * 行内公式以终端图片呈现的段落行布局。
 *
 * 每个公式由一段与其图片等宽的占位字符代替（每个公式一个私用区码点，
 * 以便相邻公式保持可区分），格式化后的段落由 <Text> 所用的同一个
 * `wrapText` 换行。占位段不含空格，因此作为一个不可断开的词换行：
 * 公式绝不会跨行拆分。显示辅助函数会隐藏被挤过整行的分隔符，
 * 而不改变行数。随后每个换行后的行被切成 ANSI 平衡的文本片段
 * （sliceAnsi 会重新打开切口跨越的样式和链接），图片槽位则
 * 位于片段之间。纯函数：不依赖 React，也不依赖终端。
 */
import stripAnsi from 'strip-ansi';

import { stringWidth } from '../ink/string-width';
import { wrapTextLines } from '../ink/wrap-text';
import { sliceAnsi } from '../lib/slice-ansi';

/** 第一个占位码点（私用区，宽度 1）。 */
const PLACEHOLDER_BASE = 0xe000;
/** 一个段落可布局为图像的公式数；其余保留 Unicode。 */
export const INLINE_MEDIA_MAX = 0x1000;

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' });

type InlinePiece =
  | { readonly kind: 'text'; readonly text: string; readonly width: number }
  | { readonly kind: 'media'; readonly index: number; readonly columns: number };

export type InlineRow = {
  readonly pieces: readonly InlinePiece[];
  /** 该行内容跨越的列数。 */
  readonly width: number;
  /** 该行延续上一行（是换行折行，而不是源码中的换行符）。 */
  readonly continuation: boolean;
  /** 在完整行边界处省略的分隔符；复制时恢复它。 */
  readonly gap: boolean;
};

/** 代表公式 `index` 的占位 run，宽 `columns` 个单元格。 */
export function inlineMediaPlaceholder(index: number, columns: number): string {
  if (!Number.isInteger(index) || index < 0 || index >= INLINE_MEDIA_MAX) {
    throw new RangeError(`inline media index out of range: ${index}`);
  }
  return String.fromCodePoint(PLACEHOLDER_BASE + index).repeat(Math.max(1, columns));
}

/**
 * 将 `formatted`（包含 `columns.length` 个公式占位运行的 ANSI 文本）
 * 换行到 `width`，并将每一行拆分为文本和媒体片段。
 * 当某个公式无法在一行内保持完整时返回 undefined——其
 * 运行被硬换行拆分（宽于该行）或出现多次
 * ——这样调用方改为保留纯文本渲染。
 */
export function layoutInlineMedia(
  formatted: string,
  width: number,
  columns: readonly number[],
): InlineRow[] | undefined {
  if (width < 1) return undefined;
  const seen = new Set<number>();
  const rows: InlineRow[] = [];
  for (const { text: line, continuation, gap } of wrapTextLines(formatted, width)) {
    const pieces: InlinePiece[] = [];
    const plain = stripAnsi(line);
    let column = 0;
    let textStart = 0;
    let run: { index: number; start: number } | undefined;
    const flushText = (end: number): void => {
      if (end <= textStart) return;
      const text = sliceAnsi(line, textStart, end);
      pieces.push({ kind: 'text', text, width: end - textStart });
    };
    const closeRun = (): boolean => {
      if (run === undefined) return true;
      const length = column - run.start;
      if (seen.has(run.index) || length !== columns[run.index]) return false;
      seen.add(run.index);
      pieces.push({ kind: 'media', index: run.index, columns: length });
      textStart = column;
      run = undefined;
      return true;
    };
    for (const { segment: char } of graphemes.segment(plain)) {
      const code = char.codePointAt(0)!;
      const index = code - PLACEHOLDER_BASE;
      const isMedia = index >= 0 && index < columns.length;
      if (run !== undefined && (!isMedia || index !== run.index) && !closeRun()) return undefined;
      if (isMedia && run === undefined) {
        flushText(column);
        run = { index, start: column };
      }
      column += isMedia ? 1 : stringWidth(char);
    }
    if (!closeRun()) return undefined;
    flushText(column);
    rows.push({ pieces, width: column, continuation, gap });
  }
  return seen.size === columns.length ? rows : undefined;
}
