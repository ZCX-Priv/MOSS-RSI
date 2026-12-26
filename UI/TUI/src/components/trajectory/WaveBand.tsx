// UI/TUI/src/components/trajectory/WaveBand.tsx
import chalk from 'chalk';
import React from 'react';

import type { ClickEvent } from '../../ink/events/click-event';
import { dominantChannel } from '../../view/trajectory';
import type { WaveBand as Band, WaveChannel } from '../../view/types';
import { getTheme } from '../../theme';
import { alert, alive, mix } from '../../trajectory/motion';
import { Box, Text, useTheme } from '../../ui';
import { parseRGB } from '../spinner/spinner-utils';

/**
 * 尾迹——整个会话绘制为一行字形。
 *
 * 会话首先是一种形状，然后才是一个列表：此处密集、彼处空闲，断裂处有一道
 * 红色标记。三条彩色块轨道（官方 Web 概览采用的形式，那里垂直空间不受限）
 * 压缩进终端时效果很差，因此它们被组合成一条带，其**高度**表示成本，
 * 其**颜色**表示工作类型。
 *
 * ## 一行，信息量达两行深
 *
 * 曾尝试双行堆叠以获得额外八级分辨率，但效果更糟：对数刻度以最小列为锚点时，
 * 典型列落在约 55% 处，在双行条中意味着“下行实心、上行只有一条细缝”——
 * 整条带变成一块厚板。单行八级，配合如今承载真实成本的权重，能产生该带
 * 所追求的丰富轮廓。省下的行让给账本，账本总想要更多空间。
 *
 * ## 失败嵌入带中，而非悬于其上
 *
 * 专门的标记行会用整整一行只显示三个字形。失败列则直接以失败色绘制：
 * 琥珀色和紫色中的红色无法忽视，失败由此成为会话形状的*一部分*，
 * 而不是其上的注解。
 *
 * 每个动画单元格只改变颜色——从不改变字形数量，也从不改变行数
 * （见 `trajectory/motion.ts`）。
 */

/** 八个填充级别。 */
const BLOCKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'] as const;
const FULL = '█';
/** 完全没有任何活动的列。 */
const IDLE = '|';
/** 活动边缘。 */
const RUNNING = '>';
const LEVELS = BLOCKS.length;

/** 每个通道的泳道颜色，从活动主题解析。 */
function channelColor(
  channel: WaveChannel | undefined,
  theme: ReturnType<typeof getTheme>,
): string {
  switch (channel) {
    case 'input':
      return theme.professionalBlue;
    case 'tool':
      return theme.chromeYellow;
    case 'model':
      return theme.autoAccept;
    default:
      return theme.subtle;
  }
}

export function WaveBand({
  band,
  width,
  cursorColumn,
  viewportStart,
  viewportEnd,
  matches,
  tick,
  alertTick,
  onColumnClick,
}: {
  band: Band;
  /** 以单元格计的渲染宽度；等于 `band.buckets.length`。 */
  width: number;
  /** 账本光标当前所在的列。 */
  cursorColumn: number;
  /** 可见账本窗口覆盖的第一列和最后一列。 */
  viewportStart: number;
  viewportEnd: number;
  /**
   * 包含查询匹配的列；没有活动查询时为 `undefined`。
   * 未匹配的列降为灰色，使整个会话的匹配分布一目了然；轮廓形状从不改变。
   */
  matches?: ReadonlySet<number>;
  /** 场景时钟刻度。 */
  tick: number;
  /** 最近一次警报触发时的 tick。 */
  alertTick: number;
  /**
   * 鼠标选择（全屏）：报告点击的列（在条带内从 0 开始；
   * 标尺行也算——其 ▐▌ 括号是寻址提示）。
   * 场景通过 bucket.firstIndex 跳到该列最近的事件，
   * 空列正是为此目的从前一列继承该值。
   * 无悬停：列密度使逐单元格指示成为噪音。
   */
  onColumnClick?: (column: number, event: ClickEvent) => void;
}): React.ReactNode {
  const [themeName] = useTheme();
  const theme = getTheme(themeName);

  if (band.buckets.length === 0) {
    return (
      <Box flexDirection="column" flexShrink={0}>
        <Text color="subtle">{IDLE.repeat(Math.max(0, width))}</Text>
        <Text color="subtle">{' '.repeat(Math.max(0, width))}</Text>
      </Box>
    );
  }

  // 在最小非空列与 p95 列之间归一化，两者均
  // 在对数空间中：最小的真实活动为一级，最繁忙的达到
  // 出，且中间的四个数量级仍可区分。
  const logFloor = Math.log1p(Math.max(0, band.floor));
  const logSpan = Math.max(1e-6, Math.log1p(Math.max(1, band.peak)) - logFloor);
  const alertPhase = alert(tick, alertTick);
  const breath = alive(tick);

  let wave = '';

  for (let column = 0; column < band.buckets.length; column++) {
    const bucket = band.buckets[column]!;
    const dimmed = matches !== undefined && !matches.has(column);
    const isCursor = column === cursorColumn;

    if (bucket.count === 0) {
      wave += chalk.hex(toHex(theme.subtle))(IDLE);
      continue;
    }

    if (bucket.running) {
      wave += chalk.hex(toHex(mix(theme.success, theme.planMode, breath) as string))(RUNNING);
      continue;
    }

    // 1..LEVELS —— 非空列永远不会不可见。
    const level = Math.min(
      LEVELS,
      Math.max(
        1,
        Math.round(((Math.log1p(bucket.weight) - logFloor) / logSpan) * (LEVELS - 1)) + 1,
      ),
    );
    const failed = bucket.error || bucket.retry;
    const base = failed
      ? (mix(theme.error, theme.warningShimmer, alertPhase) as string)
      : channelColor(dominantChannel(bucket), theme);
    const colour = dimmed
      ? theme.subtle
      : isCursor
        ? (mix(base, theme.permissionShimmer, 0.55) as string)
        : base;
    const hex = toHex(colour);

    // 失败的列绝不允许只有一像素高：它会被提升到
    // 至少半高，使红色一眼可见，这是
    // 给它着色的全部意义。
    const shown = failed ? Math.max(level, Math.ceil(LEVELS / 2)) : level;
    wave += chalk.hex(hex)(shown >= LEVELS ? FULL : BLOCKS[shown - 1]!);
  }

  // ── 标尺：回合编号加视口括号 ─────────────────────────
  const ruler = Array.from({ length: band.buckets.length }, () => ' ');
  // 回合编号，而非匿名刻度：标尺是 `{ }` 导航的
  // 目标。会与前一个标签碰撞的标签会降级为
  // tick，而不是将数字覆盖成乱码。
  let lastLabelEnd = -Infinity;
  for (const [turn, column] of band.turns) {
    if (column >= ruler.length) continue;
    const label = String(turn);
    if (column - 1 <= lastLabelEnd) {
      ruler[column] = '╵';
      continue;
    }
    for (let offset = 0; offset < label.length && column + offset < ruler.length; offset++) {
      ruler[column + offset] = label[offset]!;
    }
    lastLabelEnd = column + label.length;
  }
  const from = Math.max(0, Math.min(band.buckets.length - 1, viewportStart));
  const to = Math.max(from, Math.min(band.buckets.length - 1, viewportEnd));
  let rulerText = '';
  for (let column = 0; column < ruler.length; column++) {
    const inViewport = column >= from && column <= to;
    const glyph = inViewport ? (column === from ? '▐' : column === to ? '▌' : '▀') : ruler[column]!;
    rulerText += inViewport
      ? chalk.hex(toHex(theme.permission))(glyph)
      : chalk.hex(toHex(theme.subtle))(glyph);
  }

  return (
    <Box
      flexDirection="column"
      flexShrink={0}
      onClick={
        onColumnClick === undefined
          ? undefined
          : (event: ClickEvent) => {
              const column = Math.max(0, Math.min(band.buckets.length - 1, event.localCol));
              onColumnClick(column, event);
            }
      }
    >
      <Text>{wave}</Text>
      <Text>{rulerText}</Text>
    </Box>
  );
}

/**
 * 将主题颜色转换为 chalk 所需的 `#rrggbb` 形式。
 *
 * 主题值是 `rgb(r,g,b)` 字符串；自定义主题也可能携带 ANSI 名称，
 * 它无法混合——这类值回退为中性灰色，而不是让 chalk 的十六进制解析器崩溃。
 */
function toHex(colour: string): string {
  if (colour.startsWith('#')) return colour;
  const parsed = parseRGB(colour);
  if (parsed === null) return '#8D95A6';
  const hex = (value: number): string => value.toString(16).padStart(2, '0');
  return `#${hex(parsed.r)}${hex(parsed.g)}${hex(parsed.b)}`;
}
