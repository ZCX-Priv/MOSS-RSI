// UI/ServerUI/src/components/ui/SettingRow.tsx
import type { ReactNode } from 'react';

interface SettingRowProps {
  label: string;
  description?: ReactNode;
  badge?: ReactNode;
  control: ReactNode;
  stacked?: boolean;
  wide?: boolean;
}

export function SettingRow({
  label,
  description,
  badge,
  control,
  stacked = false,
  wide = false,
}: SettingRowProps) {
  return (
    <div className={`setting-row${stacked ? ' stacked' : ''}`}>
      <div className="setting-info">
        <div className="setting-label">
          <span>{label}</span>
          {badge}
        </div>
        {description !== undefined && <div className="setting-desc">{description}</div>}
      </div>
      <div className={`setting-control${wide ? ' wide' : ''}`}>{control}</div>
    </div>
  );
}
