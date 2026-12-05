// UI/src/store/index.ts
// 全局状态：Zustand。迁移自 webui/src/store/index.ts 并扩展新切片。
// 切片：会话/消息/输入/生成态/模型/Agent/任务/任务分组/Todo/Context/
//       自动化/插件/Skills/MCP/配置/WS/面板。

import { create } from 'zustand';
import { idbSet } from '../utils/idb';
import { normalizeShortcut } from '../utils/shortcut';
import { DEFAULT_WORKSPACE_ID } from '../lib/workspace';
import type {
  AppConfig,
  ApiConfig,
  TaskMessage,
  PendingAsk,
  PendingConfirm,
  Session,
  McpServer,
  McpTool,
  TaskItem,
  TaskGroup,
  TodoItem,
  ContextFile,
  ProviderItem,
  AgentItem,
  WorkspaceSummary,
  AutomationItem,
  AutomationRun,
  SkillItem,
  ToolItem,
  CommandItem,
  SidebarTab,
  SidebarTabType,
  PermissionMode,
  AutoModelState,
  RunPhase,
  RunStats,
  ContextStats,
  HistoryMeta,
  TerminalInfo,
  ToolCall,
} from '../types/api';
import { DEFAULT_RENDER_SETTINGS, isValidRenderSettings, type RenderSettings } from '../render/core/types';
import { fileNameOf } from '../render/file/detector';
import { DEFAULT_ANIMATION_SETTINGS, isValidAnimationSettings, type AnimationSettings } from '../types/animation';
import { diag } from '../lib/diag';
import type { ComposerToken } from '../components/shared/mention-data';
import {
  type ActiveRun,
  appendTerminatedRunId,
  finalizeMessage,
  isRunTerminated,
  withoutTerminatedRunId,
} from '../lib/run-state';

// ============================================================================
// State
// ============================================================================

/** 排队消息（每会话至多一条；多次发送会被合并到同一条，用换行 + 分隔符分隔） */
export interface QueuedMessage {
  id: string;
  content: string;
  timestamp: string;
  /** 附件绝对路径（出队发送时透传） */
  attachments?: string[];
}

/** 发送区草稿附件（只存路径元数据，不存文件内容） */
export interface ComposerDraftAttachment {
  path: string;
  name: string;
  size: number;
}

/** 发送区草稿（wire 文本 + 附件元数据；按会话独立持久化） */
export interface ComposerDraft {
  text: string;
  attachments: ComposerDraftAttachment[];
  updatedAt: number;
}

/** 单草稿正文上限（字符；超限不落盘，内存仍保留） */
const COMPOSER_DRAFT_MAX_TEXT = 32_768;
/** 全部草稿正文总上限（字符；约 400KB UTF-16） */
const COMPOSER_DRAFT_TOTAL_MAX_TEXT = 204_800;
/** 最多持久化的会话草稿数 */
const COMPOSER_DRAFT_MAX_SESSIONS = 50;
/** 单草稿附件数上限 */
const COMPOSER_DRAFT_MAX_ATTACHMENTS = 50;

/** 多条排队消息合并时的分隔符（换行 + 分隔线，保证可读且便于区分来源） */
const QUEUE_MERGE_SEPARATOR = '\n\n---\n\n';

/** 合并两批附件路径（去重、保序；空则返回空对象以便展开） */
function mergeAttachments(a?: string[], b?: string[]): { attachments?: string[] } {
  const uniq = Array.from(new Set([...(a ?? []), ...(b ?? [])]));
  return uniq.length > 0 ? { attachments: uniq } : {};
}

/** 清理不在 dirs 中的「最近使用」别名；无需变更时返回原对象引用（避免多余写盘） */
function pruneAliases(aliases: Record<string, string>, dirs: string[]): Record<string, string> {
  const keep = new Set(dirs);
  const out: Record<string, string> = {};
  let changed = false;
  for (const [k, v] of Object.entries(aliases)) {
    if (keep.has(k)) out[k] = v;
    else changed = true;
  }
  return changed ? out : aliases;
}

/** 消息时间戳（ms）；非法/缺失视为 0（排在最早，稳定排序下保持相对位置） */
function tsOf(m: TaskMessage): number {
  const t = Date.parse(m.timestamp);
  return Number.isFinite(t) ? t : 0;
}

/**
 * 归一为「时间升序」：把消息顺序从「到达顺序」改为「消息时间顺序」。
 *
 * 背景（倒序根因）：历史合并过去一律按到达顺序拼接（catchup `[...base, ...rest]`、
 * tail `[...resolved, ...localOnly]`、prepend `[...rest, ...base]`）。当「较新的消息先到、
 * 较早的历史后到」时（如刷新时半截草稿先 addMessage、随后 catchUpTail 才拉回更早历史），
 * 数组会变成「新在前、旧在后」→ 整段倒序。此处以时间升序作为**单一事实来源**统一归一。
 *
 * 时间相同则用服务端绝对下标（historyIndex）兜底，再相同则保持原相对顺序（sort 稳定）。
 */
function orderChronologically(list: TaskMessage[]): TaskMessage[] {
  return [...list].sort((a, b) => {
    const d = tsOf(a) - tsOf(b);
    if (d !== 0) return d;
    const ha = a.historyIndex ?? Number.MAX_SAFE_INTEGER;
    const hb = b.historyIndex ?? Number.MAX_SAFE_INTEGER;
    return ha - hb;
  });
}

/**
 * 思考计时打点：随 thinkingStreaming 的「开始/结束」翻转补齐本地时刻。
 * - 开始（true）：首个 thinking 分片时记录 thinkingStartedAt（实时秒数基准）
 * - 结束（true→false）：记录 thinkingEndedAt（后端 thinkingMs 回补前的冻结兜底）
 * 已存在则不改写（一次思考一段计时）。
 */
function stampThinkingTiming(
  m: TaskMessage,
  nextThinkingStreaming: boolean,
): Partial<TaskMessage> {
  if (nextThinkingStreaming) {
    return m.thinkingStartedAt ? {} : { thinkingStartedAt: new Date().toISOString() };
  }
  if (m.thinkingStreaming && !m.thinkingEndedAt) {
    return { thinkingEndedAt: new Date().toISOString() };
  }
  return {};
}

/**
 * 服务端历史副本 ↔ 本地运行态合并。
 *
 * 服务端落盘的 toolCalls 不带 status、也不含前端专用的 live 进度：
 * 直接整条覆盖会把「正在执行」抹成未知（卡片不转圈），或把已拿到的结果丢掉。
 * 规则：结果即完成（有 toolResult → done）；服务端缺少 status/live 时保留本地值；
 * toolResults 按 toolCallId 取并集（结果只增不减）。
 */
function mergeServerMessage(local: TaskMessage, server: TaskMessage): TaskMessage {
  const resultMap = new Map<string, NonNullable<TaskMessage['toolResults']>[number]>();
  for (const entry of local.toolResults ?? []) resultMap.set(entry.toolCallId, entry);
  // 服务端结果优先（可能是轻量投影；展开时由 useLazyToolResult 补全正文）
  // 服务端缺少 completedAt（旧投影）时保留本地打点，避免步骤计时丢失结束时刻
  for (const entry of server.toolResults ?? []) {
    const prev = resultMap.get(entry.toolCallId);
    resultMap.set(entry.toolCallId, {
      ...entry,
      ...(entry.completedAt || !prev?.completedAt ? {} : { completedAt: prev.completedAt }),
    });
  }
  const mergedResults = resultMap.size > 0 ? [...resultMap.values()] : undefined;
  const hasResult = (id: string): boolean => resultMap.has(id);

  const toolCalls = server.toolCalls?.length
    ? server.toolCalls.map((tc): ToolCall => {
        const localTc = local.toolCalls?.find((item) => item.id === tc.id);
        const status: ToolCall['status'] = hasResult(tc.id)
          ? 'done'
          : (tc.status ?? localTc?.status);
        const live = tc.live ?? localTc?.live;
        return {
          ...tc,
          ...(status ? { status } : {}),
          ...(live ? { live } : {}),
        };
      })
    : local.toolCalls;

  return {
    ...server,
    ...(toolCalls ? { toolCalls } : {}),
    ...(mergedResults ? { toolResults: mergedResults } : {}),
    streaming: false,
    thinkingStreaming: false,
    thinkingTranslationPending: false,
  };
}

/** 分组任务加载态（按需加载 + 组内分页）：groupId → { loaded, loading, hasMore, total } */
export interface GroupTasksMeta {
  /** 该分组第 1 页是否已加载（空组也会标记为已加载，避免重复请求） */
  loaded: boolean;
  /** 是否正在请求该分组任务 */
  loading: boolean;
  /** 组内是否还有未加载的任务页 */
  hasMore: boolean;
  /** 该分组任务总数（服务端权威，用于 hasMore 判定） */
  total: number;
}

/** 预取的历史页缓存条目（before = 请求时的 oldestIndex 游标） */
interface CachedHistoryPage {
  before: number;
  messages: TaskMessage[];
  page: { total: number; oldestIndex: number; newestIndex: number; hasMoreBefore: boolean };
}

interface UIState {
  // --- 会话 / 消息 ---
  activeSessionId: string | null;
  sessions: Session[];
  messagesBySession: Record<string, TaskMessage[]>;
  /** 会话历史预取缓存（按会话；仅内存，不改存储格式） */
  historyCacheBySession: Record<string, CachedHistoryPage[] | undefined>;
  /**
   * 历史分页元数据（按 sessionId 索引）：游标 = 服务端「过滤软删除后的消息下标」。
   * 上滑加载更早用 oldestIndex 作 before，断线/完成后补齐用 newestIndex 作 after。
   */
  historyMetaBySession: Record<string, HistoryMeta | undefined>;
  /** 是否正在生成（按 sessionId 索引；缺省视为 false）。写入只能来自权威信号（见 setRunning 注释） */
  generatingBySession: Record<string, boolean>;
  /** 运行阶段（selecting-model = 自动选模中，responding = 响应中；缺省按响应中渲染） */
  runPhaseBySession: Record<string, RunPhase | undefined>;
  /** 分组级运行会话（groupId → sessionId[]）：折叠分组不加载任务时用于组标题运行转圈 */
  runningSessionIdsByGroup: Record<string, string[]>;
  /** 分组级错误会话（groupId → sessionId[]）：折叠分组不加载任务时用于组标题错误图标 */
  errorSessionIdsByGroup: Record<string, string[]>;
  /** 每个会话最后一次运行时事件（running/error/终态）的本地时间；用于丢弃过期快照 */
  lastRuntimeEventAtBySession: Record<string, number>;
  /**
   * 当前活跃 run（sessionId → runId/epoch/startedAt）。
   * 与 generatingBySession 同时维护：生成态表示 UI，activeRun 表示「这一轮的身份」，
   * 用于 runId 校验、只定稿本轮消息、以及停止后识别旧 run 的迟到事件。
   */
  activeRunBySession: Record<string, ActiveRun | undefined>;
  /**
   * 已本地终止的 runId 集合（sessionId → 最近 N 个）。
   * 停止时不再删除当前 runId（删除会让过滤条件失效），而是记入此集合：
   * 此后该 run 的任何迟到分片/终态事件都被丢弃。
   */
  terminatedRunIdsBySession: Record<string, string[] | undefined>;
  /** 发送流程进行中（按 sessionId 索引；发送按钮显示转圈，流程结束即清除） */
  sendingBySession: Record<string, boolean>;
  /** 停止流程进行中（按 sessionId 索引；停止按钮显示转圈，后端确认 run 结束后清除） */
  stoppingBySession: Record<string, boolean>;
  /** 最近一轮运行是否出错（按 sessionId 索引；缺省视为 false，新流开始自动清除） */
  errorBySession: Record<string, boolean>;
  /** 工具发起的、等待用户回复的提问列表 */
  pendingAsks: PendingAsk[];

  /** 工具发起的、等待用户确认的请求列表 */
  pendingConfirms: PendingConfirm[];

  /** 自动审查进行中的会话计数（parentSessionId/sessionId → 数量；驱动中控岛「审查中」） */
  reviewingSessions: Record<string, number>;

  /** 消息撤回备份（redo 用）：sessionId → 被删消息快照与截断起点 */
  truncateBackups: Record<string, {
    /** 截断起点时间戳（恢复定位用） */
    messageTimestamp: string;
    /** 被删除的前端消息（按原顺序） */
    messages: TaskMessage[];
  } | undefined>;

  // --- 输入 / 工作目录 ---
  input: string;
  workingDirectory: string;
  /** 最近成功使用的目录（绝对路径），最多 5 条，新条目置顶 */
  recentDirectories: string[];
  /** 最近使用目录的自定义显示名（path → alias；仅影响列表显示） */
  recentDirectoryAliases: Record<string, string>;

  // --- 服务商（模型挂在服务商下；currentModel 为模型 id） ---
  providers: ProviderItem[];
  currentModel: string;

  // --- Agent / 工作台 ---
  agents: AgentItem[];
  /** 工作台列表（含内置通用工作台） */
  workspaces: WorkspaceSummary[];
  /** 当前工作台 id（默认 general） */
  currentWorkspaceId: string;

  // --- 任务 + 分组 ---
  tasks: TaskItem[];
  taskGroups: TaskGroup[];
  activeTaskId: string | null;
  /** 启动里程碑：当前路由页面（Suspense 内）是否已真正挂载 */
  bootPageReady: boolean;
  /** 启动里程碑：已就绪的会话 id（有 taskId 的路由据此判定首屏消息是否加载完） */
  bootSessionId: string | null;
  /** 启动里程碑：侧边栏任务分组（分组快照 + 展开组首页）是否已就绪 */
  bootSidebarReady: boolean;
  /** 分组任务加载态（按需加载 + 组内分页）：groupId → { loaded, loading, hasMore, total } */
  groupTasksMeta: Record<string, GroupTasksMeta | undefined>;

  // --- Todo / Context（按 sessionId 索引） ---
  todosBySession: Record<string, TodoItem[]>;
  contextBySession: Record<
    string,
    { files: ContextFile[]; totalTokens: number; maxTokens: number }
  >;
  /** 上下文引擎统计（token 构成/缓存命中/压缩状态/系统分段；context-stats-updated 事件维护） */
  contextStatsBySession: Record<string, ContextStats | undefined>;
  /** LLM 文件读取信号（每次 WS context-updated，即真实 read/grep/glob 调用，递增；历史恢复不触发） */
  contextFileReadSeqBySession: Record<string, number>;

  // --- 自动化 ---
  automations: AutomationItem[];
  automationHistory: Record<string, AutomationRun[]>;
  /** 新建/编辑自动化任务表单：是否打开 */
  automationFormOpen: boolean;
  /** 编辑模式的任务 id（null = 新建） */
  automationFormEditingId: string | null;
  /** 表单打开序号（每次 open 递增；作为 Dialog key 强制重挂载，保证表单状态独立不继承上次输入） */
  automationFormSeq: number;

  // --- Skills / Commands ---
  skills: SkillItem[];
  /** 自定义斜杠命令（~/.moss/commands/<name>.md；/ 菜单与设置页数据源） */
  commands: CommandItem[];

  // --- 工具（完整列表，含 enabled/source，供工具管理 UI） ---
  tools: ToolItem[];

  // --- 配置 ---
  appConfig: AppConfig | null;
  apiConfig: ApiConfig | null;

  // --- MCP ---
  mcpServers: McpServer[];
  mcpTools: McpTool[];

  // --- 运行统计（会话级；stats-updated 事件维护，run 级口径每次发送重置） ---
  runStatsBySession: Record<string, RunStats | undefined>;

  // --- 中控岛展开状态（会话级；默认折叠，undefined 视为折叠） ---
  hubActiveModuleBySession: Record<string, string | null | undefined>;

  // --- 工具图标映射（toolName → icon 字符串，由 /api/tools 拉取） ---
  toolIconMap: Record<string, string>;

  // --- WS ---
  wsStatus: 'connecting' | 'open' | 'closed' | 'error';
  /** 当前重连尝试次数（>0 表示处于重连中，状态条显示「正在重连（第 N 次）」） */
  wsReconnectAttempt: number;
  /** 下一次重连的预计时间戳（ms；null = 无待执行的退避重连） */
  wsNextRetryAt: number | null;
  /** 连接恢复计数：每次「断开后重新连上」+1（状态条短暂提示「已恢复」） */
  wsRestoredSeq: number;
  /** 会话状态恢复中（订阅 + 拉快照 + 恢复草稿，状态条显示「正在恢复会话状态」） */
  wsRestoringBySession: Record<string, boolean | undefined>;
  /** 尾部同步中（catchUpTail 拉取服务端正式消息，状态胶囊显示「正在同步最新消息」） */
  syncingBySession: Record<string, boolean | undefined>;

  // --- 发送快捷键（归一化格式：'enter' / 'mod+enter' / 任意自定义组合） ---
  sendShortcut: string;

  // --- 跟进行为（任务进行中发送消息时的处理方式） ---
  followUpBehavior: 'queue' | 'guide';
  /** 任务步骤展示挡位（全局偏好；IndexedDB 持久化） */
  stepDisplay: StepDisplayLevel;
  /** 阻止标签页休眠（Screen Wake Lock 开关；IndexedDB 持久化） */
  preventTabSleep: boolean;
  /** 排队消息队列（sessionId → 待发送消息；合并语义：每会话至多一条，多条用分隔符合并） */
  messageQueueBySession: Record<string, QueuedMessage[]>;
  /**
   * 输入框回填通道（「编辑队列消息」用）：TaskInput 监听 seq 变化把 text 写入编辑框。
   * seq 自增，保证「同一文本二次回填」也能触发一次消费。
   */
  composerInjection: {
    text: string;
    attachments?: string[];
    tokens?: ComposerToken[];
    /** 目标草稿键（会话 id；'' = 空白新建页）。缺省 = 兼容旧行为，任意页面可消费 */
    targetKey?: string;
    seq: number;
  } | null;
  /** 发送区草稿（sessionId → 草稿；'' 表示空白新建页）。切换路由/刷新后恢复 */
  composerDraftsBySession: Record<string, ComposerDraft | undefined>;

  // --- 外观设置（IndexedDB 持久化） ---
  /** 主题色（预设 ID 或自定义 oklch/hex 字符串） */
  accentColor: string;
  /** 字号 */
  fontSize: 'small' | 'medium' | 'large';
  /** 界面密度 */
  uiDensity: 'compact' | 'standard' | 'comfortable';
  /** 圆角大小 */
  cornerRadius: 'small' | 'standard' | 'large';
  /**
   * 右侧面板宽度占整窗宽度的比例（0~1）。
   * 三档预设见 RIGHT_PANEL_PRESETS；拖拽调宽直接改写该比例（精确百分比）。
   */
  rightPanelRatio: number;
  /** 右侧面板宽度是否由「手动拖拽」产生（true → 设置项显示「自定义」；选中预设后复位） */
  rightPanelCustom: boolean;

  // --- 执行权限模式（permissionMode=全局默认；permissionModeBySession=会话级覆盖） ---
  permissionMode: PermissionMode;
  /** 会话级权限模式覆盖（sessionId → mode；sendMessage 取当前会话值，缺省回退全局） */
  permissionModeBySession: Record<string, PermissionMode | undefined>;

  // --- 自动选模（会话级） ---
  /** 会话级自动选模状态（sessionId → 状态；选择器 Switch / 已选模型） */
  autoModelBySession: Record<string, AutoModelState | undefined>;
  /** 空白新会话草稿的自动开关（尚未创建 session 时使用） */
  draftAutoModel: boolean;
  /**
   * 已发起「自动」请求、但尚未收到服务端 autoModel 确认的会话。
   * 用于新会话首帧：切到新会话时服务端选模尚未开始/完成，避免选择器闪回默认或上次手动模型。
   */
  pendingAutoBySession: Record<string, boolean | undefined>;

  // --- 右侧边栏标签页（会话级，IndexedDB 持久化） ---
  /** taskId → 标签集合与活跃标签（各会话独立；'' key = 空白页，无记录时回退默认「开始」） */
  sidebarTabsBySession: Record<string, SessionSidebarTabs | undefined>;
  /**
   * 持久终端元数据（会话级内存态；终端本体在后端进程内存，刷新后由 terminal.list 复原）。
   * 值为 { list, activeId }。
   */
  terminalsBySession: Record<string, { list: TerminalInfo[]; activeId?: string } | undefined>;
  /**
   * 终端 PTY 后端兼容信息（Windows ConPTY；随 terminal.list 同帧下发）。
   * xterm 的 `windowsPty` 启发式依赖 buildNumber 才能生效（用于修正 ConPTY
   * 回显/reflow 的重复错乱）；非 Windows 或未知为 null。
   */
  terminalPtyBackend: { backend: 'conpty'; buildNumber: number } | null;
  /** 右侧面板展开态（会话级内存态：各会话独立互不影响，重挂载不重置；'' key = 空白页） */
  rightPanelOpenBySession: Record<string, boolean | undefined>;
  /**
   * 文件预览弹层路径（内存态；仅移动端从「非侧边栏」入口触发时使用）。
   * null = 关闭。桌面端统一走右侧边栏标签，不使用该弹层。
   */
  filePreviewDialogPath: string | null;

  // --- 渲染设置（render 模块，IndexedDB 持久化） ---
  renderSettings: RenderSettings;
  /** 动画设置（总开关+分开关；IndexedDB 持久化） */
  animationSettings: AnimationSettings;
  /** 系统是否开启"减弱动态效果"（matchMedia 实时监听；true 时强制停用全部动画） */
  prefersReducedMotion: boolean;
}

/** 任务步骤展示挡位：简洁 / 标准 / 详细 / 原始内容 */
export type StepDisplayLevel = 'compact' | 'standard' | 'detailed' | 'raw';

/** 从 IndexedDB 预填充后写入 store 的持久化状态（各字段可选，值非法时忽略） */
export interface PersistedState {
  workingDirectory?: string;
  /** 当前工作台 id（默认 general；列表加载后校验有效性） */
  currentWorkspaceId?: string;
  recentDirectories?: string[];
  sendShortcut?: string;
  followUpBehavior?: 'queue' | 'guide';
  /** 任务步骤展示挡位（全局偏好） */
  stepDisplay?: StepDisplayLevel;
  /** 阻止标签页休眠（Screen Wake Lock） */
  preventTabSleep?: boolean;
  accentColor?: string;
  fontSize?: 'small' | 'medium' | 'large';
  uiDensity?: 'compact' | 'standard' | 'comfortable';
  cornerRadius?: 'small' | 'standard' | 'large';
  rightPanelRatio?: number;
  /** 右侧面板是否为「手动拖拽」产生的宽度（true → 设置项显示「自定义」） */
  rightPanelCustom?: boolean;
  permissionMode?: PermissionMode;
  /** 右侧边栏标签页（会话级持久化；不持久化 '' 键） */
  sidebarTabsBySession?: Record<string, SessionSidebarTabs>;
  renderSettings?: RenderSettings;
  animationSettings?: AnimationSettings;
  /** 排队消息队列（sessionId → 待发送消息）：刷新后不丢，按序继续投递 */
  messageQueues?: Record<string, QueuedMessage[]>;
  /** 发送区草稿（sessionId → wire 文本 + 附件元数据）：刷新/切换页面后恢复 */
  composerDrafts?: Record<string, ComposerDraft>;
  /** 最近使用目录的自定义显示名（path → alias） */
  recentDirectoryAliases?: Record<string, string>;
}

// ============================================================================
// Actions
// ============================================================================

interface UIActions {
  // 会话
  setActiveSession: (id: string | null) => void;
  setSessions: (s: Session[]) => void;
  addSession: (s: Session) => void;
  removeSession: (id: string) => void;

  // 消息
  setMessages: (sessionId: string, messages: TaskMessage[]) => void;
  addMessage: (sessionId: string, message: TaskMessage) => void;
  /**
   * 历史分页合并（按消息 id 归并）：
   * - 'tail'：权威替换（首屏 / 截断后重载），同时重置分页元数据
   * - 'prepend'：向前并入更早的一页（保持已有消息）
   * - 'catchup'：尾部增量补齐（并入后追加），本地与服务端同 id 的消息原位 patch
   *   （流式草稿 → 正式内容，key 不漂移零重挂载）；dropStreaming 时移除服务端未确认的草稿
   *   （dropStreamingIds 给定时**只**移除这些 id —— 由调用方传入「拉取前仍在流式的快照集合」，
   *   避免把拉取期间新一轮产生的流式消息一并丢掉）
   */
  mergeHistory: (
    sessionId: string,
    messages: TaskMessage[],
    mode: 'tail' | 'prepend' | 'catchup',
    page?: { total: number; oldestIndex: number; newestIndex: number; hasMoreBefore: boolean },
    opts?: { dropStreaming?: boolean; dropStreamingIds?: string[] },
  ) => void;
  /** 仅更新分页元数据（加载态 / 游标推进，不动消息） */
  patchHistoryMeta: (sessionId: string, patch: Partial<HistoryMeta>) => void;
  /** 缓存一页更早历史（预取；不并入可见列表） */
  cacheHistoryPage: (sessionId: string, entry: CachedHistoryPage) => void;
  /** 取缓存中离当前顶部最近的一页（无则 null） */
  takeCachedHistoryPage: (sessionId: string) => CachedHistoryPage | null;
  /** 清空某会话的预取缓存 */
  clearHistoryCache: (sessionId: string) => void;
  /** 清空分页元数据（截断/恢复后需重新按 tail 加载） */
  resetHistory: (sessionId: string) => void;
  /** 移除本地流式消息（服务端以正式历史消息重新给出时调用，避免重复渲染） */
  dropStreamingMessages: (sessionId: string) => void;
  updateMessage: (sessionId: string, messageId: string, patch: Partial<TaskMessage>) => void;
  appendToMessage: (
    sessionId: string,
    messageId: string,
    field: 'content' | 'thinking' | 'thinkingTranslation',
    text: string,
  ) => void;
  /** 合并 appendToMessage + updateMessage(thinkingStreaming) 为单次 set，降低高频流式更新的渲染压力 */
  appendTextAndMarkThinking: (
    sessionId: string,
    messageId: string,
    field: 'content' | 'thinking' | 'thinkingTranslation',
    text: string,
    thinkingStreaming: boolean,
  ) => void;
  clearMessages: (sessionId: string) => void;

  // 生成态
  /** 写入权威运行态（历史拉取永不写 false；只由状态快照/WS 完成事件/本地发送-中断写） */
  setGenerating: (sessionId: string, v: boolean) => void;
  /** 写入当前 run 阶段（run-phase 事件 / 状态快照恢复） */
  setRunPhase: (sessionId: string, phase: RunPhase | undefined) => void;
  /** 标记/清除发送流程进行中（发送按钮转圈） */
  setSending: (sessionId: string, v: boolean) => void;
  /** 标记/清除停止流程进行中（停止按钮转圈；只由后端终态信号清除） */
  setStopping: (sessionId: string, v: boolean) => void;
  /** 标记/清除 session 的错误态（新流开始时由 setGenerating 自动清除） */
  setTaskError: (sessionId: string, v: boolean) => void;
  /**
   * 将指定 session 中 streaming 的消息标记为已完成。
   * runId 给定时只定稿归属该 run 的消息（无 runId 的旧消息仍兜底处理）。
   */
  finalizeStreamingMessages: (sessionId: string, runId?: string) => void;
  /**
   * 收敛全会话工具状态：把非 done 的 toolCall 置为 done。
   * 终态事件（done/task.done/aborted）调用，兜住已定稿消息里的残留 executing。
   */
  finalizeToolCalls: (sessionId: string, runId?: string) => void;
  /**
   * 收敛除目标消息外所有消息的工具状态：新工具调用开始时，旧消息里的工具不可能还在执行。
   */
  finalizeToolCallsExcept: (sessionId: string, messageId: string) => void;
  /** 开始一轮 run：记录身份、点亮生成态、清除错误与停止态 */
  beginRun: (sessionId: string, runId: string) => void;
  /**
   * 本地终止一轮 run：记入终止集合、定稿本轮消息、熄灭生成态（keepGenerating 例外）。
   * 不删除当前 runId —— 过滤由终止集合负责，避免旧 run 迟到事件被放行。
   */
  terminateRun: (sessionId: string, runId?: string, opts?: { keepGenerating?: boolean }) => void;
  /** 该 run 是否已被本地终止（ws-events 入口过滤用） */
  isRunTerminated: (sessionId: string, runId?: string) => boolean;

  // 输入 / 工作目录
  setInput: (input: string) => void;
  setWorkingDirectory: (cwd: string) => void;
  addRecentDirectory: (dir: string) => void;
  /** 从「最近使用」移除一条（并清理其别名） */
  removeRecentDirectory: (dir: string) => void;
  /** 设置/清空某条「最近使用」的自定义显示名（空串 = 清除别名） */
  renameRecentDirectory: (dir: string, alias: string) => void;
  /** 修改某条「最近使用」的目标路径（保留其在列表中的位置与别名） */
  updateRecentDirectoryPath: (oldPath: string, newPath: string) => void;

  // 服务商
  setProviders: (providers: ProviderItem[]) => void;
  setCurrentModel: (m: string) => void;

  // Agent
  setAgents: (a: AgentItem[]) => void;
  setWorkspaces: (list: WorkspaceSummary[]) => void;
  /** 切换当前工作台（持久化到 IndexedDB） */
  setCurrentWorkspace: (id: string) => void;

  // 任务 + 分组
  setTasks: (tasks: TaskItem[]) => void;
  setTaskGroups: (groups: TaskGroup[]) => void;
  addTask: (task: TaskItem) => void;
  touchTask: (id: string) => void;
  updateTask: (id: string, patch: Partial<TaskItem>) => void;
  removeTask: (id: string) => void;
  setActiveTaskId: (id: string | null) => void;
  addTaskGroup: (group: TaskGroup) => void;
  /** 更新分组（本地乐观更新；名称/展开状态均以后端 PATCH 为真相） */
  updateTaskGroup: (id: string, patch: Partial<TaskGroup>) => void;
  removeTaskGroup: (id: string) => void;
  /** 覆盖某分组的运行会话集合（后端分组快照 / WS 权威事件） */
  setGroupRunningSessions: (groupId: string, sessionIds: string[]) => void;
  /** 统一维护分组运行/错误集合（task.updated 的 running/error） */
  syncGroupRuntimeSession: (
    groupId: string,
    sessionId: string,
    patch: { running?: boolean; error?: boolean },
  ) => void;
  /** 单个会话运行态变化 → 增量维护分组运行集合（task.updated） */
  syncGroupRunningSession: (groupId: string, sessionId: string, running: boolean) => void;
  /** 从所有分组运行集合中移除某会话（结束事件缺 groupId / 手动停止 / 任务删除） */
  clearGroupRunningSession: (sessionId: string) => void;
  /** 从所有分组错误集合中移除某会话（结束事件缺 groupId / 历史变更） */
  clearGroupErrorSession: (sessionId: string) => void;
  /** 同时清理运行与错误集合（任务删除 / 撤回恢复等历史变更） */
  clearGroupRuntimeSession: (sessionId: string) => void;
  /** 记录某会话最后一次运行时事件时间（用于快照防倒灌） */
  touchSessionRuntime: (sessionId: string, at?: number) => void;
  /** 用后端分组快照重建分组与运行/错误集合，并据此收敛已物化任务的衍生状态 */
  applyGroupRuntimeSnapshot: (groups: TaskGroup[], requestedAt?: number) => void;
  /** 标记当前路由页面已挂载（Splash 进度里程碑） */
  markPageReady: () => void;
  /** 标记某会话首屏历史已就绪（Splash 进度里程碑） */
  markSessionReady: (sessionId: string) => void;
  /** 标记侧边栏任务列表首屏已就绪（Splash 进度里程碑） */
  markSidebarReady: () => void;
  /** 会话切换时清除就绪标记 */
  resetBootSession: () => void;
  /** 局部更新某分组任务加载态（发起请求前置 loading 等） */
  patchGroupTasksMeta: (groupId: string, patch: Partial<GroupTasksMeta>) => void;
  /**
   * 写入某分组的一页任务：mode='replace' 覆盖该组切片（首屏）；mode='append' 续载（按 id 去重）。
   * 只影响该分组，其它分组任务原样保留。
   */
  setGroupTasks: (
    groupId: string,
    tasks: TaskItem[],
    meta: Partial<GroupTasksMeta>,
    mode: 'replace' | 'append',
  ) => void;
  /** 清空全部任务与分组加载态（首载 / 兜底重载前调用） */
  resetGroupTasks: () => void;
  /**
   * 全量任务快照（WS tasks.changed / tasks.reordered、PUT reorder 响应、无参 GET /api/tasks）：
   * 物化全部任务，并把当前所有分组标记为「已加载、无更多」（折叠分组由 Radix 卸载内容，不占 DOM）。
   */
  applyFullTaskSnapshot: (tasks: TaskItem[]) => void;

  // Todo / Context
  setTodos: (sessionId: string, todos: TodoItem[]) => void;
  /**
   * 停止命令 ack（toolCallId → 后端中断结果）：
   * 前端停止按钮据此判断「已结束/无法中断」，避免固定 3s 复位造成「变回停止图标」。
   */
  terminalInterruptAcks: Record<string, { ok: boolean; terminalId?: string; reason?: string; at: number }>;
  setTerminalInterruptAck: (
    toolCallId: string,
    ack: { ok: boolean; terminalId?: string; reason?: string },
  ) => void;
  clearTerminalInterruptAck: (toolCallId: string) => void;
  setContext: (
    sessionId: string,
    ctx: { files: ContextFile[]; totalTokens: number; maxTokens: number },
  ) => void;
  /** 更新会话上下文引擎统计（stats API / context-stats-updated 事件） */
  setContextStats: (sessionId: string, stats: ContextStats) => void;
  /** 递增会话的 LLM 文件读取信号（仅 WS context-updated 真实读取时调用） */
  bumpContextFileReadSeq: (sessionId: string) => void;

  // 自动化
  setAutomations: (a: AutomationItem[]) => void;
  addAutomation: (a: AutomationItem) => void;
  updateAutomation: (id: string, patch: Partial<AutomationItem>) => void;
  removeAutomation: (id: string) => void;
  setAutomationHistory: (id: string, history: AutomationRun[]) => void;
  addAutomationRun: (id: string, run: AutomationRun) => void;
  updateAutomationRun: (id: string, runId: string, patch: Partial<AutomationRun>) => void;
  openAutomationForm: (editingId?: string) => void;
  closeAutomationForm: () => void;

  // Skills / Commands
  setSkills: (s: SkillItem[]) => void;
  setCommands: (c: CommandItem[]) => void;

  // 工具
  setTools: (t: ToolItem[]) => void;
  updateTool: (name: string, patch: Partial<ToolItem>) => void;

  // 配置
  setAppConfig: (c: AppConfig | null) => void;
  setApiConfig: (c: ApiConfig | null) => void;

  // MCP
  setMcpServers: (s: McpServer[]) => void;
  setMcpTools: (t: McpTool[]) => void;

  // 运行统计（stats-updated 事件；sendMessage 时清空旧 run 数据）
  setRunStats: (sessionId: string, stats: RunStats | undefined) => void;

  // 中控岛展开模块（null=折叠；moduleId=展开并激活）
  setHubActiveModule: (sessionId: string, moduleId: string | null) => void;

  // 工具图标映射
  setToolIconMap: (map: Record<string, string>) => void;

  // PendingAsk
  addPendingAsk: (ask: PendingAsk) => void;
  removePendingAsk: (sessionId: string, toolCallId: string) => void;
  clearPendingAsks: () => void;
  /** 仅清除指定 session 的 pendingAsks */
  clearPendingAsksBySession: (sessionId: string) => void;

  // 消息撤回备份
  setTruncateBackup: (sessionId: string, backup: { messageTimestamp: string; messages: TaskMessage[] } | undefined) => void;

  // PendingConfirm
  addPendingConfirm: (confirm: PendingConfirm) => void;
  removePendingConfirm: (sessionId: string, toolCallId: string) => void;
  clearPendingConfirmsBySession: (sessionId: string) => void;

  // 自动审查状态（中控岛「审查中」）
  addReviewing: (sessionId: string) => void;
  removeReviewing: (sessionId: string) => void;
  clearReviewing: (sessionId: string) => void;

  // WS
  setWsStatus: (s: UIState['wsStatus']) => void;
  /** 连接状态详情（含重连次数与下次重试时间），状态条数据源 */
  setWsConnection: (info: { status: UIState['wsStatus']; attempt: number; nextRetryAt: number | null }) => void;
  /** 连接恢复计数 +1（断开后重新连上；状态条短暂提示「已恢复」） */
  bumpWsRestored: () => void;
  /** 会话状态恢复中标记 */
  setWsRestoring: (sessionId: string, v: boolean) => void;
  /** 尾部同步中标记（catchUpTail 拉取服务端正式消息） */
  setSyncing: (sessionId: string, v: boolean) => void;

  // 发送快捷键
  setSendShortcut: (v: UIState['sendShortcut']) => void;

  // 跟进行为
  setFollowUpBehavior: (v: UIState['followUpBehavior']) => void;
  /** 任务步骤展示挡位（IndexedDB 持久化） */
  setStepDisplay: (v: StepDisplayLevel) => void;
  /** 阻止标签页休眠（Screen Wake Lock；IndexedDB 持久化，页面可见时自动重申请） */
  setPreventTabSleep: (v: boolean) => void;
  /** 入队（合并语义）：该会话已有队列项则合并到同一条，否则新建 */
  addToMessageQueue: (sessionId: string, message: QueuedMessage) => void;
  /** 移出并返回某条队列消息（供「编辑回填」使用）；不存在返回 null */
  takeFromMessageQueue: (sessionId: string, messageId: string) => QueuedMessage | null;
  removeFromMessageQueue: (sessionId: string, messageId: string) => void;
  clearMessageQueue: (sessionId: string) => void;
  /** 把文本回填到消息发送框（「编辑」队列消息 / 撤回回填用；seq 自增触发一次消费） */
  injectComposer: (
    text: string,
    attachments?: string[],
    tokens?: ComposerToken[],
    targetKey?: string,
  ) => void;
  /** 消费后清空回填通道 */
  clearComposerInjection: () => void;
  /** 写入/更新某会话的发送区草稿；text 与 attachments 均为空时删除 */
  setComposerDraft: (sessionId: string, draft: ComposerDraft | null) => void;
  /** 删除某会话草稿（发送成功 / 清空输入后） */
  clearComposerDraft: (sessionId: string) => void;

  // 外观设置
  setAccentColor: (v: string) => void;
  setFontSize: (v: UIState['fontSize']) => void;
  setUiDensity: (v: UIState['uiDensity']) => void;
  setCornerRadius: (v: UIState['cornerRadius']) => void;
  setRightPanelRatio: (v: number, manual?: boolean) => void;

  // 执行权限模式
  setPermissionMode: (v: UIState['permissionMode'], sessionId?: string) => void;

  // 自动选模（会话级）
  setAutoModel: (sessionId: string, state: AutoModelState) => void;
  setDraftAutoModel: (enabled: boolean) => void;
  /** 记录「自动意图待确认」（发送任务时先于切换会话写入） */
  markPendingAuto: (sessionId: string) => void;
  /** 清除「自动意图待确认」（服务端确认自动 / 运行结束 / 用户改手动） */
  clearPendingAuto: (sessionId: string) => void;

  // 渲染设置（render 模块）
  setRenderSetting: <K extends keyof RenderSettings>(key: K, value: RenderSettings[K]) => void;

  // 动画设置（总开关+分开关；IndexedDB 持久化）与系统减弱动态偏好
  setAnimationSetting: <K extends keyof AnimationSettings>(key: K, value: AnimationSettings[K]) => void;
  setPrefersReducedMotion: (v: boolean) => void;

  // 模型菜单"添加服务商"跳转设置页并打开弹窗的信号
  providerDialogRequest: boolean;
  requestProviderDialog: () => void;
  clearProviderDialogRequest: () => void;

  // 移动端服务商页 header 搜索按钮：切换搜索框显隐（seq 计数，避免连续点击不触发）
  providerSearchSeq: number;
  toggleProviderSearch: () => void;

  // 插件库 MCP tab：页面头部/移动端全局 header"添加服务器"按钮 → McpTab 打开弹窗的信号
  mcpDialogRequest: boolean;
  requestMcpDialog: () => void;
  clearMcpDialogRequest: () => void;

  // 插件库 MCP tab：移动端全局 header 刷新按钮（seq 计数，避免连续点击不触发）
  mcpRefreshSeq: number;
  requestMcpRefresh: () => void;

  // 插件库技能 tab：页面头部/移动端全局 header"添加技能"按钮 → 技能弹窗打开信号
  skillsDialogRequest: boolean;
  requestSkillsDialog: () => void;
  clearSkillsDialogRequest: () => void;

  // 插件库技能 tab：移动端全局 header 刷新按钮（seq 计数）
  skillsRefreshSeq: number;
  requestSkillsRefresh: () => void;

  // 右侧边栏标签页（全部按会话隔离，首参为 sessionId）
  /** 新建标签页，返回新标签 id；自动设为活跃 */
  addSidebarTab: (sessionId: string, type: SidebarTabType, title: string, toolCallId?: string) => string;
  /** 以文件预览标签打开路径（同一路径已打开则聚焦，不重复建页）；返回标签 id */
  openFileTab: (sessionId: string, path: string) => string;
  /**
   * 以「压缩包内层条目」打开标签页（可持久化：仅记录 archivePath+innerPath，
   * 刷新后由渲染器重新提取内容）；同一 archivePath+innerPath 已打开则聚焦。
   */
  openArchiveEntryTab: (
    sessionId: string,
    entry: { archivePath: string; innerPath: string; name: string },
  ) => string;
  /** 删除标签页；若删的是活跃标签则自动切到最后一个；删空则重建默认「开始」 */
  removeSidebarTab: (sessionId: string, id: string) => void;
  /** 设置活跃标签页 */
  setActiveSidebarTab: (sessionId: string, id: string) => void;
  /** 重命名标签页 */
  renameSidebarTab: (sessionId: string, id: string, title: string) => void;
  /** 拖拽重排标签页顺序 */
  reorderSidebarTabs: (sessionId: string, fromId: string, toId: string) => void;
  /** 重置某会话标签为默认「开始」（新建任务空白页用） */
  resetSidebarTabs: (sessionId: string) => void;
  /** 原地转换某标签的类型/标题（「开始」页点入口 → 原地变身，不新增标签） */
  convertSidebarTab: (sessionId: string, id: string, type: SidebarTabType, title: string) => void;
  /**
   * 聚焦「终端」标签页（AI 新建终端时自动展示）：
   * 已有终端标签则激活；否则把「开始」标签原地转成终端；再否则新增；并展开右侧面板。
   */
  focusTerminalTab: (sessionId: string) => void;

  // 持久终端（按会话隔离；元数据内存态，实际终端在后端进程，刷新由 terminal.list 复原）
  /** 覆盖某会话的终端列表（terminal.list 响应） */
  setTerminalList: (sessionId: string, terminals: TerminalInfo[]) => void;
  /** 新增/更新一个终端（terminal.created 响应/事件） */
  addTerminal: (terminal: TerminalInfo) => void;
  /** 移除一个终端（terminal.closed） */
  removeTerminal: (terminalId: string) => void;
  /** 局部更新终端信息（terminal.exit 等） */
  updateTerminal: (terminalId: string, patch: Partial<TerminalInfo>) => void;
  /** 设置某会话的活跃终端 id */
  setActiveTerminal: (sessionId: string, terminalId: string) => void;
  /** 记录 PTY 后端兼容信息（terminal.list 同帧下发；null = 非 Windows / 未知） */
  setTerminalPtyBackend: (info: { backend: 'conpty'; buildNumber: number } | null) => void;

  // 右侧面板展开态（会话级），内存态不持久化
  setRightPanelOpen: (sessionId: string, v: boolean) => void;
  /** 面板开合状态随对话转移：空白页（''）发送首条消息创建新会话时继承，避免导航重挂载后收起 */
  migrateRightPanelState: (fromSessionId: string, toSessionId: string) => void;

  // 文件预览弹层（移动端非侧边栏入口；桌面端不使用）
  /** 打开文件预览弹层（path 为文件绝对路径） */
  showFilePreviewDialog: (path: string) => void;
  /** 关闭文件预览弹层 */
  hideFilePreviewDialog: () => void;

  // 持久化状态注入（main.tsx 预填充 IndexedDB 后、渲染前调用）
  hydratePersisted: (patch: PersistedState) => void;
}

export type Store = UIState & UIActions;

// ============================================================================
// 工作目录：默认路径 + IndexedDB 持久化
// ============================================================================

/** 系统级（本机）工作目录哨兵：全盘访问（filesys roots 放行，terminal 默认目录为主目录） */
export const SYSTEM_WORKING_DIRECTORY = '__system__';

/** 默认工作目录：本机 System 模式 */
export const DEFAULT_WORKING_DIRECTORY = SYSTEM_WORKING_DIRECTORY;

/** 旧版默认工作目录（C 盘根）：IndexedDB 存量值迁移用 */
export const LEGACY_DEFAULT_WORKING_DIRECTORY = 'C:\\';

// ============================================================================
// 右侧面板宽度：占整窗宽度比例（外观设置「右侧面板」三档预设 + 拖拽微调）
// ============================================================================

/** 三档预设比例（相对整个窗口宽度；窄 < 标准 < 宽，等差约 10.5%） */
export const RIGHT_PANEL_PRESETS = {
  narrow: 0.32,
  standard: 0.425,
  wide: 0.53,
} as const;

/** 拖拽可调范围 = 三档预设的「窄 ~ 宽」区间（不允许拖到比「窄」更窄、比「宽」更宽） */
export const RIGHT_PANEL_RATIO_MIN = RIGHT_PANEL_PRESETS.narrow;
export const RIGHT_PANEL_RATIO_MAX = RIGHT_PANEL_PRESETS.wide;

/**
 * 右侧面板最小像素宽度兜底。因拖拽下限已是 32% 窗宽，该下限仅在窗口宽 < 750px 时才可能生效，
 * 而 < 768px 已走移动端布局（右侧面板为 Sheet），故桌面端实际不会触发。
 */
export const RIGHT_PANEL_MIN_PX = 240;

/** 比例钳制到可拖拽范围 */
export function clampRightPanelRatio(ratio: number): number {
  if (!Number.isFinite(ratio)) return RIGHT_PANEL_PRESETS.standard;
  return Math.min(RIGHT_PANEL_RATIO_MAX, Math.max(RIGHT_PANEL_RATIO_MIN, ratio));
}

/** 预设项 → 比例（供设置页 Select 使用） */
export type RightPanelPreset = keyof typeof RIGHT_PANEL_PRESETS;

/** 比例 → 命中哪个预设（误差 < 0.005）；未命中返回 'custom' */
export function rightPanelPresetOf(ratio: number): RightPanelPreset | 'custom' {
  for (const [key, value] of Object.entries(RIGHT_PANEL_PRESETS) as Array<
    [RightPanelPreset, number]
  >) {
    if (Math.abs(ratio - value) < 0.005) return key;
  }
  return 'custom';
}

/** 默认右侧边栏「开始」标签（面板启动器：任务摘要 / 终端 / 文件等） */
function defaultSidebarTab(): SidebarTab {
  return {
    id: 'default-start',
    type: 'start',
    title: 'start.title',
    createdAt: Date.now(),
  };
}

/** 生成标签页唯一 id */
function newTabId(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `tab-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/** 单个会话的右侧边栏标签状态 */
export interface SessionSidebarTabs {
  tabs: SidebarTab[];
  activeId: string | null;
}

/** 无记录会话的只读回退（仅「开始」）；勿就地修改 */
export const DEFAULT_SIDEBAR_TABS: SidebarTab[] = [defaultSidebarTab()];

/** 生成某会话的默认标签状态（深拷贝默认标签，避免跨会话共享同一 tab 对象引用） */
function defaultSessionTabs(): SessionSidebarTabs {
  return {
    tabs: DEFAULT_SIDEBAR_TABS.map((t) => ({ ...t })),
    activeId: DEFAULT_SIDEBAR_TABS[0].id,
  };
}

/** 持久化按会话标签状态：过滤 '' 键（空白页）与空值，避免新对话复活旧标签 */
function persistSidebarTabs(map: Record<string, SessionSidebarTabs | undefined>): void {
  const clean: Record<string, SessionSidebarTabs> = {};
  for (const [k, v] of Object.entries(map)) if (k && v) clean[k] = v;
  void idbSet('moss-sidebar-tabs-by-session', clean);
}

// ============================================================================
// 发送区草稿持久化（结构化 + 体积上限，避免 IndexedDB 膨胀）
// ============================================================================

/** 合法的草稿附件（仅路径/名称/大小） */
function sanitizeDraftAttachments(raw: unknown): ComposerDraftAttachment[] {
  if (!Array.isArray(raw)) return [];
  const out: ComposerDraftAttachment[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const v = item as { path?: unknown; name?: unknown; size?: unknown };
    if (typeof v.path !== 'string' || !v.path || seen.has(v.path)) continue;
    seen.add(v.path);
    out.push({
      path: v.path,
      name: typeof v.name === 'string' && v.name ? v.name : v.path.split(/[\\/]/).filter(Boolean).pop() ?? v.path,
      size: typeof v.size === 'number' && Number.isFinite(v.size) && v.size >= 0 ? v.size : 0,
    });
    if (out.length >= COMPOSER_DRAFT_MAX_ATTACHMENTS) break;
  }
  return out;
}

/** 外部数据（IndexedDB / hydrate）→ 合法草稿 map；超长正文直接丢弃（不截断用户内容） */
export function sanitizeComposerDrafts(raw: unknown): Record<string, ComposerDraft> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, ComposerDraft> = {};
  for (const [sid, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue;
    const v = value as { text?: unknown; attachments?: unknown; updatedAt?: unknown };
    const text = typeof v.text === 'string' ? v.text : '';
    const attachments = sanitizeDraftAttachments(v.attachments);
    if (!text && attachments.length === 0) continue;
    if (text.length > COMPOSER_DRAFT_MAX_TEXT) continue;
    out[sid] = {
      text,
      attachments,
      updatedAt: typeof v.updatedAt === 'number' && Number.isFinite(v.updatedAt) ? v.updatedAt : Date.now(),
    };
  }
  return out;
}

/** 选出可落盘的草稿：按更新时间保留最近 N 个，正文总量不超过上限 */
function buildPersistableDrafts(
  map: Record<string, ComposerDraft | undefined>,
): Record<string, ComposerDraft> {
  const entries: Array<[string, ComposerDraft]> = [];
  for (const [sid, draft] of Object.entries(map)) {
    if (draft && (draft.text || draft.attachments.length > 0)) entries.push([sid, draft]);
  }
  entries.sort((a, b) => b[1].updatedAt - a[1].updatedAt);
  const out: Record<string, ComposerDraft> = {};
  let totalChars = 0;
  for (const [sid, draft] of entries) {
    if (Object.keys(out).length >= COMPOSER_DRAFT_MAX_SESSIONS) break;
    if (draft.text.length > COMPOSER_DRAFT_MAX_TEXT) continue;
    if (totalChars + draft.text.length > COMPOSER_DRAFT_TOTAL_MAX_TEXT) continue;
    out[sid] = {
      text: draft.text,
      attachments: draft.attachments.slice(0, COMPOSER_DRAFT_MAX_ATTACHMENTS),
      updatedAt: draft.updatedAt,
    };
    totalChars += draft.text.length;
  }
  return out;
}

let composerDraftTimer: ReturnType<typeof setTimeout> | null = null;
let composerDraftPending: Record<string, ComposerDraft> | null = null;
/** 上次已写入 IndexedDB 的序列化结果（内容未变时跳过重复写入） */
let composerDraftLastJson = '';

/** 防抖持久化草稿（500ms 内多次输入只写一次 IndexedDB） */
function persistComposerDrafts(map: Record<string, ComposerDraft | undefined>): void {
  composerDraftPending = buildPersistableDrafts(map);
  if (composerDraftTimer) return;
  composerDraftTimer = setTimeout(() => {
    composerDraftTimer = null;
    const data = composerDraftPending ?? {};
    composerDraftPending = null;
    const json = JSON.stringify(data);
    if (json === composerDraftLastJson) return;
    composerDraftLastJson = json;
    void idbSet('moss-composer-drafts', data);
  }, 500);
}

/** 立即冲刷待写入草稿（卸载 / 页面隐藏 / 发送成功后调用，避免防抖窗口内丢失） */
export function flushComposerDraftPersistence(): void {
  if (!composerDraftTimer) return;
  clearTimeout(composerDraftTimer);
  composerDraftTimer = null;
  const data = composerDraftPending ?? {};
  composerDraftPending = null;
  const json = JSON.stringify(data);
  if (json === composerDraftLastJson) return;
  composerDraftLastJson = json;
  void idbSet('moss-composer-drafts', data);
}

// 页面刷新/关闭前尽力冲刷（IndexedDB 写入可能在页面销毁前完成）
if (typeof window !== 'undefined') {
  window.addEventListener('pagehide', () => flushComposerDraftPersistence());
}

// ============================================================================
// Store 实现
// ============================================================================

/**
 * 列表接口（GET /api/tasks 等）附带的后端权威运行态 → generatingBySession。
 * - running=true：置位（发请求的瞬间列表可能尚未反映，但置位是安全的）。
 * - running=false：仅在本地没有「刚发起、后端尚未注册 run」的活跃轮次时熄灭；
 *   发送后 60s 内的活轮次不降，避免竞态把刚点亮的转圈立刻熄灭。
 * 这样即使 task.updated 广播丢失，列表刷新/重连快照也能收敛永久转圈。
 */
const LIST_RUNNING_GRACE_MS = 60_000;

function applyListRunning(
  state: UIState,
  tasks: TaskItem[],
  graceMs = LIST_RUNNING_GRACE_MS,
): { generatingBySession: Record<string, boolean>; changed: boolean } {
  let generating = state.generatingBySession;
  let changed = false;
  const mut = (): Record<string, boolean> => {
    if (!changed) {
      generating = { ...generating };
      changed = true;
    }
    return generating;
  };
  const now = Date.now();
  for (const tk of tasks) {
    const sid = tk.sessionId ?? tk.id;
    const active = state.activeRunBySession[sid];
    const hasFreshRun = !!active && now - active.startedAt < graceMs;
    if (tk.running === true) {
      if (!generating[sid]) mut()[sid] = true;
      continue;
    }
    if (generating[sid] && !hasFreshRun) {
      mut()[sid] = false;
    }
  }
  return { generatingBySession: generating, changed };
}

/** 列表/快照里的 error 标志 → errorBySession（与 running 同源、同批应用） */
function applyListError(
  state: UIState,
  tasks: TaskItem[],
): { errorBySession: Record<string, boolean>; changed: boolean } {
  // 旧后端/降级数据没有 error 字段：不做权威收敛，避免误清本地错误态
  if (!tasks.some((tk) => typeof tk.error === 'boolean')) {
    return { errorBySession: state.errorBySession, changed: false };
  }
  let errorMap = state.errorBySession;
  let changed = false;
  for (const tk of tasks) {
    const sid = tk.sessionId ?? tk.id;
    const next = tk.error === true;
    if ((errorMap[sid] ?? false) !== next) {
      if (!changed) {
        errorMap = { ...errorMap };
        changed = true;
      }
      errorMap[sid] = next;
    }
  }
  return { errorBySession: errorMap, changed };
}

/** 分组集合增删单个会话（返回新对象；无变化时返回原对象） */
function withSessionInGroup(
  map: Record<string, string[]>,
  groupId: string,
  sessionId: string,
  present: boolean,
): Record<string, string[]> {
  const current = map[groupId] ?? [];
  const has = current.includes(sessionId);
  if (present === has) return map;
  const nextIds = present ? [...current, sessionId] : current.filter((sid) => sid !== sessionId);
  const next = { ...map };
  if (nextIds.length > 0) next[groupId] = nextIds;
  else delete next[groupId];
  return next;
}

/** 从所有分组集合中移除某会话（返回新对象；无变化返回原对象） */
function withoutSessionFromGroups(
  map: Record<string, string[]>,
  sessionId: string,
): { map: Record<string, string[]>; changed: boolean } {
  let changed = false;
  const next: Record<string, string[]> = {};
  for (const [groupId, ids] of Object.entries(map)) {
    const filtered = ids.filter((sid) => sid !== sessionId);
    if (filtered.length !== ids.length) changed = true;
    if (filtered.length > 0) next[groupId] = filtered;
  }
  return changed ? { map: next, changed } : { map, changed };
}

export const useStore = create<Store>((set, get) => ({
  // --- 会话 / 消息 ---
  activeSessionId: null,
  sessions: [],
  messagesBySession: {},
  historyMetaBySession: {},
  historyCacheBySession: {},
  generatingBySession: {},
  runPhaseBySession: {},
  runningSessionIdsByGroup: {},
  errorSessionIdsByGroup: {},
  lastRuntimeEventAtBySession: {},
  activeRunBySession: {},
  terminatedRunIdsBySession: {},
  sendingBySession: {},
  stoppingBySession: {},
  errorBySession: {},
  pendingAsks: [],
  pendingConfirms: [],
  reviewingSessions: {},
  truncateBackups: {},

  // --- 输入 / 工作目录 ---
  input: '',
  workingDirectory: DEFAULT_WORKING_DIRECTORY,
  recentDirectories: [],
  /** 最近使用目录的自定义显示名（path → alias） */
  recentDirectoryAliases: {},

  // --- 服务商 ---
  providers: [],
  currentModel: '',

  // --- Agent / 工作台 ---
  agents: [],
  workspaces: [],
  currentWorkspaceId: DEFAULT_WORKSPACE_ID,

  // --- 任务 + 分组 ---
  tasks: [],
  taskGroups: [],
  activeTaskId: null,
  bootPageReady: false,
  bootSessionId: null,
  bootSidebarReady: false,
  groupTasksMeta: {},

  // --- Todo / Context ---
  todosBySession: {},
  terminalInterruptAcks: {},
  contextBySession: {},
  contextStatsBySession: {},
  contextFileReadSeqBySession: {},

  // --- 自动化 ---
  automations: [],
  automationHistory: {},
  automationFormOpen: false,
  automationFormEditingId: null,
  automationFormSeq: 0,

  // --- Skills / Commands ---
  skills: [],
  commands: [],

  // --- 工具 ---
  tools: [],

  // --- 配置 ---
  appConfig: null,
  apiConfig: null,

  // --- MCP ---
  mcpServers: [],
  mcpTools: [],
  runStatsBySession: {},
  hubActiveModuleBySession: {},

  // --- 工具图标映射 ---
  toolIconMap: {},

  // --- WS ---
  wsStatus: 'closed',
  wsReconnectAttempt: 0,
  wsNextRetryAt: null,
  wsRestoredSeq: 0,
  wsRestoringBySession: {},
  syncingBySession: {},

  // --- 发送快捷键 ---
  sendShortcut: 'mod+enter',

  // --- 跟进行为 ---
  followUpBehavior: 'queue',
  // --- 任务步骤展示挡位 ---
  stepDisplay: 'standard',
  // --- 阻止标签页休眠（Screen Wake Lock） ---
  preventTabSleep: false,
  messageQueueBySession: {},
  composerInjection: null,
  composerDraftsBySession: {},

  // --- 外观设置 ---
  accentColor: 'blue',
  fontSize: 'medium',
  uiDensity: 'standard',
  cornerRadius: 'standard',
  rightPanelRatio: RIGHT_PANEL_PRESETS.standard,
  rightPanelCustom: false,

  // --- 执行权限模式 ---
  permissionMode: 'ask',
  permissionModeBySession: {},
  autoModelBySession: {},
  draftAutoModel: false,
  pendingAutoBySession: {},

  // --- 渲染设置（render 模块，IndexedDB 持久化） ---
  renderSettings: DEFAULT_RENDER_SETTINGS,
  animationSettings: DEFAULT_ANIMATION_SETTINGS,
  prefersReducedMotion: false,

  // 模型菜单"添加服务商"跳转设置页并打开弹窗的信号
  providerDialogRequest: false,
  providerSearchSeq: 0,

  // 插件库 MCP tab：header 按钮信号
  mcpDialogRequest: false,
  mcpRefreshSeq: 0,

  // 插件库技能 tab：header 按钮信号
  skillsDialogRequest: false,
  skillsRefreshSeq: 0,

  // --- 右侧边栏标签页（会话级，IndexedDB 持久化；无记录的会话回退默认「开始」） ---
  sidebarTabsBySession: {},

  // --- 持久终端元数据（会话级；内存态，终端本体在后端进程） ---
  terminalsBySession: {},
  terminalPtyBackend: null,

  // --- 右侧面板展开态（内存态；默认收起） ---
  rightPanelOpenBySession: {},
  filePreviewDialogPath: null,

  // --- Actions: 会话 ---
  setActiveSession: (id) => set({ activeSessionId: id }),
  setSessions: (sessions) => set({ sessions }),
  addSession: (s) => set((state) => ({ sessions: [...state.sessions, s] })),
  removeSession: (id) =>
    set((state) => {
      const { [id]: _omit, ...restMessages } = state.messagesBySession;
      const { [id]: _omitMeta, ...restMeta } = state.historyMetaBySession;
      const { [id]: _omitRestoring, ...restRestoring } = state.wsRestoringBySession;
      const { [id]: _omitSyncing, ...restSyncing } = state.syncingBySession;
      const { [id]: _omitGen, ...restGen } = state.generatingBySession;
      const { [id]: _omitPhase, ...restPhase } = state.runPhaseBySession;
      const { [id]: _omitActiveRun, ...restActiveRuns } = state.activeRunBySession;
      const { [id]: _omitTerminated, ...restTerminated } = state.terminatedRunIdsBySession;
      const { [id]: _omitSending, ...restSending } = state.sendingBySession;
      const { [id]: _omitStopping, ...restStopping } = state.stoppingBySession;
      const { [id]: _omitTodos, ...restTodos } = state.todosBySession;
      const { [id]: _omitCtx, ...restCtx } = state.contextBySession;
      const { [id]: _omitReadSeq, ...restReadSeq } = state.contextFileReadSeqBySession;
      const { [id]: _omitPerm, ...restPermModes } = state.permissionModeBySession;
      const { [id]: _omitAuto, ...restAutoModels } = state.autoModelBySession;
      const { [id]: _omitPendingAuto, ...restPendingAuto } = state.pendingAutoBySession;
      const { [id]: _omitBackup, ...restBackups } = state.truncateBackups;
      const { [id]: _omitStats, ...restStats } = state.runStatsBySession;
      const { [id]: _omitHub, ...restHub } = state.hubActiveModuleBySession;
      const { [id]: _omitPanel, ...restPanel } = state.rightPanelOpenBySession;
      const { [id]: _omitTabs, ...restTabs } = state.sidebarTabsBySession;
      return {
        sessions: state.sessions.filter((s) => s.id !== id),
        messagesBySession: restMessages,
        historyMetaBySession: restMeta,
        wsRestoringBySession: restRestoring,
        syncingBySession: restSyncing,
        generatingBySession: restGen,
        runPhaseBySession: restPhase,
        activeRunBySession: restActiveRuns,
        terminatedRunIdsBySession: restTerminated,
        sendingBySession: restSending,
        stoppingBySession: restStopping,
        todosBySession: restTodos,
        contextBySession: restCtx,
        contextFileReadSeqBySession: restReadSeq,
        permissionModeBySession: restPermModes,
        autoModelBySession: restAutoModels,
        pendingAutoBySession: restPendingAuto,
        truncateBackups: restBackups,
        runStatsBySession: restStats,
        hubActiveModuleBySession: restHub,
        rightPanelOpenBySession: restPanel,
        sidebarTabsBySession: restTabs,
        activeSessionId: state.activeSessionId === id ? null : state.activeSessionId,
      };
    }),

  // --- Actions: 消息 ---
  setMessages: (sessionId, messages) =>
    set((state) => ({
      messagesBySession: { ...state.messagesBySession, [sessionId]: messages },
    })),
  addMessage: (sessionId, message) =>
    set((state) => {
      const current = state.messagesBySession[sessionId] ?? [];
      // 归一为时间升序：较晚到达的「较早消息」也能落到正确位置（不依赖后续 mergeHistory）
      return {
        messagesBySession: {
          ...state.messagesBySession,
          [sessionId]: orderChronologically([...current, message]),
        },
      };
    }),

  mergeHistory: (sessionId, messages, mode, page, opts) =>
    set((state) => {
      const current = state.messagesBySession[sessionId] ?? [];

      // —— 第零步：id 冲突防御（旧格式脏数据兜底闸门）——
      // 旧版本 messageId `<sessionId>#<turn>` 每 run 从 1 计数，跨 run 已在历史中留下
      // 重复 id。若不做校验直接按 id patch，「新消息内容覆盖旧消息槽位」就是
      // 「MCP 消息错位替换第一条消息」的根因。同 id 但角色不同 / 时间戳大幅倒退 →
      // 判定冲突：该服务端消息改用 dup 后缀 id 走 rest 追加，绝不在旧槽位原位替换。
      const currentById = new Map(current.map((m) => [m.id, m]));
      let dupSeq = 0;
      const resolved = messages.map((m) => {
        const local = currentById.get(m.id);
        if (
          local &&
          (local.role !== m.role ||
            Date.parse(m.timestamp) < Date.parse(local.timestamp) - 60_000)
        ) {
          const renamed: TaskMessage = { ...m, id: `${m.id}#dup${++dupSeq}` };
          diag('merge-id-collision', {
            sessionId,
            id: m.id,
            localRole: local.role,
            incomingRole: m.role,
            localTs: local.timestamp,
            incomingTs: m.timestamp,
          });
          return renamed;
        }
        return m;
      });

      // —— 第一步：同 id 归并（「流式草稿 ↔ 服务端正式副本」同一身份）——
      // 历史路径的 assistant 消息 id = 服务端 messageId（与本地流式草稿同 id）。
      // 本地消息在 incoming 中存在同 id 副本时，以服务端内容原位 patch：
      // 数组槽位与 React key 保持稳定 → 虚拟列表不卸载重挂载、MarkdownBlock
      // memo 冻结生效 → 尾部补齐（done / 重连对齐）零闪烁。
      const incomingById = new Map(resolved.map((m) => [m.id, m]));
      const patchedIds = new Set<string>();
      const base = current.map((m) => {
        const server = incomingById.get(m.id);
        if (!server) return m;
        patchedIds.add(m.id);
        return mergeServerMessage(m, server);
      });
      // 未与本地消息同 id 的部分（更早的历史页 / 服务端新增消息）
      const rest = resolved.filter((m) => !patchedIds.has(m.id));

      let next: TaskMessage[];
      if (mode === 'prepend') {
        next = [...rest, ...base];
      } else if (mode === 'catchup') {
        if (opts?.dropStreaming) {
          // 一轮正常结束：服务端未确认的本地草稿（未命中 patch 且仍 streaming）移除，
          // 防止残留 spinner；已 patch 的消息 streaming 已置 false，天然保留。
          // dropStreamingIds 给定时只丢这些 id（「拉取前仍在流式的快照」）：
          // 拉取期间新一轮已开始流式时，其消息不在快照里 → 被完整保留，避免整轮内容被清空。
          const dropIds = opts.dropStreamingIds ? new Set(opts.dropStreamingIds) : null;
          next = [
            ...base.filter((m) => !(m.streaming && (dropIds ? dropIds.has(m.id) : true))),
            ...rest,
          ];
        } else {
          // 重连对齐：保留本地草稿（若服务端有正式副本则已被 patch 收尾）
          next = [...base, ...rest];
        }
      } else {
        // tail：权威替换（服务端末页为骨架；同 id 已 patch 的本地草稿与服务端正式副本
        // 内容等价，直接采用服务端序列即可）。本地独有的流式草稿（服务端尚未落盘）与
        // 「上次中断的未完成回复」提示消息保底保留，避免打断在途输出 / 丢失真实信息。
        // 另保留**本地乐观 user 消息**：新任务发送后首屏 fetch 可能先于后端持久化到达
        // （返回空/滞后页），不清空会让消息区闪空、用户消息消失（「黑一下」根因）。
        const serverClientIds = new Set(
          resolved.filter((m) => m.clientMessageId).map((m) => m.clientMessageId as string),
        );
        const localOnly = base.filter(
          (m) =>
            !patchedIds.has(m.id) &&
            ((m.streaming || m.interrupted || m.compaction) ||
              (m.role === 'user' &&
                !m.serverMessageId &&
                m.clientMessageId !== undefined &&
                !serverClientIds.has(m.clientMessageId))),
        );
        if (localOnly.length > 0) {
          diag('tail-optimistic-kept', {
            sessionId,
            kept: localOnly.map((m) => m.id),
            serverCount: resolved.length,
          });
        }
        // tail：权威替换（服务端末页为骨架）。同 id 的本地消息仍做一次运行态合并：
        // 服务端 toolCalls 不带 status/live，整条替换会让「正在执行」的卡片瞬间失去转圈，
        // 也会丢掉尚未落盘但已实时到达的工具结果。
        next = [
          ...resolved.map((server) => {
            const local = currentById.get(server.id);
            return local ? mergeServerMessage(local, server) : server;
          }),
          ...localOnly,
        ];
      }

      // 归一为时间升序（单一事实来源）：三种模式的拼接都可能是「到达顺序」，
      // 这里统一纠正为「消息时间顺序」，根治「最新先到就显示在最前」的整段倒序。
      next = orderChronologically(next);

      const prevMeta = state.historyMetaBySession[sessionId];
      let meta: HistoryMeta;
      if (mode === 'prepend' && !page && prevMeta) {
        meta = {
          ...prevMeta,
          oldestIndex: Math.max(0, prevMeta.oldestIndex - rest.length),
          hasMoreBefore: prevMeta.oldestIndex - rest.length > 0,
          loadingBefore: false,
        };
      } else if (page) {
        // 任意页（含「节点跳转」拉取的中间页）都必须按区间取并集：
        // 中间页的 newestIndex 可能小于当前已加载尾部，直接覆盖会让游标倒退 →
        // catchUpTail 误判「有新增」而重复拉取；oldestIndex 同理只能取更小值。
        //
        // 关键：首屏开始前 patchHistoryMeta 会留下「占位 meta」（loaded=false / newestIndex=-1，
        // 但 oldestIndex 默认 0）。若把它当作有效游标取 min，oldestIndex 会被永久钉在 0 →
        // hasMoreBefore 恒为 false → 上滑永远不加载更早历史（长会话「翻不上去」的根因）。
        const prevCursorValid = prevMeta !== undefined && prevMeta.newestIndex >= 0;
        const oldest = prevCursorValid
          ? Math.min(prevMeta.oldestIndex, page.oldestIndex)
          : page.oldestIndex;
        const newest = Math.max(prevMeta?.newestIndex ?? -1, page.newestIndex);
        meta = {
          total: page.total,
          oldestIndex: oldest,
          newestIndex: newest,
          hasMoreBefore: oldest > 0,
          loadingBefore: false,
          loaded: true,
        };
      } else {
        meta = prevMeta ?? {
          total: next.length,
          oldestIndex: 0,
          newestIndex: next.length - 1,
          hasMoreBefore: false,
          loadingBefore: false,
          loaded: true,
        };
      }

      return {
        messagesBySession: { ...state.messagesBySession, [sessionId]: next },
        historyMetaBySession: { ...state.historyMetaBySession, [sessionId]: meta },
      };
    }),

  patchHistoryMeta: (sessionId, patch) =>
    set((state) => {
      const prev = state.historyMetaBySession[sessionId];
      const base: HistoryMeta = prev ?? {
        total: 0,
        oldestIndex: 0,
        newestIndex: -1,
        hasMoreBefore: false,
        loadingBefore: false,
        loaded: false,
      };
      return {
        historyMetaBySession: { ...state.historyMetaBySession, [sessionId]: { ...base, ...patch } },
      };
    }),

  cacheHistoryPage: (sessionId, entry) =>
    set((state) => {
      const prev = state.historyCacheBySession[sessionId] ?? [];
      // 同一 before 游标只保留最新一份；最近邻优先，最多 6 页防内存膨胀
      // （预取目标 2 页 × 20 条；6 页上限兜住快速上滑且不无限堆积）
      const next = [...prev.filter((p) => p.before !== entry.before), entry]
        .sort((a, b) => b.before - a.before)
        .slice(0, 6);
      return {
        historyCacheBySession: { ...state.historyCacheBySession, [sessionId]: next },
      };
    }),

  takeCachedHistoryPage: (sessionId) => {
    const list = get().historyCacheBySession[sessionId];
    if (!list || list.length === 0) return null;
    const first = list[0];
    set((state) => ({
      historyCacheBySession: { ...state.historyCacheBySession, [sessionId]: list.slice(1) },
    }));
    return first;
  },

  clearHistoryCache: (sessionId) =>
    set((state) => {
      const { [sessionId]: _omit, ...rest } = state.historyCacheBySession;
      return { historyCacheBySession: rest };
    }),

  resetHistory: (sessionId) =>
    set((state) => {
      const { [sessionId]: _omit, ...rest } = state.historyMetaBySession;
      return { historyMetaBySession: rest };
    }),

  dropStreamingMessages: (sessionId) =>
    set((state) => {
      const current = state.messagesBySession[sessionId] ?? [];
      const next = current.filter((m) => !m.streaming && m.serverMessageId === undefined);
      if (next.length === current.length) return {};
      return { messagesBySession: { ...state.messagesBySession, [sessionId]: next } };
    }),
  updateMessage: (sessionId, messageId, patch) =>
    set((state) => ({
      messagesBySession: {
        ...state.messagesBySession,
        [sessionId]: (state.messagesBySession[sessionId] ?? []).map((m) =>
          m.id === messageId
            ? {
                ...m,
                ...patch,
                // thinkingStreaming 显式翻转时补齐思考计时打点（tool-call-start 等路径置 false）
                ...(patch.thinkingStreaming !== undefined
                  ? stampThinkingTiming(m, patch.thinkingStreaming)
                  : {}),
              }
            : m,
        ),
      },
    })),
  appendToMessage: (sessionId, messageId, field, text) =>
    set((state) => ({
      messagesBySession: {
        ...state.messagesBySession,
        [sessionId]: (state.messagesBySession[sessionId] ?? []).map((m) =>
          m.id === messageId ? { ...m, [field]: (m[field] ?? '') + text } : m,
        ),
      },
    })),
  appendTextAndMarkThinking: (sessionId, messageId, field, text, thinkingStreaming) =>
    set((state) => ({
      messagesBySession: {
        ...state.messagesBySession,
        [sessionId]: (state.messagesBySession[sessionId] ?? []).map((m) =>
          m.id === messageId
            ? { ...m, [field]: (m[field] ?? '') + text, thinkingStreaming, ...stampThinkingTiming(m, thinkingStreaming) }
            : m,
        ),
      },
    })),
  clearMessages: (sessionId) =>
    set((state) => ({
      messagesBySession: { ...state.messagesBySession, [sessionId]: [] },
    })),

  // --- Actions: 生成态 ---
  setGenerating: (sessionId, v) =>
    set((state) => ({
      generatingBySession: { ...state.generatingBySession, [sessionId]: v },
      // 新流开始自动清除上一轮错误态（发送消息 = 用户已看到错误并重试）
      ...(v ? { errorBySession: { ...state.errorBySession, [sessionId]: false } } : {}),
    })),
  setRunPhase: (sessionId, phase) =>
    set((state) => ({
      runPhaseBySession: { ...state.runPhaseBySession, [sessionId]: phase },
    })),
  setSending: (sessionId, v) =>
    set((state) => ({
      sendingBySession: { ...state.sendingBySession, [sessionId]: v },
    })),
  setStopping: (sessionId, v) =>
    set((state) => ({
      stoppingBySession: { ...state.stoppingBySession, [sessionId]: v },
    })),
  setTaskError: (sessionId, v) =>
    set((state) => ({
      errorBySession: { ...state.errorBySession, [sessionId]: v },
    })),
  finalizeStreamingMessages: (sessionId, runId) =>
    set((state) => {
      const endedAt = new Date().toISOString();
      let changed = false;
      const next = (state.messagesBySession[sessionId] ?? []).map((m) => {
        // 已 finalize（streaming=false）但 thinkingStreaming 被 rAF 迟到写入复活的消息也需清理。
        // runId 给定时只定稿归属本轮的消息；无 runId 的旧消息仍兜底处理（它们本不应 streaming）。
        if (runId && m.runId && m.runId !== runId) return m;
        const finalized = finalizeMessage(m, endedAt);
        if (finalized !== m) changed = true;
        return finalized;
      });
      if (!changed) return {};
      return {
        messagesBySession: { ...state.messagesBySession, [sessionId]: next },
      };
    }),
  finalizeToolCalls: (sessionId, runId) =>
    set((state) => {
      let changed = false;
      const next = (state.messagesBySession[sessionId] ?? []).map((m) => {
        // runId 给定时只处理本轮消息；无 runId 的旧消息仍兜底（它们不该残留执行态）
        if (runId && m.runId && m.runId !== runId) return m;
        if (!m.toolCalls?.some((tc) => tc.status !== 'done')) return m;
        changed = true;
        return {
          ...m,
          toolCalls: m.toolCalls.map((tc) =>
            tc.status === 'done' ? tc : { ...tc, status: 'done' as const },
          ),
        };
      });
      if (!changed) return {};
      return { messagesBySession: { ...state.messagesBySession, [sessionId]: next } };
    }),
  finalizeToolCallsExcept: (sessionId, messageId) =>
    set((state) => {
      let changed = false;
      const next = (state.messagesBySession[sessionId] ?? []).map((m) => {
        if (m.id === messageId) return m;
        if (!m.toolCalls?.some((tc) => tc.status !== 'done')) return m;
        changed = true;
        return {
          ...m,
          toolCalls: m.toolCalls.map((tc) =>
            tc.status === 'done' ? tc : { ...tc, status: 'done' as const },
          ),
        };
      });
      if (!changed) return {};
      return { messagesBySession: { ...state.messagesBySession, [sessionId]: next } };
    }),
  beginRun: (sessionId, runId) =>
    set((state) => {
      const prev = state.activeRunBySession[sessionId];
      // 根因防线：刚开始运行的 run 不可能合法地已在终止集合中，同名记录必是旧 run 的
      // 无身份 running:false 广播留下的簿记污染。不在这里清洗，该 run 的全部事件会在
      // ws-events 入口被永久丢弃（停在「响应中」且看门狗无法自愈）。
      const prevTerminated = state.terminatedRunIdsBySession[sessionId];
      const nextTerminated = withoutTerminatedRunId(prevTerminated, runId);
      return {
        activeRunBySession: {
          ...state.activeRunBySession,
          [sessionId]: {
            runId,
            epoch: (prev?.epoch ?? 0) + 1,
            startedAt: Date.now(),
          },
        },
        ...(nextTerminated !== prevTerminated
          ? {
              terminatedRunIdsBySession: {
                ...state.terminatedRunIdsBySession,
                [sessionId]: nextTerminated,
              },
            }
          : {}),
        generatingBySession: { ...state.generatingBySession, [sessionId]: true },
        runPhaseBySession: { ...state.runPhaseBySession, [sessionId]: undefined },
        stoppingBySession: { ...state.stoppingBySession, [sessionId]: false },
        errorBySession: { ...state.errorBySession, [sessionId]: false },
      };
    }),
  terminateRun: (sessionId, runId, opts) =>
    set((state) => {
      const active = state.activeRunBySession[sessionId];
      const target = runId ?? active?.runId;
      const isCurrent = !active || target === undefined || active.runId === target;
      const prevTerminated = state.terminatedRunIdsBySession[sessionId];
      const terminated = appendTerminatedRunId(prevTerminated, target);

      // 定稿：仅本轮消息（target 匹配）；target 缺失时兜底定稿全部 streaming。
      const endedAt = new Date().toISOString();
      let messagesChanged = false;
      const nextMessages = (state.messagesBySession[sessionId] ?? []).map((m) => {
        if (!m.streaming && !m.thinkingStreaming) return m;
        if (target && m.runId && m.runId !== target) return m;
        const finalized = finalizeMessage(m, endedAt);
        if (finalized !== m) messagesChanged = true;
        return finalized;
      });

      const { [sessionId]: _reviewing, ...restReviewing } = state.reviewingSessions;
      const nextState: Partial<UIState> = {
        stoppingBySession: { ...state.stoppingBySession, [sessionId]: false },
        reviewingSessions: restReviewing,
        ...(messagesChanged
          ? {
              messagesBySession: {
                ...state.messagesBySession,
                [sessionId]: nextMessages,
              },
            }
          : {}),
        ...(terminated !== prevTerminated
          ? {
              terminatedRunIdsBySession: {
                ...state.terminatedRunIdsBySession,
                [sessionId]: terminated,
              },
            }
          : {}),
      };
      if (isCurrent) {
        const { [sessionId]: _omit, ...restActive } = state.activeRunBySession;
        nextState.activeRunBySession = restActive;
        nextState.generatingBySession = {
          ...state.generatingBySession,
          [sessionId]: opts?.keepGenerating === true,
        };
        nextState.runPhaseBySession = { ...state.runPhaseBySession, [sessionId]: undefined };
        // 运行结束仍未收到服务端自动确认：清除本地意图，回落到服务端真实状态
        if (state.pendingAutoBySession[sessionId]) {
          const { [sessionId]: _omitPending, ...restPending } = state.pendingAutoBySession;
          nextState.pendingAutoBySession = restPending;
        }
      }
      return nextState;
    }),
  isRunTerminated: (sessionId, runId) =>
    isRunTerminated(get().terminatedRunIdsBySession, sessionId, runId),

  // --- Actions: 输入 / 工作目录 ---
  setInput: (input) => set({ input }),
  setWorkingDirectory: (workingDirectory) => {
    void idbSet('moss-working-directory', workingDirectory);
    set({ workingDirectory });
  },
  addRecentDirectory: (dir) =>
    set((state) => {
      const trimmed = dir.trim();
      if (!trimmed) return state;
      const rest = state.recentDirectories.filter((d) => d !== trimmed);
      const next = [trimmed, ...rest].slice(0, 5);
      // 仅保留仍在列表中的别名（容量上限淘汰的条目一并清理）
      const aliases = pruneAliases(state.recentDirectoryAliases, next);
      void idbSet('moss-recent-directories', next);
      if (aliases !== state.recentDirectoryAliases) void idbSet('moss-recent-dir-aliases', aliases);
      return { recentDirectories: next, recentDirectoryAliases: aliases };
    }),
  removeRecentDirectory: (dir) =>
    set((state) => {
      const next = state.recentDirectories.filter((d) => d !== dir);
      const aliases = pruneAliases(state.recentDirectoryAliases, next);
      void idbSet('moss-recent-directories', next);
      void idbSet('moss-recent-dir-aliases', aliases);
      return { recentDirectories: next, recentDirectoryAliases: aliases };
    }),
  renameRecentDirectory: (dir, alias) =>
    set((state) => {
      const trimmed = alias.trim();
      const aliases = { ...state.recentDirectoryAliases };
      if (trimmed) aliases[dir] = trimmed;
      else delete aliases[dir];
      void idbSet('moss-recent-dir-aliases', aliases);
      return { recentDirectoryAliases: aliases };
    }),
  updateRecentDirectoryPath: (oldPath, newPath) =>
    set((state) => {
      const trimmed = newPath.trim();
      if (!trimmed || oldPath === trimmed) return state;
      // 替换路径：先去重（改成一个已存在的路径时避免出现重复项），再原地替换
      const next = state.recentDirectories
        .filter((d) => d !== trimmed)
        .map((d) => (d === oldPath ? trimmed : d));
      const aliases = { ...state.recentDirectoryAliases };
      const oldAlias = aliases[oldPath];
      delete aliases[oldPath];
      if (oldAlias) aliases[trimmed] = oldAlias;
      void idbSet('moss-recent-directories', next);
      void idbSet('moss-recent-dir-aliases', aliases);
      return { recentDirectories: next, recentDirectoryAliases: aliases };
    }),

  // --- Actions: 服务商 ---
  setProviders: (providers) => set({ providers }),
  setCurrentModel: (currentModel) => set({ currentModel }),

  // --- Actions: Agent ---
  setAgents: (agents) => set({ agents }),
  setWorkspaces: (workspaces) => set((state) => {
    const stillInstalled = workspaces.some(
      (item) => item.id === state.currentWorkspaceId && item.installed,
    );
    if (stillInstalled) return { workspaces };
    void idbSet('moss-current-workspace', '');
    return { workspaces, currentWorkspaceId: '' };
  }),
  setCurrentWorkspace: (currentWorkspaceId) => {
    void idbSet('moss-current-workspace', currentWorkspaceId);
    set({ currentWorkspaceId });
  },

  // --- Actions: 任务 + 分组 ---
  setTasks: (tasks) =>
    set((state) => {
      // 列表载荷自带后端权威运行态（running）：running=true 置位；running=false 在
      // 「本地无刚发起的活轮次」时允许熄灭（防止广播丢失后永久转圈，见 applyListRunning）。
      const { generatingBySession, changed } = applyListRunning(state, tasks);
      const err = applyListError(state, tasks);
      return {
        tasks,
        ...(changed ? { generatingBySession } : {}),
        ...(err.changed ? { errorBySession: err.errorBySession } : {}),
      };
    }),
  setTaskGroups: (taskGroups) =>
    set((state) => {
      // 后端快照携带 running/errorSessionIds：折叠分组不加载任务也能显示组级状态。
      // 旧后端无该字段时保留本地已有集合（避免 WS 增量被空快照冲掉）。
      const nextRunning: Record<string, string[]> = {};
      const nextError: Record<string, string[]> = {};
      for (const group of taskGroups) {
        const runIds = Array.isArray(group.runningSessionIds)
          ? group.runningSessionIds
          : state.runningSessionIdsByGroup[group.id];
        if (runIds && runIds.length > 0) nextRunning[group.id] = runIds;
        const errIds = Array.isArray(group.errorSessionIds)
          ? group.errorSessionIds
          : state.errorSessionIdsByGroup[group.id];
        if (errIds && errIds.length > 0) nextError[group.id] = errIds;
      }
      return {
        taskGroups,
        runningSessionIdsByGroup: nextRunning,
        errorSessionIdsByGroup: nextError,
      };
    }),
  addTask: (task) => set((state) => ({ tasks: [task, ...state.tasks] })),
  // 活跃置顶（乐观更新）：移到该分组第一个任务之前（tasks 为跨分组扁平数组，Sidebar 按组保序渲染）
  touchTask: (id) =>
    set((state) => {
      const task = state.tasks.find((t) => t.id === id);
      if (!task) return state;
      const rest = state.tasks.filter((t) => t.id !== id);
      const firstInGroup = rest.findIndex((t) => t.groupId === task.groupId);
      const insertIdx = firstInGroup === -1 ? rest.length : firstInGroup;
      const next = [...rest];
      next.splice(insertIdx, 0, { ...task, updatedAt: new Date().toISOString() });
      return { tasks: next };
    }),
  updateTask: (id, patch) =>
    set((state) => {
      const task = state.tasks.find((t) => t.id === id);
      if (!task) return {};
      const merged = { ...task, ...patch };
      const rest = state.tasks.filter((t) => t.id !== id);
      // 该任务所在组按 order 局部重排（与后端 listTasks 排序一致）：
      // 跨组移动（后端 order 置顶）后"移入顶部"即时可见，不必等重新拉取列表
      const groupTasks = rest
        .filter((t) => t.groupId === merged.groupId)
        .concat(merged)
        .sort((a, b) => {
          const oa = a.order ?? Number.MAX_SAFE_INTEGER;
          const ob = b.order ?? Number.MAX_SAFE_INTEGER;
          if (oa !== ob) return oa - ob;
          return b.createdAt.localeCompare(a.createdAt);
        });
      const others = rest.filter((t) => t.groupId !== merged.groupId);
      return { tasks: [...others, ...groupTasks] };
    }),
  removeTask: (id) =>
    set((state) => {
      // 任务删除后后端不会再发 running/error=false：本地同步清理运行/错误集合与时间水位
      const running = withoutSessionFromGroups(state.runningSessionIdsByGroup, id);
      const error = withoutSessionFromGroups(state.errorSessionIdsByGroup, id);
      const lastRuntimeEventAtBySession = { ...state.lastRuntimeEventAtBySession };
      delete lastRuntimeEventAtBySession[id];
      // 同时清理该会话的衍生运行/错误态，避免删除后残留
      const { [id]: _gen, ...generatingBySession } = state.generatingBySession;
      const { [id]: _err, ...errorBySession } = state.errorBySession;
      return {
        tasks: state.tasks.filter((t) => t.id !== id),
        activeTaskId: state.activeTaskId === id ? null : state.activeTaskId,
        generatingBySession,
        errorBySession,
        ...(running.changed ? { runningSessionIdsByGroup: running.map } : {}),
        ...(error.changed ? { errorSessionIdsByGroup: error.map } : {}),
        lastRuntimeEventAtBySession,
      };
    }),
  setActiveTaskId: (activeTaskId) => set({ activeTaskId }),
  addTaskGroup: (group) =>
    set((state) => ({
      taskGroups: [...state.taskGroups, group],
      ...(Array.isArray(group.runningSessionIds)
        ? {
            runningSessionIdsByGroup: {
              ...state.runningSessionIdsByGroup,
              [group.id]: group.runningSessionIds,
            },
          }
        : {}),
      ...(Array.isArray(group.errorSessionIds)
        ? {
            errorSessionIdsByGroup: {
              ...state.errorSessionIdsByGroup,
              [group.id]: group.errorSessionIds,
            },
          }
        : {}),
    })),
  updateTaskGroup: (id, patch) =>
    set((state) => ({
      taskGroups: state.taskGroups.map((g) => (g.id === id ? { ...g, ...patch } : g)),
      ...(Array.isArray(patch.runningSessionIds)
        ? {
            runningSessionIdsByGroup: {
              ...state.runningSessionIdsByGroup,
              [id]: patch.runningSessionIds,
            },
          }
        : {}),
      ...(Array.isArray(patch.errorSessionIds)
        ? {
            errorSessionIdsByGroup: {
              ...state.errorSessionIdsByGroup,
              [id]: patch.errorSessionIds,
            },
          }
        : {}),
    })),
  setGroupRunningSessions: (groupId, sessionIds) =>
    set((state) => {
      const next = { ...state.runningSessionIdsByGroup };
      if (sessionIds.length > 0) next[groupId] = sessionIds;
      else delete next[groupId];
      return { runningSessionIdsByGroup: next };
    }),
  syncGroupRuntimeSession: (groupId, sessionId, patch) =>
    set((state) => {
      let runningMap = state.runningSessionIdsByGroup;
      let errorMap = state.errorSessionIdsByGroup;
      if (patch.running !== undefined) {
        runningMap = withSessionInGroup(runningMap, groupId, sessionId, patch.running);
      }
      if (patch.error !== undefined) {
        errorMap = withSessionInGroup(errorMap, groupId, sessionId, patch.error);
      }
      if (
        runningMap === state.runningSessionIdsByGroup &&
        errorMap === state.errorSessionIdsByGroup
      ) {
        return {};
      }
      return {
        runningSessionIdsByGroup: runningMap,
        errorSessionIdsByGroup: errorMap,
      };
    }),
  syncGroupRunningSession: (groupId, sessionId, running) => {
    get().syncGroupRuntimeSession(groupId, sessionId, { running });
  },
  clearGroupRunningSession: (sessionId) =>
    set((state) => {
      const res = withoutSessionFromGroups(state.runningSessionIdsByGroup, sessionId);
      return res.changed ? { runningSessionIdsByGroup: res.map } : {};
    }),
  clearGroupErrorSession: (sessionId) =>
    set((state) => {
      const res = withoutSessionFromGroups(state.errorSessionIdsByGroup, sessionId);
      return res.changed ? { errorSessionIdsByGroup: res.map } : {};
    }),
  clearGroupRuntimeSession: (sessionId) =>
    set((state) => {
      const running = withoutSessionFromGroups(state.runningSessionIdsByGroup, sessionId);
      const error = withoutSessionFromGroups(state.errorSessionIdsByGroup, sessionId);
      if (!running.changed && !error.changed) return {};
      return {
        ...(running.changed ? { runningSessionIdsByGroup: running.map } : {}),
        ...(error.changed ? { errorSessionIdsByGroup: error.map } : {}),
      };
    }),
  touchSessionRuntime: (sessionId, at) =>
    set((state) => ({
      lastRuntimeEventAtBySession: {
        ...state.lastRuntimeEventAtBySession,
        [sessionId]: at ?? Date.now(),
      },
    })),
  applyGroupRuntimeSnapshot: (groups, requestedAt) =>
    set((state) => {
      // 快照防倒灌：以会话为粒度保护——请求发出后已有更新运行时事件的会话，
      // 其快照值不可覆盖本地新状态；其余会话仍按快照收敛（分组列表本身始终应用）。
      const newerSessions = new Set<string>();
      if (requestedAt !== undefined) {
        for (const [sid, at] of Object.entries(state.lastRuntimeEventAtBySession)) {
          if (at > requestedAt) newerSessions.add(sid);
        }
      }

      let nextRunning: Record<string, string[]> = {};
      let nextError: Record<string, string[]> = {};
      let hasRunningAuthority = false;
      let hasErrorAuthority = false;
      for (const group of groups) {
        if (Array.isArray(group.runningSessionIds)) hasRunningAuthority = true;
        if (Array.isArray(group.errorSessionIds)) hasErrorAuthority = true;
        const runIds = Array.isArray(group.runningSessionIds)
          ? group.runningSessionIds
          : state.runningSessionIdsByGroup[group.id];
        if (runIds && runIds.length > 0) nextRunning[group.id] = runIds;
        const errIds = Array.isArray(group.errorSessionIds)
          ? group.errorSessionIds
          : state.errorSessionIdsByGroup[group.id];
        if (errIds && errIds.length > 0) nextError[group.id] = errIds;
      }

      // 对“快照在途期间发生了新事件”的会话，用本地现值覆盖快照值
      for (const sid of newerSessions) {
        nextRunning = withoutSessionFromGroups(nextRunning, sid).map;
        nextError = withoutSessionFromGroups(nextError, sid).map;
        for (const [gid, ids] of Object.entries(state.runningSessionIdsByGroup)) {
          if (ids.includes(sid)) nextRunning = withSessionInGroup(nextRunning, gid, sid, true);
        }
        for (const [gid, ids] of Object.entries(state.errorSessionIdsByGroup)) {
          if (ids.includes(sid)) nextError = withSessionInGroup(nextError, gid, sid, true);
        }
      }

      const runningIds = new Set(Object.values(nextRunning).flat());
      const errorIds = new Set(Object.values(nextError).flat());
      // 受保护会话不参与快照收敛，保留其当前生成/错误态
      const runtimeTasks = newerSessions.size > 0
        ? state.tasks.filter((task) => !newerSessions.has(task.sessionId ?? task.id))
        : state.tasks;
      let generatingBySession = state.generatingBySession;
      let errorBySession = state.errorBySession;
      if (hasRunningAuthority) {
        // 5s 宽限：刚发起的 run 即使快照尚未反映也不会被误熄
        const applied = applyListRunning(
          state,
          runtimeTasks.map((task) => ({
            ...task,
            running: runningIds.has(task.sessionId ?? task.id),
          })),
          5_000,
        );
        if (applied.changed) generatingBySession = applied.generatingBySession;
      }
      if (hasErrorAuthority) {
        const applied = applyListError(
          state,
          runtimeTasks.map((task) => ({
            ...task,
            error: errorIds.has(task.sessionId ?? task.id),
          })),
        );
        if (applied.changed) errorBySession = applied.errorBySession;
      }

      return {
        taskGroups: groups,
        runningSessionIdsByGroup: nextRunning,
        errorSessionIdsByGroup: nextError,
        ...(generatingBySession !== state.generatingBySession ? { generatingBySession } : {}),
        ...(errorBySession !== state.errorBySession ? { errorBySession } : {}),
      };
    }),
  removeTaskGroup: (id) =>
    set((state) => {
      const { [id]: _omitMeta, ...restMeta } = state.groupTasksMeta;
      const { [id]: _omitRunning, ...restRunning } = state.runningSessionIdsByGroup;
      const { [id]: _omitError, ...restError } = state.errorSessionIdsByGroup;
      const removedTaskIds = state.tasks.filter((t) => t.groupId === id).map((t) => t.id);
      const lastRuntimeEventAtBySession = { ...state.lastRuntimeEventAtBySession };
      for (const sid of removedTaskIds) delete lastRuntimeEventAtBySession[sid];
      return {
        taskGroups: state.taskGroups.filter((g) => g.id !== id),
        // 顺带清理该分组的加载态与已物化任务；迁往默认分组的任务由 WS tasks.changed / 兜底 reload 重新物化
        tasks: state.tasks.filter((t) => t.groupId !== id),
        groupTasksMeta: restMeta,
        runningSessionIdsByGroup: restRunning,
        errorSessionIdsByGroup: restError,
        lastRuntimeEventAtBySession,
      };
    }),
  // --- 启动里程碑（Splash 真实进度） ---
  markPageReady: () => set({ bootPageReady: true }),
  markSessionReady: (sessionId) => set({ bootSessionId: sessionId }),
  markSidebarReady: () => set({ bootSidebarReady: true }),
  resetBootSession: () => set({ bootSessionId: null }),
  // --- 分组任务按需加载 / 组内分页 ---
  patchGroupTasksMeta: (groupId, patch) =>
    set((state) => ({
      groupTasksMeta: {
        ...state.groupTasksMeta,
        [groupId]: {
          ...(state.groupTasksMeta[groupId] ?? { loaded: false, loading: false, hasMore: false, total: 0 }),
          ...patch,
        },
      },
    })),
  setGroupTasks: (groupId, tasks, meta, mode) =>
    set((state) => {
      const others = state.tasks.filter((t) => t.groupId !== groupId);
      const existing = state.tasks.filter((t) => t.groupId === groupId);
      let slice: TaskItem[];
      if (mode === 'append') {
        // 续载：按 id 去重后追加（与 WS 广播交错时安全）
        const seen = new Set(existing.map((t) => t.id));
        slice = [...existing, ...tasks.filter((t) => !seen.has(t.id))];
      } else {
        // 首屏 replace 保护：
        // - 首次加载（meta.loaded=false）→ 以服务端本组页为准覆盖（权威首屏）；
        // - 已加载过的组再次收到第一页（任何误触发/重复请求）→ 按 id 合并，
        //   保留已续载的后续页，避免「另一组已展开的列表条目短暂消失再重新出现」。
        const meta = state.groupTasksMeta[groupId];
        if (meta?.loaded && existing.length > 0) {
          const incomingIds = new Set(tasks.map((t) => t.id));
          slice = [
            ...tasks, // 服务端第一页（同 id 以服务端版本为准）
            ...existing.filter((t) => !incomingIds.has(t.id)), // 本地已续载、第一页未覆盖的后续页
          ];
        } else {
          slice = tasks;
        }
      }
      // 组内分页载荷同样携带后端权威运行态（running）：running=true 置位、
      // running=false 在「本地无刚发起的活轮次」时熄灭（与 setTasks 口径一致）。
      // 缺失该应用会导致刷新后/懒加载分组内的运行中任务永远不显示转圈。
      const run = applyListRunning(state, tasks);
      const err = applyListError(state, tasks);
      return {
        tasks: [...others, ...slice],
        groupTasksMeta: {
          ...state.groupTasksMeta,
          [groupId]: {
            ...(state.groupTasksMeta[groupId] ?? { loaded: false, loading: false, hasMore: false, total: 0 }),
            ...meta,
          },
        },
        ...(run.changed ? { generatingBySession: run.generatingBySession } : {}),
        ...(err.changed ? { errorBySession: err.errorBySession } : {}),
      };
    }),
  resetGroupTasks: () => set({ tasks: [], groupTasksMeta: {} }),
  applyFullTaskSnapshot: (tasks) =>
    set((state) => {
      // 与 setTasks 同源的后端权威运行态（置位 + 受宽限期保护的熄灭）
      const { generatingBySession, changed } = applyListRunning(state, tasks);
      const err = applyListError(state, tasks);
      const groupTasksMeta: Record<string, GroupTasksMeta | undefined> = { ...state.groupTasksMeta };
      for (const g of state.taskGroups) {
        groupTasksMeta[g.id] = {
          loaded: true,
          loading: false,
          hasMore: false,
          total: tasks.filter((t) => t.groupId === g.id).length,
        };
      }
      return {
        tasks,
        groupTasksMeta,
        ...(changed ? { generatingBySession } : {}),
        ...(err.changed ? { errorBySession: err.errorBySession } : {}),
      };
    }),

  // --- Actions: Todo / Context ---
  setTodos: (sessionId, todos) =>
    set((state) => ({
      todosBySession: { ...state.todosBySession, [sessionId]: todos },
    })),
  setTerminalInterruptAck: (toolCallId, ack) =>
    set((state) => ({
      terminalInterruptAcks: {
        ...state.terminalInterruptAcks,
        [toolCallId]: { ...ack, at: Date.now() },
      },
    })),
  clearTerminalInterruptAck: (toolCallId) =>
    set((state) => {
      if (!(toolCallId in state.terminalInterruptAcks)) return {};
      const { [toolCallId]: _omit, ...rest } = state.terminalInterruptAcks;
      return { terminalInterruptAcks: rest };
    }),
  setContext: (sessionId, ctx) =>
    set((state) => ({
      contextBySession: { ...state.contextBySession, [sessionId]: ctx },
    })),
  setContextStats: (sessionId, stats) =>
    set((state) => ({
      contextStatsBySession: { ...state.contextStatsBySession, [sessionId]: stats },
    })),
  bumpContextFileReadSeq: (sessionId) =>
    set((state) => ({
      contextFileReadSeqBySession: {
        ...state.contextFileReadSeqBySession,
        [sessionId]: (state.contextFileReadSeqBySession[sessionId] ?? 0) + 1,
      },
    })),

  // --- Actions: 自动化 ---
  setAutomations: (automations) => set({ automations }),
  addAutomation: (a) => set((state) => ({ automations: [...state.automations, a] })),
  updateAutomation: (id, patch) =>
    set((state) => ({
      automations: state.automations.map((a) => (a.id === id ? { ...a, ...patch } : a)),
    })),
  removeAutomation: (id) =>
    set((state) => ({ automations: state.automations.filter((a) => a.id !== id) })),
  setAutomationHistory: (id, history) =>
    set((state) => ({
      automationHistory: { ...state.automationHistory, [id]: history },
    })),
  addAutomationRun: (id, run) =>
    set((state) => {
      const list = state.automationHistory[id] ?? [];
      // 幂等：WS 重放 / 多入口 / load 竞态下同 runId 只保留一条
      if (list.some((r) => r.id === run.id)) return state;
      return {
        automationHistory: {
          ...state.automationHistory,
          [id]: [run, ...list],
        },
      };
    }),
  updateAutomationRun: (id, runId, patch) =>
    set((state) => ({
      automationHistory: {
        ...state.automationHistory,
        [id]: (state.automationHistory[id] ?? []).map((r) =>
          r.id === runId ? { ...r, ...patch } : r,
        ),
      },
    })),
  openAutomationForm: (editingId) =>
    set((state) => ({
      automationFormOpen: true,
      automationFormEditingId: editingId ?? null,
      automationFormSeq: state.automationFormSeq + 1,
    })),
  closeAutomationForm: () => set({ automationFormOpen: false, automationFormEditingId: null }),

  // --- Actions: Skills / Commands ---
  setSkills: (skills) => set({ skills }),
  setCommands: (commands) => set({ commands }),

  // --- Actions: 工具 ---
  setTools: (tools) => set({ tools }),
  updateTool: (name, patch) =>
    set((state) => ({
      tools: state.tools.map((t) => (t.name === name ? { ...t, ...patch } : t)),
    })),

  // --- Actions: 配置 ---
  setAppConfig: (appConfig) => set({ appConfig }),
  setApiConfig: (apiConfig) => set({ apiConfig }),

  // --- Actions: MCP ---
  setMcpServers: (mcpServers) => set({ mcpServers }),
  setMcpTools: (mcpTools) => set({ mcpTools }),

  // --- Actions: 运行统计 ---
  setRunStats: (sessionId, stats) =>
    set((state) => ({
      runStatsBySession: { ...state.runStatsBySession, [sessionId]: stats },
    })),

  // --- Actions: 中控岛 ---
  setHubActiveModule: (sessionId, moduleId) =>
    set((state) => ({
      hubActiveModuleBySession: { ...state.hubActiveModuleBySession, [sessionId]: moduleId },
    })),

  // --- Actions: 工具图标映射 ---
  setToolIconMap: (toolIconMap) => set({ toolIconMap }),

  // --- Actions: PendingAsk ---
  addPendingAsk: (ask) =>
    set((state) => ({
      pendingAsks: [
        ...state.pendingAsks.filter(
          (a) => !(a.sessionId === ask.sessionId && a.toolCallId === ask.toolCallId),
        ),
        ask,
      ],
    })),
  removePendingAsk: (sessionId, toolCallId) =>
    set((state) => ({
      pendingAsks: state.pendingAsks.filter(
        (a) => !(a.sessionId === sessionId && a.toolCallId === toolCallId),
      ),
    })),
  clearPendingAsks: () => set({ pendingAsks: [] }),
  clearPendingAsksBySession: (sessionId) =>
    set((state) => ({
      pendingAsks: state.pendingAsks.filter((a) => a.sessionId !== sessionId),
    })),

  // --- Actions: 消息撤回备份 ---
  setTruncateBackup: (sessionId, backup) =>
    set((state) => ({
      truncateBackups: { ...state.truncateBackups, [sessionId]: backup },
    })),

  // --- Actions: PendingConfirm ---
  addPendingConfirm: (confirm) =>
    set((state) => ({
      pendingConfirms: [
        ...state.pendingConfirms.filter(
          (c) => !(c.sessionId === confirm.sessionId && c.toolCallId === confirm.toolCallId),
        ),
        confirm,
      ],
    })),
  removePendingConfirm: (sessionId, toolCallId) =>
    set((state) => ({
      pendingConfirms: state.pendingConfirms.filter(
        (c) => !(c.sessionId === sessionId && c.toolCallId === toolCallId),
      ),
    })),
  clearPendingConfirmsBySession: (sessionId) =>
    set((state) => ({
      pendingConfirms: state.pendingConfirms.filter((c) => c.sessionId !== sessionId),
    })),

  // --- Actions: 自动审查状态（中控岛「审查中」） ---
  addReviewing: (sessionId) =>
    set((state) => ({
      reviewingSessions: {
        ...state.reviewingSessions,
        [sessionId]: (state.reviewingSessions[sessionId] ?? 0) + 1,
      },
    })),
  removeReviewing: (sessionId) =>
    set((state) => {
      const current = state.reviewingSessions[sessionId] ?? 0;
      if (current <= 0) return {};
      const next = { ...state.reviewingSessions };
      if (current <= 1) delete next[sessionId];
      else next[sessionId] = current - 1;
      return { reviewingSessions: next };
    }),
  clearReviewing: (sessionId) =>
    set((state) => {
      if (!(sessionId in state.reviewingSessions)) return {};
      const next = { ...state.reviewingSessions };
      delete next[sessionId];
      return { reviewingSessions: next };
    }),

  // --- Actions: WS ---
  setWsStatus: (wsStatus) => set({ wsStatus }),
  setWsConnection: ({ status, attempt, nextRetryAt }) =>
    set({ wsStatus: status, wsReconnectAttempt: attempt, wsNextRetryAt: nextRetryAt }),
  bumpWsRestored: () => set((state) => ({ wsRestoredSeq: state.wsRestoredSeq + 1 })),
  setWsRestoring: (sessionId, v) =>
    set((state) => ({
      wsRestoringBySession: { ...state.wsRestoringBySession, [sessionId]: v },
    })),
  setSyncing: (sessionId, v) =>
    set((state) => ({
      syncingBySession: { ...state.syncingBySession, [sessionId]: v },
    })),

  // --- Actions: 发送快捷键 ---
  setSendShortcut: (sendShortcut) => {
    const normalized = normalizeShortcut(sendShortcut);
    void idbSet('moss-send-shortcut', normalized);
    set({ sendShortcut: normalized });
  },

  // --- Actions: 跟进行为 ---
  setFollowUpBehavior: (followUpBehavior) => {
    void idbSet('moss-follow-up-behavior', followUpBehavior);
    set({ followUpBehavior });
  },
  setStepDisplay: (stepDisplay) => {
    void idbSet('moss-step-display', stepDisplay);
    set({ stepDisplay });
  },
  setPreventTabSleep: (preventTabSleep) => {
    void idbSet('moss-prevent-tab-sleep', preventTabSleep);
    set({ preventTabSleep });
  },
  addToMessageQueue: (sessionId, message) =>
    set((state) => {
      const prev = state.messageQueueBySession[sessionId] ?? [];
      const existing = prev[0];
      // 合并语义：每会话至多一条。多条排队消息用「换行 + 分隔符」拼接到同一条，
      // 附件去重合并，时间戳刷新为最新（后续按时间排序/展示都以最新为准）。
      const merged: QueuedMessage = existing
        ? {
            id: existing.id,
            content: `${existing.content}${QUEUE_MERGE_SEPARATOR}${message.content}`,
            timestamp: message.timestamp,
            ...mergeAttachments(existing.attachments, message.attachments),
          }
        : message;
      const messageQueueBySession = { ...state.messageQueueBySession, [sessionId]: [merged] };
      // 队列是客户端行为（何时续发由本端决定），持久化到 IndexedDB 保证刷新后不丢
      void idbSet('moss-message-queues', messageQueueBySession);
      return { messageQueueBySession };
    }),
  takeFromMessageQueue: (sessionId, messageId) => {
    // 需要返回被移除的项（供「编辑」回填），故用 get() 读取当前队列再 set
    const state = get();
    const queue = state.messageQueueBySession[sessionId] ?? [];
    const item = queue.find((m) => m.id === messageId) ?? null;
    if (!item) return null;
    const messageQueueBySession = {
      ...state.messageQueueBySession,
      [sessionId]: queue.filter((m) => m.id !== messageId),
    };
    void idbSet('moss-message-queues', messageQueueBySession);
    set({ messageQueueBySession });
    return item;
  },
  removeFromMessageQueue: (sessionId, messageId) =>
    set((state) => {
      const queue = state.messageQueueBySession[sessionId] ?? [];
      const messageQueueBySession = {
        ...state.messageQueueBySession,
        [sessionId]: queue.filter((m) => m.id !== messageId),
      };
      void idbSet('moss-message-queues', messageQueueBySession);
      return { messageQueueBySession };
    }),
  clearMessageQueue: (sessionId) =>
    set((state) => {
      const { [sessionId]: _, ...rest } = state.messageQueueBySession;
      void idbSet('moss-message-queues', rest);
      return { messageQueueBySession: rest };
    }),
  injectComposer: (text, attachments, tokens, targetKey) =>
    set((state) => ({
      composerInjection: {
        text,
        ...(attachments && attachments.length > 0 ? { attachments } : {}),
        ...(tokens && tokens.length > 0 ? { tokens } : {}),
        ...(targetKey !== undefined ? { targetKey } : {}),
        // seq 自增：同文本二次回填也能触发 TaskInput 的一次消费
        seq: (state.composerInjection?.seq ?? 0) + 1,
      },
    })),
  clearComposerInjection: () => set({ composerInjection: null }),
  setComposerDraft: (sessionId, draft) =>
    set((state) => {
      const next = { ...state.composerDraftsBySession };
      if (!draft || (!draft.text && draft.attachments.length === 0)) {
        delete next[sessionId];
      } else {
        next[sessionId] = {
          text: draft.text,
          attachments: draft.attachments.slice(0, COMPOSER_DRAFT_MAX_ATTACHMENTS),
          updatedAt: draft.updatedAt,
        };
      }
      persistComposerDrafts(next);
      flushComposerDraftPersistence();
      return { composerDraftsBySession: next };
    }),
  clearComposerDraft: (sessionId) =>
    set((state) => {
      if (!(sessionId in state.composerDraftsBySession)) return {};
      const next = { ...state.composerDraftsBySession };
      delete next[sessionId];
      persistComposerDrafts(next);
      flushComposerDraftPersistence();
      return { composerDraftsBySession: next };
    }),

  // --- Actions: 外观设置 ---
  setAccentColor: (accentColor) => {
    void idbSet('moss-accent-color', accentColor);
    set({ accentColor });
  },
  setFontSize: (fontSize) => {
    void idbSet('moss-font-size', fontSize);
    set({ fontSize });
  },
  setUiDensity: (uiDensity) => {
    void idbSet('moss-ui-density', uiDensity);
    set({ uiDensity });
  },
  setCornerRadius: (cornerRadius) => {
    void idbSet('moss-corner-radius', cornerRadius);
    set({ cornerRadius });
  },
  setRightPanelRatio: (ratio, manual = false) => {
    const clamped = clampRightPanelRatio(ratio);
    void idbSet('moss-right-panel-ratio', clamped);
    // manual=true（拖拽）→ 标记「自定义」；false（选择预设）→ 复位
    void idbSet('moss-right-panel-custom', manual);
    set({ rightPanelRatio: clamped, rightPanelCustom: manual });
  },

  // --- Actions: 执行权限模式 ---
  setPermissionMode: (permissionMode, sessionId) => {
    if (sessionId) {
      // 会话级覆盖：不写 IndexedDB（后端 session 持久化，刷新经 GET /api/tasks/:id 恢复）
      set((state) => ({ permissionModeBySession: { ...state.permissionModeBySession, [sessionId]: permissionMode } }));
      return;
    }
    // 全局默认：持久化 IndexedDB
    void idbSet('moss-permission-mode', permissionMode);
    set({ permissionMode });
  },

  // --- Actions: 自动选模（会话级） ---
  setAutoModel: (sessionId, state) => {
    set((prev) => {
      const autoModelBySession = { ...prev.autoModelBySession, [sessionId]: state };
      // 服务端已确认自动模式：本地待确认意图可以退休（后续以服务端状态为准）
      if (state.enabled === true && prev.pendingAutoBySession[sessionId]) {
        const { [sessionId]: _omitPending, ...restPending } = prev.pendingAutoBySession;
        return { autoModelBySession, pendingAutoBySession: restPending };
      }
      return { autoModelBySession };
    });
  },
  setDraftAutoModel: (enabled) => {
    set({ draftAutoModel: enabled });
  },
  markPendingAuto: (sessionId) => {
    set((prev) => ({
      pendingAutoBySession: { ...prev.pendingAutoBySession, [sessionId]: true },
    }));
  },
  clearPendingAuto: (sessionId) => {
    set((prev) => {
      if (!prev.pendingAutoBySession[sessionId]) return {};
      const { [sessionId]: _omitPending, ...restPending } = prev.pendingAutoBySession;
      return { pendingAutoBySession: restPending };
    });
  },

  // --- Actions: 渲染设置（render 模块） ---
  setRenderSetting: (key, value) => {
    set((state) => {
      const renderSettings = { ...state.renderSettings, [key]: value };
      void idbSet('moss-render-settings', renderSettings);
      return { renderSettings };
    });
  },

  setAnimationSetting: (key, value) => {
    set((state) => {
      const animationSettings = { ...state.animationSettings, [key]: value };
      void idbSet('moss-animation-settings', animationSettings);
      return { animationSettings };
    });
  },

  setPrefersReducedMotion: (v) => set({ prefersReducedMotion: v }),

  // --- Actions: 服务商添加弹窗信号 ---
  requestProviderDialog: () => set({ providerDialogRequest: true }),
  clearProviderDialogRequest: () => set({ providerDialogRequest: false }),
  toggleProviderSearch: () =>
    set((state) => ({ providerSearchSeq: state.providerSearchSeq + 1 })),

  // --- Actions: 插件库 MCP tab header 按钮信号 ---
  requestMcpDialog: () => set({ mcpDialogRequest: true }),
  clearMcpDialogRequest: () => set({ mcpDialogRequest: false }),
  requestMcpRefresh: () => set((state) => ({ mcpRefreshSeq: state.mcpRefreshSeq + 1 })),
  requestSkillsDialog: () => set({ skillsDialogRequest: true }),
  clearSkillsDialogRequest: () => set({ skillsDialogRequest: false }),
  requestSkillsRefresh: () => set((state) => ({ skillsRefreshSeq: state.skillsRefreshSeq + 1 })),

  // --- Actions: 右侧边栏标签页 ---
  addSidebarTab: (sessionId, type, title, toolCallId) => {
    const id = newTabId();
    const tab: SidebarTab = { id, type, title, toolCallId, createdAt: Date.now() };
    set((state) => {
      const cur = state.sidebarTabsBySession[sessionId] ?? defaultSessionTabs();
      const map = {
        ...state.sidebarTabsBySession,
        [sessionId]: { tabs: [...cur.tabs, tab], activeId: id },
      };
      persistSidebarTabs(map);
      return { sidebarTabsBySession: map };
    });
    return id;
  },

  openFileTab: (sessionId, path) => {
    // 同一路径已打开 → 聚焦已有标签，不重复建页（仅限当前会话）
    const existing = (get().sidebarTabsBySession[sessionId] ?? defaultSessionTabs()).tabs.find(
      (t) => t.type === 'file' && t.filePath === path,
    );
    if (existing) {
      set((state) => {
        const cur = state.sidebarTabsBySession[sessionId] ?? defaultSessionTabs();
        const map = {
          ...state.sidebarTabsBySession,
          [sessionId]: { tabs: cur.tabs, activeId: existing.id },
        };
        persistSidebarTabs(map);
        return { sidebarTabsBySession: map };
      });
      return existing.id;
    }
    const id = newTabId();
    const tab: SidebarTab = {
      id,
      type: 'file',
      title: fileNameOf(path),
      filePath: path,
      createdAt: Date.now(),
    };
    set((state) => {
      const cur = state.sidebarTabsBySession[sessionId] ?? defaultSessionTabs();
      const map = {
        ...state.sidebarTabsBySession,
        [sessionId]: { tabs: [...cur.tabs, tab], activeId: id },
      };
      persistSidebarTabs(map);
      return { sidebarTabsBySession: map };
    });
    return id;
  },

  openArchiveEntryTab: (sessionId, entry) => {
    // 同一 archivePath+innerPath 已打开 → 聚焦已有标签
    const existing = (get().sidebarTabsBySession[sessionId] ?? defaultSessionTabs()).tabs.find(
      (t) =>
        t.type === 'file' &&
        t.archiveEntry?.archivePath === entry.archivePath &&
        t.archiveEntry?.innerPath === entry.innerPath,
    );
    if (existing) {
      set((state) => {
        const cur = state.sidebarTabsBySession[sessionId] ?? defaultSessionTabs();
        const map = {
          ...state.sidebarTabsBySession,
          [sessionId]: { tabs: cur.tabs, activeId: existing.id },
        };
        persistSidebarTabs(map);
        return { sidebarTabsBySession: map };
      });
      return existing.id;
    }
    const id = newTabId();
    const tab: SidebarTab = {
      id,
      type: 'file',
      title: entry.name,
      archiveEntry: entry,
      createdAt: Date.now(),
    };
    set((state) => {
      const cur = state.sidebarTabsBySession[sessionId] ?? defaultSessionTabs();
      const map = {
        ...state.sidebarTabsBySession,
        [sessionId]: { tabs: [...cur.tabs, tab], activeId: id },
      };
      persistSidebarTabs(map);
      return { sidebarTabsBySession: map };
    });
    return id;
  },

  removeSidebarTab: (sessionId, id) =>
    set((state) => {
      const cur = state.sidebarTabsBySession[sessionId] ?? defaultSessionTabs();
      let tabs = cur.tabs.filter((t) => t.id !== id);
      let activeId = cur.activeId;
      // 删空则重建默认「开始」标签
      if (tabs.length === 0) {
        const def = defaultSessionTabs();
        tabs = def.tabs;
        activeId = def.activeId;
      } else if (activeId === id) {
        // 删的是活跃标签 → 切到最后一个
        activeId = tabs[tabs.length - 1].id;
      }
      const map = { ...state.sidebarTabsBySession, [sessionId]: { tabs, activeId } };
      persistSidebarTabs(map);
      return { sidebarTabsBySession: map };
    }),

  setActiveSidebarTab: (sessionId, id) =>
    set((state) => {
      const cur = state.sidebarTabsBySession[sessionId] ?? defaultSessionTabs();
      const map = {
        ...state.sidebarTabsBySession,
        [sessionId]: { tabs: cur.tabs, activeId: id },
      };
      persistSidebarTabs(map);
      return { sidebarTabsBySession: map };
    }),

  renameSidebarTab: (sessionId, id, title) =>
    set((state) => {
      const cur = state.sidebarTabsBySession[sessionId] ?? defaultSessionTabs();
      const tabs = cur.tabs.map((t) => (t.id === id ? { ...t, title } : t));
      const map = {
        ...state.sidebarTabsBySession,
        [sessionId]: { tabs, activeId: cur.activeId },
      };
      persistSidebarTabs(map);
      return { sidebarTabsBySession: map };
    }),

  convertSidebarTab: (sessionId, id, type, title) =>
    set((state) => {
      const cur = state.sidebarTabsBySession[sessionId] ?? defaultSessionTabs();
      const tabs = cur.tabs.map((t) =>
        // 显式重建对象：保留 id/createdAt，清除可能残留的 filePath/toolCallId
        t.id === id ? { id: t.id, type, title, createdAt: t.createdAt } : t,
      );
      const map = { ...state.sidebarTabsBySession, [sessionId]: { tabs, activeId: id } };
      persistSidebarTabs(map);
      return { sidebarTabsBySession: map };
    }),

  // 聚焦终端标签（AI 新建终端自动展示）：已有终端标签→激活；有「开始」→原地转换；否则新增；并展开右侧面板
  focusTerminalTab: (sessionId) =>
    set((state) => {
      const cur = state.sidebarTabsBySession[sessionId] ?? defaultSessionTabs();
      const existing = cur.tabs.find((t) => t.type === 'terminal');
      let tabs = cur.tabs;
      let activeId: string;
      if (existing) {
        activeId = existing.id;
      } else {
        // 优先把「当前正在看的开始页」原地转成终端；多开始页时避免误改其它页
        const startTab =
          cur.tabs.find((t) => t.id === cur.activeId && t.type === 'start') ??
          cur.tabs.find((t) => t.type === 'start');
        if (startTab) {
          activeId = startTab.id;
          tabs = cur.tabs.map((t) =>
            t.id === startTab.id ? { id: t.id, type: 'terminal' as const, title: 'terminal.title', createdAt: t.createdAt } : t,
          );
        } else {
          activeId = newTabId();
          tabs = [...cur.tabs, { id: activeId, type: 'terminal' as const, title: 'terminal.title', createdAt: Date.now() }];
        }
      }
      const map = { ...state.sidebarTabsBySession, [sessionId]: { tabs, activeId } };
      persistSidebarTabs(map);
      return {
        sidebarTabsBySession: map,
        rightPanelOpenBySession: { ...state.rightPanelOpenBySession, [sessionId]: true },
      };
    }),

  reorderSidebarTabs: (sessionId, fromId, toId) =>
    set((state) => {
      const cur = state.sidebarTabsBySession[sessionId] ?? defaultSessionTabs();
      const from = cur.tabs.findIndex((t) => t.id === fromId);
      const to = cur.tabs.findIndex((t) => t.id === toId);
      if (from < 0 || to < 0 || from === to) return state;
      const tabs = [...cur.tabs];
      const [moved] = tabs.splice(from, 1);
      tabs.splice(to, 0, moved);
      const map = {
        ...state.sidebarTabsBySession,
        [sessionId]: { tabs, activeId: cur.activeId },
      };
      persistSidebarTabs(map);
      return { sidebarTabsBySession: map };
    }),

  resetSidebarTabs: (sessionId) =>
    set((state) => {
      const map = { ...state.sidebarTabsBySession, [sessionId]: defaultSessionTabs() };
      persistSidebarTabs(map);
      return { sidebarTabsBySession: map };
    }),

  // --- Actions: 持久终端元数据（内存态） ---
  setTerminalList: (sessionId, terminals) =>
    set((state) => {
      const cur = state.terminalsBySession[sessionId];
      // 活跃项缺失时优先选「在线」终端（离线项为后端重启后的只读历史，不应作为默认激活项）
      const fallback = terminals.find((t) => !t.offline) ?? terminals[0];
      const activeId =
        cur?.activeId && terminals.some((t) => t.id === cur.activeId)
          ? cur.activeId
          : fallback?.id;
      return {
        terminalsBySession: { ...state.terminalsBySession, [sessionId]: { list: terminals, activeId } },
      };
    }),
  addTerminal: (terminal) =>
    set((state) => {
      const cur = state.terminalsBySession[terminal.sessionId];
      const list = cur?.list ?? [];
      const exists = list.some((t) => t.id === terminal.id);
      const next = exists
        ? list.map((t) => (t.id === terminal.id ? terminal : t))
        : [...list, terminal];
      return {
        terminalsBySession: {
          ...state.terminalsBySession,
          // 新建的终端自动激活（对齐 VS Code）；已存在的仅更新信息，不抢焦点
          [terminal.sessionId]: { list: next, activeId: exists ? cur?.activeId : terminal.id },
        },
      };
    }),
  removeTerminal: (terminalId) =>
    set((state) => {
      let changed = false;
      const map = { ...state.terminalsBySession };
      for (const [sid, entry] of Object.entries(map)) {
        if (!entry) continue;
        const list = entry.list.filter((t) => t.id !== terminalId);
        if (list.length !== entry.list.length) {
          changed = true;
          const activeId =
            entry.activeId === terminalId ? list[0]?.id : entry.activeId;
          map[sid] = { list, activeId };
        }
      }
      return changed ? { terminalsBySession: map } : {};
    }),
  updateTerminal: (terminalId, patch) =>
    set((state) => {
      let changed = false;
      const map = { ...state.terminalsBySession };
      for (const [sid, entry] of Object.entries(map)) {
        if (!entry) continue;
        const idx = entry.list.findIndex((t) => t.id === terminalId);
        if (idx >= 0) {
          changed = true;
          const list = [...entry.list];
          list[idx] = { ...list[idx], ...patch };
          map[sid] = { ...entry, list };
        }
      }
      return changed ? { terminalsBySession: map } : {};
    }),
  setActiveTerminal: (sessionId, terminalId) =>
    set((state) => {
      const cur = state.terminalsBySession[sessionId] ?? { list: [] };
      return {
        terminalsBySession: { ...state.terminalsBySession, [sessionId]: { ...cur, activeId: terminalId } },
      };
    }),
  setTerminalPtyBackend: (info) => set({ terminalPtyBackend: info }),

  // --- Actions: 右侧面板展开态/宽度（内存态，不持久化） ---
  setRightPanelOpen: (sessionId, v) =>
    set((state) => ({
      rightPanelOpenBySession: { ...state.rightPanelOpenBySession, [sessionId]: v },
    })),
  showFilePreviewDialog: (path) => set({ filePreviewDialogPath: path }),
  hideFilePreviewDialog: () => set({ filePreviewDialogPath: null }),
  migrateRightPanelState: (fromSessionId, toSessionId) =>
    set((state) => {
      if (fromSessionId === toSessionId) return state;
      const fromOpen = state.rightPanelOpenBySession[fromSessionId] ?? false;
      const { [fromSessionId]: _omit, ...rest } = state.rightPanelOpenBySession;
      // 标签状态随对话转移（'' 空白页 → 新会话）
      const fromTabs = state.sidebarTabsBySession[fromSessionId];
      const { [fromSessionId]: _omitTabs, ...restTabs } = state.sidebarTabsBySession;
      const nextTabs = fromTabs ? { ...restTabs, [toSessionId]: fromTabs } : restTabs;
      persistSidebarTabs(nextTabs);
      return {
        rightPanelOpenBySession: { ...rest, [toSessionId]: fromOpen },
        sidebarTabsBySession: nextTabs,
      };
    }),

  // --- Actions: 持久化状态注入 ---
  hydratePersisted: (patch) =>
    set((state) => {
      const next: Partial<UIState> = {};
      if (typeof patch.workingDirectory === 'string' && patch.workingDirectory.length > 0) {
        next.workingDirectory = patch.workingDirectory;
      }
      if (typeof patch.currentWorkspaceId === 'string') {
        next.currentWorkspaceId = patch.currentWorkspaceId;
      }
      if (Array.isArray(patch.recentDirectories)) {
        const dirs = patch.recentDirectories.filter(
          (d): d is string => typeof d === 'string',
        ).slice(0, 5);
        next.recentDirectories = dirs;
        // 别名：仅保留仍在最近列表中的键（键为路径）
        if (patch.recentDirectoryAliases && typeof patch.recentDirectoryAliases === 'object') {
          const keep = new Set(dirs);
          const aliases: Record<string, string> = {};
          for (const [k, v] of Object.entries(patch.recentDirectoryAliases)) {
            if (keep.has(k) && typeof v === 'string' && v.trim()) aliases[k] = v;
          }
          next.recentDirectoryAliases = aliases;
        }
      }
      if (typeof patch.sendShortcut === 'string' && patch.sendShortcut.length > 0) {
        next.sendShortcut = patch.sendShortcut;
      }
      if (patch.followUpBehavior === 'queue' || patch.followUpBehavior === 'guide') {
        next.followUpBehavior = patch.followUpBehavior;
      }
      if (
        patch.stepDisplay === 'compact' ||
        patch.stepDisplay === 'standard' ||
        patch.stepDisplay === 'detailed' ||
        patch.stepDisplay === 'raw'
      ) {
        next.stepDisplay = patch.stepDisplay;
      }
      if (typeof patch.preventTabSleep === 'boolean') {
        next.preventTabSleep = patch.preventTabSleep;
      }
      if (typeof patch.accentColor === 'string' && patch.accentColor.length > 0) {
        next.accentColor = patch.accentColor;
      }
      if (patch.fontSize === 'small' || patch.fontSize === 'medium' || patch.fontSize === 'large') {
        next.fontSize = patch.fontSize;
      }
      if (patch.uiDensity === 'compact' || patch.uiDensity === 'standard' || patch.uiDensity === 'comfortable') {
        next.uiDensity = patch.uiDensity;
      }
      if (patch.cornerRadius === 'small' || patch.cornerRadius === 'standard' || patch.cornerRadius === 'large') {
        next.cornerRadius = patch.cornerRadius;
      }
      if (typeof patch.rightPanelRatio === 'number') {
        // 一律收敛到 [窄, 宽]：历史持久化值可能落在区间外（如早期开发态拖出的比例）
        next.rightPanelRatio = clampRightPanelRatio(patch.rightPanelRatio);
      }
      if (typeof patch.rightPanelCustom === 'boolean') {
        next.rightPanelCustom = patch.rightPanelCustom;
      }
      if (
        patch.permissionMode === 'ask' ||
        patch.permissionMode === 'auto' ||
        patch.permissionMode === 'skip'
      ) {
        next.permissionMode = patch.permissionMode;
      }
      // 右侧边栏标签页（会话级）：校验并注入按会话 map；无记录的会话运行时回退默认「开始」
      if (patch.sidebarTabsBySession && typeof patch.sidebarTabsBySession === 'object') {
        const clean: Record<string, SessionSidebarTabs> = {};
        for (const [k, v] of Object.entries(patch.sidebarTabsBySession)) {
          if (!k || !v || !Array.isArray(v.tabs) || v.tabs.length === 0) continue;
          const tabs = v.tabs as SidebarTab[];
          const activeId =
            typeof v.activeId === 'string' && tabs.some((t) => t.id === v.activeId)
              ? v.activeId
              : tabs[0].id;
          clean[k] = { tabs, activeId };
        }
        next.sidebarTabsBySession = clean;
      }
      if (isValidRenderSettings(patch.renderSettings)) {
        next.renderSettings = patch.renderSettings;
      }
      if (isValidAnimationSettings(patch.animationSettings)) {
        next.animationSettings = patch.animationSettings;
      }
      if (patch.messageQueues && typeof patch.messageQueues === 'object') {
        const queues: Record<string, QueuedMessage[]> = {};
        for (const [sid, list] of Object.entries(patch.messageQueues)) {
          if (!Array.isArray(list)) continue;
          const items = list.filter(
            (m): m is QueuedMessage =>
              !!m && typeof m.id === 'string' && typeof m.content === 'string',
          );
          // 合并语义：每会话至多一条（旧版多条目数据只保留首条，避免残留多条）
          if (items.length > 0) queues[sid] = [items[0]];
        }
        next.messageQueueBySession = queues;
      }
      if (patch.composerDrafts && typeof patch.composerDrafts === 'object') {
        next.composerDraftsBySession = sanitizeComposerDrafts(patch.composerDrafts);
      }
      return next;
    }),
}));
