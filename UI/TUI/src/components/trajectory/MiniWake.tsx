// UI/TUI/src/components/trajectory/MiniWake.tsx
import chalk from 'chalk';
import React from 'react';

import { useAnimationFrame } from '../../ink/hooks/useAnimationFrame';
import { useTerminalFocus } from '../../ink/hooks/useTerminalFocus';
import { dominantChannel } from '../../view/trajectory';
import type { WaveBand, WaveChannel } from '../../view/types';
import { getTheme } from '../../theme';
import { alive, mix } from '../../trajectory/motion';
import { Box, NoSelect, Text, useTheme } from '../../ui';
import { parseRGB } from '../spinner/spinner-utils';

/**
 * 迷你尾迹——整个会话在状态行中呈现为十几个字形。
 *
 * 这是对话中唯一永久提示“会话还存在第二个视图”的地方，而且它刻意不是
 * 标签。写着 `trajectory · ctrl+t` 的 chip 读一次就变成家具；
 * 一条*展示会话形状*的条带则不断证明自己占列的价值，因为形状会变化。
 * 密度表示会话工作有多努力，颜色表示在做什么，红色列表示出了故障，
 * 呼吸边缘表示仍在继续。想要放大观察它，比被告知某个按键存在是更可靠的动机。
 *
 * 它还囊括了所取代的未读失败徽标：失败在此已经是一根红色列，位于发生
 * 的位置，这严格比角落里的计数包含更多信息。
 *
 * 成本是一行无内容（它与提示行共享）以及在默认宽度下十六列。
 * 条带本身由调用方按行数记忆化，因此只推进动画时钟的帧只会重新着色
 * 这些单元格，不计算任何东西。
 */

/** 八级填充，与全场景唤醒相同的渐变。 */
const BLOCKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'] as const;
const FULL = '█';
const IDLE = '|';
const RUNNING = '>';

/** 每个频道的泳道颜色。 */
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

/**
 * 给定终端宽度下 mini wake 的列预算。
 *
 * 它是窄终端上首先被舍弃的东西：状态栏自身的
 * 字段（模型、tps、分支、cwd）是用户经常阅读的内容，而
 * 挤压这些字段的装饰就是逗留过久的装饰。
 *
 * @param columns - 终端宽度（以单元为单位）。
 * @returns 字形数量；当条带完全不应渲染时为 0。
 */
export function miniWakeWidth(columns: number): number {
  if (columns >= 120) return 16;
  if (columns >= 100) return 12;
  if (columns >= 84) return 8;
  return 0;
}

export function MiniWake({
  band,
  hint,
  working,
  onOpen,
  hoverHint,
}: {
  /** 投影到 {@link miniWakeWidth} 列的会话。 */
  band: WaveBand;
  /**
   * 在条带旁显示一次的按键提示，直到轨迹首次被
   * 打开。之后缺失。
   */
  hint?: string;
  working: boolean;
  /**
   * 打开轨迹场景。这条窄带是对话通往第二个视图的常驻指针，因此指向它并点击
   * 正是该入口所暗示的手势——组合键仍作为替代方式，而不是唯一入口。
   */
  onOpen?: () => void;
  /** 指针停留在条带上时显示的按键组合（此时
   *  首次运行提示已隐退）。 */
  hoverHint?: string;
}): React.ReactNode {
  const [themeName] = useTheme();
  const theme = getTheme(themeName);
  const [hovered, setHovered] = React.useState(false);
  const focused = useTerminalFocus();
  const [animationRef, time] = useAnimationFrame(
    working && focused && band.buckets.length > 0 ? 120 : null,
  );
  if (band.buckets.length === 0) return null;

  const logFloor = Math.log1p(Math.max(0, band.floor));
  const logSpan = Math.max(1e-6, Math.log1p(Math.max(1, band.peak)) - logFloor);
  const breath = alive(Math.floor(time / 120));

  let strip = '';
  for (const bucket of band.buckets) {
    if (bucket.count === 0) {
      strip += chalk.hex(toHex(theme.subtle))(IDLE);
      continue;
    }
    if (bucket.running) {
      strip += chalk.hex(toHex(mix(theme.success, theme.planMode, breath) as string))(RUNNING);
      continue;
    }
    const level = Math.min(
      BLOCKS.length,
      Math.max(
        1,
        Math.round(((Math.log1p(bucket.weight) - logFloor) / logSpan) * (BLOCKS.length - 1)) + 1,
      ),
    );
    const failed = bucket.error || bucket.retry;
    // 失败项至少提升到一半高度：在这个尺寸下，单层
    // 红色单元格容易被忽略，而忽略它就失去了意义。
    const shown = failed ? Math.max(level, 4) : level;
    const colour = failed ? theme.error : channelColor(dominantChannel(bucket), theme);
    strip += chalk.hex(toHex(colour))(shown >= BLOCKS.length ? FULL : BLOCKS[shown - 1]!);
  }

  // 提示槽会说明该操作：首次运行的按键组合，然后——当
  // 指针在条带上——又是该和弦，因为那正是
  // 用户在问“这东西是干什么的”。
  const shownHint = hint ?? (hovered && onOpen !== undefined ? hoverHint : undefined);
  return (
    <NoSelect>
      <Box
        ref={animationRef}
        flexShrink={0}
        flexDirection="row"
        gap={1}
        onClick={onOpen}
        onMouseEnter={onOpen !== undefined ? (): void => setHovered(true) : undefined}
        onMouseLeave={onOpen !== undefined ? (): void => setHovered(false) : undefined}
      >
        <Text>{strip}</Text>
        {shownHint !== undefined ? (
          <Text color={hovered && hint === undefined ? 'accent' : 'subtle'}>{shownHint}</Text>
        ) : null}
      </Box>
    </NoSelect>
  );
}

/** 主题颜色 → `#rrggbb`，即 chalk 需要的形式。 */
function toHex(colour: string): string {
  if (colour.startsWith('#')) return colour;
  const parsed = parseRGB(colour);
  if (parsed === null) return '#8D95A6';
  const hex = (value: number): string => value.toString(16).padStart(2, '0');
  return `#${hex(parsed.r)}${hex(parsed.g)}${hex(parsed.b)}`;
}
