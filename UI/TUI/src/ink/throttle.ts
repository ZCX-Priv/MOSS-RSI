// UI/TUI/src/ink/throttle.ts
/**
 * 用于 Ink 帧调度器的最小化 leading+trailing 节流器，支持取消。
 *
 * 替代 `lodash-es/throttle`（启动时会拉入 43+ 个模块），同时保留
 * `{ leading: true, trailing: true }` + `.cancel()` 语义。冷却计时器
 * 会在 leading 和 trailing 边缘调用 `fn` 之前启动，因此重入
 * 调用（位于 trailing 回调内部）会合并到下一个窗口，而不是触发
 * 立即的第二个 leading 帧。
 */
type ThrottledCallback = (() => void) & {
  cancel: () => void;
};

export function createLeadingTrailingThrottle(fn: () => void, waitMs: number): ThrottledCallback {
  let timer: ReturnType<typeof setTimeout> | null = null;
  let trailingPending = false;
  let lastInvokeTime: number | undefined;

  const onTimer = (): void => {
    if (lastInvokeTime !== undefined) {
      const elapsed = Date.now() - lastInvokeTime;
      if (elapsed >= 0 && elapsed < waitMs) {
        timer = setTimeout(onTimer, waitMs - elapsed);
        return;
      }
    }
    if (trailingPending) {
      trailingPending = false;
      lastInvokeTime = Date.now();
      timer = setTimeout(onTimer, waitMs);
      fn();
      return;
    }
    timer = null;
  };

  const throttled = (): void => {
    const now = Date.now();
    const ready =
      lastInvokeTime === undefined || now - lastInvokeTime >= waitMs || now < lastInvokeTime;
    if (timer === null || ready) {
      if (timer !== null) {
        clearTimeout(timer);
        timer = null;
      }
      trailingPending = false;
      lastInvokeTime = now;
      timer = setTimeout(onTimer, waitMs);
      fn();
      return;
    }
    trailingPending = true;
  };

  throttled.cancel = (): void => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    trailingPending = false;
    lastInvokeTime = undefined;
  };

  return throttled;
}
