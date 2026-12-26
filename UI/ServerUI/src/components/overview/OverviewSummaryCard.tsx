// UI/ServerUI/src/components/overview/OverviewSummaryCard.tsx
// 概览数字卡：模型 / 智能体 / 任务 / 技能 / 已安装工作台（1Panel 风格 5 列指标）。

import type { OverviewStats } from '../../hooks/useOverviewData';
import { Card } from '../ui/Card';

const ITEMS: Array<{ key: keyof OverviewStats; label: string }> = [
  { key: 'models', label: '模型' },
  { key: 'agents', label: '智能体' },
  { key: 'tasks', label: '任务' },
  { key: 'skills', label: '技能' },
  { key: 'workspaces', label: '已安装工作台' },
];

export function OverviewSummaryCard({ stats }: { stats: OverviewStats }) {
  return (
    <Card title="概览">
      <div className="summary-grid">
        {ITEMS.map((item) => {
          const value = stats[item.key];
          return (
            <div key={item.key} className="summary-item">
              <span className="summary-value">{value === null ? '—' : value}</span>
              <span className="summary-label">{item.label}</span>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
