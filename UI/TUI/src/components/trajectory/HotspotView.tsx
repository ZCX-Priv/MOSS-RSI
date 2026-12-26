// UI/TUI/src/components/trajectory/HotspotView.tsx
import React from 'react';

import { t } from '../../i18n';
import type { HotspotRow, HotspotSort, TrajAggregate } from '../../view/types';
import { getTheme } from '../../theme';
import { formatDuration, formatTokens, truncateWidth } from '../../trajectory/format';
import { mix, reproject } from '../../trajectory/motion';
import { Box, Text, useTheme } from '../../ui';

/**
 * 热点视图——会话按成本而非时间排序。
 *
 * 按时间顺序回答“我的半小时花在哪了”是错误顺序：答案是排名，
 * 而这里展示的正是排名——每个工具的成本、每个模型阶段的成本
 * （解码 vs. 等待首 token vs. 重试退避）、每轮的成本。
 *
 * 三个部分被展平为一个窗口化行列表，而不是排布为三个独立列。
 * 长会话很容易产生比视口行数更多的行，固定高度盒子中的三个自适应部分
 * 溢出时会互相重叠——扁平窗口则滚动，且光标可到达每一行。
 *
 * 揭示效果是错峰变亮而非增长的条。增长的条会每帧改变字形数量，
 * 那是布局变化，而布局变化正是动效规则所禁止的唯一事项。在已定型的条上
 * 扫过颜色效果相同，且只花费样式字节。
 */

/** 条形单元格数；半块可免费多提供一级分辨率。 */
const FULL = '█';
const HALF = '▌';

function bar(value: number, max: number, width: number): string {
  if (max <= 0 || width <= 0) return '';
  const exact = (value / max) * width;
  const full = Math.max(0, Math.min(width, Math.floor(exact)));
  return FULL.repeat(full) + (exact - full >= 0.5 && full < width ? HALF : '');
}

/** 按显示顺序的一个分区标题或一条排序行。 */
type Entry =
  | { readonly kind: 'title'; readonly text: string }
  | {
      readonly kind: 'row';
      readonly row: HotspotRow;
      /** 光标遍历的扁平行列表中的索引。 */
      readonly cursorIndex: number;
      /** 该行自身分区中的最大值，用于条形缩放。 */
      readonly max: number;
      readonly colorKey: 'chromeYellow' | 'autoAccept' | 'professionalBlue';
    };

/** 将三个分区展平为光标遍历的单个列表。 */
export function hotspotRows(agg: TrajAggregate): HotspotRow[] {
  return [...agg.tools, ...agg.model, ...agg.turns];
}

/** 活动排序下用于给行排名的值。 */
function valueOf(row: HotspotRow, sort: HotspotSort): number {
  return sort === 'count' ? row.count : sort === 'tokens' ? row.tokens : row.totalMs;
}

export function HotspotView({
  agg,
  sort,
  width,
  height,
  cursor,
  tick,
  switchTick,
  onRowClick,
}: {
  agg: TrajAggregate;
  sort: HotspotSort;
  width: number;
  height: number;
  cursor: number;
  tick: number;
  switchTick: number;
  /**
   * 鼠标选择（全屏）：报告被点击行的光标索引——
   * 场景跳回定位到该组第一个成员的时间线
   * （与键盘 Enter 相同的路径）。悬停显示一个暗色 `▸` 指针。
   */
  onRowClick?: (cursorIndex: number) => void;
}): React.ReactNode {
  const [themeName] = useTheme();
  const theme = getTheme(themeName);
  const [hoverIndex, setHoverIndex] = React.useState(-1);

  const labelWidth = Math.min(18, Math.max(10, Math.floor(width * 0.16)));
  const barWidth = Math.max(6, Math.min(30, width - labelWidth - 34));

  // 一次性构建扁平列表，为每一行标记其所在节的尺度。
  const entries: Entry[] = [];
  let cursorIndex = 0;
  for (const [title, rows, colorKey] of [
    [t('traj-hot-tools'), agg.tools, 'chromeYellow'],
    [t('traj-hot-model'), agg.model, 'autoAccept'],
    [t('traj-hot-turns'), agg.turns, 'professionalBlue'],
  ] as const) {
    if (rows.length === 0) continue;
    entries.push({ kind: 'title', text: title });
    const max = Math.max(...rows.map((row) => valueOf(row, sort)), 1);
    for (const row of rows) {
      entries.push({ kind: 'row', row, cursorIndex, max, colorKey });
      cursorIndex += 1;
    }
  }

  // 以光标所在条目为中心开窗，使 ↑/↓ 能到达每个分区。
  const focusEntry = entries.findIndex(
    (entry) => entry.kind === 'row' && entry.cursorIndex === cursor,
  );
  const start = Math.max(0, Math.min(focusEntry - Math.floor(height / 2), entries.length - height));
  const visible = entries.slice(Math.max(0, start), Math.max(0, start) + height);

  return (
    <Box flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden">
      {visible.map((entry, offset) => {
        if (entry.kind === 'title') {
          return (
            <Box key={`t${offset}`} width="100%" height={1} flexShrink={0}>
              <Text color="subtle">{entry.text}</Text>
            </Box>
          );
        }
        const { row, max, colorKey } = entry;
        const focused = entry.cursorIndex === cursor;
        // 鼠标：行点击跳回 timeline 定位；悬停轻指示（dim ▸，不刷背景）
        const hovered = onRowClick !== undefined && hoverIndex === entry.cursorIndex;
        // 按行错开稳定动画，使切换分区时能自上而下阅读。
        const dim = reproject(tick - offset, switchTick);
        const base = row.error === true ? theme.error : theme[colorKey];
        const stats =
          `${row.count}x` +
          (row.tokens > 0 ? ` | ${formatTokens(row.tokens)}` : '') +
          (row.count > 0 && row.totalMs > 0
            ? ` | o${formatDuration(row.totalMs / row.count)}`
            : '');
        return (
          <Box
            key={`r${entry.cursorIndex}`}
            flexDirection="row"
            width="100%"
            height={1}
            flexShrink={0}
            gap={1}
            onClick={onRowClick === undefined ? undefined : () => onRowClick(entry.cursorIndex)}
            onMouseEnter={
              onRowClick === undefined ? undefined : () => setHoverIndex(entry.cursorIndex)
            }
            onMouseLeave={
              onRowClick === undefined
                ? undefined
                : () =>
                    setHoverIndex((previous) => (previous === entry.cursorIndex ? -1 : previous))
            }
          >
            <Box flexShrink={0} width={2}>
              <Text color={focused ? 'suggestion' : 'inactive'}>
                {focused || hovered ? '>' : ' '}
              </Text>
            </Box>
            <Box flexShrink={0} width={labelWidth}>
              <Text color={focused ? 'suggestion' : row.error === true ? 'error' : undefined}>
                {truncateWidth(row.label, labelWidth)}
              </Text>
            </Box>
            <Box flexShrink={0} width={barWidth}>
              <Text color={mix(base as string, theme.background as string, dim)}>
                {bar(valueOf(row, sort), max, barWidth)}
              </Text>
            </Box>
            <Box flexShrink={0} width={8} justifyContent="flex-end">
              <Text bold color={row.error === true ? 'error' : undefined}>
                {formatDuration(row.totalMs)}
              </Text>
            </Box>
            <Box flexShrink={1} overflow="hidden">
              <Text color="subtle">
                {truncateWidth(stats, Math.max(4, width - labelWidth - barWidth - 16))}
              </Text>
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}
