// UI/TUI/src/trajectory/effort-ignition.ts
/** 三幕时间轴（ms）：扫光全长、字样启动（波至中段）、字样渐亮、渐隐起止。边框扫光与输入行字样徽标共用。 */
export const IGNITION_TIMELINE = {
  sweepMs: 1000,
  labelStartMs: 600,
  labelBrightenMs: 160,
  fadeStartMs: 1500,
  fadeEndMs: 2000,
} as const;

/**
 * Effort ignition 动效数学——波形的维护者（波峰、缓动、
 * 采样、混合）是纯函数且无依赖；只有 {@link ignitionColors}
 * 接触调色板，把 `ignition` / `ignitionDim` 主题键转换为
 * 数学部分消费的 RGB 对。
 *
 * 波形语义移植自 effort_ignition(_styles).rs，并在 MOSS 集成中重新验证：
 * 余弦钟形行波只产生逐列颜色——保持字形不变、
 * 每帧只变颜色的渲染器在构造上就是纯 SGR 的。
 *
 * 消费方走前景色通道（恒定块字形配变化的
 * fg 颜色）：在全屏 log-update 流水线中，纯背景单元格
 * 从未到达终端，而前景色是每个实时元素本就走的通道。
 */
import { parseRGB, type RGBColor } from '../components/spinner/spinner-utils';
import { getTheme, isLightThemeActive, type ThemeName } from '../theme';
import { rgbString } from './motion';

/** 扫光全长（ms），仅用于把墙钟时间折算成动画秒数，不创建任何定时器。 */
const SWEEP_TOTAL_MS = 1000;

/** 波形宽度参数（列）。 */
const WAVE_HALF_WIDTH = 14;

/** 波形参数：`[launch, travel]`（秒）——扫光在何时启动、多久行至右缘。 */
const BAND: readonly [number, number] = [0.1, 0.75];

/** wave、`❯` 前缀和等级徽标共享的 ignition 颜色对。 */
type IgnitionColors = {
  /** 波峰颜色：波浪满强度时的颜色。 */
  ignition: RGBColor;
  /** 波消退到的静止端（原为硬编码的带颜色）。 */
  ignitionDim: RGBColor;
};

/**
 * 主题键出现之前的配色对，作为早于这些键的调色板（社区主题）的回退：
 * 终端自身底色上的亮蓝色，并为浅色背景提供加深变体——亮色在浅色背景上
 * 没有对比度。
 */
const FALLBACK_DARK: IgnitionColors = {
  ignition: { r: 130, g: 185, b: 255 },
  ignitionDim: { r: 27, g: 30, b: 40 },
};
const FALLBACK_LIGHT: IgnitionColors = {
  ignition: { r: 30, g: 95, b: 235 },
  ignitionDim: { r: 240, g: 240, b: 242 },
};

/** 匹配 `#rgb` / `#rrggbb` / `#rrggbbaa`（`customTheme` 的 `HEX_RE` 接受的全部 hex 形式）。 */
const HEX_COLOR = /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/**
 * 为渐变数学将主题颜色解析为 RGB。只有携带固定通道的形式能解析
 * （`rgb()`、十六进制）；`ansi:*` / `ansi256()` 依赖终端调色板，
 * 因此采用调用方的回退值——无论如何波都会发出逐列真彩色 SGR。
 *
 * 接受 8 位十六进制形式是因为主题文件验证器接受它（`customTheme.ts` 的 `HEX_RE`）；
 * alpha 字节被丢弃而非静默回退——波逐列混合，没有它的通道。
 */
function parseThemeColor(color: string | undefined): RGBColor | null {
  if (color === undefined) return null;
  const parsed = parseRGB(color);
  if (parsed !== null) return parsed;
  const match = HEX_COLOR.exec(color);
  if (match === null) return null;
  const digits = match[1]!;
  const opaque = digits.length === 8 ? digits.slice(0, 6) : digits;
  const expanded = opaque.length === 3 ? opaque.replace(/./g, (digit) => digit + digit) : opaque;
  const value = Number.parseInt(expanded, 16);
  return { r: (value >> 16) & 0xff, g: (value >> 8) & 0xff, b: value & 0xff };
}

/**
 * The active palette's ignition pair. A palette without the keys keeps the
 * pre-theme pair for its background lightness, so light/dark still differ.
 * 品牌在档时品牌对直接接管（与 `usedSegmentColor` 同一口径：切后端整屏换色，
 * 与当前主题声明了什么无关）。
 * @param themeName - Theme to resolve (built-in, `auto`, or user theme name).
 */
export function ignitionColors(themeName: ThemeName): IgnitionColors {
  const onLight = isLightThemeActive(themeName);
  const theme = getTheme(themeName);
  const fallback = onLight ? FALLBACK_LIGHT : FALLBACK_DARK;
  return {
    ignition: parseThemeColor(theme.ignition) ?? fallback.ignition,
    ignitionDim: parseThemeColor(theme.ignitionDim) ?? fallback.ignitionDim,
  };
}

/**
 * 充能色对（前缀强调用）：从带底色调暗端到全值，与波共用 ignition。
 */
export function accentRamp(colors: IgnitionColors): { dim: RGBColor; full: RGBColor } {
  return { dim: blend(colors.ignitionDim, colors.ignition, 0.45), full: colors.ignition };
}

/** 余弦钟形：`crest(0)=1`、`crest(±1)=0`、之外为 0（负距离同样静默——
 * 现有调用方都传 `Math.abs`，这里兜底防未来调用方拿到全强度）。 */
function crest(distance: number): number {
  if (distance >= 1 || distance <= -1) return 0;
  return 0.5 * (1 + Math.cos(Math.PI * distance));
}

/** ease-in-out cubic：前半 `4p³`、后半镜像，两端 clamp。 */
function easeInOutCubic(progress: number): number {
  const p = Math.min(1, Math.max(0, progress));
  if (p < 0.5) return 4 * p * p * p;
  const inverse = -2 * p + 2;
  return 1 - (inverse * inverse * inverse) / 2;
}

/** 单列对波带的采样：三 hue 权重（未归一；单波形只点亮 hue[0]）。 */
function sampleColumn(elapsed: number, column: number, width: number): [number, number, number] {
  const weights: [number, number, number] = [0, 0, 0];
  const [launch, travel] = BAND;
  const progress = (elapsed - launch) / travel;
  if (progress < 0 || progress > 1) return weights;
  const center = easeInOutCubic(progress) * (width + 2 * WAVE_HALF_WIDTH) - WAVE_HALF_WIDTH;
  weights[0] = crest(Math.abs(column - center) / WAVE_HALF_WIDTH);
  return weights;
}

/** 线性混色（t=0 → a，t=1 → b，不 clamp）。 */
function blend(a: RGBColor, b: RGBColor, t: number): RGBColor {
  return {
    r: Math.round(a.r + (b.r - a.r) * t),
    g: Math.round(a.g + (b.g - a.g) * t),
    b: Math.round(a.b + (b.b - a.b) * t),
  };
}

/**
 * 扫光某一时刻的整行颜色。
 *
 * @param options.elapsedMs - 距触发的时间；达到 {@link SWEEP_TOTAL_MS}
 *   后整行返回空数组（无波，行恢复本底）。
 * @param options.width - 行列数（终端宽）。
 * @param options.colors - 主题点火色对（{@link ignitionColors}）。
 * @returns 逐列颜色（`rgb(r,g,b)` 字符串）；无波的列为 `undefined`，
 *   渲染层应输出本底色，保持行宽恒定。
 */
export function ignitionLineColors(options: {
  elapsedMs: number;
  width: number;
  colors: IgnitionColors;
}): ReadonlyArray<string | undefined> {
  const { elapsedMs, width, colors } = options;
  const elapsed = elapsedMs / 1000;
  const total = SWEEP_TOTAL_MS / 1000;
  if (width <= 0 || !Number.isFinite(elapsed) || elapsed <= 0 || elapsed >= total) return [];
  const hue = colors.ignition;
  const band = colors.ignitionDim;
  const line: Array<string | undefined> = new Array(width);
  for (let column = 0; column < width; column++) {
    const weight = sampleColumn(elapsed, column, width)[0];
    if (weight <= 0.01) {
      line[column] = undefined;
      continue;
    }
    // 波按强度淡入带底色：alpha=1 是纯 hue，alpha→0 收敛回本底；高亮
    // 度档满强度纯 hue 直出。输出前通道量化到 8 步长——渐变列因此能
    // 合并成长段（渲染层 RLE 段数降一个数量级），8/256 的色差在终端
    // cell 分辨率下不可辨。上限 255：主题可以给纯白/纯亮色，量化不得
    // 溢出成 256。
    const tinted = blend(band, hue, Math.min(weight, 1));
    line[column] = rgbString({
      r: quantize(tinted.r),
      g: quantize(tinted.g),
      b: quantize(tinted.b),
    });
  }
  return line;
}

/** 通道量化到 8 步长，clamp 到 255（255 → 256 是非法 SGR 分量）。 */
function quantize(channel: number): number {
  return Math.min(255, Math.round(channel / 8) * 8);
}
