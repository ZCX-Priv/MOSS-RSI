// UI/ServerUI/src/lib/window-chrome.ts
// 原生窗口控制栏同步：读取 ServerUI 顶栏实算颜色并同步给主进程（与 GUI gui-bridge.ts 同一协议）。
// 主题过渡（moss:theme-transition start/reveal/end）期间携带 durationMs 与揭示几何，
// 主进程 WindowChromeController 据此做同曲线补间并在波前抵达控件区时切换符号色。

import type { ServerUiChromePayload } from '../bridge/server-ui-bridge';
import { serverUiBridge } from '../bridge/server-ui-bridge';

export interface ServerUiThemeTransitionDetail {
  phase: 'start' | 'reveal' | 'end';
  id: number;
  durationMs: number;
  origin?: { x: number; y: number };
  radius?: number;
}

interface ActiveChromeTransition {
  id: number;
  durationMs: number;
  revealed: boolean;
  sentTargetKey: string | null;
  originX: number | null;
  originY: number | null;
  revealRadius: number | null;
}

let activeChromeTransition: ActiveChromeTransition | null = null;

let colorProbeContext: CanvasRenderingContext2D | null | undefined;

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

function resolveModernColorToHex(value: string): string | null {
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
  return resolveModernColorToHex(value);
}

function parseThemeTransitionDetail(value: unknown): ServerUiThemeTransitionDetail | null {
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

export function handleServerUiThemeTransition(raw: unknown): void {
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
    syncServerUiWindowChrome();
    return;
  }
  activeChromeTransition = null;
  syncServerUiWindowChrome();
}

/** 读取顶栏实算背景色/前景色并同步给主进程；无 bridge 或顶栏未挂载时静默跳过。 */
export function syncServerUiWindowChrome(): void {
  if (!serverUiBridge) return;
  if (typeof document === 'undefined') return;
  const el = document.querySelector<HTMLElement>('header[data-serverui-titlebar]');
  if (!el) return;
  try {
    const style = window.getComputedStyle(el);
    const color = parseCssColorToHex(style.backgroundColor);
    const symbolColor = parseCssColorToHex(style.color);
    const theme: 'light' | 'dark' =
      document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
    const transition = activeChromeTransition;
    if (transition) {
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
    const payload: ServerUiChromePayload = {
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
    };
    serverUiBridge.syncWindowChrome(payload);
  } catch {
    // 颜色读取失败不影响顶栏渲染
  }
}

/** 启动顶栏 chrome 同步监听：主题过渡事件 + data-theme 变化 + 系统主题变化。 */
export function startServerUiChromeSync(): () => void {
  if (!serverUiBridge) return () => undefined;
  let raf = 0;
  const scheduleSync = (): void => {
    if (raf) return;
    raf = window.requestAnimationFrame(() => {
      raf = 0;
      syncServerUiWindowChrome();
    });
  };
  const onThemeTransition = (event: Event): void => {
    handleServerUiThemeTransition((event as CustomEvent<unknown>).detail);
  };
  scheduleSync();
  window.addEventListener('moss:theme-transition', onThemeTransition);
  const mql = window.matchMedia('(prefers-color-scheme: dark)');
  mql.addEventListener('change', scheduleSync);
  const observer = new MutationObserver(scheduleSync);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ['data-theme', 'class', 'style'],
  });
  return () => {
    if (raf) window.cancelAnimationFrame(raf);
    window.removeEventListener('moss:theme-transition', onThemeTransition);
    mql.removeEventListener('change', scheduleSync);
    observer.disconnect();
  };
}
