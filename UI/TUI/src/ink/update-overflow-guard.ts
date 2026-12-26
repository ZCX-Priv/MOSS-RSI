// UI/TUI/src/ink/update-overflow-guard.ts
/**
 * React 嵌套更新溢出的自愈守卫——压缩版 React 错误 #185
 * （“Maximum update depth exceeded”）。
 *
 * 为何存在——该崩溃是棘轮累积，而非单个坏组件。react-reconciler 统计连续
 * 提交次数，每次提交都以同一 root 上更多待处理的 Sync/InputContinuous/Default
 * lane 更新结束（`nestedUpdateCount`）；一旦连续 50 次提交都未出现能排空
 * 队列的提交，下一次更新入队就会抛出 #185——由最先触发的定时器或 store
 * 通知抛出，这正是为什么堆栈会指向一个无辜的动画 tick，而真正振荡的组件
 * 完全是另一个（上游 fork 谱系反复遇到此问题：Divider 测量循环、
 * MessageList 流式测量级联，以及流式期间的重复布局测量）。
 *
 * 该抛出按约定是自愈的：`getRootForUpdatedFiber` 会在抛出*之前*将
 * `nestedUpdateCount` 重置为 0 并清除 `rootWithNestedUpdates`，因此仅吞掉
 * 这一类错误最多跳过一帧动画，而下一次提交从干净的计数器开始。这把
 * 杀死进程的崩溃变成一次丢弃的 tick，加上一条限流的诊断面包屑，指出暴露
 * 它的入队位置。
 *
 * 该守卫刻意不吞掉任何其他错误：未知错误原样重新抛出。
 */

import { appendCrashLog, serializeCrashDetail } from '../lib/crash-detail';
import { logError } from '../lib/log';

/** 用于识别嵌套更新溢出错误的消息片段。 */
const OVERFLOW_MARKERS = ['Minified React error #185', 'Maximum update depth'] as const;

/** 日志限流窗口（ms）：首次命中记日志，其余仅计数。 */
const LOG_WINDOW_MS = 10_000;

/** 断路器：同一来源在一个日志窗口内触发这么多次即为
 * 持续振荡，而非一次性问题 —— 仅做吸收会让进程
 * 活着，却在振荡自身的提交风暴中烧 CPU。触发该来源的
 * 淬火（暂停其定时器），使“存活”不会
 * 退化为“存活但非常卡顿”。 */
const TRIP_THRESHOLD = 5;
/** 首次抑制持续时间（毫秒）；每次连续触发翻倍，有上限。 */
const TRIP_BACKOFF_BASE_MS = 5_000;
const TRIP_BACKOFF_MAX_MS = 60_000;

/** 针对某个源的静默操作：将其通知通道暂停 `ms` 毫秒。 */
type OverflowQuench = (ms: number) => void;
const quenches = new Map<string, OverflowQuench>();

/** 每个来源的状态：日志窗口 + 断路器记账。 */
type SourceState = {
  windowStart: number;
  logged: boolean;
  count: number;
  trips: number;
  quenchUntil: number;
};
const sources = new Map<string, SourceState>();

/**
 * 为某个源注册断路器动作。当源跳闸
 * （持续振荡）时，quench 在退避窗口内暂停其通知通道
 * ——这是守卫在不杀死进程的情况下能做的
 * 最强自愈。没有 quench 的源（绝不能停滞的
 * 数据通道）只会得到升级的 ERROR 日志。
 */
export function registerOverflowQuench(source: string, quench: OverflowQuench): void {
  quenches.set(source, quench);
}

/**
 * 错误是否为嵌套更新溢出（#185）——通过消息判断，这是
 * 生产构建暴露的唯一信号。
 */
export function isNestedUpdateOverflow(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  return OVERFLOW_MARKERS.some((marker) => error.message.includes(marker));
}

/**
 * 吞掉嵌套更新溢出错误，并记录（限速，且每个窗口有
 * 累计计数）是哪个入队位置暴露了它。任何其他错误
 * 返回 false，以便调用方原样重新抛出。
 *
 * @param error - 从订阅者/入队通知中捕获的错误。
 * @param source - 命名入队位置的稳定标签（用于日志行）。
 * @returns 当错误是溢出且已被吸收时返回 true。
 */
export function swallowNestedUpdateOverflow(error: unknown, source: string): boolean {
  if (!isNestedUpdateOverflow(error)) return false;
  const now = Date.now();
  let state = sources.get(source);
  if (state === undefined || now - state.windowStart >= LOG_WINDOW_MS) {
    state = {
      windowStart: now,
      logged: false,
      count: 0,
      trips: state?.trips ?? 0,
      quenchUntil: state?.quenchUntil ?? 0,
    };
    sources.set(source, state);
  }
  state.count += 1;
  if (!state.logged) {
    state.logged = true;
    logError(
      new Error(
        `Recovered from React nested-update overflow (#185) at ${source} - ` +
          `dropped 1 update, counter reset by React. If this repeats, a ` +
          `component is oscillating state updates in a tight commit chain.`,
      ),
    );
  }
  // 断路器：持续振荡会不断重新填满 React 的
  // 吸收之间的计数器。仅吞掉会让进程保持
  // 存活，而振荡的提交风暴会烧掉 CPU（"活着但
  // 卡顿）。改为触发限流：暂停源的通道一段
  // 升级窗口，最多冻结动画，绝不冻结数据。
  if (state.count >= TRIP_THRESHOLD && now >= state.quenchUntil) {
    state.trips += 1;
    const ms = Math.min(TRIP_BACKOFF_BASE_MS * 2 ** (state.trips - 1), TRIP_BACKOFF_MAX_MS);
    state.quenchUntil = now + ms;
    state.count = 0;
    const quench = quenches.get(source);
    if (quench !== undefined) {
      quench(ms);
      logError(
        new Error(
          `Sustained rendering oscillation at ${source} (#185 x${TRIP_THRESHOLD} in ${LOG_WINDOW_MS / 1000}s) - ` +
            `its channel is PAUSED for ${ms / 1000}s to break the loop ` +
            `(trip #${state.trips}, backoff doubles; animations freeze, no data loss). ` +
            `This is a bug: please report the component involved.`,
        ),
      );
    } else {
      logError(
        new Error(
          `SUSTAINED rendering oscillation at ${source} (#185 x${TRIP_THRESHOLD} in ${LOG_WINDOW_MS / 1000}s, ` +
            `trip #${state.trips}) - no quench registered for this source, absorbing only. ` +
            `This is a bug: please report the component involved.`,
        ),
      );
    }
  }
  return true;
}

/**
 * 在应用溢出保护的情况下调用通知回调。回调自身非溢出类的错误会原样传播。
 *
 * @param source - 标明入队位置的稳定标签（用于日志行）。
 * @param onChange - 即将运行的订阅者回调。
 */
export function callWithUpdateOverflowGuard(source: string, onChange: () => void): void {
  try {
    onChange();
  } catch (error) {
    if (swallowNestedUpdateOverflow(error, source)) return;
    throw error;
  }
}

/**
 * 边界恢复记账：重新挂载整棵树远比吸收一次丢弃的更新
 * 更重，因此根边界每个窗口只能恢复
 * 有限次数的 #185。超过上限后，边界回退
 * 到原始崩溃退出——"alive" 不得退化为
 * 无限崩溃-重挂载循环并烧掉 CPU。
 */
const BOUNDARY_RECOVERY_WINDOW_MS = 60_000;
const BOUNDARY_RECOVERY_CAP = 3;
let boundaryRecoveries: number[] = [];

/**
 * 窗口内是否还允许一次根边界 #185 恢复
 * （允许时即记录该恢复）。`now` 可注入以便测试。
 */
export function shouldRecoverBoundaryOverflow(now: number = Date.now()): boolean {
  boundaryRecoveries = boundaryRecoveries.filter((at) => now - at < BOUNDARY_RECOVERY_WINDOW_MS);
  if (boundaryRecoveries.length >= BOUNDARY_RECOVERY_CAP) return false;
  boundaryRecoveries.push(now);
  return true;
}

/**
 * 一次性标记，表示下一次树挂载是边界恢复重挂载
 * （由根边界的恢复路径设置，由屏幕层消费：
 * 重挂载不是启动，因此仅启动时出现的界面 —— 引导覆盖层 ——
 * 必须保持关闭，用户会回到原先所在的对话中）。
 */
let boundaryRecoveryRemount = false;

/** 记录即将进行的挂载发生在一次溢出恢复之后。 */
export function noteBoundaryRecoveryRemount(): void {
  boundaryRecoveryRemount = true;
}

/** 消费恢复重挂载标记：每次恢复至多返回一次 true。 */
export function consumeBoundaryRecoveryRemount(): boolean {
  const value = boundaryRecoveryRemount;
  boundaryRecoveryRemount = false;
  return value;
}

/**
 * 进程级致命错误的来源，按报告给 sink 的形式。
 */
type ProcessGuardOrigin = 'uncaughtException' | 'unhandledRejection';

/**
 * 由进程所有者安装的致命错误接收器（MOSS 运行时，它将其路由到
 * TUI 唯一的退出通道）。返回 true 表示接收器
 * 接管了进程——它执行清理（恢复标记、
 * 终端恢复、`MOSS crashed: …`）并以非零状态退出。返回 false
 * 则将错误留给 Node 的默认崩溃处理，这样在没有注册接收器
 * 或组件树正在拆除时，仍能保持“大声失败、非零退出”。
 */
type ProcessGuardFatalSink = (error: unknown, origin: ProcessGuardOrigin) => boolean;
let fatalSink: ProcessGuardFatalSink | undefined;

/**
 * 安装进程所有者的致命错误处理程序。返回 true 表示接管
 * 该错误：处理程序记录/恢复，进程保持
 * 存活。只有当未注册 sink（或它返回 false）时，
 * 守卫才会落到自身的记录并继续路径——绝不崩溃退出，
 * 因为前台 TUI 死亡会关闭用户的终端窗口。
 */
export function setFatalErrorSink(sink: ProcessGuardFatalSink | null): void {
  fatalSink = sink ?? undefined;
}

/**
 * 溢出错误在进程级的兜底。上面的热点 guard 覆盖了
 * 已知的入队点（时钟 tick、揭示 tick、channel 发出、
 * 滚动/选区通知），但抛出会从下一个派发的定时器或
 * 微任务处浮现——任何尚未被 guard 覆盖的路径（脚本自己的
 * 喂入器、未来的定时器、插件的 store）仍会杀死进程。
 * 此处安装 uncaughtException/unhandledRejection 处理器，仅吸收
 * 该溢出错误类（同样的自愈契约：React
 * 在抛出前已重置计数器），其余一切交给
 * 已注册的致命错误接收器——若没有则原样重新抛出，以便
 * 进程仍以非零退出码大声失败，而不是在
 * 未知状态下继续运行。幂等；当宿主自行负责进程错误策略时
 * 可用 MOSS_TUI_NO_185_PROCESS_GUARD=1 退出此机制。
 */
let processGuardInstalled = false;
let lastProcessErrorMessage = '';
let lastProcessErrorAt = 0;
const processErrorAbsorbers = new Set<(error: unknown) => boolean>();
const absorbedByCaller = (error: unknown): boolean =>
  [...processErrorAbsorbers].some((absorb) => absorb(error));
export function installNestedUpdateOverflowProcessGuard(): void {
  if (processGuardInstalled) return;
  if (process.env.MOSS_TUI_NO_185_PROCESS_GUARD === '1') return;
  processGuardInstalled = true;
  const handleProcessError = (error: unknown, origin: ProcessGuardOrigin): void => {
    const source = origin === 'uncaughtException' ? 'process.uncaught' : 'process.rejection';
    if (swallowNestedUpdateOverflow(error, source)) return;
    if (absorbedByCaller(error)) return;
    if (fatalSink?.(error, origin) === true) return;
    // 没有 sink 接管：记录错误并保持 TUI 存活。
    // 从监听器重新抛出会使 Node 退出，关闭用户的
    // 终端窗口。MOSS_TUI_FAIL_FAST=1 恢复响亮失败退出。
    const now = Date.now();
    const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    if (message !== lastProcessErrorMessage || now - lastProcessErrorAt >= 1000) {
      lastProcessErrorMessage = message;
      lastProcessErrorAt = now;
      try {
        logError(error);
        appendCrashLog(serializeCrashDetail(error));
      } catch {
        // Diagnostics must never escalate into a second failure.
      }
    }
    if (process.env.MOSS_TUI_FAIL_FAST === '1') {
      throw error instanceof Error ? error : new Error(String(error));
    }
  };
  process.on('uncaughtException', (error) => handleProcessError(error, 'uncaughtException'));
  process.on('unhandledRejection', (error) => handleProcessError(error, 'unhandledRejection'));
}
