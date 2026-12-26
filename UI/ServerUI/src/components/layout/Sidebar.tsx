// UI/ServerUI/src/components/layout/Sidebar.tsx
import { LayoutDashboard, Settings } from 'lucide-react';

import type { ServiceBusyAction } from '../../hooks/useServiceStatus';

export type AppView = 'overview' | 'settings';

interface SidebarProps {
  view: AppView;
  onNavigate: (view: AppView) => void;
  ready: boolean;
  busyAction: ServiceBusyAction;
  version: string;
}

const NAV_ITEMS: Array<{ id: AppView; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: '概述', icon: LayoutDashboard },
  { id: 'settings', label: '设置', icon: Settings },
];

export function Sidebar({ view, onNavigate, ready, busyAction, version }: SidebarProps) {
  const logoSrc = `${import.meta.env.BASE_URL}MOSS.png`;
  const busy = busyAction !== null;
  const statusClass = busy ? 'busy' : ready ? 'running' : 'stopped';
  const statusText = busy
    ? busyAction === 'start'
      ? '正在启动…'
      : busyAction === 'stop'
        ? '正在停止…'
        : '正在重启…'
    : ready
      ? '服务运行中'
      : '服务已停止';

  return (
    <aside className="sidebar" aria-label="主导航">
      <div className="sidebar-brand">
        <img className="brand-logo" src={logoSrc} alt="MOSS" />
        <div className="brand-text">
          <span className="brand-name">MOSS</span>
          <span className="brand-sub">服务器面板</span>
        </div>
      </div>

      <div className="sidebar-section-label">导航</div>
      <nav className="sidebar-nav">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const active = view === item.id;
          return (
            <button
              key={item.id}
              type="button"
              className={`nav-item${active ? ' active' : ''}`}
              aria-current={active ? 'page' : undefined}
              onClick={() => onNavigate(item.id)}
            >
              <Icon />
              <span>{item.label}</span>
            </button>
          );
        })}
      </nav>

      <div className="sidebar-footer">
        <div className="sidebar-status">
          <span className={`status-dot ${statusClass}`} />
          <span>{statusText}</span>
        </div>
        <div className="sidebar-meta">
          <span>MOSS ServerUI</span>
          <span>v{version}</span>
        </div>
      </div>
    </aside>
  );
}
