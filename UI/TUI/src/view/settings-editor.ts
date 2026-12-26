// UI/TUI/src/view/settings-editor.ts
// 设置表单的路径读写工具 + 表单类型门面（MOSS 设置中心共用）。

/** 按点分路径（或路径数组）取值（不存在返回 false）。 */
export function hasPath(source: unknown, path: string | readonly string[]): boolean {
  const segments = typeof path === 'string' ? path.split('.') : path;
  let current: unknown = source;
  for (const segment of segments) {
    if (current === null || typeof current !== 'object') return false;
    if (!Object.prototype.hasOwnProperty.call(current, segment)) return false;
    current = (current as Record<string, unknown>)[segment];
  }
  return true;
}
