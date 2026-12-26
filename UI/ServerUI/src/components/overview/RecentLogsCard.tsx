// UI/ServerUI/src/components/overview/RecentLogsCard.tsx
import { FolderOpen, RefreshCw, ScrollText } from 'lucide-react';

import { serverUiBridge } from '../../bridge/server-ui-bridge';
import { formatBytes } from '../../lib/format';
import { parseLogLine } from '../../lib/log-parser';
import type { LogFileInfo } from '../../types/api';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { EmptyState } from '../ui/EmptyState';

interface RecentLogsCardProps {
  logs: string[];
  logFiles: LogFileInfo[];
  ready: boolean;
  refreshing: boolean;
  onRefresh: () => void;
}

export function RecentLogsCard({
  logs,
  logFiles,
  ready,
  refreshing,
  onRefresh,
}: RecentLogsCardProps) {
  const parsed = logs.map(parseLogLine);
  const totalSize = logFiles.reduce((sum, file) => sum + file.size, 0);

  return (
    <Card
      title={
        <>
          <ScrollText />
          最近日志
        </>
      }
      subtitle={
        logFiles.length > 0
          ? `${logFiles.length} 个日志文件 · 共 ${formatBytes(totalSize)}`
          : '暂无日志文件'
      }
      actions={
        <>
          <Button
            variant="ghost"
            size="sm"
            icon={<RefreshCw />}
            loading={refreshing}
            onClick={onRefresh}
          >
            刷新
          </Button>
          {serverUiBridge && (
            <Button
              variant="ghost"
              size="sm"
              icon={<FolderOpen />}
              onClick={() => void serverUiBridge?.openLogs()}
            >
              打开日志目录
            </Button>
          )}
        </>
      }
    >
      {parsed.length > 0 ? (
        <div className="log-list">
          {parsed.map((line, index) => (
            <div key={`${line.time}-${index}`} className="log-line">
              <span className="log-time">{line.time || '—'}</span>
              <span className={`log-level ${line.level}`}>{line.level}</span>
              {line.scope && <span className="log-scope">[{line.scope}]</span>}
              <span className="log-message">{line.message}</span>
            </div>
          ))}
        </div>
      ) : (
        <EmptyState
          icon={<ScrollText />}
          title={ready ? '暂无日志记录' : '服务已停止，无法读取实时日志'}
        />
      )}
    </Card>
  );
}
