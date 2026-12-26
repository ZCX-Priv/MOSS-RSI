// UI/TUI/src/components/TurnUsageRow.tsx
import React from 'react';

import type { TurnUsageSummary } from '../view/contracts/channel-view';
import { t } from '../i18n';
import { formatDuration, formatTokens } from '../terminal-utils/format';
import { Text } from '../ui';

/**
 * 以显示段表示的轮次账本：输入/输出 token、缓存拆分（仅当
 * 后端报告了缓存 token——未报告的缓存是缺失，
 * 而不是零）、时长、请求并记录时的模型、重试次数，以及
 * 在账本不完整的中断或失败轮次上的标记。由
 * 对话记录行与 /tokens 和 /status 报告共享，使三者读起来
 * 一致。
 */
export function turnUsageParts(
  usage: TurnUsageSummary,
  options: { readonly model?: boolean } = {},
): string[] {
  const parts: string[] = [`^${formatTokens(usage.input)}`, `v${formatTokens(usage.output)}`];
  if (usage.cacheKnown && usage.cacheRead + usage.cacheWrite > 0) {
    const cacheParts: string[] = [];
    if (usage.cacheRead > 0)
      cacheParts.push(t('usage-cache-read', { n: formatTokens(usage.cacheRead) }));
    if (usage.cacheWrite > 0)
      cacheParts.push(t('usage-cache-write', { n: formatTokens(usage.cacheWrite) }));
    parts.push(t('usage-cache-segment', { parts: cacheParts.join('/') }));
  }
  parts.push(formatDuration(usage.durationMs));
  if (options.model === true && usage.noteModel === true && usage.model !== undefined)
    parts.push(usage.model);
  if (usage.retries > 0) parts.push(t('usage-retry-segment', { n: usage.retries }));
  if (usage.outcome === 'interrupted') parts.push(t('usage-turn-outcome-interrupted'));
  else if (usage.outcome === 'error') parts.push(t('usage-turn-outcome-error'));
  return parts;
}

/**
 * 结束一个回合的低调右对齐行。它紧贴右边距，
 * 比思考计时器暗一档，且仅当模型自上一回合以来发生变化时
 * 才显示模型名（`noteModel`，在投影时决定）。
 * 格式化在渲染时进行，因此切换语言会重新标记历史；
 * 载荷本身不可变，这正是逐行 memo 比较的对象。
 */
export function TurnUsageRow({ usage }: { usage: TurnUsageSummary }): React.ReactNode {
  return (
    <Text color="subtle" wrap="truncate">
      {turnUsageParts(usage, { model: true }).join(' | ')}
    </Text>
  );
}
