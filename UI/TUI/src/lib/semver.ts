// UI/TUI/src/lib/semver.ts
/**
 * 当终端能力依赖 `TERM_PROGRAM_VERSION` 时使用的最小
 * semver `>=` 比较。
 * @param a - 第一个版本字符串（容忍可选的 `v` 前缀和预发布后缀）。
 * @param b - 第二个版本字符串。
 * @returns 当 `a` 大于或等于 `b` 时为 True。
 */
export function gte(a: string, b: string): boolean {
  const pa = parts(a);
  const pb = parts(b);
  for (let i = 0; i < 3; i += 1) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i];
  }
  return true;
}

function parts(version: string): [number, number, number] {
  const [major = 0, minor = 0, patch = 0] = version
    .replace(/^v/, '')
    .split('-')[0]!
    .split('.')
    .map((part) => Number.parseInt(part, 10) || 0);
  return [major, minor, patch];
}
