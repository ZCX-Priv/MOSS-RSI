// UI/TUI/src/components/spinner/GlimmerMessage.tsx
import React from 'react';

import { stringWidth } from '../../ink/string-width';
import { getGraphemeSegmenter } from '../../lib/intl';
import { getTheme, type Theme } from '../../theme';
import { ThemedText as Text } from '../design-system/ThemedText';
import { useTheme } from '../design-system/ThemeProvider';
import type { SpinnerMode } from './spinner-mode';
import { interpolateColor, parseRGB, toRGBColor } from './spinner-utils';

type Props = {
  message: string;
  mode: SpinnerMode;
  messageColor: keyof Theme;
  glimmerIndex: number;
  flashOpacity: number;
  shimmerColor: keyof Theme;
  stalledIntensity?: number;
};

const STALL_COLOR = { r: 198, g: 84, b: 101 };

function clamp(value: number, min = 0, max = 1): number {
  return Math.min(max, Math.max(min, value));
}

/** 带字素安全、主题感知移动高亮的状态消息。 */
export function GlimmerMessage({
  message,
  mode,
  messageColor,
  glimmerIndex,
  flashOpacity,
  shimmerColor,
  stalledIntensity = 0,
}: Props): React.ReactNode {
  const [themeName] = useTheme();
  const theme = getTheme(themeName);

  const segments = React.useMemo(() => {
    let start = 0;
    const measured: { segment: string; width: number; start: number }[] = [];
    for (const { segment } of getGraphemeSegmenter().segment(message)) {
      const width = stringWidth(segment);
      measured.push({ segment, width, start });
      start += width;
    }
    return measured;
  }, [message]);

  if (!message) return null;

  const baseRGB = parseRGB(theme[messageColor]);
  const shimmerRGB = parseRGB(theme[shimmerColor]);
  const intensity = clamp(stalledIntensity);

  if (intensity > 0) {
    const color = baseRGB
      ? toRGBColor(interpolateColor(baseRGB, STALL_COLOR, intensity))
      : intensity > 0.5
        ? 'error'
        : messageColor;
    return (
      <>
        <Text color={color}>{message}</Text>
        <Text color={color}> </Text>
      </>
    );
  }

  if (!baseRGB || !shimmerRGB) {
    return (
      <>
        <Text color={messageColor}>{message}</Text>
        <Text color={messageColor}> </Text>
      </>
    );
  }

  // 工具反馈使用一次柔和脉冲。其他阶段使用四单元格
  // 以 glimmerIndex 为中心的三角高亮，因此宽字素会获得
  // 一种颜色，而不是在显示单元格中间被拆分。
  if (mode === 'tool-use') {
    const color = toRGBColor(interpolateColor(baseRGB, shimmerRGB, clamp(flashOpacity)));
    return (
      <>
        <Text color={color}>{message}</Text>
        <Text color={color}> </Text>
      </>
    );
  }

  return (
    <>
      {segments.map(({ segment, width, start }) => {
        const center = start + width / 2;
        const distance = Math.abs(center - (glimmerIndex + 2));
        const highlight = clamp(1 - distance / 4);
        const color = toRGBColor(interpolateColor(baseRGB, shimmerRGB, highlight * 0.85));
        return (
          <Text key={`${start}:${segment}`} color={color}>
            {segment}
          </Text>
        );
      })}
      <Text color={messageColor}> </Text>
    </>
  );
}
