// UI/TUI/src/view/projection.ts
/**
 * 共享 reducer（docs/agent-backend-design.md）：输入 Agent Domain 事件，
 * 输出 `ChannelState` 变更，适用于所有后端，也适用于持久化回放和
 * 实时流。解码后端原生事件不在此处进行：
 * 由翻译器（MOSS 用 `src/view/backend/translate.ts`）产出
 * `AgentEvent`；本模块只负责折叠它们。
 *
 * MOSS 投影黄金文件（`scripts/fixtures/moss/*.golden.json`）固定了其
 * 行为：attempt 的开始/丢弃/恢复、`seq` 幂等性、旧版
 * 重叠前缀 delta 合并、thinking 预览/完整折叠、TPS
 * 回合/步骤统计、token/成本分桶、压缩后的上下文重置、
 * goal/todo/preset/title/colour、question/subagent 卡片抑制以及
 * 插件渲染器接缝。挂钟读取的顺序也是该
 * 契约的一部分（黄金文件用步进时钟固定 `startedAt`/`durationMs`）。
 */
import { laneOf } from '../channel/activity';
import { appendLiveOutput, type LiveOutputTail } from '../channel/live-output';
import {
  buildQuestionRecord,
  parseQuestionRecordAnswers,
  parseQuestionRecordQuestions,
} from '../channel/question-record';
import { cleanCommandReport, cleanRenderText, NOTICE_CELLS } from '../channel/sanitize';
import { replaySelectionAttachment } from '../channel/selection-record';
import {
  ARGS_PREVIEW_LIMIT,
  LOCAL_OUTPUT_LIMIT,
  preview,
  previewIndented,
  RESULT_PREVIEW_LIMIT,
  trimLocalRows,
} from '../channel/transcript';
import {
  addUsageToBucket,
  emptyCostBuckets,
  estimateTokens,
  estimateTokensFraction,
  type PricingWindow,
  usageOutputTokens,
} from '../channel/usage';
import { t } from '../i18n';
import { logForDebugging } from '../lib/debug';
import type { TuiRuntime } from './contracts/channel-ui';
import type {
  ChatRow,
  SelectionAttachment,
  TodoPanelItem,
  ToolCallView,
  TurnOutcome,
  TurnUsageSummary,
} from './contracts/channel-view';
import type {
  AgentEvent,
  AgentEventMeta,
  AgentEventOf,
  ContentBlockView,
  GoalSnapshot,
  ImageRef,
  UsageDelta,
} from './contracts/events';
import { markChannelReadDirty } from './contracts/read-view';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

/** 已跟踪实时 toast 的通知键（重复项会替换原 toast）。 */
const MAX_KEYED_TOASTS = 32;

/** 短暂的缓冲投递不是可靠的解码速率样本。 */
const MIN_TPS_DECODE_MS = 500;

/** 投影器写入的通道状态切片。 */
export interface ProjectionState extends Mutable<
  Pick<
    TuiRuntime,
    | 'thinkingFold'
    | 'activeToolCount'
    | 'spinnerMode'
    | 'goal'
    | 'contextSegments'
    | 'tokens'
    | 'mainCost'
    | 'model'
    | 'lastUsage'
    | 'turnUsage'
    | 'turnOutcome'
    | 'lastUserText'
    | 'responseChars'
    | 'tps'
    | 'cancelPending'
    | 'working'
    | 'compaction'
    | 'turnStart'
    | 'contextWindow'
    | 'reasoningEffort'
    | 'sessionTitle'
    | 'agentPreset'
    | 'sessionColor'
    | 'costReport'
    | 'workingDirectory'
  >
> {
  rows: ChatRow[];
  tpsSamples: { tps: number; at: number }[];
  todos: TodoPanelItem[];
}

/** 插件自定义条目渲染器（tuiRenderers 接缝），从结构上描述。 */
interface ProjectionRenderer {
  render(
    type: string,
    data: unknown,
  ): { readonly title?: string; readonly lines: readonly unknown[] } | undefined;
}

/** 投影器从其通道所需的一切。 */
interface ChannelProjectionDeps {
  rowIds: { value: number };
  /** 所绑定后端的显示名称；缺省时保留旧版 MOSS 措辞。 */
  backendLabel?: () => string | undefined;
  resetContextWarning(): void;
  checkContextWarning(): void;
  notify: TuiRuntime['notify'];
  /** 后台作业注册表源（MOSS `jobs` 服务镜像）。 */
  jobs: {
    onOutputSeen(id: string, text: string, at?: number): void;
    onStarted(id: string, command: string): void;
  };
  /**
   * 后端无关的 subagent / 后台任务投影
   * （`./activity.ts`）：每个 `subagent.*` / `task.*` / `tasks.snapshot` 事件
   * 以及每个子泳道事件（已设置 `parentCallId`）都会按流
   * 顺序交给它，因此其对话记录卡片会落在委派发生的位置。
   * 子泳道事件永远不会进入主对话记录。缺省时（MOSS 组合中
   * 由专家自行拥有这些事实）= 不转发任何内容。
   */
  activity?: { apply(event: AgentEvent, replaying: boolean): void };
  /**
   * 核心的轨迹折叠：按流顺序处理每个事件，包含子通道
   * 事件（它们的 subagent 生命周期仍映射到父级的
   * 账本上），为 `traceEvents()` 背后的中性原始事件源供数。
   * 缺失（MOSS 组合，其原始历史即为来源）= 不转发
   * 任何内容。
   */
  trajectory?: { observe(event: AgentEvent, replaying: boolean): void };
  inputConvergence: { cancelInFlight: boolean };
  renderer?: ProjectionRenderer;
  /** 已提交消息的 IDE 选择所附带的内容（以持久事件携带的
   *  消息 id 为键），用于用户行的指示行。 */
  selectionAttached(messageId: string): SelectionAttachment | undefined;
  /**
   * `time` 时刻的用量所适用的费率窗口。由拥有定价策略的
   * 后端注入（MOSS：MOSS 高峰时段）；缺失 → 所有
   * 用量都落入 `idle` 分桶。
   */
  pricingWindow?: (time: number) => PricingWindow;
}

const NO_IMAGES: readonly ImageRef[] = [];

/** 每个 `text` 块拼接并去首尾空白后的文本（气泡或卡片主体所显示的内容）。 */
export function textOfBlocks(blocks: readonly ContentBlockView[] | undefined): string {
  // 未知块类型被跳过，绝不致命（v1 仅渲染文本块）。
  return (blocks ?? [])
    .map((block) => (block.type === 'text' ? block.text : ''))
    .join('')
    .trim();
}

export function createChannelProjection(state: ProjectionState, deps: ChannelProjectionDeps) {
  /** 进行中的助手文本行；没有步骤在流式传输时为 `undefined`。 */
  let streaming: ChatRow | undefined;
  /** 进行中的推理行；没有推理在流式传输时为 `undefined`。 */
  let reasoning: ChatRow | undefined;
  /** 本回合封存的推理行。完整模式保持其展开直到
   *  回合结束，同时不让其流式加载动画继续活动。 */
  const sealedReasoning: ChatRow[] = [];
  /** 当前推理行的实际开始时间（定型时给出 durationMs）。 */
  let reasoningStart = 0;
  /** 当前回合的解码吞吐折叠。一步是一次模型调用
   *  加其工具；仅累加首 token → 消息区间，从而将工具
   *  执行和每请求 TTFT 排除在生成速度之外。 */
  let tpsTurn: number | undefined;
  let tpsBeforeTurn: number | undefined;
  let tpsTurnDecodeMs = 0;
  let tpsTurnDecodeTokens = 0;
  let tpsTurnSampled = false;
  let tpsStep:
    | {
        turn: number;
        step: number;
        firstTokenTime: number | undefined;
        outputEstimate: number;
      }
    | undefined;
  /** 当前打开回合的每步 token 贡献（真实或估算）：
   *  命名同一 (turn, step) 的迟到真实用量报告会就地替换
   *  估算值（MOSS 在回复稳定后才计量）。 */
  let tpsTurnSteps: {
    step: number;
    tokens: number;
    estimated: boolean;
  }[];
  /** 最后一个已结束 turn 的折叠结果，保留它是为了在
   *  turn.end 之后迟到的用量仍能修正 tps 读数和推送样本。 */
  let tpsClosedTurn:
    | {
        turn: number;
        decodeMs: number;
        steps: { step: number; tokens: number; estimated: boolean }[];
        endAt: number;
        sample: { tps: number; at: number } | undefined;
      }
    | undefined;
  /** 逐回合用量账本：在 turn.start 时重置，从每条 assistant
   *  消息自身的请求用量累加（消息报告的是逐请求增量，因此
   *  绝不能在其上再加回合级后端报告），在 turn.end 时渲染为
   *  回合摘要行，并保留在 `state.turnUsage` 上供
   *  页脚读数使用。 */
  const turnLedger = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    cacheKnown: false,
    usageSeen: false,
    startedAt: 0,
    model: undefined as string | undefined,
  };
  /** 当前回合内失败并被取代的尝试 id（API 重试）：
   *  使用集合，因为同一失败可能同时从取代者的 attempt.start
   *  和带位置的 attempt.end 观察到。 */
  const turnFailedAttempts = new Set<string>();
  /** 最近一次发出的回合账本的模型：仅当模型变化时（或首个
   *  带模型的回合）该行才显示模型名，因为每回合重复未变的
   *  id 是噪音。命令无论如何都会读取 `model`。 */
  let lastNotedTurnModel: string | undefined;
  /** 按 callId 索引的工具卡片，以便结果可以结算运行中的卡片。 */
  const toolCards = new Map<string, ChatRow>();
  /** 每个已打印的运行中卡片的实时输出尾部（`tool.output`），
   *  按 callId：每个运行中卡片至多一个，随其结果丢弃。 */
  const liveTails = new Map<string, LiveOutputTail>();
  /**
   * 按 callId 保存的 question-presented 调用，持有其原始参数。ask
   * 渲染为交互式面板而非工具卡片，因此其结果
   * 没有需要结算的卡片，但已作答的记录仍属于
   * 对话记录，且必须来自持久化日志（issue #1009），绝不能来自
   * 视图。记住该调用可让结果在实时流以及每次重放
   * （`/resume`、rewind、模型切换）时推导出该记录。
   */
  const askCalls = new Map<string, string>();
  /** 按 callId 索引的待办面板调用（卡片被抑制：面板显示
   *  列表）。其参数被记住，以便失败结果仍能
   *  渲染其错误卡片。否则被拒绝的 TaskUpdate 会
   *  静默消失：面板回滚其乐观变更，而用户
   *  需要看到任务变更从未发生。 */
  const todoCalls = new Map<
    string,
    { name: string; argsJson: string; seq: number; time: number }
  >();
  /** 刚刚结算某个 ok 卡片的 result 的 callId：翻译器从 result 派生的
   *  task feed 仅当该 result 在此处确实结算了一个卡片时
   *  才进入 job 注册表。 */
  let settledCardCallId: string | undefined;
  /**
   * 会话事件实时送达，也可能在重连前后被重放。
   * 重复的已封闭消息不得为同一持久序列号
   * 创建第二个助手行。
   */
  const handledAssistantMessages = new Set<number>();
  const handledUsage = new Set<number>();
  const handledAssistantChunks = new Set<number>();
  /** 一个 agent 一次运行一个请求。持久的步骤边界还使
   *  新挂载的投影器能接受其错过尝试起点的增量。 */
  let openStep: { turn: number; step: number } | undefined;
  let activeAttempt: { attemptId: string; turn: number; step: number } | undefined;
  /** 最近一次 request.header 的模型，durable usage 按它归属模型。replay
   *  会按历史请求逐个还原，因此 /model 切换（reset + replay 整个 seed）
   *  不会把换模型前的用量重估到新模型；旧日志没有 header 时回退
   *  事件发生时的 state.model。 */
  let eventModel: string | undefined;
  /** 后端占用率独立于上次请求的计费用量。 */
  let contextUsage: AgentEventOf<'context.usage'> | undefined;
  const assistantRowsByStep = new Map<string, ChatRow>();
  /** 活动流式文本的热路径缓存 (turn, step) → row，使重复的增量跳过
   *  `${turn}:${step}` 字符串分配、map 查找以及两次 `touchRow` 脏写。
   *  在任何行移除、丢弃、结算、重放或重置时清除。 */
  let activeStreamStep: { turn: number; step: number; row: ChatRow } | undefined;
  /**
   * 按助手行携带的 seq 索引：重连可能重放屏幕上已有行的增量
   * 或结算，此时必须复用该行。实时事件
   * 只能看到此投影器自上次重放以来打开或结算的行；
   * 由 "load earlier" 前置的行来自单独的投影，其 seq 可能与
   * 实时行重叠，因此永远不会被匹配。
   */
  const assistantRowsBySeq = new Map<number, ChatRow>();
  const lastTextDelta = new Map<ChatRow, string>();
  /** 回放绘制已定型历史，不带实时平滑显示动画。 */
  let replaying = false;
  // 步骤绑定按 replay/live 命名空间区分：回放的历史回合（h）与
  // 实时回合（l）独立编号——实时翻译器从
  // 较小的回合号重新开始，因此恢复后实时的 (turn=1, step=1) 否则可能
  // 解析到历史助手行并追加/覆盖其文本。
  const stepKey = (turn: number, step: number): string =>
    `${replaying ? 'h' : 'l'}:${turn}:${step}`;
  const touchRow = (row: ChatRow): void => {
    markChannelReadDirty(row);
    markChannelReadDirty(state.rows);
  };
  /** 运行中工具卡的参数流式增量：把 partialJson 追加到 argsFull 并刷新预览。 */
  const applyToolArgsDelta = (callId: string, partialJson: string): void => {
    if (partialJson === '') return;
    const card = toolCards.get(callId);
    if (card?.tool === undefined) return;
    const next = (card.tool.argsFull ?? '') + partialJson;
    card.tool.argsFull = next;
    card.tool.argsText = preview(next, ARGS_PREVIEW_LIMIT);
    touchRow(card);
  };
  /** 最后一条带 key 的通知行（只要它仍在最后就原地更新）。 */
  let keyedNoticeRow: { readonly key: string; readonly row: ChatRow } | undefined;
  /** 每个通知键的实时 toast（重复会替换它）。 */
  const keyedToasts = new Map<string, () => void>();
  const appendRow = (row: ChatRow): void => {
    state.rows.push(row);
    markChannelReadDirty(state.rows);
  };
  const removeRow = (row: ChatRow): void => {
    const index = state.rows.indexOf(row);
    if (index !== -1) {
      state.rows.splice(index, 1);
      markChannelReadDirty(state.rows);
    }
    if (streaming === row) streaming = undefined;
    if (activeStreamStep?.row === row) activeStreamStep = undefined;
    if (reasoning === row) reasoning = undefined;
    if (lastReasoningRow?.row === row) lastReasoningRow = undefined;
    const sealedIndex = sealedReasoning.indexOf(row);
    if (sealedIndex !== -1) sealedReasoning.splice(sealedIndex, 1);
    lastTextDelta.delete(row);
    if (row.seq !== undefined && assistantRowsBySeq.get(row.seq) === row)
      assistantRowsBySeq.delete(row.seq);
  };

  const discardAttempt = (turn: number, step: number): void => {
    const key = stepKey(turn, step);
    const row = assistantRowsByStep.get(key);
    if (row !== undefined && row.seq === undefined) {
      state.responseChars = Math.max(0, state.responseChars - row.text.length);
      removeRow(row);
      assistantRowsByStep.delete(key);
    }
    if (
      activeStreamStep !== undefined &&
      activeStreamStep.turn === turn &&
      activeStreamStep.step === step
    ) {
      activeStreamStep = undefined;
    }
    if (
      lastReasoningRow !== undefined &&
      lastReasoningRow.turn === turn &&
      lastReasoningRow.step === step &&
      lastReasoningRow.row.seq === undefined
    ) {
      removeRow(lastReasoningRow.row);
    }
    if (activeAttempt !== undefined && activeAttempt.turn === turn && activeAttempt.step === step)
      activeAttempt = undefined;
    if (tpsStep !== undefined && tpsStep.turn === turn && tpsStep.step === step) {
      tpsStep.firstTokenTime = undefined;
      tpsStep.outputEstimate = 0;
    }
    updateSpinnerMode();
  };

  /** 实时增量由后端的流围栏排序，必须保持
   * 字节精确。带位置（遗留持久）增量则可能在
   * 重连/代理重放后重复累积前缀。 */
  const appendTextDelta = (row: ChatRow, delta: string, legacy: boolean): void => {
    if (delta === '') return;
    if (!legacy) {
      row.text += delta;
      touchRow(row);
      return;
    }
    if (lastTextDelta.get(row) === delta) return;
    lastTextDelta.set(row, delta);
    if (delta.startsWith(row.text)) {
      row.text = delta;
      touchRow(row);
      return;
    }
    const maxOverlap = Math.min(row.text.length, delta.length, 4096);
    for (let size = maxOverlap; size > 0; size--) {
      if (row.text.endsWith(delta.slice(0, size))) {
        row.text += delta.slice(size);
        touchRow(row);
        return;
      }
    }
    row.text += delta;
    touchRow(row);
  };

  const indexAssistantRow = (row: ChatRow): void => {
    if (row.seq !== undefined) assistantRowsBySeq.set(row.seq, row);
  };

  const openStreaming = (seq?: number): ChatRow => {
    // `fresh` 是仅限 LIVE 的声明（channel-view.ts）：回放批次折叠
    // 会话自身持久增量通过同一工厂，而回放的
    // 声称新鲜的行会让会话记录从头开始逐字打印历史
    // 每次恢复时它的第一个字符。
    streaming = {
      id: deps.rowIds.value,
      kind: 'assistant',
      text: '',
      streaming: true,
      fresh: !replaying,
      ...(seq !== undefined ? { seq } : {}),
    };
    deps.rowIds.value += 1;
    appendRow(streaming);
    indexAssistantRow(streaming);
    return streaming;
  };

  const ensureStreaming = (seq?: number): ChatRow => {
    if (streaming !== undefined) return streaming;
    // 重连可能会在封存消息被……之后回放第一个 delta
    // 已经观察到。复用那条持久行，而不是开启第二个
    // 同一事件序列的助手气泡。
    const existing = seq === undefined ? undefined : assistantRowsBySeq.get(seq);
    if (existing !== undefined) {
      existing.streaming = true;
      touchRow(existing);
      streaming = existing;
      return existing;
    }
    return openStreaming(seq);
  };

  /** 以 (turn, step) 为键的最新推理行，使恢复的
   *  步骤中途流能复活回放所封存的行（崩溃遗留尾部：回放
   *  折叠了部分行，而实时续传增量否则会
   *  为同一步骤再开一行，把一个思考块拆成
   *  两半）。 */
  let lastReasoningRow: { row: ChatRow; turn: number; step: number } | undefined;

  const ensureReasoning = (seq?: number, turn?: number, step?: number): ChatRow => {
    if (reasoning === undefined) {
      // 同一步骤复活：封存行是本步骤的思考——继续
      // 它（durationMs 通过 reasoningStart 回溯携带过来）。
      if (
        lastReasoningRow !== undefined &&
        turn !== undefined &&
        lastReasoningRow.turn === turn &&
        lastReasoningRow.step === step
      ) {
        reasoning = lastReasoningRow.row;
        reasoning.streaming = true;
        reasoning.thinkingOpen = false;
        touchRow(reasoning);
        const sealedIdx = sealedReasoning.indexOf(reasoning);
        if (sealedIdx !== -1) sealedReasoning.splice(sealedIdx, 1);
        reasoningStart = Date.now() - (reasoning.durationMs ?? 0);
        logForDebugging('thinking: revived sealed reasoning row for same step');
        return reasoning;
      }
      reasoningStart = Date.now();
      reasoning = {
        id: deps.rowIds.value,
        kind: 'reasoning',
        text: '',
        streaming: true,
        ...(seq !== undefined ? { seq } : {}),
      };
      deps.rowIds.value += 1;
      appendRow(reasoning);
      logForDebugging('thinking: reasoning row open (expanded)');
    }
    if (turn !== undefined && step !== undefined) {
      lastReasoningRow = { row: reasoning, turn, step };
    }
    return reasoning;
  };

  /** 在模型越过思考阶段的瞬间（回答的第一个文本 token 或一次工具调用）
   *  就落定实时推理，而不是等到消息落定（步骤结束）。长回复会在消息
   *  封存之前很早把思考块推入终端回滚区，而回滚区的行无法
   *  重绘（光标无法到达），因此过晚的折叠会在窗口上方留下
   *  过时的未折叠预览。在思考块仍位于实时窗口时折叠，
   *  可将收缩保持在 diff 引擎可达的区域内。完整模式会单独
   *  保持已落定块打开，使其 spinner 能立即停止。 */
  const settleLiveReasoning = (where: string): void => {
    if (reasoning === undefined) return;
    const duration = Math.max(0, Date.now() - reasoningStart);
    reasoning.durationMs = duration;
    reasoning.streaming = false;
    reasoning.thinkingOpen = state.thinkingFold === 'full';
    touchRow(reasoning);
    sealedReasoning.push(reasoning);
    reasoning = undefined;
    logForDebugging(`thinking: folded at ${where} (${duration}ms)`);
  };

  const settleStreaming = (): void => {
    if (streaming !== undefined) {
      streaming.streaming = false;
      touchRow(streaming);
    }
    streaming = undefined;
    activeStreamStep = undefined;
    const folded = sealedReasoning.length + (reasoning !== undefined ? 1 : 0);
    for (const row of sealedReasoning) {
      row.streaming = false;
      row.thinkingOpen = false;
      touchRow(row);
    }
    sealedReasoning.length = 0;
    if (reasoning !== undefined) {
      reasoning.streaming = false;
      reasoning.thinkingOpen = false;
      reasoning.durationMs = Math.max(0, Date.now() - reasoningStart);
      touchRow(reasoning);
    }
    reasoning = undefined;
    if (folded > 0) logForDebugging(`thinking: folded ${folded} reasoning row(s) at turn settle`);
  };

  /**
   * 将一个已作答的 question-presented 结果投影到对话记录中。
   *
   * 行结构复用 `pushLocal` 的输出（`local` 标题 + 每行一个
   * `local-output`），因此渲染、预览裁剪以及本地
   * 行的折叠豁免都保持现有行为。失败的 ask
   * 会渲染日志自身的错误文本——绝不编造答案（该 ask
   * 已被取消/中止，因此没有人做出任何选择）。
   */
  const projectAskResult = (event: AgentEventOf<'tool.result'>, rawArguments: string): void => {
    const append = (record: { title: string; lines: readonly string[] }): void => {
      appendRow({ id: deps.rowIds.value, kind: 'local', text: record.title, seq: event.seq });
      deps.rowIds.value += 1;
      for (const line of record.lines) {
        appendRow({
          id: deps.rowIds.value,
          kind: 'local-output',
          text: preview(line, LOCAL_OUTPUT_LIMIT),
          seq: event.seq,
        });
        deps.rowIds.value += 1;
      }
    };
    if (event.isError) {
      append({ title: event.errorText ?? '', lines: [] });
      return;
    }
    const answers = parseQuestionRecordAnswers(event.text);
    // 没有可解析的答案（不可解析的持久负载，或较旧的宿主）：
    // `answers: []` 仍会给出标题，因此记录内容显示一个
    // 发生了问卷，而不是静默丢弃该事实。
    append(buildQuestionRecord(parseQuestionRecordQuestions(rawArguments), answers ?? []));
  };

  /** 根据实时的行/工具状态重新计算加载动画阶段。 */
  const updateSpinnerMode = (): void => {
    if (state.activeToolCount > 0) {
      state.spinnerMode = 'tool-use';
    } else if (reasoning !== undefined) {
      // 只有实时推理计入：已封存的行保持 streaming=true 以
      // 在轮次结束前展开转录，但模型已越过思考阶段。
      state.spinnerMode = 'thinking';
    } else if (streaming !== undefined) {
      state.spinnerMode = 'responding';
    } else {
      state.spinnerMode = 'requesting';
    }
  };

  /** 将一次目标变更折叠进 channel 的目标投影。 */
  const applyGoalChange = (
    operation: string,
    goal: GoalSnapshot | undefined,
    roundsStarted: number | undefined,
  ): void => {
    if (operation === 'clear') {
      state.goal = undefined;
    } else if (goal !== undefined) {
      state.goal = {
        ...goal,
        roundsStarted: roundsStarted ?? state.goal?.roundsStarted ?? 0,
      };
    }
  };

  type Delta = AgentEventOf<'assistant.delta'>['delta'];
  /** 单个 delta 是否推进首 token/解码边界。 */
  const isTokenDelta = (delta: Delta): boolean => {
    switch (delta.kind) {
      case 'text':
      case 'reasoning':
        return delta.text !== '';
      case 'tool-args':
        return delta.partialJson !== '' || delta.name !== undefined;
      default:
        return false;
    }
  };
  /** 实时折叠中一个含 token 增量的分数 token 估算
   *  （按文字系统加权，参见 estimateTokensFraction）：旧的原始字符数
   *  走 chars/4 换算，会低估 CJK 输出约 3 倍。 */
  const tokenDeltaEstimate = (delta: Delta): number => {
    switch (delta.kind) {
      case 'text':
      case 'reasoning':
        return estimateTokensFraction(delta.text);
      case 'tool-args':
        return (
          (delta.name === undefined ? 0 : estimateTokensFraction(delta.name)) +
          estimateTokensFraction(delta.partialJson)
        );
      default:
        return 0;
    }
  };

  /**
   * 已解析 (turn, step) 处的一个流增量。`seq` 仅存在于
   * 带位置的（旧版持久化）增量上，它们使用容忍重叠的合并。
   */
  const renderStreamDelta = (
    turn: number,
    step: number,
    delta: Delta,
    time: number,
    seq?: number,
  ): void => {
    if (delta.kind === 'text') {
      if (delta.text) {
        // 在思考预览仍位于实时窗口时折叠它
        // （参见 settleLiveReasoning）——在此文本增长转录区之前
        // 并将该块推入回滚缓冲区。
        settleLiveReasoning('first text token');
        let row: ChatRow;
        if (
          activeStreamStep !== undefined &&
          activeStreamStep.turn === turn &&
          activeStreamStep.step === step &&
          streaming === activeStreamStep.row
        ) {
          row = activeStreamStep.row;
        } else {
          const key = stepKey(turn, step);
          const existing = assistantRowsByStep.get(key);
          if (existing !== undefined) {
            row = existing;
          } else {
            row = ensureStreaming(seq);
            assistantRowsByStep.set(key, row);
          }
          streaming = row;
          activeStreamStep = { turn, step, row };
        }
        let dirtyMarked = false;
        if (!row.streaming) {
          row.streaming = true;
          touchRow(row);
          dirtyMarked = true;
        }
        const before = row.text.length;
        appendTextDelta(row, delta.text, seq !== undefined);
        if (!dirtyMarked && seq !== undefined && row.text.length === before) {
          touchRow(row);
        }
        state.responseChars += Math.max(0, row.text.length - before);
      }
    } else if (delta.kind === 'reasoning') {
      if (delta.text) {
        const row = ensureReasoning(seq, turn, step);
        appendTextDelta(row, delta.text, seq !== undefined);
      }
    } else if (delta.kind === 'reasoning-tokens') {
      // 思考仅报告为估算的 token 数：
      // 推理行初始无文本并显示实时计数；文本
      // 之后到达的仍在视图中胜出。
      const row = ensureReasoning(seq, turn, step);
      if (row.reasoningTokens !== delta.estimated) {
        row.reasoningTokens = delta.estimated;
        touchRow(row);
      }
    } else if (delta.kind === 'tool-args') {
      applyToolArgsDelta(delta.callId, delta.partialJson);
    }
    const tps = tpsStep;
    if (tps !== undefined && tps.turn === turn && tps.step === step && isTokenDelta(delta)) {
      tps.firstTokenTime ??= time;
      tps.outputEstimate += tokenDeltaEstimate(delta);
      const elapsedMs = Math.max(0, time - tps.firstTokenTime);
      if (elapsedMs > MIN_TPS_DECODE_MS) {
        const decodeMs = tpsTurnDecodeMs + elapsedMs;
        const outputTokens = tpsTurnDecodeTokens + Math.ceil(tps.outputEstimate);
        state.tps = outputTokens / (decodeMs / 1000);
      }
    }
    updateSpinnerMode();
  };

  /**
   * 记录一次模型调用的用量：会话总计、成本分桶、
   * 上下文采样以及当前打开回合的账本。由已稳定的消息
   * 和后端在回复稳定后发送的单独用量报告共享。
   */
  const bookUsage = (
    usage: UsageDelta,
    event: Pick<AgentEventOf<'usage'>, 'time' | 'model'>,
  ): void => {
    state.tokens.input += usage.input ?? 0;
    state.tokens.output += usage.output ?? 0;
    // 缓存拆分总计用于会话成本估算（按命中价计费的输入
    // 对比未缓存输入）—— 持久回放可能缺少它们。
    state.tokens.cacheRead += usage.cacheRead ?? 0;
    state.tokens.cacheWrite += usage.cacheWrite ?? 0;
    // 按请求自身时间进行速率窗口分桶（持久化回放
    // 回放历史事件，因此恢复的会话会按每个请求……
    // 按它实际运行时的速率窗口——会话成本估算
    // 绝不以当前窗口为整个会话计价）。
    const peak = (deps.pricingWindow?.(event.time) ?? 'idle') === 'peak';
    addUsageToBucket(peak ? state.tokens.peak : state.tokens.idle, usage);
    // 主会话费用分桶：计数方式与 tokens 相同，但按事件发生时的模型
    // 归属。replay 用 request.header 还原历史请求模型，旧日志回退
    // channel 模型；换模型不会把历史 token 重估到新模型。
    if (
      (usage.input ?? 0) !== 0 ||
      (usage.output ?? 0) !== 0 ||
      (usage.cacheRead ?? 0) !== 0 ||
      (usage.cacheWrite ?? 0) !== 0
    ) {
      const model = eventModel ?? event.model ?? state.model;
      const cost = state.mainCost[model] ?? emptyCostBuckets();
      addUsageToBucket(peak ? cost.peak : cost.idle, usage);
      state.mainCost[model] = cost;
    }
    // 最近一次请求的用量描述当前上下文：
    // 输入（未缓存）+ 缓存命中都占据该窗口。缓存命中
    // 也驱动状态行的 `cache N` 读数。
    state.lastUsage = {
      input: usage.input ?? 0,
      output: usage.output ?? 0,
      cacheRead: usage.cacheRead ?? 0,
      cacheWrite: usage.cacheWrite ?? 0,
      at: event.time,
    };
    // 轮次账本：每条消息报告其自身请求的增量，因此
    // 总和即该轮总计。传输中缺失的缓存字段保持
    // 缺失（cacheKnown 区分零与未报告）。
    turnLedger.input += usage.input ?? 0;
    turnLedger.output += usage.output ?? 0;
    turnLedger.cacheRead += usage.cacheRead ?? 0;
    turnLedger.cacheWrite += usage.cacheWrite ?? 0;
    if (usage.cacheRead !== undefined || usage.cacheWrite !== undefined)
      turnLedger.cacheKnown = true;
    turnLedger.usageSeen = true;
    if (event.model !== undefined && event.model !== '') turnLedger.model = event.model;
  };

  const applyAssistantMessage = (event: AgentEventOf<'assistant.message'>): void => {
    if (handledAssistantMessages.has(event.seq)) return;
    handledAssistantMessages.add(event.seq);
    // 规范的结算内嵌其完整尝试；较旧的结算
    // 可能会省略仍持久记录在旧版 delta 中的推理内容。
    const canonical = event.canonical;
    const text = textOfBlocks(event.blocks);
    const images = event.images ?? NO_IMAGES;
    const reasoningText = event.blocks
      .map((block) => (block.type === 'reasoning' ? block.text : ''))
      .join('');
    // 后端自身消息锚点超出 seq（MOSS 锚点是
    // seq，因此 MOSS 行不携带）是"加载更早内容"找到持久
    // 折叠行来源的消息。
    const anchor =
      event.anchor === '' || event.anchor === String(event.seq) ? undefined : event.anchor;
    const settledReasoning =
      lastReasoningRow !== undefined &&
      lastReasoningRow.turn === event.turn &&
      lastReasoningRow.step === event.step
        ? lastReasoningRow.row
        : reasoning;
    if (settledReasoning !== undefined) {
      if (reasoningText === '') {
        // 仅计数的思考行（从未记录文本）结算为
        // 它的一行摘要，而不是随空块一起消失。
        if (canonical && settledReasoning.reasoningTokens === undefined)
          removeRow(settledReasoning);
        else if (anchor !== undefined && settledReasoning.anchor === undefined)
          settledReasoning.anchor = anchor;
      } else {
        settledReasoning.text = reasoningText;
        settledReasoning.seq ??= event.seq;
        if (anchor !== undefined) settledReasoning.anchor ??= anchor;
        touchRow(settledReasoning);
      }
    } else if (reasoningText !== '') {
      // 重放和重新附加可能未看到任何推理增量。
      // 插入到实时文本行之前以保留消息块顺序。
      const rebuilt: ChatRow = {
        id: deps.rowIds.value,
        kind: 'reasoning',
        text: reasoningText,
        seq: event.seq,
        ...(anchor === undefined ? {} : { anchor }),
      };
      deps.rowIds.value += 1;
      const textRow = assistantRowsByStep.get(stepKey(event.turn as number, event.step as number));
      const textIndex = textRow === undefined ? -1 : state.rows.indexOf(textRow);
      if (textIndex === -1) appendRow(rebuilt);
      else {
        state.rows.splice(textIndex, 0, rebuilt);
        markChannelReadDirty(state.rows);
      }
    }
    // 仅推理/工具的步骤不发出文本：创建助手行
    // 无论如何都会在转录中留下一个空的 `●` 项目符号。一个已存在的
    // 流式行始终有文本（ensureStreaming 仅在……时到达
    // 非空文本增量），因此只在文本到达时创建一个。
    // 仅当事件携带持久……时才为 step→row 台账建键
    // turn/step；没有它们的消息绝不可碰撞到
    // 上一步的行（裸 `undefined:undefined` 键会使
    // 每个无 turn/step 的消息复用第一个的助手行）。
    const msgTurn = event.turn;
    const msgStep = event.step;
    const msgKey =
      msgTurn !== undefined && msgStep !== undefined ? stepKey(msgTurn, msgStep) : undefined;
    const row =
      (msgKey !== undefined ? assistantRowsByStep.get(msgKey) : undefined) ??
      streaming ??
      (text || images.length > 0
        ? (assistantRowsBySeq.get(event.seq) ?? openStreaming(event.seq))
        : undefined);
    if (row !== undefined && canonical && !text && images.length === 0) {
      removeRow(row);
      if (msgKey !== undefined) assistantRowsByStep.delete(msgKey);
    } else if (row !== undefined) {
      if (msgKey !== undefined) assistantRowsByStep.set(msgKey, row);
      row.seq ??= event.seq;
      indexAssistantRow(row);
      if (anchor !== undefined) row.anchor ??= anchor;
      row.time = event.time;
      if (text || canonical) row.text = text;
      row.images = images.length === 0 ? undefined : images;
      row.streaming = false;
      // 实时稳定保持平滑揭示光标存活（一次性的
      // 非流式交付仍按流绘制）；重放的结算
      // 不得如此，否则 transcript 在打开时会打字机式显示。
      if (!replaying && text) row.fresh = true;
      touchRow(row);
    }
    streaming = undefined;
    activeStreamStep = undefined;
    if (reasoning !== undefined) {
      // 兜底折叠：该步骤结束时没有文本 token 也没有
      // 工具调用（settleLiveReasoning 会更早处理这些，而该块
      // 仍位于可重绘的实时窗口中；这里长回复可能
      // 已经将其推入回滚缓冲区，在那里收缩无法
      // 重绘）。`full` 模式（/settings 选择加入）会保持该块展开
      // 直到轮次稳定；settleStreaming 随后折叠已封存的行。
      reasoning.durationMs = Math.max(0, Date.now() - reasoningStart);
      reasoning.streaming = false;
      reasoning.thinkingOpen = state.thinkingFold === 'full';
      touchRow(reasoning);
      sealedReasoning.push(reasoning);
      logForDebugging(`thinking: step sealed (${reasoning.durationMs}ms), expanded until turn/end`);
    }
    reasoning = undefined;
    if (
      activeAttempt !== undefined &&
      activeAttempt.turn === event.turn &&
      activeAttempt.step === event.step
    )
      activeAttempt = undefined;
    updateSpinnerMode();
    const usage = event.usage;
    if (usage !== undefined) bookUsage(usage, event);
    const tpsMessageStep = tpsStep;
    // 只有可靠的时间段进入速率账本，包括延迟用量
    // 对账。上述计费仍包含每个已投递的 token。
    if (
      tpsTurn === event.turn &&
      tpsMessageStep !== undefined &&
      tpsMessageStep.turn === event.turn &&
      tpsMessageStep.step === event.step &&
      tpsMessageStep.firstTokenTime !== undefined &&
      event.time - tpsMessageStep.firstTokenTime > MIN_TPS_DECODE_MS
    ) {
      const reported = usageOutputTokens(usage);
      const outputTokens =
        reported ??
        (tpsMessageStep.outputEstimate > 0 ? Math.ceil(tpsMessageStep.outputEstimate) : undefined);
      const decodeMs = Math.max(0, event.time - tpsMessageStep.firstTokenTime);
      tpsTurnDecodeMs += decodeMs;
      if (outputTokens !== undefined) {
        tpsTurnDecodeTokens += outputTokens;
        tpsTurnSampled = true;
        if (tpsTurnDecodeMs > 0) {
          state.tps = tpsTurnDecodeTokens / (tpsTurnDecodeMs / 1000);
        }
      }
      // 后端可以在没有任何内容增量的情况下发出隐藏生成信号。
      // 保留其计时跨度供后续使用，而不采样零速率。
      tpsTurnSteps = [
        ...tpsTurnSteps.filter((step) => step.step !== event.step),
        { step: event.step, tokens: outputTokens ?? 0, estimated: reported === undefined },
      ];
    }
    if (
      tpsMessageStep !== undefined &&
      tpsMessageStep.turn === event.turn &&
      tpsMessageStep.step === event.step
    ) {
      tpsStep = undefined;
    }
    // 上下文条分段：助手文本和
    // 助手片段中的工具调用，思考内容单独处理。
    for (const block of event.blocks) {
      if (block.type === 'text' && block.text) {
        state.contextSegments.assistant += estimateTokens(block.text);
      } else if (block.type === 'reasoning' && block.text) {
        state.contextSegments.thinking += estimateTokens(block.text);
      }
    }
  };

  const applyUserMessage = (event: AgentEventOf<'user.message'>): void => {
    // 压缩检查点渲染为折叠摘要，而不是
    // 随其他注入上下文一起消失。
    if (event.source === 'compaction') {
      const summary = event.text;
      appendRow({ id: deps.rowIds.value, kind: 'notice', text: t('compact-done') });
      deps.rowIds.value += 1;
      if (summary) {
        appendRow({
          id: deps.rowIds.value,
          kind: 'compact',
          text: summary,
          ...(event.compactPreview === undefined ? {} : { compactPreview: event.compactPreview }),
        });
        deps.rowIds.value += 1;
      }
      // 部分检查点无法识别被移除的段组合。保留
      // 启发式组合保持不变，而不是把摘要大小视为
      // 作为净增量；宿主计量器对占用情况仍具有权威性。
      if (event.compactionScope === 'partial') {
        deps.resetContextWarning();
        return;
      }
      // 检查点替换整个压缩前表面。占用
      // 此处无需 chars/4 重写：MOSS 宿主的 token 计量器会折叠此
      // 同一事件，并按其记录的影子价格重新定价该表面（
      // 通道的 `contextOccupancy` 在检查点落地的那一刻下降），
      // 而衡量压缩窗口的后端会在……上报告它
      // `compaction.end`（下方 `postTokens`）。`tokens.*` 是累计的
      // 会话计数器，且绝不会被压缩重写。
      //
      // 分段条保留其自身的启发式构成（系统 + 
      // 摘要提示）：它描述表面由什么组成，从不描述
      // 占用总数。
      state.contextSegments = {
        system: state.contextSegments.system,
        prompt: estimateTokens(summary),
        assistant: 0,
        thinking: 0,
        tools: 0,
      };
      // 锁存必须释放：压缩是针对低……的补救措施
      // 上下文，因此警告必须能够在之后再次触发。
      deps.resetContextWarning();
      return;
    }
    // 后端记录为输入的命令输出（MOSS：`!!` 输出
    // 发送给模型）：实时情况下，通道已显示该命令
    // 及其输出；回放会恢复输出行。后端命令
    // 自行作答（`/usage`、`/diff`）在通道侧没有回显，并且
    // 将其记录标记为 `displayLive`，以便实时阶段也会绘制它。
    if (event.source === 'command-output') {
      if ((replaying || event.displayLive === true) && event.text !== '') {
        if (event.displayLive === true) {
          // 后端命令自身的报告（`/usage` 窗口、git diff）：
          // 与 `pushLocal` 用于注册表报告相同的受限形态——200
          // 行、64K UTF-16 单元、每行 4000 单元格、剥离 ANSI/C0、
          // 保留缩进和空行；尾随换行不算一行。
          const report = cleanCommandReport(event.text);
          // 仅终结符报告没有可绘制内容：单独标题行
          // 会被读作渲染失败。channel 侧 sink 保留
          // 相同的守卫，因此两种形态保持一致。
          if (report.lines.length === 0 && !report.truncated) return;
          // `local` 标题是 `trimLocalRows` 所依赖的块边界
          // （并告知读者哪个命令产生了该报告）。`label`
          // 是中性事件字段，因此采用与……相同的渲染净化器
          // 主体而非原样到达行；清理
          // 为空时回退到中性标题，而不是绘制一个
          // 空行。
          const title =
            cleanRenderText(event.label ?? '', NOTICE_CELLS) || t('command-output-title');
          trimLocalRows(state.rows, report.lines.length + 1 + Number(report.truncated));
          appendRow({ id: deps.rowIds.value, kind: 'local', text: title, seq: event.seq });
          deps.rowIds.value += 1;
          for (const line of report.lines) {
            // `cleanCommandReport` 已按单元格限制了该行；这
            // 调用只规范化换行符和空行（65K 限制可能
            // 绝不在此截断 — 240 的限制会破坏报告预算）。
            appendRow({
              id: deps.rowIds.value,
              kind: 'local-output',
              text: previewIndented(line, 65_536),
              seq: event.seq,
            });
            deps.rowIds.value += 1;
          }
          if (report.truncated) {
            appendRow({
              id: deps.rowIds.value,
              kind: 'local-output',
              text: t('command-output-truncated'),
              seq: event.seq,
            });
            deps.rowIds.value += 1;
          }
        } else {
          // `!`/`!!` 输出保留 channel 已展示的实时形态
          // （一个扁平化的行）：重放不得与之不一致。
          appendRow({
            id: deps.rowIds.value,
            kind: 'local-output',
            text: preview(event.text, LOCAL_OUTPUT_LIMIT),
            seq: event.seq,
          });
          deps.rowIds.value += 1;
        }
      }
      return;
    }
    // 团队成员发给本会话的消息：独立气泡，标注其
    // 发送者，而不是人类的上一条提示。
    if (event.source === 'team-message') {
      if (event.text === '') return;
      appendRow({
        id: deps.rowIds.value,
        kind: 'user',
        label: 'team-message',
        text: event.text,
        ...(event.sender === undefined ? {} : { sender: event.sender }),
        seq: event.seq,
      });
      state.contextSegments.prompt += estimateTokens(textOfBlocks(event.blocks));
      deps.rowIds.value += 1;
      return;
    }
    // 注入的上下文（plugin/skill/goal 源）不是人类气泡；
    // v1 仅渲染直接的人类提示。
    if (event.source !== 'user') return;
    const text = event.text;
    const images = event.images ?? NO_IMAGES;
    if (text || images.length > 0) {
      // IDE 选择指示器：投递路径记住了此
      // 附加了消息；持久事件携带相同的消息 id。
      // 重放时（会话在新进程中恢复）内存映射
      // 初始为空，因此指示器回退到持久内容
      // 本身：`<attached-file … selection>` 块是……的一部分
      // 持久化消息，因此指示器在重启后仍保留。
      const selectionAttached =
        deps.selectionAttached(event.id) ?? replaySelectionAttachment(event.blocks);
      appendRow({
        id: deps.rowIds.value,
        kind: 'user',
        text,
        ...(images.length === 0 ? {} : { images }),
        ...(selectionAttached === undefined ? {} : { selectionAttached }),
        seq: event.seq,
        // 超出 seq 的原生锚点（MOSS 锚点就是 seq，因此 MOSS
        // 行不携带任何内容）正是后端回退所需的。
        ...(event.anchor === '' || event.anchor === String(event.seq)
          ? {}
          : { anchor: event.anchor }),
      });
      state.lastUserText = text || t('transcript-image-message', { count: images.length });
      // 上下文估算计入发送给模型的所有内容：输入的
      // 文本和 `@` 提及附件块。
      state.contextSegments.prompt += estimateTokens(textOfBlocks(event.blocks));
      deps.rowIds.value += 1;
    }
  };

  const applyToolCall = (event: AgentEventOf<'tool.call'>): void => {
    const presentation = event.presentation;
    // 呈现问题的调用渲染为交互式问卷
    // 面板，而不是工具卡片：模型停在这里等待人类，
    // 因此没有运行中卡片、没有活动工具 spinner、没有参数噪音在
    // 转录区中。只记住参数：配对的结果
    // 从它们投影出已应答记录（issue #1009），因此 `/resume`、
    // 回退和重放会像其他所有……一样从持久化日志重建它
    // 对话记录行。
    if (presentation?.card === 'question') {
      askCalls.set(event.callId, event.argsJson);
      return;
    }
    // 子代理委托渲染为实时子代理卡片，因此原始的 args/result 卡片只会重复它。该
    // 调用仍在运行；仅其转录渲染被抑制。
    // 子代理 reducer 拥有待定描述，包括在
    // 当此对话记录停靠时。
    if (presentation?.card === 'subagent') return;
    // 待办列表写入会在 todo 面板中渲染（后端发出
    // 与其一起 `todo.write`）；卡片会重复该列表。该调用
    // 被记住，以便其结果仍可显示失败卡片。
    if (presentation?.card === 'todo') {
      todoCalls.set(event.callId, {
        name: event.name,
        argsJson: event.argsJson,
        seq: event.seq,
        time: event.time,
      });
      return;
    }
    // 导致工具调用的推理已是完成的思考：折叠预览
    // 现在，在工具卡片让转录超过它之前（见
    // settleLiveReasoning）。
    settleLiveReasoning('tool call');
    const card: ChatRow = {
      id: deps.rowIds.value,
      kind: 'tool',
      text: '',
      seq: event.seq,
      // 平滑显示参与标志：实时卡片会以动画呈现其主体；
      // 回放的卡片（恢复/回退）完整绘制。
      fresh: !replaying,
      tool: {
        callId: event.callId,
        name: event.name,
        argsText: preview(event.argsJson, ARGS_PREVIEW_LIMIT),
        argsFull: event.argsJson,
        status: 'running',
        callView: presentation as ToolCallView | undefined,
        startedAt: Date.now(),
      },
    };
    deps.rowIds.value += 1;
    toolCards.set(event.callId, card);
    appendRow(card);
    state.activeToolCount += 1;
    state.contextSegments.assistant += estimateTokens(`${event.name}${event.argsJson}`);
    updateSpinnerMode();
  };

  const applyToolResult = (event: AgentEventOf<'tool.result'>): void => {
    const callId = event.callId;
    const card = toolCards.get(callId);
    const askArguments = askCalls.get(callId);
    // 没有卡片的调用通常是呈现过问题的调用（见上）。它的
    // 交互在面板中，但其结果仍属于
    // 记录内容，在此从持久化日志投影：在……之前被消费
    // 卡片分支，使两者绝不会同时触发；并删除它，使重复的
    // 同一结果的回放不会使记录翻倍。
    if (card === undefined && askArguments !== undefined) {
      projectAskResult(event, askArguments);
      askCalls.delete(callId);
      return;
    }
    const suppressedTodo = todoCalls.get(callId);
    if (suppressedTodo !== undefined) {
      todoCalls.delete(callId);
      // 成功留在面板中；只有失败需要可见卡片。
      if (event.isError) {
        settleLiveReasoning('tool call');
        const errorCard: ChatRow = {
          id: deps.rowIds.value,
          kind: 'tool',
          text: '',
          seq: suppressedTodo.seq,
          fresh: !replaying,
          tool: {
            callId,
            name: suppressedTodo.name,
            argsText: preview(suppressedTodo.argsJson, ARGS_PREVIEW_LIMIT),
            argsFull: suppressedTodo.argsJson,
            status: 'error',
            callView: undefined,
            startedAt: suppressedTodo.time,
            errorText: event.errorText ?? '',
          },
        };
        deps.rowIds.value += 1;
        appendRow(errorCard);
        state.contextSegments.tools += estimateTokens(event.errorText ?? '');
      }
      return;
    }
    if (card === undefined || card.tool === undefined) return;
    // 结果携带正式记录的输出：实时尾部消失（被删除，
    // 而非设为 undefined，因此从未打印的卡片保持其形状）。
    if (liveTails.delete(callId)) {
      delete card.tool.liveOutput;
      delete card.tool.liveOutputDropped;
    }
    const images = event.images ?? NO_IMAGES;
    card.images = images.length === 0 ? undefined : images;
    card.tool.durationMs = Math.max(0, Date.now() - card.tool.startedAt);
    if (event.isError) {
      card.tool.status = 'error';
      const errorText = event.errorText ?? '';
      card.tool.errorText = errorText;
      state.contextSegments.tools += estimateTokens(errorText);
    } else {
      card.tool.status = 'ok';
      const result = event.text;
      card.tool.resultText = result ? preview(result, RESULT_PREVIEW_LIMIT) : undefined;
      // 运行期间已被窗口上限折叠的卡片只保留其
      // 预览：foldRows 会丢弃完整负载，展示视图
      // 有意为之（持久记录在 loadOlder 时重新推导它们），因此
      // 延迟结果不得将它们重新附加到折叠线之后。
      if (card.folded !== true) {
        card.tool.resultFull = result || undefined;
        // 工具自身的结算状态视图（已应用 diff、终端输出、
        // 已读内容……）优先于原始文本正文。
        card.tool.resultView = event.presentation;
      }
      state.contextSegments.tools += estimateTokens(result);
      settledCardCallId = callId;
    }
    state.activeToolCount = Math.max(0, state.activeToolCount - 1);
    // 卡片已定型：后续事件不会按 callId 查找它，因此丢弃
    // 索引条目。卡片本身留在 state.rows 中（受 MAX_ROWS + 限制
    // foldRows，它也会丢弃折叠项的完整 args/result 负载
    // 卡片）。
    toolCards.delete(callId);
    touchRow(card);
    updateSpinnerMode();
  };

  /**
   * 运行中卡片的一个实时输出块：追加到其有界尾部
   * （`./live-output.ts`）并发布到该行。只有该行会变化
   * （读取视图将其标记为脏），因此只有运行中的卡片会重新渲染。
   * 如果某个调用在此处没有运行中的卡片（未知、已结算、被窗口上限折叠，
   * 或是被抑制的问题/待办/子代理调用），其输出块会被
   * 忽略。
   */
  const applyToolOutput = (event: AgentEventOf<'tool.output'>): void => {
    const card = toolCards.get(event.callId);
    if (
      card?.tool === undefined ||
      card.tool.status !== 'running' ||
      card.folded === true ||
      event.text === ''
    )
      return;
    const tail = appendLiveOutput(liveTails.get(event.callId), event.text);
    liveTails.set(event.callId, tail);
    card.tool.liveOutput = tail.text;
    if (tail.dropped > 0) card.tool.liveOutputDropped = tail.dropped;
    touchRow(card);
  };

  /** 由单个工具结果派生的任务馈送，仅当该结果在此处
   *  结算了一个 ok 卡片时才进入 job 注册表（见 settledCardCallId）。 */
  const taskFeedAdmitted = (callId: string | undefined): boolean =>
    callId === undefined || callId === settledCardCallId;

  const applyTurnEnd = (event: AgentEventOf<'turn.end'>): void => {
    // 后端报告的会话成本（累计值，例如 MOSS
    // `total_cost_usd`）替换之前的报告；MOSS 不报告。
    if (event.cost !== undefined) state.costReport = event.cost;
    if (activeAttempt !== undefined) discardAttempt(activeAttempt.turn, activeAttempt.step);
    openStep = undefined;
    deps.inputConvergence.cancelInFlight = false;
    state.cancelPending = false;
    settleStreaming();
    state.working = false;
    state.activeToolCount = 0;
    if (tpsTurn !== undefined && tpsTurn === event.turn) {
      let sample: { tps: number; at: number } | undefined;
      if (tpsTurnSampled && tpsTurnDecodeMs > 0) {
        const turnTps = tpsTurnDecodeTokens / (tpsTurnDecodeMs / 1000);
        state.tps = turnTps;
        sample = { tps: turnTps, at: event.time };
        state.tpsSamples.push(sample);
        if (state.tpsSamples.length > 500) state.tpsSamples.shift();
      } else {
        // 当没有已完成的……时，不要留下 chars/4 的实时估算
        // 本轮存在解码样本。
        state.tps = tpsBeforeTurn;
      }
      // 让已结束轮次的折叠多保留一轮：掉队的用量报告
      // （MOSS 可能在 turn/completed 之后才交付最终计量）仍
      // 通过它修正 tps 读数和刚推送的样本。
      tpsClosedTurn =
        tpsTurnSteps.length > 0
          ? {
              turn: event.turn,
              decodeMs: tpsTurnDecodeMs,
              steps: tpsTurnSteps,
              endAt: event.time,
              sample,
            }
          : undefined;
      tpsTurn = undefined;
      tpsStep = undefined;
      tpsTurnSteps = [];
      tpsTurnDecodeMs = 0;
      tpsTurnDecodeTokens = 0;
      tpsTurnSampled = false;
    }
    // 占用情况在每个轮次结束时都会评估，而不仅是在完成的轮次：
    // 使窗口溢出的请求正是那个其轮次
    // 以错误结束（它完全不写入成功用量样本），而
    // 中止的轮次仍已扩展表面。重放会排空恢复的
    // 会话历史通过投影器；其总计描述过去，
    // 不是实时的上下文偏低状态。
    if (!replaying) deps.checkContextWarning();
    const reason = event.reason;
    // 轮次账本 → 摘要行 + 页脚快照。渲染为该轮次的
    // 最后一行（位于结束该轮次的中断/通知之后），因此账本
    // 读起来像对刚刚发生之事的记述。一个没有
    // 带用量的消息不发出任何内容（未测量到任何东西），而
    // 完全成功的零用量轮次也保持静默。
    const outcome: TurnOutcome =
      reason.kind === 'completed'
        ? 'completed'
        : reason.kind === 'aborted' && reason.cause === 'disposed'
          ? 'stopped'
          : reason.kind === 'aborted' || reason.kind === 'interrupted'
            ? 'interrupted'
            : 'error';
    // 该轮次的终止状态由关闭原因本身投影，
    // 不来自下方的账本：未发出任何带用量消息的回合
    // 仍然结束了（且可能失败或被取消），而账本
    // 只为测量了某些内容的回合写入。任何询问
    // "刚结束的轮次如何关闭"读取这里，因此无用量
    // 失败绝不会继承上一轮的 `completed`——也不会让
    // 第一轮后面什么都没有。
    state.turnOutcome = outcome;
    const emitTurnSummary = (): void => {
      if (!turnLedger.usageSeen) return;
      const total =
        turnLedger.input + turnLedger.output + turnLedger.cacheRead + turnLedger.cacheWrite;
      if (outcome === 'completed' && total === 0 && turnFailedAttempts.size === 0) return;
      const summary: TurnUsageSummary = {
        input: turnLedger.input,
        output: turnLedger.output,
        cacheRead: turnLedger.cacheRead,
        cacheWrite: turnLedger.cacheWrite,
        cacheKnown: turnLedger.cacheKnown,
        retries: turnFailedAttempts.size,
        durationMs: Math.max(0, event.time - turnLedger.startedAt),
        ...(turnLedger.model === undefined ? {} : { model: turnLedger.model }),
        ...(turnLedger.model === undefined || turnLedger.model === lastNotedTurnModel
          ? {}
          : { noteModel: true }),
        ...(state.reasoningEffort === undefined ? {} : { effort: state.reasoningEffort }),
        outcome,
      };
      if (turnLedger.model !== undefined) lastNotedTurnModel = turnLedger.model;
      state.turnUsage = summary;
      appendRow({ id: deps.rowIds.value, kind: 'turn-summary', text: '', turnUsage: summary });
      deps.rowIds.value += 1;
    };
    if (reason.kind === 'completed') {
      emitTurnSummary();
      return;
    }
    if (reason.kind === 'aborted' && reason.cause === 'disposed') {
      appendRow({ id: deps.rowIds.value, kind: 'notice', text: t('session-stopped') });
      deps.rowIds.value += 1;
      emitTurnSummary();
      return;
    }
    if (reason.kind === 'aborted' || reason.kind === 'interrupted') {
      // 用户取消会以 `aborted` 关闭轮次；`interrupted` 仅
      // 出现在崩溃孤儿轮次中。两条用户中断路径
      // 渲染为独立的暗淡行。
      const backend = deps.backendLabel?.();
      appendRow({
        id: deps.rowIds.value,
        kind: 'interrupt',
        ...(backend ? { interruptBackend: backend } : {}),
        text:
          t('interrupted-by-user') +
          (backend ? t('interrupted-ask-backend', { name: backend }) : t('interrupted-ask-next')),
      });
      deps.rowIds.value += 1;
      emitTurnSummary();
      return;
    }
    // 通知渲染为单行 Divider 标题：错误消息
    // 可能携带换行/控制字符，而内嵌的 \n 会把分隔线拆
    // 跨多行。cleanRenderText 是渲染路径的单行约定
    // （sessionTree 的 preview() 对树做同样的折叠）。
    const label = reason.kind === 'other' ? reason.label : reason.kind;
    const detail = reason.kind === 'error' ? cleanRenderText(reason.message, NOTICE_CELLS) : '';
    appendRow({
      id: deps.rowIds.value,
      kind: 'notice',
      text: `turn ${label}${detail ? ` · ${detail}` : ''}`,
    });
    deps.rowIds.value += 1;
    emitTurnSummary();
    // 历史失败通知属于上方的 transcript 行；
    // 在每次 /resume 时将它们重新作为实时 toast 抬起会再次惊扰用户
    // 针对已经结束的轮次。
    if (!replaying)
      deps.notify(t('turn-failed', { detail: detail ? ` · ${detail}` : '' }), {
        color: 'error',
        timeoutMs: 8000,
      });
  };

  const applyEvent = (event: AgentEvent): void => {
    // 轨迹折叠在泳道拆分之前看到每个事件：子节点的
    // 生命周期行属于父级的台账，即使其
    // 折叠内部跳过 assistant/tool 流量（子 lane）。
    deps.trajectory?.observe(event, replaying);
    // 子代理自身的泳道（其助手和工具流量）属于其
    // 卡片和面板，绝不进入主 transcript。
    if (laneOf(event) !== undefined) {
      deps.activity?.apply(event, replaying);
      return;
    }
    switch (event.type) {
      case 'goal.change':
        if (event.operation === 'round') {
          // 已接纳的延续轮次——快照本身未变。
          if (state.goal !== undefined && event.round !== undefined) {
            state.goal = {
              ...state.goal,
              roundsStarted: Math.max(state.goal.roundsStarted, event.round),
            };
          }
          return;
        }
        applyGoalChange(event.operation, event.goal, event.roundsStarted);
        return;
      case 'user.message':
        applyUserMessage(event);
        return;
      case 'step.start':
        openStep = { turn: event.turn, step: event.step };
        if (tpsTurn === event.turn) {
          tpsStep = {
            turn: event.turn,
            step: event.step,
            firstTokenTime: undefined,
            outputEstimate: 0,
          };
        }
        return;
      case 'step.end':
        if (openStep !== undefined && openStep.turn === event.turn && openStep.step === event.step)
          openStep = undefined;
        if (tpsStep !== undefined && tpsStep.turn === event.turn && tpsStep.step === event.step) {
          tpsStep = undefined;
        }
        return;
      case 'assistant.attempt.start':
        // Start 拥有该尝试的 (turn, step)；被取代的尝试
        // 从未落定的会丢失其临时行。
        if (activeAttempt !== undefined) {
          // 在 discardAttempt 之前捕获：清除被取代尝试的
          // 行也会清除 `activeAttempt` ref 本身（其最后一行）。
          const superseded = activeAttempt.attemptId;
          discardAttempt(activeAttempt.turn, activeAttempt.step);
          // 被取代的尝试中途失败（API 重试打开
          // 替换）：它会计入该轮次的重试计数。
          turnFailedAttempts.add(superseded);
        }
        activeAttempt = { attemptId: event.attemptId, turn: event.turn, step: event.step };
        // 后端的输出开始信号包含对……隐藏的生成
        // 文本增量。重放没有可靠的逐项解码时序。
        if (
          !replaying &&
          event.firstTokenTime !== undefined &&
          tpsStep?.turn === event.turn &&
          tpsStep.step === event.step
        ) {
          tpsStep.firstTokenTime ??= event.firstTokenTime;
        }
        return;
      case 'assistant.attempt.end':
        // 带位置的结束是一次失败尝试的持久记录：丢弃该
        // 步骤的临时行，无论是否有实时尝试匹配。
        if (event.turn !== undefined && event.step !== undefined) {
          if (event.outcome !== 'committed') turnFailedAttempts.add(event.attemptId);
          discardAttempt(event.turn, event.step);
          return;
        }
        // 结算拥有文本；被放弃的结束必须丢弃暂定的
        // 即使没有写入持久事件，这些行仍然存在。
        if (activeAttempt?.attemptId !== event.attemptId) return;
        if (event.outcome !== 'committed') {
          turnFailedAttempts.add(activeAttempt.attemptId);
          discardAttempt(activeAttempt.turn, activeAttempt.step);
        }
        activeAttempt = undefined;
        return;
      case 'assistant.delta':
        if (event.seq !== undefined) {
          // 带位置的旧版 delta：其自身持久的 (turn, step)，已去重
          // 按 seq（重连可能回放相同的持久块）。
          if (handledAssistantChunks.has(event.seq)) return;
          handledAssistantChunks.add(event.seq);
          renderStreamDelta(
            event.turn as number,
            event.step as number,
            event.delta,
            event.time,
            event.seq,
          );
          return;
        }
        // 重新附加会从打开的……重建尝试的 (turn, step)
        // 当其起始被错过时的持久步骤。
        if (activeAttempt === undefined && openStep !== undefined) {
          activeAttempt = { attemptId: event.attemptId, ...openStep };
        }
        if (activeAttempt?.attemptId !== event.attemptId) {
          // 参数增量只按 callId 更新卡片，不依赖 attempt 归属（模型未先输出
          // thinking/text 直接调工具时 activeAttempt 可能尚未建立）。
          if (event.delta.kind === 'tool-args')
            applyToolArgsDelta(event.delta.callId, event.delta.partialJson);
          return;
        }
        renderStreamDelta(activeAttempt.turn, activeAttempt.step, event.delta, event.time);
        return;
      case 'assistant.message':
        applyAssistantMessage(event);
        return;
      case 'usage':
        if (handledUsage.has(event.seq)) return;
        handledUsage.add(event.seq);
        bookUsage(event.usage, event);
        // 迟到的真实报告（MOSS 计量器在回复结算后）指明了
        // 它所描述的步骤：在轮次折叠中替换该步骤的估算值，以便
        // 实时 tps 和轮次结束采样读取真实 token，而非猜测值。
        // 同样的交换也服务于最后结束的轮次（滞后于
        // turn.end 会原地修正读数和已推送样本）。
        const real = usageOutputTokens(event.usage);
        const swap = (
          steps: { step: number; tokens: number; estimated: boolean }[],
          decodeMs: number,
        ): number | undefined => {
          const target = steps.find((step) => step.step === event.step && step.estimated);
          if (target === undefined || real === undefined) return undefined;
          target.tokens = real;
          target.estimated = false;
          return steps.reduce((sum, step) => sum + step.tokens, 0);
        };
        if (real !== undefined && tpsTurn === event.turn) {
          const total = swap(tpsTurnSteps, tpsTurnDecodeMs);
          if (total !== undefined) {
            tpsTurnDecodeTokens = total;
            tpsTurnSampled = true;
            if (tpsTurnDecodeMs > 0) state.tps = total / (tpsTurnDecodeMs / 1000);
          }
        } else if (real !== undefined && tpsClosedTurn?.turn === event.turn) {
          const total = swap(tpsClosedTurn.steps, tpsClosedTurn.decodeMs);
          if (total !== undefined && tpsClosedTurn.decodeMs > 0) {
            state.tps = total / (tpsClosedTurn.decodeMs / 1000);
            if (tpsClosedTurn.sample === undefined) {
              tpsClosedTurn.sample = { tps: state.tps, at: tpsClosedTurn.endAt };
              state.tpsSamples.push(tpsClosedTurn.sample);
              if (state.tpsSamples.length > 500) state.tpsSamples.shift();
            } else {
              tpsClosedTurn.sample.tps = state.tps;
            }
          }
        }
        return;
      case 'tool.call':
        applyToolCall(event);
        return;
      case 'tool.result':
        applyToolResult(event);
        return;
      case 'tool.output':
        applyToolOutput(event);
        return;
      case 'task.output':
        // `job_output` 式读取兼作任务卡片的输出供给：
        // 注册表的读取正在消费，并保留给拥有的
        // agent，因此 UI 镜像已经流经……的尾部
        // transcript，而不是轮询任务本身。
        // oxlint-disable-next-line typescript/no-unnecessary-condition -- 持久重放数据可能缺少时间
        if (taskFeedAdmitted(event.callId))
          deps.jobs.onOutputSeen(event.taskId, event.text, event.time ?? Date.now());
        deps.activity?.apply(event, replaying);
        return;
      case 'task.start':
        // 后台启动确认将任务与其工具调用配对，并给出
        // 完整命令（注册表标签是友好描述）。
        if (event.command !== undefined && taskFeedAdmitted(event.callId))
          deps.jobs.onStarted(event.taskId, event.command);
        deps.activity?.apply(event, replaying);
        return;
      case 'subagent.start':
      case 'subagent.progress':
      case 'subagent.end':
      case 'task.update':
      case 'task.end':
      case 'tasks.snapshot':
        deps.activity?.apply(event, replaying);
        return;
      case 'turn.start':
        deps.inputConvergence.cancelInFlight = false;
        state.cancelPending = false;
        state.working = true;
        state.turnOutcome = undefined;
        state.turnStart = Date.now();
        state.responseChars = 0;
        state.spinnerMode = 'requesting';
        // 新的轮次账本：上一轮的摘要保留在
        // `state.turnUsage`（页脚读取它），而此值在累积。
        turnLedger.input = 0;
        turnLedger.output = 0;
        turnLedger.cacheRead = 0;
        turnLedger.cacheWrite = 0;
        turnLedger.cacheKnown = false;
        turnLedger.usageSeen = false;
        turnLedger.startedAt = event.time;
        turnLedger.model = undefined;
        turnFailedAttempts.clear();
        // 保持上一轮可见，直到本轮产生可测量的
        // 解码跨度，同时开始新的加权步骤折叠。
        tpsBeforeTurn = state.tps;
        tpsTurn = event.turn;
        tpsTurnDecodeMs = 0;
        tpsTurnDecodeTokens = 0;
        tpsTurnSampled = false;
        tpsStep = undefined;
        tpsTurnSteps = [];
        tpsClosedTurn = undefined;
        return;
      case 'turn.end':
        applyTurnEnd(event);
        // 前台 subagent 不能比其轮次存活更久（./activity.ts）。
        deps.activity?.apply(event, replaying);
        return;
      case 'context.usage':
        contextUsage = event;
        if (!replaying) deps.checkContextWarning();
        return;
      case 'context.capacity':
        // 后端通告的上下文容量；驱动上下文不足警告。
        state.contextWindow = event.contextWindow;
        return;
      case 'session.ready':
        // 后端对它所打开会话的自身说明：它
        // 实际运行（状态行）以及已知时的上下文窗口。
        if (event.model !== '') state.model = event.model;
        if (event.contextWindow !== undefined) state.contextWindow = event.contextWindow;
        return;
      case 'model.changed':
        if (event.model !== '') state.model = event.model;
        return;
      case 'effort.changed':
        // 后端设置的力度（MOSS 后端上的 `/effort`；MOSS 通过
        // 每次请求通过 `request.header` 到达）。`null` = 清除回
        // 到后端默认值。
        state.reasoningEffort = event.effort ?? undefined;
        return;
      case 'system.prompt':
        // 最新的系统提示持有活动指令（空
        // 渲染会清除它们）；上下文条的系统段跟踪它。
        state.contextSegments.system = estimateTokens(event.text);
        return;
      case 'request.header':
        // 来自调用配置的推理强度读数（状态栏）。
        if (event.effort !== undefined) state.reasoningEffort = event.effort;
        // 该请求的 usage 按这里的 model 计价（replay 时逐请求还原；live 时
        // 与 state.model 同步更新）。header 缺/空 model 时也要清掉上一条
        // header 的值，否则后续 usage 会沿用旧模型进错桶；归属时再回退
        // state.model（旧日志没有 header 时就是这样）。
        eventModel = event.model;
        return;
      case 'session.title':
        state.sessionTitle = event.title;
        return;
      case 'session.color':
        // `/color` 强调色，像标题一样在恢复/回退时重放：最后
        // 写入优先，'' 清除为默认值。
        state.sessionColor = event.color;
        return;
      case 'session.cwd':
        // 持久化目录变更，像标题一样回放：最后一次写入生效。
        state.workingDirectory = event.cwd;
        return;
      case 'todo.write':
        // 快照数组按原样采用（持久记录拥有它）。
        state.todos = event.items as TodoPanelItem[];
        return;
      case 'preset.selected': {
        // 一个转录标记，使重放的日志显示哪种组合
        // 在其后产生了轮次。以……别名下的录制
        // 当前预设显示当前拼写。
        const current = state.agentPreset;
        // `aliases` 跨越后端边界：只信任真正的数组
        // （翻译器缺陷不得将标记变成投影器异常）。
        const aliases: unknown = event.aliases;
        const preset =
          current !== undefined && Array.isArray(aliases) && aliases.includes(current)
            ? current
            : event.preset;
        appendRow({
          id: deps.rowIds.value,
          kind: 'notice',
          text: t('agent-preset-switched', { preset }),
        });
        deps.rowIds.value += 1;
        return;
      }
      case 'compaction.start':
        // 在此处而非手动路径中打开括号，正是
        // 使自动压力压缩也可见。手动
        // 请求已安装自己的可取消行，因此这仅
        // 填补此进程未启动的缺口。回放已确定
        // 历史，而在开始与结束之间被杀的进程会留下一个
        // 日志中未匹配的开始：为它绘制一行会显示一个
        // 没有任何东西会清除的压缩。
        if (!replaying && state.compaction === undefined) {
          state.compaction = {
            // oxlint-disable-next-line typescript/no-unnecessary-condition -- 持久重放数据可能缺少时间
            startedAt: typeof event.time === 'number' ? event.time : Date.now(),
            phase: 'prefill',
            outputChars: 0,
            cancellable: event.cancellable,
          };
        }
        return;
      case 'compaction.progress': {
        const compaction = state.compaction;
        if (compaction !== undefined) {
          state.compaction = {
            ...compaction,
            phase: 'summary',
            outputChars: compaction.outputChars + event.outputChars,
          };
        }
        return;
      }
      case 'compaction.end':
        state.compaction = undefined;
        // 没有检查点的已确认替换（MOSS）会使
        // 旧的组合。仅包围该尝试的宿主会省略此
        // 信号；其记录的检查点负责重置。
        if (event.ok && event.contextReplaced === true) {
          state.contextSegments = {
            system: state.contextSegments.system,
            prompt: estimateTokens(event.summary ?? ''),
            assistant: 0,
            thinking: 0,
            tools: 0,
          };
        }
        // 测量了压缩窗口的后端（MOSS
        // `compact_boundary.post_tokens`）会重新播种占用样本为
        // 它：压缩轮次不发起请求，因此没有这个
        // 回退读取会保持压缩前大小，直到下一次
        // 轮次。MOSS 不报告 `postTokens`（其 token 计量器负责占用）。
        if (event.ok && event.postTokens !== undefined) {
          state.lastUsage = {
            input: event.postTokens,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            at: event.time,
          };
        }
        return;
      case 'custom': {
        // 自定义插件事件（tuiRenderers 接缝）：已注册的渲染器映射
        // 载荷转为文本行：标题作为本地行，正文作为
        // 预览裁剪的本地输出行，与 pushLocal 使用的相同形态。运行
        // 在实时流和回放（恢复/回退）时，因此投影
        // 必须保持全函数；运行时按类型隔离渲染器崩溃。
        if (deps.renderer === undefined) return;
        const rendered = deps.renderer.render(event.nativeType, event.data);
        if (rendered === undefined) return;
        if (rendered.title !== undefined && rendered.title !== '') {
          appendRow({ id: deps.rowIds.value, kind: 'local', text: rendered.title });
          deps.rowIds.value += 1;
        }
        for (const line of rendered.lines) {
          appendRow({
            id: deps.rowIds.value,
            kind: 'local-output',
            text: preview(String(line), LOCAL_OUTPUT_LIMIT),
          });
          deps.rowIds.value += 1;
        }
        return;
      }
      case 'notice': {
        // 后端通知：`info` 是转录事实（暗淡通知行）；
        // `notice` 是短暂提示；`warning`/`error` 两者都是：该行
        // 将解释保留在相关工作旁边，toast 使得
        // 确保它被看到。回放只重绘行，从不显示 toast。
        //
        // `key` 对同一条件的重复项去重（API 重试计数
        // 出现，一个限额警告）：其 toast 会替换该键之前的 toast，
        // 且当该行仍是最后一行时原地更新其行
        // 一个（一旦其他行跟随，新行会保持历史顺序）。
        const text = cleanRenderText(event.text, NOTICE_CELLS);
        if (text === '') return;
        if (event.level !== 'notice') {
          const last = state.rows.at(-1);
          if (
            event.key !== undefined &&
            keyedNoticeRow?.key === event.key &&
            last !== undefined &&
            last === keyedNoticeRow.row
          ) {
            last.text = text;
            touchRow(last);
          } else {
            const row: ChatRow = { id: deps.rowIds.value, kind: 'notice', text };
            appendRow(row);
            deps.rowIds.value += 1;
            keyedNoticeRow = event.key === undefined ? undefined : { key: event.key, row };
          }
        }
        if (!replaying && event.level !== 'info') {
          if (event.key !== undefined) keyedToasts.get(event.key)?.();
          const dismiss = deps.notify(
            text,
            event.level === 'notice'
              ? { timeoutMs: 4000 }
              : { color: event.level, timeoutMs: 8000 },
          );
          if (event.key !== undefined) {
            keyedToasts.delete(event.key);
            keyedToasts.set(event.key, dismiss);
            // 有界：键按条件（一次调用、一次工具使用）划分。
            for (const stale of keyedToasts.keys()) {
              if (keyedToasts.size <= MAX_KEYED_TOASTS) break;
              keyedToasts.delete(stale);
            }
          }
        }
        return;
      }
      // 在转录 reducer 之外拥有：会话状态和待处理
      // 输入由通道绑定，权限/提问由其存储，
      // 以及活动投影对 agent-message 的观察。
      case 'agent.message':
        deps.activity?.apply(event, replaying);
        return;
      case 'session.reset':
      case 'session.status':
      case 'pending.changed':
      case 'tool.progress':
      case 'permission.request':
      case 'permission.settled':
      case 'question.request':
      case 'question.settled':
      case 'mode.changed':
      case 'commands.changed':
      case 'rate-limit':
        return;
      default: {
        // 穷尽性：新增的 AgentEvent 变体必须在上方处理。
        const unhandled: never = event;
        void unhandled;
      }
    }
  };

  /**
   * 折叠一个批次。`replay` 批次是一次完整的历史遍历：序列
   * 号会随替换会话重新开始，因此幂等账本
   * 和步骤/尝试绑定会在它之前重置（旧会话不得
   * 抑制新对话记录中的合法消息），并且它绘制
   * 已结算的历史（没有实时 toast、没有平滑显示、没有未匹配的
   * 压缩行）。
   */
  const apply = (events: readonly AgentEvent[], meta: AgentEventMeta): void => {
    if (!meta.replay) {
      for (const event of events) applyEvent(event);
      return;
    }
    handledAssistantMessages.clear();
    handledUsage.clear();
    contextUsage = undefined;
    handledAssistantChunks.clear();
    openStep = undefined;
    activeAttempt = undefined;
    eventModel = undefined;
    assistantRowsByStep.clear();
    activeStreamStep = undefined;
    lastTextDelta.clear();
    // 重放开始时仍在屏幕上的行继续按 seq 匹配，因此
    // 对已绘制历史的重放会复用它们而不是复制它们。
    // 重放留下的一切都是已结算的历史，因此复用的
    // 行也会丢弃其仅实时的 `fresh` 声明：重新绑定/恢复
    // 否则在已绘制行上的重放会继续打字机式重写它们。
    assistantRowsBySeq.clear();
    let droppedFresh = false;
    for (const row of state.rows) {
      if (row.fresh === true) {
        delete row.fresh;
        // 读视图快照复用上一次……未触及的行
        // 修订，因此丢弃实时声明必须移动此行的脏
        // 修订随之移动——否则面板会继续提供 `fresh: true`。
        markChannelReadDirty(row);
        droppedFresh = true;
      }
      if (row.kind === 'assistant') indexAssistantRow(row);
    }
    // 当数组修订号匹配时整体复用该数组，在任何
    // 行被检查之前；也要移动它，否则上面的行会继续隐藏在
    // 上一个快照。
    if (droppedFresh) markChannelReadDirty(state.rows);
    replaying = true;
    try {
      for (const event of events) applyEvent(event);
    } finally {
      replaying = false;
    }
  };

  /** 忘记每个会话的投影账本（采纳、`/clear`）。 */
  function reset(): void {
    keyedNoticeRow = undefined;
    streaming = undefined;
    activeStreamStep = undefined;
    reasoning = undefined;
    sealedReasoning.length = 0;
    lastReasoningRow = undefined;
    toolCards.clear();
    liveTails.clear();
    askCalls.clear();
    todoCalls.clear();
    settledCardCallId = undefined;
    handledAssistantMessages.clear();
    handledUsage.clear();
    contextUsage = undefined;
    handledAssistantChunks.clear();
    openStep = undefined;
    activeAttempt = undefined;
    eventModel = undefined;
    assistantRowsByStep.clear();
    assistantRowsBySeq.clear();
    lastTextDelta.clear();
    lastNotedTurnModel = undefined;
    tpsTurn = undefined;
    tpsStep = undefined;
    tpsTurnSteps = [];
    tpsClosedTurn = undefined;
    tpsTurnDecodeMs = 0;
    tpsTurnDecodeTokens = 0;
    tpsTurnSampled = false;
  }
  return { apply, reset, settleStreaming, updateSpinnerMode, contextUsage: () => contextUsage };
}
