// UI/TUI/src/channel/model-capabilities.ts
/**
 * Provider 模型能力解析/格式化：TUI 模型编辑器使用的
 * 中性接口——与 channel/sanitize 并列，原因相同：
 * UI 层只能从 src/view/ 导入 TYPES，而 ports/
 * 不允许从自身外部导入（verify:adapter-ports），因此
 * 用户语言的错误消息排除了 ports。验证错误使用
 * 用户的语言抛出，因为编辑器会原样展示它们。
 */
import type { ProviderModelCapabilities } from '../view/contracts/channel-settings';
import { t } from '../i18n';

const PROVIDER_REASONING_LEVELS = [
  'off',
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'max',
] as const;

/** 空值恢复继承；K/M 是十进制 token 计数后缀。 */
export function parseModelCapacity(text: string): number | undefined {
  const value = text.trim();
  if (value === '') return undefined;
  const match = /^(\d+(?:\.\d+)?)\s*([km])?$/i.exec(value);
  const count =
    match === null
      ? NaN
      : Number(match[1]) * (match[2]?.toLowerCase() === 'm' ? 1_000_000 : match[2] ? 1000 : 1);
  if (!Number.isSafeInteger(count) || count <= 0)
    throw new Error(t('provider-model-capacity-invalid'));
  return count;
}

/** 可编辑的级别列表，包括显式线上别名和省略即关闭。 */
export function formatModelReasoning(value: ProviderModelCapabilities['reasoningEfforts']): string {
  if (value === undefined) return '';
  if (value === false) return 'none';
  return Object.entries(value)
    .map(([level, wire]) =>
      wire === null || (wire === level && level !== 'off') ? level : `${level}=${wire}`,
    )
    .join(', ');
}

/** 解码提供的级别，而非当前会话所选的努力级别。 */
export function parseModelReasoning(text: string): ProviderModelCapabilities['reasoningEfforts'] {
  const value = text.trim();
  if (value === '') return undefined;
  if (value.toLowerCase() === 'none' || value.toLowerCase() === 'false') return false;
  const entries = value.split(',').map((part) => {
    const [rawLevel, ...rest] = part.trim().split('=');
    const level = rawLevel.toLowerCase();
    const wire = rest.length === 0 ? (level === 'off' ? null : level) : rest.join('=').trim();
    return [level, wire] as const;
  });
  if (
    entries.some(
      ([level, wire]) =>
        !PROVIDER_REASONING_LEVELS.some((id) => id === level) ||
        (wire !== null && wire.length === 0),
    ) ||
    new Set(entries.map(([level]) => level)).size !== entries.length ||
    !entries.some(([level]) => level !== 'off')
  ) {
    throw new Error(t('provider-model-reasoning-invalid'));
  }
  return Object.fromEntries(entries);
}
