// src/core/boot-clock.ts
// 进程启动时钟：必须在 main.ts 的最早位置导入，用于测量静态 import / 动态 import /
// 内核初始化之前的真实耗时。startup-profiler 只从 kernel.start 开始计时，看不到
// CLI 与模块图求值阶段，导致 spawn→ready 的差值无法归因。
//
// 约束：模块求值阶段只做 performance.now() 与 Map 写入，不引入 IO；定时器 unref，
// 避免拖住 `moss version` 这类快速退出的命令。

const rawBootAt = Number(process.env.MOSS_BOOT_AT);
/** 进程启动的 epoch 毫秒（bin/moss.js 注入；缺失则回退 performance.timeOrigin） */
export const BOOT_AT =
  Number.isFinite(rawBootAt) && rawBootAt > 0
    ? Math.round(rawBootAt)
    : Math.round(performance.timeOrigin);

const bootPerfAt = performance.now();
const bootMarks = new Map<string, number>();
const LAG_SAMPLE_INTERVAL_MS = 25;
let lagTimer: ReturnType<typeof setTimeout> | null = null;
let lagExpectedAt = 0;
let maxBootLagMs = 0;

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

/** 记录一个启动阶段（相对 boot-clock 模块求值时刻的毫秒） */
export function markBoot(name: string): void {
  bootMarks.set(name, round1(performance.now() - bootPerfAt));
}

/** 当前相对 boot-clock 模块求值时刻的毫秒 */
export function bootElapsedMs(): number {
  return performance.now() - bootPerfAt;
}

/** 启动阶段的 mark 快照（只读副本） */
export function bootMarksSnapshot(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [k, v] of bootMarks) out[k] = v;
  return out;
}

/** 启动期最大事件循环延迟（毫秒） */
export function getBootMaxLagMs(): number {
  return round1(maxBootLagMs);
}

/**
 * 启动事件循环延迟采样：setTimeout 自调度而不是 setInterval。
 * Bun 下 setInterval 在事件循环被同步阻塞期间不会补触发，容易得到恒 0 的假数据；
 * setTimeout 链在阻塞结束后触发，now - expectedAt 能真实反映阻塞时长。
 */
export function startBootLagSampling(): void {
  if (lagTimer !== null) return;
  lagExpectedAt = performance.now() + LAG_SAMPLE_INTERVAL_MS;
  const tick = (): void => {
    lagTimer = null;
    const now = performance.now();
    const lag = now - lagExpectedAt;
    if (lag > maxBootLagMs) maxBootLagMs = lag;
    lagExpectedAt = now + LAG_SAMPLE_INTERVAL_MS;
    lagTimer = setTimeout(tick, LAG_SAMPLE_INTERVAL_MS);
    lagTimer.unref?.();
  };
  lagTimer = setTimeout(tick, LAG_SAMPLE_INTERVAL_MS);
  lagTimer.unref?.();
}

/** 停止启动期延迟采样（kernel.ready / 快速命令退出前） */
export function stopBootLagSampling(): void {
  if (lagTimer === null) return;
  clearTimeout(lagTimer);
  lagTimer = null;
}

// 模块求值即开始采样：覆盖 CLI 动态 import 与 kernel 静态模块图求值
markBoot('boot.moduleEval');
startBootLagSampling();
