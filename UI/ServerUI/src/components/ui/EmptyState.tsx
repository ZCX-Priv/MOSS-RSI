// UI/ServerUI/src/components/ui/EmptyState.tsx
import type { ReactNode } from 'react';

interface EmptyStateProps {
  icon?: ReactNode;
  title?: string;
  description?: string;
}

export function EmptyState({ icon, title = '暂无数据', description }: EmptyStateProps) {
  return (
    <div className="empty-state">
      {icon}
      <span>{title}</span>
      {description && <span>{description}</span>}
    </div>
  );
}
