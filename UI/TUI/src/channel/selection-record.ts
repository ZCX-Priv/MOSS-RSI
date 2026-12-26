// UI/TUI/src/channel/selection-record.ts
/**
 * 从持久用户消息内容重放 IDE 选区指示器。
 * 提交路径（`view/runtime/ide-selection.ts`）追加通道自身
 * 构建的 `<attached-file path="…" selection count="N">` 文本块；
 * 反向解析它属于通道格式知识而非后端知识，
 * 因此它位于需要它的共享投影器旁边。
 */
import type { SelectionAttachment } from '../view/contracts/channel-view';

/**
 * 从持久化的用户消息内容推导对话记录指示器：
 * 提交路径追加的 `<attached-file path="…" selection count="N">` 块
 * 是持久化事件的一部分，因此重放的会话可以重建
 * “Selected N lines from <file>”行，即使内存中的
 * message-id → attachment 映射初始为空。该指示器不得依赖
 * 进程本地状态。
 */
export function replaySelectionAttachment(
  content: readonly unknown[] | undefined,
): SelectionAttachment | undefined {
  if (content === undefined) return undefined;
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue;
    const text = (block as { type?: unknown; text?: unknown }).text;
    if ((block as { type?: unknown }).type !== 'text' || typeof text !== 'string') continue;
    const opened = /^<attached-file path="([^"]+)" selection(?: count="(\d+)")?>\n/.exec(text);
    if (opened === null) continue;
    let closed = text.slice(opened[0].length);
    if (closed.endsWith('</attached-file>')) closed = closed.slice(0, -'</attached-file>'.length);
    // 构建器写入 `body\n</attached-file>`——去掉该换行
    // 闭合标签附带的（换行），否则每个正文都会多计一个幽灵行。
    if (closed.endsWith('\n')) closed = closed.slice(0, -1);
    const lines = closed.split('\n').length;
    // `count` 存在时即为权威值（构建器总是写入它）。
    // 在此字段出现之前持久化的块会回退到旧的尾部启发式，
    // 这会误读正文——其最后一行恰好就是截断标记。
    const counted = opened[2] === undefined ? undefined : Number(opened[2]);
    return {
      lines: counted ?? (closed.endsWith('\n[... truncated]') ? lines - 1 : lines),
      // 反转 escapeSnippetAttr，以便回放的指示器显示路径
      // 与实时版本完全一致（先处理 `&`，避免实体被再次烘焙）。
      path: opened[1]!
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&amp;/g, '&'),
    };
  }
  return undefined;
}
