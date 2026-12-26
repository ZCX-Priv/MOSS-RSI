// UI/ServerUI/src/components/overview/ServiceDetailCard.tsx
import { Activity, ChevronDown, ChevronUp } from 'lucide-react';
import { useState } from 'react';

import type { ServerUiInfo } from '../../bridge/server-ui-bridge';
import { formatDateTime, formatUptime } from '../../lib/format';
import type {
  AppConfig,
  HealthResponse,
  RemoteStatusSnapshot,
  VersionResponse,
} from '../../types/api';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';

interface ServiceDetailCardProps {
  health: HealthResponse | null;
  version: VersionResponse | null;
  config: AppConfig | null;
  info: ServerUiInfo | null;
  remote: RemoteStatusSnapshot | null;
  lastUpdatedAt: number | null;
}

const UI_LABELS: Record<string, string> = {
  tui: 'TUI',
  gui: 'GUI',
  webui: 'WebUI',
};

function moduleChipClass(state: string): string {
  if (state === 'error') return 'chip err';
  if (state === 'active' || state === 'loaded') return 'chip ok';
  if (state === 'initializing' || state === 'destroying') return 'chip busy';
  return 'chip';
}

export function ServiceDetailCard({
  health,
  version,
  config,
  info,
  remote,
  lastUpdatedAt,
}: ServiceDetailCardProps) {
  const [expanded, setExpanded] = useState(false);
  const modules = Object.entries(health?.moduleStates ?? {});
  const loadedCount = modules.filter(
    ([, state]) => state === 'active' || state === 'loaded',
  ).length;
  const errorCount = modules.filter(([, state]) => state === 'error').length;
  const visibleModules = expanded ? modules : modules.slice(0, 18);

  const startTime =
    health && Number.isFinite(health.uptime)
      ? new Date(new Date(health.timestamp).getTime() - health.uptime * 1000)
      : null;

  let bindAddress = '—';
  if (config) {
    if (remote?.enabled) bindAddress = '0.0.0.0（远程访问已开启）';
    else if (config.security.bindLocalhostOnly) bindAddress = '127.0.0.1（仅本机）';
    else bindAddress = config.server.host || '—';
  }

  const defaultUi = config?.ui?.default
    ? (UI_LABELS[config.ui.default] ?? config.ui.default)
    : '自动';

  return (
    <Card
      title={
        <>
          <Activity />
          运行详情
        </>
      }
      subtitle="MOSS 内核、模块与服务状态"
      actions={
        <span className="card-subtitle">
          {lastUpdatedAt ? `更新于 ${formatDateTime(lastUpdatedAt)}` : '等待数据'}
        </span>
      }
    >
      <div className="kv-grid">
        <div className="kv-item">
          <span className="kv-label">运行状态</span>
          <span className="kv-value">
            {health ? <Badge tone="success">正常</Badge> : <Badge tone="danger">离线</Badge>}
          </span>
        </div>
        <div className="kv-item">
          <span className="kv-label">版本 / 渠道</span>
          <span className="kv-value">
            {version ? `${version.version} · ${version.channel}` : '—'}
          </span>
        </div>
        <div className="kv-item">
          <span className="kv-label">运行时长</span>
          <span className="kv-value">{formatUptime(health?.uptime ?? null)}</span>
        </div>
        <div className="kv-item">
          <span className="kv-label">启动时间</span>
          <span className="kv-value">{formatDateTime(startTime)}</span>
        </div>
        <div className="kv-item">
          <span className="kv-label">进程 PID</span>
          <span className="kv-value mono">{info?.backendPid ?? '—'}</span>
        </div>
        <div className="kv-item">
          <span className="kv-label">监听端口</span>
          <span className="kv-value mono">{info?.backendPort ?? config?.server.port ?? '—'}</span>
        </div>
        <div className="kv-item">
          <span className="kv-label">绑定地址</span>
          <span className="kv-value">{bindAddress}</span>
        </div>
        <div className="kv-item">
          <span className="kv-label">默认 UI</span>
          <span className="kv-value">{defaultUi}</span>
        </div>
        <div className="kv-item">
          <span className="kv-label">模块 / 服务</span>
          <span className="kv-value">
            {health ? `${health.modules} 个模块 · ${health.services.length} 个服务` : '—'}
          </span>
        </div>
        <div className="kv-item">
          <span className="kv-label">Agent 引擎</span>
          <span className="kv-value">
            {health ? (
              <Badge tone={health.agentReady ? 'success' : 'warning'}>
                {health.agentReady ? '已就绪' : '未就绪'}
              </Badge>
            ) : (
              '—'
            )}
          </span>
        </div>
        <div className="kv-item">
          <span className="kv-label">平台 / 架构</span>
          <span className="kv-value mono">
            {version
              ? `${version.platform}/${version.arch}`
              : info
                ? `${info.osType}/${info.platform}`
                : '—'}
          </span>
        </div>
        <div className="kv-item">
          <span className="kv-label">运行时</span>
          <span className="kv-value mono">{version?.buildDate ?? '—'}</span>
        </div>
        <div className="kv-item">
          <span className="kv-label">数据目录</span>
          <span className="kv-value mono">{info?.dataDir || '—'}</span>
        </div>
        <div className="kv-item">
          <span className="kv-label">配置文件</span>
          <span className="kv-value mono">{info?.configPath || '—'}</span>
        </div>
      </div>

      <div className="section-subtitle">
        模块状态（{loadedCount} 已加载{errorCount > 0 ? `，${errorCount} 异常` : ''}）
      </div>
      {modules.length > 0 ? (
        <>
          <div className="chips">
            {visibleModules.map(([name, state]) => (
              <span key={name} className={moduleChipClass(state)} title={`${name}: ${state}`}>
                <span className="dot" />
                {name}
              </span>
            ))}
          </div>
          {modules.length > 18 && (
            <div style={{ marginTop: 8 }}>
              <Button
                variant="ghost"
                size="sm"
                icon={expanded ? <ChevronUp /> : <ChevronDown />}
                onClick={() => setExpanded((prev) => !prev)}
              >
                {expanded ? '收起模块' : `展开全部 ${modules.length} 个模块`}
              </Button>
            </div>
          )}
        </>
      ) : (
        <span className="muted">服务未运行或暂无模块信息</span>
      )}
    </Card>
  );
}
