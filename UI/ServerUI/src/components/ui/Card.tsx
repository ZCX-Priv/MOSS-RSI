// UI/ServerUI/src/components/ui/Card.tsx
import type { ReactNode } from 'react';

interface CardProps {
  title?: ReactNode;
  subtitle?: ReactNode;
  actions?: ReactNode;
  children: ReactNode;
  footer?: ReactNode;
  flush?: boolean;
  className?: string;
}

export function Card({
  title,
  subtitle,
  actions,
  children,
  footer,
  flush = false,
  className = '',
}: CardProps) {
  return (
    <section className={`card ${className}`.trim()}>
      {title !== undefined && (
        <header className="card-header">
          <div className="card-title-wrap">
            <h2 className="card-title">{title}</h2>
            {subtitle !== undefined && <span className="card-subtitle">{subtitle}</span>}
          </div>
          {actions !== undefined && <div className="card-actions">{actions}</div>}
        </header>
      )}
      <div className={`card-body${flush ? ' flush' : ''}`}>{children}</div>
      {footer !== undefined && <footer className="card-footer">{footer}</footer>}
    </section>
  );
}
