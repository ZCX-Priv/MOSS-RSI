// UI/ServerUI/src/components/overview/MonitorCard.tsx
// 监控卡片：流量 / 磁盘 IO 切换 + 网卡选择 + 实时曲线（1Panel 风格），下方保留磁盘占用分类条。

import { Activity, HardDrive } from 'lucide-react';
import { useMemo, useState } from 'react';

import type { OverviewHistoryPoint } from '../../hooks/useOverviewData';
import { formatBytes, formatPercent, formatRate } from '../../lib/format';
import type { ResourceSnapshot } from '../../types/api';
import { SegmentedBar, type SegmentItem } from '../charts/SegmentedBar';
import { TrendChart, type TrendSeries } from '../charts/TrendChart';
import { Card } from '../ui/Card';
import { EmptyState } from '../ui/EmptyState';

interface MonitorCardProps {
  snapshot: ResourceSnapshot | null;
  history: OverviewHistoryPoint[];
  ready: boolean;
}

type MonitorMode = 'traffic' | 'disk';

const CATEGORY_LABELS: Record<string, string> = {
  logs: '日志',
  memory: '记忆',
  live: '会话',
  tasks: '任务',
  todo: '待办',
  terminals: '终端',
  other: '其他',
};

const CATEGORY_COLORS: Record<string, string> = {
  logs: '#0052d9',
  memory: '#00a870',
  live: '#7c3aed',
  tasks: '#ed7b2f',
  todo: '#eab308',
  terminals: '#06b6d4',
  other: '#94a3b8',
};

function maxOf(values: number[]): number {
  return values.reduce((max, value) => (value > max ? value : max), 0);
}

export function MonitorCard({ snapshot, history, ready }: MonitorCardProps) {
  const [mode, setMode] = useState<MonitorMode>('traffic');
  const [selectedIf, setSelectedIf] = useState('all');

  const interfaces = snapshot?.network.interfaces ?? [];
  const activeIf =
    selectedIf !== 'all' && interfaces.some((item) => item.name === selectedIf)
      ? selectedIf
      : 'all';

  const traffic = useMemo(() => {
    const rxPoints = history.map((point) => ({
      at: point.at,
      value: activeIf === 'all' ? point.rx : (point.interfaces?.[activeIf]?.rx ?? 0),
    }));
    const txPoints = history.map((point) => ({
      at: point.at,
      value: activeIf === 'all' ? point.tx : (point.interfaces?.[activeIf]?.tx ?? 0),
    }));
    const rxLatest = rxPoints.length > 0 ? rxPoints[rxPoints.length - 1].value : 0;
    const txLatest = txPoints.length > 0 ? txPoints[txPoints.length - 1].value : 0;
    return {
      rxPoints,
      txPoints,
      rxLatest,
      txLatest,
      max: maxOf([...rxPoints.map((p) => p.value), ...txPoints.map((p) => p.value)]),
    };
  }, [history, activeIf]);

  const diskIo = useMemo(() => {
    const readPoints = history.map((point) => ({ at: point.at, value: point.diskRead }));
    const writePoints = history.map((point) => ({ at: point.at, value: point.diskWrite }));
    const readLatest = readPoints.length > 0 ? readPoints[readPoints.length - 1].value : 0;
    const writeLatest = writePoints.length > 0 ? writePoints[writePoints.length - 1].value : 0;
    return {
      readPoints,
      writePoints,
      readLatest,
      writeLatest,
      max: maxOf([...readPoints.map((p) => p.value), ...writePoints.map((p) => p.value)]),
    };
  }, [history]);

  const isTraffic = mode === 'traffic';
  const series: TrendSeries[] = isTraffic
    ? [
        { key: 'rx', color: 'var(--chart-rx)', points: traffic.rxPoints },
        { key: 'tx', color: 'var(--chart-tx)', points: traffic.txPoints },
      ]
    : [
        { key: 'disk-read', color: 'var(--chart-disk)', points: diskIo.readPoints },
        { key: 'disk-write', color: 'var(--chart-network)', points: diskIo.writePoints },
      ];
  const yMax = Math.max(1, (isTraffic ? traffic.max : diskIo.max) * 1.15);
  const disk = snapshot?.disk;
  const diskItems: SegmentItem[] = (disk?.categories ?? []).map((category) => ({
    key: category.key,
    label: CATEGORY_LABELS[category.key] ?? category.key,
    bytes: category.bytes,
    color: CATEGORY_COLORS[category.key] ?? '#94a3b8',
  }));

  return (
    <Card
      title="监控"
      actions={
        <div className="monitor-toolbar">
          <div className="monitor-switch" role="tablist" aria-label="监控指标">
            <button
              type="button"
              role="tab"
              aria-selected={isTraffic}
              className={`monitor-switch-btn${isTraffic ? ' active' : ''}`}
              onClick={() => setMode('traffic')}
            >
              流量
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={!isTraffic}
              className={`monitor-switch-btn${!isTraffic ? ' active' : ''}`}
              onClick={() => setMode('disk')}
            >
              磁盘 IO
            </button>
          </div>
          <select
            className="select monitor-select"
            aria-label="选择网卡"
            value={activeIf}
            disabled={!isTraffic}
            onChange={(event) => setSelectedIf(event.target.value)}
          >
            <option value="all">网卡 所有</option>
            {interfaces.map((item) => (
              <option key={item.name} value={item.name}>
                网卡 {item.name}
              </option>
            ))}
          </select>
        </div>
      }
    >
      <div className="monitor-chart">
        <div className="chart-legend monitor-legend">
          {isTraffic ? (
            <>
              <span className="legend-item">
                <span className="legend-swatch" style={{ backgroundColor: 'var(--chart-rx)' }} />
                下行 <span className="legend-value">{formatRate(traffic.rxLatest)}</span>
              </span>
              <span className="legend-item">
                <span className="legend-swatch" style={{ backgroundColor: 'var(--chart-tx)' }} />
                上行 <span className="legend-value">{formatRate(traffic.txLatest)}</span>
              </span>
            </>
          ) : (
            <>
              <span className="legend-item">
                <span className="legend-swatch" style={{ backgroundColor: 'var(--chart-disk)' }} />
                读取 <span className="legend-value">{formatRate(diskIo.readLatest)}</span>
              </span>
              <span className="legend-item">
                <span
                  className="legend-swatch"
                  style={{ backgroundColor: 'var(--chart-network)' }}
                />
                写入 <span className="legend-value">{formatRate(diskIo.writeLatest)}</span>
              </span>
            </>
          )}
        </div>
        {history.length >= 2 ? (
          <TrendChart height={168} yMax={yMax} series={series} />
        ) : (
          <EmptyState icon={<Activity />} title={ready ? '正在采集实时数据…' : '服务已停止'} />
        )}
      </div>

      <div className="section-subtitle">
        <HardDrive style={{ width: 14, height: 14, verticalAlign: '-2px', marginRight: 4 }} />
        磁盘占用（{disk?.drive || '—'}）
      </div>
      {disk && disk.totalBytes > 0 ? (
        <>
          <div className="chart-legend" style={{ marginBottom: 8 }}>
            <span className="legend-item">
              总量 <span className="legend-value">{formatBytes(disk.totalBytes)}</span>
            </span>
            <span className="legend-item">
              已用{' '}
              <span className="legend-value">{formatBytes(disk.totalBytes - disk.freeBytes)}</span>
            </span>
            <span className="legend-item">
              可用 <span className="legend-value">{formatBytes(disk.freeBytes)}</span>
            </span>
            <span className="legend-item">
              使用率 <span className="legend-value">{formatPercent(disk.usedPercent)}</span>
            </span>
          </div>
          {diskItems.length > 0 ? (
            <SegmentedBar items={diskItems} />
          ) : (
            <span className="muted">正在统计数据目录占用…</span>
          )}
        </>
      ) : (
        <EmptyState icon={<HardDrive />} title={ready ? '正在采集磁盘数据…' : '服务已停止'} />
      )}
    </Card>
  );
}
