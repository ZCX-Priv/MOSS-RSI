// UI/TUI/src/hooks/useExternalVersion.ts
import React from 'react';

/**
 * 在 DEFAULT 通道订阅外部 store 的版本计数器。
 *
 * 对高频 store 刻意不使用 useSyncExternalStore：store 变化会强制 SYNCLANE
 * 重渲染（forceStoreRerender 硬编码 lane 2），而在流式输出期间该同步渲染
 * 会抢占/丢弃任何进行中的 DefaultLane 渲染。每次这样的同步提交结束时都
 * 还有 Default 工作待处理，React 的提交结束通道记账会把它计为没有重置的
 * 嵌套更新——连续 50 次脏提交就会由下一个调度的定时器抛出 error #185，
 * 杀死进程（beta.3 崩溃；与 PR #680 中 useRevealVersion 的机制相同，后者
 * 修复了其中显现 store 的那一半）。
 *
 * 手动订阅则改在通知回调中以 DEFAULT 通道派发 setState：唤醒合并进进行中
 * 的渲染，而不是抢占它，提交干净结束，计数器归零。
 *
 * store 的数据在渲染期间仍同步读取（调用方直接读取 store——行、状态等）；
 * 版本号只是渲染触发器，其值没有含义。对滞后一拍的版本是安全的：下次唤醒
 * 会重读最新数据，且版本计数器单调递增。这不是 useSyncExternalStore 的
 * 通用替代——用于版本计数器唤醒，且调用方在渲染期间反正会重读 store 的
 * 场景（与 useRevealVersion 中的撕裂分析一致）。
 *
 * @param subscribe - Store 的 subscribe(fn) → unsubscribe。
 * @param getVersion - 返回 store 的单调版本计数器。
 * @param enabled - 传 false 进入空闲（不订阅）。
 * @returns 版本号（仅作触发器；可能滞后一次唤醒）。
 */
export function useExternalVersion(
  subscribe: (listener: () => void) => () => void,
  getVersion: () => number,
  enabled: boolean = true,
): number {
  const [version, setVersion] = React.useState(getVersion);
  // 使用 latest-ref，而非 effect 依赖：调用方传入内联闭包（例如
  // `() => channel.version`），而每次渲染的新引用会重新运行
  // 每次渲染后的 effect——重新订阅并派发
  // 来自 passive effect 的 setVersion(getVersion())。在慢速机器上
  // （CI）每次重跑都可能在版本再次变化时落地，形成链式
  // 被动更新，直到 React 开发构建的嵌套更新检查抛出
  // "Maximum update depth exceeded"。每个启用的……恰好订阅一次
  // 窗口；监听器通过 ref 读取最新的 getter。
  const latest = React.useRef({ subscribe, getVersion });
  latest.current = { subscribe, getVersion };
  React.useEffect(() => {
    if (!enabled) return;
    // 追上首次渲染与此……之间的任何 store 变化
    // effect 的挂载 —— 仅订阅会错过它。
    setVersion(latest.current.getVersion());
    return latest.current.subscribe(() => setVersion(latest.current.getVersion()));
  }, [enabled]);
  return version;
}
