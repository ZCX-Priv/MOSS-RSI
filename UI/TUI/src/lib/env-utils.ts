// UI/TUI/src/lib/env-utils.ts
/**
 * 终端配置使用的环境变量真值检查。接受常见的 shell 真值拼写
 * （`1`、`true`、`yes`、`on`）。
 * @param value - 要解释的环境变量值。
 * @returns 布尔值 `true` 及上述真值拼写返回 true，否则返回 false。
 */
export function isEnvTruthy(value: string | boolean | undefined | null): boolean {
  if (value === undefined || value === null) return false;
  if (typeof value === 'boolean') return value;
  return ['1', 'true', 'yes', 'on'].includes(value.toLowerCase());
}
