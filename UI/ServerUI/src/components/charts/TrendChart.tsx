// UI/ServerUI/src/components/charts/TrendChart.tsx
import { useId } from 'react';

export interface TrendPoint {
  at: number;
  value: number;
}

export interface TrendSeries {
  key: string;
  color: string;
  points: TrendPoint[];
}

interface TrendChartProps {
  series: TrendSeries[];
  height?: number;
  yMax?: number;
  windowMs?: number;
}

const VIEW_WIDTH = 600;
const PADDING_TOP = 8;
const PADDING_BOTTOM = 4;

export function TrendChart({
  series,
  height = 132,
  yMax = 100,
  windowMs = 60_000,
}: TrendChartProps) {
  const gradientPrefix = useId();
  const allPoints = series.flatMap((item) => item.points);
  const latestAt = allPoints.reduce((max, point) => Math.max(max, point.at), 0);
  const endAt = latestAt > 0 ? latestAt : Date.now();
  const startAt = endAt - windowMs;
  const plotHeight = height - PADDING_TOP - PADDING_BOTTOM;
  const yFor = (value: number): number => {
    const ratio = Math.max(0, Math.min(1, value / (yMax || 1)));
    return PADDING_TOP + (1 - ratio) * plotHeight;
  };
  const xFor = (at: number): number => {
    const ratio = Math.max(0, Math.min(1, (at - startAt) / windowMs));
    return ratio * VIEW_WIDTH;
  };

  const gridValues = [0, 0.25, 0.5, 0.75, 1];

  return (
    <svg
      className="trend-chart"
      viewBox={`0 0 ${VIEW_WIDTH} ${height}`}
      style={{ height }}
      preserveAspectRatio="none"
      role="img"
      aria-label="资源趋势图"
    >
      <defs>
        {series.map((item) => (
          <linearGradient
            key={item.key}
            id={`${gradientPrefix}-${item.key}`}
            x1="0"
            y1="0"
            x2="0"
            y2="1"
          >
            <stop offset="0%" stopColor={item.color} stopOpacity="0.22" />
            <stop offset="100%" stopColor={item.color} stopOpacity="0" />
          </linearGradient>
        ))}
      </defs>
      {gridValues.map((ratio) => {
        const y = PADDING_TOP + (1 - ratio) * plotHeight;
        return (
          <line
            key={ratio}
            x1={0}
            x2={VIEW_WIDTH}
            y1={y}
            y2={y}
            stroke="var(--chart-grid)"
            strokeWidth={1}
            strokeDasharray={ratio === 0 ? undefined : '3 4'}
          />
        );
      })}
      {series.map((item) => {
        const points = item.points.filter((point) => point.at >= startAt);
        if (points.length === 0) return null;
        const coords = points.map(
          (point) => `${xFor(point.at).toFixed(1)},${yFor(point.value).toFixed(1)}`,
        );
        const linePath = `M ${coords.join(' L ')}`;
        const firstX = xFor(points[0].at);
        const lastX = xFor(points[points.length - 1].at);
        const areaPath = `${linePath} L ${lastX.toFixed(1)},${(PADDING_TOP + plotHeight).toFixed(1)} L ${firstX.toFixed(1)},${(PADDING_TOP + plotHeight).toFixed(1)} Z`;
        const lastPoint = points[points.length - 1];
        return (
          <g key={item.key}>
            <path d={areaPath} fill={`url(#${gradientPrefix}-${item.key})`} stroke="none" />
            <path
              d={linePath}
              fill="none"
              stroke={item.color}
              strokeWidth={2}
              strokeLinejoin="round"
              strokeLinecap="round"
              vectorEffect="non-scaling-stroke"
            />
            <circle
              cx={xFor(lastPoint.at)}
              cy={yFor(lastPoint.value)}
              r={3}
              fill={item.color}
              stroke="var(--surface)"
              strokeWidth={1.5}
            />
          </g>
        );
      })}
    </svg>
  );
}
