// UI/ServerUI/src/components/settings/sections/LogsUpdateSettingsSection.tsx
import { RefreshCw, ScrollText, Search, Trash2 } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { api } from '../../../api/client';
import { useSectionDraft } from '../../../hooks/useSectionDraft';
import { formatBytes, formatDateTime } from '../../../lib/format';
import { parseLogLine } from '../../../lib/log-parser';
import type {
  AppConfig,
  ConfigPatch,
  LogFileInfo,
  LogLevel,
  LogsConfig,
  UpdateConfig,
} from '../../../types/api';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { ConfirmDialog } from '../../ui/ConfirmDialog';
import { EmptyState } from '../../ui/EmptyState';
import { NumberInput } from '../../ui/NumberInput';
import { Select } from '../../ui/Select';
import { SettingRow } from '../../ui/SettingRow';
import { Switch } from '../../ui/Switch';
import { useToast } from '../../ui/Toast';
import { SectionHeader } from '../SectionHeader';
import type { SettingsSectionProps } from '../types';

interface LogsUpdateDraft {
  logs: LogsConfig;
  update: UpdateConfig;
}

const LEVEL_OPTIONS: Array<{ value: LogLevel; label: string }> = [
  { value: 'debug', label: 'DEBUG' },
  { value: 'info', label: 'INFO' },
  { value: 'warn', label: 'WARN' },
  { value: 'error', label: 'ERROR' },
  { value: 'fatal', label: 'FATAL' },
];

function buildSource(config: AppConfig): LogsUpdateDraft {
  return {
    logs: { ...config.logs },
    update: { ...config.update },
  };
}

export function LogsUpdateSettingsSection({
  config,
  savePatch,
  serviceReady,
  onDirtyChange,
}: SettingsSectionProps) {
  const toast = useToast();
  const source = useMemo(() => buildSource(config), [config]);

  const buildPatch = (draft: LogsUpdateDraft): ConfigPatch => {
    if (
      !Number.isInteger(draft.logs.retentionDays) ||
      draft.logs.retentionDays < 1 ||
      draft.logs.retentionDays > 365
    ) {
      throw new Error('日志保留天数必须是 1-365 的整数');
    }
    if (
      !Number.isFinite(draft.logs.maxFileMb) ||
      draft.logs.maxFileMb < 1 ||
      draft.logs.maxFileMb > 100
    ) {
      throw new Error('单文件大小上限必须在 1-100 MB 之间');
    }
    if (!Number.isInteger(draft.update.checkIntervalHours) || draft.update.checkIntervalHours < 1) {
      throw new Error('更新检查间隔必须是大于 0 的整数小时');
    }
    return { logs: draft.logs, update: draft.update };
  };

  const { draft, setDraft, dirty, saving, save, reset } = useSectionDraft(
    source,
    buildPatch,
    savePatch,
    { onDirtyChange },
  );

  const [files, setFiles] = useState<LogFileInfo[]>([]);
  const [selectedFile, setSelectedFile] = useState('');
  const [minLevel, setMinLevel] = useState<LogLevel | ''>('');
  const [search, setSearch] = useState('');
  const [lines, setLines] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [loadingLogs, setLoadingLogs] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [cleanupOpen, setCleanupOpen] = useState(false);
  const [cleaning, setCleaning] = useState(false);

  const loadFiles = useCallback(async (): Promise<void> => {
    try {
      const result = await api.getLogFiles();
      setFiles(result.files);
      setSelectedFile((prev) =>
        prev && result.files.some((file) => file.name === prev)
          ? prev
          : (result.files[0]?.name ?? ''),
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '加载日志文件列表失败');
    }
  }, [toast]);

  const loadLogs = useCallback(
    async (offset = 0, append = false): Promise<void> => {
      if (append) setLoadingMore(true);
      else setLoadingLogs(true);
      try {
        const result = await api.queryLogs({
          file: selectedFile || undefined,
          minLevel: minLevel || undefined,
          search: search.trim() || undefined,
          limit: 100,
          offset,
        });
        setLines((prev) => (append ? [...prev, ...result.lines] : result.lines));
        setTotal(result.total);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : '查询日志失败');
      } finally {
        setLoadingLogs(false);
        setLoadingMore(false);
      }
    },
    [minLevel, search, selectedFile, toast],
  );

  useEffect(() => {
    if (!serviceReady) return;
    void loadFiles();
  }, [loadFiles, serviceReady]);

  useEffect(() => {
    if (!serviceReady) return;
    void loadLogs(0, false);
  }, [loadLogs, serviceReady]);

  const handleCleanup = async (): Promise<void> => {
    setCleaning(true);
    try {
      const result = await api.cleanupLogs();
      toast.success(`已清理 ${result.removed} 个过期日志文件`);
      setCleanupOpen(false);
      await loadFiles();
      await loadLogs(0, false);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '清理日志失败');
    } finally {
      setCleaning(false);
    }
  };

  const parsedLines = lines.map(parseLogLine);
  const totalFileSize = files.reduce((sum, file) => sum + file.size, 0);

  return (
    <div className="settings-section">
      <SectionHeader
        title="日志与更新"
        description="日志级别、保留策略、更新检查与日志文件查看/清理"
        dirty={dirty}
        saving={saving}
        onSave={() => void save()}
        onReset={reset}
      />

      <Card
        title="日志配置"
        subtitle="日志级别修改后热生效；保留天数与单文件上限由日志服务实时应用"
      >
        <div className="settings-card-body">
          <SettingRow
            label="日志级别"
            description="低于该级别的日志不会写入日志文件"
            control={
              <Select
                aria-label="日志级别"
                value={draft.logs.level}
                options={LEVEL_OPTIONS}
                onChange={(value) =>
                  setDraft((prev) => ({
                    ...prev,
                    logs: { ...prev.logs, level: value as LogLevel },
                  }))
                }
              />
            }
          />
          <SettingRow
            label="保留天数"
            description="超过保留天数的日志文件会在清理时被删除（1-365 天）"
            control={
              <NumberInput
                aria-label="日志保留天数"
                value={draft.logs.retentionDays}
                min={1}
                max={365}
                onChange={(value) =>
                  setDraft((prev) => ({
                    ...prev,
                    logs: { ...prev.logs, retentionDays: value === undefined ? Number.NaN : value },
                  }))
                }
              />
            }
          />
          <SettingRow
            label="单文件大小上限"
            description="单个日志文件达到上限后自动轮转（1-100 MB）"
            control={
              <NumberInput
                aria-label="单文件大小上限"
                value={draft.logs.maxFileMb}
                min={1}
                max={100}
                step={1}
                onChange={(value) =>
                  setDraft((prev) => ({
                    ...prev,
                    logs: { ...prev.logs, maxFileMb: value === undefined ? Number.NaN : value },
                  }))
                }
              />
            }
          />
        </div>
      </Card>

      <Card title="更新检查" subtitle="版本更新检查策略">
        <div className="settings-card-body">
          <SettingRow
            label="自动检查更新"
            description="启动后在后台定期检查新版本"
            control={
              <Switch
                label="自动检查更新"
                checked={draft.update.autoCheck}
                onChange={(checked) =>
                  setDraft((prev) => ({
                    ...prev,
                    update: { ...prev.update, autoCheck: checked },
                  }))
                }
              />
            }
          />
          <SettingRow
            label="更新渠道"
            description="stable 为稳定版，beta 为测试版"
            control={
              <Select
                aria-label="更新渠道"
                value={draft.update.channel}
                options={[
                  { value: 'stable', label: '稳定版（stable）' },
                  { value: 'beta', label: '测试版（beta）' },
                ]}
                onChange={(value) =>
                  setDraft((prev) => ({
                    ...prev,
                    update: { ...prev.update, channel: value as 'stable' | 'beta' },
                  }))
                }
              />
            }
          />
          <SettingRow
            label="检查间隔（小时）"
            description="自动检查更新的时间间隔（≥1 小时）"
            control={
              <NumberInput
                aria-label="更新检查间隔"
                value={draft.update.checkIntervalHours}
                min={1}
                step={1}
                onChange={(value) =>
                  setDraft((prev) => ({
                    ...prev,
                    update: {
                      ...prev.update,
                      checkIntervalHours: value === undefined ? Number.NaN : value,
                    },
                  }))
                }
              />
            }
          />
        </div>
      </Card>

      <Card
        title={
          <>
            <ScrollText />
            日志文件
          </>
        }
        subtitle={`${files.length} 个日志文件 · 共 ${formatBytes(totalFileSize)}`}
        actions={
          <>
            <Button
              variant="ghost"
              size="sm"
              icon={<RefreshCw />}
              onClick={() => void loadFiles().then(() => loadLogs(0, false))}
            >
              刷新
            </Button>
            <Button
              variant="danger"
              size="sm"
              icon={<Trash2 />}
              disabled={!serviceReady || files.length === 0}
              onClick={() => setCleanupOpen(true)}
            >
              清理过期日志
            </Button>
          </>
        }
      >
        {!serviceReady ? (
          <div className="offline-banner">
            <ScrollText />
            <span>服务未运行，无法读取日志文件。</span>
          </div>
        ) : (
          <div className="log-viewer">
            <div className="log-viewer-toolbar">
              <Select
                aria-label="选择日志文件"
                value={selectedFile}
                options={
                  files.length > 0
                    ? files.map((file) => ({
                        value: file.name,
                        label: `${file.name} · ${formatBytes(file.size)} · ${formatDateTime(file.mtime)}`,
                      }))
                    : [{ value: '', label: '暂无日志文件' }]
                }
                disabled={files.length === 0}
                onChange={(value) => setSelectedFile(value)}
              />
              <Select
                aria-label="最低日志级别"
                value={minLevel}
                options={[
                  { value: '', label: '全部级别' },
                  ...LEVEL_OPTIONS.map((item) => ({ value: item.value, label: `${item.label}+` })),
                ]}
                onChange={(value) => setMinLevel(value as LogLevel | '')}
              />
              <div className="search-box" style={{ flex: 1, minWidth: 180 }}>
                <Search />
                <input
                  value={search}
                  placeholder="搜索日志关键词"
                  aria-label="搜索日志"
                  onChange={(event) => setSearch(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') void loadLogs(0, false);
                  }}
                />
              </div>
              <Button
                variant="primary"
                size="sm"
                loading={loadingLogs}
                onClick={() => void loadLogs(0, false)}
              >
                查询
              </Button>
            </div>
            <div className="log-viewer-body">
              {parsedLines.length > 0 ? (
                <div className="log-list" style={{ maxHeight: 'none' }}>
                  {parsedLines.map((line, index) => (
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
                  title={loadingLogs ? '正在加载日志…' : '没有匹配的日志记录'}
                />
              )}
            </div>
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
              }}
            >
              <Badge tone="muted">
                已显示 {lines.length} / {total} 条
              </Badge>
              {lines.length < total && (
                <Button
                  variant="outline"
                  size="sm"
                  loading={loadingMore}
                  onClick={() => void loadLogs(lines.length, true)}
                >
                  加载更多
                </Button>
              )}
            </div>
          </div>
        )}
      </Card>

      <ConfirmDialog
        open={cleanupOpen}
        title="清理过期日志"
        message="将立即按照当前保留天数删除过期日志文件，此操作不可恢复。确定继续吗？"
        confirmText="清理"
        danger
        loading={cleaning}
        onCancel={() => setCleanupOpen(false)}
        onConfirm={() => void handleCleanup()}
      />
    </div>
  );
}
