// UI/TUI/src/components/spinner/SpinnerAnimationRow.tsx
import figures from 'figures';
import React, { useMemo, useRef } from 'react';

import { Box } from '../../ink/components/Box';
import { useAnimationFrame } from '../../ink/hooks/useAnimationFrame';
import { stringWidth } from '../../ink/string-width';
import { formatDuration, formatNumber } from '../../terminal-utils/format';
import { getTheme, type Theme } from '../../theme';
import { Byline } from '../design-system/Byline';
import { ThemedText as Text } from '../design-system/ThemedText';
import { useTheme } from '../design-system/ThemeProvider';
import { GlimmerMessage } from './GlimmerMessage';
import type { SpinnerMode } from './spinner-mode';
import { interpolateColor, parseRGB, toRGBColor } from './spinner-utils';
import { SpinnerGlyph } from './SpinnerGlyph';
import { useStalledAnimation } from './useStalledAnimation';

const SEP_WIDTH = stringWidth(' | ');
const THINKING_BARE_WIDTH = stringWidth('thinking');
const SHOW_TOKENS_AFTER_MS = 30_000;
const THINKING_DELAY_MS = 2800;
const THINKING_PULSE_MS = 1800;
const TOKEN_RESPONSE_MS = 220;

function trianglePulse(time: number, period: number): number {
  if (period <= 0) return 0;
  const phase = (((time % period) + period) % period) / period;
  return phase < 0.5 ? phase * 2 : 2 - phase * 2;
}

function easeToward(
  current: number,
  target: number,
  elapsedMs: number,
  responseMs: number,
): number {
  if (elapsedMs <= 0) return current;
  const amount = 1 - Math.exp(-elapsedMs / responseMs);
  return current + (target - current) * amount;
}

type SpinnerAnimationRowProps = {
  mode: SpinnerMode;
  reducedMotion: boolean;
  hasActiveTools: boolean;
  /** 原始响应长度（字符数）——供给动画 token 计数器。 */
  responseLengthRef: React.RefObject<number>;
  /** 最近一次请求的真实上传 token（输入 + 缓存读/写）；
   *  在首个用量事件到达前为 0。 */
  uploadTokensRef: React.RefObject<number>;
  /** 在轮次内保持稳定。 */
  message: string;
  messageColor: keyof Theme;
  shimmerColor: keyof Theme;
  loadingStartTimeRef: React.RefObject<number>;
  totalPausedMsRef: React.RefObject<number>;
  pauseStartTimeRef: React.RefObject<number | null>;
  spinnerSuffix?: string | null;
  verbose: boolean;
  columns: number;
  /** 推理流式传输时为 'thinking'；数字 = 结束后的持续时间（ms）。 */
  thinkingStatus: 'thinking' | number | null;
};

/**
 * 工作旋转指示器中按 50ms 动画的部分。它拥有 `useAnimationFrame(50)`
 * 以及所有由动画时钟派生的值（帧、微光、token 计数动画、已用时间、
 * 停滞强度、thinking 微闪）。
 */
export function SpinnerAnimationRow({
  mode,
  reducedMotion,
  hasActiveTools,
  responseLengthRef,
  uploadTokensRef,
  message,
  messageColor,
  shimmerColor,
  loadingStartTimeRef,
  totalPausedMsRef,
  pauseStartTimeRef,
  spinnerSuffix,
  verbose,
  columns,
  thinkingStatus,
}: SpinnerAnimationRowProps): React.ReactNode {
  const [viewportRef, time] = useAnimationFrame(reducedMotion ? null : 50);

  // === 已用时间（墙钟时间，每帧从 ref 派生） ===
  const now = Date.now();
  const elapsedTimeMs =
    pauseStartTimeRef.current !== null
      ? pauseStartTimeRef.current - loadingStartTimeRef.current - totalPausedMsRef.current
      : now - loadingStartTimeRef.current - totalPausedMsRef.current;

  // === 基于 `time` 的动画推导 ===
  const currentResponseLength = responseLengthRef.current;

  const { isStalled, stalledIntensity } = useStalledAnimation(
    time,
    currentResponseLength,
    hasActiveTools,
    reducedMotion,
  );
  const [themeName] = useTheme();
  const theme = getTheme(themeName);
  const frame = reducedMotion ? 0 : Math.floor(time / 140);
  const glimmerPeriod = mode === 'requesting' ? 1600 : 2200;
  const glimmerMessageWidth = useMemo(() => stringWidth(message), [message]);
  const glimmerTravel = glimmerMessageWidth + 8;
  const glimmerProgress = trianglePulse(time, glimmerPeriod);
  const leftToRight = mode === 'requesting';
  const glimmerIndex = reducedMotion
    ? -100
    : isStalled
      ? -100
      : leftToRight
        ? glimmerProgress * glimmerTravel - 4
        : (1 - glimmerProgress) * glimmerTravel - 4;
  const flashOpacity = reducedMotion ? 0 : mode === 'tool-use' ? trianglePulse(time, 720) : 0;

  // === Token 计数器动画（平滑递增，由 50ms 时钟驱动） ===
  const tokenCounterRef = useRef({ value: currentResponseLength, time });
  const tokenElapsed = Math.max(0, time - tokenCounterRef.current.time);
  tokenCounterRef.current.time = time;
  tokenCounterRef.current.value = reducedMotion
    ? currentResponseLength
    : easeToward(
        tokenCounterRef.current.value,
        currentResponseLength,
        tokenElapsed,
        TOKEN_RESPONSE_MS,
      );
  const displayedResponseLength = Math.round(tokenCounterRef.current.value);
  const leaderTokens = Math.round(displayedResponseLength / 4);
  const timerText = formatDuration(elapsedTimeMs);
  const timerWidth = stringWidth(timerText);

  const tokenCount = formatNumber(leaderTokens);
  const uploadTokens = uploadTokensRef.current;
  // 真实上传 token（上次请求的 input + cache）随同
  // 动画下载估计；两者都只标注一次以保持该行简短。
  const tokensLabel =
    uploadTokens > 0
      ? `^ ${formatNumber(uploadTokens)} | v ${tokenCount} tokens`
      : `v ${tokenCount} tokens`;
  const tokensWidth = stringWidth(tokensLabel);

  // === 思考文本（可能缩小以适应） ===
  let thinkingText =
    thinkingStatus === 'thinking'
      ? 'thinking'
      : typeof thinkingStatus === 'number'
        ? `thought for ${Math.max(1, Math.round(thinkingStatus / 1000))}s`
        : null;
  let thinkingWidthValue = thinkingText ? stringWidth(thinkingText) : 0;

  // === 渐进式宽度门控 ===
  const messageWidth = glimmerMessageWidth + 2;
  const sep = SEP_WIDTH;
  const wantsThinking = thinkingStatus !== null;
  const wantsTimerAndTokens = verbose || elapsedTimeMs > SHOW_TOKENS_AFTER_MS;
  const availableSpace = columns - messageWidth - 5;
  let showThinking = wantsThinking && availableSpace > thinkingWidthValue;
  if (!showThinking && wantsThinking && thinkingStatus === 'thinking') {
    if (availableSpace > THINKING_BARE_WIDTH) {
      thinkingText = 'thinking';
      thinkingWidthValue = THINKING_BARE_WIDTH;
      showThinking = true;
    }
  }
  const usedAfterThinking = showThinking ? thinkingWidthValue + sep : 0;
  const showTimer = wantsTimerAndTokens && availableSpace > usedAfterThinking + timerWidth;
  const usedAfterTimer = usedAfterThinking + (showTimer ? timerWidth + sep : 0);
  const showTokens =
    wantsTimerAndTokens &&
    (leaderTokens > 0 || uploadTokens > 0) &&
    availableSpace > usedAfterTimer + tokensWidth;
  const thinkingOnly =
    showThinking && thinkingStatus === 'thinking' && !spinnerSuffix && !showTimer && !showTokens;

  // === 思考微光颜色 ===
  const thinkingOpacity =
    time < THINKING_DELAY_MS ? 0 : trianglePulse(time - THINKING_DELAY_MS, THINKING_PULSE_MS);
  const thinkingBase = parseRGB(theme[messageColor]);
  const thinkingHighlight = parseRGB(theme[shimmerColor]);
  const thinkingShimmerColor =
    thinkingBase && thinkingHighlight
      ? toRGBColor(interpolateColor(thinkingBase, thinkingHighlight, thinkingOpacity))
      : shimmerColor;

  // === 构建状态部件 ===
  const parts = [
    ...(spinnerSuffix
      ? [
          <Text dimColor key="suffix">
            {spinnerSuffix}
          </Text>,
        ]
      : []),
    ...(showTimer
      ? [
          <Text dimColor key="elapsedTime">
            {timerText}
          </Text>,
        ]
      : []),
    ...(showTokens
      ? [
          <Box flexDirection="row" key="tokens">
            <SpinnerModeGlyph mode={mode} />
            <Text dimColor>{tokensLabel}</Text>
          </Box>,
        ]
      : []),
    ...(showThinking && thinkingText
      ? [
          thinkingStatus === 'thinking' && !reducedMotion ? (
            <Text key="thinking" color={thinkingShimmerColor}>
              {thinkingOnly ? `(${thinkingText})` : thinkingText}
            </Text>
          ) : (
            <Text dimColor key="thinking">
              {thinkingText}
            </Text>
          ),
        ]
      : []),
  ];

  const status =
    parts.length > 0 ? (
      thinkingOnly ? (
        <Byline>{parts}</Byline>
      ) : (
        <>
          <Text dimColor>(</Text>
          <Byline>{parts}</Byline>
          <Text dimColor>)</Text>
        </>
      )
    ) : null;

  return (
    <Box ref={viewportRef} flexDirection="row" flexWrap="wrap" marginTop={1} width="100%">
      <SpinnerGlyph
        frame={frame}
        messageColor={messageColor}
        stalledIntensity={stalledIntensity}
        reducedMotion={reducedMotion}
        time={time}
      />
      <GlimmerMessage
        message={message}
        mode={mode}
        messageColor={messageColor}
        glimmerIndex={glimmerIndex}
        flashOpacity={flashOpacity}
        shimmerColor={shimmerColor}
        stalledIntensity={stalledIntensity}
      />
      {status}
    </Box>
  );
}

function SpinnerModeGlyph({ mode }: { mode: SpinnerMode }): React.ReactNode {
  switch (mode) {
    case 'tool-input':
    case 'tool-use':
    case 'responding':
    case 'thinking':
      return (
        <Box width={2}>
          <Text dimColor>{figures.arrowDown}</Text>
        </Box>
      );
    case 'requesting':
      return (
        <Box width={2}>
          <Text dimColor>{figures.arrowUp}</Text>
        </Box>
      );
  }
}
