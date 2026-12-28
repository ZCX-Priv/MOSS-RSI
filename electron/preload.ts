// electron/preload.ts
// GUI 渲染进程唯一桥：窗口信息 + 菜单/快捷键动作 + 主题色同步 + 外链 + 性能上报。
// 沙箱预加载，禁止引入 node:fs / node:path 等 sandbox 不可用模块。

import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron';

interface GuiInfo {
  platform: string;
  version: string;
  backendOrigin: string;
  isPackaged: boolean;
  /** 操作系统首选语言（供语言「自动检测」使用，独立于 MOSS 自身 --lang） */
  systemLanguages: string[];
}

type Unsubscribe = () => void;

/** 与主进程 electron/gui/gui-actions.ts 的 GuiAction 保持一致的白名单。 */
const GUI_ACTIONS = new Set([
  'new-task',
  'new-window',
  'open-folder',
  'settings',
  'about',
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

function subscribe(channel: string, handler: (payload: unknown) => void): Unsubscribe {
  const listener = (_event: IpcRendererEvent, payload: unknown): void => {
    try {
      handler(payload);
    } catch (err) {
      console.error(`[moss-gui] ${channel} handler error:`, err);
    }
  };
  ipcRenderer.on(channel, listener);
  return () => {
    ipcRenderer.removeListener(channel, listener);
  };
}

const api = {
  // 每次读取最新信息：后端可能因 autoPort 漂移，MCP 端点预览需要真实端口。
  getInfo: (): GuiInfo => ipcRenderer.sendSync('moss:gui:info') as GuiInfo,
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('moss:gui:open-external', url),
  report: (channel: string, payload: unknown): void => {
    ipcRenderer.send('moss:gui:report', channel, payload);
  },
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
    if (!GUI_ACTIONS.has(action)) return;
    ipcRenderer.send('moss:gui:action', action);
  },
  onMenuAction: (handler: (action: string) => void): Unsubscribe =>
    subscribe('moss:gui:menu-action', (payload) => {
      if (typeof payload === 'string' && GUI_ACTIONS.has(payload)) handler(payload);
    }),
  /** 系统锁屏解锁/睡眠唤醒：渲染进程据此立即探活/重连 WS 并对齐会话状态 */
  onSystemResume: (handler: () => void): Unsubscribe =>
    subscribe('moss:gui:system-resume', () => handler()),
};

contextBridge.exposeInMainWorld('mossGui', api);

window.addEventListener('DOMContentLoaded', () => {
  requestAnimationFrame(() => {
    ipcRenderer.send('moss:gui:report', 'first-paint', { at: performance.now() });
  });
  // Paint Timing 给出真正的首帧时间戳（Loading 骨架可见），供性能基准使用。
  setTimeout(() => {
    try {
      const entries = performance.getEntriesByType('paint');
      const first = entries.find((entry) => entry.name === 'first-paint') ?? entries[0];
      if (first) {
        ipcRenderer.send('moss:gui:report', 'boot-painted', {
          at: first.startTime,
          wall: performance.timeOrigin + first.startTime,
        });
      }
    } catch {
      // Paint Timing 不可用时忽略
    }
  }, 0);
});
