// UI/TUI/src/channel/activity.ts
/**
 * 后端中立的活动投影：会话的 `agent.message`、`subagent.*`、`task.*` 和
 * `tasks.snapshot` 事件，加上其子代理的子通道事件（携带 `parentCallId`
 * 的 assistant / tool 事件），成为子代理仪表盘、`/agents`、`/jobs` 面板和
 * 状态栏小标签读取的 `SubagentState` / `BackgroundJobState` 花名册，外加
 * 每个子代理一张转录卡片（`kind: 'subagent'`）、每个后台作业一张
 * （`kind: 'job'`），放在事件到达的位置。
 *
 * 共享投影器按流顺序把每个此类事件交给本模块（`apply`），因此无论在实时
 * 还是回放历史中，卡片都恰好落在其委派发生的位置。MOSS 会话从不经过这里：
 * MOSS 专家保持自己的投影，由 MOSS 宿主服务供给。
 *
 * 身份：子代理以其 `agentId` 为键；其通道（委派调用，`parentCallId`）路由
 * 子通道事件。对已知通道的第二次 `subagent.start` 会完成第一个并将其重新
 * 键控为新 id（后端可能只在调用之后才知道子代理自己的 id）。
 *
 * 终态：第一个真实的结束获胜。`tasks.snapshot` 是替换前一组的水位信号：
 * 后台子代理或作业若不在其中且自身没有结束事件，则以推断方式落定
 * （`unknown` / killed + "status unknown"）；稍后到达的真实结束仍会覆盖
 * 推断结果（水位可能先于其书挡）。前台子代理在其回合关闭时仍存活
 * （`turn.end`，进程退出或重连也会强制产生）也以同样方式落定。
 *
 * 有界：每个子代理的输出行（160）和工具调用（200）、跟踪的子代理（100）
 * 和作业（40）、作业输出尾部（30 行）。
 */
import { t } from '../i18n';
import type { TuiRuntime } from '../view/contracts/channel-ui';
import type {
  AgentMessageView,
  BackgroundJobOutputLine,
  BackgroundJobState,
  BackgroundJobStatus,
  ChatRow,
  JobRow,
  SubagentOutputKind,
  SubagentOutputLine,
  SubagentRow,
  SubagentState,
  SubagentToolCall,
} from '../view/contracts/channel-view';
import type { AgentEvent, AgentEventOf, SubagentUsage, TaskStatus } from '../view/contracts/events';
import { foldAgentMessage } from '../view/contracts/messages';
import { markChannelReadDirty } from '../view/contracts/read-view';
import { formatJobDuration } from './job-format';
import { preview } from './transcript';

const MAX_OUTPUT_EVENTS = 160;
const MAX_TOOL_CALLS = 200;
const MAX_SUBAGENTS = 100;
const MAX_JOBS = 40;
/** 每个任务保留的输出尾部行数（卡片显示 3 行，面板显示其余）。 */
const ACTIVITY_TAIL_LINES = 30;
/** 被监视的活跃任务输出尾部最多以此频率重新读取。 */
const ACTIVITY_TAIL_INTERVAL_MS = 1000;
/** 连续多少次尾部读取失败后放弃该任务的输出。 */
const MAX_TAIL_FAILURES = 5;
const ARGS_PREVIEW = 120;
const RESULT_PREVIEW = 80;
/** 保留的最长子代理输出行（字符数；省略号标记截断处）。 */
const MAX_OUTPUT_LINE_CHARS = 400;

/** 截断到 {@link MAX_OUTPUT_LINE_CHARS} 的一条输出行（绝不留孤立代理项）。 */
function capLine(text: string): string {
  if (text.length <= MAX_OUTPUT_LINE_CHARS) return text;
  const code = text.charCodeAt(MAX_OUTPUT_LINE_CHARS - 1);
  return `${text.slice(0, code >= 0xd800 && code <= 0xdbff ? MAX_OUTPUT_LINE_CHARS - 1 : MAX_OUTPUT_LINE_CHARS)}...`;
}

/** 子泳道事件类型（它们携带委派调用的 id）。 */
type LaneEvent = AgentEventOf<
  | 'assistant.attempt.start'
  | 'assistant.delta'
  | 'assistant.message'
  | 'tool.call'
  | 'tool.result'
  | 'tool.progress'
  | 'tool.output'
>;

/** 事件所属的子代理 lane（`parentCallId`），如果是子 lane 事件。 */
export function laneOf(event: AgentEvent): string | undefined {
  switch (event.type) {
    case 'assistant.attempt.start':
    case 'assistant.delta':
    case 'assistant.message':
    case 'tool.call':
    case 'tool.result':
    case 'tool.progress':
    case 'tool.output':
      return event.parentCallId;
    default:
      return undefined;
  }
}

/** 此投影写入的状态切片。 */
interface ActivityState {
  rows: ChatRow[];
  subagents: readonly SubagentState[];
  backgroundJobs: readonly BackgroundJobState[];
}

/** 定时器接缝（测试注入手动实现）。 */
interface ActivityTimer {
  set(callback: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

const REAL_TIMER: ActivityTimer = {
  set: (callback, ms) => {
    const handle = setInterval(callback, ms);
    handle.unref();
    return handle;
  },
  clear: (handle) => {
    clearInterval(handle as ReturnType<typeof setInterval>);
  },
};

interface ActivityDeps {
  rowIds: { value: number };
  /** 结算 toast（缺省 = 静默，例如临时投影）。 */
  notify?: TuiRuntime['notify'];
  /** 发布异步变更（输出尾部读取）。 */
  emit?(): void;
  /** 读取任务输出尾部；后端无法读取时为 undefined。 */
  readOutput?(taskId: string): Promise<string> | undefined;
  now?(): number;
  timer?: ActivityTimer;
}

interface SubagentEntry {
  state: SubagentState;
  lane?: string;
  /** 终止状态是从快照推断的；真实结束会覆盖它。 */
  inferred: boolean;
  /** 后端亲自命名了该子 agent（不只是其委托调用）。 */
  confirmed: boolean;
  row?: ChatRow;
  /** 正在汇编的流式尝试：它开始之前的行。 */
  attempt?: { readonly id: string; readonly before: SubagentOutputLine[] };
  lastSummary?: string;
  copy?: SubagentState;
}

interface JobEntry {
  state: BackgroundJobState;
  row?: ChatRow;
  inferred: boolean;
  /** 已触发的结算 toast（每个任务一次）。 */
  toasted: boolean;
  reading: boolean;
  /** 上次读取尾部的时间（读取间隔最多一个周期）。 */
  lastReadAt?: number;
  /** 在作业稳定后完成的一次尾部读取（不再轮询）。 */
  finalRead: boolean;
  failures: number;
}

const isLiveSubagent = (status: SubagentState['status']): boolean =>
  status === 'running' || status === 'starting';
const isLiveJob = (status: BackgroundJobStatus): boolean =>
  status === 'running' || status === 'stopping';

function jobStatusOf(status: TaskStatus): BackgroundJobStatus {
  switch (status) {
    case 'pending':
    case 'running':
      return 'running';
    case 'completed':
      return 'completed';
    case 'failed':
      return 'failed';
    case 'stopped':
      return 'killed';
    default: {
      const unknown: never = status;
      return unknown;
    }
  }
}

/** 作为一行简短文本的工具结果 / 摘要文本。 */
function oneLine(text: string, limit: number): string | undefined {
  const flat = preview(text, limit);
  return flat === '' ? undefined : flat;
}

/** 保留的最长任务详情：它作为固定列位于卡片头部
 *  （过长的详情会把标签挤没）。 */
const JOB_DETAIL_CELLS = 32;

/**
 * 从结束报告提取任务的终态详情：当报告给出退出码时
 * 取该退出码（`exit code: N`，卡片和面板期望的形状），
 * 否则无内容。完整报告由后端保留，不由头部保留。
 */
function jobDetailOf(summary: string | undefined): string | undefined {
  if (summary === undefined) return undefined;
  const code = /exit code[:\s]+(-?\d+)/iu.exec(summary)?.[1];
  return code === undefined ? undefined : `exit code: ${code}`;
}

/** 基于一个通道状态创建投影。 */
export function createActivityProjection(getState: () => ActivityState, deps: ActivityDeps) {
  const now = deps.now ?? Date.now;
  const timer = deps.timer ?? REAL_TIMER;
  const subagents = new Map<string, SubagentEntry>();
  const lanes = new Map<string, string>();
  const jobs = new Map<string, JobEntry>();
  const agentMessages: AgentMessageView[] = [];
  const watchers = new Map<string, number>();
  let tick: unknown;
  let disposed = false;
  let replaying = false;

  const touch = (row: ChatRow): void => {
    markChannelReadDirty(row);
    markChannelReadDirty(getState().rows);
  };

  // ── 子代理 ─────────────────────────────────────────────────────────

  const subagentView = (state: SubagentState): SubagentRow => ({
    agentId: state.agentId,
    ...(state.runId === undefined ? {} : { runId: state.runId }),
    description: state.description,
    ...(state.provider === undefined ? {} : { provider: state.provider }),
    ...(state.model === undefined ? {} : { model: state.model }),
    status: state.status,
    startedAt: state.startedAt,
    ...(state.completedAt === undefined ? {} : { completedAt: state.completedAt }),
    durationMs: (state.completedAt ?? now()) - state.startedAt,
    outputLines: state.output.slice(-3),
    toolCalls: state.toolCalls.map((tool) => ({ ...tool })),
    ...(state.tokens === undefined ? {} : { tokens: { ...state.tokens } }),
    ...(state.summary === undefined ? {} : { summary: state.summary }),
    ...(state.stopReason === undefined ? {} : { stopReason: state.stopReason }),
    ...(state.error === undefined ? {} : { error: state.error }),
    ...(state.background === undefined ? {} : { background: state.background }),
    ...(state.depth === undefined ? {} : { depth: state.depth }),
  });

  /** 重绘一个子代理的卡片（运行期间在 `/clear` 后重新创建）
   *  及其名单副本。 */
  const syncSubagent = (entry: SubagentEntry): void => {
    entry.copy = undefined;
    let row = entry.row;
    if (row === undefined) {
      if (!isLiveSubagent(entry.state.status)) return publishSubagents();
      row = {
        id: deps.rowIds.value++,
        kind: 'subagent',
        text: entry.state.description,
        subagent: undefined,
      };
      entry.row = row;
      getState().rows.push(row);
    }
    row.subagent = subagentView(entry.state);
    row.text = entry.state.description;
    touch(row);
    publishSubagents();
  };

  const copyOf = (entry: SubagentEntry): SubagentState => {
    entry.copy ??= {
      ...entry.state,
      output: [...entry.state.output],
      outputEvents: entry.state.outputEvents.map((line) => ({ ...line })),
      toolCalls: entry.state.toolCalls.map((tool) => ({ ...tool })),
      ...(entry.state.tokens === undefined ? {} : { tokens: { ...entry.state.tokens } }),
    };
    return entry.copy;
  };

  const publishSubagents = (): void => {
    getState().subagents = [...subagents.values()].map(copyOf);
  };

  const pushLine = (entry: SubagentEntry, line: SubagentOutputLine): void => {
    const state = entry.state;
    if (line.text.length > MAX_OUTPUT_LINE_CHARS) line.text = capLine(line.text);
    state.outputEvents.push(line);
    if (state.outputEvents.length > MAX_OUTPUT_EVENTS)
      state.outputEvents.splice(0, state.outputEvents.length - MAX_OUTPUT_EVENTS);
    state.output = state.outputEvents.map((item) => item.text);
  };

  /** 一段文本的定型行（每行一条，空行丢弃）。 */
  const commitText = (entry: SubagentEntry, kind: SubagentOutputKind, text: string): void => {
    for (const line of text.split('\n').slice(-MAX_OUTPUT_EVENTS)) {
      if (line.trim() === '') continue;
      pushLine(entry, { kind, text: line, at: now(), settled: true });
    }
  };

  /** 将文本流式写入尾行（增长时按换行符拆分）。 */
  const appendText = (entry: SubagentEntry, kind: SubagentOutputKind, text: string): void => {
    if (text === '') return;
    const state = entry.state;
    const last = state.outputEvents.at(-1);
    if (last === undefined || last.settled === true || last.kind !== kind) {
      if (last !== undefined && last.settled !== true) last.settled = true;
      pushLine(entry, { kind, text: '', at: now(), settled: false });
    }
    const tail = state.outputEvents.at(-1)!;
    const parts = `${tail.text}${text}`.split('\n');
    // 流式行在上限处停止增长（其截断文本保持不变
    // 直到该行结束）。
    tail.text = tail.text.length > MAX_OUTPUT_LINE_CHARS ? tail.text : capLine(parts[0]!);
    if (parts.length > 1) {
      tail.settled = true;
      for (const middle of parts.slice(1, -1))
        pushLine(entry, { kind, text: middle, at: now(), settled: true });
      const rest = parts.at(-1) ?? '';
      if (rest !== '') pushLine(entry, { kind, text: rest, at: now(), settled: false });
    }
    state.output = state.outputEvents.map((item) => item.text);
  };

  /** 恢复被取代的流式尝试所替换的行。 */
  const restoreAttempt = (entry: SubagentEntry): void => {
    const attempt = entry.attempt;
    if (attempt === undefined) return;
    entry.attempt = undefined;
    entry.state.outputEvents = attempt.before;
    entry.state.output = attempt.before.map((line) => line.text);
  };

  const flushTail = (entry: SubagentEntry): void => {
    const last = entry.state.outputEvents.at(-1);
    if (last !== undefined && last.settled !== true) last.settled = true;
  };

  const applyUsage = (entry: SubagentEntry, usage: SubagentUsage | undefined): void => {
    if (usage === undefined) return;
    const sum = (usage.input ?? 0) + (usage.output ?? 0);
    const total = usage.total ?? (sum > 0 ? sum : undefined);
    if (total === undefined && usage.input === undefined && usage.output === undefined) return;
    entry.state.tokens = {
      ...entry.state.tokens,
      ...(usage.input === undefined ? {} : { input: usage.input }),
      ...(usage.output === undefined ? {} : { output: usage.output }),
      ...(total === undefined ? {} : { total }),
    };
  };

  /** 后端自身的报告（绝对值：覆盖，绝不累加）。
   *  本地保留的工具记录会漏掉泳道帧，因此以报告为准。 */
  const applyReports = (entry: SubagentEntry, usage: SubagentUsage | undefined): void => {
    if (usage === undefined) return;
    if (usage.toolUses !== undefined) entry.state.reportedToolUses = usage.toolUses;
    if (usage.durationMs !== undefined) entry.state.reportedDurationMs = usage.durationMs;
  };

  /** 遗忘超出名单上限的最早稳定子代理（其
   *  记录卡片保持原样）。 */
  const trimSubagents = (): void => {
    if (subagents.size <= MAX_SUBAGENTS) return;
    for (const [id, entry] of subagents) {
      if (subagents.size <= MAX_SUBAGENTS) break;
      if (isLiveSubagent(entry.state.status)) continue;
      subagents.delete(id);
      if (entry.lane !== undefined && lanes.get(entry.lane) === id) lanes.delete(entry.lane);
    }
  };

  const entryOf = (id: string): SubagentEntry | undefined =>
    subagents.get(id) ?? subagents.get(lanes.get(id) ?? '');

  const startSubagent = (event: AgentEventOf<'subagent.start'>): void => {
    const lane = event.parentCallId;
    let entry =
      (lane === undefined ? undefined : subagents.get(lanes.get(lane) ?? '')) ??
      subagents.get(event.agentId);
    if (entry !== undefined && entry.state.agentId !== event.agentId) {
      // 该通道的子代理得知了自己的 id：重新键入它。
      subagents.delete(entry.state.agentId);
      entry.state.agentId = event.agentId;
      subagents.set(event.agentId, entry);
    }
    if (entry === undefined) {
      entry = {
        state: {
          agentId: event.agentId,
          description:
            event.description !== ''
              ? event.description
              : t('subagent-task-fallback', { kind: event.kind ?? 'subagent' }),
          ...(event.kind === undefined ? {} : { provider: event.kind }),
          ...(event.model === undefined ? {} : { model: event.model }),
          status: 'running',
          startedAt: event.time,
          output: [],
          outputEvents: [],
          toolCalls: [],
          background: event.background,
          ...(event.depth === undefined ? {} : { depth: event.depth }),
          ...(event.parentAgentId === undefined ? {} : { parentAgentId: event.parentAgentId }),
        },
        inferred: false,
        confirmed: false,
      };
      subagents.set(event.agentId, entry);
      trimSubagents();
    } else {
      const state = entry.state;
      if (!isLiveSubagent(state.status)) {
        // 对已结算子代理的 start 是同一代理的新运行（一个
        // 向已完成的 agent 发送 SendMessage 会从其 transcript 恢复它
        // 在相同 id 下，且 CLI 会重新注册它）。旧运行的
        // 终态字段消失；身份、transcript、工具记录和
        // 累计 token 保留；新一轮的计时从现在开始。一次开始
        // 在它仍在运行时（移到后台）是同一次运行，因此
        // 没有任何东西会重置。
        state.status = 'running';
        state.startedAt = event.time;
        state.completedAt = undefined;
        state.endedAt = undefined;
        state.stopReason = undefined;
        state.summary = undefined;
        state.error = undefined;
        state.reportedToolUses = undefined;
        state.reportedDurationMs = undefined;
        state.lastTool = undefined;
        entry.inferred = false;
        entry.lastSummary = undefined;
      }
      if (event.description !== '') state.description = event.description;
      if (event.kind !== undefined) state.provider = event.kind;
      if (event.model !== undefined) state.model = event.model;
      state.background = event.background || state.background === true;
      if (event.depth !== undefined) state.depth = event.depth;
      // 迟到的父级事实修复未知值；已知父级永远不会
      // 被无事实刷新重写（与 depth 相同的单次规则）。
      if (event.parentAgentId !== undefined && state.parentAgentId === undefined)
        state.parentAgentId = event.parentAgentId;
    }
    if (lane !== undefined) {
      lanes.set(lane, event.agentId);
      entry.lane = lane;
    }
    if (lane === undefined || event.agentId !== lane) entry.confirmed = true;
    syncSubagent(entry);
  };

  const progressSubagent = (event: AgentEventOf<'subagent.progress'>): void => {
    const entry = entryOf(event.agentId);
    if (entry === undefined) return;
    applyUsage(entry, event.usage);
    applyReports(entry, event.usage);
    if (event.lastTool !== undefined) entry.state.lastTool = event.lastTool;
    const summary = event.summary?.trim();
    if (summary !== undefined && summary !== '' && summary !== entry.lastSummary) {
      entry.lastSummary = summary;
      flushTail(entry);
      pushLine(entry, { kind: 'system', text: summary, at: now(), settled: true });
    }
    syncSubagent(entry);
  };

  const finishSubagent = (
    entry: SubagentEntry,
    status: SubagentState['status'],
    time: number,
    options: { summary?: string; inferred?: boolean } = {},
  ): boolean => {
    const state = entry.state;
    // 第一个真实结果胜出；推断的结果让位于它。
    if (!isLiveSubagent(state.status) && !entry.inferred && state.status !== 'unknown')
      return false;
    if (options.inferred === true && !isLiveSubagent(state.status)) return false;
    restoreAttempt(entry);
    flushTail(entry);
    state.status = status;
    state.completedAt = time;
    state.endedAt = time;
    state.stopReason = status;
    if (options.summary !== undefined && options.summary !== '') state.summary = options.summary;
    if (status === 'failed')
      state.error =
        options.summary !== undefined && options.summary !== ''
          ? oneLine(options.summary, RESULT_PREVIEW)
          : t('subagent-status-failed');
    // 已结束的子代理不再运行任何工具。
    for (const tool of state.toolCalls) {
      if (tool.status === 'running') {
        tool.status = status === 'completed' ? 'completed' : 'failed';
        tool.endedAt = time;
      }
    }
    entry.inferred = options.inferred === true;
    return true;
  };

  const endSubagent = (event: AgentEventOf<'subagent.end'>): void => {
    const entry = entryOf(event.agentId);
    if (entry === undefined) return;
    applyUsage(entry, event.usage);
    applyReports(entry, event.usage);
    finishSubagent(entry, event.status, event.time, {
      ...(event.summary === undefined ? {} : { summary: event.summary }),
    });
    syncSubagent(entry);
  };

  /** 子泳道条目（在泳道从未被宣告时创建）。 */
  const laneEntry = (lane: string, time: number): SubagentEntry => {
    const known = subagents.get(lanes.get(lane) ?? '');
    if (known !== undefined) return known;
    startSubagent({
      type: 'subagent.start',
      agentId: lane,
      parentCallId: lane,
      description: '',
      background: false,
      time,
    });
    return subagents.get(lane)!;
  };

  const recordTool = (entry: SubagentEntry, input: SubagentToolCall): void => {
    const tools = entry.state.toolCalls;
    const current = input.id === undefined ? undefined : tools.find((tool) => tool.id === input.id);
    if (current !== undefined) Object.assign(current, input);
    else tools.push(input);
    if (tools.length > MAX_TOOL_CALLS) {
      const settled = tools.findIndex((tool) => tool.status !== 'running');
      tools.splice(settled === -1 ? 0 : settled, 1);
    }
  };

  const applyLane = (lane: string, event: LaneEvent): void => {
    const time = 'time' in event && typeof event.time === 'number' ? event.time : now();
    const entry = laneEntry(lane, time);
    switch (event.type) {
      case 'assistant.attempt.start':
        restoreAttempt(entry);
        flushTail(entry);
        entry.attempt = {
          id: event.attemptId,
          before: entry.state.outputEvents.map((line) => ({ ...line })),
        };
        break;
      case 'assistant.delta': {
        if (entry.attempt === undefined || entry.attempt.id !== event.attemptId) {
          restoreAttempt(entry);
          flushTail(entry);
          entry.attempt = {
            id: event.attemptId,
            before: entry.state.outputEvents.map((line) => ({ ...line })),
          };
        }
        const delta = event.delta;
        if (delta.kind === 'text') appendText(entry, 'text', delta.text);
        else if (delta.kind === 'reasoning') appendText(entry, 'thinking', delta.text);
        else return;
        break;
      }
      case 'assistant.message':
        // 稳定后的消息替换其流式尝试展示的内容。
        if (entry.attempt?.id === event.attemptId) restoreAttempt(entry);
        flushTail(entry);
        for (const block of event.blocks) {
          if (typeof block.text !== 'string' || block.text === '') continue;
          if (block.type === 'text') commitText(entry, 'text', block.text);
          else if (block.type === 'reasoning') commitText(entry, 'thinking', block.text);
        }
        break;
      case 'tool.call': {
        const title =
          event.presentation !== undefined &&
          'title' in event.presentation &&
          typeof event.presentation.title === 'string'
            ? event.presentation.title
            : undefined;
        recordTool(entry, {
          id: event.callId,
          name: event.name,
          status: 'running',
          startedAt: event.time,
          argsPreview: oneLine(title ?? event.argsJson, ARGS_PREVIEW) ?? '',
        });
        break;
      }
      case 'tool.result': {
        const tool = entry.state.toolCalls.find((item) => item.id === event.callId);
        if (tool === undefined) return;
        tool.status = event.isError ? 'failed' : 'completed';
        tool.endedAt = event.time;
        if (event.isError)
          tool.error =
            oneLine(event.errorText ?? '', RESULT_PREVIEW) ?? t('subagent-status-failed');
        else {
          const result = oneLine(event.text, RESULT_PREVIEW);
          if (result !== undefined) tool.resultPreview = result;
        }
        break;
      }
      case 'tool.progress':
        // 仅已用时间：卡片已经在自行计时其时长。
        return;
      case 'tool.output':
        // 子节点的实时工具输出：subagent 卡片列出其调用，
        // 而不是它们的输出（结果预览随 tool.result 一起到达）。
        return;
      default: {
        const unknown: never = event;
        return unknown;
      }
    }
    syncSubagent(entry);
  };

  // ── 后台任务 ───────────────────────────────────────────────────

  const jobView = (state: BackgroundJobState): JobRow => ({
    id: state.id,
    kind: state.kind,
    label: state.label,
    status: state.status,
    ...(state.detail === undefined ? {} : { detail: state.detail }),
    ...(state.progress === undefined ? {} : { progress: state.progress }),
    startedAt: state.startedAt,
    ...(state.finishedAt === undefined ? {} : { finishedAt: state.finishedAt }),
    outputLines: [...state.outputLines],
  });

  const publishJobs = (): void => {
    getState().backgroundJobs = [...jobs.values()].map((entry) => ({
      ...entry.state,
      outputLines: [...entry.state.outputLines],
    }));
  };

  const syncJob = (entry: JobEntry): void => {
    let row = entry.row;
    if (row === undefined) {
      if (!isLiveJob(entry.state.status)) return publishJobs();
      row = { id: deps.rowIds.value++, kind: 'job', text: entry.state.label, job: undefined };
      entry.row = row;
      getState().rows.push(row);
    }
    row.job = jobView(entry.state);
    row.text = entry.state.label;
    touch(row);
    publishJobs();
  };

  const trimJobs = (): void => {
    if (jobs.size <= MAX_JOBS) return;
    for (const [id, entry] of jobs) {
      if (jobs.size <= MAX_JOBS) break;
      if (isLiveJob(entry.state.status)) continue;
      jobs.delete(id);
    }
  };

  /** 结算任务：第一个真实结果胜出（推断结果让位）。 */
  const settleJob = (
    entry: JobEntry,
    status: BackgroundJobStatus,
    time: number,
    detail: string | undefined,
    inferred: boolean,
  ): void => {
    const state = entry.state;
    if (!isLiveJob(state.status) && !entry.inferred) {
      // 已真正结算：之后的报告只能补充其细节。
      if (detail !== undefined && state.detail === undefined) state.detail = detail;
      return;
    }
    if (inferred && !isLiveJob(state.status)) return;
    state.status = status;
    state.finishedAt = time;
    if (detail !== undefined) state.detail = detail;
    else if (inferred) state.detail = t('jobs-detail-unknown');
    else if (entry.inferred) delete state.detail;
    delete state.progress;
    entry.inferred = inferred;
    entry.finalRead = false;
    if (inferred || entry.toasted || replaying) return;
    entry.toasted = true;
    deps.notify?.(
      t(
        status === 'completed'
          ? 'jobs-toast-completed'
          : status === 'failed'
            ? 'jobs-toast-failed'
            : 'jobs-toast-killed',
        {
          id: state.id,
          label: state.label,
          duration: formatJobDuration(state),
          detail: state.detail ?? '',
        },
      ),
      {
        color: status === 'completed' ? 'success' : status === 'failed' ? 'error' : 'warning',
        timeoutMs: 6000,
      },
    );
  };

  const startJob = (event: AgentEventOf<'task.start'>): void => {
    // 前台工作保留在其工具卡片上：只有后台任务才是 job。
    // 内务任务完全不算活动（没有卡片、芯片或 toast）。
    if (!event.background || event.hidden === true) return;
    let entry = jobs.get(event.taskId);
    if (entry === undefined) {
      entry = {
        state: {
          id: event.taskId,
          kind: event.kind,
          label: event.description !== '' ? event.description : (event.command ?? event.taskId),
          ...(event.command === undefined ? {} : { command: event.command }),
          status: 'running',
          startedAt: event.time,
          outputLines: [],
          ...(event.outputFile === undefined ? {} : { outputFile: event.outputFile }),
        },
        inferred: false,
        toasted: false,
        reading: false,
        finalRead: false,
        failures: 0,
      };
      jobs.set(event.taskId, entry);
      trimJobs();
    } else {
      if (event.command !== undefined) entry.state.command = event.command;
      if (event.outputFile !== undefined) noteOutputFile(entry, event.outputFile);
    }
    syncJob(entry);
  };

  const updateJob = (event: AgentEventOf<'task.update'>): void => {
    const entry = jobs.get(event.taskId);
    if (entry === undefined) return;
    const patch = event.patch;
    const state = entry.state;
    if (patch.description !== undefined && patch.description !== '')
      state.label = patch.description;
    if (patch.outputFile !== undefined && patch.outputFile !== '')
      noteOutputFile(entry, patch.outputFile);
    if (patch.progress !== undefined && isLiveJob(state.status)) state.progress = patch.progress;
    if (patch.status !== undefined) {
      const status = jobStatusOf(patch.status);
      if (isLiveJob(status)) {
        if (entry.inferred) {
          // 层级说已消失，任务说它在运行：它就在运行。
          entry.inferred = false;
          state.status = status;
          delete state.finishedAt;
          delete state.detail;
        }
      } else {
        settleJob(
          entry,
          status,
          now(),
          patch.error === undefined ? undefined : oneLine(patch.error, JOB_DETAIL_CELLS),
          false,
        );
      }
    }
    syncJob(entry);
  };

  const endJob = (event: AgentEventOf<'task.end'>): void => {
    const entry = jobs.get(event.taskId);
    if (entry === undefined) return;
    if (event.outputFile !== undefined && event.outputFile !== '')
      noteOutputFile(entry, event.outputFile);
    const status: BackgroundJobStatus = event.status === 'stopped' ? 'killed' : event.status;
    settleJob(entry, status, event.time, jobDetailOf(event.summary), false);
    syncJob(entry);
    // 被监视任务的最终尾部。
    if (watchers.has(entry.state.id)) readTail(entry, true);
  };

  const outputJob = (event: AgentEventOf<'task.output'>): void => {
    const entry = jobs.get(event.taskId);
    if (entry === undefined || event.text === '') return;
    const lines = event.text
      .split(/\r?\n/u)
      .map((line) => line.replace(/\s+$/u, ''))
      .filter((line) => line !== '')
      .map((text) => ({ text }));
    if (lines.length === 0) return;
    entry.state.outputLines = [...entry.state.outputLines, ...lines].slice(-ACTIVITY_TAIL_LINES);
    entry.state.lastOutputAt = event.time;
    syncJob(entry);
  };

  const applySnapshot = (event: AgentEventOf<'tasks.snapshot'>): void => {
    const live = new Set(event.taskIds);
    const time = now();
    for (const entry of jobs.values()) {
      if (live.has(entry.state.id)) {
        if (entry.inferred) {
          entry.inferred = false;
          entry.state.status = 'running';
          delete entry.state.finishedAt;
          delete entry.state.detail;
          syncJob(entry);
        }
        continue;
      }
      if (!isLiveJob(entry.state.status)) continue;
      settleJob(entry, 'killed', time, undefined, true);
      syncJob(entry);
    }
    for (const entry of subagents.values()) {
      // 只有后端自己命名的 subagent 才能出现在该层级中（
      // 前台 subagent 永远不会：该层级只列出后台工作）。
      if (!entry.confirmed || entry.state.background !== true) continue;
      if (live.has(entry.state.agentId)) {
        if (entry.inferred && entry.state.status === 'unknown') {
          entry.inferred = false;
          entry.state.status = 'running';
          entry.state.completedAt = undefined;
          entry.state.endedAt = undefined;
          entry.state.stopReason = undefined;
          syncSubagent(entry);
        }
        continue;
      }
      if (finishSubagent(entry, 'unknown', time, { inferred: true })) syncSubagent(entry);
    }
  };

  /**
   * 回合已关闭（或后端进程消失，这也视为关闭）：
   * 前台子代理不能比委托它的回合活得更久。仍然
   * 存活的子代理从未报告其结束，因此作为推断
   * 结算为 `unknown`，稍后到达的真实结束仍然优先。后台
   * 子代理由层级信号（`tasks.snapshot`）结算。
   */
  const settleForeground = (time: number): void => {
    for (const entry of subagents.values()) {
      if (entry.state.background === true || !isLiveSubagent(entry.state.status)) continue;
      if (finishSubagent(entry, 'unknown', time, { inferred: true })) syncSubagent(entry);
    }
  };

  // ── 输出尾部 ───────────────────────────────────────────────────────

  /**
   * 后端指定（或重命名）了作业的输出文件：新路径就是新的读取目标：
   * 先前的失败（路径未知前的读取，或对另一路径的读取）不再计入，
   * 且正在监视的作业会立即再次读取。
   */
  function noteOutputFile(entry: JobEntry, outputFile: string): void {
    if (entry.state.outputFile === outputFile) return;
    entry.state.outputFile = outputFile;
    entry.failures = 0;
    entry.lastReadAt = undefined;
    if (disposed || deps.readOutput === undefined || !watchers.has(entry.state.id)) return;
    const live = isLiveJob(entry.state.status);
    if (live || !entry.finalRead) {
      readTail(entry, !live);
      tick ??= timer.set(onTick, ACTIVITY_TAIL_INTERVAL_MS);
    }
  }

  /**
   * 对任务输出的一次尾部读取：永不重叠，每个间隔最多一次
   * （`final` = 任务结算后的那一次读取），连续失败后
   * 放弃。
   */
  const readTail = (entry: JobEntry, final = false): void => {
    if (
      disposed ||
      entry.reading ||
      entry.failures >= MAX_TAIL_FAILURES ||
      deps.readOutput === undefined
    )
      return;
    // 后端指定文件之前无可读取：不读取，不失败。
    if (entry.state.outputFile === undefined) return;
    if (
      !final &&
      entry.lastReadAt !== undefined &&
      now() - entry.lastReadAt < ACTIVITY_TAIL_INTERVAL_MS
    )
      return;
    entry.lastReadAt = now();
    const settled = !isLiveJob(entry.state.status);
    let pending: Promise<string> | undefined;
    try {
      pending = deps.readOutput(entry.state.id);
    } catch {
      pending = undefined;
    }
    if (pending === undefined) {
      entry.failures = MAX_TAIL_FAILURES;
      return;
    }
    entry.reading = true;
    pending.then(
      (text) => {
        entry.reading = false;
        if (disposed || jobs.get(entry.state.id) !== entry) return;
        entry.failures = 0;
        if (settled) entry.finalRead = true;
        const lines: BackgroundJobOutputLine[] = [];
        for (const raw of text.split(/\r?\n/u)) {
          // 回车符会重写其所在行（进度输出）：保留最后的形式。
          const line = (raw.split('\r').at(-1) ?? '').replace(/\s+$/u, '');
          if (line !== '') lines.push({ text: line });
        }
        const tail = lines.slice(-ACTIVITY_TAIL_LINES);
        const before = entry.state.outputLines;
        if (
          tail.length === before.length &&
          tail.every((line, index) => line.text === before[index]?.text)
        )
          return;
        entry.state.outputLines = tail;
        entry.state.lastOutputAt = now();
        syncJob(entry);
        deps.emit?.();
      },
      () => {
        entry.reading = false;
        entry.failures += 1;
      },
    );
  };

  const stopTimer = (): void => {
    if (tick === undefined) return;
    timer.clear(tick);
    tick = undefined;
  };

  const onTick = (): void => {
    if (disposed) return stopTimer();
    let polling = false;
    for (const id of watchers.keys()) {
      const entry = jobs.get(id);
      if (
        entry === undefined ||
        entry.failures >= MAX_TAIL_FAILURES ||
        entry.state.outputFile === undefined
      )
        continue;
      if (isLiveJob(entry.state.status)) {
        readTail(entry);
        polling = true;
      } else if (!entry.finalRead) {
        readTail(entry, true);
        polling = true;
      }
    }
    if (!polling) stopTimer();
  };

  /** 任务的卡片或面板条目在屏幕上：保持其尾部最新。 */
  const watchOutput = (id: string): (() => void) => {
    if (disposed || deps.readOutput === undefined) return () => undefined;
    watchers.set(id, (watchers.get(id) ?? 0) + 1);
    const entry = jobs.get(id);
    if (entry !== undefined && (isLiveJob(entry.state.status) || !entry.finalRead))
      readTail(entry, !isLiveJob(entry.state.status));
    tick ??= timer.set(onTick, ACTIVITY_TAIL_INTERVAL_MS);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const count = (watchers.get(id) ?? 1) - 1;
      if (count <= 0) watchers.delete(id);
      else watchers.set(id, count);
      if (watchers.size === 0) stopTimer();
    };
  };

  // ── 公共接口 ────────────────────────────────────────────────────

  /** 折叠一个事件（共享投影器按流顺序调用）。 */
  const apply = (event: AgentEvent, replay: boolean): void => {
    if (disposed) return;
    replaying = replay;
    try {
      const lane = laneOf(event);
      if (lane !== undefined) {
        applyLane(lane, event as LaneEvent);
        return;
      }
      switch (event.type) {
        case 'agent.message':
          foldAgentMessage(agentMessages, event.message);
          return;
        case 'subagent.start':
          startSubagent(event);
          return;
        case 'subagent.progress':
          progressSubagent(event);
          return;
        case 'subagent.end':
          endSubagent(event);
          return;
        case 'task.start':
          startJob(event);
          return;
        case 'task.update':
          updateJob(event);
          return;
        case 'task.output':
          outputJob(event);
          return;
        case 'task.end':
          endJob(event);
          return;
        case 'tasks.snapshot':
          applySnapshot(event);
          return;
        case 'turn.end':
          settleForeground(event.time);
          return;
        default:
          return;
      }
    } finally {
      replaying = false;
    }
  };

  /** `/clear`：卡片离开记录；实时卡片在下次变更时
   *  返回。 */
  const dropRows = (): void => {
    for (const entry of subagents.values()) entry.row = undefined;
    for (const entry of jobs.values()) entry.row = undefined;
  };

  /** 会话切换：忘记一切。 */
  const reset = (): void => {
    dropRows();
    subagents.clear();
    lanes.clear();
    jobs.clear();
    agentMessages.length = 0;
    watchers.clear();
    stopTimer();
    const state = getState();
    state.subagents = [];
    state.backgroundJobs = [];
  };

  return {
    apply,
    reset,
    dropRows,
    watchOutput,
    dispose(): void {
      disposed = true;
      watchers.clear();
      stopTimer();
    },
    /** 泳道或 id 所指的子 agent，用于控制请求。 */
    subagent(id: string): SubagentState | undefined {
      const entry = entryOf(id);
      return entry === undefined ? undefined : copyOf(entry);
    },
    job(id: string): BackgroundJobState | undefined {
      return jobs.get(id)?.state;
    },
    agentMessages(): readonly AgentMessageView[] {
      return agentMessages;
    },
    /** `/agents`：每个受跟踪子代理一行。 */
    listLines(): string[] {
      if (subagents.size === 0) return [t('subagent-none')];
      return [...subagents.values()].map((entry) => {
        const state = entry.state;
        const status = isLiveSubagent(state.status)
          ? t('subagent-running')
          : state.status === 'unknown'
            ? t('subagent-unknown')
            : ` ${t(state.status === 'completed' ? 'subagent-status-completed' : state.status === 'failed' ? 'subagent-status-failed' : 'subagent-status-cancelled')}`;
        return t('subagent-row', {
          mode:
            state.background === true ? t('subagent-background') : (state.provider ?? 'subagent'),
          label: `「${state.description}」`,
          activity: status,
          id: state.agentId.slice(0, 8),
        });
      });
    },
  };
}
