// UI/TUI/src/trajectory/window.ts
/**
 * 全屏场景和侧面板共享的账本开窗：两者都恰好绘制一个视口高度的行，
 * 并保持焦点行可见，因此一万行的会话与十行的会话每帧成本相同。
 * 性质（verify-trajectory-xl）：
 *
 * - 窗口高 rows 行（或列表允许的高度）；
 * - 焦点行位于其中，空间允许时居中；
 * - 窗口从不始于 0 之前，也不越过最后一整页；
 * - 空列表开窗为 (0, rows) 且不绘制任何内容。
 */

/**
 * 以光标为中心的账本窗口。
 *
 * @param count - （可能经过过滤的）行列表长度。
 * @param cursor - 聚焦的行索引（在此处钳制；过滤收窄列表后，
 *   调用方可能会在一帧内持有过期的光标）。
 * @param rows - 视口行预算（>= 1）。
 * @returns start = 首个绘制的行索引，end = 最后一个之后的位置
 *   （可能超过 count；按 end 切片始终安全）。
 */
export function ledgerWindow(
  count: number,
  cursor: number,
  rows: number,
): { start: number; end: number } {
  const height = Math.max(1, rows);
  const clamped = count === 0 ? 0 : Math.max(0, Math.min(cursor, count - 1));
  const start = Math.max(
    0,
    Math.min(clamped - Math.floor(height / 2), Math.max(0, count - height)),
  );
  return { start, end: start + height };
}
