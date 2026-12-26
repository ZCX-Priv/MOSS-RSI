// UI/TUI/src/components/preview-rows.ts
/**
 * 按行预算裁剪的预览文本——用于流式内面板的共享约束，
 * 这些面板在交互尾部上方显示后端撰写的文本
 * （审批的命令/原因/标题、问卷的问题/详情）。
 *
 * 这些面板位于底部装饰区且 `flexShrink: 0`，所以其高度
 * 就是内容高度：无界文本会把选项行和按键
 * 提示挤出视口，而渲染器会裁剪屏幕以下的行——
 * 用户看到一墙命令文本却没有任何可回答的按钮（#1664）。先按
 * 真实内容宽度折行才能让预算准确：在 `wrap="wrap"` 下统计
 * `split('\n')` 行会低估每个长行。
 *
 * 调用方为每个条目渲染一行，当 `omitted > 0` 时再渲染省略标记。
 * `rows.length + (omitted > 0 ? 1 : 0)` 永不超过
 * `maxRows`，调用方可以从其预算中减去该值。
 */
import { wrapText } from '../ink/wrap-text';
import type { ScrollBoxHandle } from '../ui';

/** 立即翻页：键盘导航不得留下排队的滚轮运动。 */
export function pagePreview(scroll: ScrollBoxHandle | null, direction: -1 | 1): void {
  if (scroll === null) return;
  const rows = scroll.getViewportHeight();
  const maxTop = Math.max(0, scroll.getFreshScrollHeight() - rows);
  const next = scroll.getScrollTop() + direction * Math.max(1, rows - 1);
  scroll.scrollTo(Math.max(0, Math.min(maxTop, next)));
}

export interface PreviewRowView {
  /** 要绘制的显示行，每行最多 `cells` 宽，按顺序排列。 */
  readonly rows: readonly string[];
  /** 未纳入预算的源行（0 = 未裁剪任何内容）。 */
  readonly omitted: number;
}

/**
 * 将 `text` 换行到 `cells` 个显示单元格，并最多保留 `maxRows` 行，
 * 当有内容被截断时为省略标记保留最后一行。
 *
 * @param text - 后端文本（可能包含换行、宽字符、ANSI）。
 * @param cells - 以显示单元格计的内容宽度（该行的真实宽度）。
 * @param maxRows - 此块可占用的行数，包含标记（≥1）。
 */
export function clipPreviewRows(text: string, cells: number, maxRows: number): PreviewRowView {
  // wrapText 在 `cells` 处硬换行，因此返回的每一行都恰好渲染为
  // 一行（Text 节点会重新换行，但每一行已经适配）。
  const rows = wrapText(text, Math.max(1, Math.floor(cells)), 'wrap').split('\n');
  const budget = Math.max(1, Math.floor(maxRows));
  if (rows.length <= budget) return { rows, omitted: 0 };
  // 只有一行的预算只能说“还有更多”；两行可以展示第一
  // 行加标记，等等。
  const shown = budget >= 2 ? rows.slice(0, budget - 1) : [];
  return { rows: shown, omitted: rows.length - shown.length };
}
