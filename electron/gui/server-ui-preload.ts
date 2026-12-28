// electron/gui/server-ui-preload.ts
// ServerUI 专用预加载桥（沙箱兼容）：暴露服务信息、启停控制、外链/复制与状态订阅。
// 仅使用 contextBridge / ipcRenderer，禁止引入 node:fs / node:path 等沙箱不可用模块。

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

export interface ServerUiInfo {
  platform: string;
  version: string;
  backendOrigin: string;
  backendPort: number;
  backendReady: boolean;
  backendOwned: boolean;
  backendPid: number | null;
  isPackaged: boolean;
  dataDir: string;
  logsDir: string;
  configPath: string;
  appRoot: string;
  hostname: string;
  osType: string;
  osRelease: string;
  /** 操作系统发行版本（Windows 版本号 / macOS 版本 / Linux 内核发行版） */
  osVersion: string;
  /** 主机地址（本机局域网 IPv4 或后端监听地址） */
  hostAddress: string;
}

/** ServerUI 顶栏/快捷键允许发送给主进程的动作白名单（不包含新建任务/窗口等 GUI 专属动作）。 */
export type ServerUiAction =
  | 'close-window'
  | 'quit'
  | 'edit-undo'
  | 'edit-redo'
  | 'edit-cut'
  | 'edit-copy'
  | 'edit-paste'
  | 'view-fullscreen'
  | 'view-zoom-in'
  | 'view-zoom-out'
  | 'view-zoom-reset'
  | 'toggle-devtools'
  | 'open-logs'
  | 'open-data-dir';

const SERVER_UI_ACTIONS: ReadonlySet<string> = new Set<ServerUiAction>([
  'close-window',
  'quit',
  'edit-undo',
  'edit-redo',
  'edit-cut',
  'edit-copy',
  'edit-paste',
  'view-fullscreen',
  'view-zoom-in',
  'view-zoom-out',
  'view-zoom-reset',
  'toggle-devtools',
  'open-logs',
  'open-data-dir',
]);

export interface ServiceActionResult {
  ok: boolean;
  error?: string;
  info: ServerUiInfo | null;
}

export interface BackendStatusPayload {
  ready: boolean;
  port: number;
  owned: boolean;
}

type BackendStatusHandler = (payload: BackendStatusPayload) => void;
type Unsubscribe = () => void;

function isBackendStatusPayload(value: unknown): value is BackendStatusPayload {
  if (typeof value !== 'object' || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.ready === 'boolean' &&
    typeof record.port === 'number' &&
    typeof record.owned === 'boolean'
  );
}

function subscribe(channel: string, handler: (payload: unknown) => void): Unsubscribe {
  const listener = (_event: IpcRendererEvent, payload: unknown): void => {
    try {
      handler(payload);
    } catch (err) {
      console.error(`[moss-serverui] ${channel} handler error:`, err);
    }
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

function subscribeBackendStatus(handler: BackendStatusHandler): Unsubscribe {
  const listener = (_event: IpcRendererEvent, payload: unknown): void => {
    if (!isBackendStatusPayload(payload)) return;
    try {
      handler(payload);
    } catch (err) {
      console.error('[moss-serverui] backend-status handler error:', err);
    }
  };
  ipcRenderer.on('moss:gui:backend-status', listener);
  return () => {
    ipcRenderer.removeListener('moss:gui:backend-status', listener);
  };
}

const api = {
  getInfo: (): ServerUiInfo => ipcRenderer.sendSync('moss:serverui:info') as ServerUiInfo,
  startService: (): Promise<ServiceActionResult> =>
    ipcRenderer.invoke('moss:serverui:start') as Promise<ServiceActionResult>,
  stopService: (): Promise<ServiceActionResult> =>
    ipcRenderer.invoke('moss:serverui:stop') as Promise<ServiceActionResult>,
  restartService: (): Promise<ServiceActionResult> =>
    ipcRenderer.invoke('moss:serverui:restart') as Promise<ServiceActionResult>,
  openExternal: (url: string): Promise<void> =>
    ipcRenderer.invoke('moss:gui:open-external', url) as Promise<void>,
  copyText: (text: string): Promise<boolean> =>
    ipcRenderer.invoke('moss:serverui:copy', text) as Promise<boolean>,
  openLogs: (): Promise<void> => ipcRenderer.invoke('moss:serverui:open-logs') as Promise<void>,
  openDataDir: (): Promise<void> =>
    ipcRenderer.invoke('moss:serverui:open-data-dir') as Promise<void>,
  onBackendStatus: (handler: BackendStatusHandler): Unsubscribe => subscribeBackendStatus(handler),
  syncWindowChrome: (payload: {
    color?: string;
    symbolColor?: string;
    theme?: 'light' | 'dark';
    durationMs?: number;
    originX?: number;
    originY?: number;
    revealRadius?: number;
  }): void => {
    if (!payload || typeof payload !== 'object') return;
    const durationMs = payload.durationMs;
    const hasDuration =
      typeof durationMs === 'number' &&
      Number.isFinite(durationMs) &&
      durationMs > 0 &&
      durationMs <= 2000;
    const originX = payload.originX;
    const originY = payload.originY;
    const revealRadius = payload.revealRadius;
    const hasGeometry =
      hasDuration &&
      typeof originX === 'number' &&
      Number.isFinite(originX) &&
      typeof originY === 'number' &&
      Number.isFinite(originY) &&
      typeof revealRadius === 'number' &&
      Number.isFinite(revealRadius) &&
      revealRadius > 0;
    const theme = payload.theme === 'light' || payload.theme === 'dark' ? payload.theme : undefined;
    ipcRenderer.send('moss:gui:sync-window-chrome', {
      ...(typeof payload.color === 'string' ? { color: payload.color } : {}),
      ...(typeof payload.symbolColor === 'string' ? { symbolColor: payload.symbolColor } : {}),
      ...(theme !== undefined ? { theme } : {}),
      ...(hasDuration ? { durationMs } : {}),
      ...(hasGeometry ? { originX, originY, revealRadius } : {}),
    });
  },
  runAction: (action: string): void => {
    if (!SERVER_UI_ACTIONS.has(action)) return;
    ipcRenderer.send('moss:gui:action', action);
  },
  onMenuAction: (handler: (action: string) => void): Unsubscribe =>
    subscribe('moss:gui:menu-action', (payload) => {
      if (typeof payload === 'string' && SERVER_UI_ACTIONS.has(payload)) handler(payload);
    }),
  /** 系统锁屏解锁/睡眠唤醒：渲染进程据此立即探活/重连 WS 并对齐会话状态 */
  onSystemResume: (handler: () => void): Unsubscribe =>
    subscribe('moss:gui:system-resume', () => handler()),
};

contextBridge.exposeInMainWorld('mossServerUi', api);
