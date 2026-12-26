// UI/TUI/src/components/WorkingSpinner.tsx
import React, { useEffect, useRef, useState } from 'react';

import { tOr } from '../i18n';
import { useTerminalSize } from '../ink/hooks/useTerminalSize';
import { Box } from '../ui';
import type { SpinnerMode } from './spinner/spinner-mode';
import { SpinnerAnimationRow } from './spinner/SpinnerAnimationRow';

function pickVerb(pool: readonly string[] | undefined): string {
  if (pool === undefined || pool.length === 0) return 'Working';
  return pool[Math.floor(Math.random() * pool.length)] ?? 'Working';
}

/**
 * 哪些动词适合哪个 spinner 阶段：工作行的文案跟随
 * 回合的阶段（waiting → thinking → tools → responding），而不是整个回合
 * 用同一个随机词 —— 阶段变化时从其池中重新挑选。
 * 词语是现有的 SPINNER_VERBS（已有 i18n 覆盖），只是分桶使用。
 */
const VERBS_BY_MODE: Record<SpinnerMode, readonly string[]> = {
  requesting: ['Connecting', 'Preparing', 'Considering'],
  thinking: ['Thinking', 'Reasoning', 'Considering', 'Planning'],
  responding: ['Working', 'Responding', 'Building', 'Summarizing', 'Resolving', 'Testing'],
  'tool-use': ['Analyzing', 'Reading', 'Searching', 'Reviewing', 'Checking', 'Exploring'],
  'tool-input': ['Working', 'Responding'],
};

/**
 * 回合进行中显示在转录和提示输入之间的
 * 工作 spinner 块。通道提供模式、token 计数
 * 和思考状态，而此组件拥有紧凑呈现。
 *
 * 每个阶段（每次模式变化）随机选择一个动词，使文案跟踪
 * 回合实际正在做什么。
 */
export function WorkingSpinner({
  mode,
  hasActiveTools,
  responseLengthRef,
  uploadTokensRef,
  loadingStartTimeRef,
  totalPausedMsRef,
  pauseStartTimeRef,
  thinkingStatus,
  suffix,
}: {
  mode: SpinnerMode;
  hasActiveTools: boolean;
  responseLengthRef: React.RefObject<number>;
  /** 最近一次请求的真实上传 token 数；首个用量事件前为 0。 */
  uploadTokensRef: React.RefObject<number>;
  loadingStartTimeRef: React.RefObject<number>;
  totalPausedMsRef: React.RefObject<number>;
  pauseStartTimeRef: React.RefObject<number | null>;
  thinkingStatus: 'thinking' | number | null;
  /** 在计时器/token 计数器之前显示的额外前置字段
   *  （例如自动压缩徽章）；普通回合省略。 */
  suffix?: string;
}): React.ReactNode {
  const { columns } = useTerminalSize();

  // 从当前阶段的词池中随机选一个动词；阶段变化时
  // 重新选择（副本镜像该轮次的阶段）。
  const [randomVerb, setRandomVerb] = useState(() => pickVerb(VERBS_BY_MODE[mode]));
  useEffect(() => {
    setRandomVerb(pickVerb(VERBS_BY_MODE[mode]));
  }, [mode]);
  const message = `${tOr(`spinner-verb-${randomVerb.toLowerCase()}`, randomVerb)}...`;

  return (
    <Box flexDirection="column" width="100%" alignItems="flex-start">
      <SpinnerAnimationRow
        mode={mode}
        reducedMotion={false}
        hasActiveTools={hasActiveTools}
        responseLengthRef={responseLengthRef}
        uploadTokensRef={uploadTokensRef}
        message={message}
        messageColor="accent"
        shimmerColor="accentShimmer"
        loadingStartTimeRef={loadingStartTimeRef}
        totalPausedMsRef={totalPausedMsRef}
        pauseStartTimeRef={pauseStartTimeRef}
        spinnerSuffix={suffix === undefined ? null : suffix}
        verbose
        columns={columns}
        thinkingStatus={thinkingStatus}
      />
    </Box>
  );
}

/**
 * 跟踪思考状态：模型正在流式输出推理时为 'thinking'，
 * 随后为以 ms 计的持续时间，最少显示 2s（避免 UI 抖动）。
 */
export function useThinkingStatus(isThinking: boolean): 'thinking' | number | null {
  const [thinkingStatus, setThinkingStatus] = useState<'thinking' | number | null>(null);
  const thinkingStartRef = useRef<number | null>(null);

  useEffect(() => {
    let showDurationTimer: ReturnType<typeof setTimeout> | null = null;
    let clearStatusTimer: ReturnType<typeof setTimeout> | null = null;

    if (isThinking) {
      // 开始思考
      if (thinkingStartRef.current === null) {
        thinkingStartRef.current = Date.now();
        setThinkingStatus('thinking');
      }
    } else if (thinkingStartRef.current !== null) {
      // 思考已停止——计算持续时间并确保最少显示 2s
      const duration = Date.now() - thinkingStartRef.current;
      const elapsed = Date.now() - thinkingStartRef.current;
      const remainingThinkingTime = Math.max(0, 2000 - elapsed);

      thinkingStartRef.current = null;

      // 若经过时间 < 2s，剩余时间显示“thinking...”，之后显示时长
      const showDuration = (): void => {
        setThinkingStatus(duration);
        // 2 秒后清除
        clearStatusTimer = setTimeout(() => setThinkingStatus(null), 2000);
      };

      if (remainingThinkingTime > 0) {
        showDurationTimer = setTimeout(showDuration, remainingThinkingTime);
      } else {
        showDuration();
      }
    }

    return () => {
      if (showDurationTimer) clearTimeout(showDurationTimer);
      if (clearStatusTimer) clearTimeout(clearStatusTimer);
    };
  }, [isThinking]);

  return thinkingStatus;
}
