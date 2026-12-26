// UI/TUI/src/components/MigratePicker.tsx
// 外部 Agent 会话导入面板：MOSS 首版不展示（后端 /api/migration 管理），
// 组件保留空实现让 Chat 的 lazy 引用成立。
import type React from 'react';

export function MigratePicker(_props: Record<string, unknown>): React.ReactElement | null {
  return null;
}

export function MigrateConfirm(_props: Record<string, unknown>): React.ReactElement | null {
  return null;
}
