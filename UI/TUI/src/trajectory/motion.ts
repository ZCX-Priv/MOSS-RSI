// UI/TUI/src/trajectory/motion.ts
/**
 * 轨迹动效——五个动词，一个共享时钟，一条硬规则。
 *
 * ## 规则：仅 SGR
 *
 * 渲染器逐单元格比较帧并输出调和它们的最小补丁。一个*样式*变化的单元格
 * 只需几个字节的 SGR；一行*布局*变化则需整行重写，而在内联模式下，变短的
 * 帧会走全重置路径，它曾在每次重绘时把整个 UI 的副本沉积到回滚缓冲区中
 * （issues #38/#39/#19/#10）。
 *
 * 因此下方每个动词都只动画颜色，仅此而已。这里没有任何东西会改变字形数、
 * 行数或盒子尺寸。`verify-trace-motion` 通过捕获一百个 tick 的写流并在任何
 * 行级转义时失败来机械地断言这一点——该规则由机器强制执行，而非靠人记住
 * 的约定。
 *
 * ## 动词
 *
 * | 动词        | 形态                      | 用途                        |
 * |-------------|----------------------------|---------------------------------|
 * | `arrive`    | 一帧亮起，随后平息   | 刚落地的一行或波列 |
 * | `reproject` | 暗 → 亮，两帧   | 同一数据重新排序/过滤 |
 * | `alert`     | 闪烁两次，然后稳定   | 错误、重试、待处理的询问 |
 * | `alive`     | 缓慢呼吸，循环         | 运行中的边缘（最多 1–2 个单元格） |
 * | `navigate`  | *无*                  | 光标、视口、检查器      |
 *
 * `navigate` 没有动画是刻意决定，而非遗漏：对光标做缓动是你能感觉到的延迟，
 * 而按键自动重复已经提供了连续感。
 *
 * ## 成本
 *
 * 此处不创建任何定时器。场景只订阅一次 Ink 核心的共享动画时钟，该时钟在
 * 终端失去焦点或视图滚出屏幕时已会暂停——因此空闲会话什么都不动画。
 */

import { interpolateColor, parseRGB, type RGBColor } from '../components/spinner/spinner-utils';
import type { Color } from '../ink/styles';

/** 场景时钟周期。一个 tick 驱动下方所有动作。 */
export const MOTION_TICK_MS = 100;

/** 一次性动作在稳定前运行的 tick 数。 */
const MOTION_SPANS = {
  arrive: 2,
  reproject: 3,
  /** 两次闪烁：亮、暗、亮、暗，然后稳定。 */
  alert: 8,
} as const;

/** `alive` 动词每次半呼吸的 tick 数（约 600 ms 进，600 ms 出）。 */
const BREATH_TICKS = 6;

/** 按主题和 `<Text color>` 期望的方式格式化 RGB 三元组。 */
export function rgbString(color: RGBColor): Color {
  return `rgb(${color.r},${color.g},${color.b})`;
}

/**
 * 混合两种颜色，接受主题值（`rgb(r,g,b)`）或十六进制。
 *
 * @param base - `t = 0` 处的颜色。
 * @param highlight - `t = 1` 处的颜色。
 * @param t - 混合位置，钳制到 [0, 1]。
 * @returns `<Text color>` 接受的颜色字符串；任一输入无法解析时
 *   返回 `base`（自定义主题可能携带 ANSI 名称）。
 */
export function mix(base: string, highlight: string, t: number): Color {
  const from = parseRGB(base);
  const to = parseRGB(highlight);
  // 不可解析的输入（自定义主题可能带有 ANSI 名称，它没有
  // 要插值的通道）回退到基色，而不是灰色。
  if (from === null || to === null) return base as Color;
  return rgbString(interpolateColor(from, to, Math.min(1, Math.max(0, t))));
}

/**
 * `alive` 动词：在 [0, 1] 内的三角呼吸，在所有调用方之间
 * 同步，因为它们读取同一个时钟。
 *
 * @param tick - 当前场景 tick。
 * @returns 用于 {@link mix} 的混合位置。
 */
export function alive(tick: number): number {
  const phase = ((tick % (BREATH_TICKS * 2)) + BREATH_TICKS * 2) % (BREATH_TICKS * 2);
  return phase < BREATH_TICKS ? phase / BREATH_TICKS : (BREATH_TICKS * 2 - phase) / BREATH_TICKS;
}

/**
 * 一次性动作的进度。
 *
 * @param tick - 当前场景 tick。
 * @param startTick - 触发该动作的 tick。
 * @param span - 以 tick 计的持续时间。
 * @returns 已流逝的 tick 数；动作已稳定后返回 `null`（或
 *   当 `startTick` 位于未来时，这在重置后会持续一帧）。
 */
function elapsed(tick: number, startTick: number, span: number): number | null {
  const age = tick - startTick;
  return age < 0 || age >= span ? null : age;
}

/**
 * `arrive` 动词：一个明亮帧，然后稳定。
 *
 * @returns 混合位置，稳定后为 0。
 */
export function arrive(tick: number, startTick: number): number {
  const age = elapsed(tick, startTick, MOTION_SPANS.arrive);
  if (age === null) return 0;
  return 1 - age / MOTION_SPANS.arrive;
}

/**
 * `reproject` 动作：视图先变暗，然后恢复。用于相同
 * 行被重新排序或重新过滤时，使眼睛被告知“这是同一份
 * 数据，只是重新排列”，而不是“这是一个新屏幕”。
 *
 * @returns [0, 1] 区间的变暗系数，1 为完全变暗，0 为完全稳定。
 */
export function reproject(tick: number, startTick: number): number {
  const age = elapsed(tick, startTick, MOTION_SPANS.reproject);
  if (age === null) return 0;
  return 1 - (age + 1) / MOTION_SPANS.reproject;
}

/**
 * `alert` 动作：闪烁两次，然后稳定。有意设计为一次性——循环警报只是噪音，
 * 而且一个在你已经看到之后还不停闪烁的错误会训练你去忽略它。
 *
 * @returns 朝向高亮的混合位置；稳定后为 0。
 */
export function alert(tick: number, startTick: number): number {
  const age = elapsed(tick, startTick, MOTION_SPANS.alert);
  if (age === null) return 0;
  // 8 个 tick：亮、灭、亮、灭 —— 每个阶段持续两个 tick。
  return Math.floor(age / 2) % 2 === 0 ? 1 : 0;
}
