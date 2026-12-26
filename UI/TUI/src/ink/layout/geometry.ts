// UI/TUI/src/ink/layout/geometry.ts
/** 网格坐标中的二维点。 */
export type Point = {
  x: number;
  y: number;
};

/** 以终端单元格为单位的宽度和高度。 */
export type Size = {
  width: number;
  height: number;
};

/** 一个矩形：原点加尺寸。 */
export type Rectangle = Point & Size;

/** 边缘内缩（padding、margin、border） */
type Edges = {
  top: number;
  right: number;
  bottom: number;
  left: number;
};

/**
 * 由垂直与水平值创建边距。
 * @param vertical - 上下两侧的值。
 * @param horizontal - 左右两侧的值。
 * @returns 上下为 vertical、左右为 horizontal 的边距。
 */
export function edges(vertical: number, horizontal: number): Edges;
/**
 * 由四个独立的边值创建 edges。
 * @param top - 顶边的值。
 * @param right - 右边的值。
 * @param bottom - 底边的值。
 * @param left - 左边的值。
 * @returns 每条边设置为其各自值的 edges。
 */
export function edges(top: number, right: number, bottom: number, left: number): Edges;
export function edges(a: number, b?: number, c?: number, d?: number): Edges {
  if (b === undefined) {
    return { top: a, right: a, bottom: a, left: a };
  }
  if (c === undefined) {
    return { top: a, right: b, bottom: a, left: b };
  }
  return { top: a, right: b, bottom: c, left: d! };
}

/**
 * 计算包含两个输入矩形的最小矩形。
 * @param a - 第一个矩形。
 * @param b - 第二个矩形。
 * @returns `a` 与 `b` 的并集。
 */
export function unionRect(a: Rectangle, b: Rectangle): Rectangle {
  const minX = Math.min(a.x, b.x);
  const minY = Math.min(a.y, b.y);
  const maxX = Math.max(a.x + a.width, b.x + b.width);
  const maxY = Math.max(a.y + a.height, b.y + b.height);
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/**
 * 将值钳制到可选范围。
 * @param value - 要钳制的值。
 * @param min - 下界；undefined 表示无下界。
 * @param max - 上界；undefined 表示无上界。
 * @returns 钳制到 [`min`, `max`] 后的 `value`。
 */
export function clamp(value: number, min?: number, max?: number): number {
  if (min !== undefined && value < min) return min;
  if (max !== undefined && value > max) return max;
  return value;
}
