// UI/TUI/src/ink/hooks/useSelection.ts
import { useMemo } from 'react';

import { instances } from '../instances';
import { type FocusMove, type SelectionState, shiftAnchor } from '../selection';
import { useApp } from './useApp';

/**
 * 访问 Ink 实例上的文本选择操作（仅全屏模式）。
 * 禁用全屏模式时返回空操作函数。
 * @returns 绑定到 Ink 实例的选择操作对象：
 *   copy、clear、query、subscribe，以及滚动/键盘操作。
 */
export function useSelection(): {
  copySelection: () => string;
  /** 复制但不清除高亮（用于选择即复制）。 */
  copySelectionNoClear: () => string;
  clearSelection: () => void;
  hasSelection: () => boolean;
  /** 读取原始可变选择状态（用于拖拽滚动）。 */
  getState: () => SelectionState | null;
  /** 订阅选区变更（start/update/finish/clear）。 */
  subscribe: (cb: () => void) => () => void;
  /** 将锚点行移动 dRow，并钳制到 [minRow, maxRow]。 */
  shiftAnchor: (dRow: number, minRow: number, maxRow: number) => void;
  /** 将锚点与焦点同时平移 dRow（键盘滚动：整个选区跟随内容移动）。
   *  被钳制的点会把 col 重置到整行边缘，因为其内容已由
   *  captureScrolledRows 捕获。列重置边界从 ink 实例读取 screen.width。 */
  shiftSelection: (dRow: number, minRow: number, maxRow: number) => void;
  /** 键盘选择扩展（shift+arrow）：移动 focus，anchor 固定。
   *  左/右跨行回绕；上/下在视口边缘钳制。 */
  moveFocus: (move: FocusMove) => void;
  /** 从即将滚出视口的行捕获文本（须在 scrollBy 之前调用，
   *  此时屏幕缓冲区仍保有即将离开的行）。 */
  captureScrolledRows: (firstRow: number, lastRow: number, side: 'above' | 'below') => void;
  /** 设置选区高亮背景色（主题传递；实心背景
   *  取代旧的 SGR-7 反显，使语法高亮在选区下仍可读）。
   *  在挂载时调用一次，并在主题变化时调用。 */
  setSelectionBgColor: (color: string) => void;
} {
  const { stdout } = useApp();
  const ink = instances.get(stdout);
  // 做 memo，以便调用方可安全地在依赖数组中使用返回值。
  // ink 对每个 stdout 是单例 —— 跨渲染稳定。
  return useMemo(() => {
    if (!ink) {
      return {
        copySelection: () => '',
        copySelectionNoClear: () => '',
        clearSelection: () => {},
        hasSelection: () => false,
        getState: () => null,
        subscribe: () => () => {},
        shiftAnchor: () => {},
        shiftSelection: () => {},
        moveFocus: () => {},
        captureScrolledRows: () => {},
        setSelectionBgColor: () => {},
      };
    }
    return {
      copySelection: () => ink.copySelection(),
      copySelectionNoClear: () => ink.copySelectionNoClear(),
      clearSelection: () => ink.clearTextSelection(),
      hasSelection: () => ink.hasTextSelection(),
      getState: () => ink.selection,
      subscribe: (cb: () => void) => ink.subscribeToSelectionChange(cb),
      shiftAnchor: (dRow: number, minRow: number, maxRow: number) =>
        shiftAnchor(ink.selection, dRow, minRow, maxRow),
      shiftSelection: (dRow, minRow, maxRow) => ink.shiftSelectionForScroll(dRow, minRow, maxRow),
      moveFocus: (move: FocusMove) => ink.moveSelectionFocus(move),
      captureScrolledRows: (firstRow, lastRow, side) =>
        ink.captureScrolledRows(firstRow, lastRow, side),
      setSelectionBgColor: (color: string) => ink.setSelectionBgColor(color),
    };
  }, [ink]);
}
