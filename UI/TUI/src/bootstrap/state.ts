// UI/TUI/src/bootstrap/state.ts
// 启动期全局状态：MOSS 版记录 entry/handoff 阶段；MOSS 只保留最小可用的
// 进程标识与交互时间戳（滚动/idle 判定仍需要）。
interface BootState {
  /** 启动时间（ms）。 */
  readonly startedAt: number;
  /** 是否已请求退出。 */
  exiting: boolean;
}

let lastInteractionTime = Date.now();

/** 记录一次用户交互（按键/滚轮/点击）。 */
export function updateLastInteractionTime(at: number = Date.now()): void {
  lastInteractionTime = at;
}

/** 记录滚动活动（与交互时间同源）。 */
export function markScrollActivity(at: number = Date.now()): void {
  lastInteractionTime = at;
}

/** 取最近交互时间并清零（帧调度用）。 */
export function flushInteractionTime(): number {
  const value = lastInteractionTime;
  lastInteractionTime = 0;
  return value;
}
