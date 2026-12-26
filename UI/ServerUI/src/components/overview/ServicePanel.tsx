// UI/ServerUI/src/components/overview/ServicePanel.tsx
import {
  Copy,
  ExternalLink,
  FolderOpen,
  Play,
  RotateCw,
  ScrollText,
  Server,
  Square,
} from 'lucide-react';
import { useState } from 'react';

import { serverUiBridge, type ServerUiInfo } from '../../bridge/server-ui-bridge';
import type { ServiceBusyAction } from '../../hooks/useServiceStatus';
import { copyText } from '../../lib/clipboard';
import { formatUptime } from '../../lib/format';
import type { RemoteStatusSnapshot } from '../../types/api';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { useToast } from '../ui/Toast';

interface ServicePanelProps {
  info: ServerUiInfo | null;
  ready: boolean;
  origin: string;
  owned: boolean;
  pid: number | null;
  port: number;
  busyAction: ServiceBusyAction;
  canControl: boolean;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  restart: () => Promise<void>;
  remote: RemoteStatusSnapshot | null;
  uptimeSeconds: number | null;
}

export function ServicePanel({
  info,
  ready,
  origin,
  owned,
  pid,
  port,
  busyAction,
  canControl,
  start,
  stop,
  restart,
  remote,
  uptimeSeconds,
}: ServicePanelProps) {
  const toast = useToast();
  const [confirmStopOpen, setConfirmStopOpen] = useState(false);
  const busy = busyAction !== null;

  const handleCopy = async (url: string): Promise<void> => {
    const ok = await copyText(url);
    if (ok) toast.success('已复制服务地址');
    else toast.error('复制失败，请手动复制地址');
  };

  const handleOpen = async (url: string): Promise<void> => {
    if (!url) return;
    try {
      if (serverUiBridge) await serverUiBridge.openExternal(url);
      else window.open(url, '_blank', 'noopener,noreferrer');
    } catch {
      toast.error('打开链接失败');
    }
  };

  const handleOpenLogs = (): void => {
    if (!serverUiBridge) return;
    void serverUiBridge.openLogs();
  };

  const handleOpenDataDir = (): void => {
    if (!serverUiBridge) return;
    void serverUiBridge.openDataDir();
  };

  const statusTone = busy ? 'info' : ready ? 'success' : 'danger';
  const statusText = busy
    ? busyAction === 'start'
      ? '启动中'
      : busyAction === 'stop'
        ? '停止中'
        : '重启中'
    : ready
      ? '运行中'
      : '已停止';

  const extraAddresses: Array<{ label: string; url: string }> = [];
  if (remote?.lanUrl) extraAddresses.push({ label: '局域网地址', url: remote.lanUrl });
  if (remote?.tunnelUrl) extraAddresses.push({ label: '公网地址', url: remote.tunnelUrl });

  const controlDisabledTip = canControl ? undefined : '请在桌面端 ServerUI 中控制服务启停';

  return (
    <>
      <Card
        title={
          <>
            <Server />
            服务
          </>
        }
        subtitle="WebUI 后端服务"
        actions={
          <>
            <Badge tone={statusTone}>
              <span className={`status-dot ${busy ? 'busy' : ready ? 'running' : 'stopped'}`} />
              {statusText}
            </Badge>
            <span className="tooltip-wrap">
              <Button
                variant="ghost"
                size="sm"
                className="btn-icon"
                icon={busyAction === 'restart' ? <span className="spinner" /> : <RotateCw />}
                aria-label="重启服务"
                title={controlDisabledTip ?? '重启服务'}
                disabled={!canControl || !ready || busy}
                onClick={() => void restart()}
              />
              {!canControl && <span className="tooltip">{controlDisabledTip}</span>}
            </span>
          </>
        }
      >
        <div className="service-address-box">
          <span className="address-label">服务地址</span>
          <div className="address-value-row">
            <span className="address-value" title={origin}>
              {origin}
            </span>
            <Button
              variant="ghost"
              size="sm"
              className="btn-icon"
              icon={<Copy />}
              aria-label="复制服务地址"
              title="复制服务地址"
              onClick={() => void handleCopy(origin)}
            />
          </div>
        </div>

        {extraAddresses.length > 0 ? (
          <div className="address-list">
            {extraAddresses.map((item) => (
              <div key={item.url} className="address-row">
                <div className="address-row-info">
                  <span className="address-row-label">{item.label}</span>
                  <span className="address-row-url" title={item.url}>
                    {item.url}
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  className="btn-icon"
                  icon={<Copy />}
                  aria-label={`复制${item.label}`}
                  title={`复制${item.label}`}
                  onClick={() => void handleCopy(item.url)}
                />
                <Button
                  variant="ghost"
                  size="sm"
                  className="btn-icon"
                  icon={<ExternalLink />}
                  aria-label={`打开${item.label}`}
                  title={`打开${item.label}`}
                  onClick={() => void handleOpen(item.url)}
                />
              </div>
            ))}
          </div>
        ) : (
          <div className="address-list">
            <div className="address-row">
              <div className="address-row-info">
                <span className="address-row-label">远程访问</span>
                <span className="address-row-url" style={{ color: 'var(--text-muted)' }}>
                  {remote?.enabled ? '未探测到局域网/公网地址' : '未开启远程访问'}
                </span>
              </div>
            </div>
          </div>
        )}

        <div className="service-actions">
          <span className="tooltip-wrap">
            <Button
              variant="primary"
              icon={<Play />}
              loading={busyAction === 'start'}
              disabled={!canControl || ready || busy}
              onClick={() => void start()}
              title={controlDisabledTip ?? (ready ? '服务正在运行' : '启动后端服务')}
              style={{ width: '100%' }}
            >
              启动服务
            </Button>
            {!canControl && <span className="tooltip">{controlDisabledTip}</span>}
          </span>
          <Button
            variant="danger"
            icon={<Square />}
            loading={busyAction === 'stop'}
            disabled={!canControl || !ready || busy}
            onClick={() => setConfirmStopOpen(true)}
            title={controlDisabledTip ?? (ready ? '停止后端服务' : '服务已停止')}
          >
            停止服务
          </Button>
          <Button
            variant="secondary"
            icon={<Copy />}
            disabled={!origin}
            onClick={() => void handleCopy(origin)}
            title="复制服务链接"
          >
            复制链接
          </Button>
          <Button
            variant="secondary"
            icon={<ExternalLink />}
            disabled={!origin}
            onClick={() => void handleOpen(origin)}
            title="在浏览器中打开 WebUI"
          >
            打开链接
          </Button>
        </div>

        <div className="service-meta">
          <div className="kv-item">
            <span className="kv-label">PID</span>
            <span className="kv-value mono">{pid ?? '—'}</span>
          </div>
          <div className="kv-item">
            <span className="kv-label">端口</span>
            <span className="kv-value mono">{port || '—'}</span>
          </div>
          <div className="kv-item">
            <span className="kv-label">运行时长</span>
            <span className="kv-value">{ready ? formatUptime(uptimeSeconds) : '—'}</span>
          </div>
          <div className="kv-item">
            <span className="kv-label">托管方式</span>
            <span className="kv-value">
              {info ? (owned ? '桌面端托管' : '外部进程') : '浏览器访问'}
            </span>
          </div>
        </div>

        {serverUiBridge && (
          <div className="quick-links">
            <Button variant="ghost" size="sm" icon={<ScrollText />} onClick={handleOpenLogs}>
              打开日志目录
            </Button>
            <Button variant="ghost" size="sm" icon={<FolderOpen />} onClick={handleOpenDataDir}>
              打开数据目录
            </Button>
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={confirmStopOpen}
        title="停止 MOSS 服务"
        message="停止后 WebUI、Agent 与所有依赖后端的连接将不可用；ServerUI 窗口会保留，可随时重新启动服务。确定停止吗？"
        confirmText="停止服务"
        danger
        loading={busyAction === 'stop'}
        onCancel={() => setConfirmStopOpen(false)}
        onConfirm={() => {
          setConfirmStopOpen(false);
          void stop();
        }}
      />
    </>
  );
}
