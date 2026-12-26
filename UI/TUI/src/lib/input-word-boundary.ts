// UI/TUI/src/lib/input-word-boundary.ts
/** 上一个以空白分隔的词起点（readline Alt+B / Ctrl+W）。 */
export function wordBoundaryLeft(text: string, cursor: number): number {
  let index = cursor;
  while (index > 0 && /\s/.test(text[index - 1]!)) index--;
  while (index > 0 && !/\s/.test(text[index - 1]!)) index--;
  return index;
}

/** 下一个以空白分隔的单词起始位置（readline Alt+F）。 */
export function wordBoundaryRight(text: string, cursor: number): number {
  let index = cursor;
  while (index < text.length && !/\s/.test(text[index]!)) index++;
  while (index < text.length && /\s/.test(text[index]!)) index++;
  return index;
}
