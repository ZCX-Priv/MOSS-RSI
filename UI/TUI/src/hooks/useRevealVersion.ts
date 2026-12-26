// UI/TUI/src/hooks/useRevealVersion.ts
import React from 'react';

import { getRevealVersion, subscribeReveal } from '../components/smooth-reveal';

/**
 * 作为 React hook 的揭示帧唤醒——每个推进的约 30fps 调度器 tick 递增一次，
 * 使消费者重新执行其渲染阶段的游标读取
 * （{@link revealTextOf}/{@link revealLinesOf}），并通过 MemoRow 属性管道
 * 送入新的切片。返回的数字仅是渲染触发器；其值没有含义。
 *
 * 刻意不使用 useSyncExternalStore：store 变化会强制一次 SYNCLANE
 * 重渲染（forceStoreRerender 硬编码 lane 2），而在 30fps 下该同步
 * 渲染会抢占/丢弃正在进行的任何 DefaultLane 流式渲染。每次这样的同步提交
 * 随后都以仍有待处理 Default 工作结束，React 的提交结束 lane 核算将其计为
 * 嵌套更新——连续 50 次脏提交就会从下一个派发的定时器抛出错误 #185，
 * 杀死进程（beta.3 崩溃）。手动订阅则在 tick 回调中以 DEFAULT lane 派发
 * setState（无当前事件 → resolveEventPriority → DefaultEventPriority）：
 * 唤醒合并进进行中的渲染，而不是抢占它，因此 tick 在每个窗口内折叠为一次
 * 渲染，提交干净结束。
 */
export function useRevealVersion(enabled: boolean = true): number {
  const [version, setVersion] = React.useState(getRevealVersion);
  React.useEffect(() => {
    if (!enabled) return;
    // 补上首次渲染与此……之间触发的任何 tick
    // effect 的挂载 —— 仅订阅会错过它。
    setVersion(getRevealVersion());
    return subscribeReveal(() => setVersion(getRevealVersion()));
  }, [enabled]);
  return version;
}
