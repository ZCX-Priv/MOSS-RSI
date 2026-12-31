// src/modules/contracts.ts
// 跨模块服务接口契约。
// 各业务模块实现这些接口，通过 ServiceRegistry 注册；其他模块按需 resolve。
// 这样避免模块之间的直接依赖，所有跨模块通信都通过接口契约。

import type {
  ChangeTracker,
  FileHistoryEntry,
  NetFileChange,
  TrackRequest,
  UndoResult,
  WatchChangeRequest,
} from './file-history/types';
import type { ModelConfig, StreamDelta, UnifiedRequest, UnifiedResponse } from './llm/types';
import type { AutoModelState } from './model-archive/types';
import type { TodoItem } from './tools/todo/shared/store';
import type {
  AskOutcome,
  AskQuestion,
  RunCodeProgressEvent,
  Tool,
  ToolContext,
  ToolResult,
} from './tools/types';
export type { FilesysService, TerminalChangeReport } from './filesys/types';
export type {
  TerminalService,
  TerminalInfo,
  TerminalRunResult,
  InterpreterKind,
} from './terminal/types';
export type {
  ComputerService,
  ComputerStatus,
  ComputerActivity,
  ComputerWindowInfo,
  ComputerCapture,
  ComputerToolResult,
  ComputerCallOptions,
  ComputerFocusResult,
  ComputerProcessWindow,
  ComputerWindowTarget,
  ComputerOverlayWindow,
  ComputerPreviewTarget,
} from './computer/types';
export type {
  BrowserService,
  BrowserStatus,
  BrowserMode,
  BrowserCdpStatus,
  BrowserInstanceInfo,
  BrowserTabInfo,
  BrowserBuiltinStatus,
  BrowserExtensionStatus,
  BrowserCftStatus,
  BrowserBridgeStatus,
  BrowserSnapshot,
  BrowserScreenshot,
  BrowserRect,
  BrowserFrameInfo,
  BrowserFrameWaitOptions,
  BrowserFrameWaitResult,
  BrowserHoldOptions,
  BrowserMacroStep,
  BrowserMacroStepResult,
  BrowserMacroResult,
  BrowserPageInfo,
  BrowserConsoleEntry,
  BrowserConsoleResult,
  BrowserToolConfig,
  BrowserInstallerStatus,
  BrowserInstallerBrowser,
  BrowserInstallerState,
  BrowserFocusResult,
} from './browser/types';
import type {
  PermissionMode,
  SafetyDecision,
  SafetyRequest,
  SafetyReviewConfig,
  SafetyRules,
} from './safety/types';
export type {
  PermissionMode,
  SafetyDecision,
  SafetyRequest,
  SafetyReviewConfig,
  SafetyRules,
} from './safety/types';

// ============================================================================
// LLM Router（由 LLM 插件注册，ServiceNames.LLM_ROUTER）
// ============================================================================

export interface LLMRouter {
  /**
   * 发送非流式请求。
   * @param req 统一请求（req.model 为 ModelConfig.id 或 API 模型名）
   * @param signal 中断信号，传入后底层 HTTP 请求可被外部 abort
   */
  complete(req: UnifiedRequest, signal?: AbortSignal): Promise<UnifiedResponse>;

  /**
   * 发送流式请求。
   * @param signal 中断信号，传入后底层 HTTP 请求可被外部 abort
   * @returns 异步迭代器，逐个产出 StreamDelta
   */
  stream(req: UnifiedRequest, signal?: AbortSignal): AsyncIterable<StreamDelta>;

  /**
   * 使用显式模型配置发送非流式请求。
   * 供"模型尚未写入 api.json"的场景（如添加模型时的 AI 建档）使用。
   */
  completeWithConfig?(
    cfg: ModelConfig,
    req: UnifiedRequest,
    signal?: AbortSignal,
  ): Promise<UnifiedResponse>;

  /**
   * 使用显式模型配置发送流式请求（同上，供建档智能体流式输出）。
   */
  streamWithConfig?(
    cfg: ModelConfig,
    req: UnifiedRequest,
    signal?: AbortSignal,
  ): AsyncIterable<StreamDelta>;
}

// ============================================================================
// Tool Registry（由 Tools 插件注册，ServiceNames.TOOL_REGISTRY）
// ============================================================================

export interface ToolRegistry {
  /** 注册工具 */
  register(tool: Tool): void;
  /** 注销工具 */
  unregister(name: string): void;
  /** 获取工具 */
  get(name: string): Tool | null;
  /** 该工具是否声明可同轮并行（只读、无副作用；缺省 false） */
  isParallelSafe?(name: string): boolean;
  /** 列出所有工具 */
  list(): Tool[];
  /** 列出所有工具的 schema（供 LLM 注入） */
  listSchemas(): Array<{
    name: string;
    description: string;
    inputSchema: unknown;
    annotations?: Record<string, unknown>;
  }>;
  /** 判断工具是否启用（从 config.tools[name].enabled 读取，缺失默认 true） */
  isEnabled(name: string): boolean;
  /** 执行工具 */
  execute(name: string, params: unknown, ctx: ToolContext): Promise<ToolResult>;
}

// ============================================================================
// Context Engine（由 Context 插件注册，ServiceNames.CONTEXT_ENGINE）
// ============================================================================

import type {
  CompactionRecord,
  CompactPreview,
  ContextMessage,
  ContextSessionLike,
  ContextStats,
  HealResult,
  ManualCompactResult,
  PreparedRequest,
  SessionStoreBridge,
} from './context/types';

/** agent 引擎调用 prepareRequest 的输入参数 */
interface ContextPrepareOptions {
  cwd: string;
  /** 主模型请求名 */
  model: string;
  modelDisplayName: string;
  /** 上下文窗口 token（缺省由引擎从模型配置解析） */
  windowTokens?: number;
  /** 本轮请求 max_tokens（输出预算；计算可用输入预算必须扣除） */
  maxOutputTokens?: number;
  /** tools schema 的 token 估算（校准分母包含它） */
  toolsTokensEstimate?: number;
  /** 调用方临时背景消息（仅本次请求视图、不持久化；如侧边对话的主会话上下文） */
  ephemeralMessages?: ContextMessage[];
}

/**
 * 上下文引擎服务契约（基础设施级：拼接/压缩/自愈/预算/治理/遥测）。
 * agent 模块为调用方：run 循环每轮调用 prepareRequest，工具执行前调用 healToolCall。
 */
export interface ContextEngine {
  /** 每轮 LLM 请求前的统一流水线（env 保障 → 压缩决策 → 视图构建） */
  prepareRequest(
    session: ContextSessionLike,
    opts: ContextPrepareOptions,
  ): Promise<PreparedRequest>;
  /** 工具调用自愈：参数修复 → 工具名纠正 → schema 校验修正 */
  healToolCall(toolName: string, args: string): HealResult;
  /** agent 模块注入会话存取桥（get/persist；依赖方向 agent → context） */
  bindSessionStore(bridge: SessionStoreBridge): void;
  /** run 开始/结束的 busy 标记（手动压缩仅空闲可用） */
  markBusy(sessionId: string): void;
  markIdle(sessionId: string): void;
  /** engine 每轮流结束后上报 usage（缓存命中采样 + 视图估算校准 + 真实 usage 锚点） */
  onTurnUsage(
    sessionId: string,
    usage: { promptTokens: number; cachedTokens: number; completionTokens?: number },
  ): void;
  /** 手动压缩（空闲时；focus 为附加焦点） */
  manualCompact(sessionId: string, focus?: string): Promise<ManualCompactResult>;
  /**
   * 模型自主压缩（运行中可用；context 工具 action=compact 调用）。
   * 与 manualCompact 复用同一压缩流程，但跳过 busy 检查，并以重入锁防并发。
   */
  compactNow(sessionId: string, focus?: string): Promise<ManualCompactResult>;
  /** 模型指定范围折叠（context 工具 action=compress；模型自写摘要） */
  compressRange(
    sessionId: string,
    input: { startRef: string; endRef: string; summary: string },
  ): Promise<ManualCompactResult>;
  /** 取回上下文块原文（默认写临时文件，返回路径 + 预览） */
  decompressBlock(
    sessionId: string,
    blockIdOrRef: string,
    opts?: { inline?: boolean; maxInlineTokens?: number },
  ): {
    ok: boolean;
    reason?: string;
    blockId?: string;
    refs?: string[];
    tokens?: number;
    content?: string;
    path?: string;
    preview?: string;
  };
  /** 会话内检索（含已折叠原文；返回稳定 ref） */
  searchContext(
    sessionId: string,
    query: string,
    opts?: { topK?: number; includeTool?: boolean; includeFolded?: boolean },
  ): {
    ok: boolean;
    reason?: string;
    hits: Array<{
      ref: string;
      role: 'system' | 'user' | 'assistant' | 'tool';
      snippet: string;
      score: number;
      folded: boolean;
      timestamp?: string;
    }>;
  };
  /** 上下文状态（工具 action=status / 前端面板） */
  getContextStatus(sessionId: string): {
    sessionId: string;
    usedTokens: number;
    usedTokensReal: number | null;
    usableInputTokens: number;
    windowTokens: number;
    percentOfUsable: number;
    blocks: import('./context/types').ContextBlock[];
    foldedMessages: number;
    candidates: Array<{ startRef?: string; endRef?: string; tokens: number; count: number }>;
    nudge: { lastKind: string; lastAt: number };
  } | null;
  /** 400 兜底：强制压缩一次（跳过 busy 检查） */
  forceEmergencyCompact(sessionId: string): Promise<{ ok: boolean; reason?: string }>;
  /** 手动压缩预览（确认框数据） */
  previewCompact(sessionId: string): CompactPreview | null;
  /** 会话上下文统计（token 构成/缓存命中/压缩状态/系统分段） */
  getStats(sessionId: string): ContextStats | null;
  /** 压缩历史 */
  getCompactions(sessionId: string): CompactionRecord[];
  /**
   * 确认「本轮请求已成功送达」→ 把本轮内联发送过图片的消息标记为已发送（落盘）。
   * 之后这些图片在发送视图中降级为占位符（避免历史 base64 每轮重发撑爆请求体）。
   */
  confirmImagesSent(sessionId: string): void;
  /** 请求失败/中断 → 放弃本轮图片「已发送」标记（下次仍会重新发送该图片）。 */
  discardImagesSent(sessionId: string): void;
}

// ============================================================================
// Agent Engine（由 Agent 插件注册，ServiceNames.AGENT_ENGINE）
// ============================================================================

export interface AgentEngine {
  /**
   * 启动一轮任务（ReAct 循环）。
   * 流式事件通过 onEvent 回调推送。
   * @returns 最终的 assistant 消息
   */
  run(input: AgentRunInput): Promise<AgentRunResult>;

  /**
   * 创建真实任务（侧边栏可见；task.id 即 sessionId）。
   * automation 等后台模块用它把运行挂到真实任务上。
   */
  createTask(
    title: string,
    groupId?: string,
    id?: string,
    opts?: { rootSessionId?: string },
  ): import('./agent/task-store').TaskItem;

  /** 列出全部分组（含隐藏分组，供内部按 id/名查找；HTTP 边界另行过滤） */
  listTaskGroups(): import('./agent/task-store').TaskGroup[];

  /** 创建侧边对话任务（隐藏 sidechat 分组；id 即 sessionId） */
  createSideChat?(parentId: string, id?: string): import('./agent/task-store').TaskItem | null;

  /** 列出某主对话下的全部侧边对话任务（createdAt 升序） */
  listSideChats?(parentId: string): import('./agent/task-store').TaskItem[];

  /** 更新侧边对话标题/状态（open/closed） */
  updateSideChat?(
    id: string,
    patch: { title?: string; status?: 'open' | 'closed' },
  ): import('./agent/task-store').TaskItem | null;

  /** 读取任务元信息；不存在返回 null（IM/自动化等外部 run 校验会话归属用） */
  getTask?(id: string): import('./agent/task-store').TaskItem | null;

  /** 更新任务标题/所属分组（移组会同步搬移 session 文件） */
  updateTask?(
    id: string,
    patch: { title?: string; groupId?: string },
  ): import('./agent/task-store').TaskItem | null;

  /** 更新分组属性（名称 / 展开态） */
  updateTaskGroup?(
    id: string,
    patch: { name?: string; expanded?: boolean },
  ): import('./agent/task-store').TaskGroup | null;

  /** 会话级权限模式（子代理继承父会话模式 / 刷新恢复徽章用） */
  getPermissionMode?(sessionId: string): PermissionMode | undefined;

  /** 读取会话上下文（子代理派发时提取父任务目标；未知会话返回 null） */
  getSessionForContext?(sessionId: string): {
    messages: Array<{
      role: string;
      content: string;
      name?: string;
      deletedAt?: string;
      compacted?: boolean;
    }>;
  } | null;

  /** 切换会话权限模式（set 工具 kind=mode / WS permission.set 调用；需用户确认的提权由 safety 管线拦截） */
  setSessionPermissionMode?(sessionId: string, mode: PermissionMode): boolean;

  /** 会话自动选模状态（刷新恢复选择器 Switch / 已选模型） */
  getAutoModelState?(sessionId: string): AutoModelState | null;

  /** 当前 run 阶段（自动选模中 / 响应中；刷新/重连恢复占位文案用） */
  getRunPhase?(sessionId: string): RunPhase | undefined;

  /** 切换会话自动选模开关（选择器内"自动"Switch） */
  setSessionAutoModel?(sessionId: string, enabled: boolean): AutoModelState | null;

  /**
   * 标记会话为 headless（子代理/团队成员等无人交互的会话）。
   * headless 会话的权限确认不再等满默认超时，而是快速失败并给出明确文案。
   */
  markSessionHeadless?(sessionId: string, headless: boolean): void;
  /** 记录派生会话的父会话（归档检索沿父链只读回退） */
  setSessionLineage?(sessionId: string, parentSessionId?: string): void;

  /** 删除分组（清理隐藏分组与衍生会话用） */
  deleteTaskGroup(id: string, opts?: { moveTasksTo?: string; deleteTasks?: boolean }): boolean;

  /** 创建分组（source='folder' / hidden 的空组由 task-store 自动销毁；dir 支持嵌套目录） */
  createTaskGroup(
    name: string,
    source?: 'folder' | 'manual',
    opts?: { id?: string; dir?: string; hidden?: boolean },
  ): import('./agent/task-store').TaskGroup;

  /**
   * 前端回复 ask 工具的提问（accept=已回答 / cancel=取消）。
   * 必须携带会话 ID：不同会话的 toolCallId 可能重复，按 session+toolCallId 定位避免串话。
   * @returns true 表示匹配到本会话的 pending ask 并已 resolve；false 表示无匹配（可能已超时或不存在）。
   */
  resolveAsk(sessionId: string, toolCallId: string, outcome: AskOutcome): boolean;

  /**
   * 前端回复 confirm 确认。
   * @param remember 「始终允许」级别：session=写会话规则（内存）；global=写 config.safety.rules（持久）
   * @returns true 表示匹配到本会话的 pending confirm 并已 resolve；false 表示无匹配（可能已超时或不存在）。
   */
  resolveConfirm(
    sessionId: string,
    toolCallId: string,
    ok: boolean,
    remember?: 'session' | 'project' | 'global',
  ): boolean;

  /**
   * 消息撤回预览（dryRun）：定位目标用户消息，列出将被删除的消息与将被回滚的文件变更。
   * @param sessionId 会话 ID
   * @param messageTimestamp 前端用户消息的 timestamp（定位依据；找不到时回退 content 匹配）
   * @param content 用户消息文本（timestamp 定位失败时的回退依据）
   */
  previewTruncate(
    sessionId: string,
    messageTimestamp: string,
    content: string,
  ): TruncatePreview | null;

  /**
   * 执行消息撤回（截断）：软删除目标用户消息及其后全部消息，
   * 并联动 file-history 回滚该区间内 AI 产生的文件变更（回滚前自动备份，支持 redo）。
   * 成功后向该 session 推送 session-truncated WS 事件。
   * @param options.rollbackFiles 是否联动 file-history 回滚文件变更（默认 true）；传 false 时不回滚（供「重新生成」使用）
   */
  truncateFrom(
    sessionId: string,
    messageTimestamp: string,
    content: string,
    options?: { rollbackFiles?: boolean },
  ): Promise<TruncateResult | null>;

  /**
   * 恢复最近一次消息撤回（redo）：清除软删除标记 + 从回滚备份恢复文件。
   * 成功后向该 session 推送 session-restored WS 事件。
   */
  restoreTruncate(sessionId: string): Promise<TruncateRestoreResult | null>;

  /**
   * 会话历史分页视图（含服务端绝对 index，供前端做稳定 id 与游标分页）。
   * @param opts.limit 返回条数（缺省 = 全量，保持旧调用方兼容）
   * @param opts.before 返回 index < before 的区间（上滑加载更早）
   * @param opts.after 返回 index > after 的区间（断线/完成后的尾部补齐）
   */
  getHistoryPage?(
    sessionId: string,
    opts?: { limit?: number; before?: number; after?: number },
  ): {
    messages: Array<AgentMessage & { index: number }>;
    total: number;
    oldestIndex: number;
    newestIndex: number;
    hasMoreBefore: boolean;
  };

  /** 列出全部会话元信息（含隐藏会话；context 工具跨会话查询使用） */
  listSessions?(): Array<{
    id: string;
    createdAt: string;
    updatedAt: string;
    messageCount: number;
  }>;

  /** 获取会话可见历史（不含软删除消息；context 工具 action=read 使用） */
  getHistory?(sessionId: string): AgentMessage[];

  /** 进行中的流式草稿（刷新/重连后恢复半截回复 + 续接 offset） */
  getLiveDraft?(sessionId: string): import('./agent/live-draft').LiveDraft | null;

  /**
   * 历史智能检索（BM25）：检索当前仍存在于 session 的消息。
   * 压缩折叠会物理移除原文；折叠内容由 context 引擎的 SQLite 归档检索覆盖
   * （context 工具 action=search 会同时查当前消息与归档）。
   * @param input.scope 'current'=仅 sessionId 指定会话；'all'=全部会话
   * @param input.includeCompacted 兼容字段（物理折叠后 session 内不再有 compacted 消息）
   */
  searchMessages(input: HistorySearchInput): HistorySearchResult[];
}

/** 历史检索输入 */
export interface HistorySearchInput {
  query: string;
  scope: 'current' | 'all';
  /** scope='current' 时的目标会话 */
  sessionId?: string;
  /** 返回条数上限（默认 10，最大 50） */
  topK?: number;
  /** 是否包含已压缩（compacted）消息（默认 true） */
  includeCompacted?: boolean;
  /** 是否包含工具结果消息（默认 false，通常噪声较大） */
  includeTool?: boolean;
}

/** 历史检索命中项 */
export interface HistorySearchResult {
  sessionId: string;
  /** 消息在该会话全量数组中的下标 */
  index: number;
  role: 'system' | 'user' | 'assistant' | 'tool';
  /** 命中片段（截断展示） */
  snippet: string;
  /** BM25 得分（降序） */
  score: number;
  /** 该消息是否已被压缩折叠（原文仍在，仅不在发送视图） */
  compacted: boolean;
  timestamp?: string;
}

/** Agent 模板可执行配置（引擎只读取这些字段，避免直接依赖 subagent 实现） */
export interface AgentProfileLike {
  id: string;
  name: string;
  description?: string;
  /** 是否内置模板（内置模板的工具白名单不可被 UI 修改） */
  builtIn?: boolean;
  systemPrompt?: string;
  model?: string;
  /** 工具白名单；空/缺省 = 全部工具 */
  tools?: string[];
  maxTurns?: number;
  maxTokens?: number;
}

/** Agent 注册表最小查询契约 */
export interface AgentRegistryLike {
  get(id: string): AgentProfileLike | null;
  /** 列出全部 Agent（内置模板 + 自定义）；未实现时调用方降级为仅按 id 查询 */
  list?(): Array<{
    id: string;
    name: string;
    description?: string;
    builtIn?: boolean;
    default?: boolean;
  }>;
}

/** 工作台最小查询契约（Agent 引擎/PTC 使用，避免跨模块直接依赖 tools 实现） */
interface WorkspaceProfileLike {
  id: string;
  name: string;
  installed: boolean;
  prompt: string | null;
  skillNames: string[];
  mcpNames: string[];
  /** 不限制 Skill/MCP（通用工作台） */
  unrestricted: boolean;
}

/** 工作台注册表最小契约 */
export interface WorkspaceRegistryLike {
  get(id: string): WorkspaceProfileLike | null;
}

export interface AgentRunInput {
  sessionId: string;
  /** 用户最新输入文本 */
  userMessage: string;
  /** 本轮用户消息的附件绝对路径（纯路径引用；随用户消息持久化并由前端渲染卡片） */
  attachments?: string[];
  /** 模型名（可选，默认从配置）；特殊值 'auto' = 会话级自动选模（首次选择后锁定） */
  model?: string;
  /** Agent 配置 ID（可选；指定后按该 Agent 的 systemPrompt/model/tools/maxTurns/maxTokens 执行） */
  agentId?: string;
  /** 工作台 ID（可选；非 general 时按工作台清单隔离 Skill/MCP 并追加工作台提示词） */
  workspaceId?: string;
  /** 覆盖 Agent 模板的工具白名单（子代理派发用；不传=模板配置） */
  toolAllowlist?: string[];
  /** 覆盖最大轮数（0=不限制；不传=模板/全局配置） */
  maxTurns?: number;
  /**
   * 多智能体总线元信息；缺省按主代理注册。
   * 子代理由 SubagentRunner 注入 parentSessionId / parentToolCallId / depth。
   */
  bus?: {
    kind: 'main' | 'subagent';
    template?: string;
    name?: string;
    parentSessionId?: string;
    parentToolCallId?: string;
    taskSummary?: string;
    /** 嵌套深度（主=0，子=1，孙=2；runner 计算后传入） */
    depth?: number;
  };
  /**
   * 权限模式（前端 PermissionModeSelector 会话级传递）：
   * 'ask'=手动审批 / 'auto'=自动审批（L2 放行 L3 确认） / 'skip'=完全访问（仅查禁用）
   */
  permissionMode?: PermissionMode;
  /** 工作目录 */
  cwd: string;
  /**
   * 绕过全局 run 并发闸门（仅子代理内部运行使用）。
   * 子代理并发由 agent.maxConcurrentSubagents 独立控制，不应与用户会话争抢名额。
   */
  bypassRunLimiter?: boolean;
  /** 流式事件回调 */
  onEvent: (event: AgentEvent) => void;
  /** 中断信号 */
  signal?: AbortSignal;
  /** 运行实例 ID（前端生成，用于隔离不同 run 的事件） */
  runId?: string;
  /**
   * 前端为这条用户消息生成的稳定 id（随用户消息持久化，历史接口原样返回）。
   * 用途：前端「乐观写入的用户消息」与「服务端持久化副本」使用同一身份，
   * 尾部补齐/分页合并时按 id 天然去重，不会出现同一条消息渲染两份。
   */
  clientMessageId?: string;
  /** 引导消息队列（引导模式下，工具调用完成后检查并中止当前 run） */
  guideMessages?: GuidanceMessage[];
}

/**
 * 单次运行（run）级统计（每次用户发送消息后重置，跨轮累加）。
 * 前端中控台指标栏数据源：
 * - turns/steps：LLM 调用轮数 / 工具调用步数
 * - llmMs/toolMs：LLM 流式调用总耗时 / 工具执行总耗时
 * - ttftCount+ttftMsTotal：首 token 延迟样本（平均 = total/count）
 * - decodeMs：Σ(轮耗时−轮TTFT)，tok/s = outputTokens/decodeMs
 * - cachedTokens/inputTokens：缓存命中率 = cached/input（token 加权）
 */
export interface RunStats {
  runId?: string;
  turns: number;
  /** 本次 run 的轮数（每次 run 重置；与 turns 的会话级累计口径区分，供 X/N 进度显示） */
  runTurns: number;
  steps: number;
  llmMs: number;
  toolMs: number;
  ttftCount: number;
  ttftMsTotal: number;
  decodeMs: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
}

/**
 * 流式事件携带的续传信息（offset 协议）：
 * - messageId：本轮流式 assistant 消息的稳定 id（`<sessionId>#<msgSeq>`，
 *   msgSeq 为会话级单调序号，每 turn 消耗一个），
 *   逐轮唯一 → 每个 messageId 拥有独立的 offset 空间，前端据此判断「是否同一轮」。
 * - offset：该分片在其所属字段（content / thinking / 工具 arguments）中的起始字符下标。
 * - total：该分片结束后的累计长度（前端自检用）。
 * 前端 applyDelta 依据 offset 做「去重（重复投递）+ 续接（刷新/重连后接流）」。
 */
interface StreamChunkMeta {
  messageId?: string;
  offset?: number;
  total?: number;
}

/** 权限确认来源（区分主会话与不同子代理同时发起的申请） */
export interface ConfirmSource {
  kind: 'main' | 'subagent';
  sessionId: string;
  /** 子代理显示名（模板名） */
  name?: string;
  /** 子代理模板 id */
  template?: string;
  /** 发起子代理的父会话 id（主会话据此汇总展示） */
  parentSessionId?: string;
}

/**
 * 运行阶段：selecting-model = 自动选模中；responding = 正常响应中。
 * 前端据此把会话尾部的占位文案在「选择模型中」与「响应中」之间切换。
 */
export type RunPhase = 'selecting-model' | 'responding';

export type AgentEvent =
  /** 运行阶段变化（选模开始/结束；不写入会话消息） */
  | { type: 'run-phase'; sessionId: string; phase: RunPhase; runId?: string }
  /**
   * 用户消息已持久化（引擎统一发出，覆盖 WebUI / IM / MCP / 自动化等全部入口）。
   * 外部 run 没有前端乐观副本，必须靠该事件把用户消息实时同步到已订阅该会话的客户端；
   * clientMessageId 与历史副本同身份，尾部补齐时按 id 原位归并，不会重复渲染。
   */
  | {
      type: 'user-message';
      sessionId: string;
      content: string;
      /** 用户消息持久化时间（与 session.messages 中的副本一致，前端据此排序） */
      timestamp: string;
      /** 附件绝对路径（与 task.stream 的 attachments 语义对齐） */
      attachments?: string[];
      /** 用户消息的稳定身份（随消息持久化、历史接口原样返回） */
      clientMessageId: string;
      runId?: string;
    }
  | ({ type: 'assistant-text'; sessionId: string; text: string; runId?: string } & StreamChunkMeta)
  | ({
      type: 'assistant-thinking';
      sessionId: string;
      text: string;
      runId?: string;
    } & StreamChunkMeta)
  | ({
      type: 'assistant-thinking-translation-start';
      sessionId: string;
      runId?: string;
    } & StreamChunkMeta)
  | ({
      type: 'assistant-thinking-translation';
      sessionId: string;
      text: string;
      /** 译文语言标签（'zh' | 'en'） */
      lang?: string;
      runId?: string;
    } & StreamChunkMeta)
  | ({
      type: 'assistant-thinking-translation-end';
      sessionId: string;
      /** 翻译成功；skipped=true 表示思维链已是目标语言（无译文） */
      ok: boolean;
      /** 完整译文（流式增量后的最终校准值；失败/跳过时缺省） */
      translation?: string;
      /** 译文语言标签（'zh' | 'en'） */
      lang?: string;
      skipped?: boolean;
      error?: string;
      runId?: string;
    } & StreamChunkMeta)
  | ({
      type: 'tool-call-start';
      sessionId: string;
      toolName: string;
      toolCallId: string;
      args: unknown;
      runId?: string;
    } & StreamChunkMeta)
  | ({
      type: 'tool-call-delta';
      sessionId: string;
      toolCallId: string;
      argumentsDelta: string;
      runId?: string;
    } & StreamChunkMeta)
  | ({
      type: 'tool-call-executing';
      sessionId: string;
      toolName: string;
      toolCallId: string;
      runId?: string;
    } & StreamChunkMeta)
  | ({
      type: 'tool-call-end';
      sessionId: string;
      toolName: string;
      toolCallId: string;
      result: ToolResult;
      runId?: string;
    } & StreamChunkMeta)
  | {
      type: 'run-code-progress';
      sessionId: string;
      /** 外层 run_code 工具调用 id（进度挂在该卡片下） */
      toolCallId: string;
      payload: RunCodeProgressEvent;
      messageId?: string;
      runId?: string;
    }
  | { type: 'ask'; sessionId: string; toolCallId: string; questions: AskQuestion[]; runId?: string }
  | { type: 'ask-timeout'; sessionId: string; toolCallId: string; runId?: string }
  | {
      type: 'confirm-required';
      sessionId: string;
      toolCallId: string;
      toolName: string;
      question: string;
      details?: unknown;
      runId?: string;
      ruleSuggestion?: string;
      source?: ConfirmSource;
    }
  | { type: 'confirm-cancel'; sessionId: string; toolCallId: string; runId?: string }
  | {
      type: 'review-start';
      sessionId: string;
      toolCallId: string;
      toolName: string;
      parentSessionId?: string;
      runId?: string;
    }
  | {
      type: 'review-end';
      sessionId: string;
      toolCallId: string;
      toolName: string;
      decision: 'allow' | 'deny' | 'uncertain';
      reason?: string;
      riskLevel?: string;
      parentSessionId?: string;
      runId?: string;
    }
  | { type: 'stats-updated'; sessionId: string; stats: RunStats; runId?: string }
  | {
      type: 'error';
      sessionId: string;
      message: string;
      runId?: string;
      providerError?: string;
      messageId?: string;
    }
  | { type: 'done'; sessionId: string; finishReason: string; runId?: string };

export interface AgentRunResult {
  sessionId: string;
  /** max_turns = 达到工具调用最大轮数上限（agent.maxTurns） */
  finishReason: 'stop' | 'length' | 'error' | 'aborted' | 'max_turns';
  finalText: string;
  /** 完整的会话历史（含本轮） */
  history: AgentMessage[];
  /** 引导中止标记：工具调用完成后检测到引导消息，需自动启动新 run */
  guideInterrupt?: boolean;
  /** 引导消息内容（引导中止时携带，供 WsHandler 启动新 run） */
  guideMessage?: string;
  /** 引导消息附带的附件绝对路径（与 guideMessage 配对，供新 run 记录到用户消息） */
  guideAttachments?: string[];
}

/** 引导消息（引导模式下运行期间插入的用户消息） */
export interface GuidanceMessage {
  /** 用户输入文本 */
  message: string;
  /** 附件绝对路径（纯路径引用；透传到新 run 的用户消息上） */
  attachments?: string[];
  /** 前端为这条消息生成的稳定 id（续跑的 run 持久化时写入，保证与本地乐观副本同身份） */
  clientMessageId?: string;
}

export interface AgentMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /**
   * 本轮流式 assistant 消息的稳定身份（`<sessionId>#<turn>`，逐轮唯一）。
   * 落盘时从 liveDraft 写入；前端历史回放据此把「服务端正式消息」与「本地流式草稿」
   * 对齐为同一实体（同 id 原位 patch 而非删旧插新），消除回复结束时的重挂载闪烁。
   */
  messageId?: string;
  /** 用户消息附带的附件绝对路径（role=user；纯路径引用，供前端渲染附件卡片） */
  attachments?: string[];
  /**
   * 工具结果附带的图片绝对路径（role=tool；纯路径引用，base64 不落库）。
   * 发送请求时由 view-builder 实时读盘编码为多模态内容。
   */
  images?: string[];
  /**
   * 该消息附带的图片「已发送过」的时间（ISO 8601；role=user 的 attachments 与 role=tool 的 images 共用）。
   * 图片只在首次进入请求视图的那一轮以 base64 发送；此后构建视图时不再读盘内联，
   * 改为占位符（附原始路径，模型可随时用 read 工具重新查看）。
   * 目的：避免历史图片 base64 每轮重发导致请求体字节数无界增长（HTTP 413）。
   */
  imagesSentAt?: string;
  /**
   * 前端为该用户消息生成的稳定 id（role=user；前端随消息下发，后端持久化并原样返回）。
   * 前端据此把「乐观写入的本地消息」与「历史回放的同一条消息」视为同一实体，避免重复渲染。
   */
  clientMessageId?: string;
  toolCalls?: Array<{
    id: string;
    name: string;
    /** JSON 字符串（与 UnifiedToolCall.function.arguments 对齐） */
    arguments: string;
  }>;
  toolCallId?: string;
  thinking?: string;
  /**
   * 思维链译文（原文仍保存在 thinking；仅开启「思维链翻译」时写入）。
   * 与 thinking 用字段 + thinkingTranslationLang 标签区分，供前端「原文/翻译」切换与回传选择。
   */
  thinkingTranslation?: string;
  /** 思维链译文语言标签（'zh' | 'en'） */
  thinkingTranslationLang?: string;
  /**
   * 译文生成器版本：2 = 当前流式解析器；旧会话无此字段，前端不展示旧译文。
   */
  thinkingTranslationVersion?: number;
  /**
   * 思考签名（Anthropic thinking block 的 signature；流式 signature_delta 采集）。
   * 回传给 Anthropic 时须与 thinking 一同原样携带；其他 provider 不使用。
   */
  thinkingSignature?: string;
  /**
   * 本轮流式思考耗时（毫秒）：首个 thinking 分片到首个非思考内容分片之间的时长。
   * 落盘用于前端刷新/重进会话后展示「已完成思考 · Ns」。
   */
  thinkingMs?: number;
  /** 工具名（role=tool 时，部分 provider 用 name 区分工具来源） */
  name?: string;
  /** 工具结果是否为错误（role=tool 时；持久化用于前端刷新恢复错误样式） */
  isError?: boolean;
  /** 工具结果元信息（role=tool 时；如 command/cwd/exitCode/structuredContent/resources） */
  metadata?: Record<string, unknown>;
  /** 该 assistant 消息内 todo 工具调用完成时的 todos 快照（用于前端按调用时刻渲染） */
  todoSnapshot?: TodoItem[];
  /** 消息创建时间（ISO 8601；旧数据可能缺失）。消息撤回的时间区间定位依据 */
  timestamp?: string;
  /** 软删除时间（ISO 8601）。非空表示已被消息撤回截断，构建 LLM 上下文时过滤 */
  deletedAt?: string;
  /** 稳定消息引用（m00001…；上下文引擎分配，永不变、永不复用） */
  ref?: string;
  /** 折叠时间（压进上下文块；发送视图排除，原文保留可检索/解压） */
  foldedAt?: string;
  /** 所属上下文块 id（b1、b2…） */
  foldedBy?: string;
  /**
   * 压缩折叠标记：该消息已被压缩摘要替代（发送视图排除）。
   * 上下文引擎物理折叠时写入；原始上下文仍保存在 session JSON 中供检索。
   */
  compacted?: boolean;
}

/** 消息撤回（截断）预览结果 */
export interface TruncatePreview {
  /** 将被删除的消息（含目标用户消息及其后全部） */
  messagesToRemove: Array<{ index: number; role: string; content: string; timestamp?: string }>;
  /** 将被回滚的文件变更（来自 file-history transcript 时间区间） */
  fileChanges: Array<{ absPath: string; operation: string; toolName: string; timestamp: string }>;
  /** 文件回滚被跳过的原因（诚实降级：不再静默跳过，前端如实提示） */
  rollbackSkippedReason?: 'no-file-history' | 'no-timestamp';
}

/** 消息撤回（截断）执行结果 */
export interface TruncateResult {
  /** 被软删除的消息数 */
  removedCount: number;
  /** 成功回滚的文件数 */
  rolledBackFiles: number;
  /** 回滚失败的条目 */
  rollbackFailed: Array<{ absPath: string; error: string }>;
  /** 截断起点时间戳（前端据此删除本地消息） */
  truncatedBeforeTimestamp: string;
  /** 是否回滚了文件变更 */
  fileRollbackPerformed: boolean;
  /** 文件回滚被跳过的原因（诚实降级：不再静默跳过，前端如实提示） */
  rollbackSkippedReason?: 'no-file-history' | 'no-timestamp' | 'skipped-by-caller';
}

/** 消息撤回恢复（redo）结果 */
export interface TruncateRestoreResult {
  /** 恢复的消息数 */
  restoredCount: number;
  /** 成功恢复的文件数 */
  restoredFiles: number;
  /** 恢复失败的条目 */
  restoreFailed: Array<{ absPath: string; error: string }>;
}

// ============================================================================
// MCP Manager（由 MCP 插件注册，ServiceNames.MCP_MANAGER）
// ============================================================================

/** MCP 工具注解（从 MCP 服务器透传） */
export interface McpToolAnnotations {
  title?: string;
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
  openWorldHint?: boolean;
}

export interface MCPManager {
  /** 列出所有已定义 MCP 服务器（含未连接与禁用） */
  listServers(): Array<{
    name: string;
    /** connecting = 正在建立连接（启动/安装/重连中） */
    status: 'connecting' | 'connected' | 'disconnected' | 'error';
    toolCount: number;
    enabled: boolean;
    transport?: string;
    /** 服务器定义（供前端展示与诊断） */
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    url?: string;
    headers?: Record<string, string>;
    /** 最近一次连接失败/意外断开的原因 */
    lastError?: string;
    /** 市场来源（仅通过 MCP 市场安装的服务器携带） */
    market?: {
      source: 'mcpmarket' | 'official' | 'modelscope';
      id: string;
      version?: string;
      /** 市场图标（管理面板优先展示） */
      iconUrl?: string;
    };
  }>;
  /** 列出指定服务器的工具（仅已连接且启用的服务器；透传 annotations/title） */
  listTools(serverName?: string): Array<{
    server: string;
    name: string;
    title?: string;
    description?: string;
    inputSchema?: unknown;
    annotations?: McpToolAnnotations;
  }>;
  /** 查询某服务器定义的启用状态（未定义返回 null） */
  isServerEnabled(serverName: string): boolean | null;
  /** 查询某 MCP 工具的注解（server 未连接或工具不存在返回 null） */
  getToolAnnotations(serverName: string, toolName: string): McpToolAnnotations | null;
  /** 调用 MCP 工具（structured 输出与 resource 完整保留；opts 控制超时/中断/elicitation） */
  callTool(
    serverName: string,
    toolName: string,
    args: unknown,
    opts?: {
      timeoutMs?: number;
      signal?: AbortSignal;
      /** elicitation 桥：MCP 服务器向用户请求输入（缺省时 decline） */
      elicit?: (req: {
        message: string;
        requestedSchema?: Record<string, unknown>;
      }) => Promise<
        | { action: 'accept'; content: Record<string, string | number | boolean> }
        | { action: 'decline' }
        | { action: 'cancel' }
      >;
    },
  ): Promise<{
    content: Array<
      | { type: 'text'; text: string }
      | { type: 'image'; data: string; mimeType: string }
      | { type: 'resource'; uri: string; mimeType?: string; text?: string; blob?: string }
    >;
    isError?: boolean;
    /** MCP structured output（2025-06-18 规范），存在时优先于 text 解析 */
    structured?: unknown;
  }>;
  /** 启动/重启指定服务器（verbose 用于市场安装时输出依赖下载/安装日志） */
  connect(serverName: string, opts?: { timeoutMs?: number; verbose?: boolean }): Promise<void>;
  /** 断开指定服务器 */
  disconnect(serverName: string): Promise<void>;
  /** 重载所有服务器（配置变更后） */
  reloadAll(): Promise<void>;
  /** 新建服务器定义（写 ~/.moss/mcps/<name>.json 并尝试连接） */
  createServer(name: string, def: unknown, opts?: { connect?: boolean }): Promise<void>;
  /** 更新服务器定义（写回文件，目录 watch 自动 reload） */
  updateServer(name: string, def: unknown, opts?: { connect?: boolean }): Promise<void>;
  /** 删除服务器定义（先断开，再删 ~/.moss/mcps/<name>.json） */
  deleteServer(name: string): Promise<void>;
}

// ============================================================================
// Server Instance（由 Server 插件注册，ServiceNames.SERVER_INSTANCE）
// ============================================================================

export interface ServerInstanceLike {
  readonly host: string;
  readonly port: number;
  readonly baseUrl: string;
  broadcastWS(message: unknown): void;
  sendToSession(sessionId: string, message: unknown): void;
  /** 外部 run（MCP 派发 / 自动化）转发 agent 事件到 session 订阅者（高频类型自动合帧） */
  sendAgentEvent(sessionId: string, event: AgentEvent): void;
  /** 注册外部发起的活跃 run（automation 等不经 task.stream 的运行）：
   *  session.subscribe/task.switch 的 running 判定包含该 session；task.abort 可中断 */
  registerExternalRun(sessionId: string, controller: AbortController): void;
  /** 注销外部活跃 run（仅当注册的 controller 仍是当前活跃 run 时移除，防误删用户新 run） */
  unregisterExternalRun(sessionId: string, controller: AbortController): void;
  /**
   * 该会话是否仍有任务在跑（权威运行态）。
   * 覆盖 task.stream 与 registerExternalRun 注册的全部 run（automation / MCP 等），
   * 供任务列表与状态快照接口给出「刷新后不丢」的运行态。
   */
  isSessionRunning?(sessionId: string): boolean;
}

// ============================================================================
// File History Service（由 file-history 模块注册，ServiceNames.FILE_HISTORY）
// 三层文件历史架构：Track（统一变更追踪）+ Snapshot（每轮快照）+ JSONL 持久化
// ============================================================================

export interface FileHistoryService {
  /**
   * 统一变更追踪入口（tracker 对象模式）：变更前调用（terminal 为事后回填调用）。
   * 内部按 toolName 分发：write/edit/delete 做改前备份（文件不存在记 create 收据）；
   * move/copy 构造无备份收据；terminal 按 terminalBefore 缓存内容回填备份。
   * @returns ChangeTracker：变更后调 tracker.commit(after) 登记历史条目；
   *          变更失败不调 commit 即丢弃（孤儿备份由 retention 回收）。
   *          enabled=false 时返回 no-op tracker。
   */
  track(req: TrackRequest): Promise<ChangeTracker>;

  /** 校验本会话是否 read 过该文件（read-before-mutate 约束） */
  isRead(sessionId: string, absPath: string): boolean;

  /** 标记文件已被 read（read 工具调用时注册，传入内容 sha） */
  markRead(sessionId: string, absPath: string, sha: string): void;

  /** Layer 2：创建快照（每轮 LLM 响应后异步调用）。当前实现为 no-op，预留扩展点。 */
  createSnapshot(sessionId: string): Promise<void>;

  /** 撤销最近 N 次文件变更（默认 1 次）。先恢复成功再移除条目，失败条目保留可重试。 */
  undo(sessionId: string, steps?: number): Promise<UndoResult>;

  /** 列出某会话的文件历史（前端 UI 用；含已回滚标记条目） */
  listHistory(sessionId: string): FileHistoryEntry[];

  /**
   * 实时文件监控登记一次外部变更：before 自动写入内容寻址备份，
   * 与最近条目按 hash/时间窗口去重后写 transcript。
   */
  recordWatchChange(req: WatchChangeRequest): void;

  /** 按文件聚合的净差异（「文件变更」面板主视图数据源） */
  listNetChanges(sessionId: string): NetFileChange[];
  /** 异步版净差异（HTTP 路由用） */
  listNetChangesAsync?(sessionId: string): Promise<NetFileChange[]>;

  /** 本会话活跃条目涉及的路径去重列表（终端快照预读/监控补全用） */
  listTrackedPaths(sessionId: string): string[];

  /**
   * 回滚时间区间内的全部文件变更（消息撤回联动，标记制）。
   * Phase 1 全量 redo 备份（不动文件）；Phase 2 逆序恢复，成功才追加
   * toolName='rollback' 的 R 条目（含 rollbackOf 反向引用）并给原始条目打
   * rolledBackAt 标记（不物理删除，redo 后清除标记，支持无限次撤回/恢复循环）。
   * @returns rollback entry id 列表（供 redoRollback）
   */
  rollbackRange(
    sessionId: string,
    fromTs: string,
    toTs: string,
  ): Promise<{
    rollbackIds: string[];
    failed: Array<{ absPath: string; error: string }>;
  }>;

  /**
   * 恢复一次回滚（redo）：按 rollbackOf 配对——单条 R 恢复成功则移除该 R
   * 并清除对应原始条目的 rolledBackAt 标记；失败的 R 保留（可重试）。
   */
  redoRollback(
    sessionId: string,
    rollbackIds: string[],
  ): Promise<{
    failed: Array<{ absPath: string; error: string }>;
  }>;

  /** 恢复到指定历史条目（前端 UI 用，撤销该条目对应的变更；拒绝已回滚/R 条目） */
  restore(sessionId: string, entryId: string): Promise<UndoResult>;

  /** 清理会话资源（会话结束时调用，清空内存 ledger） */
  clearSession(sessionId: string): void;

  /** 获取回收站目录路径（供 delete 工具 trash 模式调用 moveToTrash） */
  getTrashDir(): string;
}

// ============================================================================
// Safety Service（由 safety 模块注册，ServiceNames.SAFETY）
// 统一权限决策入口：所有工具（builtin/custom/MCP/mcp）执行前必须经过 evaluate。
// ============================================================================

export interface SafetyService {
  /** 全局默认权限模式（config.safety.defaultMode） */
  getDefaultMode(): PermissionMode;
  /** 确认超时（分钟；0=永不超时） */
  getConfirmTimeoutMinutes(): number;
  /** 自动审查配置（config.safety.review；实时读取） */
  getReviewConfig(): SafetyReviewConfig;
  /** 统一权限决策（allow=放行 / ask=需用户确认 / deny=拒绝 / review=自动审查） */
  evaluate(req: SafetyRequest): SafetyDecision;
  /** 添加会话级规则（「始终允许(会话)」；内存存储，刷新失效） */
  addSessionRule(sessionId: string, list: 'allow' | 'deny' | 'ask', rule: string): void;
  /** 清理会话规则（会话删除时调用） */
  clearSessionRules(sessionId: string): void;
  /** 添加全局持久规则（「始终允许(全局)」→ config.safety.rules + 广播 config:changed） */
  addGlobalRule(list: 'allow' | 'deny' | 'ask', rule: string): Promise<boolean>;
  /** 读取项目级规则（{cwd}/.moss/permissions.json） */
  listProjectRules(cwd: string): SafetyRules;
  /** 整体写入项目级规则 */
  saveProjectRules(cwd: string, rules: SafetyRules): Promise<boolean>;
  /** 追加单条项目级规则（「始终允许(本项目)」） */
  addProjectRule(cwd: string, list: 'allow' | 'deny' | 'ask', rule: string): Promise<boolean>;
  /** 生成「始终允许」规则建议（terminal 智能前缀 / MCP 全名 / 工具名） */
  generateRuleSuggestion(toolName: string, params: unknown): string;
}
