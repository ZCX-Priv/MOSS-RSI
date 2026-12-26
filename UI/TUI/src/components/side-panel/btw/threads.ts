// UI/TUI/src/components/side-panel/btw/threads.ts
/**
 * btw 线程 store：sideQuery 的问答线程只是 UI 状态——按 session id 隔离、
 * 只在内存里、进程重启即清空，不写会话记录（MOSS SessionEvent / MOSS
 * JSONL 都不碰）。每次追问带上最近 N 组完成的问答（有字符预算，按整轮从
 * 最旧裁剪）；新话题清空线程并中止在途的一轮。
 *
 * sideQuery 仍是一次无工具的单答调用：submit 只经调用方传入的 ask
 * （= channel.sideQuestion）调用一次，上下文由 sideThreadQuestion 拼进
 * question。本模块不 import 后端，也没有任何写主会话的入口。
 *
 * 并发：每个线程最多一轮在途（忙则拒绝，不隐式取消）；全局最多 2 轮
 * （切换 session 后旧线程仍可流完）。每次写回前核对线程 generation 与
 * 这一轮的 phase，新话题或中止之后迟到的 onText/result 都丢弃。
 */
import { type SideThreadPriorTurn, sideThreadQuestion } from '../../../channel/side-prompts';
import { t } from '../../../i18n';

type BtwTurnPhase = 'queued' | 'running' | 'completed' | 'failed' | 'cancelled';

export interface BtwTurn {
  readonly turnId: string;
  /** 全局单调序（unread 的 seen-through 标尺）。 */
  readonly seq: number;
  readonly question: string;
  readonly answer: string;
  readonly phase: BtwTurnPhase;
  readonly error?: string;
  readonly startedAt?: number;
  readonly finishedAt?: number;
  /** 本次 ask 实际携带的上下文轮次（最近 N 且在预算内）。 */
  readonly includedContextTurnIds: readonly string[];
  /** 超出 N/字符预算被裁掉的更早完成轮数（UI 显示 omitted count）。 */
  readonly omittedOlderCount: number;
}

export interface BtwThreadSnapshot {
  readonly sessionId: string;
  readonly threadId: string;
  readonly createdAt: number;
  readonly generation: number;
  readonly turns: readonly BtwTurn[];
  readonly activeTurnId: string | null;
  readonly draft: string;
  /** 列表选中的轮（`s` 送聊天 / `c` 复制的对象）；null = 跟最后一条。
   *  与 draft 同理放在 store 里：面板与全屏场景共用同一份选中态。 */
  readonly selectedTurnId: string | null;
  /** seen-through 标尺之后的完成/失败轮（cancelled 不计：用户自己中止，
   * 不是没看到的新答案）。 */
  readonly unread: { readonly count: number; readonly error: boolean };
  readonly version: number;
}

/** 最近 N 组问答：默认 4，可配范围 1–8（normalize 钳制）。 */
const BTW_RECENT_TURNS_DEFAULT = 4;
const BTW_RECENT_TURNS_MIN = 1;
const BTW_RECENT_TURNS_MAX = 8;
/** 线程上下文总字符预算（问题+裁剪后答案）。 */
const BTW_CONTEXT_CHAR_BUDGET = 24_000;
/** 单条答案进入上下文时的裁剪上限。 */
const BTW_ANSWER_CHAR_BUDGET = 8_000;
/** 跨线程并发上限：超过显示忙，不隐式取消。 */
const BTW_MAX_CONCURRENT_ASKS = 2;

/** submit 的 ask 门面 = channel.sideQuestion（一次无工具单答案旁路）。 */
type BtwAskFacade = (
  question: string,
  options?: { readonly signal?: AbortSignal; readonly onText?: (delta: string) => void },
) => Promise<{ readonly answer: string | null; readonly error?: string }>;

type BtwSubmitResult =
  | { readonly ok: true; readonly turnId: string }
  | { readonly ok: false; readonly reason: 'empty' | 'busy' | 'congested' };

/**
 * 有效选中轮：钉住的 id 还在就继续用它，否则跟最后一条（新轮到达自动跟尾、
 * 轮被清掉/换话题自动落回）。面板与全屏场景共用这一条解析，保证两个形态
 * 的选中语义逐字一致。
 */
function effectiveSelectedTurnId(turns: readonly BtwTurn[], pinned: string | null): string | null {
  if (pinned !== null && turns.some((turn) => turn.turnId === pinned)) return pinned;
  return turns.length === 0 ? null : turns[turns.length - 1]!.turnId;
}

/** 钳到 1–8；非有限值取默认 4。 */
function normalizeRecentTurnsLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return BTW_RECENT_TURNS_DEFAULT;
  return Math.min(BTW_RECENT_TURNS_MAX, Math.max(BTW_RECENT_TURNS_MIN, Math.round(value)));
}

/** 按字符预算从尾部裁（不撕裂代理对；与 sideQuestion.ts 的 clip 同语义）。 */
function clip(text: string, limit: number): string {
  if (text.length <= limit) return text;
  const code = text.charCodeAt(limit - 1);
  const end = code >= 0xd800 && code <= 0xdbff ? limit - 1 : limit;
  return `${text.slice(0, end)}...`;
}

interface BtwContextSelection {
  /** 参与下一次 ask 的完成轮（旧→新）。 */
  readonly included: readonly BtwTurn[];
  readonly omittedOlderCount: number;
}

/**
 * 选出下一次 ask 携带的上下文：先取最近 N 组**完成**轮，再按字符预算
 * （单答案 8k 裁剪后计入、总计 24k）从最旧开始整轮丢弃；被丢的轮数
 * （窗口外 + 超预算）汇成 omittedOlderCount。纯函数。
 */
function selectContextTurns(
  turns: readonly BtwTurn[],
  limit: number = BTW_RECENT_TURNS_DEFAULT,
  budgets: { readonly total?: number; readonly perAnswer?: number } = {},
): BtwContextSelection {
  const window = normalizeRecentTurnsLimit(limit);
  const total = budgets.total ?? BTW_CONTEXT_CHAR_BUDGET;
  // 单答预算内部派生（设置裁定：用户心智一个总量键就够）：默认 8k，
  // 但永远不超过总量的一半——一个收紧的总量不该被单答上限架空。
  const perAnswer = budgets.perAnswer ?? Math.min(BTW_ANSWER_CHAR_BUDGET, Math.floor(total / 2));
  const completed = turns.filter((turn) => turn.phase === 'completed');
  if (completed.length === 0) return { included: [], omittedOlderCount: 0 };
  const recent = completed.slice(-window);
  const accepted: BtwTurn[] = [];
  let used = 0;
  for (let index = recent.length - 1; index >= 0; index -= 1) {
    const turn = recent[index]!;
    const clippedAnswer = clip(turn.answer, perAnswer);
    const size = turn.question.length + clippedAnswer.length;
    if (accepted.length > 0 && used + size > total) break;
    accepted.unshift({ ...turn, answer: clippedAnswer });
    used += size;
  }
  return { included: accepted, omittedOlderCount: completed.length - accepted.length };
}

/** MOSS 空答案的字面错误映射成本地化文案（MOSS 侧已有 i18n 键）。 */
function presentableError(error: string): string {
  return error === 'No response received' ? t('btw-output-unavailable') : error;
}

interface ThreadRecord {
  readonly sessionId: string;
  threadId: string;
  createdAt: number;
  generation: number;
  turns: BtwTurn[];
  draft: string;
  selectedTurnId: string | null;
  seenThroughSeq: number;
  version: number;
  snapshot: BtwThreadSnapshot;
}

function buildSnapshot(record: ThreadRecord): BtwThreadSnapshot {
  const active =
    record.turns.find((turn) => turn.phase === 'queued' || turn.phase === 'running') ?? null;
  let unreadCount = 0;
  let unreadError = false;
  for (const turn of record.turns) {
    if (turn.seq <= record.seenThroughSeq) continue;
    if (turn.phase === 'completed') unreadCount += 1;
    else if (turn.phase === 'failed') {
      unreadCount += 1;
      unreadError = true;
    }
  }
  return Object.freeze({
    sessionId: record.sessionId,
    threadId: record.threadId,
    createdAt: record.createdAt,
    generation: record.generation,
    turns: Object.freeze([...record.turns]),
    activeTurnId: active === null ? null : active.turnId,
    draft: record.draft,
    selectedTurnId: effectiveSelectedTurnId(record.turns, record.selectedTurnId),
    unread: Object.freeze({ count: unreadCount, error: unreadError }),
    version: record.version,
  });
}

class BtwThreadStore {
  private threads = new Map<string, ThreadRecord>();
  private controllers = new Map<string, AbortController>();
  private listeners = new Set<() => void>();
  private turnSeq = 0;
  private threadSeq = 0;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** 当前 session 的线程快照（缺失 = 无线程；快照在两次更新间恒等）。 */
  get(sessionId: string): BtwThreadSnapshot | undefined {
    return this.threads.get(sessionId)?.snapshot;
  }

  /**
   * 发起一轮追问：拼好线程上下文作为 question 整段交给 ask（一次
   * sideQuery 调用），流式增量与落定都经代际/相位守卫写回。同线程
   * 在途时 busy 拒绝；全局并发超上限 congested 拒绝（都不隐式取消）。
   */
  submit(
    sessionId: string,
    question: string,
    ask: BtwAskFacade,
    opts?: { readonly recentTurnsLimit?: number; readonly contextBudget?: number },
  ): BtwSubmitResult {
    const trimmed = question.trim();
    if (trimmed === '') return { ok: false, reason: 'empty' };
    const record = this.recordOf(sessionId);
    if (record.turns.some((turn) => turn.phase === 'queued' || turn.phase === 'running')) {
      return { ok: false, reason: 'busy' };
    }
    let runningElsewhere = 0;
    for (const other of this.threads.values()) {
      if (other === record) continue;
      if (other.turns.some((turn) => turn.phase === 'queued' || turn.phase === 'running'))
        runningElsewhere += 1;
    }
    if (runningElsewhere >= BTW_MAX_CONCURRENT_ASKS) return { ok: false, reason: 'congested' };

    const selection = selectContextTurns(record.turns, opts?.recentTurnsLimit, {
      ...(opts?.contextBudget === undefined ? {} : { total: opts.contextBudget }),
    });
    const seq = ++this.turnSeq;
    const turn: BtwTurn = {
      turnId: `btw-${seq}`,
      seq,
      question: trimmed,
      answer: '',
      phase: 'running',
      startedAt: Date.now(),
      includedContextTurnIds: selection.included.map((prior) => prior.turnId),
      omittedOlderCount: selection.omittedOlderCount,
    };
    record.turns.push(turn);
    // 新轮到达回到跟尾：选中态跟的是「最后一条」，上一轮的钉位不再有意义。
    record.selectedTurnId = null;
    this.bump(record);

    const controller = new AbortController();
    this.controllers.set(turn.turnId, controller);
    const generation = record.generation;
    const prompt = sideThreadQuestion(
      trimmed,
      selection.included.map((prior): SideThreadPriorTurn => ({
        question: prior.question,
        answer: prior.answer,
      })),
      selection.omittedOlderCount,
    );
    const settle = (write: (existing: BtwTurn) => BtwTurn): void => {
      const current = this.threads.get(sessionId);
      if (current === undefined || current.generation !== generation) return;
      const index = current.turns.findIndex((candidate) => candidate.turnId === turn.turnId);
      if (index < 0) return;
      const existing = current.turns[index]!;
      if (existing.phase !== 'running') return;
      current.turns[index] = write({ ...existing, finishedAt: Date.now() });
      this.bump(current);
    };
    ask(prompt, {
      signal: controller.signal,
      onText: (delta) => {
        const current = this.threads.get(sessionId);
        if (current === undefined || current.generation !== generation || controller.signal.aborted)
          return;
        const index = current.turns.findIndex((candidate) => candidate.turnId === turn.turnId);
        if (index < 0) return;
        const existing = current.turns[index]!;
        if (existing.phase !== 'running') return;
        current.turns[index] = { ...existing, answer: existing.answer + delta };
        this.bump(current);
      },
    }).then(
      (result) => {
        this.controllers.delete(turn.turnId);
        settle((existing) => {
          if (controller.signal.aborted) return { ...existing, phase: 'cancelled' };
          if (result.answer !== null)
            return { ...existing, answer: result.answer, phase: 'completed' };
          if (result.error !== undefined)
            return { ...existing, error: presentableError(result.error), phase: 'failed' };
          return { ...existing, phase: 'cancelled' };
        });
      },
      (error) => {
        this.controllers.delete(turn.turnId);
        settle((existing) => ({
          ...existing,
          error: presentableError(error instanceof Error ? error.message : String(error)),
          phase: 'failed',
        }));
      },
    );
    return { ok: true, turnId: turn.turnId };
  }

  /** 中止在途追问（相位立即转 cancelled；迟到的流/结果被守卫丢弃）。 */
  abortActive(sessionId: string): boolean {
    const record = this.threads.get(sessionId);
    if (record === undefined) return false;
    const active = record.turns.find((turn) => turn.phase === 'queued' || turn.phase === 'running');
    if (active === undefined) return false;
    const index = record.turns.indexOf(active);
    record.turns[index] = { ...active, phase: 'cancelled', finishedAt: Date.now() };
    this.bump(record);
    this.controllers.get(active.turnId)?.abort();
    this.controllers.delete(active.turnId);
    return true;
  }

  /**
   * 新话题：abort 在途、清 turns/draft/unread、换 thread id、generation+1。
   * 不影响其它 session 的线程，也不触发任何持久化。
   */
  newTopic(sessionId: string): boolean {
    const record = this.threads.get(sessionId);
    if (record === undefined) return false;
    this.abortActive(sessionId);
    record.threadId = `btw-thread-${++this.threadSeq}-${Date.now().toString(36)}`;
    record.createdAt = Date.now();
    record.generation += 1;
    record.turns = [];
    record.draft = '';
    record.selectedTurnId = null;
    record.seenThroughSeq = this.turnSeq;
    this.bump(record);
    return true;
  }

  setDraft(sessionId: string, text: string): void {
    const record = this.recordOf(sessionId);
    if (record.draft === text) return;
    record.draft = text;
    this.bump(record);
  }

  /** 指定选中某一轮（点标题行；null = 回到跟最后一条）。 */
  select(sessionId: string, turnId: string | null): void {
    const record = this.recordOf(sessionId);
    if (record.selectedTurnId === turnId) return;
    record.selectedTurnId = turnId;
    this.bump(record);
  }

  /** 当前选中轮（实时解析，不依赖渲染期快照）。 */
  selectedTurn(sessionId: string): BtwTurn | undefined {
    const record = this.threads.get(sessionId);
    if (record === undefined) return undefined;
    const id = effectiveSelectedTurnId(record.turns, record.selectedTurnId);
    return id === null ? undefined : record.turns.find((turn) => turn.turnId === id);
  }

  /**
   * ↑/↓ 移动选中：从当前有效选中出发、夹在两端（delta = ±1）。落点即钉住，
   * 所以移动之后不再跟尾；返回新选中轮（线程为空 = undefined）。
   */
  moveSelection(sessionId: string, delta: number): BtwTurn | undefined {
    const record = this.recordOf(sessionId);
    if (record.turns.length === 0) return undefined;
    const current = effectiveSelectedTurnId(record.turns, record.selectedTurnId);
    const at = record.turns.findIndex((turn) => turn.turnId === current);
    const from = at === -1 ? record.turns.length - 1 : at;
    const next = Math.min(record.turns.length - 1, Math.max(0, from + delta));
    const turnId = record.turns[next]!.turnId;
    if (record.selectedTurnId !== turnId) {
      record.selectedTurnId = turnId;
      this.bump(record);
    }
    return record.turns[next];
  }

  /** 看到最新线程：把已落定轮全部记为已读（running 轮落定时再见分晓）。 */
  markSeen(sessionId: string): void {
    const record = this.threads.get(sessionId);
    if (record === undefined) return;
    const newestSettled = record.turns.reduce(
      (max, turn) =>
        turn.phase === 'completed' || turn.phase === 'failed' ? Math.max(max, turn.seq) : max,
      record.seenThroughSeq,
    );
    if (newestSettled === record.seenThroughSeq) return;
    record.seenThroughSeq = newestSettled;
    this.bump(record);
  }

  /** 测试/多夹具隔离用：清空全部线程状态。 */
  resetForTest(): void {
    for (const record of this.threads.values()) this.abortActive(record.sessionId);
    this.threads.clear();
    this.emit();
  }

  private recordOf(sessionId: string): ThreadRecord {
    let record = this.threads.get(sessionId);
    if (record === undefined) {
      record = {
        sessionId,
        threadId: `btw-thread-${++this.threadSeq}-${Date.now().toString(36)}`,
        createdAt: Date.now(),
        generation: 0,
        turns: [],
        draft: '',
        selectedTurnId: null,
        seenThroughSeq: this.turnSeq,
        version: 0,
        snapshot: Object.freeze({
          sessionId,
          threadId: '',
          createdAt: 0,
          generation: 0,
          turns: Object.freeze([]),
          activeTurnId: null,
          draft: '',
          selectedTurnId: null,
          unread: Object.freeze({ count: 0, error: false }),
          version: 0,
        }) as BtwThreadSnapshot,
      };
      record.snapshot = buildSnapshot(record);
      this.threads.set(sessionId, record);
    }
    return record;
  }

  private bump(record: ThreadRecord): void {
    record.version += 1;
    record.snapshot = buildSnapshot(record);
    this.emit();
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

/** 进程级单例（与 jobsFocusStore 同款挂法）。 */
export const btwThreads = new BtwThreadStore();
