// UI/TUI/src/screens/SessionSupervisor.tsx
// 会话挂载监管：MOSS 的会话由后端统一托管，TUI 不需要进程内监管视图。
// 保留组件名让 Chat 的 lazy 引用成立（永不打开）。
import type React from 'react';

/** 会话监管视图（空实现）。 */
export function SessionSupervisor(_props: Record<string, unknown>): React.ReactElement | null {
  return null;
}
