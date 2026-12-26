// UI/TUI/src/ink/components/ClockContext.tsx
import React, { createContext, useEffect, useState } from 'react';

import { FRAME_INTERVAL_MS } from '../constants';
import { noteFrameCause } from '../geometry-trace';
import { useTerminalFocus } from '../hooks/useTerminalFocus';
import { callWithUpdateOverflowGuard, registerOverflowQuench } from '../update-overflow-guard';
type Clock = {
  subscribe: (onChange: () => void, keepAlive: boolean) => () => void;
  now: () => number;
  setTickInterval: (ms: number) => void;
  /**
   * 将时钟暂停 `ms`（熔断器淬熄，参见
   * update-overflow-guard）。动画在该时间窗内冻结；不会丢失
   * 数据——消费者在恢复后的下一个 tick 重新读取最新值。
   */
  suspend: (ms: number) => void;
};
function createClock(tickIntervalMs: number): Clock {
  const subscribers = new Map<() => void, boolean>();
  let interval: ReturnType<typeof setInterval> | null = null;
  let currentTickIntervalMs = tickIntervalMs;
  let startTime = 0;
  // 当前 tick 时间的快照，确保同一
  // tick 看到相同的值（保持动画同步）
  let tickTime = 0;
  function tick(): void {
    tickTime = Date.now() - startTime;
    noteFrameCause('animation');
    for (const onChange of subscribers.keys()) {
      // #185 自愈：抛出的溢出会重置 React 的嵌套更新
      // 计数器，因此在这里吸收它最多丢弃一帧动画。
      callWithUpdateOverflowGuard('clock.tick', onChange);
    }
  }
  function updateInterval(): void {
    const anyKeepAlive = [...subscribers.values()].some(Boolean);
    if (anyKeepAlive) {
      if (interval) {
        clearInterval(interval);
        interval = null;
      }
      if (startTime === 0) {
        startTime = Date.now();
      }
      interval = setInterval(tick, currentTickIntervalMs);
    } else if (interval) {
      clearInterval(interval);
      interval = null;
    }
  }
  function suspendFor(ms: number): void {
    if (interval) {
      clearInterval(interval);
      interval = null;
    }
    // 在退避窗口后恢复。unref：暂停的时钟绝不能
    // 自身保持进程打开。
    const resume = setTimeout(() => {
      updateInterval();
    }, ms);
    resume.unref?.();
  }
  const clock: Clock = {
    subscribe(onChange, keepAlive) {
      subscribers.set(onChange, keepAlive);
      updateInterval();
      return () => {
        subscribers.delete(onChange);
        updateInterval();
      };
    },
    now() {
      if (startTime === 0) {
        startTime = Date.now();
      }
      // 当时钟间隔运行时，返回同步的 tickTime
      // 使同一 tick 内的所有订阅者看到相同的值。
      // 暂停时（无 keepAlive 订阅者），返回实时时间以避免
      // 返回暂停前最后一次 tick 的过期 tickTime。
      if (interval && tickTime) {
        return tickTime;
      }
      return Date.now() - startTime;
    },
    setTickInterval(ms) {
      if (ms === currentTickIntervalMs) return;
      currentTickIntervalMs = ms;
      updateInterval();
    },
    suspend: suspendFor,
  };
  // 断路器淬灭：此 tick 下持续的 #185 振荡
  // 暂停共享时钟，而不是被永远吸收（那样会
  // 让进程存活，却因振荡的 commit 持续消耗 CPU）。
  registerOverflowQuench('clock.tick', (ms) => clock.suspend(ms));
  return clock;
}
export const ClockContext = createContext<Clock | null>(null);
const BLURRED_TICK_INTERVAL_MS = FRAME_INTERVAL_MS * 2;

/** 稳定的时钟归属；焦点只改变其调度间隔。 */
export function ClockProvider({ children }: React.PropsWithChildren) {
  const [clock] = useState(() => createClock(FRAME_INTERVAL_MS));
  const focused = useTerminalFocus();
  useEffect(() => {
    clock.setTickInterval(focused ? FRAME_INTERVAL_MS : BLURRED_TICK_INTERVAL_MS);
  }, [clock, focused]);
  return <ClockContext.Provider value={clock}>{children}</ClockContext.Provider>;
}
