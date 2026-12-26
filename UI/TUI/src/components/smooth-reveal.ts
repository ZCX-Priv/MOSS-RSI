// UI/TUI/src/components/smooth-reveal.ts
/**
 * 平滑流式显现——将“提供方已交付的文本”与“屏幕正在显示的文本”解耦。
 * 共享的约 30fps 调度器以自适应追赶步长
 * 推进每个显现游标，使突发交付的文本（慢速提供方一次性倾泻大批量，或
 * 非流式响应整体到达）以短暂均匀的流动绘制，而非一次刺眼的跳变；而真正
 * 流式的文本无论分块时序如何都会被重新配速为稳定节奏。
 *
 * 步长计算（每帧）：`max(MIN_STEP, ceil(backlog / CATCHUP_FRAMES))`——
 * 对积压做指数衰减（每帧移除尚未显现部分的约 1/8）：大批量突发在几帧内
 * 落下前四分之三，剩余部分逐渐收窄，MIN_STEP
 * 下限让尾部变为稳定的线性爬行，从而显现总能完成。约 2000 字符的一次性
 * 交付大约 1.5s 完整绘出；真正的流式文本（积压很小）以稳定的每帧速率
 * 推进。显现永远不会跑在已到达内容之前。
 *
 * 架构——模块级游标，而非组件状态。MOSS 的转录虚拟化以 MemoRow 的
 * prop 变化（扁平化原语）为输入，并在每次 MessageList 提交后重新测量
 * 已挂载的行；若显现状态放在子组件状态里，它会在不触碰这些 prop 的情况下
 * 改变行高，而 memo/签名/高度测量链永远不会察觉（缓存高度过期 → 空白带）。
 * 因此游标放在这里、以行身份为键，读发生在渲染期间（它们喂给流式路径已在
 * 使用的同一个扁平 `text` prop），写发生在两处：调度器 tick（递增一个
 * MessageList 通过 useSyncExternalStore 订阅的版本号）；以及某行首次历史
 * 读取（注册一个已追平的游标，见 RevealReadOptions.active，使该行后续的
 * 实时延续不会重新启动它）。因此一次显现搭载的更新管线与到达的分块完全
 * 相同：prop 变化 → memo 未命中 → 重新渲染 → 提交后测量。渲染阶段读取是
 * 幂等的且可安全重跑（被丢弃的并发渲染最坏只是创建一个很快被 tick 退役的
 * 游标）。
 *
 * 单位模型：显现位置是 UTF-16 码元（中文文本每字符一个单位）。代理对永不
 * 拆分（见 {@link safeSliceEnd}）；长于代理对的字素簇（emoji ZWJ 链）在
 * 显现中途可能短暂显示不完整的簇——瞬态帧在 33ms 内重绘，且稳定后的渲染
 * 始终是完整文本。
 */
import { registerOverflowQuench, swallowNestedUpdateOverflow } from '../ink/update-overflow-guard';

/** 显现 tick 节奏——约 30fps。 */
const REVEAL_FRAME_MS = 1000 / 30;
/** 仍有工作时每 tick 前进的最小单位数（代码单元或行）。 */
const REVEAL_MIN_STEP = 3;
/** 追赶上限：显示过程在此帧数内消化任何积压。 */
const REVEAL_CATCHUP_FRAMES = 8;

/** 积压内容的自适应每帧步长（为测试导出）。 */
function revealStep(backlog: number): number {
  return Math.max(REVEAL_MIN_STEP, Math.ceil(Math.max(0, backlog) / REVEAL_CATCHUP_FRAMES));
}

/**
 * 切片边界守卫：绝不拆分代理对。当边界落在
 * 高代理项与低代理项之间时，若低半部分已到达则取完整一对，
 * 否则后退一个单位 —— 一帧少显示一个字符
 * 总好过把孤立代理项送入 markdown 渲染。
 */
function safeSliceEnd(text: string, end: number): number {
  if (end <= 0) return 0;
  if (end >= text.length) return text.length;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) {
    return end + 1 < text.length ? end + 1 : end - 1;
  }
  return end;
}

// ---------------------------------------------------------------------------
// 光标表
// ---------------------------------------------------------------------------

/** 文本游标：`text` 同时作为替换检查的追加基准。 */
type TextCursor = { text: string; revealed: number };
/** 数值光标（工具卡片正文行数）。 */
type CountCursor = { total: number; revealed: number };

/** 一行可以绘制其主文本/主体以及单独的 split-diff 主体。 */
export type RevealKey = { readonly scope: string | undefined };
type RevealPart = 'body' | 'split';

type RevealMemory = {
  readonly rows: WeakMap<object, Partial<Record<RevealPart, RevealKey>>>;
  readonly completed: WeakSet<RevealKey>;
};

const scopes = new Map<string | undefined, RevealMemory>();
const textCursors = new Map<RevealKey, TextCursor>();
const countCursors = new Map<RevealKey, CountCursor>();
// 历史记录只需要已绘制的前缀，直到下一个真正的显示 tick。
// 替换此映射会释放折叠文本，即使其行仍隐藏。
// 外层弱键还允许已卸载的根丢弃其当前批次。
let history: WeakMap<RevealMemory, WeakMap<RevealKey, TextCursor>> | undefined;

function memory(scope: string | undefined): RevealMemory {
  let state = scopes.get(scope);
  if (state === undefined) {
    state = { rows: new WeakMap(), completed: new WeakSet() };
    scopes.set(scope, state);
  }
  return state;
}

function markRevealCompleted(key: RevealKey): void {
  const state = memory(key.scope);
  history?.get(state)?.delete(key);
  state.completed.add(key);
}

// ---------------------------------------------------------------------------
// 调度器 + 版本存储（兼容 useSyncExternalStore）
// ---------------------------------------------------------------------------

let revealTimer: ReturnType<typeof setInterval> | undefined = undefined;
let revealVersionValue = 0;
const revealListeners = new Set<() => void>();

function ensureRevealTimer(): void {
  if (revealTimer === undefined) {
    revealTimer = setInterval(revealTick, REVEAL_FRAME_MS);
    revealTimer.unref?.();
  }
}

function stopRevealTimerIfIdle(): void {
  if (textCursors.size === 0 && countCursors.size === 0 && revealTimer !== undefined) {
    clearInterval(revealTimer);
    revealTimer = undefined;
  }
}

// 熔断器淬灭：在……浮现的持续 #185 振荡
// 揭示 tick 会在退避窗口内暂停此调度器（游标冻结
// 原地；恢复定时器——或之后读取活跃游标的渲染——
// 重新启动它）。永久吸收会让进程保持存活但卡顿。
registerOverflowQuench('reveal.tick', (ms) => {
  if (revealTimer !== undefined) {
    clearInterval(revealTimer);
    revealTimer = undefined;
    const resume = setTimeout(() => {
      if (revealTimer === undefined && (textCursors.size > 0 || countCursors.size > 0)) {
        ensureRevealTimer();
      }
    }, ms);
    resume.unref?.();
  }
});

function revealTick(): void {
  history = undefined;
  let advanced = false;
  for (const [key, cursor] of textCursors) {
    const total = cursor.text.length;
    if (cursor.revealed >= total) {
      textCursors.delete(key);
      markRevealCompleted(key);
      continue;
    }
    cursor.revealed = Math.min(total, cursor.revealed + revealStep(total - cursor.revealed));
    advanced = true;
  }
  for (const [key, cursor] of countCursors) {
    if (cursor.revealed >= cursor.total) {
      countCursors.delete(key);
      markRevealCompleted(key);
      continue;
    }
    cursor.revealed = Math.min(
      cursor.total,
      cursor.revealed + revealStep(cursor.total - cursor.revealed),
    );
    advanced = true;
  }
  if (advanced) {
    revealVersionValue += 1;
    // #185 自愈：forceStoreRerender 入队可能使溢出浮现
    // 于此；React 在抛出时重置计数器，因此吸收并丢弃该 tick。
    for (const listener of [...revealListeners]) {
      try {
        listener();
      } catch (error) {
        if (!swallowNestedUpdateOverflow(error, 'reveal.tick')) throw error;
      }
    }
  } else {
    stopRevealTimerIfIdle();
  }
}

/** 订阅显现帧唤醒（MessageList + 工具卡片）。 */
export function subscribeReveal(listener: () => void): () => void {
  revealListeners.add(listener);
  return () => {
    revealListeners.delete(listener);
  };
}

/** 供 useSyncExternalStore 使用的快照；每次推进 tick 时递增一次。 */
export function getRevealVersion(): number {
  return revealVersionValue;
}

/** 强制完成（并遗忘）游标：展开卡片、替换视图等。 */
export function snapReveal(key: RevealKey): void {
  if (
    textCursors.delete(key) ||
    countCursors.delete(key) ||
    history?.get(memory(key.scope))?.has(key)
  )
    markRevealCompleted(key);
}

/** 清理或禁用动画可能回收一个光标，而从未
 * 为始终完整绘制的行创建过键。 */
export function findRevealKey(
  scope: string | undefined,
  row: object,
  part: RevealPart = 'body',
): RevealKey | undefined {
  return scopes.get(scope)?.rows.get(row)?.[part];
}

/** 完成状态跨不可变快照和重新挂载跟随同一行。
 * 每个作用域仅弱引用行。兄弟根和不同工具
 * 界面渲染同一行时拥有独立的键。
 */
export function scopeRevealKey(
  scope: string | undefined,
  row: object,
  part: RevealPart = 'body',
): RevealKey {
  const rows = memory(scope).rows;
  let keys = rows.get(row);
  if (keys === undefined) {
    keys = {};
    rows.set(row, keys);
  }
  return (keys[part] ??= { scope });
}

/** 释放已退役的 root/binding 并停止其任何活动工作。 */
export function resetRevealSession(scope: string): void {
  scopes.delete(scope);
  for (const key of textCursors.keys()) {
    if (key.scope === scope) textCursors.delete(key);
  }
  for (const key of countCursors.keys()) {
    if (key.scope === scope) countCursors.delete(key);
  }
  stopRevealTimerIfIdle();
}

// ---------------------------------------------------------------------------
// 渲染阶段读取
// ---------------------------------------------------------------------------

type RevealReadOptions = {
  /** 总开关（设置项 `moss-tui.smoothStreaming`）；false = 显示全文。 */
  enabled: boolean;
  /**
   * 此内容是否“刚刚”到达（实时流式行、刚刚定稿的行、
   * 实时创建的工具卡片）。首次 active=true 的读取会在零处创建
   * 游标——这正是把一次性非流式交付变成平滑绘制的原因。
   * 首次 active=false 的 TEXT 读取（历史/回放内容）会绘制整段文本
   * 并登记一个已追平的游标（revealed == text.length，无计时器），
   * 因此回放转录不会逐字打出任何内容，而同一行之后的实时续写
   * 会从已绘制的长度而非零开始。计数读取器
   * （`revealLinesOf`）没有这种游标：非激活读取只返回
   * 总数，下一次激活读取会从头创建游标。`active` 决定新游标
   * 从哪里开始，而非游标是否存在；揭示中途定稿会刻意继续揭示
   * （“非流式变为流式”的契约）。
   */
  active: boolean;
};

/**
 * `text` 针对 `key` 的已揭示长度——即
 * {@link revealTextOf} 的光标逻辑，但不做切片分配（布局签名在每次渲染时
 * 对每个可见行都会读取它）。
 */
export function revealLengthOf(key: RevealKey, text: string, options: RevealReadOptions): number {
  if (!options.enabled) {
    // 流中途设置切换为关闭：退役任何光标，显示所有内容。
    if (textCursors.delete(key) || history?.get(memory(key.scope))?.has(key)) {
      markRevealCompleted(key);
      stopRevealTimerIfIdle();
    }
    return text.length;
  }
  const state = memory(key.scope);
  let existing = textCursors.get(key);
  let pending = history?.get(state);
  const parked = pending?.get(key);
  if (parked !== undefined) {
    if (parked.text === text) return text.length;
    existing = parked;
    pending?.delete(key);
    state.completed.delete(key);
    textCursors.set(key, existing);
  }
  if (existing === undefined) {
    // 更早完成（追上 / 吸附 / 替换）：完整绘制——一个
    // 重新显示会清空已完成的内容并重新打字机式输出
    // 再次。
    if (state.completed.has(key)) return text.length;
    if (!options.active) {
      // 作为历史绘制（已结算的实时行、重放的行）。记住
      // 整个文本已在屏幕上：实时续写会复用
      // 此键，没有追上的游标它就会落入
      // 下方的活动分支，创建 `revealed: 0` 并逐字打出该行
      // 再次从其第一个字符开始。已完成，因此没有计时器。
      state.completed.add(key);
      if (pending === undefined) {
        pending = new WeakMap();
        history ??= new WeakMap();
        history.set(state, pending);
      }
      pending.set(key, { text, revealed: text.length });
      return text.length;
    }
    textCursors.set(key, { text, revealed: 0 });
    ensureRevealTimer();
    return 0;
  }
  if (text !== existing.text) {
    if (text.startsWith(existing.text)) {
      existing.text = text;
      ensureRevealTimer();
    } else if (existing.text.startsWith(text)) {
      // 文本收缩为已到货内容的真前缀（尾部空白裁剪、折叠预览等）：保留 cursor
      // 并把已显示长度夹到新长度，绝不重新打字或越过末尾。
      existing.text = text;
      existing.revealed = Math.min(existing.revealed, text.length);
      ensureRevealTimer();
    } else {
      // 替换：完整对齐到新文本。
      textCursors.delete(key);
      markRevealCompleted(key);
      stopRevealTimerIfIdle();
      return text.length;
    }
  }
  return Math.min(existing.revealed, text.length);
}

/**
 * `text` 对 `key` 的已显示前缀。单调追加（流式增量）
 * 会保留游标；非前缀替换（rewind、折叠预览
 * 截断）会直接跳到新文本——绝不在读者未以流式方式
 * 见证的不连续处做动画。将结果送入
 * 流式渲染器（StreamingMarkdown）；它收到的单调前缀
 * 会让稳定前缀记忆化完全有效。
 */
export function revealTextOf(key: RevealKey, text: string, options: RevealReadOptions): string {
  const len = revealLengthOf(key, text, options);
  if (len >= text.length) return text;
  return text.slice(0, safeSliceEnd(text, len));
}

/**
 * `key` 在 `total` 个单位上的已显示单位数（工具卡片正文行、
 * 拆分差异行）。更小的 total 总是立即对齐（缩小后的内容是
 * 替换而非追加）；增长则保留游标。对于增长的 total，
 * 追加还是替换由调用方决定（传递新 key，或在同一 key 背后的内容被替换时
 * 调用 {@link snapReveal}）。
 */
export function revealLinesOf(key: RevealKey, total: number, options: RevealReadOptions): number {
  if (total <= REVEAL_MIN_STEP) {
    // 没有值得做动画的内容（单行“Running…”卡片）：停用并
    // 返回完整 —— 也覆盖 total === 0。
    if (countCursors.delete(key)) {
      markRevealCompleted(key);
      stopRevealTimerIfIdle();
    }
    return total;
  }
  if (!options.enabled) {
    if (countCursors.delete(key)) {
      markRevealCompleted(key);
      stopRevealTimerIfIdle();
    }
    return total;
  }
  const existing = countCursors.get(key);
  if (existing === undefined) {
    if (memory(key.scope).completed.has(key)) return total;
    if (!options.active) return total;
    countCursors.set(key, { total, revealed: 0 });
    ensureRevealTimer();
    return 0;
  }
  if (total !== existing.total) {
    if (total > existing.total) {
      existing.total = total;
      ensureRevealTimer();
    } else {
      countCursors.delete(key);
      markRevealCompleted(key);
      stopRevealTimerIfIdle();
      return total;
    }
  }
  return Math.min(existing.revealed, total);
}

// ---------------------------------------------------------------------------
// 测试接缝
// ---------------------------------------------------------------------------
