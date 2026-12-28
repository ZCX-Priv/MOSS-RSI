// UI/ServerUI/src/bridge/server-ui-bridge.ts
// Electron ServerUI preload 桥的类型声明与访问入口；浏览器访问 /server-ui/ 时桥不存在。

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
  /** 操作系统发行版本（Windows 版本号 / macOS 版本 / Linux 发行版） */
  osVersion: string;
  /** 主机地址（本机局域网 IPv4 或后端监听地址） */
  hostAddress: string;
}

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

export interface ServerUiChromePayload {
  color?: string;
  symbolColor?: string;
  theme?: 'light' | 'dark';
  durationMs?: number;
  originX?: number;
  originY?: number;
  revealRadius?: number;
}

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

export type BackendStatusHandler = (payload: BackendStatusPayload) => void;

export interface ServerUiBridge {
  getInfo(): ServerUiInfo;
  startService(): Promise<ServiceActionResult>;
  stopService(): Promise<ServiceActionResult>;
  restartService(): Promise<ServiceActionResult>;
  openExternal(url: string): Promise<void>;
  copyText(text: string): Promise<boolean>;
  openLogs(): Promise<void>;
  openDataDir(): Promise<void>;
  onBackendStatus(handler: BackendStatusHandler): () => void;
  /** 同步原生窗口控制栏颜色与主题（与 GUI 同款协议） */
  syncWindowChrome(payload: ServerUiChromePayload): void;
  /** 发送窗口/编辑/查看类动作给主进程执行 */
  runAction(action: ServerUiAction): void;
  /** 订阅主进程快捷键触发的动作 */
  onMenuAction(handler: (action: ServerUiAction) => void): () => void;
  /** 订阅系统锁屏解锁/睡眠唤醒（主进程 powerMonitor），用于立即探活重连 WS */
  onSystemResume(handler: () => void): () => void;
}

declare global {
  interface Window {
    mossServerUi?: ServerUiBridge;
  }
}

export const serverUiBridge: ServerUiBridge | undefined =
  typeof window !== 'undefined' ? window.mossServerUi : undefined;

export const canControlService = Boolean(serverUiBridge);
