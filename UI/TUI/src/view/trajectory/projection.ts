// UI/TUI/src/view/trajectory/projection.ts
/**
 * 轨迹投影——把会话事件日志折叠成账本节点。
 *
 * ## 这是什么
 *
 * MOSS 会话日志是数十种事件类型的仅追加流（词汇表随宿主代际增长；折叠
 * 只匹配精确名称，其余一切直接放行）。本模块把它折叠成轨迹场景渲染的
 * 扁平、带回合标注的节点列表，为每个括号对配对（`tool/call` ↔
 * `tool/result`、`step/start` ↔ `step/end`、`llm/retry` ↔
 * `llm/retry-started`、`approval/asked` ↔ `approval/decided`、
 * `compaction/start` ↔ `compaction/end`，以及代码运行器的分发括号——
 * 0.1.5 之前为 `tool/code-dispatch-start` ↔ `tool/code-dispatch`，0.1.5
 * 中更名为 `tool/ptc-dispatch-start` ↔ `tool/ptc-dispatch`，载荷完全相同，
 * 因此两个名称喂给同一折叠），使一行能显示自己的墙钟耗时和结果。
 *
 * ## 增量性
 *
 * 适配器提供不可变的实时会话快照，其元素对象在追加时冻结，并在下一次
 * 追加之前被复用。{@link extendTrajectory} 正是利用这一点：当传入快照
 * 以前缀方式扩展了上一次构建所消费的快照时——通过上一个最后索引处的
 * *对象身份*证明，绝不用 `seq` 算术（分叉可能使其回退）——只折叠新的
 * 尾部。任何其他关系（`/resume`、`/rewind`、`/new` 时切换 agent）都会
 * 从头重建。因此长会话永远不会每帧付出 O(n) 的重新折叠代价，且
 * `verify-trace-projection` 断言增量结果与从头结果在每个切分点上都逐字段
 * 一致。
 *
 * ## 它刻意不做的事
 *
 * 没有任何节点持有派生文本。`detail`/`outcome` 是指向日志已拥有字符串的
 * 引用，视图只扁平化它实际绘制的行（见 {@link previewText}）。完整内容
 * 完全不持有——`seq`/`endSeq` 指向所属事件，供检查器按需重读。
 *
 * 流式时序以两种代际形态进入折叠。0.1.5 之前的日志在存储层打包分块
 * （`text-chunks`、`reasoning-chunks`、`tool-call-chunks`）——这是一种
 * 持久化的*编码*，而非事件词汇：持久化读取器在到达逻辑 Session 日志之前
 * 把这些行展开回 `assistant/chunk` 事件，本折叠直接读取它们的时间戳。
 * 0.1.5 彻底废除了逐 token 事件：紧凑的 `AssistantStreamRecord[]` 内嵌在
 * 落定的 `assistant/message` 中传输（对于提交了失败/重试/取消且未提交
 * 表面消息的尝试，则在 `assistant/attempt` 中传输），折叠通过
 * {@link readAssistantStream} 将其展开到相同的首/末分块时序槽位。尝试不会
 * 增加账本行——它的失败已有对应行（`llm/retry`），取消显示在回合括号上，
 * 且载荷不携带可展示的原因——但它的解码时间是该步骤实际付出的墙钟开销，
 * 因此与已提交消息一样喂入时序槽位。
 */

import {
  asRawEvents,
  isApprovalDenied,
  type RawTrajEvent,
  readApprovalAsked,
  readApprovalDecided,
  readAssistantStream,
  readCommandRun,
  readCompaction,
  readDispatch,
  readHook,
  readModeValue,
  readRequestHeader,
  readRetry,
  readRetryStarted,
  readSubagent,
  readTodos,
} from './guards';
import { BURST_MIN, type TrajKind, type TrajNode, type TrajTokens } from './types';

/** 每步流式时间戳，TTFT 与解码时长的来源。 */
export interface StepTiming {
  /** `step/start` 时间。 */
  readonly startTime: number;
  /**
   * 首次流式模型输出的时间——0.1.5 之前的 `assistant/chunk` 时间，
   * 或嵌入在 `assistant/message` / `assistant/attempt` 中展开的 V3 流的
   * 头部时间。
   */
  firstChunk?: number;
  /** 最后的流式模型输出，来自同样的两个代际来源。 */
  lastChunk?: number;
  /** 步骤关闭时的 `step/end` 时间。 */
  endTime?: number;
}

/**
 * 一个已组装的投影。携带续延所需的一切，因此追加
 * 只折叠其尾部；将每个字段视为归本模块所有。
 */
export interface TrajBuild {
  /** 本次构建消费的快照；下次追加时按引用比较。 */
  readonly source: readonly RawTrajEvent[];
  /** 突发折叠后按日志顺序排列的账本。 */
  readonly nodes: TrajNode[];
  /** 以 `${turn}:${step}` 为键的每步耗时，用于热点聚合。 */
  readonly timing: Map<string, StepTiming>;
  /**
   * 运行计数器，每个事件以 O(1) 维护。
   *
   * 状态行徽标在每一帧聊天中都需要“多少行、多少失败”；
   * 若用扫描推导，会让空闲对话每次重绘都付出
   * O(session) 的代价，而这正是增量折叠
   * 旨在避免的开销。
   */
  readonly counts: TrajCounts;
  /** 未闭合括号与折叠状态；内部使用，但跨追加复用。 */
  readonly state: FoldState;
}

/** 聊天界面每帧读取的轻量会话计数器。 */
interface TrajCounts {
  /** 突发折叠后的账本行。 */
  rows: number;
  /** 以失败告终的行，外加重试序列。 */
  errors: number;
  /** 整个会话中的重试次数。 */
  retries: number;
}

/** 在增量追加之间携带的可变折叠簿记。 */
interface FoldState {
  counts: TrajCounts;
  tools: Map<string, TrajNode>;
  subtools: Map<string, TrajNode>;
  steps: Map<string, TrajNode>;
  turns: Map<number, TrajNode>;
  retries: Map<string, TrajNode>;
  approvals: Map<string, TrajNode>;
  hooks: Map<string, TrajNode>;
  /** 压缩区间不携带观测到的 id——用栈按嵌套关系配对。 */
  compactions: TrajNode[];
  /** 为不携带轮次上下文的事件提供的实时上下文。 */
  turn: number;
  /** 其行已带有消息级用量的 turn：在此之上到达的 turn 级
   *  报告会再次计算相同的 token，不得附加到任何地方
   *  （参见 turn/end 回填）。 */
  tokenTurns: Set<number>;
  /** 实时步骤上下文；在 `step/end` 时清除。 */
  step: number | undefined;
  /** 在首个 `session/end-seed` 之前为 true；标记重放的历史。 */
  seeding: boolean;
  /** 正在折叠的运行的 `${kind}:${name}`，或 undefined。 */
  runKey: string | undefined;
  /** 当前运行的长度。 */
  runCount: number;
  /** 该连续段第一行在 `nodes` 中的索引（或其突发替代项）。 */
  runStart: number;
  /** 该运行的成员，保留以便突发节点可以收养它们。 */
  runMembers: TrajNode[];
}

/** 全新的空折叠状态。 */
function newState(): FoldState {
  return {
    counts: { rows: 0, errors: 0, retries: 0 },
    tools: new Map(),
    subtools: new Map(),
    steps: new Map(),
    turns: new Map(),
    retries: new Map(),
    approvals: new Map(),
    hooks: new Map(),
    compactions: [],
    turn: 0,
    tokenTurns: new Set(),
    step: undefined,
    seeding: true,
    runKey: undefined,
    runCount: 0,
    runStart: -1,
    runMembers: [],
  };
}

/**
 * 为续接克隆折叠状态。
 *
 * 括号映射会被复制，使续接不会修改其输入的簿记——
 * 但 `runMembers` 是有意共享而非复制的：一旦某个 run 达到
 * {@link BURST_MIN}，合成的 burst 节点就会持有那个数组本身，
 * 跨越增量边界的 run 必须继续增长该节点已引用的数组。
 * 在这里复制它会在不报错的情况下把每个 burst 冻结在
 * 追加到达时的长度。
 *
 * 与节点列表本身一样，一次构建只能被消费一次——用不同的尾部
 * 两次扩展同一个 `previous` 是不支持的（这与
 * 既有的 trace 折叠契约一致）。
 */
function cloneState(previous: FoldState): FoldState {
  return {
    // 计数器是共享而非复制的：与 `nodes` 一样，它们属于构建
    // 正在被扩展，且延续必须继续递增相同的
    // 调用方已持有的对象。
    counts: previous.counts,
    tools: new Map(previous.tools),
    subtools: new Map(previous.subtools),
    steps: new Map(previous.steps),
    turns: new Map(previous.turns),
    retries: new Map(previous.retries),
    approvals: new Map(previous.approvals),
    hooks: new Map(previous.hooks),
    compactions: [...previous.compactions],
    turn: previous.turn,
    tokenTurns: new Set(previous.tokenTurns),
    step: previous.step,
    seeding: previous.seeding,
    runKey: previous.runKey,
    runCount: previous.runCount,
    runStart: previous.runStart,
    runMembers: previous.runMembers,
  };
}

/** 读取模型消息内容数组的第一个文本块。 */
function firstText(content: unknown): string | undefined {
  if (!Array.isArray(content)) return undefined;
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const record = block as Record<string, unknown>;
    if (record.type === 'text' && typeof record.text === 'string') return record.text;
  }
  return undefined;
}

/** 从 `assistant/message` 载荷读取 token 记账。 */
function readTokens(usage: unknown): TrajTokens | undefined {
  if (typeof usage !== 'object' || usage === null) return undefined;
  const record = usage as Record<string, unknown>;
  const pick = (key: string): number => {
    const value = record[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : 0;
  };
  const tokens: TrajTokens = {
    input: pick('input'),
    output: pick('output'),
    // reasoning-token 字段随适配器代际而变；两者都接受
    // 拼写，并回退为零，而不是丢弃整个用量。
    think: pick('think') || pick('reasoning'),
    cacheRead: pick('cacheRead'),
    cacheWrite: pick('cacheWrite'),
  };
  const total = tokens.input + tokens.output + tokens.think + tokens.cacheRead + tokens.cacheWrite;
  return total > 0 ? tokens : undefined;
}

/**
 * 将 V3 落定事件中内嵌的流送入该步骤的计时槽。
 *
 * 由 `assistant/message` 和 `assistant/attempt` 共用：两者都携带
 * 其步骤产生的精确计时流，并且都折叠进与 0.1.5 之前日志的
 * `assistant/chunk` 事件所填充相同的首个/最后块槽位。
 * `firstChunk` 采用先到者胜，使 TTFT 锚定到步骤首个可观察输出，
 * 即使重试的尝试在已提交的尝试之前就已流式输出；
 * `lastChunk` 跟踪最新的流记录，因此被放弃的尝试的解码时间
 * 会计入该步骤的成本，而不是被静默丢弃。
 */
function feedStreamTiming(
  timing: ReadonlyMap<string, StepTiming>,
  turn: number,
  step: number,
  data: Record<string, unknown> | undefined,
): void {
  const stream = readAssistantStream(data);
  if (stream === undefined) return;
  const slot = timing.get(`${turn}:${step}`);
  if (slot === undefined) return;
  const first = stream[0] as { time?: number } | undefined;
  const last = stream[stream.length - 1] as { time?: number } | undefined;
  slot.firstChunk ??= first?.time ?? 0;
  slot.lastChunk = last?.time ?? slot.firstChunk;
}

/** 用其自身时长和结果关闭括号节点。 */
function close(
  state: FoldState,
  node: TrajNode | undefined,
  event: RawTrajEvent,
  status: TrajNode['status'],
  errorCode?: string,
): void {
  if (node === undefined) return;
  if (status === 'error' && node.status !== 'error') state.counts.errors += 1;
  node.endSeq = event.seq;
  node.durationMs = Math.max(0, event.time - node.time);
  node.status = status;
  if (errorCode !== undefined) node.errorCode = errorCode;
}

/**
 * 追加一个节点，将 >= {@link BURST_MIN} 个连续同名
 * 工具/子工具调用运行折叠为一个合成突发行。
 *
 * 该运行的成员保持活跃：配对映射仍持有
 * `close(state, )` 在其结果到达时修改的对象本身，突发行按需
 * 从中读取总计。折叠成员关闭时无需重新访问任何内容。
 */
function push(state: FoldState, nodes: TrajNode[], node: TrajNode): void {
  const foldable = node.kind === 'tool' || node.kind === 'subtool';
  const key = foldable ? `${node.kind}:${node.label}` : undefined;

  if (key !== undefined && key === state.runKey) {
    state.runCount += 1;
    state.runMembers.push(node);
    if (state.runCount < BURST_MIN) {
      // 低于折叠阈值时，该运行仍逐调用显示；
      // 只有当运行被证明足够长而成为噪声时，行才会合并。
      nodes.push(node);
      return;
    }
    if (state.runCount === BURST_MIN) {
      // 用单个合成 burst 节点替换该运行的行。头部的
      // 位置被复用，因此周围顺序不受影响；其后的行
      // 不可能存在，因为一次运行按定义就是账本的尾部。
      const head = state.runMembers[0]!;
      nodes.length = state.runStart;
      nodes.push({
        seq: head.seq,
        time: head.time,
        kind: head.kind,
        turn: head.turn,
        step: head.step,
        label: head.label,
        callId: head.callId,
        subCallId: head.subCallId,
        seed: head.seed,
        burst: { name: head.label, members: state.runMembers },
      });
    }
    // 超过 BURST_MIN 后，突发节点已经引用 `runMembers`，它
    // 已追加到上方 —— 无需再做其他。
    return;
  }

  state.runKey = key;
  state.runCount = key === undefined ? 0 : 1;
  state.runStart = nodes.length;
  state.runMembers = key === undefined ? [] : [node];
  nodes.push(node);
}

/** 突发折叠后的行数 — 台账自身的长度。 */
function syncRowCount(state: FoldState, nodes: TrajNode[]): void {
  state.counts.rows = nodes.length;
}

/** 将一个事件折叠进工作构建。 */
function consume(
  state: FoldState,
  nodes: TrajNode[],
  timing: Map<string, StepTiming>,
  event: RawTrajEvent,
): void {
  const data = event.data as Record<string, unknown> | undefined;
  const base = { seq: event.seq, time: event.time, seed: state.seeding || undefined };

  switch (event.type) {
    case 'session/end-seed': {
      // 目前折叠的所有内容都来自重放的种子。重新标记而不是
      // 而不是相信第一次出现：重新播种的日志携带不止
      // 一个，且只有最后一个限定继承的历史。
      for (const node of nodes) node.seed = true;
      state.seeding = false;
      return;
    }

    case 'turn/start': {
      const turn = typeof data?.turn === 'number' ? data.turn : state.turn + 1;
      state.turn = turn;
      state.step = undefined;
      const node: TrajNode = {
        ...base,
        kind: 'turn',
        turn,
        label: `turn ${turn}`,
        status: 'running',
      };
      state.turns.set(turn, node);
      push(state, nodes, node);
      return;
    }

    case 'turn/end': {
      const turn = typeof data?.turn === 'number' ? data.turn : state.turn;
      const open = state.turns.get(turn);
      const reason = data?.reason;
      const kind =
        typeof reason === 'object' && reason !== null
          ? (reason as Record<string, unknown>).kind
          : undefined;
      close(
        state,
        open,
        event,
        kind === 'completed' ? 'ok' : 'error',
        typeof kind === 'string' && kind !== 'completed' ? kind : undefined,
      );
      // 轮次级用量（关闭事件自身的核算）回填
      // 轮次行，仅当该轮次没有任何消息携带用量时——两者
      // 层级描述相同的 token，因此它们绝不累加。MOSS
      // turn/end 载荷不带用量，因此该分支保持关闭，
      // 每个 MOSS 日志。
      const usage = readTokens(data?.usage);
      if (usage !== undefined && open !== undefined && !state.tokenTurns.has(turn)) {
        open.tokens = usage;
        state.tokenTurns.add(turn);
      }
      state.turns.delete(turn);
      state.step = undefined;
      return;
    }

    case 'step/start': {
      const turn = typeof data?.turn === 'number' ? data.turn : state.turn;
      const step = typeof data?.step === 'number' ? data.step : 0;
      state.turn = turn;
      state.step = step;
      timing.set(`${turn}:${step}`, { startTime: event.time });
      const node: TrajNode = {
        ...base,
        kind: 'step',
        turn,
        step,
        label: `step ${step}`,
        status: 'running',
      };
      state.steps.set(`${turn}:${step}`, node);
      push(state, nodes, node);
      return;
    }

    case 'step/end': {
      const turn = typeof data?.turn === 'number' ? data.turn : state.turn;
      const step = typeof data?.step === 'number' ? data.step : (state.step ?? 0);
      const key = `${turn}:${step}`;
      close(state, state.steps.get(key), event, 'ok');
      state.steps.delete(key);
      const slot = timing.get(key);
      if (slot !== undefined) slot.endTime = event.time;
      state.step = undefined;
      return;
    }

    case 'assistant/chunk': {
      // 0.1.5 之前的逐 token 事件（由……从存储打包展开
      // 持久化读取器）。块永远不会成为行；它们只贡献
      // 将首 token 时间与解码时间分开的两个时间戳
      // 吞吐量。0.1.5 日志没有此类事件——它们的流式时序
      // 会嵌入 `assistant/message` / `assistant/attempt` 到达。
      const turn = typeof data?.turn === 'number' ? data.turn : state.turn;
      const step = typeof data?.step === 'number' ? data.step : (state.step ?? 0);
      const slot = timing.get(`${turn}:${step}`);
      if (slot === undefined) return;
      slot.firstChunk ??= event.time;
      slot.lastChunk = event.time;
      return;
    }

    case 'user/message': {
      const source = data?.source;
      const sourceKind =
        typeof source === 'object' && source !== null
          ? (source as Record<string, unknown>).kind
          : undefined;
      const text = firstText(data?.content);
      if (text === undefined || text.trim() === '') return;
      // 直接的人类提示是 USER 行；user 角色表面上的其他所有内容
      // （技能正文、文件变更通知、目标续写）是
      // 注入的 CONTEXT 行——与官方账本所作的区分相同。
      const isHuman = sourceKind === 'user';
      const sourceName =
        typeof source === 'object' && source !== null
          ? ((source as Record<string, unknown>).name as string | undefined)
          : undefined;
      push(state, nodes, {
        ...base,
        kind: isHuman ? 'user' : 'context',
        turn: state.turn,
        step: state.step,
        label: isHuman
          ? ''
          : (sourceName ?? (typeof sourceKind === 'string' ? sourceKind : 'context')),
        detail: text,
      });
      return;
    }

    case 'assistant/message': {
      const turn = typeof data?.turn === 'number' ? data.turn : state.turn;
      const step = typeof data?.step === 'number' ? data.step : state.step;
      feedStreamTiming(timing, turn, step ?? 0, data);
      const message = data?.message;
      const content =
        typeof message === 'object' && message !== null
          ? (message as Record<string, unknown>).content
          : undefined;
      const tokens = readTokens(data?.usage);
      let first = true;
      let attached = false;
      if (Array.isArray(content)) {
        for (const block of content) {
          if (typeof block !== 'object' || block === null) continue;
          const record = block as Record<string, unknown>;
          const text = typeof record.text === 'string' ? record.text : '';
          if (text.trim() === '') continue;
          const kind: TrajKind =
            record.type === 'reasoning'
              ? 'thinking'
              : record.type === 'text'
                ? 'assistant'
                : 'assistant';
          if (record.type !== 'reasoning' && record.type !== 'text') continue;
          push(state, nodes, {
            ...base,
            kind,
            turn,
            step,
            label: '',
            detail: text,
            // 用量属于步骤而非每个块：将其附加到
            // 第一行，以便热点聚合恰好只计数一次。
            tokens: first ? tokens : undefined,
          });
          if (first && tokens !== undefined) attached = true;
          first = false;
        }
      }
      if (tokens !== undefined && attached) state.tokenTurns.add(turn);
      // 未确定任何可渲染块的消息（仅工具的模型
      // 响应）仍为其请求付费：其用量停靠在打开的
      // 步骤行——已经拥有此模型调用的那个括号——因此
      // 聚合会恰好计数一次。合并而非替换：多个
      // 此类响应可在单个步骤内落定。
      if (tokens !== undefined && !attached) {
        const open = state.steps.get(`${turn}:${step ?? 0}`);
        if (open !== undefined) {
          open.tokens =
            open.tokens === undefined
              ? tokens
              : {
                  input: open.tokens.input + tokens.input,
                  output: open.tokens.output + tokens.output,
                  think: open.tokens.think + tokens.think,
                  cacheRead: open.tokens.cacheRead + tokens.cacheRead,
                  cacheWrite: open.tokens.cacheWrite + tokens.cacheWrite,
                };
          state.tokenTurns.add(turn);
        }
      }
      return;
    }

    case 'assistant/attempt': {
      // 0.1.5+：失败、重试或取消的尝试，若在……情况下结算而
      // 提交表面消息。没有账本行——重试括号
      // （`llm/retry`）和轮次自身的结果已携带失败，
      // 且载荷中没有可显示的原因。其内嵌流是
      // 该步骤付出的真实解码时间，因此它精确地供给计时槽
      // 像已提交消息的流一样。
      const turn = typeof data?.turn === 'number' ? data.turn : state.turn;
      const step = typeof data?.step === 'number' ? data.step : (state.step ?? 0);
      feedStreamTiming(timing, turn, step, data);
      return;
    }

    case 'tool/call': {
      const callId = typeof data?.callId === 'string' ? data.callId : undefined;
      const name = typeof data?.name === 'string' ? data.name : 'tool';
      const args = typeof data?.arguments === 'string' ? data.arguments : undefined;
      const node: TrajNode = {
        ...base,
        kind: 'tool',
        turn: typeof data?.turn === 'number' ? data.turn : state.turn,
        step: typeof data?.step === 'number' ? data.step : state.step,
        label: name,
        detail: args,
        callId,
        status: 'running',
      };
      if (callId !== undefined) state.tools.set(callId, node);
      push(state, nodes, node);
      return;
    }

    case 'tool/result': {
      const message = data?.message;
      const source =
        typeof message === 'object' && message !== null
          ? (message as Record<string, unknown>).source
          : undefined;
      const callId =
        typeof source === 'object' && source !== null
          ? ((source as Record<string, unknown>).callId as string | undefined)
          : undefined;
      if (callId === undefined) return;
      const open = state.tools.get(callId);
      if (open === undefined) return;
      const error = data?.error;
      const code =
        typeof error === 'object' && error !== null
          ? ((error as Record<string, unknown>).code as string | undefined)
          : undefined;
      open.outcome = firstText(
        typeof message === 'object' && message !== null
          ? (message as Record<string, unknown>).content
          : undefined,
      );
      close(state, open, event, error === undefined ? 'ok' : 'error', code);
      state.tools.delete(callId);
      return;
    }

    // 派发括号在其 0.1.5 改名过程中保持了负载形态，
    // 因此两种拼写都通过相同的子工具记账配对。
    case 'tool/code-dispatch-start':
    case 'tool/ptc-dispatch-start': {
      const payload = readDispatch(event.data);
      if (payload === undefined) return;
      const node: TrajNode = {
        ...base,
        kind: 'subtool',
        turn: state.turn,
        step: state.step,
        label: payload.name,
        detail: payload.args,
        callId: payload.rootCallId,
        subCallId: payload.subCallId,
        status: 'running',
      };
      state.subtools.set(payload.subCallId, node);
      push(state, nodes, node);
      return;
    }

    case 'tool/code-dispatch':
    case 'tool/ptc-dispatch': {
      const payload = readDispatch(event.data);
      if (payload === undefined) return;
      const open = state.subtools.get(payload.subCallId);
      if (open === undefined) return;
      close(state, open, event, payload.isError === true ? 'error' : 'ok');
      state.subtools.delete(payload.subCallId);
      return;
    }

    case 'llm/retry': {
      const payload = readRetry(event.data);
      if (payload === undefined) return;
      const existing = state.retries.get(payload.retryId);
      if (existing !== undefined) {
        // 同一重试序列，下一次尝试：保留一行并累积。
        existing.attempts = (existing.attempts ?? 1) + 1;
        existing.durationMs = (existing.durationMs ?? 0) + payload.delayMs;
        state.counts.retries += 1;
        return;
      }
      const node: TrajNode = {
        ...base,
        kind: 'retry',
        turn: payload.turn ?? state.turn,
        step: payload.step ?? state.step,
        label: payload.code ?? 'retry',
        detail: payload.message,
        status: 'running',
        errorCode: payload.code,
        attempts: 1,
        durationMs: payload.delayMs,
      };
      state.retries.set(payload.retryId, node);
      state.counts.retries += 1;
      state.counts.errors += 1;
      push(state, nodes, node);
      return;
    }

    case 'llm/retry-started': {
      const retryId = readRetryStarted(event.data);
      if (retryId === undefined) return;
      const open = state.retries.get(retryId);
      if (open === undefined) return;
      // 括号在重试请求开始时闭合；累计的
      // backoff 是行自身的持续时间，因此 `close(state, )` 不得覆盖它。
      open.endSeq = event.seq;
      open.status = 'ok';
      state.retries.delete(retryId);
      return;
    }

    case 'approval/asked': {
      const payload = readApprovalAsked(event.data);
      if (payload === undefined) return;
      const node: TrajNode = {
        ...base,
        kind: 'approval',
        turn: state.turn,
        step: state.step,
        label: payload.toolName ?? 'approval',
        detail: payload.reason,
        callId: payload.callId,
        status: 'running',
      };
      state.approvals.set(payload.id, node);
      push(state, nodes, node);
      return;
    }

    case 'approval/decided': {
      const payload = readApprovalDecided(event.data);
      if (payload === undefined) return;
      const open = state.approvals.get(payload.id);
      if (open === undefined) return;
      open.outcome = payload.outcome;
      close(state, open, event, isApprovalDenied(payload.outcome) ? 'error' : 'ok');
      state.approvals.delete(payload.id);
      return;
    }

    case 'hook/invoked': {
      const payload = readHook(event.data);
      if (payload === undefined) return;
      const node: TrajNode = {
        ...base,
        kind: 'system',
        turn: state.turn,
        step: state.step,
        label: `hook ${payload.name}`,
        detail: payload.event,
        status: 'running',
      };
      if (payload.id !== undefined) state.hooks.set(payload.id, node);
      push(state, nodes, node);
      return;
    }

    case 'hook/result': {
      const payload = readHook(event.data);
      const open = payload?.id === undefined ? undefined : state.hooks.get(payload.id);
      if (open === undefined) return;
      close(state, open, event, 'ok');
      state.hooks.delete(payload!.id!);
      return;
    }

    case 'compaction/start': {
      const payload = readCompaction(event.data);
      const node: TrajNode = {
        ...base,
        kind: 'compaction',
        turn: state.turn,
        step: state.step,
        label: 'compaction',
        detail: payload.reason,
        status: 'running',
      };
      state.compactions.push(node);
      push(state, nodes, node);
      return;
    }

    case 'compaction/end': {
      const open = state.compactions.pop();
      const payload = readCompaction(event.data);
      if (open !== undefined && payload.removed !== undefined) {
        open.outcome = `-${payload.removed}`;
      }
      close(state, open, event, 'ok');
      return;
    }

    case 'request/header': {
      const payload = readRequestHeader(event.data);
      // 只有*变化*才是一行：'initial' 和 'resume' 重述路由
      // 标题行已经显示，并且每轮会增加一行噪音。
      if (payload === undefined || payload.reason !== 'change') return;
      push(state, nodes, {
        ...base,
        kind: 'system',
        turn: state.turn,
        step: state.step,
        label: payload.model ?? 'route',
        detail: payload.effort === undefined ? undefined : `effort=${payload.effort}`,
      });
      return;
    }

    case 'subagent/descriptor': {
      const payload = readSubagent(event.data);
      if (payload === undefined) return;
      push(state, nodes, {
        ...base,
        kind: 'context',
        turn: state.turn,
        step: state.step,
        label: 'subagent',
        detail: [payload.label, payload.model].filter(Boolean).join(' | ') || undefined,
        agentId: payload.agentId,
      });
      return;
    }

    case 'sandbox/mode':
    case 'plan/mode':
    case 'approval/policy':
    case 'permission/preset':
    case 'agent-preset/selected': {
      const value = readModeValue(event.data);
      if (value === undefined) return;
      push(state, nodes, {
        ...base,
        kind: 'system',
        turn: state.turn,
        step: state.step,
        label: event.type.split('/')[1] ?? event.type,
        detail: value,
      });
      return;
    }

    case 'command/run': {
      const payload = readCommandRun(event.data);
      if (payload === undefined) return;
      push(state, nodes, {
        ...base,
        kind: 'system',
        turn: state.turn,
        step: state.step,
        label: `/${payload.name}`,
        detail: payload.args?.trim() === '' ? undefined : payload.args,
      });
      return;
    }

    case 'todo/write': {
      const payload = readTodos(event.data);
      if (payload === undefined) return;
      push(state, nodes, {
        ...base,
        kind: 'todo',
        turn: state.turn,
        step: state.step,
        label: `${payload.done}/${payload.total}`,
        detail: payload.current,
      });
      return;
    }

    default:
      // 未知或刻意静默（request/context、session/title、
      // agent/inbox/spliced、command/done、system/message、model/selection、
      // deliverables/presented、subagent/catalog 等）：没有账本行。转发
      // 兼容性是默认情况，而非错误路径。
      return;
  }
}

/** 空构建，用作单位元以及空会话的结果。 */
export function emptyTrajectory(): TrajBuild {
  const state = newState();
  return { source: [], nodes: [], timing: new Map(), counts: state.counts, state };
}

/**
 * 用会话当前的事件快照扩展先前的投影。
 *
 * @param previous - 先前的构建，或 `null` 表示从头折叠。
 * @param events - 会话当前不可变的事件快照。
 * @returns 基于 `events` 的构建；若未追加任何内容则返回 `previous` 本身。
 */
export function extendTrajectory(
  previous: TrajBuild | null,
  events: readonly RawTrajEvent[],
): TrajBuild {
  const raw = asRawEvents(events);
  if (
    previous !== null &&
    raw.length >= previous.source.length &&
    (previous.source.length === 0 ||
      raw[previous.source.length - 1] === previous.source[previous.source.length - 1])
  ) {
    if (raw.length === previous.source.length) return previous;
    const nodes = previous.nodes;
    const timing = previous.timing;
    const state = cloneState(previous.state);
    for (let index = previous.source.length; index < raw.length; index++) {
      consume(state, nodes, timing, raw[index]!);
    }
    syncRowCount(state, nodes);
    return { source: raw, nodes, timing, counts: state.counts, state };
  }
  const nodes: TrajNode[] = [];
  const timing = new Map<string, StepTiming>();
  const state = newState();
  for (const event of raw) consume(state, nodes, timing, event);
  syncRowCount(state, nodes);
  return { source: raw, nodes, timing, counts: state.counts, state };
}

/**
 * 从头折叠——测试和不持有先前构建的消费者使用的
 * 一次性形式。
 */
export function buildTrajectory(events: readonly RawTrajEvent[]): TrajBuild {
  return extendTrajectory(null, events);
}
