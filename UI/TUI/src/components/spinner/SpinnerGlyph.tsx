// UI/TUI/src/components/spinner/SpinnerGlyph.tsx
import React from 'react';

import { Box } from '../../ink/components/Box';
import { BLACK_CIRCLE } from '../../terminal-utils/figures';
import { getTheme, type Theme } from '../../theme';
import { ThemedText as Text } from '../design-system/ThemedText';
import { useTheme } from '../design-system/ThemeProvider';
import { getDefaultCharacters, interpolateColor, parseRGB, toRGBColor } from './spinner-utils';

const DEFAULT_CHARACTERS = getDefaultCharacters();
const SPINNER_FRAMES = [...DEFAULT_CHARACTERS, ...[...DEFAULT_CHARACTERS].reverse()];
const REDUCED_MOTION_DOT = BLACK_CIRCLE;
const REDUCED_MOTION_CYCLE_MS = 2000; // 2 秒周期：1 秒可见，1 秒暗淡
const ERROR_RED = { r: 171, g: 43, b: 63 };

type Props = {
  frame: number;
  messageColor: keyof Theme;
  stalledIntensity?: number;
  reducedMotion?: boolean;
  time?: number;
};

/**
 * 动画呼吸字形。其固定的两列槽位使消息在脉冲期间
 * 以及减少动态效果模式激活时保持对齐。
 */
export function SpinnerGlyph({
  frame,
  messageColor,
  stalledIntensity = 0,
  reducedMotion = false,
  time = 0,
}: Props): React.ReactNode {
  const [themeName] = useTheme();
  const theme = getTheme(themeName);

  if (reducedMotion) {
    const isDim = Math.floor(time / (REDUCED_MOTION_CYCLE_MS / 2)) % 2 === 1;
    return (
      <Box flexWrap="wrap" height={1} width={2}>
        <Text color={messageColor} dimColor={isDim}>
          {REDUCED_MOTION_DOT}
        </Text>
      </Box>
    );
  }

  const spinnerChar = SPINNER_FRAMES[frame % SPINNER_FRAMES.length]!;

  if (stalledIntensity > 0) {
    const baseColorStr = theme[messageColor];
    const baseRGB = baseColorStr ? parseRGB(baseColorStr) : null;

    if (baseRGB) {
      const interpolated = interpolateColor(baseRGB, ERROR_RED, stalledIntensity);
      return (
        <Box flexWrap="wrap" height={1} width={2}>
          <Text color={toRGBColor(interpolated)}>{spinnerChar}</Text>
        </Box>
      );
    }
    // ANSI 主题的回退：在完全停滞前使用 messageColor，然后使用 error
    const color = stalledIntensity > 0.5 ? 'error' : messageColor;
    return (
      <Box flexWrap="wrap" height={1} width={2}>
        <Text color={color}>{spinnerChar}</Text>
      </Box>
    );
  }

  return (
    <Box flexWrap="wrap" height={1} width={2}>
      <Text color={messageColor}>{spinnerChar}</Text>
    </Box>
  );
}
