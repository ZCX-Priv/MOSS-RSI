// electron/gui/window-chrome.ts
// 原生窗口控制栏（titleBarOverlay）同步控制器：GUI 与 ServerUI 窗口共用。
// 负责顶栏色补间（ease-in-out）、符号色延迟切换（主题圆形揭示波前抵达控件时）、
// 焦点切换（激活态透明 overlay / 失焦实色遮挡）与窗口底色同步。

import { type BrowserWindow, nativeTheme } from 'electron';

import { computeOverlaySymbolDelayMs, easeInOut, interpolateHexColor } from './chrome-animation';

/** MOSS 界面明暗主题 */
export type GuiTheme = 'light' | 'dark';

/** 与主进程 GUI_TITLEBAR_HEIGHT、原生 titleBarOverlay 高度保持一致 */
export const GUI_TITLEBAR_HEIGHT = 32;

/** 原生 titleBarOverlay 背景完全透明：窗口控制按钮直接叠在页面顶栏上，随页面主题揭示自然变化 */
export const TITLEBAR_OVERLAY_TRANSPARENT = '#00000000';

/** 原生窗口控制栏颜色补间的帧间隔（约 60fps） */
const CHROME_ANIMATION_FRAME_MS = 16;

/** Windows 原生三枚窗口控制按钮总宽度（CSS px）；用于计算主题揭示波前抵达控件中心的时刻 */
const WINDOW_CONTROLS_WIDTH = 138;

/** 与 UI/WebUI/src/styles/global.css 中 --sidebar / --sidebar-foreground / --background 对应的 sRGB 初始值。 */
export const INITIAL_CHROME = {
  dark: { color: '#171717', symbolColor: '#fafafa', background: '#0a0a0a' },
  light: { color: '#fafafa', symbolColor: '#0a0a0a', background: '#ffffff' },
} as const;

export interface WindowChromePayload {
  color?: string;
  symbolColor?: string;
  theme?: GuiTheme;
  durationMs?: number;
  originX?: number;
  originY?: number;
  revealRadius?: number;
}

interface WindowChromeState {
  /** 当前已跟踪的顶栏色（用于 DevTools 右侧安全区条与窗口底色；透明覆盖层不再绘制背景色） */
  color: string;
  symbolColor: string;
  /** 当前窗口是否聚焦：失焦时用顶栏色实色覆盖透明 overlay，避免系统着色透出 */
  focused: boolean;
  /** 最近一次实际写入原生 titleBarOverlay 的背景色（透明或实色） */
  appliedOverlayColor: string | null;
  /** 最近一次实际写入原生 titleBarOverlay 的符号色 */
  appliedSymbolColor: string | null;
  /** 最近一次实际写入窗口底色（setBackgroundColor）的颜色 */
  appliedBackgroundColor: string | null;
  /** 当前 MOSS 明暗主题（供 DevTools 主题跟随） */
  theme: GuiTheme;
  /** 进行中的顶栏色补间（服务 DevTools 侧边安全区条/窗口底色） */
  animation: {
    timer: NodeJS.Timeout;
    startTime: number;
    durationMs: number;
    fromColor: string;
    toColor: string;
  } | null;
  /** 等待主题揭示波前抵达控件区域的符号色切换 */
  pendingSymbol: {
    timer: NodeJS.Timeout;
    target: string;
  } | null;
}

interface WindowChromeControllerOptions {
  titlebarHeight?: number;
  /** 顶栏色每次落定/补间中间帧回调（DevTools 侧边安全区同步背景色） */
  onColorApplied?: (win: BrowserWindow, color: string) => void;
  /** 明暗主题变化回调（DevTools 页面主题与独立窗口标题栏） */
  onThemeSync?: (win: BrowserWindow, theme: GuiTheme) => void;
}

/** 校验来自渲染进程的 CSS 颜色（只接受 #rrggbb 或 rgb(r,g,b)）。 */
function isValidGuiCssColor(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  return (
    /^#[0-9a-fA-F]{6}$/.test(value) ||
    /^rgb\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*\)$/.test(value)
  );
}

export class WindowChromeController {
  private readonly states = new Map<BrowserWindow, WindowChromeState>();
  private readonly titlebarHeight: number;
  private readonly onColorApplied?: (win: BrowserWindow, color: string) => void;
  private readonly onThemeSync?: (win: BrowserWindow, theme: GuiTheme) => void;

  constructor(options: WindowChromeControllerOptions = {}) {
    this.titlebarHeight = options.titlebarHeight ?? GUI_TITLEBAR_HEIGHT;
    this.onColorApplied = options.onColorApplied;
    this.onThemeSync = options.onThemeSync;
  }

  /** 新窗口创建时登记初始 chrome 状态。 */
  register(win: BrowserWindow, initial?: { theme?: GuiTheme }): void {
    if (this.states.has(win)) return;
    const dark = initial?.theme ? initial.theme === 'dark' : nativeTheme.shouldUseDarkColors;
    const chrome = dark ? { ...INITIAL_CHROME.dark } : { ...INITIAL_CHROME.light };
    this.states.set(win, {
      color: chrome.color,
      symbolColor: chrome.symbolColor,
      focused: win.isFocused(),
      appliedOverlayColor: TITLEBAR_OVERLAY_TRANSPARENT,
      appliedSymbolColor: chrome.symbolColor,
      appliedBackgroundColor: chrome.background,
      theme: dark ? 'dark' : 'light',
      animation: null,
      pendingSymbol: null,
    });
  }

  /** 当前窗口顶栏色（补间中取目标色），供 DevTools 右侧安全区背景初始化使用。 */
  getChromeColor(win: BrowserWindow): string {
    const state = this.states.get(win);
    if (state) return state.animation ? state.animation.toColor : state.color;
    const dark = nativeTheme.shouldUseDarkColors;
    return dark ? INITIAL_CHROME.dark.color : INITIAL_CHROME.light.color;
  }

  /** 窗口焦点变化：失焦落定补间并用顶栏色实色 overlay 遮挡系统着色；聚焦恢复透明 overlay。 */
  handleFocus(win: BrowserWindow, focused: boolean): void {
    const state = this.states.get(win);
    if (!state) return;
    state.focused = focused;
    if (!focused) this.settle(win);
    this.applyWindowChrome(win, state);
  }

  /**
   * 渲染进程上报顶栏实算颜色后，同步原生窗口控制按钮与窗口底色。
   * 原生覆盖层背景在激活态保持透明（页面顶栏/主题揭示直接透出），这里：
   * - 顶栏色：按 ease-in-out 补间（用于 DevTools 右侧安全区条与窗口底色），补间中间帧不调用原生 API；
   * - 符号色：过渡中等到圆形揭示波前抵达控件区域再一次性切换，平时立即应用；
   * - 主题：变化时通知 DevTools 同步明暗主题；
   * 无 durationMs 的同步会中止补间并立即落到精确目标色。
   */
  syncWindowChrome(win: BrowserWindow, payload: WindowChromePayload): void {
    if (!win || win.isDestroyed()) return;
    const color = isValidGuiCssColor(payload.color) ? payload.color.toLowerCase() : null;
    const symbolColor = isValidGuiCssColor(payload.symbolColor)
      ? payload.symbolColor.toLowerCase()
      : null;
    const theme: GuiTheme | null =
      payload.theme === 'light' || payload.theme === 'dark' ? payload.theme : null;
    if (!color && !symbolColor && !theme) return;

    const state = this.ensureChromeState(win);
    if (theme && theme !== state.theme) {
      state.theme = theme;
      try {
        this.onThemeSync?.(win, theme);
      } catch {
        // 回调异常不影响窗口颜色同步
      }
    }
    if (!color && !symbolColor) return;

    // 新目标到来：中止上一轮补间与待定符号色（以当前实际显示状态为新起点）
    if (state.animation) {
      clearInterval(state.animation.timer);
      state.animation = null;
    }
    if (state.pendingSymbol) {
      clearTimeout(state.pendingSymbol.timer);
      state.pendingSymbol = null;
    }

    const targetColor = color ?? state.color;
    const targetSymbolColor = symbolColor ?? state.symbolColor;
    const durationMs =
      typeof payload.durationMs === 'number' &&
      Number.isFinite(payload.durationMs) &&
      payload.durationMs > 0
        ? Math.min(payload.durationMs, 2000)
        : 0;

    // 顶栏色（DevTools 侧边安全区条/窗口底色；激活态透明覆盖层不绘制背景块）
    if (targetColor !== state.color) {
      if (durationMs > 0) {
        this.startChromeAnimation(win, state, {
          fromColor: state.color,
          toColor: targetColor,
          durationMs,
        });
      } else {
        state.color = targetColor;
        this.applyWindowChrome(win, state);
      }
    }

    // 符号色
    if (targetSymbolColor !== state.symbolColor) {
      if (durationMs > 0) {
        const delayMs = this.computeSymbolDelayMs(win, durationMs, payload);
        const timer = setTimeout(() => {
          if (state.pendingSymbol?.timer === timer) state.pendingSymbol = null;
          if (win.isDestroyed()) return;
          state.symbolColor = targetSymbolColor;
          this.applyWindowChrome(win, state);
        }, delayMs);
        state.pendingSymbol = { timer, target: targetSymbolColor };
      } else {
        state.symbolColor = targetSymbolColor;
        this.applyWindowChrome(win, state);
      }
    }
  }

  /** 立即把进行中的补间与待定符号色落到目标并清理定时器；无进行中状态时无操作。 */
  settle(win: BrowserWindow | null): void {
    if (!win || win.isDestroyed()) return;
    const state = this.states.get(win);
    if (!state) return;
    let dirty = false;
    if (state.animation) {
      const { timer, toColor } = state.animation;
      clearInterval(timer);
      state.animation = null;
      state.color = toColor;
      dirty = true;
    }
    if (state.pendingSymbol) {
      clearTimeout(state.pendingSymbol.timer);
      state.symbolColor = state.pendingSymbol.target;
      state.pendingSymbol = null;
      dirty = true;
    }
    if (dirty) this.applyWindowChrome(win, state);
  }

  /** 窗口关闭时清理状态与定时器。 */
  dispose(win: BrowserWindow): void {
    const state = this.states.get(win);
    if (!state) return;
    if (state.animation) {
      clearInterval(state.animation.timer);
      state.animation = null;
    }
    if (state.pendingSymbol) {
      clearTimeout(state.pendingSymbol.timer);
      state.pendingSymbol = null;
    }
    this.states.delete(win);
  }

  /** 计算主题揭示波前抵达右上角原生窗口控件中心的时间（ms）。 */
  private computeSymbolDelayMs(
    win: BrowserWindow,
    durationMs: number,
    payload: { originX?: number; originY?: number; revealRadius?: number },
  ): number {
    const originX = payload.originX;
    const originY = payload.originY;
    const revealRadius = payload.revealRadius;
    if (
      typeof originX !== 'number' ||
      !Number.isFinite(originX) ||
      typeof originY !== 'number' ||
      !Number.isFinite(originY) ||
      typeof revealRadius !== 'number' ||
      !Number.isFinite(revealRadius) ||
      revealRadius <= 0
    ) {
      return durationMs;
    }
    let contentWidth = 0;
    let zoomFactor = 1;
    try {
      [contentWidth] = win.getContentSize();
      zoomFactor = win.webContents.getZoomFactor();
    } catch {
      return durationMs;
    }
    if (!Number.isFinite(contentWidth) || contentWidth <= 0) return durationMs;
    const safeZoom = Number.isFinite(zoomFactor) && zoomFactor > 0 ? zoomFactor : 1;
    const cssWidth = contentWidth / safeZoom;
    return computeOverlaySymbolDelayMs({
      durationMs,
      originX,
      originY,
      radius: revealRadius,
      targetX: Math.max(0, cssWidth - WINDOW_CONTROLS_WIDTH / 2),
      targetY: this.titlebarHeight / 2,
    });
  }

  private ensureChromeState(win: BrowserWindow): WindowChromeState {
    let state = this.states.get(win);
    if (!state) {
      this.register(win);
      state = this.states.get(win);
    }
    if (!state) {
      const dark = nativeTheme.shouldUseDarkColors;
      const chrome = dark ? { ...INITIAL_CHROME.dark } : { ...INITIAL_CHROME.light };
      state = {
        color: chrome.color,
        symbolColor: chrome.symbolColor,
        focused: win.isFocused(),
        appliedOverlayColor: TITLEBAR_OVERLAY_TRANSPARENT,
        appliedSymbolColor: chrome.symbolColor,
        appliedBackgroundColor: chrome.background,
        theme: dark ? 'dark' : 'light',
        animation: null,
        pendingSymbol: null,
      };
      this.states.set(win, state);
    }
    return state;
  }

  private startChromeAnimation(
    win: BrowserWindow,
    state: WindowChromeState,
    params: { fromColor: string; toColor: string; durationMs: number },
  ): void {
    const { fromColor, toColor, durationMs } = params;
    const startTime = Date.now();
    const tick = (): void => {
      if (win.isDestroyed()) {
        this.dispose(win);
        return;
      }
      const elapsed = Date.now() - startTime;
      const progress = Math.min(1, elapsed / durationMs);
      if (progress >= 1) {
        const active = state.animation;
        if (active) clearInterval(active.timer);
        state.animation = null;
        state.color = toColor;
        this.applyWindowChrome(win, state);
        return;
      }
      const nextColor = interpolateHexColor(fromColor, toColor, easeInOut(progress));
      state.color = nextColor;
      // 补间中间帧只更新状态与外部颜色观察者（DevTools 侧边安全区），不调用原生窗口 API，避免每帧重绘非客户区
      this.notifyChromeColor(win, nextColor);
    };
    const timer = setInterval(tick, CHROME_ANIMATION_FRAME_MS);
    state.animation = {
      timer,
      startTime,
      durationMs,
      fromColor,
      toColor,
    };
  }

  /** 通知外部颜色观察者（DevTools 右侧安全区背景） */
  private notifyChromeColor(win: BrowserWindow, color: string): void {
    try {
      this.onColorApplied?.(win, color);
    } catch {
      // 回调异常不影响窗口颜色同步
    }
  }

  /**
   * 原生窗口 chrome 落定：幂等写入 overlay 与窗口底色，并通知外部观察者。
   * 补间中间帧不调用本方法，只有状态落定/符号色切换/焦点变化时才触发原生调用。
   */
  private applyWindowChrome(win: BrowserWindow, state: WindowChromeState): void {
    if (win.isDestroyed()) return;
    this.applyTitleBarOverlay(win, state);
    this.applyWindowBackground(win, state);
    this.notifyChromeColor(win, state.color);
  }

  /**
   * 幂等写入原生 titleBarOverlay：
   * - 激活：目标背景透明（页面顶栏直接透出）；已为透明时仅传 symbolColor、省略 color，避免触碰 caption 背景重绘；
   * - 失焦：目标背景为当前顶栏色实色，遮挡透明层在非激活/重绘瞬间可能透出的系统着色。
   */
  private applyTitleBarOverlay(win: BrowserWindow, state: WindowChromeState): void {
    if (process.platform === 'darwin') return;
    const overlayColor = state.focused ? TITLEBAR_OVERLAY_TRANSPARENT : state.color;
    const colorChanged = state.appliedOverlayColor !== overlayColor;
    const symbolChanged = state.appliedSymbolColor !== state.symbolColor;
    if (!colorChanged && !symbolChanged) return;
    const options: { color?: string; symbolColor: string; height: number } = {
      symbolColor: state.symbolColor,
      height: this.titlebarHeight,
    };
    if (colorChanged || !state.focused) options.color = overlayColor;
    try {
      win.setTitleBarOverlay(options);
      state.appliedOverlayColor = overlayColor;
      state.appliedSymbolColor = state.symbolColor;
    } catch {
      // 窗口不支持 overlay 时忽略
    }
  }

  /** 窗口底色仅在顶栏色落定时写入一次（补间中间帧不调用 setBackgroundColor） */
  private applyWindowBackground(win: BrowserWindow, state: WindowChromeState): void {
    if (state.animation) return;
    if (state.appliedBackgroundColor === state.color) return;
    try {
      win.setBackgroundColor(state.color);
      state.appliedBackgroundColor = state.color;
    } catch {
      // 忽略
    }
  }
}
