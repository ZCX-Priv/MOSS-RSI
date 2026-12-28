// electron/gui/window.ts
// GUI 主窗口与多窗口管理：
// - 自绘菜单栏 + 原生 titleBarOverlay 窗口按钮（Windows/Linux）；macOS 使用 hiddenInset 红绿灯；
// - 直接加载后端 HTTP 页面（开发态加载 Vite），不再使用自定义协议；
// - 外链拦截、权限控制、窗口状态记忆、主题窗口色实时同步。

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

import { app, BrowserWindow, nativeTheme, screen, session, shell } from 'electron';

import {
  GUI_TITLEBAR_HEIGHT,
  type GuiTheme,
  INITIAL_CHROME,
  TITLEBAR_OVERLAY_TRANSPARENT,
  WindowChromeController,
  type WindowChromePayload,
} from './window-chrome';
export type { GuiTheme };
import type { GuiLocale } from './config';
import type { GuiPaths } from './paths';
import type { GuiTrace } from './trace';

interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized?: boolean;
}

const DEFAULT_WIDTH = 1280;
const DEFAULT_HEIGHT = 800;
const MIN_WIDTH = 960;
const MIN_HEIGHT = 640;

interface GuiInitialChrome {
  color: string;
  symbolColor: string;
  background: string;
}

function initialGuiThemeChrome(): GuiInitialChrome {
  return nativeTheme.shouldUseDarkColors ? { ...INITIAL_CHROME.dark } : { ...INITIAL_CHROME.light };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readWindowState(filePath: string): WindowState | null {
  try {
    if (!existsSync(filePath)) return null;
    const parsed: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!isRecord(parsed)) return null;
    const width = typeof parsed.width === 'number' ? parsed.width : DEFAULT_WIDTH;
    const height = typeof parsed.height === 'number' ? parsed.height : DEFAULT_HEIGHT;
    const x = typeof parsed.x === 'number' ? parsed.x : undefined;
    const y = typeof parsed.y === 'number' ? parsed.y : undefined;
    const maximized = typeof parsed.maximized === 'boolean' ? parsed.maximized : undefined;
    return {
      width: Math.max(MIN_WIDTH, Math.min(10000, Math.round(width))),
      height: Math.max(MIN_HEIGHT, Math.min(10000, Math.round(height))),
      ...(Number.isFinite(x) ? { x: Math.round(x as number) } : {}),
      ...(Number.isFinite(y) ? { y: Math.round(y as number) } : {}),
      ...(maximized ? { maximized } : {}),
    };
  } catch {
    return null;
  }
}

function isVisibleOnSomeDisplay(state: WindowState): boolean {
  if (state.x === undefined || state.y === undefined) return false;
  return screen.getAllDisplays().some((display) => {
    const area = display.workArea;
    const overlapX = Math.max(
      0,
      Math.min(state.x! + state.width, area.x + area.width) - Math.max(state.x!, area.x),
    );
    const overlapY = Math.max(
      0,
      Math.min(state.y! + state.height, area.y + area.height) - Math.max(state.y!, area.y),
    );
    return overlapX * overlapY > 2500;
  });
}

/** 确保窗口位于某个显示器的可见工作区内：离屏（显示器拓扑变化/锁屏唤醒后）则居中移回主显示器。 */
export function ensureBoundsOnSomeDisplay(win: BrowserWindow): void {
  if (win.isDestroyed()) return;
  const bounds = win.getBounds();
  const state: WindowState = {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
  };
  if (isVisibleOnSomeDisplay(state)) return;
  const area = screen.getPrimaryDisplay().workArea;
  const width = Math.min(Math.max(bounds.width, MIN_WIDTH), Math.max(area.width, MIN_WIDTH));
  const height = Math.min(Math.max(bounds.height, MIN_HEIGHT), Math.max(area.height, MIN_HEIGHT));
  win.setBounds({
    x: Math.round(area.x + Math.max(0, (area.width - width) / 2)),
    y: Math.round(area.y + Math.max(0, (area.height - height) / 2)),
    width,
    height,
  });
}

function saveWindowState(filePath: string, state: WindowState): void {
  try {
    mkdirSync(dirname(filePath), { recursive: true });
    writeFileSync(filePath, JSON.stringify(state, null, 2), 'utf8');
  } catch {
    // 状态保存失败不影响运行
  }
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/** 初始 Loading 页顶栏菜单文案（与 WebUI index.html 启动骨架、GuiTitlebar i18n 保持一致） */
const LOADING_MENU_LABELS: Record<GuiLocale, readonly string[]> = {
  zh: ['文件(F)', '编辑(E)', '查看(V)', '帮助(H)'],
  en: ['File(F)', 'Edit(E)', 'View(V)', 'Help(H)'],
};

/** 初始 Loading 页完整顶栏 DOM 与样式（与正式 GuiTitlebar 同高同色，透明覆盖层直接叠在其上）。 */
function buildLoadingTitlebar(locale: GuiLocale): string {
  const menus = LOADING_MENU_LABELS[locale]
    .map((label) => `<span class="gui-loading-menu-item">${label}</span>`)
    .join('');
  return `<header class="gui-loading-titlebar"><div class="gui-loading-titlebar-inner">${menus}</div></header>`;
}

function buildLoadingTitlebarCss(chrome: GuiInitialChrome, dark: boolean): string {
  const titleColor = dark ? '#fafafa' : '#0a0a0a';
  return `.gui-loading-titlebar{height:${GUI_TITLEBAR_HEIGHT}px;background:${chrome.color};color:${titleColor};-webkit-app-region:drag;user-select:none}.gui-loading-titlebar-inner{display:flex;align-items:stretch;height:100%;width:min(env(titlebar-area-width,100%),100%);padding-left:4px;box-sizing:border-box}.gui-loading-menu-item{display:flex;align-items:center;height:100%;padding:0 10px;font-size:12px;line-height:1;white-space:nowrap;opacity:.75}`;
}

/** 内联 logo 缓存：避免 unavailable 页周期性重试时重复读盘转 base64 */
let cachedLogoDataUrl: { path: string; url: string } | null = null;

/** 读取窗口图标并转 data URL（启动 Loading 页自包含，不依赖尚未就绪的后端静态资源）。 */
function resolveLogoDataUrl(paths: GuiPaths): string | null {
  const iconPath = resolveWindowIcon(paths);
  if (!iconPath) return null;
  if (cachedLogoDataUrl && cachedLogoDataUrl.path === iconPath) return cachedLogoDataUrl.url;
  try {
    const url = `data:image/png;base64,${readFileSync(iconPath).toString('base64')}`;
    cachedLogoDataUrl = { path: iconPath, url };
    return url;
  } catch {
    return null;
  }
}

function buildLoadingLogoHtml(logoUrl: string | null): string {
  if (!logoUrl) return '';
  return `<img class="gui-loading-logo" src="${logoUrl}" alt="MOSS" width="80" height="80" draggable="false" />`;
}

/** 后端尚未就绪时的内联引导页（data URL，不依赖任何自定义协议）。 */
function buildLoadingDocument(locale: GuiLocale, logoUrl: string | null): string {
  const chrome = initialGuiThemeChrome();
  const dark = nativeTheme.shouldUseDarkColors;
  const titleColor = dark ? '#fafafa' : '#0a0a0a';
  const statusColor = dark ? '#a1a1aa' : '#71717a';
  const statusText = locale === 'en' ? 'Starting kernel…' : '正在启动内核…';
  return `<!doctype html><html lang="${locale === 'en' ? 'en' : 'zh-CN'}"><head><meta charset="utf-8" /><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:" /><title>MOSS</title><style>
html,body{margin:0;height:100%;overflow:hidden;background:${chrome.background};font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
${buildLoadingTitlebarCss(chrome, dark)}
.gui-loading-wrap{height:calc(100% - ${GUI_TITLEBAR_HEIGHT}px);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:24px}
.gui-loading-logo{width:80px;height:80px;animation:gui-loading-pulse 2s ease-in-out infinite}
.gui-loading-word{font-size:26px;font-weight:600;letter-spacing:.3em;margin-right:-.3em;line-height:1.5;color:${titleColor}}
.gui-loading-status{font-size:14px;line-height:1.5;color:${statusColor}}
@keyframes gui-loading-pulse{0%,100%{opacity:1}50%{opacity:.6}}
@media (prefers-reduced-motion:reduce){.gui-loading-logo{animation:none}}
</style></head><body>${buildLoadingTitlebar(locale)}<div class="gui-loading-wrap">${buildLoadingLogoHtml(logoUrl)}<div class="gui-loading-word">MOSS</div><div class="gui-loading-status">${statusText}</div></div></body></html>`;
}

/** 后端迟迟不可用时的提示页（主进程会周期性重试加载后端页面）。 */
function buildUnavailableDocument(
  logFile: string,
  locale: GuiLocale,
  logoUrl: string | null,
): string {
  const chrome = initialGuiThemeChrome();
  const dark = nativeTheme.shouldUseDarkColors;
  const titleColor = dark ? '#fafafa' : '#0a0a0a';
  const statusColor = dark ? '#a1a1aa' : '#71717a';
  const statusHtml =
    locale === 'en'
      ? `MOSS kernel unavailable, retrying…<br />Log: ${escapeHtml(logFile)}`
      : `MOSS 内核暂不可用，正在重试…<br />日志：${escapeHtml(logFile)}`;
  return `<!doctype html><html lang="${locale === 'en' ? 'en' : 'zh-CN'}"><head><meta charset="utf-8" /><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:" /><title>MOSS</title><style>
html,body{margin:0;height:100%;overflow:hidden;background:${chrome.background};font-family:system-ui,-apple-system,"Segoe UI","Microsoft YaHei",sans-serif}
${buildLoadingTitlebarCss(chrome, dark)}
.gui-loading-wrap{height:calc(100% - ${GUI_TITLEBAR_HEIGHT}px);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:18px;padding:0 32px;text-align:center}
.gui-loading-logo{width:80px;height:80px;animation:gui-loading-pulse 2s ease-in-out infinite}
.gui-loading-word{font-size:22px;font-weight:600;letter-spacing:.2em;color:${titleColor}}
.gui-loading-status{font-size:14px;line-height:1.6;color:${statusColor};word-break:break-all}
@keyframes gui-loading-pulse{0%,100%{opacity:1}50%{opacity:.6}}
@media (prefers-reduced-motion:reduce){.gui-loading-logo{animation:none}}
</style></head><body>${buildLoadingTitlebar(locale)}<div class="gui-loading-wrap">${buildLoadingLogoHtml(logoUrl)}<div class="gui-loading-word">MOSS</div><div class="gui-loading-status">${statusHtml}</div></div></body></html>`;
}

function toDataUrl(html: string): string {
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

interface GuiWindowBackend {
  getOrigin(): string;
  whenReady(timeoutMs: number): Promise<boolean>;
}

interface WindowManagerOptions {
  paths: GuiPaths;
  preloadPath: string;
  trace: GuiTrace;
  backend: GuiWindowBackend;
  devUrl?: string;
  /** 当前 MOSS 界面语言（用于初始 Loading 页顶栏菜单与状态文案） */
  getLocale?: () => GuiLocale;
  /** 新窗口创建完成后的回调（主进程用于挂快捷键监听等）。 */
  onWindowCreated?: (win: BrowserWindow) => void;
  /** 原生窗口控制栏颜色每次应用后回调（含补间中间帧；供 DevTools 侧边安全区同步背景色）。 */
  onChromeApplied?: (win: BrowserWindow, color: string) => void;
  /** 当前 MOSS 明暗主题变化回调（用于同步 DevTools 页面主题与独立窗口标题栏）。 */
  onThemeSync?: (win: BrowserWindow, theme: GuiTheme) => void;
}

export class WindowManager {
  private readonly options: WindowManagerOptions;
  private mainWin: BrowserWindow | null = null;
  private readonly extraWins = new Set<BrowserWindow>();
  private readonly chrome: WindowChromeController;
  private quitting = false;
  /** 用户主动隐藏（关闭到托盘 / 控制通道 hide）：锁屏唤醒自愈不得把用户刻意隐藏的窗口强行弹出 */
  private hiddenByUser = false;
  private saveTimer: NodeJS.Timeout | null = null;

  constructor(options: WindowManagerOptions) {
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

  /** 主窗口：不存在则创建。 */
  create(): BrowserWindow {
    if (this.mainWin && !this.mainWin.isDestroyed()) return this.mainWin;
    return this.createWindow(true);
  }

  /** 新建独立窗口（菜单「新建窗口」）：与主窗口同源，关闭即销毁。 */
  openNewWindow(): BrowserWindow {
    const win = this.createWindow(false);
    this.extraWins.add(win);
    win.show();
    win.focus();
    return win;
  }

  private createWindow(primary: boolean): BrowserWindow {
    const state = primary ? readWindowState(this.options.paths.windowStateFile) : null;
    const position = state && isVisibleOnSomeDisplay(state) ? { x: state.x, y: state.y } : {};
    const iconPath = resolveWindowIcon(this.options.paths);
    const chrome = initialGuiThemeChrome();
    const initialTheme: GuiTheme = nativeTheme.shouldUseDarkColors ? 'dark' : 'light';
    const isMac = process.platform === 'darwin';

    const win = new BrowserWindow({
      ...position,
      width: state?.width ?? DEFAULT_WIDTH,
      height: state?.height ?? DEFAULT_HEIGHT,
      minWidth: MIN_WIDTH,
      minHeight: MIN_HEIGHT,
      show: true,
      backgroundColor: chrome.background,
      autoHideMenuBar: true,
      title: 'MOSS',
      ...(iconPath ? { icon: iconPath } : {}),
      ...(isMac
        ? {
            titleBarStyle: 'hiddenInset' as const,
            trafficLightPosition: { x: 12, y: 9 },
          }
        : {
            titleBarStyle: 'hidden' as const,
            titleBarOverlay: {
              // 透明背景：原生窗口控制按钮直接叠在页面顶栏上，页面/主题揭示直接在按钮下方呈现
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
        v8CacheOptions: 'bypassHeatCheck',
      },
    });

    if (primary) this.mainWin = win;
    this.chrome.register(win, { theme: initialTheme });

    this.options.trace.mark('window_created');
    this.options.trace.mark('window_show');

    win.webContents.on('dom-ready', () => {
      this.options.trace.mark('dom_ready');
    });
    win.webContents.on('did-finish-load', () => {
      this.options.trace.mark('did_finish_load');
    });
    // 长时间锁屏/挂起恢复后渲染进程可能异常退出：自动重新加载页面，避免窗口变成空壳
    win.webContents.on('render-process-gone', (_event, details) => {
      if (this.quitting || details.reason === 'clean-exit') return;
      console.error('[moss-gui] renderer process gone:', details.reason);
      if (!win.isDestroyed()) void this.loadWindowPage(win);
    });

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

    if (primary) {
      win.on('resize', () => this.scheduleSave());
      win.on('move', () => this.scheduleSave());
    }

    // 失焦时落定补间并用顶栏色实色 overlay 遮挡系统着色；聚焦恢复透明 overlay
    win.on('blur', () => this.chrome.handleFocus(win, false));
    win.on('focus', () => this.chrome.handleFocus(win, true));

    win.on('close', (event) => {
      if (this.quitting) return;
      if (!primary) return;
      event.preventDefault();
      this.hide();
    });

    win.on('closed', () => {
      this.chrome.dispose(win);
      if (primary) this.mainWin = null;
      else this.extraWins.delete(win);
    });

    if (state?.maximized) win.maximize();

    this.options.onWindowCreated?.(win);
    void this.loadWindowPage(win);

    return win;
  }

  private isAllowedUrl(url: string): boolean {
    if (!url) return false;
    if (url.startsWith(this.options.backend.getOrigin())) return true;
    if (this.options.devUrl && url.startsWith(this.options.devUrl)) return true;
    return false;
  }

  /**
   * 加载窗口页面：
   * - 开发态直接加载 Vite devUrl；
   * - 生产/GUI 直连模式先展示内联 loading，再等待后端就绪加载 http://127.0.0.1:<port>/；
   *   内核迟迟未就绪时展示提示页并每 5s 重试，直到后端可用。
   */
  private async loadWindowPage(win: BrowserWindow): Promise<void> {
    if (win.isDestroyed()) return;

    if (this.options.devUrl) {
      try {
        await win.loadURL(this.options.devUrl);
      } catch (err) {
        console.error('[moss-gui] loadURL devUrl failed:', err);
      }
      return;
    }

    const logoUrl = resolveLogoDataUrl(this.options.paths);
    try {
      await win.loadURL(toDataUrl(buildLoadingDocument(this.getLocale(), logoUrl)));
    } catch {
      // 加载引导页失败不影响后续后端页面加载
    }

    const ready = await this.options.backend.whenReady(30_000);
    if (win.isDestroyed()) return;

    if (!ready) {
      try {
        await win.loadURL(
          toDataUrl(
            buildUnavailableDocument(this.options.paths.logFile, this.getLocale(), logoUrl),
          ),
        );
      } catch {
        // 忽略
      }
      setTimeout(() => {
        if (!win.isDestroyed()) void this.loadWindowPage(win);
      }, 5_000);
      return;
    }

    try {
      await win.loadURL(`${this.options.backend.getOrigin()}/`);
    } catch (err) {
      console.error('[moss-gui] loadURL backend page failed:', err);
      if (win.isDestroyed()) return;
      try {
        await win.loadURL(
          toDataUrl(
            buildUnavailableDocument(this.options.paths.logFile, this.getLocale(), logoUrl),
          ),
        );
      } catch {
        // 忽略
      }
      setTimeout(() => {
        if (!win.isDestroyed()) void this.loadWindowPage(win);
      }, 5_000);
    }
  }

  private getLocale(): GuiLocale {
    return this.options.getLocale?.() ?? 'zh';
  }

  /** 同步原生窗口控制按钮与窗口底色（委托 WindowChromeController）。 */
  syncWindowChrome(win: BrowserWindow, payload: WindowChromePayload): void {
    this.chrome.syncWindowChrome(win, payload);
  }

  /** 当前窗口顶栏色（补间中取目标色），供 DevTools 右侧安全区背景初始化使用。 */
  getChromeColor(win: BrowserWindow): string {
    return this.chrome.getChromeColor(win);
  }

  /** 该窗口是否由本管理器创建（用于主进程按窗口分派 chrome/动作）。 */
  hasWindow(win: BrowserWindow): boolean {
    return this.getAllWindows().includes(win);
  }

  /** 销毁全部窗口（单实例切换主 UI 时调用；保留管理器以便之后重新创建）。 */
  destroy(): void {
    const previousQuitting = this.quitting;
    this.quitting = true;
    if (this.saveTimer) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    for (const win of this.getAllWindows()) {
      if (win.isDestroyed()) continue;
      this.chrome.settle(win);
      win.destroy();
    }
    this.mainWin = null;
    this.extraWins.clear();
    this.quitting = previousQuitting;
  }

  show(): void {
    const win = this.mainWin && !this.mainWin.isDestroyed() ? this.mainWin : this.create();
    this.hiddenByUser = false;
    if (process.platform === 'darwin') {
      app.dock?.show();
    }
    if (win.isMinimized()) win.restore();
    win.setSkipTaskbar(false);
    ensureBoundsOnSomeDisplay(win);
    win.show();
    win.moveTop();
    win.focus();
  }

  hide(): void {
    if (!this.mainWin || this.mainWin.isDestroyed()) return;
    this.hiddenByUser = true;
    this.chrome.settle(this.mainWin);
    this.saveNow();
    this.mainWin.hide();
    if (process.platform === 'darwin') {
      app.dock?.hide();
    }
  }

  /**
   * 锁屏/唤醒/显示器变化后的窗口自愈：
   * 隐藏→显示、最小化→恢复、离屏→归位主显示器、渲染进程崩溃→重新加载。
   */
  recoverAfterSystemResume(options: { wasVisible?: boolean } = {}): void {
    if (this.quitting) return;
    const win = this.mainWin && !this.mainWin.isDestroyed() ? this.mainWin : null;
    if (!win) {
      if (options.wasVisible === true || !this.hiddenByUser) this.show();
      return;
    }
    // 用户刻意隐藏到托盘且锁屏前就不可见：只归位窗口，不强行弹出
    if (this.hiddenByUser && options.wasVisible !== true) {
      ensureBoundsOnSomeDisplay(win);
      return;
    }
    if (win.isMinimized()) win.restore();
    ensureBoundsOnSomeDisplay(win);
    win.setSkipTaskbar(false);
    if (!win.isVisible()) win.show();
    win.moveTop();
    win.focus();
    if (win.webContents.isCrashed() || win.webContents.getURL() === '') {
      void this.loadWindowPage(win);
    }
  }

  /** 显示器拓扑/分辨率变化：把窗口拉回有效显示器范围。 */
  revalidateWindowBounds(): void {
    for (const win of this.getAllWindows()) {
      if (win.isDestroyed()) continue;
      ensureBoundsOnSomeDisplay(win);
    }
  }

  isVisible(): boolean {
    return Boolean(this.mainWin && !this.mainWin.isDestroyed() && this.mainWin.isVisible());
  }

  getWindow(): BrowserWindow | null {
    return this.mainWin && !this.mainWin.isDestroyed() ? this.mainWin : null;
  }

  getAllWindows(): BrowserWindow[] {
    const list: BrowserWindow[] = [];
    if (this.mainWin && !this.mainWin.isDestroyed()) list.push(this.mainWin);
    for (const win of this.extraWins) {
      if (!win.isDestroyed()) list.push(win);
    }
    return list;
  }

  setQuitting(value: boolean): void {
    this.quitting = value;
    if (value) {
      for (const win of this.getAllWindows()) {
        this.chrome.settle(win);
      }
      this.saveNow();
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.saveNow();
    }, 300);
  }

  private saveNow(): void {
    if (!this.mainWin || this.mainWin.isDestroyed()) return;
    const bounds = this.mainWin.getNormalBounds();
    saveWindowState(this.options.paths.windowStateFile, {
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      maximized: this.mainWin.isMaximized(),
    });
  }
}

export function resolveWindowIcon(paths: GuiPaths): string | null {
  const candidates = [`${paths.assetDir}/icon.png`, `${paths.assetDir}/tray-32.png`];
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

/** 权限：只对后端 origin 与开发态 Vite 地址放行媒体/通知/剪贴板/全屏。 */
export function configurePermissions(getAllowedOrigins: () => string[]): void {
  const allowed = new Set([
    'media',
    'notifications',
    'clipboard-read',
    'clipboard-sanitized-write',
    'fullscreen',
  ]);
  const isAllowedOrigin = (url: string): boolean => {
    if (!url) return false;
    let origin: string;
    try {
      origin = new URL(url).origin;
    } catch {
      return false;
    }
    for (const candidate of getAllowedOrigins()) {
      if (!candidate) continue;
      try {
        if (new URL(candidate).origin === origin) return true;
      } catch {
        // 忽略非法配置地址
      }
    }
    return false;
  };

  session.defaultSession.setPermissionRequestHandler(
    (webContents, permission, callback, details) => {
      const url = details.requestingUrl || webContents.getURL();
      callback(isAllowedOrigin(url) && allowed.has(permission));
    },
  );

  session.defaultSession.setPermissionCheckHandler((webContents, permission, requestingOrigin) => {
    const url = requestingOrigin || webContents?.getURL() || '';
    return isAllowedOrigin(url) && allowed.has(permission);
  });

  session.defaultSession.setSpellCheckerEnabled(false);
}
