// UI/TUI/src/ink/hooks/useTerminalFocus.ts
import { useContext } from 'react';

import { TerminalFocusContext } from '../components/TerminalFocusContext';

/**
 * 检查终端是否拥有焦点的 Hook。
 *
 * 使用 DECSET 1004 焦点报告 —— 终端在获得或失去焦点时
 * 会发送转义序列。这些由 Ink 自动处理，
 * 并从 useInput 中过滤掉。
 *
 * @returns 终端拥有焦点（或焦点状态未知）时为 true
 */
export function useTerminalFocus(): boolean {
  const { isTerminalFocused } = useContext(TerminalFocusContext);
  return isTerminalFocused;
}
