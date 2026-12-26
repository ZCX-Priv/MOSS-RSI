// UI/ServerUI/src/components/overview/AppsCard.tsx
// 应用卡片：展示已安装工作台与 MCP 服务（1Panel 风格应用列表）。

import { Boxes, Plug, Puzzle } from 'lucide-react';

import type { OverviewAppItem } from '../../hooks/useOverviewData';
import { Badge } from '../ui/Badge';
import { Card } from '../ui/Card';
import { EmptyState } from '../ui/EmptyState';

interface AppsCardProps {
  apps: OverviewAppItem[];
  ready: boolean;
}

export function AppsCard({ apps, ready }: AppsCardProps) {
  return (
    <Card title="应用" actions={<Badge tone="muted">{apps.length} 个</Badge>}>
      {apps.length > 0 ? (
        <div className="apps-list">
          {apps.map((app) => (
            <div key={app.id} className="app-item">
              <span className={`app-icon ${app.kind}`} aria-hidden="true">
                {app.kind === 'workspace' ? <Boxes /> : <Plug />}
              </span>
              <div className="app-info">
                <div className="app-name-row">
                  <span className="app-name">{app.name}</span>
                  {app.version && <span className="app-version">{app.version}</span>}
                </div>
                {app.description && <span className="app-desc">{app.description}</span>}
              </div>
              <Badge tone={app.ok ? 'success' : app.status === '异常' ? 'danger' : 'muted'}>
                {app.status}
              </Badge>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={<Puzzle />}
          title={ready ? '暂无已安装的工作台或 MCP 服务' : '服务已停止'}
        />
      )}
    </Card>
  );
}
