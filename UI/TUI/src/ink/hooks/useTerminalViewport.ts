// UI/TUI/src/ink/hooks/useTerminalViewport.ts
import { useCallback, useContext, useLayoutEffect, useRef } from 'react';

import { TerminalSizeContext } from '../components/TerminalSizeContext';
import type { DOMElement } from '../dom';

type ViewportEntry = {
  /**
   * 该元素当前是否位于终端视口内
   */
  isVisible: boolean;
};

/**
 * 检测组件是否位于终端视口内的 Hook。
 *
 * 返回一个回调 ref 和一个视口 entry 对象。
 * 将 ref 附加到要追踪的组件上。
 *
 * entry 在布局阶段（useLayoutEffect）更新，因此调用方
 * 在渲染时总能读到最新值。可见性变化本身不会触发
 * 重渲染——因其他原因（如动画 tick、状态变化）重渲染的调用方
 * 会自然获取到最新值。
 * 这避免了与其他同样调用 setState 的布局 effect
 * 组合时产生无限更新循环。
 *
 * @example
 * const [ref, entry] = useTerminalViewport()
 * return <Box ref={ref}><Animation enabled={entry.isVisible}>...</Animation></Box>
 * @returns 一个元组：要附加到被追踪元素的 ref 回调，
 *   以及当前视口 entry 对象。
 */
export function useTerminalViewport(): [
  ref: (element: DOMElement | null) => void,
  entry: ViewportEntry,
] {
  const terminalSize = useContext(TerminalSizeContext);
  const elementRef = useRef<DOMElement | null>(null);
  const entryRef = useRef<ViewportEntry>({ isVisible: true });

  const setElement = useCallback((el: DOMElement | null) => {
    elementRef.current = el;
  }, []);

  // 每次渲染都会运行，因为 yoga 布局值可能变化
  // 而 React 并不知情。仅更新 ref — 不调用 setState
  // 以避免提交阶段中的级联重新渲染。
  // 每次重新遍历 DOM 祖先链，以避免持有陈旧的
  // yoga 树重建后的引用。
  useLayoutEffect(() => {
    const element = elementRef.current;
    if (!element?.yogaNode || !terminalSize) {
      return;
    }

    const height = element.yogaNode.getComputedHeight();
    // 当收窄表面……时使用 screenRows（真实视口高度）
    // 为布局收缩了上下文；否则为普通行。
    const rows = terminalSize.screenRows ?? terminalSize.rows;

    // 遍历 DOM 父链（而非 yoga.getParent()），以便检测
    // 滚动容器并减去其 scrollTop。Yoga 计算布局
    // 位置且不带滚动偏移——scrollTop 在渲染时应用。
    // 否则，ScrollBox 内 yoga 位置超过
    // terminalRows 的元素即使滚动到视野内也会被视为离屏
    // （例如全屏模式下消息累积到足够多后的 spinner）。
    let absoluteTop = element.yogaNode.getComputedTop();
    let parent: DOMElement | undefined = element.parentNode;
    let root = element.yogaNode;
    while (parent) {
      if (parent.yogaNode) {
        absoluteTop += parent.yogaNode.getComputedTop();
        root = parent.yogaNode;
      }
      // scrollTop 只在滚动容器上设置（由 ScrollBox + renderer）。
      // 非滚动节点的 scrollTop 为 undefined → 假值快速路径。
      if (parent.scrollTop) absoluteTop -= parent.scrollTop;
      parent = parent.parentNode;
    }

    // 只有根的高度重要
    const screenHeight = root.getComputedHeight();

    const bottom = absoluteTop + height;
    // 当内容溢出视口（screenHeight > rows）时，
    // 帧末尾恢复光标会将额外一行滚入回滚缓冲区。
    // log-update.ts 用 scrollbackRows = viewportY + 1 来计入这一点。
    // 我们必须匹配，否则位于边界处的元素会被视为
    // 此处为 "visible"（动画持续运行），但其行被视为
    // 被 log-update 回滚（内容变化 → 完全重置 → 闪烁）。
    const cursorRestoreScroll = screenHeight > rows ? 1 : 0;
    const viewportY = Math.max(0, screenHeight - rows) + cursorRestoreScroll;
    const viewportBottom = viewportY + rows;
    const visible = bottom > viewportY && absoluteTop < viewportBottom;

    if (visible !== entryRef.current.isVisible) {
      entryRef.current = { isVisible: visible };
    }
  });

  return [setElement, entryRef.current];
}
