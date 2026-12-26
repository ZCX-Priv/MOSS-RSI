// electron/gui/gui-actions.ts
// GUI 菜单/快捷键动作定义与主进程执行器。

import { existsSync, mkdirSync } from 'node:fs';

import type { BrowserWindow } from 'electron';
import { app, shell } from 'electron';

import type { GuiPaths } from './paths';
import type { WindowManager } from './window';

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

const RENDERER_ACTIONS: ReadonlySet<GuiAction> = new Set<GuiAction>([
  'new-task',
  'open-folder',
  'settings',
  'about',
]);

const MAIN_ACTIONS: ReadonlySet<GuiAction> = new Set<GuiAction>([
  'new-window',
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

const ZOOM_MIN = -3;
const ZOOM_MAX = 5;
const ZOOM_STEP = 0.5;

export function isRendererGuiAction(action: GuiAction): boolean {
  return RENDERER_ACTIONS.has(action);
}

export function isMainGuiAction(value: unknown): value is GuiAction {
  return typeof value === 'string' && MAIN_ACTIONS.has(value as GuiAction);
}

interface GuiActionContext {
  windows: WindowManager | null;
  paths: GuiPaths;
  win: BrowserWindow | null;
  /** 切换开发人员工具（由 DevToolsManager 实现：默认独立窗口、标题/图标/语言/主题/停靠管理） */
  toggleDevTools: (win: BrowserWindow) => void;
}

export function openGuiLogsFolder(paths: GuiPaths): void {
  try {
    if (!existsSync(paths.logsDir)) mkdirSync(paths.logsDir, { recursive: true });
  } catch {
    // 目录创建失败时仍尝试打开
  }
  void shell.openPath(paths.logsDir);
}

function clampZoom(level: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, level));
}

/** 执行主进程侧 GUI 动作（窗口/编辑/查看/开发人员工具/日志）。 */
export function executeMainGuiAction(action: GuiAction, ctx: GuiActionContext): void {
  const { windows, paths, win } = ctx;

  switch (action) {
    case 'new-window':
      windows?.openNewWindow();
      return;
    case 'close-window':
      if (win && !win.isDestroyed()) win.close();
      return;
    case 'quit':
      app.quit();
      return;
    case 'edit-undo':
      win?.webContents.undo();
      return;
    case 'edit-redo':
      win?.webContents.redo();
      return;
    case 'edit-cut':
      win?.webContents.cut();
      return;
    case 'edit-copy':
      win?.webContents.copy();
      return;
    case 'edit-paste':
      win?.webContents.paste();
      return;
    case 'view-fullscreen':
      if (win && !win.isDestroyed()) win.setFullScreen(!win.isFullScreen());
      return;
    case 'view-zoom-in':
      if (win && !win.isDestroyed()) {
        win.webContents.setZoomLevel(clampZoom(win.webContents.getZoomLevel() + ZOOM_STEP));
      }
      return;
    case 'view-zoom-out':
      if (win && !win.isDestroyed()) {
        win.webContents.setZoomLevel(clampZoom(win.webContents.getZoomLevel() - ZOOM_STEP));
      }
      return;
    case 'view-zoom-reset':
      if (win && !win.isDestroyed()) win.webContents.setZoomLevel(0);
      return;
    case 'toggle-devtools':
      if (win && !win.isDestroyed()) ctx.toggleDevTools(win);
      return;
    case 'open-logs':
      openGuiLogsFolder(paths);
      return;
    case 'open-data-dir':
      void shell.openPath(paths.dataDir);
      return;
    default:
      return;
  }
}
