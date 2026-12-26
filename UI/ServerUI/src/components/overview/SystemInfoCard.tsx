// UI/ServerUI/src/components/overview/SystemInfoCard.tsx
// 系统信息卡片（1Panel 风格）：主机名称 / 发行版本 / 内核版本 / 系统类型 / 主机地址 / 启动时间 / 运行时间。

import type { ServerUiInfo } from '../../bridge/server-ui-bridge';
import { formatDateTime, formatUptime } from '../../lib/format';
import type {
  AppConfig,
  HealthResponse,
  RemoteStatusSnapshot,
  VersionResponse,
} from '../../types/api';
import { Card } from '../ui/Card';

interface SystemInfoCardProps {
  info: ServerUiInfo | null;
  version: VersionResponse | null;
  config: AppConfig | null;
  health: HealthResponse | null;
  remote: RemoteStatusSnapshot | null;
}

const UI_LABELS: Record<string, string> = {
  tui: 'TUI',
  gui: 'GUI',
  webui: 'WebUI',
};

const PLATFORM_LABELS: Record<string, string> = {
  win32: 'Windows',
  darwin: 'macOS',
  linux: 'Linux',
};

function resolveHostAddress(
  info: ServerUiInfo | null,
  remote: RemoteStatusSnapshot | null,
): string {
  if (info?.hostAddress) return info.hostAddress;
  if (remote?.lanIp) return remote.lanIp;
  if (info?.backendOrigin) {
    try {
      return new URL(info.backendOrigin).hostname;
    } catch {
      return info.backendOrigin;
    }
  }
  return '—';
}

export function SystemInfoCard({ info, version, config, health, remote }: SystemInfoCardProps) {
  const defaultUi = config?.ui?.default
    ? (UI_LABELS[config.ui.default] ?? config.ui.default)
    : '自动';
  const startTime =
    health && Number.isFinite(health.uptime)
      ? new Date(new Date(health.timestamp).getTime() - health.uptime * 1000)
      : null;
  const platformLabel = version?.platform
    ? (PLATFORM_LABELS[version.platform] ?? version.platform)
    : '';
  const browserHost = typeof window !== 'undefined' ? window.location.hostname : '';
  const osVersion = info?.osVersion || info?.osType || platformLabel || '—';
  const kernel = info?.osRelease || platformLabel || '—';
  const systemType = [info?.osType || platformLabel || '—', version?.arch || info?.platform || '']
    .filter(Boolean)
    .join(' ');
  const rows: Array<{ label: string; value: string; mono?: boolean }> = [
    { label: '主机名称', value: info?.hostname || browserHost || '—', mono: true },
    { label: '发行版本', value: osVersion },
    { label: '内核版本', value: kernel, mono: true },
    { label: '系统类型', value: systemType },
    { label: '主机地址', value: resolveHostAddress(info, remote), mono: true },
    { label: '启动时间', value: formatDateTime(startTime) },
    { label: '运行时间', value: health ? formatUptime(health.uptime) : '—' },
  ];

  return (
    <Card title="系统信息">
      <div className="system-info-list">
        {rows.map((row) => (
          <div key={row.label} className="system-info-row">
            <span className="system-info-label">{row.label}</span>
            <span className={`system-info-value${row.mono ? ' mono' : ''}`} title={row.value}>
              {row.value}
            </span>
          </div>
        ))}
      </div>
      <div className="system-info-extra">
        <span>数据目录：{info?.dataDir || '—'}</span>
        <span>默认 UI：{defaultUi}</span>
      </div>
    </Card>
  );
}
