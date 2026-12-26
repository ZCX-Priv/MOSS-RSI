// UI/ServerUI/src/components/ui/Badge.tsx
import type { ReactNode } from 'react';

type BadgeTone = 'success' | 'danger' | 'warning' | 'info' | 'primary' | 'muted';

interface BadgeProps {
  tone?: BadgeTone;
  children: ReactNode;
  icon?: ReactNode;
  className?: string;
}

export function Badge({ tone = 'muted', children, icon, className = '' }: BadgeProps) {
  return (
    <span className={`badge badge-${tone} ${className}`.trim()}>
      {icon}
      {children}
    </span>
  );
}
