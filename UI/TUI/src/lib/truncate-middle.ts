// UI/TUI/src/lib/truncate-middle.ts
import { stringWidth } from '../ink/string-width';
import { truncateToWidth } from '../ink/truncate-to-width';

/**
 * 将 `text` 缩短到最多 `maxWidth` 个终端单元格：用 `…`
 * 替换其中间部分，保留头部与尾部。路径保留其根与
 * 文件名；文件名保留其主干开头与扩展名。
 * 宽度以显示单元格计（CJK 宽字符计为两个），绝不
 * 按字符串长度。
 */
export function truncateMiddle(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (stringWidth(text) <= maxWidth) return text;
  // 省略号固定 3 格（ASCII `...`）：宽度不足时直接截断，不留半个省略号。
  if (maxWidth <= 3) return truncateToWidth(text, maxWidth);
  const ELLIPSIS_WIDTH = 3;
  const tailBudget = Math.floor((maxWidth - ELLIPSIS_WIDTH) / 2);
  const headBudget = maxWidth - ELLIPSIS_WIDTH - tailBudget;
  const chars = Array.from(text);
  let tail = '';
  for (let index = chars.length - 1; index >= 0; index -= 1) {
    const next = chars[index] + tail;
    if (stringWidth(next) > tailBudget) break;
    tail = next;
  }
  return `${truncateToWidth(text, headBudget)}...${tail}`;
}
