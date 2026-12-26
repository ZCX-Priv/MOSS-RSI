// UI/ServerUI/src/api/client.ts
// 后端 REST 请求封装：Electron 下使用 preload 提供的 backendOrigin；浏览器下使用同源地址。

import { serverUiBridge } from '../bridge/server-ui-bridge';
import type {
  AgentSummary,
  AppConfig,
  ConfigPatch,
  HealthResponse,
  LogFileInfo,
  LogLevel,
  LogQueryResult,
  McpServerSummary,
  ProvidersResponse,
  RemotePasswordsView,
  RemoteStatusSnapshot,
  RemoteToggleResult,
  ResourceLive,
  ResourceSnapshot,
  SkillSummary,
  TaskGroupSummary,
  ToolItem,
  UiCapabilities,
  VersionResponse,
  WorkspaceSummary,
} from '../types/api';

export class ApiError extends Error {
  readonly status: number;

  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

const DEFAULT_TIMEOUT_MS = 8000;

export function resolveApiBase(): string {
  if (serverUiBridge) {
    try {
      const info = serverUiBridge.getInfo();
      if (info.backendOrigin) return info.backendOrigin;
    } catch {
      // preload 暂不可用时回退同源
    }
  }
  return typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:7766';
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  options: { timeoutMs?: number; signal?: AbortSignal } = {},
): Promise<T> {
  const controller = new AbortController();
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timer = window.setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = (): void => controller.abort();
  options.signal?.addEventListener('abort', onExternalAbort);

  try {
    const headers: Record<string, string> = { Accept: 'application/json' };
    let payload: string | undefined;
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
      payload = JSON.stringify(body);
    }
    let response: Response;
    try {
      response = await fetch(`${resolveApiBase()}${path}`, {
        method,
        headers,
        body: payload,
        cache: 'no-store',
        signal: controller.signal,
      });
    } catch (err) {
      if (controller.signal.aborted) {
        throw new ApiError(0, options.signal?.aborted ? '请求已取消' : '请求超时');
      }
      throw new ApiError(0, err instanceof Error ? err.message : '网络请求失败');
    }

    const text = await response.text();
    let data: unknown = null;
    if (text) {
      try {
        data = JSON.parse(text) as unknown;
      } catch {
        data = text;
      }
    }
    if (!response.ok) {
      const message =
        isRecord(data) && typeof data.error === 'string'
          ? data.error
          : response.status === 401
            ? '未授权：请检查安全设置中的鉴权令牌'
            : `请求失败（${response.status}）`;
      throw new ApiError(response.status, message);
    }
    return data as T;
  } finally {
    window.clearTimeout(timer);
    options.signal?.removeEventListener('abort', onExternalAbort);
  }
}

export const api = {
  getHealth: () => request<HealthResponse>('GET', '/api/health'),
  getVersion: () => request<VersionResponse>('GET', '/api/version'),
  getConfig: () => request<AppConfig>('GET', '/api/config'),
  updateConfig: (patch: ConfigPatch) => request<AppConfig>('PUT', '/api/config', patch),
  getUiCapabilities: () => request<UiCapabilities>('GET', '/api/ui/capabilities'),
  getResourceLive: () => request<ResourceLive>('GET', '/api/system-monitor/snapshot?light=1'),
  getResourceSnapshot: (opts: { force?: boolean } = {}) =>
    request<ResourceSnapshot>('GET', `/api/system-monitor/snapshot${opts.force ? '?force=1' : ''}`),
  getLogFiles: () => request<{ files: LogFileInfo[] }>('GET', '/api/logs/files'),
  queryLogs: (opts: {
    file?: string;
    minLevel?: LogLevel;
    search?: string;
    limit?: number;
    offset?: number;
  }) => {
    const qs = new URLSearchParams();
    if (opts.file) qs.set('file', opts.file);
    if (opts.minLevel) qs.set('minLevel', opts.minLevel);
    if (opts.search) qs.set('search', opts.search);
    if (opts.limit !== undefined) qs.set('limit', String(opts.limit));
    if (opts.offset !== undefined) qs.set('offset', String(opts.offset));
    const query = qs.toString();
    return request<LogQueryResult>('GET', `/api/logs${query ? `?${query}` : ''}`);
  },
  cleanupLogs: () => request<{ removed: number }>('POST', '/api/logs/cleanup'),
  getRemoteStatus: () => request<RemoteStatusSnapshot>('GET', '/api/remote/status'),
  getRemotePasswords: () => request<RemotePasswordsView>('GET', '/api/remote/passwords'),
  enableRemote: () => request<RemoteToggleResult>('POST', '/api/remote/enable'),
  disableRemote: () => request<RemoteToggleResult>('POST', '/api/remote/disable'),
  setRemoteLan: (enabled: boolean) =>
    request<{ lanEnabled: boolean }>('POST', '/api/remote/lan', { enabled }),
  setRemoteLanPassword: (action: 'refresh' | 'custom' | 'disable' | 'enable', value?: string) =>
    request<{ pin?: string; lanPasswordEnabled?: boolean }>('POST', '/api/remote/lan/password', {
      action,
      value,
    }),
  setRemoteLanIp: (ip: string) =>
    request<{ lanIpOverride: string }>('POST', '/api/remote/lan-ip', { ip }),
  startRemoteTunnel: (disclaimerAccepted: boolean) =>
    request<{ url: string; phase: string }>('POST', '/api/remote/tunnel/start', {
      disclaimerAccepted,
    }),
  stopRemoteTunnel: () => request<{ stopped: boolean }>('POST', '/api/remote/tunnel/stop'),
  setRemoteTunnelPassword: (action: 'refresh' | 'custom', value?: string) =>
    request<{ pin?: string }>('POST', '/api/remote/tunnel/password', { action, value }),
  getTools: () => request<{ tools: ToolItem[] }>('GET', '/api/tools'),
  updateTool: (name: string, patch: { enabled?: boolean; config?: Record<string, unknown> }) =>
    request<unknown>('PATCH', `/api/tools/${encodeURIComponent(name)}`, patch),
  getProviders: () => request<ProvidersResponse>('GET', '/api/providers'),
  getAgents: () => request<{ agents: AgentSummary[]; default: string }>('GET', '/api/agents'),
  getSkills: () => request<{ skills: SkillSummary[] }>('GET', '/api/skills'),
  getMcpServers: () => request<{ servers: McpServerSummary[] }>('GET', '/api/mcp/servers'),
  getWorkspaces: () => request<{ workspaces: WorkspaceSummary[] }>('GET', '/api/workspaces'),
  getTaskGroups: () => request<{ groups: TaskGroupSummary[] }>('GET', '/api/task-groups'),
};
