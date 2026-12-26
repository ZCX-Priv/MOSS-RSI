// UI/TUI/src/view/trajectory/guards.ts
/**
 * 轨迹投影所读取的会话事件的结构守卫。
 *
 * ## 为什么用守卫而非声明的类型
 *
 * `SessionEventMap` 声明了十几种核心事件类型。`KNOWN_SESSION_EVENT_TYPES`
 * 词汇表中的其他一切通过拥有它的插件以*模块增强*方式到达——`llm/retry`
 * 来自 LLM 层，`hook/*` 来自 hook 运行器，`tool/code-dispatch*`（0.1.5 前）/
 * `tool/ptc-dispatch*`（0.1.5）来自 code/PTC 运行时。这些声明包并非都在本
 * 打包产物的依赖图中，因此 `event.type === 'llm/retry'` 在这里甚至无法通过
 * 类型检查：该字面量不是 TypeScript 能看到的联合成员。
 *
 * 答案是适配器边界已为上游耦合规定的做法——在单个可审计点
 * （{@link asRawEvents}）放宽一次，然后在运行时校验形状。下方每个守卫都是
 * *全函数*：不匹配的载荷返回 `undefined`，折叠便跳过该事件。上游版本若
 * 重命名字段，轨迹只会降级为少一种行类型；绝不会在渲染中抛出。
 *
 * ## 为什么是这些确切形状
 *
 * 每个守卫都是对照从真实会话日志（39 个会话，96,836 个事件）解码出的载荷
 * 编写的，而非依据文档；`verify-trace-projection.mjs` 中对应的夹具复现了
 * 相同形状。某字段在所有观测样本中都缺失时，这里将其设为可选，使未来开始
 * 发射它的 MOSS 后端可免费被识别。
 */

import type { RawTrajEvent } from '../contracts/channel-view';
export type { RawTrajEvent } from '../contracts/channel-view';

/**
 * MOSS 迁移说明：原实现从 `MOSS LLM 模块` 的 V3 会话记录展开逐 token
 * 流。MOSS 会话日志没有这种记录，因此这里保留同名类型与读取入口，但恒返回
 * `undefined`（轨迹折叠照常按事件时间工作，只是没有 decode 时间轴）。
 */
type TimedStreamChunk = unknown;

/**
 * 精简为投影所依赖信封的会话事件。只有
 * `type`、`seq` 和 `time` 在每个事件上都是契约字段；`data` 故意为
 * `unknown`，使下游任何代码没有守卫就无法读取它。
 */

/**
 * 整个 trajectory 特性唯一的拓宽点。
 *
 * `SessionEvent` 的 `type` 是*本地声明*事件名的联合；
 * 投影还必须推断它在类型图中看不到的增强事件名。
 * 将数组元素拓宽为 {@link RawTrajEvent} 保留了投影读取的
 * 每个字段（envelope），同时强制 `data` 经过下方的
 * 守卫。该类型断言仅涉及结构——没有新增、删除或重新解释
 * 任何属性——也是审查者必须检查的唯一位置。
 *
 * @param events - 会话的不可变事件快照。
 * @returns 同一个数组，但类型化以供经守卫的访问。
 */
export function asRawEvents(events: readonly RawTrajEvent[]): readonly RawTrajEvent[] {
  return events as readonly RawTrajEvent[];
}

/** 非 null 对象时为 true——下方每个守卫的前置条件。 */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

/** 读取字符串属性，缺失或类型错误时返回 `undefined`。 */
function str(source: Record<string, unknown>, key: string): string | undefined {
  const value = source[key];
  return typeof value === 'string' ? value : undefined;
}

/** 读取有限数值属性，缺失或非有限时返回 `undefined`。 */
function num(source: Record<string, unknown>, key: string): number | undefined {
  const value = source[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

/**
 * `llm/retry` 载荷。
 *
 * 观测到的形状：`{ retryId, turn, step, provider, mode, policyKey, retry,
 * maxRetries, delayMs, failure: { message, code } }`。`retryId` 将
 * 该事件与随后的 `llm/retry-started` 配对；`failure.code` 是
 * 分类器（`RATE_LIMIT` / `SERVER` / `TIMEOUT` / `TRANSPORT` /
 * `EMPTY_RESPONSE`），显示为该行的错误标识。
 */
interface RetryPayload {
  readonly retryId: string;
  readonly turn?: number;
  readonly step?: number;
  /** 请求失败的 provider——作为检查器事实显示。 */
  readonly provider?: string;
  readonly retry: number;
  readonly maxRetries?: number;
  readonly delayMs: number;
  readonly code?: string;
  readonly message?: string;
}

/** 收窄 `llm/retry` 载荷；形状不匹配时返回 `undefined`。 */
export function readRetry(data: unknown): RetryPayload | undefined {
  if (!isRecord(data)) return undefined;
  const retryId = str(data, 'retryId');
  const retry = num(data, 'retry');
  const delayMs = num(data, 'delayMs');
  if (retryId === undefined || retry === undefined || delayMs === undefined) return undefined;
  const failure = isRecord(data.failure) ? data.failure : undefined;
  return {
    retryId,
    turn: num(data, 'turn'),
    step: num(data, 'step'),
    provider: str(data, 'provider'),
    retry,
    maxRetries: num(data, 'maxRetries'),
    delayMs,
    code: failure === undefined ? undefined : str(failure, 'code'),
    message: failure === undefined ? undefined : str(failure, 'message'),
  };
}

/** `llm/retry-started` 的 `retryId`，用于闭合重试区间。 */
export function readRetryStarted(data: unknown): string | undefined {
  return isRecord(data) ? str(data, 'retryId') : undefined;
}

/**
 * `tool/code-dispatch*` / `tool/ptc-dispatch*` 载荷——代码运行器的
 * 嵌套工具调用，也是 SUBTOOL 行的唯一来源。
 *
 * dispatch 括号随运行时更名：0.1.5 前的日志携带
 * `tool/code-dispatch-start` ↔ `tool/code-dispatch`，0.1.5 日志携带
 * `tool/ptc-dispatch-start` ↔ `tool/ptc-dispatch`，两代都通过 `subCallId` 配对；
 * `rootCallId`/`parentCallId` 给出外层的模型发起调用。载荷形状在更名前后
 * 完全相同，因此这一个守卫服务两者。`subCallId` 被视为*不透明*配对键：
 * 折叠从不解析 `<parent>:code:<n>` / `<parent>:ptc:<n>` 中缀，
 * 因此更名（或未来）的 id 方案无法破坏配对。
 * 此处的 `arguments` 是结构化值（不同于 `tool/call`，其 `arguments`
 * 是模型的原始 JSON 字符串），因此在守卫阶段为预览字符串化——
 * 载荷对象很小，且已由日志读取器物化。
 */
interface DispatchPayload {
  readonly subCallId: string;
  readonly rootCallId?: string;
  readonly parentCallId?: string;
  readonly name: string;
  readonly args?: string;
  readonly isError?: boolean;
}

/** 收窄 `tool/code-dispatch*` / `tool/ptc-dispatch*` 载荷。 */
export function readDispatch(data: unknown): DispatchPayload | undefined {
  if (!isRecord(data)) return undefined;
  const subCallId = str(data, 'subCallId');
  const name = str(data, 'name');
  if (subCallId === undefined || name === undefined) return undefined;
  const rawArgs = data.arguments;
  let args: string | undefined;
  if (typeof rawArgs === 'string') args = rawArgs;
  else if (rawArgs !== undefined) {
    // 结构化参数：有界字符串化。JSON.stringify 在……时抛出
    // 循环引用，经过 JSON 校验的日志不可能包含——但
    // 防护约定是“绝不抛出”，因此无论如何都会捕获。
    try {
      args = JSON.stringify(rawArgs);
    } catch {
      args = undefined;
    }
  }
  const isError = data.isError;
  return {
    subCallId,
    rootCallId: str(data, 'rootCallId'),
    parentCallId: str(data, 'parentCallId'),
    name,
    args,
    isError: typeof isError === 'boolean' ? isError : undefined,
  };
}

/**
 * 将 V3 `assistant/message` / `assistant/attempt` 中紧凑的 `stream`
 * 展开为带时间戳的块；事件没有可用流时返回 `undefined`。
 *
 * V3 日志用嵌入结算事件中的一条紧凑 `AssistantStreamRecord[]`
 * 取代了逐 token 的 `assistant/chunk` 事件。上游的
 * `expandAssistantStream` 是该记录列表的校验读取路径——
 * 它与记录类型本身一同引入（0.1.5），因此该绑定通过命名空间做
 * 特性检测而非具名导入：0.1.5 之前的宿主没有该导出，具名导入会在
 * 链接时让整个模块失败，而不是仅降级这一处读取。与这里每个 guard
 * 相同的永不抛错契约在两方面都适用：缺少展开器或记录格式错误
 * （展开器抛出 `TypeError`）都会得到 `undefined`，
 * 折叠则只是不贡献流式计时。
 */
export function readAssistantStream(data: unknown): readonly TimedStreamChunk[] | undefined {
  // MOSS：没有 MOSS V3 的 compact stream 记录，恒无时间轴。
  void data;
  return undefined;
}

/**
 * `request/header` 载荷，精简为轨迹所展示的路由事实：
 * 实际服务该请求的模型及其 effort。完整
 * 头部（系统提示词、工具目录）留在日志中供检查器使用。
 */
interface RequestHeaderPayload {
  readonly provider?: string;
  readonly model?: string;
  readonly effort?: string;
  readonly reason?: string;
}

/** 收窄 `request/header` 负载的类型。 */
export function readRequestHeader(data: unknown): RequestHeaderPayload | undefined {
  if (!isRecord(data)) return undefined;
  const header = isRecord(data.header) ? data.header : undefined;
  if (header === undefined) return undefined;
  const config = isRecord(header.config) ? header.config : undefined;
  return {
    provider: config === undefined ? undefined : str(config, 'provider'),
    model: config === undefined ? undefined : str(config, 'model'),
    effort: config === undefined ? undefined : str(config, 'reasoningEffort'),
    reason: str(data, 'reason'),
  };
}

/** `subagent/descriptor` 负载：该会话是哪种类型的子会话。 */
interface SubagentPayload {
  readonly label?: string;
  readonly model?: string;
  readonly mode?: string;
  /** 子级的 agent id — 轨迹下钻的锚点。 */
  readonly agentId?: string;
}

/** 收窄 `subagent/descriptor` 负载的类型。 */
export function readSubagent(data: unknown): SubagentPayload | undefined {
  if (!isRecord(data)) return undefined;
  return {
    label: str(data, 'label'),
    model: str(data, 'agentModel'),
    mode: str(data, 'mode'),
    agentId: str(data, 'agentId'),
  };
}

/**
 * `approval/asked` 载荷。`id` 将其与 `approval/decided` 配对。
 *
 * 等待详情字段是可选的询问时呈现信息：已结算
 * 事件只携带结果，因此仍然知道选项和询问者的
 * 来源必须在此记录它们，否则
 * 就会丢失。MOSS 日志早于这些字段——守卫会宽容地读取它们，
 * MOSS 行则直接不带它们渲染。
 */
interface ApprovalAskedPayload {
  readonly id: string;
  readonly toolName?: string;
  readonly callId?: string;
  readonly reason?: string;
  /** 这是哪种等待片段（权限提示或问卷）。 */
  readonly ask?: 'permission' | 'question';
  /** 触发该提问的子代理，若它运行在某个子代理内。 */
  readonly agentId?: string;
  /** 后端为此次提问渲染的完整提示语句。 */
  readonly title?: string;
  /** 受门控动作（命令、文件、URL）的单行渲染。 */
  readonly command?: string;
  /** 触发询问的允许目录之外的路径。 */
  readonly blockedPath?: string;
  /** 询问时提供的选项身份（受来源限定）。 */
  readonly options?: readonly string[];
  /** 问卷的结构（由来源界定），用于 `ask: 'question'`。 */
  readonly questions?: readonly ApprovalQuestionSummary[];
}

/** 一条提问时的问卷条目（由发出源限定范围）。 */
interface ApprovalQuestionSummary {
  readonly header?: string;
  readonly question: string;
  readonly options: readonly string[];
}

/** 读取一个有界的询问时问题结构，格式错误时为 `undefined`。 */
function readAskQuestion(record: Record<string, unknown>): ApprovalQuestionSummary | undefined {
  const question = str(record, 'question');
  if (question === undefined) return undefined;
  const options = record.options;
  return {
    ...(str(record, 'header') === undefined ? {} : { header: str(record, 'header') }),
    question,
    options: Array.isArray(options)
      ? options.filter((entry): entry is string => typeof entry === 'string')
      : [],
  };
}

/** 收窄 `approval/asked` 负载的类型。 */
export function readApprovalAsked(data: unknown): ApprovalAskedPayload | undefined {
  if (!isRecord(data)) return undefined;
  const id = str(data, 'id');
  if (id === undefined) return undefined;
  const ask = str(data, 'ask');
  const options = data.options;
  const questions = data.questions;
  return {
    id,
    toolName: str(data, 'toolName'),
    callId: str(data, 'callId'),
    reason: str(data, 'reason'),
    ...(ask === 'permission' || ask === 'question' ? { ask } : {}),
    agentId: str(data, 'agentId'),
    title: str(data, 'title'),
    command: str(data, 'command'),
    blockedPath: str(data, 'blockedPath'),
    options: Array.isArray(options)
      ? options.filter((entry): entry is string => typeof entry === 'string')
      : undefined,
    questions: Array.isArray(questions)
      ? questions
          .filter((entry): entry is Record<string, unknown> => isRecord(entry))
          .map(readAskQuestion)
          .filter((entry): entry is NonNullable<typeof entry> => entry !== undefined)
      : undefined,
  };
}

/**
 * `approval/decided` 载荷。`outcome` 在上游是联合类型；此处
 * 按普通字符串读取，仅与拒绝的拼写比较，因此
 * 新的 outcome 名称会退化为“非拒绝”而不是崩溃。
 */
interface ApprovalDecidedPayload {
  readonly id: string;
  readonly outcome: string;
}

/** 收窄 `approval/decided` 负载的类型。 */
export function readApprovalDecided(data: unknown): ApprovalDecidedPayload | undefined {
  if (!isRecord(data)) return undefined;
  const id = str(data, 'id');
  if (id === undefined) return undefined;
  const raw = data.outcome;
  const outcome =
    typeof raw === 'string'
      ? raw
      : isRecord(raw)
        ? (str(raw, 'kind') ?? str(raw, 'decision') ?? '')
        : '';
  return { id, outcome };
}

/** 将审批行标记为失败的结果集合。 */
const DENIED = new Set(['denied', 'deny', 'rejected', 'cancelled', 'canceled', 'unavailable']);

/** 当审批结果应渲染为错误时为 true。 */
export function isApprovalDenied(outcome: string): boolean {
  return DENIED.has(outcome.toLowerCase());
}

/** `hook/invoked` 负载。 */
interface HookPayload {
  readonly id?: string;
  readonly name: string;
  readonly event?: string;
}

/**
 * 收窄 `hook/invoked` / `hook/result` 载荷。调查的日志中没有出现过样本
 * （未配置 hook），因此接受的键拼写有意放宽：`name`/`hook`/`hookName`
 * 中任意一个都标识该 hook。
 */
export function readHook(data: unknown): HookPayload | undefined {
  if (!isRecord(data)) return undefined;
  const name = str(data, 'name') ?? str(data, 'hook') ?? str(data, 'hookName');
  if (name === undefined) return undefined;
  return { id: str(data, 'id') ?? str(data, 'invocationId'), name, event: str(data, 'event') };
}

/** 一个 `sandbox/mode`、`plan/mode`、`approval/policy` 或 `permission/preset` 值。 */
export function readModeValue(data: unknown): string | undefined {
  if (!isRecord(data)) return undefined;
  return str(data, 'mode') ?? str(data, 'policy') ?? str(data, 'preset') ?? str(data, 'name');
}

/** `command/run` 负载——用户派发的斜杠命令。 */
export function readCommandRun(data: unknown): { name: string; args?: string } | undefined {
  if (!isRecord(data)) return undefined;
  const name = str(data, 'name');
  if (name === undefined) return undefined;
  return { name, args: str(data, 'args') };
}

/** `compaction/*` 载荷；在整个区间中每个字段都是可选的。 */
interface CompactionPayload {
  readonly id?: string;
  readonly reason?: string;
  readonly removed?: number;
}

/** 收窄 `compaction/start` 或 `compaction/end` 载荷。 */
export function readCompaction(data: unknown): CompactionPayload {
  if (!isRecord(data)) return {};
  return {
    id: str(data, 'id') ?? str(data, 'compactionId'),
    reason: str(data, 'reason') ?? str(data, 'trigger'),
    removed: num(data, 'removed') ?? num(data, 'pruned'),
  };
}

/** 缩减为进度计数器的 `todo/write` 载荷。 */
export function readTodos(
  data: unknown,
): { done: number; total: number; current?: string } | undefined {
  if (!isRecord(data)) return undefined;
  const todos = data.todos;
  if (!Array.isArray(todos)) return undefined;
  let done = 0;
  let current: string | undefined;
  for (const item of todos) {
    if (!isRecord(item)) continue;
    const status = str(item, 'status');
    if (status === 'completed') done += 1;
    else if (status === 'in_progress' && current === undefined) current = str(item, 'content');
  }
  return { done, total: todos.length, current };
}
