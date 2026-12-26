// electron/gui/devtools.ts
// GUI 开发人员工具管理：
// - 默认以独立窗口（undocked）打开：标题随语言（中文「开发人员工具」/ 英文「DevTools」），图标继承主窗口（MOSS icon）；
// - 语言跟随 MOSS 界面语言（默认中文）：启动前预置偏好，运行时变化按原停靠方式重开；
// - 主题跟随 MOSS 白/夜模式：DevTools 页面浅/深主题即时切换并持久化，Windows 独立窗口标题栏同步深浅；
// - 保留 DevTools 自带停靠按钮用于主动切换；右侧停靠时注入顶部安全区样式，
//   避免 DevTools 顶部被原生窗口控制按钮遮挡，并让顶部条背景与 MOSS 顶栏同色同步渐变。

import { execFile } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { BrowserWindow, WebContents } from 'electron';

import type { GuiLocale } from './config';
import { Win32DevToolsHelper } from './win32-devtools-helper';

type ElectronModule = typeof import('electron');

/** 延迟获取 Electron 运行时 BrowserWindow（避免纯函数单测在 Bun 中加载 electron 模块失败） */
function getBrowserWindowClass(): ElectronModule['BrowserWindow'] | null {
  try {
    const electron = require('electron') as Partial<ElectronModule>;
    return electron && electron.BrowserWindow ? electron.BrowserWindow : null;
  } catch {
    return null;
  }
}

export type DevToolsDockSide = 'undocked' | 'left' | 'right' | 'bottom';

export type DevToolsTheme = 'light' | 'dark';

/** 开发人员工具窗口标题（随 MOSS 界面语言变化）：中文「开发人员工具」，英文「DevTools」 */
export const DEVTOOLS_TITLES: Record<GuiLocale, string> = {
  zh: '开发人员工具',
  en: 'DevTools',
};

export function devToolsTitle(locale: GuiLocale): string {
  return DEVTOOLS_TITLES[locale];
}

/** 把字符串转为 UTF-16 码点十六进制（传给 PowerShell 辅助脚本，避免中文编码问题） */
export function toUtf16Hex(text: string): string {
  return [...text].map((ch) => ch.charCodeAt(0).toString(16).padStart(4, '0')).join('');
}

const DEVTOOLS_DOCK_SIDES: readonly DevToolsDockSide[] = ['undocked', 'left', 'right', 'bottom'];

/** 与 window.ts GUI_TITLEBAR_HEIGHT / 原生 titleBarOverlay 高度一致 */
const DOCK_TITLEBAR_HEIGHT = 32;

/** 轮询 DevTools 页面停靠状态与安全区样式标记的间隔（停靠切换后尽快补齐/移除安全区） */
const DOCK_POLL_INTERVAL_MS = 150;

/** DevTools 偏好键：关闭语言推荐横条（如 "Switch to Chinese"），避免点击后重载导致停靠方式突变 */
const DEVTOOLS_PREF_DISABLE_LOCALE_INFO_BAR = 'disable-locale-info-bar';

/** DevTools 偏好键：Electron 在 DevTools 前端重载时恢复的停靠方式（需与实际停靠保持同步） */
const DEVTOOLS_PREF_LAST_DOCK_STATE = 'last-dock-state';

/** DevTools 偏好键：界面主题（JSON 字符串 "dark" / "light"），跟随 MOSS 白/夜模式 */
const DEVTOOLS_PREF_THEME = 'theme';

interface DevToolsState {
  /** 下次打开或语言重开时保持的停靠方式（用户主动切换后记录，默认独立窗口） */
  desiredDockSide: DevToolsDockSide;
  /** 最近一次实际生效的停靠方式（由窗口几何尺寸判定，不信任 DevTools 前端内部状态） */
  appliedDockSide: DevToolsDockSide | null;
  /** 打开/重开后等待恢复到目标停靠方式（Electron 在 WCO 下会把 right 强制改成 undocked） */
  pendingDockTarget: DevToolsDockSide | null;
  /** 右侧停靠安全区 CSS 的 key（null 表示当前页面尚未注入） */
  injectedCssKey: string | null;
  /** 最近一次同步到安全区背景的顶栏颜色 */
  dockBarColor: string | null;
  pollTimer: NodeJS.Timeout | null;
  /** 上一轮轮询尚未结束时跳过新一轮，避免异步竞态把样式/状态写乱 */
  polling: boolean;
  titleTimers: NodeJS.Timeout[];
  /** 语言偏好修正失败后不再重试，避免重开循环 */
  languageFixFailed: boolean;
  /** 本次打开期间是否已把关键偏好（关闭语言横条 / last-dock-state）写入 DevTools 页面 */
  prefsSynced: boolean;
  /** Windows：DevTools 原生窗口 HICON 复制是否进行中/已完成/已安排重试 */
  nativeIconPending: boolean;
  nativeIconApplied: boolean;
  nativeIconRetryScheduled: boolean;
  /** 已挂接 did-finish-load 的 DevTools WebContents（避免重复挂监听） */
  watchedDevTools: WebContents | null;
  /** 上一次轮询使用的 DevTools WebContents（检测停靠切换时内部页面重建） */
  polledDevTools: WebContents | null;
  /** 当前 MOSS 明暗主题（DevTools 页面与独立窗口标题栏跟随） */
  theme: DevToolsTheme;
  /** 已成功下发到当前 DevTools 页面的主题（null 表示页面加载/重开后尚未同步） */
  syncedTheme: DevToolsTheme | null;
  /** Windows：独立 DevTools 窗口标题栏深浅适配是否进行中/已生效 */
  nativeThemePending: boolean;
  nativeThemeApplied: DevToolsTheme | null;
  nativeThemeRetryScheduled: boolean;
  /** 作废过期原生窗口监听（WATCH）的序号 */
  nativeWatchSeq: number;
}

export interface DevToolsManagerOptions {
  profileDir: string;
  locale: GuiLocale;
  /** MOSS 窗口图标路径（DevTools 独立窗口 setIcon 使用） */
  iconPath?: string | null;
  /** Win32 辅助脚本路径（打包态位于 resources/assets，外部 PowerShell 无法读取 asar 内路径） */
  scriptPath?: string | null;
  /** 初始 MOSS 明暗主题（前端首次同步前使用；默认暗色） */
  initialTheme?: DevToolsTheme;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** Windows 自带 PowerShell 可执行文件路径 */
function resolveWindowsPowerShellPath(): string {
  return join(
    process.env.SystemRoot || 'C:\\Windows',
    'System32',
    'WindowsPowerShell',
    'v1.0',
    'powershell.exe',
  );
}

/** MOSS 界面语言 → DevTools 语言偏好存储值（Electron 以 JSON 字符串存储，如 `"zh"` / `"en-US"`） */
export function devToolsLanguagePreference(locale: GuiLocale): string {
  return JSON.stringify(locale === 'en' ? 'en-US' : 'zh');
}

function preferencesFilePath(profileDir: string): string {
  return join(profileDir, 'Preferences');
}

function readPreferencesFile(profileDir: string): Record<string, unknown> | null {
  const file = preferencesFilePath(profileDir);
  if (!existsSync(file)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** 读取 profile Preferences 中已存的 DevTools 语言偏好值（带引号的序列化字符串）；缺失返回 null */
export function readDevToolsLanguagePreference(profileDir: string): string | null {
  const root = readPreferencesFile(profileDir);
  if (!root) return null;
  const electron = isRecord(root.electron) ? root.electron : null;
  const devtools = electron && isRecord(electron.devtools) ? electron.devtools : null;
  const preferences = devtools && isRecord(devtools.preferences) ? devtools.preferences : null;
  const language = preferences ? preferences.language : undefined;
  return typeof language === 'string' ? language : null;
}

/**
 * 启动前预置 DevTools 偏好：
 * - language：跟随 MOSS 界面语言（默认中文），保证首次打开即为正确语言；
 * - disable-locale-info-bar：关闭语言推荐横条（如中文系统 + 英文 DevTools 的 "Switch to Chinese"）；
 * - last-dock-state：默认独立窗口，防止 DevTools 自触发重载时按旧的 side 偏好重新停靠。
 * 必须在 app ready / Chromium 读取 Preferences 之前调用；保留 Preferences 中其它已有字段。
 */
export function prepareDevToolsPreferences(profileDir: string, locale: GuiLocale): void {
  try {
    const root = readPreferencesFile(profileDir) ?? {};
    const electron = isRecord(root.electron) ? { ...root.electron } : {};
    const devtools = isRecord(electron.devtools) ? { ...electron.devtools } : {};
    const preferences = isRecord(devtools.preferences) ? { ...devtools.preferences } : {};
    preferences.language = devToolsLanguagePreference(locale);
    preferences[DEVTOOLS_PREF_DISABLE_LOCALE_INFO_BAR] = 'true';
    preferences[DEVTOOLS_PREF_LAST_DOCK_STATE] = JSON.stringify('undocked');
    devtools.preferences = preferences;
    electron.devtools = devtools;
    root.electron = electron;
    mkdirSync(profileDir, { recursive: true });
    writeFileSync(preferencesFilePath(profileDir), JSON.stringify(root), 'utf8');
  } catch {
    // 预置失败不阻塞启动：DevTools 打开后仍会按当前语言偏好重开修正
  }
}

function parseDockSide(value: unknown): DevToolsDockSide | null {
  if (typeof value !== 'string') return null;
  return (DEVTOOLS_DOCK_SIDES as readonly string[]).includes(value)
    ? (value as DevToolsDockSide)
    : null;
}

function parsePollResult(
  value: unknown,
): { side: DevToolsDockSide | null; marker: string; rightClass: boolean } | null {
  if (!isRecord(value)) return null;
  return {
    side: parseDockSide(value.side),
    marker: typeof value.marker === 'string' ? value.marker.trim() : '',
    rightClass: value.rightClass === true,
  };
}

/**
 * 由主窗口实际几何判定 DevTools 停靠方式：
 * - 主页面视口尺寸 ≈ 窗口内容尺寸 → 独立窗口（即使 DevTools 前端重新加载后内部 dockSide 状态错乱）；
 * - 宽度明显变窄 → 侧边停靠（左/右参考 DevTools 前端提示）；
 * - 高度明显变矮且宽度未变 → 底部停靠。
 */
export function resolveEffectiveDockSide(
  contentWidth: number,
  contentHeight: number,
  viewport: { iw: number; ih: number },
  hint: DevToolsDockSide | null,
): DevToolsDockSide {
  const tolerance = 24;
  if (contentWidth <= 0 || contentHeight <= 0) return hint ?? 'undocked';
  const widthNarrow = viewport.iw < contentWidth - tolerance;
  const heightShort = viewport.ih < contentHeight - tolerance;
  if (!widthNarrow && !heightShort) return 'undocked';
  if (heightShort && !widthNarrow) return 'bottom';
  if (widthNarrow) {
    if (hint === 'left' || hint === 'right') return hint;
    if (hint === 'bottom') return 'bottom';
    // 提示不可靠时：左侧停靠会使主页面高度同时变矮（顶部让出 32px），右侧不会
    return heightShort ? 'left' : 'right';
  }
  return hint ?? 'undocked';
}

const VIEWPORT_SCRIPT = '({ iw: window.innerWidth, ih: window.innerHeight })';

/** 读取 DevTools 页面当前停靠方式提示与安全区样式标记（最终以主窗口几何判定为准） */
const DOCK_POLL_SCRIPT = `(() => {
  const dc = window.EUI && window.EUI.DockController && window.EUI.DockController.DockController;
  const inst = dc && typeof dc.instance === 'function' ? dc.instance() : null;
  let side = null;
  try { side = inst && typeof inst.dockSide === 'function' ? inst.dockSide() : null; } catch (e) { side = null; }
  if (side !== 'undocked' && side !== 'left' && side !== 'right' && side !== 'bottom') {
    const cls = document.body ? document.body.className : '';
    if (/\\bbottom\\b/.test(cls)) side = 'bottom';
    else if (/\\bleft\\b/.test(cls)) side = 'left';
    else if (/\\bright\\b/.test(cls)) side = 'right';
    else side = 'undocked';
  }
  const cs = getComputedStyle(document.documentElement);
  return {
    side: side,
    marker: cs.getPropertyValue('--moss-dock-css').trim(),
    rightClass: document.documentElement.classList.contains('moss-dock-right'),
  };
})()`;

/**
 * 右侧停靠时 DevTools 的安全区样式（注入一次、通过 html.moss-dock-right class 开关）：
 * - 仅当 html 带有 moss-dock-right 时：整个 DevTools 内容（body > .root-view 绝对定位 top:0）下移 32px，
 *   顶部让出的 32px 条使用顶栏色（--moss-dock-bg 随原生控制栏补间逐帧更新），
 *   与主界面 HTML 顶栏、原生窗口按钮区连成完整顶栏；
 * - 其它停靠方式/独立窗口不添加该 class，样式完全不影响 DevTools 自身布局。
 */
const DOCK_CSS = [
  ':root { --moss-dock-css: 1; }',
  'html.moss-dock-right, html.moss-dock-right body { background: var(--moss-dock-bg, #fafafa) !important; }',
  `html.moss-dock-right body > .root-view { top: ${DOCK_TITLEBAR_HEIGHT}px !important; height: calc(100% - ${DOCK_TITLEBAR_HEIGHT}px) !important; }`,
].join('\n');

export class DevToolsManager {
  private readonly profileDir: string;
  private readonly iconPath: string | null;
  private readonly scriptPath: string;
  private readonly initialTheme: DevToolsTheme;
  private locale: GuiLocale;
  private preferenceLanguage: string;
  private readonly states = new Map<BrowserWindow, DevToolsState>();
  private colorProvider: ((win: BrowserWindow) => string) | null = null;
  private nativeHelper: Win32DevToolsHelper | null = null;
  private disposed = false;

  constructor(options: DevToolsManagerOptions) {
    this.profileDir = options.profileDir;
    this.iconPath = options.iconPath ?? null;
    this.scriptPath = options.scriptPath ?? join(__dirname, 'win32-devtools-icon.ps1');
    this.initialTheme = options.initialTheme ?? 'dark';
    this.locale = options.locale;
    // 未设置过偏好时 DevTools 默认显示英文（等价于 en-US）
    this.preferenceLanguage =
      readDevToolsLanguagePreference(this.profileDir) ?? devToolsLanguagePreference('en');
    if (process.platform === 'win32') {
      // 提前启动常驻 Win32 辅助进程并完成 C# 编译，保证打开 DevTools / 切换主题时即时响应
      this.nativeHelper = new Win32DevToolsHelper({
        scriptPath: this.scriptPath,
        powershellPath: resolveWindowsPowerShellPath(),
      });
      this.nativeHelper.prewarm();
    }
  }

  getLocale(): GuiLocale {
    return this.locale;
  }

  /** 由主进程注入「读取当前窗口顶栏色」能力，用于右侧停靠安全区背景初始化 */
  setChromeColorProvider(provider: (win: BrowserWindow) => string): void {
    this.colorProvider = provider;
  }

  /** 在每个主窗口创建时注册 DevTools 生命周期监听 */
  registerWindow(win: BrowserWindow): void {
    this.getState(win);
    if (process.platform === 'win32') {
      const sourceHwnd = this.getNativeWindowHandleDecimal(win);
      if (sourceHwnd) this.nativeHelper?.setClassIcon(sourceHwnd);
    }
    win.webContents.on('devtools-opened', () => this.handleOpened(win));
    win.webContents.on('devtools-closed', () => this.handleClosed(win));
    win.on('closed', () => this.handleWindowClosed(win));
  }

  /** 切换开发人员工具：已打开则关闭；否则按记住的停靠方式打开（默认独立窗口） */
  toggle(win: BrowserWindow): void {
    if (win.isDestroyed()) return;
    const state = this.getState(win);
    if (win.webContents.isDevToolsOpened()) {
      win.webContents.closeDevTools();
      return;
    }
    const side = state.desiredDockSide;
    // Electron 在 WCO 下会把 right 强制改为 undocked，重开后由页面级 setDockSide 恢复
    state.pendingDockTarget = side === 'undocked' ? null : side;
    this.open(win, side === 'right' ? 'undocked' : side, true);
  }

  /** MOSS 界面语言变化时同步 DevTools：已打开的窗口按原停靠方式重开为新语言，并刷新窗口标题 */
  onLocaleChanged(locale: GuiLocale): void {
    if (locale === this.locale) return;
    this.locale = locale;
    const desired = devToolsLanguagePreference(locale);
    for (const [win, state] of this.states) {
      if (win.isDestroyed() || !win.webContents.isDevToolsOpened()) continue;
      if (this.preferenceLanguage !== desired) {
        state.languageFixFailed = false;
        void this.refreshOpenWindowLanguage(win, state, desired);
      } else {
        // 语言偏好已一致：仍需刷新已打开 DevTools 窗口标题（中文「开发人员工具」/ 英文「DevTools」）
        this.applyWindowIdentity(win, state);
      }
    }
  }

  /** MOSS 白/夜模式变化：同步 DevTools 页面主题与独立窗口系统标题栏 */
  setWindowTheme(win: BrowserWindow, theme: DevToolsTheme): void {
    if (win.isDestroyed()) return;
    const state = this.getState(win);
    if (state.theme === theme) return;
    state.theme = theme;
    if (!win.webContents.isDevToolsOpened()) return;
    void this.applyThemeToDevTools(win, state);
    this.scheduleNativeDevToolsTheme(win, state);
  }

  /** 原生窗口控制栏颜色每帧应用后同步右侧停靠安全区背景色 */
  updateDockBarColor(win: BrowserWindow, color: string): void {
    const state = this.states.get(win);
    if (!state) return;
    if (state.dockBarColor === color) return;
    state.dockBarColor = color;
    if (state.appliedDockSide !== 'right' || !state.injectedCssKey) return;
    if (win.isDestroyed()) return;
    const dt = win.webContents.devToolsWebContents;
    if (!dt) return;
    const code = `document.documentElement.style.setProperty('--moss-dock-bg', ${JSON.stringify(color)});`;
    void dt.executeJavaScript(code).catch(() => {
      // DevTools 页面切换中：下一轮轮询会重新注入安全区样式
    });
  }

  dispose(): void {
    this.disposed = true;
    this.nativeHelper?.dispose();
    this.nativeHelper = null;
    for (const state of this.states.values()) {
      this.stopPolling(state);
      this.clearScheduled(state);
    }
    this.states.clear();
  }

  private getState(win: BrowserWindow): DevToolsState {
    let state = this.states.get(win);
    if (!state) {
      state = {
        desiredDockSide: 'undocked',
        appliedDockSide: null,
        pendingDockTarget: null,
        injectedCssKey: null,
        dockBarColor: null,
        pollTimer: null,
        polling: false,
        titleTimers: [],
        languageFixFailed: false,
        prefsSynced: false,
        nativeIconPending: false,
        nativeIconApplied: false,
        nativeIconRetryScheduled: false,
        watchedDevTools: null,
        polledDevTools: null,
        theme: this.initialTheme,
        syncedTheme: null,
        nativeThemePending: false,
        nativeThemeApplied: null,
        nativeThemeRetryScheduled: false,
        nativeWatchSeq: 0,
      };
      this.states.set(win, state);
    }
    return state;
  }

  /**
   * 打开 DevTools 前预监听新窗口：窗口出现瞬间立即写入 MOSS 图标与标题栏深浅，
   * 避免 Electron 默认图标在初始阶段闪烁；失败/超时由既有一次性脚本兜底。
   */
  private armNativeWatch(win: BrowserWindow, state: DevToolsState): void {
    if (process.platform !== 'win32') return;
    if (state.pendingDockTarget === 'right') return;
    if (win.isDestroyed() || win.webContents.isDevToolsOpened()) return;
    const helper = this.nativeHelper;
    if (!helper) return;
    const sourceHwnd = this.getNativeWindowHandleDecimal(win);
    if (!sourceHwnd) return;
    const seq = state.nativeWatchSeq + 1;
    state.nativeWatchSeq = seq;
    const targetTheme = state.theme;
    const titleHex = toUtf16Hex(devToolsTitle(this.locale));
    state.nativeIconPending = true;
    state.nativeThemePending = true;
    void helper
      .watchNewWindow({
        sourceHwnd,
        titleHex,
        setIcon: true,
        dark: targetTheme,
        timeoutMs: 1500,
      })
      .then((ok) => {
        if (this.disposed || win.isDestroyed() || state.nativeWatchSeq !== seq) return;
        state.nativeIconPending = false;
        state.nativeThemePending = false;
        if (ok) {
          state.nativeIconApplied = true;
          state.nativeThemeApplied = targetTheme;
          state.nativeIconRetryScheduled = false;
          state.nativeThemeRetryScheduled = false;
          if (state.theme !== targetTheme) {
            state.nativeThemeApplied = null;
            this.scheduleNativeDevToolsTheme(win, state);
          }
          // WATCH 可能在窗口尚未显示/首帧前命中；窗口可见后补刷一次图标与标题栏主题
          this.schedule(
            win,
            state,
            () => {
              this.reassertNativeDevToolsChrome(win, state);
            },
            200,
          );
          return;
        }
        if (!win.webContents.isDevToolsOpened()) return;
        state.nativeIconRetryScheduled = false;
        this.scheduleNativeDevToolsIcon(win, state);
        if (state.nativeThemeApplied !== state.theme) {
          state.nativeThemeRetryScheduled = false;
          this.scheduleNativeDevToolsTheme(win, state);
        }
      });
  }

  private open(win: BrowserWindow, mode: DevToolsDockSide, activate: boolean): void {
    if (win.isDestroyed()) return;
    if (process.platform === 'win32' && mode === 'undocked') {
      this.armNativeWatch(win, this.getState(win));
    }
    try {
      win.webContents.openDevTools({ mode, title: devToolsTitle(this.locale), activate });
    } catch {
      // 打开失败时忽略
    }
  }

  private handleOpened(win: BrowserWindow): void {
    if (this.disposed || win.isDestroyed()) return;
    const state = this.getState(win);
    state.appliedDockSide = null;
    state.injectedCssKey = null;
    state.polling = false;
    state.prefsSynced = false;
    // 保留 nativeIconPending / nativeThemePending：打开前发出的 WATCH 可能仍在进行中，由回调负责清理
    state.nativeIconApplied = false;
    state.nativeIconRetryScheduled = false;
    state.syncedTheme = null;
    state.nativeThemeApplied = null;
    state.nativeThemeRetryScheduled = false;

    // DevTools 关闭期间切换过 MOSS 语言：写入新偏好并按原停靠方式重开一次
    const desiredLanguage = devToolsLanguagePreference(this.locale);
    if (!state.languageFixFailed && this.preferenceLanguage !== desiredLanguage) {
      void this.applyLanguageAndReopen(win, state, desiredLanguage);
      return;
    }

    this.applyWindowIdentity(win, state);
    this.watchDevToolsLoad(win, state);
    this.startPolling(win, state);
    if (process.platform === 'win32') {
      this.schedule(
        win,
        state,
        () => {
          this.scheduleNativeDevToolsIcon(win, state);
        },
        400,
      );
      // 窗口真正显示并完成首帧后强制补刷：覆盖 WATCH 在可见前应用导致标题栏未绘制新主题的竞态
      for (const delay of [450, 1000]) {
        this.schedule(
          win,
          state,
          () => {
            this.reassertNativeDevToolsChrome(win, state);
          },
          delay,
        );
      }
    }

    // 右侧停靠在 WCO 下会被 Electron 改回 undocked：加载完成后在页面内恢复
    if (state.pendingDockTarget === 'right') {
      this.schedule(
        win,
        state,
        () => {
          this.setDockSideInPage(win, state, 'right');
        },
        250,
      );
    }
  }

  private handleClosed(win: BrowserWindow): void {
    const state = this.states.get(win);
    if (!state) return;
    state.appliedDockSide = null;
    state.injectedCssKey = null;
    state.dockBarColor = null;
    state.polling = false;
    state.prefsSynced = false;
    state.nativeIconPending = false;
    state.nativeIconApplied = false;
    state.nativeIconRetryScheduled = false;
    state.polledDevTools = null;
    state.syncedTheme = null;
    state.nativeThemePending = false;
    state.nativeThemeApplied = null;
    state.nativeThemeRetryScheduled = false;
    state.nativeWatchSeq += 1;
    this.stopPolling(state);
    this.clearScheduled(state);
  }

  private handleWindowClosed(win: BrowserWindow): void {
    const state = this.states.get(win);
    if (state) {
      state.nativeWatchSeq += 1;
      this.stopPolling(state);
      this.clearScheduled(state);
    }
    this.states.delete(win);
  }

  private async applyLanguageAndReopen(
    win: BrowserWindow,
    state: DevToolsState,
    desiredLanguage: string,
  ): Promise<void> {
    const dt = win.webContents.devToolsWebContents;
    if (!dt) return;
    const ok = await this.setDevToolsPreferences(dt, [
      { name: 'language', value: desiredLanguage },
      { name: DEVTOOLS_PREF_DISABLE_LOCALE_INFO_BAR, value: 'true' },
      { name: DEVTOOLS_PREF_LAST_DOCK_STATE, value: JSON.stringify(state.desiredDockSide) },
    ]);
    if (!ok) {
      state.languageFixFailed = true;
      if (!win.isDestroyed() && win.webContents.isDevToolsOpened()) {
        this.applyWindowIdentity(win, state);
        this.startPolling(win, state);
      }
      return;
    }
    if (this.disposed || win.isDestroyed()) return;
    this.preferenceLanguage = desiredLanguage;
    state.languageFixFailed = false;
    this.reopenPreservingDock(win, state);
  }

  private async refreshOpenWindowLanguage(
    win: BrowserWindow,
    state: DevToolsState,
    desiredLanguage: string,
  ): Promise<void> {
    const dt = win.webContents.devToolsWebContents;
    if (!dt) return;
    // 以主窗口实际几何判定停靠方式（不信任重载后 DevTools 前端内部 dockSide 状态）
    let side: DevToolsDockSide | null = null;
    try {
      const raw: unknown = await dt.executeJavaScript(DOCK_POLL_SCRIPT);
      const info = parsePollResult(raw);
      side = await this.detectActualDockSide(win, dt, info?.side ?? null);
    } catch {
      // 读取失败时沿用已知停靠状态
    }
    if (side) {
      state.appliedDockSide = side;
      if (!state.pendingDockTarget) state.desiredDockSide = side;
    }
    if (this.disposed || win.isDestroyed() || !win.webContents.isDevToolsOpened()) return;
    const ok = await this.setDevToolsPreferences(dt, [
      { name: 'language', value: desiredLanguage },
      { name: DEVTOOLS_PREF_DISABLE_LOCALE_INFO_BAR, value: 'true' },
      { name: DEVTOOLS_PREF_LAST_DOCK_STATE, value: JSON.stringify(state.desiredDockSide) },
    ]);
    if (!ok) return;
    if (this.disposed || win.isDestroyed()) return;
    this.preferenceLanguage = desiredLanguage;
    this.reopenPreservingDock(win, state);
  }

  /** 关闭后按当前停靠方式重新打开（right 通过页面级 setDockSide 恢复） */
  private reopenPreservingDock(win: BrowserWindow, state: DevToolsState): void {
    if (win.isDestroyed()) return;
    const side = state.appliedDockSide ?? state.desiredDockSide;
    state.desiredDockSide = side;
    state.pendingDockTarget = side === 'undocked' ? null : side;
    const mode: DevToolsDockSide = side === 'right' ? 'undocked' : side;
    try {
      win.webContents.closeDevTools();
    } catch {
      // 忽略
    }
    setTimeout(() => {
      if (this.disposed || win.isDestroyed()) return;
      if (!win.webContents.isDevToolsOpened()) this.open(win, mode, true);
    }, 60);
  }

  /** 同步 DevTools 独立窗口标题（随语言）与 MOSS 图标（DevTools 窗口在打开后异步创建，延迟多次重试） */
  private applyWindowIdentity(win: BrowserWindow, state: DevToolsState): void {
    const apply = (): void => {
      if (win.isDestroyed() || !win.webContents.isDevToolsOpened()) return;
      const title = devToolsTitle(this.locale);
      try {
        win.webContents.setDevToolsTitle(title);
      } catch {
        // 忽略
      }
      const devToolsWindow = this.findDevToolsWindow(win);
      if (!devToolsWindow) return;
      try {
        devToolsWindow.setTitle(title);
      } catch {
        // 忽略
      }
      if (this.iconPath) {
        try {
          devToolsWindow.setIcon(this.iconPath);
        } catch {
          // 忽略
        }
      }
    };
    apply();
    for (const delay of [120, 400, 900]) {
      this.schedule(win, state, apply, delay);
    }
  }

  /** 查找 DevTools 内部窗口（独立窗口模式下由 Electron 创建，需同步标题与 MOSS 图标） */
  private findDevToolsWindow(win: BrowserWindow): BrowserWindow | null {
    if (win.isDestroyed()) return null;
    const BrowserWindowClass = getBrowserWindowClass();
    if (!BrowserWindowClass) return null;
    let dt: WebContents | null = null;
    try {
      dt = win.webContents.devToolsWebContents;
    } catch {
      dt = null;
    }
    if (dt) {
      try {
        const direct = BrowserWindowClass.fromWebContents(dt);
        if (direct && direct !== win && !direct.isDestroyed()) return direct;
      } catch {
        // 忽略
      }
    }
    for (const candidate of BrowserWindowClass.getAllWindows()) {
      if (candidate === win || candidate.isDestroyed()) continue;
      if (dt && candidate.webContents === dt) return candidate;
      try {
        if (candidate.webContents.getURL().startsWith('devtools://')) return candidate;
      } catch {
        // 忽略
      }
    }
    return null;
  }

  /** DevTools 前端自触发重载（设置/语言等）后重新应用标题、图标并刷新偏好同步标记 */
  private watchDevToolsLoad(win: BrowserWindow, state: DevToolsState): void {
    const dt = win.webContents.devToolsWebContents;
    if (!dt || state.watchedDevTools === dt) return;
    state.watchedDevTools = dt;
    dt.on('did-finish-load', () => {
      if (this.disposed || win.isDestroyed() || !win.webContents.isDevToolsOpened()) return;
      state.prefsSynced = false;
      state.syncedTheme = null;
      this.applyWindowIdentity(win, state);
      if (process.platform === 'win32') {
        state.nativeThemeApplied = null;
        state.nativeThemeRetryScheduled = false;
        if (state.appliedDockSide === 'undocked') {
          state.nativeIconApplied = false;
          state.nativeIconRetryScheduled = false;
          this.schedule(
            win,
            state,
            () => {
              this.scheduleNativeDevToolsIcon(win, state);
            },
            350,
          );
        }
        this.schedule(
          win,
          state,
          () => {
            this.reassertNativeDevToolsChrome(win, state);
          },
          450,
        );
      }
    });
  }

  /**
   * 强制重新应用原生图标与标题栏主题（忽略已应用标记）：
   * 用于窗口真正可见/首帧完成后的补刷，避免 WATCH 在可见前应用后标题栏停留在旧颜色直到点击激活。
   */
  private reassertNativeDevToolsChrome(win: BrowserWindow, state: DevToolsState): void {
    if (process.platform !== 'win32') return;
    if (win.isDestroyed() || !win.webContents.isDevToolsOpened()) return;
    if (state.appliedDockSide !== null && state.appliedDockSide !== 'undocked') return;
    if (state.appliedDockSide === null && state.desiredDockSide !== 'undocked') return;
    const targetTheme = state.theme;
    this.invokeNativeDevToolsCommand(win, { setIcon: true, dark: targetTheme === 'dark' }, (ok) => {
      if (!ok || this.disposed || win.isDestroyed()) return;
      if (state.theme !== targetTheme) return;
      state.nativeIconApplied = true;
      state.nativeThemeApplied = targetTheme;
      state.nativeIconRetryScheduled = false;
      state.nativeThemeRetryScheduled = false;
    });
  }

  /**
   * 把主窗口 HICON 复制到 DevTools 原生窗口（仅 Windows），并按当前 MOSS 主题设置独立窗口标题栏深浅。
   * Electron 43 的内部 DevTools 窗口不是可访问的 BrowserWindow，setIcon 无法作用于它；
   * 其 GetWindowAppIcon 为空时会退回 exe 默认图标，因此通过 Win32 WM_SETICON 复用主窗口已加载的 MOSS 图标；
   * 标题栏深浅通过 DWM 的 DWMWA_USE_IMMERSIVE_DARK_MODE 随白/夜模式切换。
   */
  private scheduleNativeDevToolsIcon(win: BrowserWindow, state: DevToolsState): void {
    if (process.platform !== 'win32' || state.nativeIconPending || state.nativeIconApplied) return;
    if (win.isDestroyed() || !win.webContents.isDevToolsOpened()) return;
    const targetTheme = state.theme;
    state.nativeIconPending = true;
    const handleResult = (ok: boolean): void => {
      state.nativeIconPending = false;
      if (this.disposed || win.isDestroyed()) return;
      if (ok) {
        state.nativeIconApplied = true;
        state.nativeThemeApplied = targetTheme;
        return;
      }
      if (!state.nativeIconRetryScheduled) {
        state.nativeIconRetryScheduled = true;
        this.schedule(
          win,
          state,
          () => {
            this.scheduleNativeDevToolsIcon(win, state);
          },
          700,
        );
      }
    };
    this.invokeNativeDevToolsCommand(
      win,
      { setIcon: true, dark: targetTheme === 'dark' },
      handleResult,
    );
  }

  /** 主题变化时同步独立 DevTools 窗口标题栏深浅（仅 Windows + 独立窗口） */
  private scheduleNativeDevToolsTheme(win: BrowserWindow, state: DevToolsState): void {
    if (process.platform !== 'win32') return;
    if (state.appliedDockSide !== 'undocked' && state.desiredDockSide !== 'undocked') return;
    if (win.isDestroyed() || !win.webContents.isDevToolsOpened()) return;
    if (state.nativeThemePending || state.nativeThemeApplied === state.theme) return;
    const targetTheme = state.theme;
    state.nativeThemePending = true;
    const handleResult = (ok: boolean): void => {
      state.nativeThemePending = false;
      if (this.disposed || win.isDestroyed()) return;
      if (ok) {
        state.nativeThemeApplied = targetTheme;
        return;
      }
      if (!state.nativeThemeRetryScheduled) {
        state.nativeThemeRetryScheduled = true;
        this.schedule(
          win,
          state,
          () => {
            if (state.nativeThemeApplied !== state.theme) {
              this.scheduleNativeDevToolsTheme(win, state);
            }
          },
          700,
        );
      }
    };
    this.invokeNativeDevToolsCommand(
      win,
      { setIcon: false, dark: targetTheme === 'dark' },
      handleResult,
    );
  }

  /** 优先经常驻 helper 执行原生 chrome 命令；helper 不可用或失败时回退一次性脚本 */
  private invokeNativeDevToolsCommand(
    win: BrowserWindow,
    params: { setIcon: boolean; dark: boolean | null },
    onResult: (ok: boolean) => void,
  ): void {
    const helper = this.nativeHelper;
    if (!helper) {
      this.invokeNativeDevToolsScript(win, params, onResult);
      return;
    }
    if (win.isDestroyed() || !win.webContents.isDevToolsOpened()) {
      onResult(false);
      return;
    }
    const sourceHwnd = this.getNativeWindowHandleDecimal(win);
    if (!sourceHwnd) {
      onResult(false);
      return;
    }
    const titleHex = toUtf16Hex(devToolsTitle(this.locale));
    void helper
      .applyChrome({
        sourceHwnd,
        titleHex,
        setIcon: params.setIcon,
        dark: params.dark === null ? null : params.dark ? 'dark' : 'light',
      })
      .then((ok) => {
        if (ok) {
          onResult(true);
          return;
        }
        if (this.disposed || win.isDestroyed()) {
          onResult(false);
          return;
        }
        this.invokeNativeDevToolsScript(win, params, onResult);
      });
  }

  /** 调用 Win32 辅助脚本（一次性兜底）：复制主窗口图标与/或设置 DevTools 窗口标题栏深浅 */
  private invokeNativeDevToolsScript(
    win: BrowserWindow,
    params: { setIcon: boolean; dark: boolean | null },
    onResult: (ok: boolean) => void,
  ): void {
    if (win.isDestroyed() || !win.webContents.isDevToolsOpened()) {
      onResult(false);
      return;
    }
    const scriptPath = this.scriptPath;
    if (!existsSync(scriptPath)) {
      onResult(false);
      return;
    }
    const sourceHwnd = this.getNativeWindowHandleDecimal(win);
    if (!sourceHwnd) {
      onResult(false);
      return;
    }
    const powershell = resolveWindowsPowerShellPath();
    const args = [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-WindowStyle',
      'Hidden',
      '-File',
      scriptPath,
      '-TargetPid',
      String(process.pid),
      '-SourceHwnd',
      sourceHwnd,
      '-TitleHex',
      toUtf16Hex(devToolsTitle(this.locale)),
      '-SetIcon',
      params.setIcon ? '1' : '0',
    ];
    if (params.dark !== null) {
      args.push('-Dark', params.dark ? '1' : '0');
    }
    try {
      execFile(powershell, args, { windowsHide: true, timeout: 8000 }, (error, stdout) => {
        onResult(!error && String(stdout).trim().startsWith('ok'));
      });
    } catch {
      onResult(false);
    }
  }

  private getNativeWindowHandleDecimal(win: BrowserWindow): string | null {
    try {
      const buffer = win.getNativeWindowHandle();
      if (!buffer || buffer.length < 4) return null;
      if (buffer.length >= 8) return buffer.readBigInt64LE(0).toString();
      return String(buffer.readUInt32LE(0));
    } catch {
      return null;
    }
  }

  /**
   * 把当前 MOSS 主题下发到 DevTools 页面并持久化：
   * - 优先通过 DevTools 前端主题设置对象即时切换（无需重开/重载）；
   * - 页面重建/未就绪时由 pollOnce 下一轮重试。
   * 注意：不重载 DevTools 前端（重载会打乱 DevTools 前端内部 dockSide 状态）。
   */
  private async applyThemeToDevTools(win: BrowserWindow, state: DevToolsState): Promise<void> {
    if (this.disposed || win.isDestroyed() || !win.webContents.isDevToolsOpened()) return;
    const dt = win.webContents.devToolsWebContents;
    if (!dt) return;
    const targetTheme = state.theme;
    const result = await this.writeDevToolsTheme(dt, targetTheme);
    if (!result.persisted && !result.live) return;
    if (this.disposed || win.isDestroyed() || state.theme !== targetTheme) return;
    if (!win.webContents.isDevToolsOpened()) return;
    if (win.webContents.devToolsWebContents !== dt) return;
    state.syncedTheme = targetTheme;
  }

  /**
   * 在 DevTools 页面写入 theme 偏好并即时切换主题样式。
   * Electron 43 的 DevTools 前端通过 html 的 theme-with-dark-background / theme-with-light-background
   * class 驱动全部配色（主体与工具栏），外部无法访问其内部 Settings 模块，故直接切换 class 并持久化偏好。
   */
  private async writeDevToolsTheme(
    dt: WebContents,
    theme: DevToolsTheme,
  ): Promise<{ persisted: boolean; live: boolean }> {
    const code = `(() => {
      const theme = ${JSON.stringify(theme)};
      const dark = theme === 'dark';
      let persisted = false;
      try {
        const host = window.InspectorFrontendHost;
        if (host && typeof host.setPreference === 'function') {
          host.setPreference(${JSON.stringify(DEVTOOLS_PREF_THEME)}, JSON.stringify(theme));
          persisted = true;
        }
      } catch (e) {}
      let live = false;
      try {
        const root = document.documentElement;
        const toggle = (el) => {
          if (!el || !el.classList) return;
          if (
            el !== root &&
            !el.classList.contains('theme-with-dark-background') &&
            !el.classList.contains('theme-with-light-background')
          ) {
            return;
          }
          el.classList.toggle('theme-with-dark-background', dark);
          el.classList.toggle('theme-with-light-background', !dark);
        };
        toggle(root);
        toggle(document.body);
        try {
          root.style.colorScheme = theme;
        } catch (e) {}
        live = root.classList.contains(
          dark ? 'theme-with-dark-background' : 'theme-with-light-background',
        );
      } catch (e) {}
      return { persisted: persisted, live: live };
    })()`;
    try {
      const result: unknown = await dt.executeJavaScript(code);
      if (isRecord(result)) {
        return { persisted: result.persisted === true, live: result.live === true };
      }
      return { persisted: false, live: false };
    } catch {
      return { persisted: false, live: false };
    }
  }

  /** 在 DevTools 页面内写入偏好（InspectorFrontendHost.setPreference，值需为 DevTools 序列化字符串） */
  private async setDevToolsPreferences(
    dt: WebContents,
    entries: ReadonlyArray<{ name: string; value: string }>,
  ): Promise<boolean> {
    if (entries.length === 0) return true;
    const pairs = entries
      .map((entry) => `[${JSON.stringify(entry.name)}, ${JSON.stringify(entry.value)}]`)
      .join(',');
    const code = `(() => {
      const host = window.InspectorFrontendHost;
      if (!host || typeof host.setPreference !== 'function') return false;
      try {
        for (const pair of [${pairs}]) host.setPreference(pair[0], pair[1]);
        return true;
      } catch (e) {
        return false;
      }
    })()`;
    try {
      const result: unknown = await dt.executeJavaScript(code);
      return result === true;
    } catch {
      return false;
    }
  }

  private schedule(
    win: BrowserWindow,
    state: DevToolsState,
    fn: () => void,
    delayMs: number,
  ): void {
    const timer = setTimeout(() => {
      state.titleTimers = state.titleTimers.filter((item) => item !== timer);
      if (!this.disposed && !win.isDestroyed()) fn();
    }, delayMs);
    state.titleTimers.push(timer);
  }

  private clearScheduled(state: DevToolsState): void {
    for (const timer of state.titleTimers) clearTimeout(timer);
    state.titleTimers = [];
  }

  private startPolling(win: BrowserWindow, state: DevToolsState): void {
    this.stopPolling(state);
    state.pollTimer = setInterval(() => {
      void this.pollOnce(win, state);
    }, DOCK_POLL_INTERVAL_MS);
    void this.pollOnce(win, state);
  }

  private stopPolling(state: DevToolsState): void {
    if (state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  /** 读取 DevTools 页面提示并结合主窗口几何判定实际停靠方式；读取失败返回 null（本轮跳过） */
  private async detectActualDockSide(
    win: BrowserWindow,
    dt: WebContents,
    hint: DevToolsDockSide | null,
  ): Promise<DevToolsDockSide | null> {
    if (win.isDestroyed() || !win.webContents.isDevToolsOpened()) return null;
    if (win.webContents.devToolsWebContents !== dt) return null;
    let viewport: { iw: number; ih: number } | null = null;
    try {
      const raw: unknown = await win.webContents.executeJavaScript(VIEWPORT_SCRIPT);
      if (isRecord(raw) && typeof raw.iw === 'number' && typeof raw.ih === 'number') {
        viewport = { iw: raw.iw, ih: raw.ih };
      }
    } catch {
      return null;
    }
    if (!viewport) return null;
    let contentWidth = 0;
    let contentHeight = 0;
    try {
      [contentWidth, contentHeight] = win.getContentSize();
    } catch {
      return null;
    }
    return resolveEffectiveDockSide(contentWidth, contentHeight, viewport, hint);
  }

  private async pollOnce(win: BrowserWindow, state: DevToolsState): Promise<void> {
    if (state.polling) return;
    if (this.disposed || win.isDestroyed() || !win.webContents.isDevToolsOpened()) return;
    const dt = win.webContents.devToolsWebContents;
    if (!dt) return;
    state.polling = true;
    try {
      let raw: unknown;
      try {
        raw = await dt.executeJavaScript(DOCK_POLL_SCRIPT);
      } catch {
        return;
      }
      if (this.disposed || win.isDestroyed() || !win.webContents.isDevToolsOpened()) return;
      if (win.webContents.devToolsWebContents !== dt) return;
      const info = parsePollResult(raw);
      if (!info) return;
      const side = await this.detectActualDockSide(win, dt, info.side);
      if (!side) return;
      if (this.disposed || win.isDestroyed() || !win.webContents.isDevToolsOpened()) return;
      if (win.webContents.devToolsWebContents !== dt) return;

      const previousSide = state.appliedDockSide;
      const changed = previousSide !== side;
      const devToolsPageChanged = state.polledDevTools !== dt;
      state.polledDevTools = dt;
      state.appliedDockSide = side;

      if (state.pendingDockTarget) {
        if (side === state.pendingDockTarget) state.pendingDockTarget = null;
      } else {
        // 记住用户主动选择的停靠方式（默认独立窗口）
        state.desiredDockSide = side;
      }

      if (changed) {
        this.applyWindowIdentity(win, state);
        this.watchDevToolsLoad(win, state);
        if (side !== 'undocked') {
          state.nativeThemeApplied = null;
          state.nativeThemeRetryScheduled = false;
        }
        if (
          process.platform === 'win32' &&
          side === 'undocked' &&
          previousSide !== null &&
          previousSide !== 'undocked'
        ) {
          state.nativeIconApplied = false;
          state.nativeIconRetryScheduled = false;
          state.nativeThemeApplied = null;
          state.nativeThemeRetryScheduled = false;
          this.schedule(
            win,
            state,
            () => {
              this.scheduleNativeDevToolsIcon(win, state);
            },
            400,
          );
        }
      } else if (devToolsPageChanged) {
        this.watchDevToolsLoad(win, state);
      }

      // 停靠方式或 DevTools 内部页面变化：重新同步偏好（新页面需等待 InspectorFrontendHost 就绪，失败下轮重试）
      if (changed || devToolsPageChanged) state.prefsSynced = false;
      if (!state.prefsSynced) {
        const synced = await this.setDevToolsPreferences(dt, [
          { name: DEVTOOLS_PREF_DISABLE_LOCALE_INFO_BAR, value: 'true' },
          { name: DEVTOOLS_PREF_LAST_DOCK_STATE, value: JSON.stringify(side) },
          { name: DEVTOOLS_PREF_THEME, value: JSON.stringify(state.theme) },
        ]);
        if (synced) state.prefsSynced = true;
      }

      if (this.disposed || win.isDestroyed() || !win.webContents.isDevToolsOpened()) return;
      if (win.webContents.devToolsWebContents !== dt) return;

      // 主题跟随 MOSS 白/夜模式：页面加载/重载后重新下发主题（不重开 DevTools）
      if (state.syncedTheme !== state.theme) {
        await this.applyThemeToDevTools(win, state);
        if (this.disposed || win.isDestroyed() || !win.webContents.isDevToolsOpened()) return;
        if (win.webContents.devToolsWebContents !== dt) return;
      }

      if (side === 'right') {
        // CSS 注入一次（页面重载后 marker 失效则重新注入），右侧状态由 html class 控制
        if (!state.injectedCssKey || info.marker !== '1') {
          await this.ensureDockCss(win, state, dt);
        }
        this.applyDockVisualState(win, state, dt, true);
      } else if (info.rightClass || changed) {
        this.applyDockVisualState(win, state, dt, false);
      }
    } finally {
      state.polling = false;
    }
  }

  /** 注入安全区样式表（幂等：仅当当前 DevTools 页面未注入时调用）；不依赖 removeInsertedCSS 切换 */
  private async ensureDockCss(
    win: BrowserWindow,
    state: DevToolsState,
    dt: WebContents,
  ): Promise<void> {
    let key: string;
    try {
      key = await dt.insertCSS(DOCK_CSS);
    } catch {
      return;
    }
    if (
      this.disposed ||
      win.isDestroyed() ||
      !win.webContents.isDevToolsOpened() ||
      win.webContents.devToolsWebContents !== dt
    ) {
      try {
        await dt.removeInsertedCSS(key);
      } catch {
        // 忽略
      }
      return;
    }
    state.injectedCssKey = key;
  }

  /** 通过 html.moss-dock-right class 与 --moss-dock-bg 变量切换安全区（右侧停靠）或恢复原样 */
  private applyDockVisualState(
    win: BrowserWindow,
    state: DevToolsState,
    dt: WebContents,
    right: boolean,
  ): void {
    if (right) {
      const color = state.dockBarColor ?? this.colorProvider?.(win) ?? '#fafafa';
      state.dockBarColor = color;
      const code = `(() => {
        const root = document.documentElement;
        root.classList.add('moss-dock-right');
        root.style.setProperty('--moss-dock-bg', ${JSON.stringify(color)});
      })()`;
      void dt.executeJavaScript(code).catch(() => {});
      return;
    }
    const code = `(() => {
      const root = document.documentElement;
      root.classList.remove('moss-dock-right');
      root.style.removeProperty('--moss-dock-bg');
    })()`;
    void dt.executeJavaScript(code).catch(() => {});
    state.dockBarColor = null;
  }

  private setDockSideInPage(
    win: BrowserWindow,
    state: DevToolsState,
    side: DevToolsDockSide,
  ): void {
    if (this.disposed || win.isDestroyed()) return;
    const dt = win.webContents.devToolsWebContents;
    if (!dt) return;
    const code = `(() => { try { const dc = window.EUI.DockController.DockController.instance(); dc.setDockSide(${JSON.stringify(side)}); } catch (e) {} })()`;
    void dt.executeJavaScript(code).catch(() => {
      // DevTools 页面尚未就绪：轮询会读取到实际停靠状态
    });
    // 页面停靠状态切换后立即补一轮轮询，尽快注入右侧安全区样式并记录停靠方式
    this.schedule(
      win,
      state,
      () => {
        void this.pollOnce(win, state);
      },
      120,
    );
  }
}
