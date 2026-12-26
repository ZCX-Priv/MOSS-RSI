// UI/ServerUI/src/components/overview/StateCard.tsx
// 状态卡片：负载 / CPU / 内存 / 根磁盘 四个环形仪表（1Panel 风格）。

import { formatBytes } from '../../lib/format';
import type { ResourceSnapshot } from '../../types/api';
import { RingGauge } from '../charts/RingGauge';
import { Card } from '../ui/Card';

interface StateCardProps {
  snapshot: ResourceSnapshot | null;
}

export function StateCard({ snapshot }: StateCardProps) {
  const cpu = snapshot?.cpu;
  const memory = snapshot?.memory;
  const disk = snapshot?.disk;
  const load = snapshot?.load;
  const cores = cpu?.cores ?? 0;
  const loadPercent = load?.percent ?? cpu?.usagePercent ?? 0;
  const cpuPercent = cpu?.usagePercent ?? 0;
  const memPercent = memory?.usedPercent ?? 0;
  const diskPercent = disk?.usedPercent ?? 0;
  const diskUsed = disk ? Math.max(0, disk.totalBytes - disk.freeBytes) : 0;
  const items = [
    {
      key: 'load',
      label: '负载',
      percent: loadPercent,
      detail:
        load && cores > 0
          ? load.avg1 === 0 && load.avg5 === 0
            ? `CPU 使用率近似 / ${cores} 核`
            : `${load.avg1.toFixed(2)} / ${cores} 核`
          : cores > 0
            ? `CPU 近似 / ${cores} 核`
            : '—',
    },
    {
      key: 'cpu',
      label: 'CPU',
      percent: cpuPercent,
      detail: cores > 0 ? `(${((cpuPercent / 100) * cores).toFixed(2)} / ${cores}) 核` : '—',
    },
    {
      key: 'memory',
      label: '内存',
      percent: memPercent,
      detail:
        memory && memory.totalBytes > 0
          ? `${formatBytes(memory.usedBytes)} / ${formatBytes(memory.totalBytes)}`
          : '—',
    },
    {
      key: 'disk',
      label: '/',
      percent: diskPercent,
      detail:
        disk && disk.totalBytes > 0
          ? `${formatBytes(diskUsed)} / ${formatBytes(disk.totalBytes)}`
          : '—',
    },
  ];

  return (
    <Card title="状态">
      <div className="state-grid">
        {items.map((item) => (
          <div key={item.key} className="state-item">
            <RingGauge
              percent={item.percent}
              size={104}
              stroke={8}
              color="var(--primary)"
              valueText={`${item.percent.toFixed(2)}%`}
              subText={item.label}
            />
            <span className="state-detail" title={item.detail}>
              {item.detail}
            </span>
          </div>
        ))}
      </div>
    </Card>
  );
}
