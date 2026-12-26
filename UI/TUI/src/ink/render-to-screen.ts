// UI/TUI/src/ink/render-to-screen.ts
import { type DOMElement } from './dom';
import { Output } from './output';
import { reconciler } from './reconciler';
import {
  cellAtIndex,
  CellWidth,
  CharPool,
  HyperlinkPool,
  type Screen,
  setCellStyleId,
  type StylePool,
} from './screen';

/** 匹配项在已渲染消息中的位置，相对于消息
 *  自身的边界框（行 0 = 消息顶部）。滚动时保持稳定——
 *  要在真实屏幕上高亮，请加上消息的屏幕行偏移。 */
export type MatchPosition = {
  row: number;
  col: number;
  /** 匹配跨越的单元格数（ASCII 时为 query.length，
   *  查询中有宽字符时更多）。 */
  len: number;
};

// 跨调用共享。池会累积 style/char intern——复用它们
// 意味着后续调用更常命中缓存。根/容器复用节省了
// createContainer 开销（约 1ms）。LegacyRoot：所有工作同步，无调度——

const timing = { reconcile: 0, yoga: 0, paint: 0, scan: 0, calls: 0 };

/** 扫描 Screen 缓冲区中 query 的所有出现位置。返回相对于
 *  缓冲区的位置（行 0 = 缓冲区顶部）。与
 *  applySearchHighlight 相同的单元格跳过逻辑（SpacerTail/SpacerHead/noSelect），
 *  因此位置与浮层高亮所找到的一致。不区分大小写。
 *
 *  供侧向渲染使用：该 Screen 是完整消息（自然高度，
 *  不按视口裁剪）。位置是稳定的——若要在真实屏幕上高亮，
 *  加上消息的屏幕偏移（lo）。
 *
 * @param screen - 要扫描的屏幕缓冲区。
 * @param query - 要搜索的子串，不区分大小写匹配。
 * @returns 相对于缓冲区的匹配位置，或空列表。
 */
export function scanPositions(screen: Screen, query: string): MatchPosition[] {
  const lq = query.toLowerCase();
  if (!lq) return [];
  const qlen = lq.length;
  const w = screen.width;
  const h = screen.height;
  const noSelect = screen.noSelect;
  const positions: MatchPosition[] = [];

  const t0 = performance.now();
  for (let row = 0; row < h; row++) {
    const rowOff = row * w;
    // 与 applySearchHighlight 相同的文本构建。保持同步——或提取
    // 提取到共享辅助函数（待两者都稳定后 TODO）。codeUnitToCell
    // 将 indexOf 位置（LOWERCASED 文本中的码元）映射到单元格
    // colOf 中的索引——代理对（emoji）和多单元小写
    // （土耳其语 İ → i + U+0307）会使 text.length > colOf.length。
    let text = '';
    const colOf: number[] = [];
    const codeUnitToCell: number[] = [];
    for (let col = 0; col < w; col++) {
      const idx = rowOff + col;
      const cell = cellAtIndex(screen, idx);
      if (
        cell.width === CellWidth.SpacerTail ||
        cell.width === CellWidth.SpacerHead ||
        noSelect[idx] === 1
      ) {
        continue;
      }
      const lc = cell.char.toLowerCase();
      const cellIdx = colOf.length;
      for (let i = 0; i < lc.length; i++) {
        codeUnitToCell.push(cellIdx);
      }
      text += lc;
      colOf.push(col);
    }
    // 不重叠 —— 与 applySearchHighlight 相同的步进。
    let pos = text.indexOf(lq);
    while (pos >= 0) {
      const startCi = codeUnitToCell[pos]!;
      const endCi = codeUnitToCell[pos + qlen - 1]!;
      const col = colOf[startCi]!;
      const endCol = colOf[endCi]! + 1;
      positions.push({ row, col, len: endCol - col });
      pos = text.indexOf(lq, pos + qlen);
    }
  }
  timing.scan += performance.now() - t0;

  return positions;
}

/** 在 positions[currentIdx] + rowOffset 处写入 CURRENT（黄色+粗体+下划线）。
 *  其他位置不在此处设置样式——扫描高亮
 *  （带 null 提示的 applySearchHighlight）会为所有可见匹配做反显，
 *  包括这些位置。双层：scan =“你可以去这里”，
 *  position =“你就在这里”。在此再次写反显虽是
 *  无操作（withInverse 幂等）但纯属浪费。
 *
 *  位置是相对于消息的（第 0 行 = 消息顶部）。rowOffset =
 *  消息当前的屏幕顶部（lo）。超出 [0, height) 则裁剪。
 *
 * @param screen - 要设置样式的屏幕缓冲区。
 * @param stylePool - 提供当前匹配变换的样式池。
 * @param positions - 相对于消息的匹配位置。
 * @param rowOffset - 消息当前的屏幕顶部行。
 * @param currentIdx - 要高亮的匹配在 positions 中的索引。
 * @returns 写入高亮时返回 true，越界时返回 false。
 */
export function applyPositionedHighlight(
  screen: Screen,
  stylePool: StylePool,
  positions: MatchPosition[],
  rowOffset: number,
  currentIdx: number,
): boolean {
  if (currentIdx < 0 || currentIdx >= positions.length) return false;
  const p = positions[currentIdx]!;
  const row = p.row + rowOffset;
  if (row < 0 || row >= screen.height) return false;
  const transform = (id: number) => stylePool.withCurrentMatch(id);
  const rowOff = row * screen.width;
  for (let col = p.col; col < p.col + p.len; col++) {
    if (col < 0 || col >= screen.width) continue;
    const cell = cellAtIndex(screen, rowOff + col);
    setCellStyleId(screen, col, row, transform(cell.styleId));
  }
  return true;
}
