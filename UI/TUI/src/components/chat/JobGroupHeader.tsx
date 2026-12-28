// UI/TUI/src/components/chat/JobGroupHeader.tsx
import React from 'react';

import { t } from '../../i18n';
import { isMinimalUiMode } from '../../minimal-ui-mode';
import { Box, Text, useAnimationFrame } from '../../ui';
import type { JobGroupRow } from '../../view/contracts/channel-view';
import { formatJobDuration } from '../../view/jobs';

/** 一个摘要芯片：计数文本加上承载其含义的颜色。 */
type Chip = { key: string; text: string; color: 'warning' | 'error' | 'success' | undefined };

/**
 * Header line of a consecutive-job group (`row.jobGroup`): the run summary
 * while the group is open, and the fold line once it is closed.
 *
 *   ▾ 后台任务 ×6 · 2 运行中 · 4 已完成 · 合计 12.3s
 *   ▸ 已折叠 6 个后台任务 · 4 已完成 · 2 失败 · 合计 12.3s · 点击展开
 *
 * The fold line keeps the header's row and glyph slot, so a settling group
 * reads as the SAME block tucking its body away (the thinking/compact fold
 * convention) instead of a new row appearing. The whole line is clickable
 * and brightens on hover — the same mouse gesture the job cards use — and
 * Ctrl+O expands every group at once.
 *
 * The summary line sits OUTSIDE the group's rail: the cards below it carry
 * the bracket (`╭` on the first card, `╰` on the last), so this line reads as
 * the run's title rather than its first row.
 *
 * Failures stay LOUD while folded: the failed/killed counts are painted in
 * the error color, because folding must never bury a job that died.
 */
export function JobGroupHeader({
  group,
  onToggle,
}: {
  group: JobGroupRow;
  onToggle?(): void;
}): React.ReactNode {
  const minimalUi = isMinimalUiMode();
  const [hovered, setHovered] = React.useState(false);
  // 只有 LIVE 分组才计时：其耗时持续累加。已定型分组的
  // 时长已冻结，因此它不得继续重新渲染该行。
  const [tickRef] = useAnimationFrame(group.running > 0 ? 1000 : null);
  const clickable = onToggle !== undefined;
  const duration = formatJobDuration({
    startedAt: group.startedAt,
    ...(group.endedAt === undefined ? {} : { finishedAt: group.endedAt }),
  });
  const chipColor = (color: Chip['color']): Chip['color'] => (minimalUi ? undefined : color);

  const chips: Chip[] = [];
  if (group.running > 0)
    chips.push({
      key: 'running',
      text: t('jobs-group-running', { count: group.running }),
      color: chipColor('warning'),
    });
  if (group.failed > 0)
    chips.push({
      key: 'failed',
      text: t('jobs-group-failed', { count: group.failed }),
      color: chipColor('error'),
    });
  if (group.killed > 0)
    chips.push({
      key: 'killed',
      text: t('jobs-group-killed', { count: group.killed }),
      color: chipColor('error'),
    });
  if (group.folded && group.running === 0 && group.failed === 0 && group.killed === 0) {
    // Folded and clean: "全部完成" says more than "6 已完成" — the group is
    // 现在正在报告的单位。
    chips.push({ key: 'all', text: t('jobs-group-all-completed'), color: chipColor('success') });
  } else if (group.completed > 0) {
    chips.push({
      key: 'completed',
      text: t('jobs-group-completed', { count: group.completed }),
      color: undefined,
    });
  }

  // 鼠标提示：折叠行总会告知返回方式；而
  // 打开的分组只在悬停时显示（其 ▾ 已带有提示）。
  const hint = group.folded
    ? t('jobs-group-hint-expand')
    : hovered && clickable
      ? t('jobs-group-hint-fold')
      : undefined;

  return (
    <Box
      flexDirection="row"
      gap={1}
      ref={tickRef}
      onClick={clickable ? onToggle : undefined}
      onMouseEnter={clickable ? (): void => setHovered(true) : undefined}
      onMouseLeave={clickable ? (): void => setHovered(false) : undefined}
    >
      <Text color={hovered && clickable && !minimalUi ? 'accent' : 'inactive'}>
        {group.folded ? '>' : 'v'}
      </Text>
      <Text
        wrap="truncate-end"
        color={hovered && clickable ? 'text' : undefined}
        dimColor={!(hovered && clickable)}
      >
        {group.folded
          ? t('jobs-group-folded', { count: group.count })
          : t('jobs-group-title', { count: group.count })}
      </Text>
      {chips.map((chip) => (
        <React.Fragment key={chip.key}>
          <Text color="inactive">|</Text>
          <Text color={chip.color} dimColor={chip.color === undefined}>
            {chip.text}
          </Text>
        </React.Fragment>
      ))}
      <Text color="inactive">|</Text>
      <Text dimColor>{t('jobs-group-elapsed', { duration })}</Text>
      {hint !== undefined && (
        <React.Fragment>
          <Text color="inactive">|</Text>
          <Text color={group.folded ? 'inactive' : 'accent'}>{hint}</Text>
        </React.Fragment>
      )}
    </Box>
  );
}
