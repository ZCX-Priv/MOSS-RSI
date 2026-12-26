// UI/ServerUI/src/components/layout/AppShell.tsx
import type { ReactNode } from 'react';

import type { ServiceBusyAction } from '../../hooks/useServiceStatus';
import type { ThemeMode } from '../../hooks/useTheme';
import type { AppView } from './Sidebar';
import { Sidebar } from './Sidebar';
import { Titlebar } from './Titlebar';
import { Topbar } from './Topbar';

interface AppShellProps {
  view: AppView;
  onNavigate: (view: AppView) => void;
  ready: boolean;
  busyAction: ServiceBusyAction;
  version: string;
  themeMode: ThemeMode;
  onCycleTheme: (origin?: { x: number; y: number }) => void;
  onRefresh: () => void;
  refreshing: boolean;
  children: ReactNode;
}

export function AppShell({
  view,
  onNavigate,
  ready,
  busyAction,
  version,
  themeMode,
  onCycleTheme,
  onRefresh,
  refreshing,
  children,
}: AppShellProps) {
  const isOverview = view === 'overview';
  return (
    <div className="app-shell">
      <Titlebar />
      <div className="app-body">
        <Sidebar
          view={view}
          onNavigate={onNavigate}
          ready={ready}
          busyAction={busyAction}
          version={version}
        />
        <div className="main-area">
          <Topbar
            title={isOverview ? '概述' : '设置'}
            subtitle={
              isOverview
                ? 'MOSS 服务运行状态、系统资源与快捷控制'
                : '服务、安全、远程访问与运行参数配置'
            }
            ready={ready}
            busyAction={busyAction}
            themeMode={themeMode}
            onCycleTheme={onCycleTheme}
            onRefresh={onRefresh}
            refreshing={refreshing}
          />
          <main className="content">{children}</main>
        </div>
      </div>
    </div>
  );
}
