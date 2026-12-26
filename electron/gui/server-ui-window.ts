// electron/gui/server-ui-window.ts
// ServerUI 窗口（WebUI 模式的后端服务管理面板）：
// - 与 GUI 一致的自绘顶栏窗口（titleBarStyle hidden + 透明 titleBarOverlay）；
// - 通过本地自定义协议加载 ServerUI 构建产物；
// - preload 桥控制服务启停、打开目录、复制与外链；
// - 关闭收进托盘；主题切换时与 GUI 共用 WindowChromeController 同步原生窗口按钮颜色。

import { existsSync } from 'node:fs';

import { app, BrowserWindow, nativeTheme, shell } from 'electron';

import type { GuiPaths } from './paths';
import { SERVER_UI_ENTRY_URL, SERVER_UI_SCHEME } from './server-ui-protocol';
import {
  GUI_TITLEBAR_HEIGHT,
  type GuiTheme,
  INITIAL_CHROME,
  TITLEBAR_OVERLAY_TRANSPARENT,
  WindowChromeController,
  type WindowChromePayload,
} from './window-chrome';

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 820;
const MIN_WIDTH = 1080;
const MIN_HEIGHT = 680;

interface ServerUiBackend {
  getOrigin(): string;
}

interface ServerUiWindowOptions {
  paths: GuiPaths;
  backend: ServerUiBackend;
  preloadPath: string;
  /** 新窗口创建完成后的回调（主进程用于挂快捷键、DevTools 注册等）。 */
  onWindowCreated?: (win: BrowserWindow) => void;
  /** 原生窗口控制栏颜色每次应用后回调。 */
  onChromeApplied?: (win: BrowserWindow, color: string) => void;
  /** 明暗主题变化回调。 */
  onThemeSync?: (win: BrowserWindow, theme: GuiTheme) => void;
}

export class ServerUiWindowManager {
  private readonly options: ServerUiWindowOptions;
  private readonly chrome: WindowChromeController;
  private win: BrowserWindow | null = null;
  private quitting = false;

  constructor(options: ServerUiWindowOptions) {
    this.options = options;
    this.chrome = new WindowChromeController({
      titlebarHeight: GUI_TITLEBAR_HEIGHT,
      onColorApplied: (win, color) => {
        try {
          this.options.onChromeApplied?.(win, color);
        } catch {
          // 回调异常不影响窗口颜色同步
        }
      },
      onThemeSync: (win, theme) => {
        try {
          this.options.onThemeSync?.(win, theme);
        } catch {
          // 回调异常不影响窗口颜色同步
        }
      },
    });
  }

  create(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;

    const iconPath = `${this.options.paths.assetDir}/icon.png`;
    const dark = nativeTheme.shouldUseDarkColors;
    const chrome = dark ? { ...INITIAL_CHROME.dark } : { ...INITIAL_CHROME.light };
    const initialTheme: GuiTheme = dark ? 'dark' : 'light';
    const isMac = process.platform === 'darwin';
    const win = new BrowserWindow({
      width: DEFAULT_WIDTH,
      height: DEFAULT_HEIGHT,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      show: true,
      backgroundColor: chrome.background,
      autoHideMenuBar: true,
      title: 'MOSS',
      ...(iconPath && existsSync(iconPath) ? { icon: iconPath } : {}),
      ...(isMac
        ? {
            titleBarStyle: 'hiddenInset' as const,
            trafficLightPosition: { x: 12, y: 9 },
          }
        : {
            titleBarStyle: 'hidden' as const,
            titleBarOverlay: {
              color: TITLEBAR_OVERLAY_TRANSPARENT,
              symbolColor: chrome.symbolColor,
              height: GUI_TITLEBAR_HEIGHT,
            },
          }),
      webPreferences: {
        preload: this.options.preloadPath,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        spellcheck: false,
        backgroundThrottling: false,
      },
    });

    this.win = win;
    this.chrome.register(win, { theme: initialTheme });

    win.webContents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url) || /^mailto:/i.test(url)) {
        void shell.openExternal(url);
      }
      return { action: 'deny' };
    });

    win.webContents.on('will-navigate', (event, url) => {
      if (this.isAllowedUrl(url)) return;
      event.preventDefault();
      if (/^https?:/i.test(url) || /^mailto:/i.test(url)) {
        void shell.openExternal(url);
      }
    });

    win.on('blur', () => this.chrome.handleFocus(win, false));
    win.on('focus', () => this.chrome.handleFocus(win, true));

    win.on('close', (event) => {
      if (this.quitting) return;
      event.preventDefault();
      this.hide();
    });

    win.on('closed', () => {
      this.chrome.dispose(win);
      this.win = null;
    });

    this.options.onWindowCreated?.(win);
    void this.loadServerUi(win);

    return win;
  }

  private isAllowedUrl(url: string): boolean {
    try {
      const candidate = new URL(url);
      return (
        candidate.protocol === `${SERVER_UI_SCHEME}:` && candidate.pathname.startsWith('/server-ui')
      );
    } catch {
      return false;
    }
  }

  private async loadServerUi(win: BrowserWindow): Promise<void> {
    if (win.isDestroyed()) return;
    try {
      await win.loadURL(SERVER_UI_ENTRY_URL);
    } catch (err) {
      console.error('[moss-gui] loadURL server-ui failed:', err);
      if (win.isDestroyed()) return;
      setTimeout(() => {
        if (!win.isDestroyed()) void this.loadServerUi(win);
      }, 3000);
    }
  }

  /** 同步原生窗口控制按钮与窗口底色（委托 WindowChromeController）。 */
  syncWindowChrome(win: BrowserWindow, payload: WindowChromePayload): void {
    this.chrome.syncWindowChrome(win, payload);
  }

  /** 当前窗口顶栏色（供 DevTools 侧边安全区初始化）。 */
  getChromeColor(win: BrowserWindow): string {
    return this.chrome.getChromeColor(win);
  }

  /** 该窗口是否由本管理器创建。 */
  hasWindow(win: BrowserWindow): boolean {
    return this.getWindow() === win;
  }

  show(): void {
    const win = this.win && !this.win.isDestroyed() ? this.win : this.create();
    if (process.platform === 'darwin') {
      app.dock?.show();
    }
    if (win.isMinimized()) win.restore();
    win.show();
    win.focus();
  }

  hide(): void {
    if (!this.win || this.win.isDestroyed()) return;
    this.chrome.settle(this.win);
    this.win.hide();
  }

  isVisible(): boolean {
    return Boolean(this.win && !this.win.isDestroyed() && this.win.isVisible());
  }

  getWindow(): BrowserWindow | null {
    return this.win && !this.win.isDestroyed() ? this.win : null;
  }

  /** 销毁窗口（单实例切换主 UI 时调用；保留管理器以便之后重新创建）。 */
  destroy(): void {
    const previousQuitting = this.quitting;
    this.quitting = true;
    if (this.win && !this.win.isDestroyed()) {
      this.chrome.settle(this.win);
      this.win.destroy();
    }
    this.win = null;
    this.quitting = previousQuitting;
  }

  setQuitting(value: boolean): void {
    this.quitting = value;
  }
}
