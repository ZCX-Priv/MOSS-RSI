// UI/TUI/src/hooks/useBlink.ts
import type { DOMElement } from '../ink/dom';
import { useAnimationFrame } from '../ink/hooks/useAnimationFrame';
import { useTerminalFocus } from '../ink/hooks/useTerminalFocus';

const BLINK_INTERVAL_MS = 600;

/**
 * 同步闪烁动画的 Hook，离屏时暂停。
 *
 * @param enabled - 闪烁是否启用
 * @param intervalMs - 闪烁周期长度（毫秒），默认 600。
 * @returns [ref, isVisible] - 要附加到元素上的 ref；闪烁周期内可见时为 true
 */
export function useBlink(
  enabled: boolean,
  intervalMs: number = BLINK_INTERVAL_MS,
): [ref: (element: DOMElement | null) => void, isVisible: boolean] {
  const focused = useTerminalFocus();
  const [ref, time] = useAnimationFrame(enabled && focused ? intervalMs : null);

  if (!enabled || !focused) return [ref, true];

  // 由时间推导闪烁状态——所有实例看到同一时间，因此它们同步
  const isVisible = Math.floor(time / intervalMs) % 2 === 0;
  return [ref, isVisible];
}
