// UI/GUI/src/bridge/gui-bridge.ts
// GUI 预加载桥访问与原生窗口色同步工具。

import type { GuiAction, MossGuiApi, MossGuiInfo } from './gui';

/** 当前是否运行在 GUI 窗口中。 */
export function isGuiRuntime(): boolean {
  return typeof window !== 'undefined' && Boolean(window.mossGui);
}

export function getGuiBridge(): MossGuiApi | undefined {
  if (typeof window === 'undefined') return undefined;
  return window.mossGui;
}

export function getGuiInfo(): MossGuiInfo | undefined {
  try {
    return getGuiBridge()?.getInfo();
  } catch {
    return undefined;
  }
}

export function getGuiPlatform(): string {
  const info = getGuiInfo();
  if (info?.platform) return info.platform;
  if (typeof navigator !== 'undefined') {
    const ua = navigator.userAgent || '';
    if (/Mac/i.test(ua)) return 'darwin';
    if (/Linux/i.test(ua) && !/Android/i.test(ua)) return 'linux';
  }
  return 'win32';
}

let colorProbeContext: CanvasRenderingContext2D | null | undefined;

/** 复用 1×1 Canvas 2D 上下文，把现代 CSS 颜色栅格化为 sRGB 字节。 */
function getColorProbeContext(): CanvasRenderingContext2D | null {
  if (colorProbeContext !== undefined) return colorProbeContext;
  if (typeof document === 'undefined') {
    colorProbeContext = null;
    return null;
  }
  try {
    const canvas = document.createElement('canvas');
    canvas.width = 1;
    canvas.height = 1;
    colorProbeContext = canvas.getContext('2d', { willReadFrequently: true });
  } catch {
    colorProbeContext = null;
  }
  return colorProbeContext;
}

/** 把 oklch()/oklab()/color(srgb ...)/hsl() 等现代 CSS 颜色经 Canvas 转为 #rrggbb；非法返回 null。 */
function resolveModernColorToHex(value: string): string | null {
  // 语法校验：避免非法值被 canvas 静默忽略，导致沿用上一次的填充色
  if (
    typeof CSS === 'undefined' ||
    typeof CSS.supports !== 'function' ||
    !CSS.supports('color', value)
  ) {
    return null;
  }
  const ctx = getColorProbeContext();
  if (!ctx) return null;
  try {
    ctx.clearRect(0, 0, 1, 1);
    ctx.fillStyle = '#000000';
    ctx.fillStyle = value;
    ctx.fillRect(0, 0, 1, 1);
    const data = ctx.getImageData(0, 0, 1, 1).data;
    if (data[3] === 0) return null;
    return `#${[data[0], data[1], data[2]]
      .map((channel) => channel.toString(16).padStart(2, '0'))
      .join('')}`;
  } catch {
    return null;
  }
}

/** 把 CSS 颜色（#rgb / #rrggbb / rgb() / rgba() / oklch() 等）解析为 #rrggbb；非法返回 null。 */
export function parseCssColorToHex(color: string): string | null {
  const value = color.trim();
  if (!value) return null;

  const hex = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.exec(value);
  if (hex) {
    const raw = hex[1];
    if (raw.length === 3) {
      return `#${raw
        .split('')
        .map((ch) => `${ch}${ch}`)
        .join('')
        .toLowerCase()}`;
    }
    return `#${raw.toLowerCase()}`;
  }

  const rgb = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*[\d.%]+)?\s*\)$/.exec(
    value,
  );
  if (rgb) {
    const channels = [rgb[1], rgb[2], rgb[3]].map((part) => {
      const num = Math.min(255, Math.max(0, Math.round(Number(part))));
      return Number.isFinite(num) ? num.toString(16).padStart(2, '0') : null;
    });
    if (channels.some((part) => part === null)) return null;
    return `#${channels.join('')}`;
  }

  // 现代色彩空间（主题变量 --sidebar / --sidebar-foreground 均为 oklch）：经 Canvas 归一化为 sRGB
  return resolveModernColorToHex(value);
}

/** 主题过渡事件负载（与 WebUI lib/themeTransition.ts 的 moss:theme-transition 契约一致） */
export interface GuiThemeTransitionDetail {
  phase: 'start' | 'reveal' | 'end';
  id: number;
  durationMs: number;
  origin?: { x: number; y: number };
  radius?: number;
}

interface ActiveChromeTransition {
  id: number;
  durationMs: number;
  /** 页面揭示动画是否已真正开始（ready）：之前不发送颜色，避免快照捕获阻塞导致补间提前起跑 */
  revealed: boolean;
  /** 过渡期间最后一次已下发的目标色 key，避免重复触发重启补间 */
  sentTargetKey: string | null;
  /** 圆形揭示圆心（reveal 阶段到达，供主进程计算符号色切换时机） */
  originX: number | null;
  originY: number | null;
  /** 圆形揭示终态半径（reveal 阶段到达，CSS px） */
  revealRadius: number | null;
}

let activeChromeTransition: ActiveChromeTransition | null = null;

function parseThemeTransitionDetail(value: unknown): GuiThemeTransitionDetail | null {
  if (typeof value !== 'object' || value === null) return null;
  const detail = value as Record<string, unknown>;
  if (detail.phase !== 'start' && detail.phase !== 'reveal' && detail.phase !== 'end') return null;
  if (typeof detail.id !== 'number' || !Number.isFinite(detail.id)) return null;
  if (
    typeof detail.durationMs !== 'number' ||
    !Number.isFinite(detail.durationMs) ||
    detail.durationMs <= 0 ||
    detail.durationMs > 2000
  ) {
    return null;
  }
  let origin: { x: number; y: number } | undefined;
  if (typeof detail.origin === 'object' && detail.origin !== null) {
    const rawOrigin = detail.origin as Record<string, unknown>;
    if (
      typeof rawOrigin.x === 'number' &&
      Number.isFinite(rawOrigin.x) &&
      typeof rawOrigin.y === 'number' &&
      Number.isFinite(rawOrigin.y)
    ) {
      origin = { x: rawOrigin.x, y: rawOrigin.y };
    }
  }
  const radius =
    typeof detail.radius === 'number' && Number.isFinite(detail.radius) && detail.radius > 0
      ? detail.radius
      : undefined;
  return {
    phase: detail.phase,
    id: detail.id,
    durationMs: detail.durationMs,
    ...(origin ? { origin } : {}),
    ...(radius !== undefined ? { radius } : {}),
  };
}

/**
 * 处理主题过渡事件（moss:theme-transition）：
 * - start：记录过渡 id 与时长（此时仅锁定过渡，不发送颜色）；
 * - reveal：揭示动画真正开始，立即按新主题色 + durationMs + 揭示几何同步，
 *   主进程从此刻起平滑更新顶栏色并在波前抵达控件区时切换符号色；
 * - end：id 匹配时结束过渡并立即按最终精确颜色同步一次（清除主进程补间并落到目标色）。
 */
export function handleGuiThemeTransition(raw: unknown): void {
  const detail = parseThemeTransitionDetail(raw);
  if (!detail) return;
  if (detail.phase === 'start') {
    activeChromeTransition = {
      id: detail.id,
      durationMs: detail.durationMs,
      revealed: false,
      sentTargetKey: null,
      originX: null,
      originY: null,
      revealRadius: null,
    };
    return;
  }
  if (!activeChromeTransition || activeChromeTransition.id !== detail.id) return;
  if (detail.phase === 'reveal') {
    activeChromeTransition.revealed = true;
    activeChromeTransition.sentTargetKey = null;
    if (detail.origin) {
      activeChromeTransition.originX = detail.origin.x;
      activeChromeTransition.originY = detail.origin.y;
    }
    if (detail.radius !== undefined) {
      activeChromeTransition.revealRadius = detail.radius;
    }
    syncGuiWindowChrome();
    return;
  }
  activeChromeTransition = null;
  syncGuiWindowChrome();
}

/**
 * 读取顶栏实算背景色/前景色并同步给主进程，用于更新原生 titleBarOverlay 按钮颜色与窗口底色。
 * getComputedStyle 对 oklch 等现代色彩空间返回原语法字符串，由 parseCssColorToHex 统一转为 #rrggbb。
 * 主题过渡期间附带 durationMs 与揭示几何：主进程平滑更新顶栏色并在波前抵达控件区时切换符号色；
 * 其余场景立即同步。
 * 读取失败或无变化时静默跳过。
 */
export function syncGuiWindowChrome(): void {
  const bridge = getGuiBridge();
  if (!bridge) return;
  if (typeof document === 'undefined') return;
  const el = document.querySelector<HTMLElement>('[data-gui-titlebar]');
  if (!el) return;
  try {
    const style = window.getComputedStyle(el);
    const color = parseCssColorToHex(style.backgroundColor);
    const symbolColor = parseCssColorToHex(style.color);
    const theme: 'light' | 'dark' = document.documentElement.classList.contains('dark')
      ? 'dark'
      : 'light';
    const transition = activeChromeTransition;
    if (transition) {
      // 揭示动画尚未开始：先不发送，等 reveal 事件在动画起跑的同帧统一起跑补间
      if (!transition.revealed) return;
      const targetKey = `${color ?? ''}|${symbolColor ?? ''}|${theme}`;
      if (transition.sentTargetKey === targetKey) return;
      transition.sentTargetKey = targetKey;
    }
    const hasGeometry =
      transition !== null &&
      transition.originX !== null &&
      transition.originY !== null &&
      transition.revealRadius !== null;
    bridge.syncWindowChrome({
      ...(color ? { color } : {}),
      ...(symbolColor ? { symbolColor } : {}),
      theme,
      ...(transition ? { durationMs: transition.durationMs } : {}),
      ...(hasGeometry
        ? {
            originX: transition.originX as number,
            originY: transition.originY as number,
            revealRadius: transition.revealRadius as number,
          }
        : {}),
    });
  } catch {
    // 颜色读取失败不影响顶栏渲染
  }
}

/** 需要主进程执行的窗口/编辑/查看动作。 */
export function runMainGuiAction(action: GuiAction): void {
  getGuiBridge()?.runAction(action);
}
