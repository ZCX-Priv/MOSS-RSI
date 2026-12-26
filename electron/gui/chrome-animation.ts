// electron/gui/chrome-animation.ts
// 原生窗口控制栏（titleBarOverlay）颜色补间：与页面主题切换动画同曲线（CSS ease-in-out）。
// 纯函数模块，供 window.ts 逐帧插值与单测使用。

export interface RgbColor {
  r: number;
  g: number;
  b: number;
}

/** 解析 #rrggbb 为 RGB 分量；非法返回 null。 */
export function parseHexRgb(hex: string): RgbColor | null {
  if (typeof hex !== 'string') return null;
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex.trim());
  if (!match) return null;
  const raw = match[1];
  return {
    r: parseInt(raw.slice(0, 2), 16),
    g: parseInt(raw.slice(2, 4), 16),
    b: parseInt(raw.slice(4, 6), 16),
  };
}

function toHexChannel(value: number): string {
  const clamped = Math.min(255, Math.max(0, Math.round(value)));
  return clamped.toString(16).padStart(2, '0');
}

/** RGB 分量格式化为小写 #rrggbb。 */
export function formatHexRgb(color: RgbColor): string {
  return `#${toHexChannel(color.r)}${toHexChannel(color.g)}${toHexChannel(color.b)}`;
}

/**
 * 按 progress 对两个 #rrggbb 颜色做 RGB 线性插值。
 * 任一端非法时返回另一端（优先 to）；progress 钳制在 [0, 1]。
 */
export function interpolateHexColor(from: string, to: string, progress: number): string {
  const fromRgb = parseHexRgb(from);
  const toRgb = parseHexRgb(to);
  if (!fromRgb) return toRgb ? formatHexRgb(toRgb) : to;
  if (!toRgb) return formatHexRgb(fromRgb);
  const t = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  return formatHexRgb({
    r: fromRgb.r + (toRgb.r - fromRgb.r) * t,
    g: fromRgb.g + (toRgb.g - fromRgb.g) * t,
    b: fromRgb.b + (toRgb.b - fromRgb.b) * t,
  });
}

function cubicBezierAxis(t: number, p1: number, p2: number): number {
  const inv = 1 - t;
  return 3 * inv * inv * t * p1 + 3 * inv * t * t * p2 + t * t * t;
}

// CSS ease-in-out = cubic-bezier(0.42, 0, 0.58, 1)
const EASE_IN_OUT_X1 = 0.42;
const EASE_IN_OUT_X2 = 0.58;
const EASE_IN_OUT_Y1 = 0;
const EASE_IN_OUT_Y2 = 1;

/**
 * 求 CSS ease-in-out 曲线在给定时间进度上的输出值。
 * 先在参数 t ∈ [0,1] 上二分求 x(t) = progress（x 轴单调递增），再返回 y(t)。
 */
export function easeInOut(progress: number): number {
  const x = Math.min(1, Math.max(0, Number.isFinite(progress) ? progress : 0));
  if (x === 0) return 0;
  if (x === 1) return 1;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 32; i += 1) {
    const mid = (low + high) / 2;
    if (cubicBezierAxis(mid, EASE_IN_OUT_X1, EASE_IN_OUT_X2) < x) low = mid;
    else high = mid;
  }
  return cubicBezierAxis((low + high) / 2, EASE_IN_OUT_Y1, EASE_IN_OUT_Y2);
}

/**
 * 求 CSS ease-in-out 的逆函数：给定已缓动的进度值（0~1），返回对应的时间进度 t。
 * easeInOut 单调递增，这里用二分求解。
 */
export function invertEaseInOut(value: number): number {
  const target = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
  if (target === 0) return 0;
  if (target === 1) return 1;
  let low = 0;
  let high = 1;
  for (let i = 0; i < 32; i += 1) {
    const mid = (low + high) / 2;
    if (easeInOut(mid) < target) low = mid;
    else high = mid;
  }
  return (low + high) / 2;
}

export interface OverlaySymbolDelayParams {
  durationMs: number;
  /** 圆形揭示圆心（视口 CSS px） */
  originX: number;
  originY: number;
  /** 圆形揭示终态半径（视口 CSS px） */
  radius: number;
  /** 原生窗口控件目标点（视口 CSS px） */
  targetX: number;
  targetY: number;
}

/**
 * 计算主题圆形揭示波前抵达控件目标点的时间（毫秒）。
 * 圆形半径按 easeInOut(t) 增长，故距离占比 distance/radius 的反缓动时间即切换时刻；
 * 时长或几何参数非法时退化到 durationMs（揭示结束时切换）。
 */
export function computeOverlaySymbolDelayMs(params: OverlaySymbolDelayParams): number {
  const { durationMs, originX, originY, radius, targetX, targetY } = params;
  const safeDuration =
    Number.isFinite(durationMs) && durationMs > 0 ? Math.min(durationMs, 2000) : 0;
  if (
    safeDuration === 0 ||
    !Number.isFinite(originX) ||
    !Number.isFinite(originY) ||
    !Number.isFinite(radius) ||
    radius <= 0 ||
    !Number.isFinite(targetX) ||
    !Number.isFinite(targetY)
  ) {
    return safeDuration;
  }
  const distance = Math.hypot(targetX - originX, targetY - originY);
  const progress = Math.min(1, Math.max(0, distance / radius));
  return invertEaseInOut(progress) * safeDuration;
}
