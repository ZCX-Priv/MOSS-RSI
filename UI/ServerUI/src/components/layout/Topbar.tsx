// UI/ServerUI/src/components/layout/Topbar.tsx
import { Monitor, Moon, RefreshCw, Sun } from 'lucide-react';

import type { ServiceBusyAction } from '../../hooks/useServiceStatus';
import type { ThemeMode } from '../../hooks/useTheme';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';

interface TopbarProps {
  title: string;
  subtitle: string;
  ready: boolean;
  busyAction: ServiceBusyAction;
  themeMode: ThemeMode;
  onCycleTheme: (origin?: { x: number; y: number }) => void;
  onRefresh: () => void;
  refreshing: boolean;
}

const THEME_LABEL: Record<ThemeMode, string> = {
  light: '浅色主题',
  dark: '深色主题',
  system: '跟随系统',
};

export function Topbar({
  title,
  subtitle,
  ready,
  busyAction,
  themeMode,
  onCycleTheme,
  onRefresh,
  refreshing,
}: TopbarProps) {
  const busy = busyAction !== null;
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
  const ThemeIcon = themeMode === 'light' ? Sun : themeMode === 'dark' ? Moon : Monitor;

  return (
    <header className="topbar">
      <div className="topbar-left">
        <span className="topbar-tab" title={subtitle}>
          {title}
        </span>
      </div>
      <div className="topbar-right">
        <Badge tone={statusTone}>
          <span className={`status-dot ${busy ? 'busy' : ready ? 'running' : 'stopped'}`} />
          {statusText}
        </Badge>
        <Button
          variant="ghost"
          size="sm"
          icon={<ThemeIcon />}
          title={`${THEME_LABEL[themeMode]}（点击切换）`}
          aria-label={`当前${THEME_LABEL[themeMode]}，点击切换`}
          onClick={(event) => onCycleTheme({ x: event.clientX, y: event.clientY })}
        />
        <Button
          variant="outline"
          size="sm"
          icon={<RefreshCw className={refreshing ? 'spin-icon' : undefined} />}
          onClick={onRefresh}
          loading={refreshing}
        >
          刷新
        </Button>
      </div>
    </header>
  );
}
