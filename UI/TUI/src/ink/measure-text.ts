// UI/TUI/src/ink/measure-text.ts
import { lineWidth } from './line-width-cache';

type Output = {
  width: number;
  height: number;
};

/**
 * 单遍测量换行后文本的尺寸。
 * @param text - 要测量的文本。
 * @param maxWidth - 以列为单位的换行宽度；非正数或无穷大禁用换行。
 * @returns 最宽行的宽度与视觉行数。
 */
function measureText(text: string, maxWidth: number): Output {
  if (text.length === 0) {
    return {
      width: 0,
      height: 0,
    };
  }

  // 无限或非正宽度表示不换行——每一行就是一个视觉行。
  // 必须在循环前检查，因为 Math.ceil(w / Infinity) = 0。
  const noWrap = maxWidth <= 0 || !Number.isFinite(maxWidth);

  let height = 0;
  let width = 0;
  let start = 0;

  while (start <= text.length) {
    const end = text.indexOf('\n', start);
    const line = end === -1 ? text.substring(start) : text.substring(start, end);

    const w = lineWidth(line);
    width = Math.max(width, w);

    if (noWrap) {
      height++;
    } else {
      height += w === 0 ? 1 : Math.ceil(w / maxWidth);
    }

    if (end === -1) break;
    start = end + 1;
  }

  return { width, height };
}

export { measureText };
