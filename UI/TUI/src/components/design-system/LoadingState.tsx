// UI/TUI/src/components/design-system/LoadingState.tsx
import React from 'react';

import { Box } from '../../ink/components/Box';
import { useAnimationFrame } from '../../ink/hooks/useAnimationFrame';
import { getDefaultCharacters } from '../spinner/spinner-utils';
import { SpinnerGlyph } from '../spinner/SpinnerGlyph';
import { ThemedText as Text } from './ThemedText';

const SPINNER_FRAMES = [...getDefaultCharacters(), ...[...getDefaultCharacters()].reverse()];

/**
 * 带加载消息的旋转指示器，用于异步操作，使用小型
 * 动画字形。
 *
 * @example
 * <LoadingState message="Loading models" bold subtitle="Querying the provider…" />
 */
export function LoadingState({
  message,
  bold = false,
  dimColor = false,
  subtitle,
}: {
  /** 在加载动画旁显示的加载消息。 */
  message: string;
  /** 以粗体显示消息。@default false */
  bold?: boolean;
  /** 以暗色显示消息。@default false */
  dimColor?: boolean;
  /** 显示在主消息下方的可选副标题。 */
  subtitle?: string;
}): React.ReactNode {
  const [ref, time] = useAnimationFrame(80);
  const frame = Math.floor(time / 80) % SPINNER_FRAMES.length;
  return (
    <Box ref={ref} flexDirection="column">
      <Box flexDirection="row">
        <SpinnerGlyph frame={frame} messageColor="text" time={time} />
        <Text bold={bold} dimColor={dimColor}>
          {' '}
          {message}
        </Text>
      </Box>
      {subtitle && <Text dimColor>{subtitle}</Text>}
    </Box>
  );
}
