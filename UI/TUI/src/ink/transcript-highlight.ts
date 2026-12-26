// UI/TUI/src/ink/transcript-highlight.ts
import { cellAtIndex, CellWidth, type Screen, setCellStyleId, type StylePool } from './screen';

/**
 * 通过反转单元格样式（SGR 7）高亮屏幕缓冲区中 `query` 的所有可见出现位置。
 * 渲染后执行，与 applySelectionOverlay 相同的 damage 追踪机制——
 * diff 会把高亮单元格当作普通变化拾取，LogUpdate 保持为纯 diff 引擎。
 *
 * 不区分大小写。通过为每行构建“字符到列”映射来处理宽字符（CJK、emoji）——
 * 存在宽字符时第 N 个字符不在第 N 列（每个占 2 个单元格：head + SpacerTail）。
 *
 * 此处只做反转——没有“当前匹配”逻辑。黄色的当前匹配叠加层由
 * applyPositionedHighlight（render-to-screen.ts）单独处理，它使用从目标消息
 * DOM 子树扫描出的位置在其上绘制。
 *
 * 若有任何匹配被高亮则返回 true（damage 门控——为 true 时调用方强制全帧
 * damage）。
 * @param screen - 要搜索并更新的屏幕缓冲区。
 * @param query - 不区分大小写的搜索文本；空查询为空操作。
 * @param stylePool - 提供反转样式 id 的样式池。
 * @returns 当至少一个出现位置被高亮时返回 true。
 */
export function applySearchHighlight(screen: Screen, query: string, stylePool: StylePool): boolean {
  if (!query) return false;
  const lq = query.toLowerCase();
  const qlen = lq.length;
  const w = screen.width;
  const noSelect = screen.noSelect;
  const height = screen.height;

  let applied = false;
  for (let row = 0; row < height; row++) {
    const rowOff = row * w;
    // 构建行文本（已转小写）+ code-unit→cell-index 映射。
    // 三种跳过条件，均与 setCellStyleId /
    // extractRowText (selection.ts):
    //   - SpacerTail：宽字符的第 2 个单元格，没有自己的字符
    //   - SpacerHead：宽字符换行时的行尾填充
    //   - noSelect：装订线（⎿、行号）— 与……相同的排除
    //     applySelectionOverlay。"高亮你所看到的"仍适用于
    //     内容；装订线不是搜索目标。
    // 逐字符转小写（而非最后对拼接字符串转）意味着
    // codeUnitToCell 映射小写化文本中的位置 — U+0130
    // （土耳其语 İ）小写化为 2 个码元，因此将拼接后的
    // 字符串会使 indexOf 位置与映射失步。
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

    let pos = text.indexOf(lq);
    while (pos >= 0) {
      applied = true;
      const startCi = codeUnitToCell[pos]!;
      const endCi = codeUnitToCell[pos + qlen - 1]!;
      for (let ci = startCi; ci <= endCi; ci++) {
        const col = colOf[ci]!;
        const cell = cellAtIndex(screen, rowOff + col);
        setCellStyleId(screen, col, row, stylePool.withInverse(cell.styleId));
      }
      // 非重叠推进（less/vim/grep/Ctrl+F）。pos+1 会找到
      // 'aaa' 中位置 0 和 1 的 'aa' → 单元格 1 双重反转。
      pos = text.indexOf(lq, pos + qlen);
    }
  }

  return applied;
}
