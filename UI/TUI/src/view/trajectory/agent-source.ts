// UI/TUI/src/view/trajectory/agent-source.ts
/**
 * The backend-neutral trajectory source: an incremental fold of the shared
 * AgentEvent vocabulary into the raw-event envelope the trajectory
 * projection already consumes.
 *
 * `/trace` and the trajectory panel fold {@link RawTrajEvent}s, the MOSS
 * session log's vocabulary. A session without that log  still
 * streams the same AgentEvents every backend translator emits, so this
 * module translates them for any composition that has no raw log. The
 * channel reports 'empty' until the first mapped event and 'supported'
 * from then on; 'unsupported' is left for a composition with no source.
 *
 * ## The mapping table
 *
 * | AgentEvent | Raw event | Notes |
 * |---|---|---|
 * | `turn.start`/`turn.end` | `turn/start`/`turn/end` | turn-level usage rides the close, backfilled by the fold only when no message of the turn carried usage (no double counting). |
 * | `step.start`/`step.end` | `step/start`/`step/end` | no timestamps in the vocabulary → trace clock, marked `observed`. |
 * | attempt supersede / `api-retry` notice | `llm/retry` (+ `llm/retry-started` on the next attempt) | one row per retry attempt; backoff delay is unknown to the vocabulary → 0. |
 * | `assistant.delta` (text/reasoning/tool-args) | `assistant/chunk` | first/last-chunk timing for TTFT and decode. |
 * | `assistant.delta` (`reasoning-tokens`) | — (estimate) | accumulated per attempt; surfaces as a thinking row when the settled message carries no reasoning text. |
 * | `assistant.message` | `assistant/message` | message-level usage (the authoritative token count) attaches to the first row exactly once. |
 * | `tool.call`/`tool.result` | `tool/call`/`tool/result` | paired by `callId`; args/result stay references (the inspector re-reads lazily). |
 * | `tool.progress` | — | consumed; a running row's spinner is already live, an elapsed echo would add a row per poll. |
 * | `tool.output` | — | consumed; live output is display-only, the settled result carries the record. |
 * | `permission.request`/`settled` | `approval/asked`/`approval/decided` | paired by `requestId`; the asked payload also records the wait-detail fields (source identity, offered options). |
 * | `question.request`/`settled` | `approval/asked`/`approval/decided` | the questionnaire as an approval-shaped bracket; the asked payload carries a bounded question snapshot. |
 * | `compaction.start`/`end` | `compaction/start`/`compaction/end` | `removed` derived from pre/post tokens when both are known. |
 * | `subagent.start` | `subagent/descriptor` | the child lane's presence row (carrying `agentId` as the drilldown anchor); the child's own assistant/tool traffic is folded into a SEPARATE per-agent lane log (below), never into the main ledger — the delegating tool bracket already spans it there — and subagent usage never enters the parent's token totals. |
 * | `user.message` | `user/message` | human prompts as user rows, injected/goal/compaction output as context rows. |
 * | `todo.write` | `todo/write` | parity with the MOSS row. |
 *
 * ## Lanes (cross-agent drilldown)
 *
 * The vocabulary marks child-lane traffic ONLY through `parentCallId` (the
 * delegating tool call). `subagent.start` registers that call id against the
 * child's `agentId`; afterwards every parentCallId-carrying event folds
 * into that agent's own raw-event log instead of the main one. The main
 * lane's output is therefore byte-identical to the pre-lane fold — child
 * traffic was already skipped there — while `lanes()` / `laneEvents()` /
 * `descendantEvents()` expose the child logs the trajectory's scope filter
 * (当前 Agent / 父回合 / 全部后代) refolds on demand. A second
 * `subagent.start` for the same anchor call (a backend that learns the
 * child's own id late) re-keys the lane and keeps the earlier events: they
 * are adopted by the new id, in seq order.
 *
 * ## Clocks, identity, immutability
 *
 * Events without a timestamp take the trace clock (`Date.now` at receipt)
 * and carry `data.observed = true` so the inspector can mark the row's time
 * as an observation rather than a backend fact. `seq` is this source's own
 * monotonic counter: durable `seq`s the vocabulary carries are used ONLY for
 * deduplication (a reconnect may replay a durable chunk), never as envelope
 * identity — the envelope stays monotonic in emission order for the
 * inspector's binary search. Emitted events and payloads are frozen. The
 * current attempt's tail chunk may be replaced in a new snapshot; older
 * snapshots remain unchanged. Merged descendants rebuild when a lane changes.
 */

import type { AgentEvent } from '../contracts/events';
import type { RawTrajEvent } from './guards';
import type { TrajectoryLane } from './types';

/** 后端无关组合所挂载的中性源。 */
export interface AgentTrajectorySource {
  /** 将一个流事件（实时或重放）折叠进原始事件日志。 */
  observe(event: AgentEvent, replaying: boolean): void;
  /** 忘记一切：会话切换或就地对话重置。 */
  reset(): void;
  /** 原始事件快照（`traceEvents()` 的返回值）。 */
  events(): readonly RawTrajEvent[];
  /** 每个已注册的子泳道，按注册顺序（下钻名册）。 */
  lanes(): readonly TrajectoryLane[];
  /** 单条泳道的原始事件快照。 */
  laneEvents(agentId: string): readonly RawTrajEvent[];
  /** 按发出顺序合并的 agent 子树（agent + 所有后代）。 */
  descendantEvents(agentId: string): readonly RawTrajEvent[];
}

/** 冻结有界的显示标签列表（询问时的选项/问题文本）。 */
function freezeLabels(labels: readonly string[]): readonly string[] {
  return Object.freeze([...labels]);
}

/** 一次流式尝试，其推理估算仍在累积。 */
interface OpenAttempt {
  readonly attemptId: string;
  readonly turn: number;
  readonly step: number;
  /** 本次尝试的 `reasoning-tokens` 估算总和。 */
  thinkEstimated: number;
  firstChunkIndex: number | undefined;
  lastChunkIndex: number | undefined;
}

/**
 * 单个通道的折叠状态 —— 引入通道前闭包标量的
 * 逐通道切片。主会话通道是其 `agentId` 为
 * undefined 的实例；子通道的事件从不与主折叠的
 * 记账（回合上下文、未决尝试、重试括号）交错，因此每个通道
 * 都需要自己的状态。
 */
interface LaneFold {
  /** 主会话泳道为 undefined；子泳道则为子 agent id。 */
  readonly agentId: string | undefined;
  emitted: RawTrajEvent[];
  /**
   * 已发布的快照，在泳道变化后惰性重建。
   */
  snapshot: readonly RawTrajEvent[] | undefined;
  /** 已折叠进此泳道的持久身份（`type#seq`）。 */
  readonly seen: Set<string>;
  turn: number;
  attempt: OpenAttempt | undefined;
  /** 本回合打开的重试行，由下一次尝试或回合结束关闭。 */
  openRetry: { readonly retryId: string; readonly attempts: number } | undefined;
  retryCount: number;
  /** 当前尝试打开后已发出过重试信号：一次失败
   * 最多产生一行，无论由哪种信号携带（
   * `api-retry` toast、被取代的尝试开始，或被放弃的结束）。 */
  retrySignaled: boolean;
}

/** 已注册的子泳道：其 {@link TrajectoryLane} 事实加上其折叠。 */
interface LaneRecord extends TrajectoryLane {
  readonly fold: LaneFold;
}

/** 新的泳道状态；主泳道共享模块的全局 seq 计数器。 */
function newFold(agentId: string | undefined): LaneFold {
  return {
    agentId,
    emitted: [],
    snapshot: Object.freeze([]),
    seen: new Set<string>(),
    turn: 0,
    attempt: undefined,
    openRetry: undefined,
    retryCount: 0,
    retrySignaled: false,
  };
}

/**
 * 创建源。`clock` 可注入，以便回归测试固定
 * 观测时间戳；默认为 `Date.now`。
 */
export function createAgentTrajectorySource(options?: {
  readonly clock?: () => number;
}): AgentTrajectorySource {
  const clock = options?.clock ?? (() => Date.now());
  let main = newFold(undefined);
  /** 信封 seq——按发出顺序单调递增，为本来源自有。跨泳道
   *  共享，使合并的后代快照保持按 seq 排序。 */
  let seq = 0;
  /** 按 agentId 注册的子泳道（插入顺序 = 注册顺序）。 */
  const lanes = new Map<string, LaneRecord>();
  /** 委托工具调用 id → 它生成的 agent（lane 路由器）。 */
  const laneByCall = new Map<string, string>();
  /** 已发出的工具调用 id → 拥有它的泳道（泳道树的边）。 */
  const callLane = new Map<string, string | undefined>();
  /** 重新设键的通道的旧 id → 新 id（延迟获知 id）。 */
  const laneAlias = new Map<string, string>();
  /** 任何子泳道的日志增长时递增；用于门控合并缓存。 */
  let laneVersion = 0;
  let mergedCache:
    | {
        readonly agentId: string;
        readonly version: number;
        readonly snapshot: readonly RawTrajEvent[];
      }
    | undefined;

  const emitInto = (
    fold: LaneFold,
    type: string,
    time: number | undefined,
    data: Record<string, unknown>,
    replaceIndex?: number,
  ): void => {
    const observed = time === undefined || !Number.isFinite(time);
    const previous = replaceIndex === undefined ? undefined : fold.emitted[replaceIndex];
    const eventSeq = previous?.seq ?? ++seq;
    const event = Object.freeze({
      type,
      seq: eventSeq,
      time: observed ? clock() : time,
      data: Object.freeze(observed ? { ...data, observed: true } : data),
    });
    if (replaceIndex === undefined) fold.emitted.push(event);
    else fold.emitted[replaceIndex] = event;
    fold.snapshot = undefined;
    if (fold.agentId !== undefined) laneVersion += 1;
  };

  /** 当 durable-seq 事件已被折叠时为 true（并记住）。 */
  const duplicate = (fold: LaneFold, kind: string, durable: number | undefined): boolean => {
    if (durable === undefined || !Number.isFinite(durable)) return false;
    const key = `${kind}#${durable}`;
    if (fold.seen.has(key)) return true;
    fold.seen.add(key);
    return false;
  };

  /** 关闭该轮次打开的 retry 括号（`llm/retry-started`）。 */
  const closeRetry = (fold: LaneFold): void => {
    if (fold.openRetry === undefined) return;
    emitInto(fold, 'llm/retry-started', undefined, { retryId: fold.openRetry.retryId });
    fold.openRetry = undefined;
  };

  /** 单个重试信号：被取代/放弃的尝试或 api-retry toast。 */
  const noteRetry = (fold: LaneFold, message: string | undefined): void => {
    fold.retryCount += 1;
    // 每个信号一行：每个在替换尝试开始时关闭
    // （或轮次结束），因此重试两次的轮次显示两条真实的行
    // 而不是一行声称源从未见过的退避阶梯。
    const retryId = `retry:${fold.turn}:${fold.retryCount}`;
    fold.openRetry = { retryId, attempts: 1 };
    fold.retrySignaled = true;
    emitInto(fold, 'llm/retry', undefined, {
      retryId,
      retry: fold.retryCount,
      delayMs: 0,
      ...(message === undefined ? {} : { failure: { message } }),
    });
  };

  const usageOf = (
    usage:
      | {
          readonly input?: number;
          readonly output?: number;
          readonly cacheRead?: number;
          readonly cacheWrite?: number;
        }
      | undefined,
    think: number | undefined,
  ): Record<string, number> | undefined => {
    if (usage === undefined && think === undefined) return undefined;
    const value = {
      input: usage?.input ?? 0,
      output: usage?.output ?? 0,
      think: think ?? 0,
      cacheRead: usage?.cacheRead ?? 0,
      cacheWrite: usage?.cacheWrite ?? 0,
    };
    return value.input + value.output + value.think + value.cacheRead + value.cacheWrite > 0
      ? value
      : undefined;
  };

  /**
   * 注册（或重新键控）子泳道。在发出描述符行之前
   * 从 `subagent.start` 分支调用，因此在其任何流量到达时
   * 该泳道已存在。
   */
  const registerLane = (event: Extract<AgentEvent, { readonly type: 'subagent.start' }>): void => {
    const callId = event.parentCallId;
    // 拥有委托调用的通道是此通道的父级 — 一个
    // 孙级的锚定调用是在子级通道内发出的。
    const parentAgentId = callId === undefined ? undefined : callLane.get(callId);
    const parent = parentAgentId === undefined ? undefined : lanes.get(parentAgentId);
    // 重新设置 key：同一个 anchor 调用已生成一个 lane，其 id
    // 后端此后学会了正确命名。较早的事件仍保留
    // （按 seq 顺序由新 id 采纳——它们都先于此刻）。
    const previousId = callId === undefined ? undefined : laneByCall.get(callId);
    if (previousId !== undefined && previousId !== event.agentId) {
      const previous = lanes.get(previousId);
      if (previous !== undefined) {
        const adopted = previous.fold.emitted;
        lanes.delete(previousId);
        laneAlias.set(previousId, event.agentId);
        const fold = newFold(event.agentId);
        fold.emitted = adopted;
        fold.snapshot = undefined;
        const record: LaneRecord = {
          agentId: event.agentId,
          ...(callId === undefined ? {} : { callId }),
          ...(event.description === '' ? {} : { label: event.description }),
          ...(event.model === undefined ? {} : { model: event.model }),
          ...(parentAgentId === undefined ? {} : { parentAgentId }),
          depth: (parent?.depth ?? 0) + 1,
          fold,
        };
        lanes.set(event.agentId, record);
        if (callId !== undefined) laneByCall.set(callId, event.agentId);
        laneVersion += 1;
        return;
      }
    }
    if (lanes.has(event.agentId)) return;
    const record: LaneRecord = {
      agentId: event.agentId,
      ...(callId === undefined ? {} : { callId }),
      ...(event.description === '' ? {} : { label: event.description }),
      ...(event.model === undefined ? {} : { model: event.model }),
      ...(parentAgentId === undefined ? {} : { parentAgentId }),
      depth: (parent?.depth ?? 0) + 1,
      fold: newFold(event.agentId),
    };
    lanes.set(event.agentId, record);
    if (callId !== undefined) laneByCall.set(callId, event.agentId);
  };

  /** 将一个事件折叠进一个 lane 的状态（映射表本身）。 */
  const foldEvent = (fold: LaneFold, event: AgentEvent): void => {
    switch (event.type) {
      case 'turn.start': {
        // 轮次编号在单个绑定内是单调的（对话
        // 重置或会话交换会重置整个折叠），因此一个重放的
        // 编号已折叠的轮次开始是重连回声 —
        // 像持久 seq 事件一样去重，否则每次重放的
        // 批次会多出一行括号。
        if (fold.seen.has('turn-start#' + event.turn)) return;
        fold.seen.add('turn-start#' + event.turn);
        closeRetry(fold);
        fold.turn = event.turn;
        emitInto(fold, 'turn/start', event.time, { turn: event.turn });
        return;
      }
      case 'turn.end': {
        closeRetry(fold);
        // 轮次级用量是关闭事件的载荷；投影
        // 仅在该轮次没有消息……时将其回填到轮次行
        // 携带用量——两个层级会区分，绝不相加。
        const usage = usageOf(event.usage, undefined);
        emitInto(fold, 'turn/end', event.time, {
          turn: event.turn,
          reason: event.reason,
          ...(usage === undefined ? {} : { usage }),
        });
        return;
      }
      case 'step.start': {
        const key = 'step-start#' + event.turn + ':' + event.step;
        if (fold.seen.has(key)) return;
        fold.seen.add(key);
        emitInto(fold, 'step/start', undefined, { turn: event.turn, step: event.step });
        return;
      }
      case 'step.end': {
        emitInto(fold, 'step/end', undefined, { turn: event.turn, step: event.step });
        return;
      }
      case 'assistant.attempt.start': {
        // supersede 表示被替换的尝试已失败并将被
        // 重试；重试行是该失败的真实痕迹 —
        // 除非失败已自行宣告（api-retry 提示）。
        if (
          fold.attempt !== undefined &&
          fold.attempt.attemptId !== event.attemptId &&
          !fold.retrySignaled
        ) {
          closeRetry(fold);
          noteRetry(fold, undefined);
        }
        closeRetry(fold);
        fold.retrySignaled = false;
        fold.attempt = {
          attemptId: event.attemptId,
          turn: event.turn,
          step: event.step,
          thinkEstimated: 0,
          firstChunkIndex: undefined,
          lastChunkIndex: undefined,
        };
        return;
      }
      case 'assistant.attempt.end': {
        if (fold.attempt?.attemptId === event.attemptId) fold.attempt = undefined;
        if (event.outcome !== 'committed' && !fold.retrySignaled) {
          closeRetry(fold);
          noteRetry(fold, undefined);
        }
        return;
      }
      case 'assistant.delta': {
        if (event.delta.kind === 'reasoning-tokens') {
          if (fold.attempt !== undefined && fold.attempt.attemptId === event.attemptId) {
            fold.attempt.thinkEstimated += event.delta.estimated;
          }
          return;
        }
        if (event.delta.kind === 'other') return;
        if (event.seq !== undefined) {
          if (duplicate(fold, 'delta', event.seq)) return;
        } else if (
          (fold.attempt === undefined || fold.attempt.attemptId !== event.attemptId) &&
          (event.turn === undefined || event.step === undefined)
        ) {
          return;
        }
        const position =
          event.turn !== undefined && event.step !== undefined
            ? { turn: event.turn, step: event.step }
            : fold.attempt;
        if (position === undefined) return;
        // 保留第一个 chunk，并将最新 chunk 保存在一个可替换的槽位中。
        let current = fold.attempt?.attemptId === event.attemptId ? fold.attempt : undefined;
        if (current === undefined) {
          current = {
            attemptId: event.attemptId,
            turn: position.turn,
            step: position.step,
            thinkEstimated: 0,
            firstChunkIndex: undefined,
            lastChunkIndex: undefined,
          };
          fold.attempt = current;
        }
        if (current.firstChunkIndex === undefined) {
          const index = fold.emitted.length;
          emitInto(fold, 'assistant/chunk', event.time, {
            turn: position.turn,
            step: position.step,
          });
          current.firstChunkIndex = index;
        } else if (current.lastChunkIndex === undefined) {
          current.lastChunkIndex = fold.emitted.length;
          emitInto(fold, 'assistant/chunk', event.time, {
            turn: position.turn,
            step: position.step,
          });
        } else {
          emitInto(
            fold,
            'assistant/chunk',
            event.time,
            { turn: position.turn, step: position.step },
            current.lastChunkIndex,
          );
        }
        return;
      }
      case 'assistant.message': {
        if (duplicate(fold, 'assistant.message', event.seq)) return;
        const mine = fold.attempt?.attemptId === event.attemptId ? fold.attempt : undefined;
        if (mine !== undefined) fold.attempt = undefined;
        const estimate = mine?.thinkEstimated;
        // 旧版历史可能在无位置信息时稳定；被跟踪的尝试
        // 同一 id 的（项）是源唯一拥有的定位符。
        const position = event.turn !== undefined ? event : mine;
        const hasReasoning = event.blocks.some(
          (block) => block.type === 'reasoning' && (block.text ?? '').trim() !== '',
        );
        const blocks = [...event.blocks];
        if (!hasReasoning && estimate !== undefined && estimate > 0) {
          // 被隐去的思考只留下一个计数：一行思考记录，它
          // 如此说明，而不是静默丢弃模型的推理
          // 成本。与 MOSS `effort=` 详情相同的标记样式。
          blocks.unshift({ type: 'reasoning', text: `~= ${estimate} tokens` });
        }
        const usage = usageOf(event.usage, estimate);
        emitInto(fold, 'assistant/message', event.time, {
          turn: position?.turn ?? fold.turn,
          ...(position?.step === undefined ? {} : { step: position.step }),
          message: { content: blocks },
          ...(usage === undefined ? {} : { usage }),
        });
        return;
      }
      case 'tool.call': {
        if (duplicate(fold, 'tool.call', event.seq)) return;
        // 该调用所属的 lane 是 NESTED subagent.start 的树边
        // 通过其解析父节点（孙节点锚定）。
        callLane.set(event.callId, fold.agentId);
        emitInto(fold, 'tool/call', event.time, {
          turn: event.turn,
          step: event.step,
          callId: event.callId,
          name: event.name,
          arguments: event.argsJson,
        });
        return;
      }
      case 'tool.result': {
        if (duplicate(fold, 'tool.result', event.seq)) return;
        emitInto(fold, 'tool/result', event.time, {
          turn: event.turn,
          step: event.step,
          message: {
            source: { callId: event.callId },
            content: [{ type: 'text', text: event.errorText ?? event.text }],
          },
          ...(event.isError ? { error: {} } : {}),
        });
        return;
      }
      case 'tool.progress':
      case 'tool.output': {
        // 已消费，无行：运行中的行已在台账中实时存在
        // 和波浪带；回显已用时间会在每次轮询时增加一行，
        // 而实时输出仅用于显示（结果携带记录）。
        return;
      }
      case 'permission.request': {
        const request = event.request;
        emitInto(fold, 'approval/asked', undefined, {
          id: request.requestId,
          toolName: request.toolName,
          ...(request.callId === undefined ? {} : { callId: request.callId }),
          ...(request.reason === undefined &&
          request.title === undefined &&
          request.displayName === undefined
            ? {}
            : { reason: request.reason ?? request.title ?? request.displayName }),
          // 来源与可选项只能在 asked 时记录：settled 事件只带 outcome。
          // 有界拷贝（≤8 个选项标签）。
          ask: 'permission',
          ...(request.agentId === undefined ? {} : { agentId: request.agentId }),
          ...(request.title === undefined ? {} : { title: request.title }),
          ...(request.command === undefined ? {} : { command: request.command }),
          ...(request.blockedPath === undefined ? {} : { blockedPath: request.blockedPath }),
          ...(request.options.length === 0
            ? {}
            : {
                options: freezeLabels(
                  request.options.slice(0, 8).map((option) => option.label ?? option.kind),
                ),
              }),
        });
        return;
      }
      case 'permission.settled': {
        emitInto(fold, 'approval/decided', undefined, {
          id: event.requestId,
          outcome: event.outcome,
        });
        return;
      }
      case 'question.request': {
        const first = event.request.questions[0];
        emitInto(fold, 'approval/asked', undefined, {
          id: event.request.requestId,
          toolName: 'question',
          ...(event.request.callId === undefined ? {} : { callId: event.request.callId }),
          ...(first === undefined ? {} : { reason: first.question }),
          // 问卷结构的有界快照（≤5 问 × ≤6 选项标签）；settled 只报
          // requestId，答案由检视器按 callId 配对工具结果时读取。
          ask: 'question',
          ...(event.request.agentId === undefined ? {} : { agentId: event.request.agentId }),
          ...(event.request.questions.length === 0
            ? {}
            : {
                questions: Object.freeze(
                  event.request.questions.slice(0, 5).map((question) =>
                    Object.freeze({
                      ...(question.header === undefined ? {} : { header: question.header }),
                      question: question.question,
                      options: freezeLabels(
                        question.options.slice(0, 6).map((option) => option.label),
                      ),
                    }),
                  ),
                ),
              }),
        });
        return;
      }
      case 'question.settled': {
        emitInto(fold, 'approval/decided', undefined, { id: event.requestId, outcome: 'settled' });
        return;
      }
      case 'compaction.start': {
        emitInto(fold, 'compaction/start', event.time, { reason: event.trigger });
        return;
      }
      case 'compaction.end': {
        const removed =
          event.preTokens !== undefined && event.postTokens !== undefined
            ? Math.max(0, event.preTokens - event.postTokens)
            : undefined;
        emitInto(fold, 'compaction/end', event.time, {
          ...(removed === undefined ? {} : { removed }),
          ...(event.error === undefined ? {} : { reason: event.error }),
        });
        return;
      }
      case 'subagent.start': {
        // 注册先于该行，因此 lane 对流量已存在
        // 紧随其后；描述符本身是 MAIN-lane 的存在行
        // 携带下钻所锚定的 agentId。
        registerLane(event);
        emitInto(main, 'subagent/descriptor', event.time, {
          ...(event.description === '' ? {} : { label: event.description }),
          ...(event.model === undefined ? {} : { agentModel: event.model }),
          agentId: event.agentId,
        });
        return;
      }
      case 'subagent.progress':
      case 'subagent.end': {
        // 进度变动属于 agents 面板；子级的用量
        // 保持在父级 token 总计之外（折叠会重复
        // 计入子节点自身表面已报告的成本）。
        return;
      }
      case 'user.message': {
        if (duplicate(fold, 'user.message', event.seq)) return;
        if (event.text.trim() === '') return;
        emitInto(fold, 'user/message', event.time, {
          source: {
            kind: event.source,
            ...(event.label === undefined ? {} : { name: event.label }),
          },
          content: [{ type: 'text', text: event.text }],
        });
        return;
      }
      case 'todo.write': {
        emitInto(fold, 'todo/write', undefined, { todos: event.items });
        return;
      }
      case 'notice': {
        // 映射表声明的那一条通知：后端的 api-retry
        // toast 是 MOSS 流提供的唯一重试信号。
        if (event.key === 'api-retry') {
          closeRetry(fold);
          noteRetry(fold, event.text);
        }
        return;
      }
      default:
        return;
    }
  };

  const observe = (event: AgentEvent, _replaying: boolean): void => {
    // 子泳道流量（子代理自身的助手/工具流）会并入
    // 该 agent 自己的 lane 日志——委托工具的括号已经跨越
    // 它记入父级账本。词汇表仅将 lane 归属于
    // 通过 `parentCallId`；锚定调用从未注册……的事件
    // 泳道保持像之前一样跳过。其他每种类型——包括
    // 子代理生命周期、权限和问题，它们不带泳道
    // 归属 —— 折叠进主泳道。
    switch (event.type) {
      case 'assistant.delta':
      case 'assistant.message':
      case 'assistant.attempt.start':
      case 'tool.call':
      case 'tool.result':
      case 'tool.progress': {
        if (event.parentCallId !== undefined) {
          const owner = laneByCall.get(event.parentCallId);
          const lane = owner === undefined ? undefined : lanes.get(owner);
          if (lane === undefined) return;
          foldEvent(lane.fold, event);
          return;
        }
        foldEvent(main, event);
        return;
      }
      default:
        foldEvent(main, event);
    }
  };

  /** 泳道快照：当前折叠的惰性冻结副本。 */
  const foldSnapshot = (fold: LaneFold): readonly RawTrajEvent[] => {
    fold.snapshot ??= Object.freeze([...fold.emitted]);
    return fold.snapshot;
  };

  /** 通过重新键控别名将 lane id 解析到其当前记录。 */
  const laneRecord = (agentId: string): LaneRecord | undefined => {
    let id = agentId;
    for (let hop = 0; hop < 8; hop++) {
      const record = lanes.get(id);
      if (record !== undefined) return record;
      const next = laneAlias.get(id);
      if (next === undefined) return undefined;
      id = next;
    }
    return undefined;
  };

  return {
    observe,
    reset(): void {
      main = newFold(undefined);
      lanes.clear();
      laneByCall.clear();
      callLane.clear();
      laneAlias.clear();
      laneVersion = 0;
      mergedCache = undefined;
      seq = 0;
    },
    events: (): readonly RawTrajEvent[] => foldSnapshot(main),
    lanes: (): readonly TrajectoryLane[] =>
      Array.from(lanes.values(), (record) =>
        Object.freeze({
          agentId: record.agentId,
          ...(record.callId === undefined ? {} : { callId: record.callId }),
          ...(record.label === undefined ? {} : { label: record.label }),
          ...(record.model === undefined ? {} : { model: record.model }),
          ...(record.parentAgentId === undefined ? {} : { parentAgentId: record.parentAgentId }),
          depth: record.depth,
        }),
      ),
    laneEvents: (agentId: string): readonly RawTrajEvent[] => {
      const record = laneRecord(agentId);
      return record === undefined ? Object.freeze([]) : foldSnapshot(record.fold);
    },
    descendantEvents: (agentId: string): readonly RawTrajEvent[] => {
      const root = laneRecord(agentId);
      if (root === undefined) return Object.freeze([]);
      if (
        mergedCache !== undefined &&
        mergedCache.agentId === root.agentId &&
        mergedCache.version === laneVersion
      ) {
        return mergedCache.snapshot;
      }
      // 按 parentAgentId 边构成子树，然后进行 seq 合并（每个 lane 的日志是
      // 按 seq 排序；合并结果也必须如此，以满足检查器的搜索）。
      const ids = [root.agentId];
      const members: LaneFold[] = [root.fold];
      for (let index = 0; index < ids.length; index++) {
        for (const [candidateId, record] of lanes) {
          if (record.parentAgentId === ids[index] && !ids.includes(candidateId)) {
            ids.push(candidateId);
            members.push(record.fold);
          }
        }
      }
      const merged: RawTrajEvent[] = [];
      for (const fold of members) merged.push(...fold.emitted);
      merged.sort((a, b) => a.seq - b.seq);
      const snapshot = Object.freeze(merged);
      mergedCache = { agentId: root.agentId, version: laneVersion, snapshot };
      return snapshot;
    },
  };
}
