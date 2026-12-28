// UI/TUI/src/components/CompactionStatusRow.tsx
import React from 'react';

import { t } from '../i18n';
import { useAnimationFrame } from '../ink/hooks/useAnimationFrame';
import { useTerminalSize } from '../ink/hooks/useTerminalSize';
import { stringWidth } from '../ink/string-width';
import { getGraphemeSegmenter } from '../lib/intl';
import { formatDuration, formatTokens } from '../terminal-utils/format';
import { Box, Text } from '../ui';
import type { CompactionStatus } from '../view/contracts/channel-view';
import { type FramePreset, resolvePreset } from './activity-frames';
import { SpinnerGlyph } from './spinner/SpinnerGlyph';

/** 字段分隔符，与工作状态加载动画的行一致。 */
const SEP = ' | ';
/** 保持空白的单元格数，使长行绝不会折行到下方的提示区。 */
const RESERVE = 2;
/** 经典点状 spinner 的节奏，使该槽位与回合的节奏一致。 */
const FRAME_MS = 140;
/** tick 粒度：细到足以支持最快的 `/activity` 预设（120ms）。 */
const TICK_MS = 60;
/** 经典圆点占用的列数（`SpinnerGlyph` 固定的两列槽位）。 */
const DOT_SLOT = 2;

/** 按名称解析一次的 `/activity` 预设，及其最宽帧。 */
interface Indicator {
  readonly preset: FramePreset;
  readonly width: number;
}

/**
 * 进行中的压缩行，位于与工作指示器相同的槽位。
 *
 * `/compact` 会运行数十秒（在真实会话上测得：中位数
 * 约 25s，p90 约 70s），旧的瞬态 toast 只覆盖了其中前四秒，
 * 让屏幕与空闲状态无法区分。该行在整个
 * 括号期间持续存在、向上计数，并在摘要器流式输出时显示其输出
 * （`compaction.outputChars`）——这是压缩唯一诚实的进度信号，
 * 因为宿主没有提供按比例的进度。
 *
 * 其前导指示符跟随指示器槽位：当
 * 工作活动行占据该槽位时使用 `/activity` 预设（运行中的回合显示该预设，因此
 * 压缩不得用不同的字形回应），否则使用经典圆点。
 */
export function CompactionStatusRow({
  compaction,
  activityPreset,
}: {
  compaction: CompactionStatus;
  /** 用于绘制指示器的 `/activity` 预设名称；undefined 保留
   *  经典圆点族。 */
  activityPreset?: string;
}): React.ReactNode {
  const { columns } = useTerminalSize();
  const [viewportRef, time] = useAnimationFrame(TICK_MS);

  // `random` 每次调用解析，因此选择按预设名记忆化——
  // 活动行和子 agent 行已经遵循的规则。
  const indicator = React.useMemo((): Indicator | null => {
    if (activityPreset === undefined) return null;
    const preset = resolvePreset(activityPreset);
    // 最宽的帧，而非当前帧：该行不得在脉冲中途重排。
    return { preset, width: Math.max(...preset.frames.map((frame) => stringWidth(frame))) + 1 };
  }, [activityPreset]);

  const glyph =
    indicator === null
      ? null
      : (indicator.preset.frames[
          Math.floor(time / indicator.preset.intervalMs) % indicator.preset.frames.length
        ] ?? '|');

  // 每帧根据挂钟时间推导（该行仅在……时挂载
  // 压缩运行，因此计时随之停止）。
  const elapsed = formatDuration(Date.now() - compaction.startedAt);
  const frame = Math.floor(time / FRAME_MS);
  const label = t('compact-working');
  const detail =
    compaction.phase === 'summary'
      ? `v ${formatTokens(Math.round(compaction.outputChars / 4))} tokens`
      : t('compact-phase-prefill');
  const hint = compaction.cancellable ? t('compact-esc-cancel') : undefined;

  // 提示是可操作的，阶段是信息性的，因此在窄终端中
  // 先丢弃阶段，只有连那样也放不下时才丢弃提示。
  const budget = Math.max(0, columns - RESERVE);
  const indicatorWidth = indicator === null ? DOT_SLOT : indicator.width;
  const base = indicatorWidth + stringWidth(label);
  const elapsedWidth = stringWidth(SEP) + stringWidth(elapsed);
  const hintWidth = hint === undefined ? 0 : stringWidth(SEP) + stringWidth(hint);
  const detailWidth = stringWidth(SEP) + stringWidth(detail);
  const showHint = hint !== undefined && base + elapsedWidth + hintWidth <= budget;
  const showDetail = base + elapsedWidth + hintWidth + detailWidth <= budget;
  // 保持计时器原子，然后将剩余单元格用于完整字素。
  // 在牺牲原本放得下的计时器之前，先丢弃过大的指示器。
  const showIndicator =
    indicatorWidth < budget && (indicatorWidth + elapsedWidth < budget || elapsedWidth >= budget);
  const remaining = budget - (showIndicator ? indicatorWidth : 0);
  const showElapsed = elapsedWidth < remaining;
  const labelWidth = Math.max(
    0,
    remaining -
      (showElapsed ? elapsedWidth : 0) -
      (showHint ? hintWidth : 0) -
      (showDetail ? detailWidth : 0),
  );
  let fittedLabel = label;
  if (stringWidth(label) > labelWidth) {
    fittedLabel = '';
    for (const { segment } of getGraphemeSegmenter().segment(label)) {
      // 省略号是 ASCII `...`（3 格），预算里先扣掉它。
      if (stringWidth(fittedLabel + segment) > Math.max(0, labelWidth - 3)) break;
      fittedLabel += segment;
    }
    if (labelWidth >= 3) fittedLabel += '...';
  }

  return (
    <Box
      ref={viewportRef}
      flexDirection="row"
      flexWrap="nowrap"
      height={1}
      overflow="hidden"
      marginTop={1}
      width="100%"
    >
      {showIndicator &&
        (glyph === null ? (
          <SpinnerGlyph frame={frame} messageColor="accent" />
        ) : (
          <Text color="activity">{`${glyph} `}</Text>
        ))}
      <Text color="accent">{fittedLabel}</Text>
      {showDetail && <Text dimColor>{`${SEP}${detail}`}</Text>}
      {showElapsed && <Text dimColor>{`${SEP}${elapsed}`}</Text>}
      {showHint && <Text dimColor>{`${SEP}${hint}`}</Text>}
    </Box>
  );
}
