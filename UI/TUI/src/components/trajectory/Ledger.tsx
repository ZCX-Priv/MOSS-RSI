// UI/TUI/src/components/trajectory/Ledger.tsx
import React from 'react';

import type { ClickEvent } from '../../ink/events/click-event';
import { stringWidth } from '../../ink/string-width';
import { getTheme } from '../../theme';
import {
  costGlyph,
  formatClock,
  formatDuration,
  heatColor,
  KIND_BADGE,
  KIND_BADGE_BG,
  KIND_FG,
  KIND_GLYPH,
  ledgerLayout,
} from '../../trajectory/format';
import { arrive, mix } from '../../trajectory/motion';
import { Box, Text, useTheme } from '../../ui';
import { burstDurationMs, burstErrors, previewText } from '../../view/trajectory';
import type { TrajNode } from '../../view/types';

/**
 * 账本——每个事件一行，所有行的列对齐。
 *
 * 四项设计决策贡献了大部分可读性：
 *
 * **扁平行，脊线划分轮次。** 按轮次缩进会破坏列对齐，而列对齐让四十行
 * 一目了然，因此行保持齐平，改用左侧两格宽的脊线（`╭ │ ╰`，git 图惯用符号）
 * 来承载分组。脊线本身也是信息：失败轮次变红，仍在运行的轮次变绿。
 *
 * **轮次边界是分隔线，而非行。** 一个轮次是章节标题，若标题看起来像正文行，
 * 账本就会读成一串无差别的列表。将其渲染为全宽分隔线，可把五百行的会话
 * 切分成眼睛能计数的块。
 *
 * **成本先于数字。** 每行带一个绝对刻度的一格条，因此“其中哪个慢”可由
 * 轮廓回答，而无需读一列时长。
 *
 * **调用与结果同行。** `name {args} → result`——与官方 Web 账本相同的形状，
 * 这也是一屏内容无需任何展开就能回答“它做了什么、返回了什么”的原因。
 *
 * 行由调用方窗口化；该组件只绘制传入内容，并对每个可见单元格恰好调用一次
 * {@link previewText}。
 */

/** 比这更短的空闲是噪音，不是值得命名的暂停。 */
const IDLE_FLOOR_MS = 20_000;

/** 按轮次内位置排列的脊线字形。 */
const SPINE = { open: '╭', mid: '│', close: '╰', none: ' ' } as const;

/** 根据相邻轮次，该行获得哪个脊柱字形。 */
function spineGlyph(rows: readonly TrajNode[], index: number): string {
  const node = rows[index]!;
  if (node.kind === 'turn') return SPINE.open;
  const next = rows[index + 1];
  if (next === undefined || next.turn !== node.turn || next.kind === 'turn') return SPINE.close;
  return SPINE.mid;
}

export function Ledger({
  rows,
  start,
  height,
  cursor,
  width,
  tick,
  arrivalTick,
  arrivalFrom,
  onRowClick,
}: {
  /** （可能经过过滤的）账本。 */
  rows: readonly TrajNode[];
  /** 第一个可见行的索引。 */
  start: number;
  /** 可见行数。 */
  height: number;
  /** 指向 `rows` 的焦点行索引。 */
  cursor: number;
  /** 以单元格计的终端宽度。 */
  width: number;
  tick: number;
  /** 最近一批行到达时的 tick。 */
  arrivalTick: number;
  /** 此索引及之后的行是刚刚到达的行。 */
  arrivalFrom: number;
  /**
   * 鼠标选取（全屏）：报告所点击行的绝对索引 ——
   * 场景会将光标跳转到该行（与键盘跳转语义相同）。
   * 悬停在非聚焦行上会显示一个暗色的 `▸` 指针 —— 轻微指示，
   * 无背景底色（账本是内容，不是菜单）。
   */
  onRowClick?: (index: number, event: ClickEvent) => void;
}): React.ReactNode {
  const [themeName] = useTheme();
  const theme = getTheme(themeName);
  const [hoverIndex, setHoverIndex] = React.useState(-1);
  const layout = ledgerLayout(width);
  const visible = rows.slice(start, start + height);
  const arriving = arrive(tick, arrivalTick);

  // 账本是场景中唯一有弹性的区域：上方的 chrome 和
  // 下方的 inspector 具有固定高度，因此此处的 `flexGrow` 吸收所有
  // 视口实际提供的。
  if (visible.length === 0) {
    return (
      <Box flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden">
        <Text color="subtle">-</Text>
      </Box>
    );
  }

  return (
    <Box flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden">
      {visible.map((node, offset) => {
        const index = start + offset;
        const focused = index === cursor;
        const failed =
          node.status === 'error' || (node.burst !== undefined && burstErrors(node.burst) > 0);
        const running = node.status === 'running';
        const isNew = index >= arrivalFrom && arriving > 0;
        const duration = node.burst === undefined ? node.durationMs : burstDurationMs(node.burst);
        // 鼠标：行点击跳光标；悬停在非焦点行亮出 dim ▸（轻指示，不刷背景）
        const hovered = onRowClick !== undefined && hoverIndex === index;
        const pointer = focused || hovered ? '>' : ' ';
        const rowEvents =
          onRowClick === undefined
            ? undefined
            : {
                onClick: (event: ClickEvent): void => {
                  onRowClick(index, event);
                },
                onMouseEnter: (): void => {
                  setHoverIndex(index);
                },
                onMouseLeave: (): void => {
                  setHoverIndex((previous) => (previous === index ? -1 : previous));
                },
              };

        // ── 结构行是分隔线，不是行 ────────────────────────────────────────
        //
        // 有五百个条目的账本需要章节。轮次和步骤
        // 是会话自己的标题，而一个看起来像正文的标题
        // 行会让整个列表读起来像一条无差别的流。两个
        // 线条权重赋予眼睛所需的层级感：轮次用粗线，
        // 步骤用细线，其他所有都是普通行。它还移除了一个
        // 冗余——标签 `step 2` 旁边的 `STEP` 徽章表达了相同的
        // 事情两次。
        if (node.kind === 'turn' || node.kind === 'step') {
          const isTurn = node.kind === 'turn';
          const right = `${duration === undefined ? '' : formatDuration(duration)}${failed ? ' x' : ''}`;

          // 步骤是低调的行，而不是分隔线。步骤很频繁——三到
          // 每屏四个 — 而每条全宽虚线绘制的还要更多
          // 关注度高于其间的工作。只有轮次，它是
          // 会话真正的章节分隔处，添加一条分隔线。
          if (!isTurn) {
            return (
              <Box
                key={`${node.seq}:step`}
                flexDirection="row"
                width="100%"
                height={1}
                flexShrink={0}
                gap={1}
                {...rowEvents}
              >
                <Box flexShrink={0}>
                  <Text color="subtle">{`${pointer}╵`}</Text>
                </Box>
                <Box flexGrow={1} flexShrink={1} overflow="hidden">
                  <Text color={focused ? 'suggestion' : 'subtle'} wrap="truncate">
                    {node.label}
                  </Text>
                </Box>
                <Box flexShrink={0}>
                  <Text color={heatColor(duration)}>{costGlyph(duration)}</Text>
                </Box>
                <Box flexShrink={0} justifyContent="flex-end" width={7}>
                  <Text color={heatColor(duration)}>{right}</Text>
                </Box>
              </Box>
            );
          }

          const tone = failed ? 'error' : running ? 'success' : 'inactiveShimmer';
          // 轮次之前的空闲是会话等待……所花的墙钟时间
          // 人类，且在其他地方都不可见——每个时长只在
          // 从不计入工作。在此呈现它使时钟
          // 列相加。
          const previous = rows[index - 1];
          const idle =
            previous === undefined ? 0 : node.time - (previous.time + (previous.durationMs ?? 0));
          const idleText = idle >= IDLE_FLOOR_MS ? `  ... ${formatDuration(idle)}` : '';
          const head = `${pointer}━━ ${node.label}${idleText} `;
          const fill = Math.max(2, width - stringWidth(head) - stringWidth(right) - 2);
          return (
            <Box key={`${node.seq}:turn`} width="100%" height={1} flexShrink={0} {...rowEvents}>
              <Text color={tone} bold>
                {`${pointer}━━ ${node.label}`}
                <Text color="subtle">{idleText}</Text>
                <Text color="inactive">{` ${'━'.repeat(fill)} `}</Text>
                <Text color={failed ? 'error' : heatColor(duration)}>{right}</Text>
              </Text>
            </Box>
          );
        }

        const spineColor = failed
          ? 'error'
          : running
            ? 'success'
            : node.seed === true
              ? 'subtle'
              : 'inactive';
        const badgeBg = KIND_BADGE_BG[node.kind];
        const badge = layout.badge === 6 ? KIND_BADGE[node.kind] : KIND_GLYPH[node.kind];

        // 标签和详情共享一个预算，以便长工具名永远不会将
        // 该行的时长列。
        const label =
          node.burst !== undefined ? `${node.label} x${node.burst.members.length}` : node.label;
        const detailBudget = Math.max(0, layout.detail - label.length - 1);
        const detail = node.detail === undefined ? '' : previewText(node.detail, detailBudget);
        const outcome =
          layout.outcome && node.outcome !== undefined && node.outcome !== ''
            ? previewText(node.outcome, Math.max(8, Math.floor(layout.detail * 0.3)))
            : '';

        return (
          <Box
            key={`${node.seq}:${node.kind}`}
            flexDirection="row"
            width="100%"
            height={1}
            flexShrink={0}
            gap={1}
            {...rowEvents}
          >
            <Box flexShrink={0}>
              <Text color={spineColor}>
                {pointer}
                {spineGlyph(rows, index)}
              </Text>
            </Box>
            {layout.index && (
              <Box flexShrink={0} width={8}>
                {/* Wall-clock, not a record index or an offset: an offset
                    collapses to the same value for every row late in a long
                    session, and "it hung around 10:02" is how a person
                    remembers the thing they came here to find. */}
                <Text color="subtle">{formatClock(node.time)}</Text>
              </Box>
            )}
            <Box flexShrink={0}>
              <Text
                color={
                  isNew
                    ? mix(theme[KIND_FG[node.kind]] as string, theme.text, arriving)
                    : KIND_FG[node.kind]
                }
                backgroundColor={badgeBg}
                bold
              >
                {badge}
              </Text>
            </Box>
            <Box flexGrow={1} flexShrink={1} overflow="hidden">
              <Text
                wrap="truncate"
                color={focused ? 'suggestion' : node.seed === true ? 'subtle' : undefined}
              >
                {label}
                {detail === '' ? '' : ' '}
                <Text color={focused ? 'suggestion' : 'inactive'}>{detail}</Text>
                {outcome === '' ? '' : <Text color="subtle">{`  > ${outcome}`}</Text>}
              </Text>
            </Box>
            <Box flexShrink={0}>
              <Text color={running ? 'success' : heatColor(duration)}>{costGlyph(duration)}</Text>
            </Box>
            <Box flexShrink={0} justifyContent="flex-end" width={7}>
              <Text color={running ? 'success' : heatColor(duration)}>
                {/* 等待中的审批/问卷显示已等待时长而不是省略号：等待本身
                    就是这一行的成本；两个宿主都在动画帧上重渲染。 */}
                {running
                  ? node.kind === 'approval'
                    ? formatDuration(Math.max(0, Date.now() - node.time))
                    : '...'
                  : duration === undefined
                    ? ''
                    : formatDuration(duration)}
              </Text>
            </Box>
          </Box>
        );
      })}
    </Box>
  );
}
