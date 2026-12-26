// UI/ServerUI/src/components/overview/OverviewPage.tsx
// 概述页（1Panel 风格）：左列概览数字卡 / 状态环形仪表 / 监控；右列服务 / 系统信息 / 应用；
// 下方保留运行详情、进程列表、最近日志，确保原有服务管理能力不丢失。

import { AlertCircle, RefreshCw, ShieldCheck, TriangleAlert } from 'lucide-react';

import type { OverviewDataState } from '../../hooks/useOverviewData';
import type { ServiceStatusState } from '../../hooks/useServiceStatus';
import { formatDateTime } from '../../lib/format';
import type { AppView } from '../layout/Sidebar';
import { Button } from '../ui/Button';
import { Skeleton } from '../ui/Skeleton';
import { AppsCard } from './AppsCard';
import { MonitorCard } from './MonitorCard';
import { OverviewSummaryCard } from './OverviewSummaryCard';
import { ProcessTable } from './ProcessTable';
import { RecentLogsCard } from './RecentLogsCard';
import { ServiceDetailCard } from './ServiceDetailCard';
import { ServicePanel } from './ServicePanel';
import { StateCard } from './StateCard';
import { SystemInfoCard } from './SystemInfoCard';

interface OverviewPageProps {
  service: ServiceStatusState;
  data: OverviewDataState;
  refreshing: boolean;
  onRefresh: () => void;
  onNavigate: (view: AppView) => void;
}

function OverviewSkeleton() {
  return (
    <div className="overview-layout">
      <div className="overview-main">
        <div className="card">
          <div className="card-body">
            <Skeleton width="20%" height={16} />
            <div className="summary-grid" style={{ marginTop: 16 }}>
              {[0, 1, 2, 3, 4].map((index) => (
                <div key={index} className="summary-item">
                  <Skeleton width={44} height={24} />
                  <Skeleton width={56} height={12} />
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="card">
          <div className="card-body">
            <Skeleton width="16%" height={16} />
            <div className="state-grid" style={{ marginTop: 16 }}>
              {[0, 1, 2, 3].map((index) => (
                <div key={index} className="state-item">
                  <Skeleton width={104} height={104} radius={52} />
                  <Skeleton width={90} height={12} />
                </div>
              ))}
            </div>
          </div>
        </div>
        <div className="card">
          <div className="card-body">
            <Skeleton width="18%" height={16} />
            <div style={{ marginTop: 16 }}>
              <Skeleton width="100%" height={168} />
            </div>
          </div>
        </div>
      </div>
      <div className="overview-side">
        <div className="card">
          <div className="card-body">
            <Skeleton width="40%" height={16} />
            <div style={{ marginTop: 14 }}>
              <Skeleton width="100%" height={56} />
            </div>
          </div>
        </div>
        <div className="card">
          <div className="card-body">
            <Skeleton width="40%" height={16} />
            <div style={{ marginTop: 14, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {[0, 1, 2, 3, 4, 5, 6].map((index) => (
                <Skeleton key={index} width="86%" height={12} />
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function OverviewPage({
  service,
  data,
  refreshing,
  onRefresh,
  onNavigate,
}: OverviewPageProps) {
  const initialLoading =
    service.ready && !data.health && !data.snapshot && !data.lastError && !refreshing;

  return (
    <div className="page">
      <div className="tip-banner" role="note">
        <ShieldCheck className="tip-banner-icon" />
        <span className="tip-banner-text">
          设置安全入口有利于提高系统的安全性，如有需要，前往「设置 →
          安全设置」中检查访问令牌与绑定地址。
        </span>
        <button type="button" className="tip-banner-link" onClick={() => onNavigate('settings')}>
          快速跳转
        </button>
      </div>

      {!service.ready && (
        <div className="offline-banner" role="status">
          <TriangleAlert />
          <span>
            服务已停止。右侧「启动服务」可重新拉起 MOSS 后端；停止期间展示的是最后一次采集的数据。
          </span>
        </div>
      )}

      {service.ready && data.lastError && (
        <div className="error-banner" role="alert">
          <AlertCircle />
          <span style={{ flex: 1 }}>数据刷新失败：{data.lastError}</span>
          <Button variant="ghost" size="sm" onClick={onRefresh}>
            重试
          </Button>
        </div>
      )}

      {initialLoading ? (
        <OverviewSkeleton />
      ) : (
        <>
          <div className="overview-layout">
            <div className="overview-main">
              <OverviewSummaryCard stats={data.stats} />
              <StateCard snapshot={data.snapshot} />
              <MonitorCard snapshot={data.snapshot} history={data.history} ready={service.ready} />
            </div>
            <div className="overview-side">
              <ServicePanel
                info={service.info}
                ready={service.ready}
                origin={service.origin}
                owned={service.owned}
                pid={service.pid}
                port={service.port}
                busyAction={service.busyAction}
                canControl={service.canControl}
                start={service.start}
                stop={service.stop}
                restart={service.restart}
                remote={data.remote}
                uptimeSeconds={data.health?.uptime ?? null}
              />
              <SystemInfoCard
                info={service.info}
                version={data.version}
                config={data.config}
                health={data.health}
                remote={data.remote}
              />
              <AppsCard apps={data.apps} ready={service.ready} />
            </div>
          </div>

          <div className="overview-details">
            <ServiceDetailCard
              health={data.health}
              version={data.version}
              config={data.config}
              info={service.info}
              remote={data.remote}
              lastUpdatedAt={data.lastUpdatedAt}
            />
            <ProcessTable processes={data.snapshot?.moss.processes ?? []} ready={service.ready} />
            <RecentLogsCard
              logs={data.recentLogs}
              logFiles={data.logFiles}
              ready={service.ready}
              refreshing={refreshing}
              onRefresh={onRefresh}
            />
          </div>
          <div className="page-footnote">
            <span>最后更新：{data.lastUpdatedAt ? formatDateTime(data.lastUpdatedAt) : '—'}</span>
            <Button
              variant="ghost"
              size="sm"
              icon={<RefreshCw />}
              loading={refreshing}
              onClick={onRefresh}
            >
              刷新数据
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
