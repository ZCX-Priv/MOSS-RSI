// UI/TUI/src/lib/narration.ts
/**
 * 从助手文本中剥离 `⏵` 自述行。
 * moss-working-activity 的叙述契约会在回复最顶部放置恰好一行 `⏵`；
 * 实时工作行已经展示它，因此
 * 在对话记录中再次显示会造成重复。只检查第一行
 * ——该契约每条回复只允许一行 `⏵`。
 * @param text - 要剥离的助手文本。
 * @returns 去掉开头 `⏵` 叙述行后的文本。
 */
export function stripNarration(text: string): string {
  const newline = text.indexOf('\n');
  const firstLine = newline === -1 ? text : text.slice(0, newline);
  if (!firstLine.trimStart().startsWith('>')) return text;
  return newline === -1 ? '' : text.slice(newline + 1).replace(/^\n+/, '');
}
