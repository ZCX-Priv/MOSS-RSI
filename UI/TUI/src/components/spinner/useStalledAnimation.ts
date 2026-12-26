// UI/TUI/src/components/spinner/useStalledAnimation.ts
import { useRef } from 'react';

const QUIET_PERIOD_MS = 3000;
const COLOR_RAMP_MS = 2000;
const SMOOTHING_MS = 180;

type StallState = {
  isStalled: boolean;
  intensity: number;
};

function clamp(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** 从输出经过时间和工具活动推导目标停滞状态。 */
function getStallState(timeSinceOutput: number, hasActiveTools = false): StallState {
  if (hasActiveTools) return { isStalled: false, intensity: 0 };
  const quietFor = Math.max(0, timeSinceOutput);
  const isStalled = quietFor > QUIET_PERIOD_MS;
  const intensity = isStalled ? clamp((quietFor - QUIET_PERIOD_MS) / COLOR_RAMP_MS) : 0;
  return { isStalled, intensity };
}

/**
 * 根据父级的动画时钟跟踪输出静默。目标颜色
 * 在渐变区间内线性变化，而显示值以基于时间的响应
 * 缓动趋近它，即使某一帧延迟也保持稳定。
 */
export function useStalledAnimation(
  time: number,
  currentResponseLength: number,
  hasActiveTools = false,
  reducedMotion = false,
): {
  isStalled: boolean;
  stalledIntensity: number;
} {
  const lastOutputTime = useRef(time);
  const lastResponseLength = useRef(currentResponseLength);
  const mountedAt = useRef(time);
  const displayedIntensity = useRef(0);
  const previousTime = useRef(time);

  if (currentResponseLength > lastResponseLength.current) {
    lastResponseLength.current = currentResponseLength;
    lastOutputTime.current = time;
  }

  const timeSinceOutput =
    currentResponseLength > 0 ? time - lastOutputTime.current : time - mountedAt.current;
  const state = getStallState(timeSinceOutput, hasActiveTools);
  const delta = Math.max(0, time - previousTime.current);
  previousTime.current = time;

  if (reducedMotion || delta === 0) {
    displayedIntensity.current = state.intensity;
  } else {
    const response = 1 - Math.exp(-delta / SMOOTHING_MS);
    displayedIntensity.current += (state.intensity - displayedIntensity.current) * response;
  }

  return {
    isStalled: state.isStalled,
    stalledIntensity: displayedIntensity.current,
  };
}
