// UI/TUI/src/components/design-system/ProgressBar.tsx
import React from 'react';

import type { Theme } from '../../theme';
import { ThemedText as Text } from './ThemedText';

/**
 * 用方块字形绘制的比例进度条：`█` 填满整格，
 * 部分填充的格子使用 `▏▎▍▌▋▊▉` 阶梯实现子格精度，空的
 * 剩余部分为空格并以 empty 颜色作为背景。
 *
 * @example
 * <ProgressBar ratio={0.42} width={20} fillColor='accent' emptyColor="inactive" />
 */
export function ProgressBar({
  ratio: inputRatio,
  width,
  fillColor,
  emptyColor,
}: {
  /** 要显示的进度量，介于 0 和 1 之间（含）。 */
  ratio: number;
  /** 绘制进度条的字符宽度。 */
  width: number;
  /** 进度条已填充部分的可选颜色。 */
  fillColor?: keyof Theme;
  /** 进度条空白部分的可选颜色。 */
  emptyColor?: keyof Theme;
}): React.ReactNode {
  const ratio = Math.min(1, Math.max(0, inputRatio));
  const whole = Math.floor(ratio * width);
  const segments = [BLOCKS[BLOCKS.length - 1]!.repeat(whole)];
  if (whole < width) {
    const remainder = ratio * width - whole;
    const middle = Math.floor(remainder * BLOCKS.length);
    segments.push(BLOCKS[middle]!);
    const empty = width - whole - 1;
    if (empty > 0) {
      segments.push(BLOCKS[0]!.repeat(empty));
    }
  }
  return (
    <Text color={fillColor} backgroundColor={emptyColor}>
      {segments.join('')}
    </Text>
  );
}

const BLOCKS = [' ', '▏', '▎', '▍', '▌', '▋', '▊', '▉', '█'];
