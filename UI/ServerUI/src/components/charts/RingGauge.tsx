// UI/ServerUI/src/components/charts/RingGauge.tsx
import { clamp } from '../../lib/format';

interface RingGaugeProps {
  percent: number;
  size?: number;
  stroke?: number;
  color?: string;
  valueText?: string;
  subText?: string;
}

export function RingGauge({
  percent,
  size = 64,
  stroke = 6,
  color = 'var(--primary)',
  valueText,
  subText,
}: RingGaugeProps) {
  const safePercent = Number.isFinite(percent) ? clamp(percent, 0, 100) : 0;
  const radius = (size - stroke) / 2;
  const circumference = 2 * Math.PI * radius;
  const dash = (safePercent / 100) * circumference;
  const center = size / 2;

  return (
    <div className="ring-gauge" style={{ width: size, height: size }}>
      <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden="true">
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke="var(--border)"
          strokeWidth={stroke}
        />
        <circle
          cx={center}
          cy={center}
          r={radius}
          fill="none"
          stroke={color}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={`${dash} ${Math.max(0, circumference - dash)}`}
          transform={`rotate(-90 ${center} ${center})`}
          style={{ transition: 'stroke-dasharray 0.35s ease' }}
        />
      </svg>
      <div className="ring-gauge-center">
        <span className="ring-gauge-value">{valueText ?? `${Math.round(safePercent)}%`}</span>
        {subText && <span className="ring-gauge-sub">{subText}</span>}
      </div>
    </div>
  );
}
