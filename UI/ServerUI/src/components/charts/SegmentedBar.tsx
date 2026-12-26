// UI/ServerUI/src/components/charts/SegmentedBar.tsx
import { formatBytes } from '../../lib/format';

export interface SegmentItem {
  key: string;
  label: string;
  bytes: number;
  color: string;
}

interface SegmentedBarProps {
  items: SegmentItem[];
}

export function SegmentedBar({ items }: SegmentedBarProps) {
  const total = items.reduce((sum, item) => sum + Math.max(0, item.bytes), 0);
  return (
    <div>
      <div className="segmented-bar" role="img" aria-label="磁盘占用分类">
        {total > 0 ? (
          items.map((item) => {
            const width = (Math.max(0, item.bytes) / total) * 100;
            if (width <= 0) return null;
            return (
              <div
                key={item.key}
                className="segmented-bar-segment"
                style={{ width: `${width}%`, backgroundColor: item.color }}
                title={`${item.label}: ${formatBytes(item.bytes)}`}
              />
            );
          })
        ) : (
          <div
            className="segmented-bar-segment"
            style={{ width: '100%', backgroundColor: 'var(--border)' }}
          />
        )}
      </div>
      <div className="legend-grid">
        {items.map((item) => (
          <div key={item.key} className="legend-grid-item">
            <span className="legend-swatch" style={{ backgroundColor: item.color }} />
            <span className="legend-grid-name">{item.label}</span>
            <span className="legend-grid-value">{formatBytes(item.bytes)}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
