// UI/GUI/src/bridge/gui.d.ts
// GUI 专属层：Electron 预加载桥（window.mossGui）的类型声明（仅 GUI 窗口存在，浏览器为 undefined）。

export interface MossGuiInfo {
  platform: string;
  version: string;
  backendOrigin: string;
  isPackaged: boolean;
  /** 操作系统首选语言（供语言「自动检测」使用，独立于 MOSS 自身 --lang） */
  systemLanguages: string[];
}

export type GuiAction =
  | 'new-task'
  | 'new-window'
  | 'open-folder'
  | 'settings'
  | 'about'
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

export interface MossGuiChromePayload {
  color?: string;
  symbolColor?: string;
  /** 当前 MOSS 明暗主题（主进程据此同步 DevTools 页面主题与独立窗口标题栏） */
  theme?: 'light' | 'dark';
  /** 主题过渡时长（毫秒）：存在时主进程按 ease-in-out 平滑补间顶栏色并延迟切换符号色 */
  durationMs?: number;
  /** 主题圆形揭示圆心（视口 CSS px，仅过渡 reveal 阶段携带） */
  originX?: number;
  originY?: number;
  /** 主题圆形揭示终态半径（视口 CSS px，仅过渡 reveal 阶段携带） */
  revealRadius?: number;
}

export interface MossGuiApi {
  getInfo(): MossGuiInfo;
  openExternal(url: string): Promise<void>;
  report(channel: string, payload: unknown): void;
  syncWindowChrome(payload: MossGuiChromePayload): void;
  /** 发送窗口/编辑/查看类动作给主进程执行 */
  runAction(action: GuiAction): void;
  /** 订阅主进程快捷键触发的渲染端路由动作 */
  onMenuAction(handler: (action: GuiAction) => void): () => void;
  /** 订阅系统锁屏解锁/睡眠唤醒（主进程 powerMonitor），用于立即探活重连 WS */
  onSystemResume(handler: () => void): () => void;
}

declare global {
  interface Window {
    mossGui?: MossGuiApi;
  }
}
