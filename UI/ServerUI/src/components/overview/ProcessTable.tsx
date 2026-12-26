// UI/ServerUI/src/components/overview/ProcessTable.tsx
import { ArrowDownUp, ListTree, Search } from 'lucide-react';
import { useMemo, useState } from 'react';

import { formatBytes } from '../../lib/format';
import type { MossProcessGroup, MossProcessInfo } from '../../types/api';
import { Badge } from '../ui/Badge';
import { Card } from '../ui/Card';
import { EmptyState } from '../ui/EmptyState';
import { Tabs } from '../ui/Tabs';

interface ProcessTableProps {
  processes: MossProcessInfo[];
  ready: boolean;
}

type SortKey = 'cpu' | 'memory';

const GROUP_LABELS: Record<MossProcessGroup, string> = {
  server: '服务端',
  terminal: '终端',
  child: '子进程',
  other: '其他',
};

export function ProcessTable({ processes, ready }: ProcessTableProps) {
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortKey>('memory');

  const rows = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    const filtered = processes.filter((proc) => {
      if (!keyword) return true;
      return (
        proc.name.toLowerCase().includes(keyword) ||
        String(proc.pid).includes(keyword) ||
        String(proc.ppid).includes(keyword)
      );
    });
    return [...filtered].sort((a, b) =>
      sort === 'cpu' ? b.cpuPercent - a.cpuPercent : b.rssBytes - a.rssBytes,
    );
  }, [processes, query, sort]);

  return (
    <Card
      title={
        <>
          <ListTree />
          进程列表
        </>
      }
      subtitle="MOSS 自身进程树占用（PID / CPU / 内存）"
      actions={<Badge tone="muted">{rows.length} 个进程</Badge>}
      flush
    >
      <div className="table-toolbar">
        <div className="search-box" style={{ flex: 1, maxWidth: 240 }}>
          <Search />
          <input
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="搜索进程名 / PID"
            aria-label="搜索进程"
          />
        </div>
        <Tabs
          value={sort}
          options={[
            { value: 'memory', label: '按内存' },
            { value: 'cpu', label: '按 CPU' },
          ]}
          onChange={setSort}
        />
        <span
          className="muted"
          style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 4 }}
        >
          <ArrowDownUp style={{ width: 13, height: 13 }} />
          实时占用
        </span>
      </div>
      {rows.length > 0 ? (
        <div className="table-wrap">
          <table className="data-table">
            <thead>
              <tr>
                <th>进程名</th>
                <th>PID</th>
                <th>PPID</th>
                <th>分组</th>
                <th className="right">CPU</th>
                <th className="right">内存</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((proc) => (
                <tr key={proc.pid} className={proc.isMoss ? 'is-moss' : undefined}>
                  <td title={proc.name}>{proc.name}</td>
                  <td className="mono">{proc.pid}</td>
                  <td className="mono">{proc.ppid}</td>
                  <td>
                    {proc.isMoss ? (
                      <Badge tone={proc.group === 'server' ? 'primary' : 'muted'}>
                        {GROUP_LABELS[proc.group] ?? proc.group}
                      </Badge>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td className="right mono">{proc.cpuPercent.toFixed(1)}%</td>
                  <td className="right mono">{formatBytes(proc.rssBytes)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <EmptyState
          icon={<ListTree />}
          title={ready ? (query ? '没有匹配的进程' : '正在采集进程数据…') : '服务已停止'}
        />
      )}
    </Card>
  );
}
