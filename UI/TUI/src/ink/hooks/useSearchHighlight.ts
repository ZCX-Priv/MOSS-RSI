// UI/TUI/src/ink/hooks/useSearchHighlight.ts
import { useContext, useMemo } from 'react';

import { StdinContext } from '../components/stdin-context';
import type { DOMElement } from '../dom';
import { instances } from '../instances';
import type { MatchPosition } from '../render-to-screen';

/**
 * 在 Ink 实例上设置搜索高亮查询。非空 → 下一帧将所有
 * 可见匹配反显（SGR 7，屏幕缓冲区叠加，
 * 与选区相同的损伤机制）。空 → 清除。
 *
 * 这是屏幕空间的高亮——匹配的是渲染后的文本，而非
 * 源消息文本。适用于任何可见内容（bash 输出、文件路径、
 * 错误消息），无论它来自消息树中的何处。
 * 在源文本中匹配但在渲染时被截断/省略的查询
 * 不会高亮；这是可接受的——我们高亮你所看到的。
 * @returns 一个控制搜索高亮的对象：`setQuery` 设置
 *   查询，`scanElement` 扫描 DOM 子树查找匹配，`setPositions`
 *   驱动基于位置的高亮。
 */
export function useSearchHighlight(): {
  setQuery: (query: string) => void;
  /** 将现有 DOM 子树（来自主树）按其自然高度绘制到一个全新的 Screen
   *  并扫描。位置相对于元素（行 0 = 元素顶部）。零上下文重复——该元素
   *  就是用所有真实 provider 构建的那个。 */
  scanElement: (el: DOMElement) => MatchPosition[];
  /** 基于位置的“当前”高亮。每一帧在 positions[currentIdx] + rowOffset
   *  处写入黄色。扫描高亮（对所有匹配项反显）仍会运行——本高亮叠加在其上。
   *  rowOffset 跟随滚动；positions 保持稳定（相对于消息）。null 表示清除。 */
  setPositions: (
    state: {
      positions: MatchPosition[];
      rowOffset: number;
      currentIdx: number;
    } | null,
  ) => void;
} {
  useContext(StdinContext); // 为 hook 规则锚定到 App 子树
  const ink = instances.get(process.stdout);
  return useMemo(() => {
    if (!ink) {
      return {
        setQuery: () => {},
        scanElement: () => [],
        setPositions: () => {},
      };
    }
    return {
      setQuery: (query: string) => ink.setSearchHighlight(query),
      scanElement: (el: DOMElement) => ink.scanElementSubtree(el),
      setPositions: (state) => ink.setSearchPositions(state),
    };
  }, [ink]);
}
