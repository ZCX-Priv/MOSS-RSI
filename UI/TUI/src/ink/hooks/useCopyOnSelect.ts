// UI/TUI/src/ink/hooks/useCopyOnSelect.ts
import { useEffect, useRef } from 'react';

import { hasSelection } from '../selection';
import { useSelection } from './useSelection';

/**
 * 选择即复制：当拖拽结束（或双击/三击，或 shift+arrow 扩展产生选区）时，
 * 将选中文本复制到剪贴板——OSC 52 加原生工具回退——并保留高亮，
 * 直到用户清除或替换选区。
 *
 * 实现为订阅而非鼠标释放钩子，使所有完成选区的路径（释放、丢失释放恢复、
 * 失焦恢复、多击、键盘扩展）都汇入同一个 `notifySelectionChange`，
 * 且每次完成只触发一次复制。
 *
 * 全屏模式外为空操作：没有鼠标追踪就永远不可能有选区，且没有 Ink 实例时
 * `useSelection` 返回桩函数。在应用根附近挂载一次（例如 Chat）——复制本身
 * 以 `hasSelection` 为条件，因此常驻挂载的钩子每次选区通知只付出一个空回调。
 * @param onCopied - 每次成功复制后以复制的文本调用（例如显示 toast）。
 *   存储在 ref 中，因此内联闭包即可，且绝不会重新订阅。
 * @param onRefused - 当选区被标记为过期（其行在高亮期间被原地替换）时调用：
 *   高亮被清除且不复制任何内容——调用方应告诉用户原因（例如
 *   "content changed, copy cancelled"），而不是保持沉默。
 */
export function useCopyOnSelect(onCopied?: (text: string) => void, onRefused?: () => void): void {
  const { subscribe, getState, copySelectionNoClear } = useSelection();
  const onCopiedRef = useRef(onCopied);
  onCopiedRef.current = onCopied;
  const onRefusedRef = useRef(onRefused);
  onRefusedRef.current = onRefused;
  useEffect(() => {
    let copiedRevision = -1;
    return subscribe(() => {
      const state = getState();
      // 拖拽中途通知（每个移动事件）跳过复制；该
      // 释放通知到达时 isDragging 已被清除。
      if (state && !state.isDragging && hasSelection(state)) {
        // 保留的选择可能收到重复的释放通知。
        // 每次完成复制一次，包括对同一文本的新手势。
        if (copiedRevision === state.settledRevision) return;
        copiedRevision = state.settledRevision;
        if (state.stale) {
          // copySelectionNoClear 清除陈旧高亮；其内部复制
          // 被拒绝（空），因此没有……时唯一用户可见的效果
          // 此分支会导致高亮无缘无故消失。
          copySelectionNoClear();
          onRefusedRef.current?.();
          return;
        }
        const text = copySelectionNoClear();
        if (text) onCopiedRef.current?.(text);
      }
    });
  }, [subscribe, getState, copySelectionNoClear]);
}
