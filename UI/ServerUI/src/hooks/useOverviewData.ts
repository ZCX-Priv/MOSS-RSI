// UI/ServerUI/src/hooks/useOverviewData.ts
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { api } from '../api/client';
import type {
  AppConfig,
  HealthResponse,
  LogFileInfo,
  RemoteStatusSnapshot,
  ResourceSnapshot,
  VersionResponse,
} from '../types/api';

export interface OverviewHistoryPoint {
  at: number;
  cpu: number;
  mem: number;
  rx: number;
  tx: number;
  diskRead: number;
  diskWrite: number;
  /** 各网卡速率快照（用于监控卡片按网卡筛选） */
  interfaces?: Record<string, { rx: number; tx: number }>;
}

/** 概览数字卡统计（null = 尚未加载/请求失败，显示 —） */
export interface OverviewStats {
  models: number | null;
  agents: number | null;
  tasks: number | null;
  skills: number | null;
  workspaces: number | null;
  mcpServers: number | null;
}

export interface OverviewAppItem {
  id: string;
  name: string;
  version?: string;
  description?: string;
  kind: 'workspace' | 'mcp';
  status: string;
  ok: boolean;
}

export interface OverviewDataState {
  health: HealthResponse | null;
  version: VersionResponse | null;
  config: AppConfig | null;
  snapshot: ResourceSnapshot | null;
  live: {
    cpu: ResourceSnapshot['cpu'];
    memory: ResourceSnapshot['memory'];
    sampledAt: string;
  } | null;
  history: OverviewHistoryPoint[];
  recentLogs: string[];
  logFiles: LogFileInfo[];
  remote: RemoteStatusSnapshot | null;
  stats: OverviewStats;
  apps: OverviewAppItem[];
  lastUpdatedAt: number | null;
  lastError: string | null;
  refresh: (force?: boolean) => Promise<void>;
}

const LIVE_INTERVAL_MS = 1000;
const HEALTH_INTERVAL_MS = 5000;
const HEAVY_INTERVAL_MS = 15000;
const REMOTE_INTERVAL_MS = 10000;
const HISTORY_MAX = 120;
const WINDOW_MS = 60_000;

const EMPTY_STATS: OverviewStats = {
  models: null,
  agents: null,
  tasks: null,
  skills: null,
  workspaces: null,
  mcpServers: null,
};

export function useOverviewData(ready: boolean, origin: string): OverviewDataState {
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [version, setVersion] = useState<VersionResponse | null>(null);
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [snapshot, setSnapshot] = useState<ResourceSnapshot | null>(null);
  const [live, setLive] = useState<OverviewDataState['live']>(null);
  const [history, setHistory] = useState<OverviewHistoryPoint[]>([]);
  const [recentLogs, setRecentLogs] = useState<string[]>([]);
  const [logFiles, setLogFiles] = useState<LogFileInfo[]>([]);
  const [remote, setRemote] = useState<RemoteStatusSnapshot | null>(null);
  const [stats, setStats] = useState<OverviewStats>(EMPTY_STATS);
  const [apps, setApps] = useState<OverviewAppItem[]>([]);
  const [lastUpdatedAt, setLastUpdatedAt] = useState<number | null>(null);
  const [lastError, setLastError] = useState<string | null>(null);

  /** 最近一次全量快照（供 1s 实时采样读取网络/磁盘 IO 速率） */
  const snapshotRef = useRef<ResourceSnapshot | null>(null);
  const pausedRef = useRef(false);
  const liveInFlightRef = useRef(false);
  const heavyInFlightRef = useRef(false);
  const healthInFlightRef = useRef(false);
  const remoteInFlightRef = useRef(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  // origin 变化（端口漂移/服务重启）时重置历史，避免跨实例混线
  useEffect(() => {
    snapshotRef.current = null;
    setHistory([]);
    setSnapshot(null);
    setLive(null);
    setLastUpdatedAt(null);
  }, [origin]);

  const applyHeavy = useCallback((next: ResourceSnapshot) => {
    if (!mountedRef.current) return;
    snapshotRef.current = next;
    setSnapshot(next);
    setLastUpdatedAt(Date.now());
  }, []);

  const refreshHeavy = useCallback(
    async (force = false): Promise<void> => {
      if (heavyInFlightRef.current) return;
      heavyInFlightRef.current = true;
      try {
        const next = await api.getResourceSnapshot({ force });
        applyHeavy(next);
        setLastError(null);
      } catch (err) {
        if (mountedRef.current) setLastError(err instanceof Error ? err.message : '资源采样失败');
      } finally {
        heavyInFlightRef.current = false;
      }
    },
    [applyHeavy],
  );

  const fetchHealth = useCallback(async (): Promise<void> => {
    if (healthInFlightRef.current) return;
    healthInFlightRef.current = true;
    try {
      const next = await api.getHealth();
      if (mountedRef.current) {
        setHealth(next);
        setLastUpdatedAt(Date.now());
      }
    } catch (err) {
      if (mountedRef.current) setLastError(err instanceof Error ? err.message : '健康检查失败');
    } finally {
      healthInFlightRef.current = false;
    }
  }, []);

  const fetchRemote = useCallback(async (): Promise<void> => {
    if (remoteInFlightRef.current) return;
    remoteInFlightRef.current = true;
    try {
      const next = await api.getRemoteStatus();
      if (mountedRef.current) setRemote(next);
    } catch {
      // 远程状态失败不影响其他概览数据
    } finally {
      remoteInFlightRef.current = false;
    }
  }, []);

  const fetchMeta = useCallback(async (): Promise<void> => {
    try {
      const [
        versionResult,
        configResult,
        logsResult,
        filesResult,
        providersResult,
        agentsResult,
        groupsResult,
        skillsResult,
        workspacesResult,
        mcpResult,
      ] = await Promise.allSettled([
        api.getVersion(),
        api.getConfig(),
        api.queryLogs({ limit: 12 }),
        api.getLogFiles(),
        api.getProviders(),
        api.getAgents(),
        api.getTaskGroups(),
        api.getSkills(),
        api.getWorkspaces(),
        api.getMcpServers(),
      ]);
      if (!mountedRef.current) return;
      if (versionResult.status === 'fulfilled') setVersion(versionResult.value);
      if (configResult.status === 'fulfilled') setConfig(configResult.value);
      if (logsResult.status === 'fulfilled') setRecentLogs(logsResult.value.lines);
      if (filesResult.status === 'fulfilled') setLogFiles(filesResult.value.files);

      setStats((prev) => ({
        models:
          providersResult.status === 'fulfilled'
            ? providersResult.value.providers.reduce(
                (sum, provider) => sum + provider.models.length,
                0,
              )
            : prev.models,
        agents:
          agentsResult.status === 'fulfilled' ? agentsResult.value.agents.length : prev.agents,
        tasks:
          groupsResult.status === 'fulfilled'
            ? groupsResult.value.groups.reduce((sum, group) => sum + (group.taskCount ?? 0), 0)
            : prev.tasks,
        skills:
          skillsResult.status === 'fulfilled' ? skillsResult.value.skills.length : prev.skills,
        workspaces:
          workspacesResult.status === 'fulfilled'
            ? workspacesResult.value.workspaces.filter((workspace) => workspace.installed).length
            : prev.workspaces,
        mcpServers:
          mcpResult.status === 'fulfilled' ? mcpResult.value.servers.length : prev.mcpServers,
      }));

      const workspaceApps: OverviewAppItem[] =
        workspacesResult.status === 'fulfilled'
          ? workspacesResult.value.workspaces
              .filter((workspace) => workspace.installed)
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((workspace) => ({
                id: `workspace:${workspace.id}`,
                name: workspace.name,
                version: `v${workspace.version}`,
                description: workspace.description,
                kind: 'workspace' as const,
                status: '已安装',
                ok: true,
              }))
          : [];
      const mcpApps: OverviewAppItem[] =
        mcpResult.status === 'fulfilled'
          ? mcpResult.value.servers
              .slice()
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((server) => ({
                id: `mcp:${server.name}`,
                name: server.name,
                description: `${server.toolCount} 个工具`,
                kind: 'mcp' as const,
                status:
                  server.status === 'connected'
                    ? '已连接'
                    : server.status === 'connecting'
                      ? '连接中'
                      : server.status === 'error'
                        ? '异常'
                        : '未连接',
                ok: server.status === 'connected',
              }))
          : [];
      if (workspacesResult.status === 'fulfilled' || mcpResult.status === 'fulfilled') {
        setApps([...workspaceApps, ...mcpApps]);
      }
    } catch {
      // 忽略元数据错误
    }
  }, []);

  const fetchLive = useCallback(async (): Promise<void> => {
    if (liveInFlightRef.current) return;
    liveInFlightRef.current = true;
    try {
      const next = await api.getResourceLive();
      if (!mountedRef.current) return;
      setLive(next);
      const parsed = Date.parse(next.sampledAt);
      const at = Number.isFinite(parsed) ? parsed : Date.now();
      const snap = snapshotRef.current;
      const interfaces: Record<string, { rx: number; tx: number }> = {};
      let rx = 0;
      let tx = 0;
      for (const iface of snap?.network.interfaces ?? []) {
        interfaces[iface.name] = { rx: iface.rxRate, tx: iface.txRate };
        rx += iface.rxRate;
        tx += iface.txRate;
      }
      const diskRead = snap?.disk.io?.readRate ?? 0;
      const diskWrite = snap?.disk.io?.writeRate ?? 0;
      setHistory((prev) => {
        if (prev.length > 0 && prev[prev.length - 1].at === at) return prev;
        const appended = [
          ...prev,
          {
            at,
            cpu: next.cpu.usagePercent,
            mem: next.memory.usedPercent,
            rx,
            tx,
            diskRead,
            diskWrite,
            interfaces,
          },
        ];
        const cutoff = at - WINDOW_MS - 2000;
        const kept = appended.filter((point) => point.at >= cutoff);
        return kept.length > HISTORY_MAX ? kept.slice(kept.length - HISTORY_MAX) : kept;
      });
      setLastError(null);
    } catch (err) {
      if (mountedRef.current) setLastError(err instanceof Error ? err.message : '实时采样失败');
    } finally {
      liveInFlightRef.current = false;
    }
  }, []);

  const refresh = useCallback(
    async (force = false): Promise<void> => {
      if (!ready) return;
      await Promise.all([
        fetchHealth(),
        fetchRemote(),
        refreshHeavy(force),
        fetchLive(),
        fetchMeta(),
      ]);
    },
    [fetchHealth, fetchLive, fetchMeta, fetchRemote, ready, refreshHeavy],
  );

  // 服务就绪时启动轮询；停止时停止并保留上次数据
  useEffect(() => {
    if (!ready) {
      pausedRef.current = true;
      return;
    }
    pausedRef.current = document.hidden;
    let tickCount = 0;
    let healthCount = 0;
    let remoteCount = 0;

    const tick = (): void => {
      if (pausedRef.current) return;
      void fetchLive();
      tickCount += 1;
      healthCount += 1;
      remoteCount += 1;
      if (tickCount % Math.round(HEAVY_INTERVAL_MS / LIVE_INTERVAL_MS) === 0) {
        void refreshHeavy(false);
      }
      if (healthCount % Math.round(HEALTH_INTERVAL_MS / LIVE_INTERVAL_MS) === 0) {
        void fetchHealth();
      }
      if (remoteCount % Math.round(REMOTE_INTERVAL_MS / LIVE_INTERVAL_MS) === 0) {
        void fetchRemote();
      }
    };

    const resume = (): void => {
      pausedRef.current = false;
      void fetchLive();
      void refreshHeavy(true);
      void fetchHealth();
      void fetchRemote();
    };

    const onVisibility = (): void => {
      if (document.hidden) pausedRef.current = true;
      else resume();
    };
    const onFocus = (): void => resume();
    const onBlur = (): void => {
      pausedRef.current = true;
    };

    pausedRef.current = document.hidden;
    void refresh(false);
    const timer = window.setInterval(tick, LIVE_INTERVAL_MS);
    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
    };
  }, [fetchHealth, fetchLive, fetchRemote, ready, refresh, refreshHeavy]);

  // 合并 live 到 snapshot 视图：CPU/内存取 1s 实时值，其余取全量快照
  const mergedSnapshot = useMemo<ResourceSnapshot | null>(() => {
    if (!snapshot && !live) return null;
    if (!snapshot && live) {
      return {
        cpu: live.cpu,
        memory: live.memory,
        disk: { drive: '', totalBytes: 0, freeBytes: 0, usedPercent: 0, categories: [] },
        network: { interfaces: [] },
        moss: { pid: 0, processes: [] },
        sampledAt: live.sampledAt,
      };
    }
    if (snapshot && live) {
      return { ...snapshot, cpu: live.cpu, memory: live.memory, sampledAt: live.sampledAt };
    }
    return snapshot;
  }, [snapshot, live]);

  return {
    health,
    version,
    config,
    snapshot: mergedSnapshot,
    live,
    history,
    recentLogs,
    logFiles,
    remote,
    stats,
    apps,
    lastUpdatedAt,
    lastError,
    refresh,
  };
}
