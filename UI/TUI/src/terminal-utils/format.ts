// UI/TUI/src/terminal-utils/format.ts
/**
 * 状态行与消息行共用的数字、token 计数和时长
 * 格式化器。
 *
 * 所有数字输出均使用 `en` 区域设置，最多保留一位小数。
 * 大于等于 1000 的值切换为紧凑记法（例如 `1.5K`），
 * 调用方收到的是小写形式 `1.5k`，使状态行外观更沉稳。
 */

/** 构建一个输出紧凑或标准记法的格式化器。 */
function buildNumberFormat(compact: boolean): Intl.NumberFormat {
  return new Intl.NumberFormat('en', {
    notation: compact ? 'compact' : 'standard',
    maximumFractionDigits: 1,
  });
}

/**
 * 格式化数字用于显示，达到 1000 时切换为紧凑记法。
 * @param number - 要格式化的值。
 * @returns 格式化后的数字，小写（例如 `1.2k`、`1.5m`）。
 */
export function formatNumber(number: number): string {
  return buildNumberFormat(number >= 1000)
    .format(number)
    .toLowerCase();
}

/**
 * 格式化 token 计数以供显示。
 * 四舍五入到整数单位的紧凑值（如 `1.0k`）会去掉末尾的零，
 * 使状态栏显示 `1k` 而不是 `1.0k`。
 * @param count - 要格式化的 token 计数。
 * @returns 格式化后的计数（如 `988`、`3.4k`、`1k`）。
 */
export function formatTokens(count: number): string {
  return formatNumber(count).replace('.0', '');
}

/**
 * 将以毫秒为单位的时长格式化为紧凑的 `h`/`m`/`s` 字符串
 * （例如 `12s`、`3m 4s`、`1h 2m`）。
 * 负时长会被钳制为零；零时长渲染为 `0s`。
 * @param durationMs - 以毫秒为单位的时长。
 * @param options - `mostSignificantOnly` 在第一个非零单位处停止
 *                  （例如 `1h`、`3m`），而不是输出每个单位。
 * @returns 以空格连接的时长字符串。
 */
export function formatDuration(
  durationMs: number,
  options: { mostSignificantOnly?: boolean } = {},
): string {
  const { mostSignificantOnly = false } = options;

  const totalSeconds = Math.max(0, Math.floor(durationMs / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;

  const parts: string[] = [];
  let stopAfterFirst = false;

  if (hours > 0) {
    parts.push(`${hours}h`);
    stopAfterFirst = mostSignificantOnly;
  }
  if (!stopAfterFirst && minutes > 0) {
    parts.push(`${minutes}m`);
    stopAfterFirst = mostSignificantOnly && hours === 0;
  }
  if (!stopAfterFirst && (seconds > 0 || parts.length === 0)) {
    parts.push(`${seconds}s`);
  }

  return parts.join(' ');
}
