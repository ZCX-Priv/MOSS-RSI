// UI/TUI/src/ink/terminal-focus-state.ts
/**
 * 终端焦点状态，由 DECSET 1004 焦点事件驱动。'unknown' 是
 * 不支持焦点报告的终端的默认值；消费者
 * 将 'unknown' 与 'focused' 同等对待（不节流）。
 */
export type TerminalFocusState = 'focused' | 'blurred' | 'unknown';

let focusState: TerminalFocusState = 'unknown';
const resolvers: Set<() => void> = new Set();
const subscribers: Set<() => void> = new Set();

/**
 * 记录终端焦点变化并同步通知订阅者。
 * 失焦还会解除等待中的焦点等待者。
 * @param v - 终端获得焦点时为 true，失焦时为 false。
 */
export function setTerminalFocused(v: boolean): void {
  focusState = v ? 'focused' : 'blurred';
  // 通知 useSyncExternalStore 订阅者
  for (const cb of subscribers) {
    cb();
  }
  if (!v) {
    for (const resolve of resolvers) {
      resolve();
    }
    resolvers.clear();
  }
}

/**
 * 终端当前是否被视为聚焦。'unknown' 视为聚焦，
 * 因此没有焦点报告的终端绝不会显示为失焦。
 * @returns 除非已知终端失焦，否则为 true。
 */
export function getTerminalFocused(): boolean {
  return focusState !== 'blurred';
}

/**
 * 当前终端焦点状态（'focused' | 'blurred' | 'unknown'）。
 * @returns 当前焦点状态。
 */
export function getTerminalFocusState(): TerminalFocusState {
  return focusState;
}

/**
 * 订阅焦点变化通知，用于 useSyncExternalStore。
 * @param cb - 每次焦点变化时同步调用的回调。
 * @returns 取消订阅该回调的函数。
 */
export function subscribeTerminalFocus(cb: () => void): () => void {
  subscribers.add(cb);
  return () => {
    subscribers.delete(cb);
  };
}
