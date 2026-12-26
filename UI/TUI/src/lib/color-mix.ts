// UI/TUI/src/lib/color-mix.ts
/**
 * 为派生表面混合主题颜色。内置调色板使用
 * `rgb()` 产出的 `rgb(r,g,b)` 字符串；用户主题可能使用十六进制。ANSI 命名
 * 颜色（`ansi:blackBright`）无法混合，会原样返回，使
 * 调用方保留调色板自身的表面，而不是凭空发明一个。
 */

const RGB = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/u;
const HEX = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/iu;

function parse(color: string): readonly [number, number, number] | undefined {
  const rgb = RGB.exec(color);
  if (rgb !== null) return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])];
  const hex = HEX.exec(color);
  if (hex === null) return undefined;
  const digits = hex[1]!;
  if (digits.length === 3) {
    const expand = (digit: string): number => Number.parseInt(digit + digit, 16);
    return [expand(digits[0]!), expand(digits[1]!), expand(digits[2]!)];
  }
  // 主题契约接受 #rrggbbaa，但忽略 alpha。
  const value = Number.parseInt(digits.slice(0, 6), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

const channel = (value: number): number => Math.max(0, Math.min(255, Math.round(value)));

/**
 * 按 `amount`（0–1）将 `overlay` 混合进 `base`；解析器无法理解的颜色
 * 原样胜出。
 * @param base - 表面的起始调色板颜色。
 * @param overlay - 着色颜色。
 * @param amount - 着色强度，钳制到 0–1。
 */
export function mixColor(base: string, overlay: string, amount: number): string {
  const from = parse(base);
  const to = parse(overlay);
  if (from === undefined || to === undefined) return base;
  const alpha = Math.max(0, Math.min(1, amount));
  return (
    `rgb(${channel(from[0] * (1 - alpha) + to[0] * alpha)},` +
    `${channel(from[1] * (1 - alpha) + to[1] * alpha)},` +
    `${channel(from[2] * (1 - alpha) + to[2] * alpha)})`
  );
}

/** 将颜色向白色微调，同时保留色相（悬停面）。 */
export function lightenColor(color: string, amount: number): string {
  return mixColor(color, 'rgb(255,255,255)', amount);
}

/** sRGB 亮度（Rec. 601），颜色无法解析时为 undefined。 */
export function colorLuma(color: string): number | undefined {
  const rgb = parse(color);
  return rgb === undefined ? undefined : 0.299 * rgb[0] + 0.587 * rgb[1] + 0.114 * rgb[2];
}
