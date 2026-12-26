// UI/TUI/src/ink/widest-line.ts
import { lineWidth } from './line-width-cache';

/**
 * 获取字符串中最宽一行的显示宽度。
 * @param string - 要测量的文本，可能包含换行。
 * @returns 所有行中的最大显示宽度。
 */
export function widestLine(string: string): number {
  let maxWidth = 0;
  let start = 0;

  while (start <= string.length) {
    const end = string.indexOf('\n', start);
    const line = end === -1 ? string.substring(start) : string.substring(start, end);

    maxWidth = Math.max(maxWidth, lineWidth(line));

    if (end === -1) break;
    start = end + 1;
  }

  return maxWidth;
}
