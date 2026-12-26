// UI/TUI/src/ink/flush-tick.ts
/**
 * 基于 Ink 的渲染器的单调终端刷新计数器。
 *
 * React 提交与终端写入是解耦的：`scheduleRender` 以延迟前缘将 `onRender`
 * 节流到帧预算，因此一次提交可能在布局到达终端之前就被同一任务内更晚的
 * 提交*取代*（`deferredRender` 中的 generation 守卫会丢弃过期的前缘帧）。
 * 把“已挂载”当作“已绘制”的组件（主屏幕回滚缓冲区不保留窗口跳过行的副本）
 * 随后会丢失内容：该行在写入任何一个字节之前就卸载了。
 *
 * `noteTerminalFlush()` 每完成一次 `writeDiffToTerminal` 递增一次；
 * 消费者比较 tick 来判断其提交的布局是否真的已刷新
 * （issue #574：在快机器上冷启动历史消失，正是因为 120ms 挂钟保持
 * 在首次提交约 190ms 的冷缓存 yoga 期间过期，而任何刷新尚未运行）。
 */

/** 刷新计数器 —— 见模块注释。 */
let flushTick = 0;

/** 记录一次完成的终端帧写入。在 writeDiffToTerminal 之后
 *  由 ink 的 onRender 调用；绕过 ink 直接写入帧的
 *  测试夹具可手动调用它，使消费者保持同步。 */
export function noteTerminalFlush(): void {
  flushTick++;
}

/** 在入队本帧的写入之前，先捕获该帧的呈现等待者。
 * 后续提交无法认领更早入队帧的完成状态。 */
export function takeTerminalFlushWaiters(
  stdout: NodeJS.WriteStream,
): ((error?: Error | null) => void) | undefined {
  const pending = flushWaiters.get(stdout);
  if (pending === undefined || pending.size === 0) return undefined;
  flushWaiters.delete(stdout);
  return (error) => {
    if (error !== undefined && error !== null) return;
    for (const notify of pending) notify();
  };
}

// 限定在渲染器的输出范围内：另一个应用的帧无法确认此
// 应用的内容。等待者只会被一次完成的终端写入消费。
const flushWaiters = new WeakMap<NodeJS.WriteStream, Set<() => void>>();

/** 当前刷新刻度。使用方在放宽状态时捕获它，
 *  仅在刻度前进（此后已刷新一帧）后才再次收紧。 */
export function getTerminalFlushTick(): number {
  return flushTick;
}
