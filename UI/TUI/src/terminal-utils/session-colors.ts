// UI/TUI/src/terminal-utils/session-colors.ts
/**
 * `/color` 的会话强调色：一个小型命名调色板，覆盖单个会话的输入框边框
 * （及其会话标签芯片），使并排的会话一眼可辨。名称通过 `session/color`
 * 日志事件按会话持久化（channel.ts）；这些十六进制值就是该名称在渲染时解析到的颜色。
 *
 * 值来自 Radix 强调色系的中等色调，选择标准是在浅色和深色终端上
 * 作为边框/强调色都保持可读。
 */

/** 命名的会话强调色：名称 → 十六进制值。 */
export const SESSION_COLORS: Readonly<Record<string, `#${string}`>> = {
  red: '#E5484D',
  orange: '#F76B15',
  yellow: '#FFB224',
  green: '#46A758',
  blue: '#3E63DD',
  purple: '#8E4EC6',
  pink: '#D6409F',
  cyan: '#12A594',
};

/** 可接受的 `/color <name>` 名称，按显示顺序排列。 */
export const SESSION_COLOR_NAMES: readonly string[] = Object.keys(SESSION_COLORS);

/**
 * `name` 是否为已知的会话强调色（命令分发和
 * 渲染时解析都使用）。
 */
export function isValidSessionColor(name: string): boolean {
  return Object.prototype.hasOwnProperty.call(SESSION_COLORS, name);
}

/**
 * 将会话颜色名称解析为其十六进制值；名称未知/为空时
 * 返回 undefined（调用方保留主题默认值）。
 */
export function sessionColorHex(name: string): `#${string}` | undefined {
  return isValidSessionColor(name) ? SESSION_COLORS[name] : undefined;
}
