// UI/TUI/src/components/spinner/spinner-utils.ts
/**
 * Spinner 动画的通用工具集：固定单列宽的帧字符选择、RGB 颜色插值、
 * HSL 色相转 RGB，以及 `rgb(...)` 颜色字符串的解析与记忆化。
 * 这些纯函数被 Spinner 组件及若干加载/装饰元素复用。
 */

import { BLACK_CIRCLE, BULLET } from '../../terminal-utils/figures';

export type RGBColor = { r: number; g: number; b: number };

/**
 * 一个平静的呼吸圆点：每一帧都是一个显示单元格，包括在
 * 窄 CJK 终端中，且无需平台特定的字形集。
 * 强调帧跟随字形层级（ASCII 层级上为 `*`）。
 */
const DEFAULT_FRAME_SET = ['|', BULLET, BLACK_CIRCLE, BULLET];

/**
 * 返回 spinner 帧字符序列。
 * 每次调用都返回独立数组，调用方可以安全持有或改动，互不影响。
 */
export function getDefaultCharacters(): string[] {
  return [...DEFAULT_FRAME_SET];
}

/**
 * 在两种颜色之间按系数 t 线性插值（t ∈ [0, 1]），
 * 各分量四舍五入到整数后返回。
 */
export function interpolateColor(color1: RGBColor, color2: RGBColor, t: number): RGBColor {
  const blend = (from: number, to: number): number => Math.round(from + (to - from) * t);
  return {
    r: blend(color1.r, color2.r),
    g: blend(color1.g, color2.g),
    b: blend(color1.b, color2.b),
  };
}

/**
 * 把 RGB 对象格式化为 `rgb(r,g,b)` 字符串，供 Ink 的 Text 组件使用。
 */
export function toRGBColor(color: RGBColor): `rgb(${number},${number},${number})` {
  return `rgb(${color.r},${color.g},${color.b})`;
}

/** 匹配 `rgb(r,g,b)` 文本，分量允许任意空格。 */
const RGB_STRING_PATTERN = /rgb\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)\s*\)/;

/** 按输入字符串记忆化解析结果，重复调用不再做正则匹配。 */
const rgbParseCache = new Map<string, RGBColor | null>();

/**
 * 解析 `rgb(r,g,b)` 颜色字符串；格式不合法时返回 null。
 * 同一输入的解析结果会被缓存（含 null），之后取用零成本。
 */
export function parseRGB(colorStr: string): RGBColor | null {
  const remembered = rgbParseCache.get(colorStr);
  if (remembered !== undefined) return remembered;

  const parts = colorStr.match(RGB_STRING_PATTERN);
  const parsed = parts
    ? {
        r: parseInt(parts[1]!, 10),
        g: parseInt(parts[2]!, 10),
        b: parseInt(parts[3]!, 10),
      }
    : null;
  rgbParseCache.set(colorStr, parsed);
  return parsed;
}
