// UI/TUI/src/view/runtime.ts
// MOSS 原生 TUI 运行时：直接对接 api/（HTTP/WS）与 view/ 视图投影。
// - 视图折叠由 view/projection.ts 完成（MOSS 事件 → ChatRow）；
// - 唯一实现在本模块，不再是多后端适配器，也不保留空能力桩。
import type { MossHttpClient } from '../api/http';
import type {
  MossAgentEvent,
  MossAppConfig,
  MossMessage,
  MossProvider,
  MossProvidersResponse,
  MossSessionHistory,
  MossSessionState,
  MossSessionSummary,
  MossWsInbound,
  MossWsOutbound,
} from '../api/protocol';
import type { MossWsClient } from '../api/ws';
import type { SpinnerMode } from '../components/spinner/spinner-mode';
import { t } from '../i18n';
import { setMinimalUiMode } from '../minimal-ui-mode';
import { readTuiPrefs, type TuiPrefs, writeTuiPrefs } from '../store/prefs';
import {
  applyPageMargin,
  DEFAULT_STATUS_BAR,
  normalizePageMargin,
  normalizeStatusBar,
} from '../tui-display-prefs';
import type { AgentCapabilities } from './contracts/channel-capabilities';
import type {
  CommandCompletion,
  FileCandidate,
  LocalCommand,
  RecapOutcome,
} from './contracts/channel-catalog';
import type {
  BrandSetting,
  JobGroupFoldMode,
  PageMarginSetting,
  ScrollGutterMode,
  SessionModeSpec,
  SplashFontSetting,
  StatusBarConfig,
  ToolBackground,
} from './contracts/channel-display';
import type {
  ChannelPanelData,
  PanelAgentBoardNote,
  PanelAgentBusMember,
  PanelAgentBusMessage,
  PanelAgentBusState,
  PanelContextFile,
  PanelContextFiles,
  PanelContextStats,
  PanelDirectoryEntry,
  PanelDirectoryListing,
  PanelFileChange,
  PanelFileHistoryEntry,
  PanelFileHistoryState,
  PanelFileText,
  PanelMentionCommand,
  PanelTerminalCreateOptions,
  PanelTerminalFrame,
  PanelTerminalInfo,
  PanelWorkspace,
} from './contracts/channel-panels';
import type {
  ForeignImportOutcome,
  ForeignSessionRow,
  ForeignSource,
  PreviewEntry,
  SessionSummary,
  TuiRewindMode,
} from './contracts/channel-session';
import type { OAuthProviderStatus, SettingsHost } from './contracts/channel-settings';
import type { TuiRuntime } from './contracts/channel-ui';
import type {
  AgentStatus,
  AgentViewDispatchResult,
  AgentViewRow,
  AttachedContext,
  BackgroundJobState,
  BackgroundResult,
  ChannelCapabilities,
  ChannelCostReport,
  ChannelGoal,
  ChannelRateLimit,
  ChannelSelection,
  ChannelSessionRef,
  ChatRow,
  CompactionStatus,
  ComposerImageRef,
  ComposerSubmission,
  ContextBreakdown,
  ContextOccupancy,
  EffortOption,
  ExecutionHost,
  ExternalCommandOutcome,
  JobControl,
  LlmModelInfo,
  LlmProviderInfo,
  LoadedContext,
  NotificationItem,
  PendingMessage,
  PermissionPresetSnapshot,
  PresetOption,
  RawTrajEvent,
  ResumeResult,
  SessionCostByModel,
  SkillInfo,
  StagedImageHandle,
  StagedImageInput,
  SubagentControl,
  SubagentCostEntry,
  SubagentState,
  TeamView,
  TimelineEditOutcome,
  TimelineEditRequest,
  TimelineView,
  TodoPanelItem,
  TokenUsage,
  TrajectoryLane,
  TrajectorySource,
  TranscriptImage,
  TurnOutcome,
  TurnUsageSummary,
} from './contracts/channel-view';
import type {
  TuiWorkspaceCommand,
  TuiWorkspaceCommandResult,
  TuiWorkspaceEntry,
  TuiWorkspaceTarget,
} from './contracts/channel-workspace';
import type {
  PermissionOutcome,
  PermissionRequestView,
  QuestionRequestView,
} from './contracts/events';
import {
  countHistoryTurns,
  MossLiveTranslator,
  stripInjectBlock,
  translateHistory,
} from './event-model';
import { createChannelProjection, type ProjectionState } from './projection';
import { MossTerminalStore } from './terminal-store';

/** 视图类型统一从端口再导出，组件只从 channel 取类型（与 MOSS 门面同形）。 */
export type {
  BackendChannelOption,
  BackendModeOption,
  ChannelCostReport,
  ChannelRateLimit,
  ChannelSessionRef,
  ChatRow,
  ChannelGoal,
  ComposerImageRef,
  ComposerSubmission,
  EffortOption,
  ExternalCommandOutcome,
  JobGroupRow,
  JobRow,
  LoadedContext,
  LoadedContextEntry,
  PermissionPresetOption,
  PermissionPresetSnapshot,
  PresetOption,
  SkillInfo,
  StagedImageHandle,
  SubagentRow,
  ToolCallView,
  ToolFileDiff,
  ToolPresentedFile,
  ToolResultView,
  ToolRow,
  TokenUsage,
  TodoPanelItem,
} from './contracts/channel-view';

/** MOSS 后端标识（UI 文案与状态行使用）。 */
const MOSS_BACKEND_ID = 'moss';
const MOSS_BACKEND_LABEL = 'MOSS';

/**
 * 空名册：`useSyncExternalStore` 要求 getSnapshot 返回稳定引用。
 * 每次 `return []` 都是新数组，React 会在 render 中判定「快照又变了」并
 * 反复 forceStoreRerender，最终触发 React #185（无限嵌套更新）。
 */
const EMPTY_AGENT_VIEW_ROWS: readonly AgentViewRow[] = Object.freeze([]);

/** 公开 Channel：TuiRuntime + TUI 侧附加能力。 */
interface Channel extends TuiRuntime {
  /** 释放本通道注册的资源（MOSS 侧主要是 WS 连接）。 */
  releaseContributions(): void;
  /** 通道启动（连接后端、载入会话）。 */
  start(): Promise<void>;
}

/** 通道构造参数。 */
interface MossChannelOptions {
  readonly http: MossHttpClient;
  readonly ws: MossWsClient;
  readonly sessionId?: string;
  readonly cwd?: string;
  /** 通道主动请求退出（`/exit`）。 */
  readonly requestExit?: () => void;
  /** 结构化提问面板的数据源（缺省 = 直接取消提问）。 */
  readonly questionStore?: QuestionStoreLike;
  /** 权限确认面板的数据源（缺省 = 直接拒绝）。 */
  readonly permissionStore?: PermissionStoreLike;
}

/** 提问面板最小接口（与 channel/questions 的 QuestionStore 同形）。 */
interface QuestionStoreLike {
  ask(
    request: QuestionRequestView,
    options?: { redact?: boolean },
  ): Promise<{ answers: readonly unknown[] }>;
}

/** 权限面板最小接口（与 channel/permissions 的 PermissionStore 同形）。 */
interface PermissionStoreLike {
  park(ask: {
    readonly sessionId: string;
    readonly request: PermissionRequestView;
    settle(
      outcome: 'allow-once' | 'allow-always' | 'rejected' | 'cancelled',
      decision?: unknown,
    ): void;
  }): void;
}

/** MOSS 后端 HTTP DTO 子集（仅列出 channel 读取的字段；不可信字段按 unknown 逐项校验）。 */
type MossTaskResponse = {
  readonly task?: { readonly id?: string; readonly title?: string };
};
type MossTaskDetailResponse = {
  readonly task?: { readonly title?: unknown };
};
type MossTaskListRow = {
  readonly id?: unknown;
  readonly title?: unknown;
};
type MossTaskListResponse = {
  readonly tasks?: readonly MossTaskListRow[];
};
type MossSessionListResponse = {
  readonly sessions?: readonly MossSessionSummary[];
};
type MossSessionStateSnapshot = {
  readonly running?: unknown;
  readonly runId?: unknown;
};
type MossStatsSnapshot = {
  readonly inputTokens?: number;
  readonly outputTokens?: number;
  readonly cachedTokens?: number;
};
type MossContextStatsSnapshot = {
  readonly usedTokensReal?: unknown;
  readonly windowTokens?: unknown;
  readonly avgHitRate?: unknown;
  readonly model?: { readonly name?: unknown; readonly id?: unknown } | null;
  readonly breakdown?: { readonly total?: unknown } | null;
  readonly compaction?: { readonly lastCompaction?: { readonly summary?: unknown } | null } | null;
  readonly lastUsage?: {
    readonly promptTokens?: unknown;
    readonly completionTokens?: unknown;
    readonly cachedTokens?: unknown;
  } | null;
};
type MossSessionContextResponse = {
  readonly files?: readonly unknown[];
  readonly totalTokens?: unknown;
  readonly maxTokens?: unknown;
};
type MossDirectoryListingResponse = {
  readonly path?: unknown;
  readonly root?: unknown;
  readonly parent?: unknown;
  readonly entries?: readonly unknown[];
  readonly truncated?: unknown;
  readonly sep?: unknown;
};
type MossFileTextResponse = {
  readonly text?: unknown;
  readonly truncated?: unknown;
};
type MossSkillRow = {
  readonly name?: unknown;
  readonly description?: unknown;
  readonly prompt?: unknown;
  readonly enabled?: unknown;
};
type MossSkillsResponse = {
  readonly skills?: readonly MossSkillRow[];
};
type MossCommandRow = {
  readonly name?: unknown;
  readonly description?: unknown;
  readonly prompt?: unknown;
  readonly enabled?: unknown;
  readonly argumentHint?: unknown;
};
type MossCommandsResponse = {
  readonly commands?: readonly MossCommandRow[];
};
type MossMcpServerRow = {
  readonly name?: unknown;
  readonly connected?: unknown;
  readonly enabled?: unknown;
  readonly toolCount?: unknown;
};
type MossMcpServersResponse = {
  readonly servers?: readonly MossMcpServerRow[];
};
type MossWorkspaceRow = {
  readonly id?: unknown;
  readonly name?: unknown;
  readonly title?: unknown;
  readonly description?: unknown;
  readonly path?: unknown;
  readonly installed?: unknown;
  readonly iconEmoji?: unknown;
};
type MossWorkspacesResponse = {
  readonly workspaces?: readonly MossWorkspaceRow[];
};
type MossAgentBusSnapshotResponse = {
  readonly members?: readonly unknown[];
  readonly messages?: readonly unknown[];
  readonly board?: { readonly rules?: readonly unknown[] };
};
type MossFileHistoryResponse = {
  readonly entries?: readonly unknown[];
  readonly files?: readonly unknown[];
};
type MossSubagentCancelResponse = {
  readonly ok?: unknown;
};
type MossFileSearchResponse = {
  readonly files?: readonly unknown[];
};
type MossTodosResponse = {
  readonly todos?: TodoPanelItem[];
};
type MossAskQuestionPayload = {
  readonly id?: unknown;
  readonly question?: unknown;
  readonly header?: unknown;
  readonly answerType?: unknown;
  readonly options?: {
    readonly label?: unknown;
    readonly value?: unknown;
    readonly description?: unknown;
  }[];
};

/** 本地命令表：第一阶段可用命令（MOSS 专属命令已移除）。 */
const LOCAL_COMMANDS: readonly LocalCommand[] = [
  { name: 'new', description: 'Start a new conversation' },
  { name: 'clear', description: 'Clear the conversation' },
  { name: 'resume', description: 'Continue a saved session' },
  { name: 'rename', description: 'Rename the current session' },
  { name: 'compact', description: 'Summarize earlier turns to free context space' },
  { name: 'export', description: 'Save the session as a Markdown file' },
  { name: 'copy', description: 'Copy an assistant reply to the clipboard' },
  { name: 'context', description: 'Show loaded context details' },
  { name: 'status', description: 'Show session status' },
  { name: 'cost', description: 'Show session token usage' },
  { name: 'settings', description: 'View and edit settings' },
  { name: 'theme', description: 'Switch the color theme' },
  { name: 'color', description: 'Set the current session accent color' },
  { name: 'lang', description: 'Switch the UI language (en / zh)' },
  { name: 'model', description: 'Show or switch the active model' },
  { name: 'effort', description: 'Adjust the reasoning effort' },
  { name: 'thinking', description: 'Toggle extended thinking display' },
  { name: 'tokens', description: 'Show session token usage' },
  { name: 'permission', description: 'Switch the permission mode' },
  { name: 'mcp', description: 'Show MCP status' },
  { name: 'skills', description: 'List available skills' },
  { name: 'hooks', description: 'Show hooks status' },
  { name: 'memory', description: 'Show memory status' },
  { name: 'rules', description: 'Show rules status' },
  { name: 'workspace', description: 'Switch or inspect workspaces' },
  { name: 'agents', description: 'Show subagents of this session' },
  { name: 'panel', description: 'Toggle the side panel' },
  { name: 'help', description: 'Show shortcuts and commands' },
  { name: 'exit', description: 'Exit MOSS' },
  { name: 'quit', description: 'Exit MOSS', tag: 'alias of /exit' },
];

/** MOSS 后端通道能力。 */
const MOSS_CAPABILITIES: ChannelCapabilities = {
  backendId: MOSS_BACKEND_ID,
  backendLabel: MOSS_BACKEND_LABEL,
  commands: LOCAL_COMMANDS.map((command) => command.name),
  retractPending: false,
  permissions: true,
  models: true,
  modelRoutes: 'providers',
  effort: false,
  modes: false,
  compact: true,
  init: false,
  rewind: true,
  fork: false,
  resume: true,
  subagents: true,
  tasks: true,
  mcp: true,
  context: true,
  login: false,
  sideQuery: false,
  rename: true,
  color: true,
  channels: false,
  goals: false,
};

/** 当前 agent 组合能力（MOSS 常驻能力集）。 */
const MOSS_AGENT_CAPABILITIES: AgentCapabilities = {
  compact: { route: 'local' },
  plan: { route: 'none', reasonKey: 'capability-reason-no-plan-command' },
  compaction: true,
  pruner: true,
  questionTool: true,
  skills: true,
};

function toTitle(value: string | undefined, fallback: string): string {
  const text = (value ?? '').trim();
  return text === '' ? fallback : text;
}

/** 创建 MOSS Channel。 */
export function createTuiRuntime(options: MossChannelOptions): MossChannel {
  return new MossChannel(options);
}

/** 会话 cwd 是否与给定路径一致（大小写不敏感的文件系统归一化）。 */
export function sessionCwdMatches(a: string, b: string): boolean {
  const normalize = (value: string): string =>
    value.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
  return normalize(a) === normalize(b);
}

class MossChannel implements Channel {
  // ── TuiRuntime 数据位 ───────────────────────────────────────────────
  version: number = 0;
  ready: boolean = false;
  startupFailure: string | undefined;
  rows: ChatRow[] = [];
  selection: ChannelSelection | undefined;
  status: AgentStatus | 'starting' | 'disposed' = 'starting';
  sessionTitle: string = 'MOSS';
  sessionColor: string = '';
  agentId: string = '';
  sessionId: string = '';
  agentBindingGeneration: number = 0;
  sessionRef: ChannelSessionRef = { backendId: MOSS_BACKEND_ID, sessionId: '' };
  backendCapabilities: ChannelCapabilities = MOSS_CAPABILITIES;
  costReport: ChannelCostReport | undefined;
  rateLimit: ChannelRateLimit | undefined;
  olderHistory: boolean = false;
  autoRecapOnOpen: boolean = false;
  settingsNamespace: string = 'moss-tui';
  model: string = '';
  modelDisplay: string | undefined;
  provider: string = '';
  configuredProvider: string | undefined;
  configuredModel: string | undefined;
  configuredPreset: string | undefined;
  configuredActivityFrames: string | undefined;
  configuredLang: string | undefined;
  tokens: TokenUsage = {
    input: 0,
    output: 0,
    cacheRead: 0,
    cacheWrite: 0,
    peak: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    idle: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  };
  mainCost: SessionCostByModel = {};
  subagentCost: SubagentCostEntry[] = [];
  cwd: string = '';
  displayCwd: string = '';
  workingDirectory: string | undefined;
  gitBranch: string | undefined;
  working: boolean = false;
  compaction: CompactionStatus | undefined;
  cancelPending: boolean = false;
  spinnerMode: SpinnerMode = 'responding';
  responseChars: number = 0;
  activeToolCount: number = 0;
  turnStart: number = 0;
  lastUserText: string = '';
  notifications: NotificationItem[] = [];
  contextWindow: number | undefined;
  reasoningEffort: string | undefined;
  effortLevels: readonly string[] | undefined;
  lastUsage:
    | { input: number; output: number; cacheRead: number; cacheWrite: number; at: number }
    | undefined;
  turnUsage: TurnUsageSummary | undefined;
  turnOutcome: TurnOutcome | undefined;
  liveTurnEnds: number = 0;
  contextOccupancy: ContextOccupancy | undefined;
  contextBreakdown: ContextBreakdown | undefined;
  team: TeamView | undefined;
  timeline: TimelineView | undefined;
  executionHost: ExecutionHost | undefined;
  tps: number | undefined;
  tpsSamples: readonly { tps: number; at: number }[] = [];
  activityFrames: string | undefined;
  diffLayout: 'auto' | 'split' | 'unified' = 'auto';
  thinkingFold: 'preview' | 'full' = 'preview';
  jobGroupFold: JobGroupFoldMode = 'auto';
  toolBackground: ToolBackground = 'subtle';
  scrollGutter: ScrollGutterMode = 'timeline';
  pageMargin: PageMarginSetting = 'normal';
  foldTerminalCommand: boolean = true;
  turnUsageRow: boolean = false;
  promptSessionLabel: boolean = false;
  expandEditor: boolean = true;
  smoothStreaming: boolean = true;
  statusBar: Readonly<StatusBarConfig> = DEFAULT_STATUS_BAR;
  splashFont: SplashFontSetting = 'daily';
  brand: BrandSetting = 'auto';
  minimalUi: boolean = false;
  minimal: boolean = false;
  activityEnabled: boolean = true;
  contextBarEnabled: boolean = true;
  goal: ChannelGoal | undefined;
  todos: TodoPanelItem[] = [];
  loadedContext: LoadedContext | undefined;
  pending: PendingMessage[] = [];
  commandList: readonly LocalCommand[] = LOCAL_COMMANDS;
  contextSegments: {
    system: number;
    prompt: number;
    assistant: number;
    thinking: number;
    tools: number;
  } = { system: 0, prompt: 0, assistant: 0, thinking: 0, tools: 0 };
  subagents: SubagentState[] = [];
  subagentControl: SubagentControl = {
    interrupt: () => false,
  };
  backgroundJobs: BackgroundJobState[] = [];
  jobControl: JobControl = { kill: () => false };
  attachedContexts: AttachedContext[] = [];
  mode: SessionModeSpec = { id: 'default' };
  modeIndex: number = 0;
  agentPreset: string | undefined;
  // ── 内部状态 ───────────────────────────────────────────────────────
  options: MossChannelOptions;
  prefs: TuiPrefs;
  listeners = new Set<() => void>();
  projection: ReturnType<typeof createChannelProjection>;
  translator = new MossLiveTranslator();
  projectState: ProjectionState;
  notificationsMutable: NotificationItem[] = [];
  todosMutable: TodoPanelItem[] = [];
  tpsSamplesMutable: { tps: number; at: number }[] = [];
  /**
   * 本地解码速率窗口。MOSS 的事件流不带 turn/step 生命周期，投影层的
   * `state.tps` 只在 `step.start` 建窗口，因此对 MOSS 恒为 undefined——
   * 状态栏的 tps 字段会永远是空的。这里用同一条"响应字符数"自己算一份，
   * 口径与 spinner 的 `↓ 字符数/4 tokens` 一致。
   */
  tpsWindow: { startedAt: number; chars: number } | undefined;
  pendingMutable: PendingMessage[] = [];
  attachedContextsMutable: AttachedContext[] = [];
  subagentsMutable: SubagentState[] = [];
  backgroundJobsMutable: BackgroundJobState[] = [];
  traceMutable: RawTrajEvent[] = [];
  cachedSessionsMutable: SessionSummary[] = [];
  // ── 右侧栏 WebUI 对齐面板数据 ─────────────────────────────────────
  panelData: ChannelPanelData;
  contextStatsSnapshot: PanelContextStats | undefined;
  contextFilesSnapshot: PanelContextFiles | undefined;
  terminalsStore = new MossTerminalStore();
  agentBusState: PanelAgentBusState = { members: [], messages: [], boardRules: [] };
  fileHistoryState: PanelFileHistoryState = { entries: [], files: [] };
  mentionCommands: PanelMentionCommand[] = [];
  workspaces: PanelWorkspace[] = [];
  currentWorkspaceId = 'general';
  fileChangeTick = 0;
  stagedImages = /* @__PURE__ */ new Map<string, TranscriptImage>();
  stagedCounters = /* @__PURE__ */ new Map<string, number>();
  noticeTimers = /* @__PURE__ */ new Map<number, ReturnType<typeof setTimeout>>();
  skillsCache: SkillInfo[] = [];
  providersCache: readonly MossProvider[] = [];
  currentRoute: { providerId: string; modelId: string } | undefined;
  /**
   * Row id 计数器（投影与本地行共用）。
   *
   * 必须是真计数器：MessageList 的虚拟化用 `row.id` 索引高度缓存、已挂载
   * 节点、paintedOnce 与展开态集合；id 重复会让所有行共用同一份高度，
   * 挂载窗口在估计值/实测值之间来回翻，顶部出现整块空带（文字缺行）。
   * 单调递增、不随 `/clear` 归零，避免旧高度被复用。
   */
  rowIds = { value: 1 };
  seq = 0;
  lastEmittedAt = 0;
  streamTimer: ReturnType<typeof setTimeout> | undefined;
  disposed = false;
  constructor(options: MossChannelOptions) {
    this.options = options;
    this.prefs = readTuiPrefs();
    this.sessionId = options.sessionId ?? '';
    this.cwd = options.cwd ?? process.cwd();
    this.displayCwd = this.cwd;
    this.applyPrefs(this.prefs);
    this.projectState = {
      rows: this.rows,
      tpsSamples: this.tpsSamplesMutable,
      todos: this.todosMutable,
      thinkingFold: this.thinkingFold,
      activeToolCount: 0,
      spinnerMode: this.spinnerMode,
      goal: void 0,
      contextSegments: this.contextSegments,
      tokens: this.tokens,
      mainCost: this.mainCost,
      model: '',
      lastUsage: void 0,
      turnUsage: void 0,
      turnOutcome: void 0,
      lastUserText: '',
      responseChars: 0,
      tps: void 0,
      cancelPending: false,
      working: false,
      compaction: void 0,
      turnStart: 0,
      contextWindow: void 0,
      reasoningEffort: void 0,
      sessionTitle: 'MOSS',
      agentPreset: void 0,
      sessionColor: '',
      costReport: void 0,
      workingDirectory: void 0,
    };
    this.projection = createChannelProjection(this.projectState, {
      rowIds: this.rowIds,
      notify: (text, opts) => this.notify(text, opts),
      jobs: { onOutputSeen: () => {}, onStarted: () => {} },
      resetContextWarning: () => {},
      checkContextWarning: () => {},
      inputConvergence: { cancelInFlight: false },
      selectionAttached: () => void 0,
    });
    this.projection.reset();
    const channel = this;
    this.panelData = {
      get contextStats() {
        return channel.contextStatsSnapshot;
      },
      get contextFiles() {
        return channel.contextFilesSnapshot;
      },
      refreshContext: () => this.refreshPanelContext(),
      listDirectory: (path) => this.listDirectory(path),
      readFileText: (path, maxChars) => this.readFileText(path, maxChars),
      get terminals() {
        return channel.terminalsStore.list();
      },
      subscribeTerminal: (listener) => this.terminalsStore.subscribe(listener),
      terminalVersion: () => this.terminalsStore.getVersion(),
      refreshTerminals: () => this.refreshTerminals(),
      createTerminal: (options) => this.createTerminal(options),
      subscribeTerminalOutput: (id, cols, rows) => this.subscribeTerminalOutput(id, cols, rows),
      writeTerminal: (id, data) => this.writeTerminal(id, data),
      resizeTerminal: (id, cols, rows) => this.resizeTerminal(id, cols, rows),
      closeTerminal: (id) => this.closeTerminal(id),
      terminalFrame: (id) => this.terminalFrame(id),
      get agentBus() {
        return channel.agentBusState;
      },
      refreshAgentBus: () => this.refreshAgentBus(),
      cancelSubagent: (sessionId) => this.cancelSubagent(sessionId),
      get fileHistory() {
        return channel.fileHistoryState;
      },
      refreshFileHistory: () => this.refreshFileHistory(),
      get mentionCommands() {
        return channel.mentionCommands;
      },
      get workspaces() {
        return channel.workspaces;
      },
      get currentWorkspaceId() {
        return channel.currentWorkspaceId;
      },
      setCurrentWorkspace: (id) => this.setCurrentWorkspace(id),
      get fileChangeTick() {
        return channel.fileChangeTick;
      },
    };
  }
  // ── 生命周期 ───────────────────────────────────────────────────────
  async start() {
    this.options.ws.connect();
    try {
      // 启动阶段先等实时通道真正 OPEN（总预算 30s，分段重试）：
      // 后端冷启动 / deferred 模块初始化期间事件循环可能短暂繁忙，单次 10s 超时会误判离线。
      const deadline = Date.now() + 30_000;
      let wsOpen = false;
      while (Date.now() < deadline) {
        this.options.ws.connect();
        const remaining = deadline - Date.now();
        wsOpen = await this.options.ws.waitUntilOpen(Math.min(3_000, Math.max(500, remaining)));
        if (wsOpen) break;
      }
      if (!wsOpen) throw new Error(t('runtime-ws-connect-timeout'));
      await this.refreshProviders();
      await this.refreshMcpStatus();
      void this.refreshMentionData();
      if (this.sessionId !== '') {
        await this.resumeTo(this.sessionId);
      } else {
        this.status = 'idle';
        this.ready = true;
        this.emit();
      }
      void this.refreshUsage();
    } catch (error) {
      this.startupFailure = error instanceof Error ? error.message : String(error);
      this.status = 'idle';
      this.ready = true;
      this.emit();
      this.notify(this.startupFailure, { color: 'error' });
    }
  }

  /**
   * 实时通道就绪/重连回调（entry 在每次 WS open 时调用）：
   * 清除启动失败标记（ShellHeader 的「离线」红叉），并刷新会话状态与模型/技能元数据。
   */
  handleTransportReconnect(): void {
    const hadFailure = this.startupFailure !== undefined;
    this.startupFailure = undefined;
    if (!this.ready) return;
    void this.refreshProviders();
    void this.refreshMcpStatus();
    if (this.sessionId !== '') void this.refreshState();
    if (hadFailure) this.emit();
  }
  releaseContributions() {
    if (this.disposed) return;
    this.disposed = true;
    this.options.ws.close();
    this.terminalsStore.dispose();
    for (const timer of this.noticeTimers.values()) clearTimeout(timer);
    this.noticeTimers.clear();
  }
  /** 处理一条入站 WS 消息（由入口转交）。 */
  handleInbound(message: MossWsInbound) {
    const sessionId = message.sessionId ?? this.sessionId;
    if (sessionId !== '' && this.sessionId !== '' && sessionId !== this.sessionId) return;
    switch (message.type) {
      case 'session.subscribed': {
        const snapshot4 = message.payload ?? {};
        this.applySessionState(snapshot4);
        return;
      }
      case 'task.updated': {
        const payload = message.payload ?? {};
        const taskRecord =
          payload.task !== null && typeof payload.task === 'object'
            ? (payload.task as Record<string, unknown>)
            : undefined;
        const taskId =
          typeof payload.taskId === 'string'
            ? payload.taskId
            : typeof taskRecord?.id === 'string'
              ? taskRecord.id
              : '';
        // task.updated 广播到所有连接：只处理本会话的任务，否则别的会话的运行态
        // 会误改本会话的 working/status 与标题；欢迎页（无会话）也不该被任何任务污染。
        if (taskId !== '' && taskId !== this.sessionId) return;
        const running = payload.running === true;
        const payloadRunId =
          typeof payload.runId === 'string' && payload.runId !== '' ? payload.runId : undefined;
        if (!running) {
          // 旧 run 的迟到停止广播不得熄灭本轮新 run（与 WebUI runId 守卫同口径）。
          if (
            payloadRunId !== undefined &&
            this.currentRunId !== undefined &&
            payloadRunId !== this.currentRunId
          ) {
            return;
          }
          this.authoritativeIdle = true;
          this.working = false;
          this.status = 'idle';
          this.cancelPending = false;
          this.projectState.cancelPending = false;
          this.currentRunId = void 0;
        } else {
          if (payloadRunId !== undefined) this.currentRunId = payloadRunId;
          this.ensureProjectionTurn();
          this.working = true;
          this.status = 'running';
        }
        const taskTitle = typeof taskRecord?.title === 'string' ? taskRecord.title.trim() : '';
        if (taskTitle !== '') {
          this.setSessionTitle(taskTitle);
          this.updateCachedSessionTitle(taskId !== '' ? taskId : this.sessionId, taskTitle);
        }
        this.emit();
        return;
      }
      case 'task.done':
      case 'task.aborted': {
        const payload = message.payload ?? {};
        const finalText = typeof payload.finalText === 'string' ? payload.finalText : '';
        const nextRunId =
          typeof payload.nextRunId === 'string' && payload.nextRunId !== ''
            ? payload.nextRunId
            : undefined;
        // 引擎自己的 done 事件通常已先行收尾；只有投影仍处于运行态时才补发 turn.end，
        // 避免正常完成时重复 turn.end（重复摘要 / 中断行）。
        if (this.translator.isTurnActive() || this.projectState.working) {
          this.applyLive({
            type: 'done',
            finishReason:
              message.type === 'task.aborted' ? 'aborted' : String(payload.finishReason ?? 'stop'),
          });
        }
        if (finalText !== '') this.lastUserText = this.lastUserText;
        if (nextRunId !== undefined) {
          // 引导续跑：后端在旧 run 收尾同刻挂起新 run，且不会重新广播 running:true。
          const start = this.translator.beginTurn();
          this.projection.apply([start], { replay: false, wake: 'sync' });
          this.authoritativeIdle = false;
          this.currentRunId = nextRunId;
          this.syncFromProjection();
          this.emit();
          return;
        }
        this.authoritativeIdle = false;
        this.working = false;
        this.status = 'idle';
        this.cancelPending = false;
        this.projectState.cancelPending = false;
        this.currentRunId = void 0;
        this.flushDecode(200);
        this.tpsWindow = void 0;
        this.emit();
        void this.refreshUsage();
        return;
      }
      case 'user-message':
      case 'assistant-text':
      case 'assistant-thinking':
      case 'assistant-thinking-translation':
      case 'tool-call-start':
      case 'tool-call-delta':
      case 'tool-call-executing':
      case 'tool-call-end':
      case 'ask':
      case 'ask-timeout':
      case 'confirm-required':
      case 'confirm-cancel':
      case 'run-phase':
      case 'done':
      case 'error': {
        const payload = message.payload ?? {};
        const event = { ...payload, type: payload.type ?? message.type } as MossAgentEvent;
        if (event.type === 'done' && typeof event.finishReason !== 'string')
          event.finishReason = 'stop';
        if (event.type === 'ask') void this.promptQuestion(event);
        if (event.type === 'confirm-required') this.promptPermission(event);
        if (event.type === 'confirm-required' || event.type === 'ask') {
          // 外部/重连的 ask/confirm 也先确保投影进入运行态（否则会被旧投影覆盖）。
          this.ensureProjectionTurn();
        }
        if (
          event.type !== 'done' &&
          event.type !== 'error' &&
          event.type !== 'user-message' &&
          !this.translator.isTurnActive()
        ) {
          // 外部 run / 重连 / 会话恢复后的流式事件：翻译器必须先有本轮 turn，
          // 否则沿用历史编号（或 0）并命中历史 assistant 行。
          this.ensureProjectionTurn();
        }
        this.applyLive(event);
        if (event.type === 'confirm-required' || event.type === 'ask') {
          this.working = true;
          this.status = 'running';
          this.emit();
        }
        if (event.type === 'done' || event.type === 'error') {
          this.authoritativeIdle = false;
          this.currentRunId = void 0;
          this.cancelPending = false;
          this.projectState.cancelPending = false;
          this.working = false;
          this.status = 'idle';
          this.emit();
        }
        if (event.type === 'assistant-text') this.noteDecode(event);
        return;
      }
      case 'stats-updated': {
        const payload = message.payload ?? {};
        const stats = payload.stats;
        if (stats !== void 0) this.applyStats(stats as MossStatsSnapshot);
        return;
      }
      case 'context-stats-updated': {
        this.applyContextStats((message.payload ?? {}) as MossContextStatsSnapshot);
        return;
      }
      case 'tool.ask.accepted':
      case 'tool.confirm.accepted': {
        this.emit();
        return;
      }
      case 'terminal.list': {
        const payload = message.payload ?? {};
        const rows: readonly unknown[] = Array.isArray(payload.terminals) ? payload.terminals : [];
        this.terminalsStore.setList(
          rows
            .map((item) => this.toTerminalInfo(item))
            .filter((item): item is PanelTerminalInfo => item !== undefined),
        );
        return;
      }
      case 'terminal.created': {
        const payload = message.payload ?? {};
        const info = this.toTerminalInfo(payload.terminal);
        if (info !== undefined) this.terminalsStore.upsert(info);
        return;
      }
      case 'terminal.snapshot': {
        const payload = message.payload ?? {};
        if (typeof payload.terminalId === 'string' && typeof payload.data === 'string') {
          this.terminalsStore.applySnapshot(payload.terminalId, payload.data);
        }
        return;
      }
      case 'terminal.data': {
        const payload = message.payload ?? {};
        if (typeof payload.terminalId === 'string' && typeof payload.data === 'string') {
          this.terminalsStore.append(payload.terminalId, payload.data);
        }
        return;
      }
      case 'terminal.closed': {
        const payload = message.payload ?? {};
        if (typeof payload.terminalId === 'string') this.terminalsStore.remove(payload.terminalId);
        return;
      }
      case 'terminal.exit': {
        const payload = message.payload ?? {};
        const id = typeof payload.terminalId === 'string' ? payload.terminalId : '';
        const existing = this.terminalsStore.list().find((item) => item.id === id);
        if (existing !== undefined) {
          this.terminalsStore.upsert({
            ...existing,
            running: false,
            exitCode: typeof payload.exitCode === 'number' ? payload.exitCode : existing.exitCode,
          });
        }
        return;
      }
      case 'agent-bus.event': {
        this.applyAgentBusEvent(message.payload ?? {});
        return;
      }
      case 'context-updated': {
        const payload = message.payload ?? {};
        if (Array.isArray(payload.files)) {
          const files: readonly unknown[] = payload.files;
          this.contextFilesSnapshot = {
            files: files.map((item) => this.toContextFile(item)),
            totalTokens: typeof payload.totalTokens === 'number' ? payload.totalTokens : 0,
            maxTokens: typeof payload.maxTokens === 'number' ? payload.maxTokens : 0,
          };
          this.emit();
        }
        return;
      }
      case 'compaction-completed': {
        const payload = message.payload ?? {};
        const compaction =
          payload.compaction !== null && typeof payload.compaction === 'object'
            ? (payload.compaction as Record<string, unknown>)
            : undefined;
        const summary = typeof compaction?.summary === 'string' ? compaction.summary : '';
        if (summary !== '') {
          this.contextStatsSnapshot = { ...(this.contextStatsSnapshot ?? {}), summary };
          this.emit();
        }
        void this.refreshPanelContext();
        return;
      }
      case 'file-created':
      case 'file-edited':
      case 'file-deleted':
      case 'file-moved':
      case 'terminal-changed': {
        this.fileChangeTick++;
        this.emit();
        return;
      }
      case 'config.changed':
      case 'resources.changed':
        void this.refreshProviders();
        void this.refreshMentionData();
        return;
      default:
        return;
    }
  }
  currentRunId: string | undefined;
  /** 已收到权威空闲信号（task.updated/snapshot running:false）：在下一次明确的运行开始信号前抑制 working，防止迟到事件/旧投影重新点亮指示器。 */
  authoritativeIdle = false;
  mcpLines: string[] = [];
  /**
   * 确保共享投影已进入本轮运行态：本地提交、外部 run、重连快照 running=true 都经此
   * 应用 turn.start（working、turnStart、spinnerMode、turnLedger 由投影统一维护）。
   * @param time - turn.start 的时间戳；缺省为当前时间。
   */
  ensureProjectionTurn(time = Date.now()) {
    if (this.authoritativeIdle && this.translator.isTurnActive()) this.translator.abortTurn();
    if (!this.translator.isTurnActive()) {
      const start = this.translator.beginTurn(time);
      this.projection.apply([start], { replay: false, wake: 'sync' });
    }
    this.authoritativeIdle = false;
    this.syncFromProjection();
  }
  applyLive(event: MossAgentEvent) {
    const translated = this.translator.translate(event);
    if (translated.events.length === 0) return;
    this.projection.apply(translated.events, { replay: false, wake: translated.wake });
    this.traceMutable.push({ type: event.type, seq: this.seq++, time: Date.now(), data: event });
    this.syncFromProjection();
    if (translated.wake === 'frame') this.emitStream();
    else this.emit();
  }
  /**
   * 记一次流式正文增量，更新本地解码速率（状态栏的 `N tps`）。
   * 只统计 `assistant-text`：思考与工具参数的字符不代表解码速度。
   * 500ms 以内的窗口样本太短、抖动大，等窗口稳一点再报。
   * @param event - 一条 assistant-text 事件（形状不可信，逐字段校验）。
   */
  noteDecode(event: MossAgentEvent) {
    const text = event.text;
    if (typeof text !== 'string' || text === '') return;
    this.tpsWindow ??= { startedAt: Date.now(), chars: 0 };
    this.tpsWindow.chars += text.length;
    this.flushDecode(500);
  }
  /**
   * 用当前窗口给出一次速率读数；窗口短于 `minElapsedMs` 就直接跳过
   * （样本太短，抖动大）。
   * @param minElapsedMs - 允许出读数的最小窗口时长。
   */
  flushDecode(minElapsedMs: number) {
    const window2 = this.tpsWindow;
    if (window2 === void 0 || window2.chars === 0) return;
    const elapsedMs = Date.now() - window2.startedAt;
    if (elapsedMs < minElapsedMs) return;
    this.tps = window2.chars / 4 / (elapsedMs / 1e3);
  }
  applyStats(stats: MossStatsSnapshot) {
    const input = stats.inputTokens ?? 0;
    const output = stats.outputTokens ?? 0;
    const cached = stats.cachedTokens ?? 0;
    this.tokens = {
      input,
      output,
      cacheRead: cached,
      cacheWrite: 0,
      peak: { input, output, cacheRead: cached, cacheWrite: 0 },
      idle: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
    };
    this.lastUsage = { input, output, cacheRead: cached, cacheWrite: 0, at: Date.now() };
    this.emit();
  }
  syncFromProjection() {
    const state4 = this.projectState;
    this.rows = state4.rows;
    this.tokens = state4.tokens;
    this.lastUsage = state4.lastUsage;
    this.turnUsage = state4.turnUsage;
    this.turnOutcome = state4.turnOutcome;
    this.lastUserText = state4.lastUserText;
    this.responseChars = state4.responseChars;
    this.activeToolCount = state4.activeToolCount;
    if (state4.tps !== void 0) this.tps = state4.tps;
    this.tpsSamples = state4.tpsSamples;
    this.todos = state4.todos;
    this.contextSegments = state4.contextSegments;
    this.cancelPending = state4.cancelPending;
    this.working = !this.authoritativeIdle && state4.working;
    this.spinnerMode = state4.spinnerMode;
    this.compaction = state4.compaction;
    this.turnStart = state4.turnStart;
    this.contextWindow = state4.contextWindow;
    this.reasoningEffort = state4.reasoningEffort;
    this.sessionTitle = state4.sessionTitle;
    this.sessionColor = state4.sessionColor;
    this.agentPreset = state4.agentPreset;
    this.costReport = state4.costReport;
    this.workingDirectory = state4.workingDirectory;
    this.status = this.working ? 'running' : 'idle';
  }
  applySessionState(snapshot4: MossSessionStateSnapshot | undefined) {
    if (snapshot4 === void 0) return;
    // 本地刚发起的 run，若快照还是启动前的旧 running:false，不得熄灭本次运行；
    // 本地 run 的终态由 done/error/task.done/task.aborted/task.updated 收敛。
    if (this.currentRunId !== void 0 && snapshot4.running !== true) return;
    if (snapshot4.running === true) {
      if (typeof snapshot4.runId === 'string') this.currentRunId = snapshot4.runId;
      this.ensureProjectionTurn();
      this.working = true;
      this.status = 'running';
      this.emit();
      return;
    }
    this.authoritativeIdle = true;
    this.working = false;
    this.status = 'idle';
    this.cancelPending = false;
    this.projectState.cancelPending = false;
    this.currentRunId = void 0;
    this.emit();
  }
  applyPrefs(prefs: TuiPrefs) {
    if (prefs.lang !== void 0) {
    }
    if (prefs.activityFrames !== void 0) this.activityFrames = prefs.activityFrames;
    if (prefs.splashFont !== void 0) this.splashFont = prefs.splashFont as SplashFontSetting;
    if (prefs.minimalUi !== void 0) {
      this.minimalUi = prefs.minimalUi;
      setMinimalUiMode(prefs.minimalUi);
    }
    if (prefs.thinkingFold === 'full' || prefs.thinkingFold === 'preview')
      this.thinkingFold = prefs.thinkingFold;
    if (
      prefs.diffLayout === 'auto' ||
      prefs.diffLayout === 'split' ||
      prefs.diffLayout === 'unified'
    ) {
      this.diffLayout = prefs.diffLayout;
    }
    if (
      prefs.scrollGutter === 'timeline' ||
      prefs.scrollGutter === 'scrollbar' ||
      prefs.scrollGutter === 'none'
    ) {
      this.scrollGutter = prefs.scrollGutter === 'none' ? 'hidden' : prefs.scrollGutter;
    }
    if (prefs.pageMargin !== void 0) {
      this.pageMargin = normalizePageMargin(prefs.pageMargin);
      applyPageMargin(this.pageMargin);
    }
    if (prefs.statusBar !== void 0) {
      this.statusBar = normalizeStatusBar(prefs.statusBar);
    }
    this.minimal = this.minimalUi;
  }
  // ── 订阅与通知 ─────────────────────────────────────────────────────
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  emit() {
    this.version++;
    for (const listener of this.listeners) listener();
  }
  /** 高频流式：同步递增版本，监听者最多每 16ms 触发一次。 */
  emitStream() {
    this.version++;
    const now = Date.now();
    if (now - this.lastEmittedAt < 16) {
      if (this.streamTimer !== void 0) return;
      this.streamTimer = setTimeout(() => {
        this.streamTimer = void 0;
        this.lastEmittedAt = Date.now();
        for (const listener of this.listeners) listener();
      }, 16);
      this.streamTimer.unref?.();
      return;
    }
    this.lastEmittedAt = now;
    for (const listener of this.listeners) listener();
  }
  notify(
    text: string,
    options: { color?: NotificationItem['color']; timeoutMs?: number } | undefined,
  ) {
    const timeoutMs = options?.timeoutMs ?? 5e3;
    const item = {
      id: this.nextNoticeId++,
      text,
      color: options?.color,
      timeoutMs,
    };
    this.notificationsMutable.push(item);
    this.notifications = this.notificationsMutable.slice(-5);
    const timer = setTimeout(() => {
      this.dismissNotification(item.id);
    }, timeoutMs);
    timer.unref?.();
    this.noticeTimers.set(item.id, timer);
    this.emit();
    return () => this.dismissNotification(item.id);
  }
  nextNoticeId = 1;
  dismissNotification(id: number) {
    const index = this.notificationsMutable.findIndex((item) => item.id === id);
    if (index < 0) return;
    this.notificationsMutable.splice(index, 1);
    this.notifications = [...this.notificationsMutable];
    const timer = this.noticeTimers.get(id);
    if (timer !== void 0) {
      clearTimeout(timer);
      this.noticeTimers.delete(id);
    }
    this.emit();
  }
  // ── 人工在环：提问与权限确认 ───────────────────────────────────────
  async promptQuestion(event: MossAgentEvent) {
    const requestId = String(event.toolCallId ?? '');
    const raw: readonly MossAskQuestionPayload[] = Array.isArray(event.questions)
      ? event.questions
      : [];
    const questions = raw.map((item, index) => {
      const options = Array.isArray(item.options)
        ? item.options.map((option) => ({
            label: String(option.label ?? option.value ?? ''),
            ...(typeof option.description === 'string' ? { description: option.description } : {}),
          }))
        : [];
      return {
        id: String(item.id ?? index),
        question: String(item.question ?? ''),
        ...(typeof item.header === 'string' ? { header: item.header } : {}),
        options,
        ...(item.answerType === 'multi' ? { multiSelect: true } : {}),
      };
    });
    const store = this.options.questionStore;
    if (store === void 0) {
      this.answerAsk(requestId, 'cancel');
      return;
    }
    try {
      const answer = await store.ask({ requestId, questions });
      const answers = (answer.answers ?? []).map((item) => ({
        ...(item as Record<string, unknown>),
      }));
      this.answerAsk(requestId, 'accept', answers.length > 0 ? answers : [{}]);
    } catch {
      this.answerAsk(requestId, 'cancel');
    }
  }
  promptPermission(event: MossAgentEvent) {
    const requestId = String(event.toolCallId ?? '');
    const request: PermissionRequestView = {
      requestId,
      callId: requestId,
      toolName: String(event.toolName ?? ''),
      ...(typeof event.question === 'string' ? { title: event.question } : {}),
      ...(typeof event.ruleSuggestion === 'string' ? { description: event.ruleSuggestion } : {}),
      options: [
        { id: 'allow-once', kind: 'allow-once' },
        { id: 'allow-always', kind: 'allow-always' },
        { id: 'reject', kind: 'reject' },
      ],
    };
    const store = this.options.permissionStore;
    if (store === void 0) {
      this.answerConfirm(requestId, false);
      return;
    }
    store.park({
      sessionId: this.sessionId,
      request,
      settle: (outcome: PermissionOutcome) => {
        if (outcome === 'cancelled') {
          this.answerConfirm(requestId, false);
          return;
        }
        this.answerConfirm(
          requestId,
          outcome !== 'rejected',
          outcome === 'allow-always' ? 'session' : void 0,
        );
      },
    });
  }
  // ── 发送与中断 ─────────────────────────────────────────────────────
  submit(text: string, images: readonly ComposerImageRef[] | undefined = void 0) {
    void this.submitAsync(text, images);
  }
  async submitAsync(text: string, images: readonly ComposerImageRef[] | undefined) {
    const trimmed = text.trim();
    if (trimmed === '') return;
    if (!this.ready) {
      this.notify('\u4F1A\u8BDD\u5C1A\u672A\u5C31\u7EEA', { color: 'warning' });
      return;
    }
    if (this.sessionId === '') {
      this.lastUserText = trimmed;
      await this.createSession();
      if (this.sessionId === '') {
        this.notify('\u521B\u5EFA\u4F1A\u8BDD\u5931\u8D25', { color: 'error' });
        return;
      }
    }
    const clientMessageId = `moss-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    const runId = `run-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (!this.options.ws.isOpen()) {
      this.notify(
        '\u4E0E\u540E\u7AEF\u7684\u8FDE\u63A5\u5DF2\u65AD\u5F00\uFF0C\u6B63\u5728\u91CD\u8FDE\uFF0C\u8BF7\u7A0D\u540E\u91CD\u8BD5',
        { color: 'warning' },
      );
      return;
    }
    const start = this.translator.beginTurn();
    this.currentRunId = runId;
    const sent = this.options.ws.send({
      type: 'task.stream',
      sessionId: this.sessionId,
      payload: {
        message: this.buildSubmissionMessage(trimmed),
        model: this.model === '' ? void 0 : this.model,
        cwd: this.cwd,
        workspaceId: this.currentWorkspaceId === '' ? void 0 : this.currentWorkspaceId,
        runId,
        clientMessageId,
      },
    });
    if (!sent) {
      this.translator.abortTurn();
      this.working = false;
      this.status = 'idle';
      this.currentRunId = void 0;
      this.notify(
        '\u53D1\u9001\u5931\u8D25\uFF1A\u4E0E\u540E\u7AEF\u7684\u8FDE\u63A5\u4E0D\u53EF\u7528',
        { color: 'error' },
      );
      this.emit();
      return;
    }
    void images;
    this.authoritativeIdle = false;
    // 把 turn.start 送入共享投影：之后所有 live 事件经 syncFromProjection 会持续
    // 保持 working=true，并随 phase 更新 spinnerMode。
    this.projection.apply([start], { replay: false, wake: 'sync' });
    this.syncFromProjection();
    this.lastUserText = trimmed;
    this.projectState.lastUserText = trimmed;
    this.emit();
  }
  steer(text: string, images: readonly ComposerImageRef[] | undefined = void 0) {
    const trimmed = text.trim();
    if (trimmed === '' || this.sessionId === '') return;
    const sent = this.options.ws.send({
      type: 'task.guide',
      sessionId: this.sessionId,
      payload: {
        message: this.buildSubmissionMessage(trimmed),
        clientMessageId: `moss-${Date.now()}`,
      },
    });
    void images;
    if (!sent) {
      this.notify(
        '\u5F15\u5BFC\u672A\u53D1\u9001\uFF1A\u4E0E\u540E\u7AEF\u7684\u8FDE\u63A5\u4E0D\u53EF\u7528',
        { color: 'warning' },
      );
      return;
    }
    this.notify('\u5DF2\u52A0\u5165\u5F15\u5BFC\u961F\u5217', { color: 'success' });
  }
  removePending(_id: string) {
    return false;
  }
  cancel() {
    if (!this.working) return;
    this.cancelPending = true;
    // 同步写投影状态：否则下一条流式事件的 syncFromProjection 会把 cancelPending 覆盖回 false。
    this.projectState.cancelPending = true;
    this.options.ws.send({
      type: 'task.abort',
      ...(this.sessionId !== '' ? { sessionId: this.sessionId } : {}),
    });
    this.emit();
  }
  interruptAndDeliver(inputs: readonly (string | ComposerSubmission)[]) {
    this.cancel();
    for (const input of inputs) {
      const text = typeof input === 'string' ? input : input.text;
      if (text.trim() !== '') this.steer(text);
    }
    return inputs.length;
  }
  interruptAndDock() {
    this.cancel();
    return 0;
  }
  deliverDocked() {
    return 0;
  }
  swapDockedForDraft(_id: string, _draft: { text: string; images?: readonly ComposerImageRef[] }) {
    return false;
  }
  holdInputs(_inputs: readonly (string | ComposerSubmission)[]) {
    return 0;
  }
  clear() {
    this.projection.reset();
    this.translator.reset();
    this.authoritativeIdle = false;
    this.working = false;
    this.status = 'idle';
    this.turnStart = 0;
    this.responseChars = 0;
    this.activeToolCount = 0;
    this.cancelPending = false;
    this.currentRunId = void 0;
    this.spinnerMode = 'responding';
    this.projectState.working = false;
    this.projectState.turnStart = 0;
    this.projectState.responseChars = 0;
    this.projectState.activeToolCount = 0;
    this.projectState.cancelPending = false;
    this.projectState.spinnerMode = 'responding';
    this.rows = [];
    this.projectState.rows = this.rows;
    this.todos = [];
    this.emit();
  }
  loadOlder() {
    return 0;
  }
  // ── 会话管理 ───────────────────────────────────────────────────────
  async newSession() {
    this.sessionId = '';
    this.sessionRef = { backendId: MOSS_BACKEND_ID, sessionId: '' };
    this.setSessionTitle('MOSS');
    this.resetPanelState();
    this.clear();
    this.status = 'idle';
    this.ready = true;
    return true;
  }
  async createSession() {
    try {
      const created = await this.options.http.post<MossTaskResponse>('/api/tasks', {
        title: this.lastUserText === '' ? 'New Conversation' : this.lastUserText.slice(0, 40),
      });
      const id = created.task?.id;
      if (typeof id === 'string' && id !== '') {
        this.sessionId = id;
        this.sessionRef = { backendId: MOSS_BACKEND_ID, sessionId: id };
        this.resetPanelState();
        this.setSessionTitle(toTitle(created.task?.title, 'MOSS'));
        this.options.ws.send({ type: 'session.subscribe', sessionId: id });
        this.emit();
        void this.refreshPanelContext();
        void this.refreshFileHistory();
      }
    } catch (error) {
      this.notify(error instanceof Error ? error.message : String(error), { color: 'error' });
    }
  }
  async resumeTo(sessionId: string): Promise<ResumeResult> {
    try {
      this.sessionId = sessionId;
      this.sessionRef = { backendId: MOSS_BACKEND_ID, sessionId };
      this.options.ws.send({ type: 'session.subscribe', sessionId });
      const [history2, taskResponse] = await Promise.all([
        this.options.http.get<MossSessionHistory>(`/api/session/${encodeURIComponent(sessionId)}`),
        this.options.http
          .get<MossTaskDetailResponse>(`/api/tasks/${encodeURIComponent(sessionId)}`)
          .catch(() => void 0),
      ]);
      this.clear();
      this.resetPanelState();
      const events = translateHistory(history2.messages ?? []);
      for (const event of events)
        this.traceMutable.push({
          type: event.type,
          seq: this.seq++,
          time: Date.now(),
          data: event,
        });
      this.projection.apply(events, { replay: true, wake: 'sync' });
      // 历史重放占用了 turn 1..N；实时翻译器必须从 N+1 继续，否则新的
      // (turn=1, step=1) 增量会命中历史 assistant 行（旧新文本混写、结算时旧行被覆盖）。
      this.translator.setTurnBase(countHistoryTurns(history2.messages ?? []));
      this.syncFromProjection();
      const taskTitle =
        typeof taskResponse?.task?.title === 'string' ? taskResponse.task.title.trim() : '';
      this.setSessionTitle(
        toTitle(taskTitle !== '' ? taskTitle : this.titleFromHistory(history2), 'MOSS'),
      );
      this.cwd = history2.session?.lastCwd ?? this.cwd;
      this.displayCwd = this.cwd;
      this.ready = true;
      this.status = 'idle';
      this.emit();
      await this.refreshState();
      await this.refreshTodos();
      void this.refreshPanelContext();
      void this.refreshFileHistory();
      void this.refreshAgentBus();
      return { ok: true };
    } catch (error) {
      this.notify(error instanceof Error ? error.message : String(error), { color: 'error' });
      return {
        ok: false,
        reason: 'failed',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  }
  titleFromHistory(_history: MossSessionHistory) {
    const firstUser = _history.messages?.find((message) => message.role === 'user');
    if (firstUser === void 0) return 'MOSS';
    const visible = stripInjectBlock(
      typeof firstUser.content === 'string' ? firstUser.content : '',
    );
    return visible.slice(0, 40);
  }
  async refreshState() {
    if (this.sessionId === '') return;
    try {
      const state4 = await this.options.http.get<MossSessionState>(
        `/api/session/${encodeURIComponent(this.sessionId)}/state`,
      );
      this.applySessionState(state4);
    } catch {}
  }
  async deleteSession(sessionId: string) {
    try {
      await this.options.http.delete(`/api/session/${encodeURIComponent(sessionId)}`);
      if (sessionId === this.sessionId) await this.newSession();
      return true;
    } catch {
      return false;
    }
  }
  renameSession(title: string) {
    const next = title.trim();
    if (next === '') return;
    this.setSessionTitle(next);
    this.updateCachedSessionTitle(this.sessionId, next);
    if (this.sessionId !== '') {
      void this.options.http
        .patch(`/api/tasks/${encodeURIComponent(this.sessionId)}`, { title: next })
        .catch(() => {});
    }
    this.emit();
  }
  async renameSessionTo(sessionId: string, title: string) {
    try {
      await this.options.http.patch(`/api/tasks/${encodeURIComponent(sessionId)}`, { title });
      if (sessionId === this.sessionId) this.setSessionTitle(title);
      this.updateCachedSessionTitle(sessionId, title);
      return true;
    } catch {
      return false;
    }
  }
  setSessionColor(color: string) {
    this.sessionColor = color;
    this.emit();
  }
  setResumeTarget(_sessionId: string) {}
  async previewSession(sessionId: string): Promise<readonly PreviewEntry[]> {
    try {
      const history2 = await this.options.http.get<MossSessionHistory>(
        `/api/session/${encodeURIComponent(sessionId)}`,
        {
          query: { limit: 20 },
        },
      );
      return (history2.messages ?? [])
        .filter(
          (message): message is MossMessage & { readonly role: 'user' | 'assistant' } =>
            message.role === 'user' || message.role === 'assistant',
        )
        .slice(-10)
        .map((message) => {
          const at = message.timestamp === undefined ? undefined : Date.parse(message.timestamp);
          return {
            role: message.role,
            text: message.content,
            at: at !== undefined && Number.isFinite(at) ? at : undefined,
          };
        });
    } catch {
      return [];
    }
  }
  cachedSessions() {
    return this.cachedSessionsMutable.length === 0 ? void 0 : this.cachedSessionsMutable;
  }
  async listSessions(onEnriched?: (summary: SessionSummary) => void) {
    try {
      // /api/session 的行没有 title；任务标题在 /api/tasks 里（可见任务），
      // 并行取回后按 id 合并，最近会话才能显示后端生成/用户修改过的标题。
      const [response, tasksResponse] = await Promise.all([
        this.options.http.get<MossSessionListResponse>('/api/session'),
        this.options.http.get<MossTaskListResponse>('/api/tasks').catch(() => ({ tasks: [] })),
      ]);
      const titles = new Map<string, string>();
      const taskRows: readonly MossTaskListRow[] = Array.isArray(tasksResponse?.tasks)
        ? tasksResponse.tasks
        : [];
      for (const task of taskRows) {
        if (task === null || typeof task !== 'object') continue;
        if (
          typeof task.id === 'string' &&
          typeof task.title === 'string' &&
          task.title.trim() !== ''
        ) {
          titles.set(task.id, task.title.trim());
        }
      }
      const rows = (response.sessions ?? []).map((row) =>
        this.toSessionSummary(row, titles.get(row.id)),
      );
      this.cachedSessionsMutable.length = 0;
      this.cachedSessionsMutable.push(...rows);
      if (onEnriched !== void 0) for (const row of rows) onEnriched(row);
      return rows;
    } catch (error) {
      this.notify(error instanceof Error ? error.message : String(error), { color: 'error' });
      return this.cachedSessionsMutable;
    }
  }
  toSessionSummary(row: MossSessionSummary, taskTitle: string | undefined): SessionSummary {
    const createdAt = row.createdAt === void 0 ? Date.now() : Date.parse(row.createdAt);
    const updatedAt = row.updatedAt === void 0 ? createdAt : Date.parse(row.updatedAt);
    return {
      id: row.id,
      kind: { kind: 'root' },
      title: { text: toTitle(taskTitle ?? row.title, 'MOSS'), source: 'auto' },
      cwd: row.cwd ?? '',
      createdAt: Number.isFinite(createdAt) ? createdAt : Date.now(),
      updatedAt: Number.isFinite(updatedAt) ? updatedAt : Date.now(),
      bytes: void 0,
      hasPrompt: (row.messageCount ?? 0) > 0,
      agentPreset: void 0,
      model: void 0,
      label: void 0,
      branch: void 0,
      childCount: 0,
    };
  }
  async listForeignSources() {
    return [];
  }
  async listForeignSessions(_agentId: string) {
    return [];
  }
  async importForeignSession(_agentId: string, _key: string): Promise<ForeignImportOutcome> {
    return { kind: 'failed', reason: 'unknown-source', detail: 'unsupported' };
  }
  async compact() {
    if (this.sessionId === '') {
      this.notify('\u5F53\u524D\u6CA1\u6709\u53EF\u538B\u7F29\u7684\u4F1A\u8BDD', {
        color: 'warning',
      });
      return;
    }
    try {
      await this.options.http.post(
        `/api/context/${encodeURIComponent(this.sessionId)}/compact`,
        {},
      );
      this.notify('\u5DF2\u89E6\u53D1\u4E0A\u4E0B\u6587\u538B\u7F29', { color: 'success' });
    } catch (error) {
      this.notify(error instanceof Error ? error.message : String(error), { color: 'error' });
    }
  }
  cancelCompact() {}
  async recapRecent(
    _options: { signal?: AbortSignal; onText?: (delta: string) => void } | undefined,
  ) {
    return { summary: null, error: 'unsupported' };
  }
  // ── 模型与 Provider ────────────────────────────────────────────────
  async refreshProviders() {
    try {
      const [response, config] = await Promise.all([
        this.options.http.get<MossProvidersResponse>('/api/providers'),
        this.options.http.get<MossAppConfig>('/api/config').catch((): MossAppConfig => ({})),
      ]);
      this.providersCache = response.providers ?? [];
      const defaultModelId = config.agent?.defaultModel;
      const owner =
        defaultModelId === void 0
          ? void 0
          : this.providersCache.find((provider) =>
              provider.models.some((item) => item.id === defaultModelId),
            );
      this.currentRoute =
        owner !== void 0 && defaultModelId !== void 0
          ? { providerId: owner.id, modelId: defaultModelId }
          : this.providersCache[0]?.models[0] !== void 0
            ? {
                providerId: this.providersCache[0].id,
                modelId: this.providersCache[0].models[0].id,
              }
            : void 0;
      this.applyCurrentRoute();
      this.emit();
    } catch {}
  }
  applyCurrentRoute() {
    if (this.currentRoute === void 0) return;
    const provider = this.providersCache.find((item) => item.id === this.currentRoute?.providerId);
    const model = provider?.models.find((item) => item.id === this.currentRoute?.modelId);
    this.provider = provider?.name ?? this.currentRoute.providerId;
    this.model = model?.id ?? this.currentRoute.modelId;
    this.modelDisplay = model?.name;
    this.contextWindow = model?.inputTokens;
    this.effortLevels = model?.thinkingLevels?.map((level) => level.effort);
  }
  async listModels() {
    return this.providersCache.flatMap((provider) =>
      provider.models.map((model) => ({
        provider: provider.id,
        id: model.id,
        name: model.name,
        description: model.model,
      })),
    );
  }
  async listProviders() {
    return this.providersCache.map((provider) => ({ id: provider.id, name: provider.name }));
  }
  invalidateModelCompletion() {}
  async switchModel(_provider: string, model: string) {
    try {
      await this.options.http.put('/api/providers/current', { modelId: model });
      const owner = this.providersCache.find((provider) =>
        provider.models.some((item) => item.id === model),
      );
      this.currentRoute = { providerId: owner?.id ?? _provider, modelId: model };
      this.applyCurrentRoute();
      this.notify(`\u5DF2\u5207\u6362\u6A21\u578B\uFF1A${this.modelDisplay ?? model}`, {
        color: 'success',
      });
      this.emit();
      return true;
    } catch (error) {
      this.notify(error instanceof Error ? error.message : String(error), { color: 'error' });
      return false;
    }
  }
  async listEfforts(_route: { provider: string; model: string } | undefined) {
    const levels = this.effortLevels ?? [];
    return {
      efforts: levels.map((level) => ({ id: level, name: level })),
      defaultEffort: levels[0],
    };
  }
  async setEffort(_id: string) {
    return false;
  }
  setDefaultEffort(_id: string | undefined) {}
  // ── 权限 ───────────────────────────────────────────────────────────
  async cycleMode() {
    const order: readonly ('ask' | 'auto' | 'skip')[] = ['ask', 'auto', 'skip'];
    const currentIndex = order.findIndex((mode) => mode === this.mode.id);
    const next = order[(currentIndex + 1) % order.length] ?? 'auto';
    await this.setPermissionMode(next);
  }
  async setPermissionMode(mode: 'ask' | 'auto' | 'skip') {
    this.mode = { id: mode };
    this.modeIndex = ['ask', 'auto', 'skip'].indexOf(mode);
    this.options.ws.send({
      type: 'permission.set',
      ...(this.sessionId !== '' ? { sessionId: this.sessionId } : {}),
      payload: { permissionMode: mode },
    });
    this.notify(`\u6743\u9650\u6A21\u5F0F\uFF1A${mode}`, { color: 'success' });
    this.emit();
    return true;
  }
  permissionPresets(): PermissionPresetSnapshot {
    const options = [
      { value: 'ask', name: 'ask' },
      { value: 'auto', name: 'auto' },
      { value: 'skip', name: 'skip' },
    ];
    const currentOption = options.find((option) => option.value === this.mode.id);
    return {
      availability: 'legacy',
      options,
      current:
        currentOption === undefined
          ? { value: this.mode.id, name: this.mode.id, kind: 'custom' }
          : { ...currentOption, kind: 'preset' },
    };
  }
  async runPermissionPreset(name: string) {
    if (name !== 'ask' && name !== 'auto' && name !== 'skip') return false;
    return this.setPermissionMode(name);
  }
  // ── 提问与审批回复（由 UI 直接调用） ───────────────────────────────
  answerAsk(
    toolCallId: string,
    action: 'accept' | 'cancel',
    answers: readonly Record<string, unknown>[] | undefined = void 0,
  ) {
    this.options.ws.send({
      type: 'tool.ask.reply',
      ...(this.sessionId !== '' ? { sessionId: this.sessionId } : {}),
      payload: { toolCallId, action, ...(answers !== void 0 ? { answers } : {}) },
    });
  }
  answerConfirm(toolCallId: string, ok: boolean, remember2?: 'session' | 'project' | 'global') {
    this.options.ws.send({
      type: 'tool.confirm.reply',
      ...(this.sessionId !== '' ? { sessionId: this.sessionId } : {}),
      payload: { toolCallId, ok, ...(remember2 !== void 0 ? { remember: remember2 } : {}) },
    });
  }
  // ── 技能 / MCP / 上下文 / 用量 ─────────────────────────────────────
  async listSkills() {
    try {
      const response = await this.options.http.get<MossSkillsResponse>('/api/skills');
      this.skillsCache.length = 0;
      for (const raw of response.skills ?? []) {
        const name = typeof raw.name === 'string' ? raw.name : '';
        if (name === '') continue;
        this.skillsCache.push({
          name,
          userInvocable: true,
          description: typeof raw.description === 'string' ? raw.description : '',
          source: 'project',
        });
      }
      return this.skillsCache;
    } catch {
      return [];
    }
  }
  mcpStatus() {
    return this.mcpLines;
  }
  /** 拉取 MCP 服务器状态（/mcp 面板与状态行使用）。 */
  async refreshMcpStatus() {
    try {
      const response = await this.options.http.get<MossMcpServersResponse>('/api/mcp/servers');
      this.mcpLines = (response.servers ?? []).map((server) => {
        const name = server.name ?? '(unnamed)';
        const state4 =
          server.connected === true ? 'connected' : server.enabled === false ? 'disabled' : 'idle';
        const tools = typeof server.toolCount === 'number' ? ` | ${server.toolCount} tools` : '';
        return `${name}: ${state4}${tools}`;
      });
      if (this.mcpLines.length === 0)
        this.mcpLines = ['MCP: no servers configured (/api/mcp/servers)'];
      this.emit();
    } catch (error) {
      this.mcpLines = [`MCP: ${error instanceof Error ? error.message : String(error)}`];
    }
  }
  /** 拉取会话待办（todo 面板数据源）。 */
  async refreshTodos() {
    if (this.sessionId === '') return;
    try {
      const response = await this.options.http.get<MossTodosResponse>(
        `/api/todos/${encodeURIComponent(this.sessionId)}`,
      );
      this.todos = response.todos ?? [];
      this.projectState.todos = [...this.todos];
      this.emit();
    } catch {}
  }
  // ── 会话标题 ───────────────────────────────────────────────────────
  /** 写入会话标题并同步投影状态（标题的唯一真源，避免被 syncFromProjection 覆盖回 MOSS）。 */
  setSessionTitle(title: string) {
    const next = typeof title === 'string' ? title.trim() : '';
    if (next === '') return;
    this.sessionTitle = next;
    this.projectState.sessionTitle = next;
  }
  /** 同步更新缓存会话列表里的标题（欢迎页最近会话）。 */
  updateCachedSessionTitle(sessionId: string, title: string) {
    if (sessionId === '' || title === '') return;
    const index = this.cachedSessionsMutable.findIndex((item) => item.id === sessionId);
    if (index < 0) return;
    const current = this.cachedSessionsMutable[index];
    this.cachedSessionsMutable[index] = {
      ...current,
      title: { ...current.title, text: title },
    };
  }
  /** 会话切换 / 新建时清空右侧栏面板快照（终端解析器一并释放）。 */
  resetPanelState() {
    this.contextStatsSnapshot = void 0;
    this.contextFilesSnapshot = void 0;
    this.agentBusState = { members: [], messages: [], boardRules: [] };
    this.fileHistoryState = { entries: [], files: [] };
    this.fileChangeTick = 0;
    this.terminalsStore.clear();
  }
  // ── 右侧栏面板：任务摘要 ───────────────────────────────────────────
  toContextFile(raw: unknown): PanelContextFile {
    const item = raw !== null && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
    const file = {
      path: typeof item.path === 'string' ? item.path : '',
      ...(typeof item.tokens === 'number' ? { tokens: item.tokens } : {}),
      ...(typeof item.reason === 'string' ? { reason: item.reason } : {}),
      ...(item.missing === true ? { missing: true } : {}),
    };
    return file;
  }
  async refreshPanelContext() {
    if (this.sessionId === '') {
      // 尚未建立会话：给面板一个明确的空快照，避免摘要面板一直显示「读取中...」。
      this.contextStatsSnapshot = {};
      this.contextFilesSnapshot = { files: [], totalTokens: 0, maxTokens: 0 };
      this.emit();
      return;
    }
    const id = encodeURIComponent(this.sessionId);
    try {
      const [stats, files] = await Promise.all([
        this.options.http
          .get<MossContextStatsSnapshot | null>(`/api/context/${id}/stats`)
          .catch(() => void 0),
        this.options.http
          .get<MossSessionContextResponse | null>(`/api/sessions/${id}/context`)
          .catch(() => void 0),
      ]);
      if (stats !== void 0 && stats !== null) {
        const breakdown = stats.breakdown;
        const used =
          typeof stats.usedTokensReal === 'number'
            ? stats.usedTokensReal
            : typeof breakdown?.total === 'number'
              ? breakdown.total
              : void 0;
        const windowTokens = typeof stats.windowTokens === 'number' ? stats.windowTokens : void 0;
        const cacheHitRate = typeof stats.avgHitRate === 'number' ? stats.avgHitRate : void 0;
        const compaction = stats.compaction;
        const summary =
          typeof compaction?.lastCompaction?.summary === 'string' &&
          compaction.lastCompaction.summary !== ''
            ? compaction.lastCompaction.summary
            : void 0;
        const modelName =
          typeof stats.model?.name === 'string'
            ? stats.model.name
            : typeof stats.model?.id === 'string'
              ? stats.model.id
              : void 0;
        this.contextStatsSnapshot = {
          ...(used === void 0 ? {} : { usedTokens: used }),
          ...(windowTokens === void 0 ? {} : { windowTokens }),
          ...(cacheHitRate === void 0 ? {} : { cacheHitRate }),
          ...(summary === void 0 ? {} : { summary }),
          ...(modelName === void 0 ? {} : { modelName }),
        };
      }
      if (files !== void 0 && files !== null) {
        const list: readonly unknown[] = Array.isArray(files.files) ? files.files : [];
        this.contextFilesSnapshot = {
          files: list.map((item) => this.toContextFile(item)),
          totalTokens: typeof files.totalTokens === 'number' ? files.totalTokens : 0,
          maxTokens: typeof files.maxTokens === 'number' ? files.maxTokens : 0,
        };
      }
      this.emit();
    } catch {}
  }
  // ── 右侧栏面板：文件 ───────────────────────────────────────────────
  async listDirectory(path: string): Promise<PanelDirectoryListing> {
    const target = typeof path === 'string' && path !== '' ? path : this.cwd;
    const response = await this.options.http.get<MossDirectoryListingResponse | null>(
      '/api/filesystem/list',
      {
        query: { path: target, root: this.cwd, cwd: this.cwd },
      },
    );
    const entries: readonly unknown[] = Array.isArray(response?.entries) ? response.entries : [];
    const mapped = entries
      .filter((item): item is Record<string, unknown> => item !== null && typeof item === 'object')
      .map((item): PanelDirectoryEntry => ({
        name: typeof item.name === 'string' ? item.name : '',
        path: typeof item.path === 'string' ? item.path : '',
        kind: item.kind === 'directory' ? 'directory' : 'file',
        ...(typeof item.ext === 'string' ? { ext: item.ext } : {}),
        ...(typeof item.size === 'number' ? { size: item.size } : {}),
        ...(typeof item.mtimeMs === 'number' ? { mtimeMs: item.mtimeMs } : {}),
      }));
    return {
      path: typeof response?.path === 'string' ? response.path : target,
      root: typeof response?.root === 'string' ? response.root : this.cwd,
      parent: typeof response?.parent === 'string' ? response.parent : null,
      entries: mapped,
      ...(response?.truncated === true ? { truncated: true } : {}),
      sep: typeof response?.sep === 'string' ? response.sep : '/',
    };
  }
  async readFileText(path: string, maxChars: number | undefined): Promise<PanelFileText> {
    const response = await this.options.http.get<MossFileTextResponse | null>(
      '/api/filesystem/text',
      {
        query: { path, maxChars: maxChars ?? 200000 },
      },
    );
    return {
      text: typeof response?.text === 'string' ? response.text : '',
      truncated: response?.truncated === true,
    };
  }
  // ── 右侧栏面板：终端 ───────────────────────────────────────────────
  toTerminalInfo(raw: unknown): PanelTerminalInfo | undefined {
    if (raw === null || typeof raw !== 'object') return void 0;
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id : '';
    if (id === '') return void 0;
    return {
      id,
      sessionId: typeof item.sessionId === 'string' ? item.sessionId : this.sessionId,
      title: typeof item.title === 'string' ? item.title : id,
      interpreterLabel: typeof item.interpreterLabel === 'string' ? item.interpreterLabel : '',
      interpreterKind: typeof item.interpreterKind === 'string' ? item.interpreterKind : '',
      creator: typeof item.creator === 'string' ? item.creator : 'user',
      cwd: typeof item.cwd === 'string' ? item.cwd : '',
      running: item.running === true,
      exitCode: typeof item.exitCode === 'number' ? item.exitCode : null,
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : 0,
      pty: item.pty === true,
      ...(item.offline === true ? { offline: true } : {}),
    };
  }
  refreshTerminals() {
    if (this.sessionId === '') return;
    this.options.ws.send({ type: 'terminal.list', sessionId: this.sessionId });
  }
  createTerminal(options: PanelTerminalCreateOptions) {
    if (this.sessionId === '') {
      this.notify('请先发送消息创建会话，再打开终端', { color: 'warning' });
      return;
    }
    const payload: Extract<MossWsOutbound, { type: 'terminal.create' }>['payload'] = {
      sessionId: this.sessionId,
      cwd: typeof options?.cwd === 'string' && options.cwd !== '' ? options.cwd : this.cwd,
      cols: typeof options?.cols === 'number' ? options.cols : 80,
      rows: typeof options?.rows === 'number' ? options.rows : 24,
      ...(typeof options?.interpreter === 'string' && options.interpreter !== ''
        ? { interpreter: options.interpreter }
        : {}),
      creator: 'user',
    };
    const sent = this.options.ws.send({ type: 'terminal.create', payload });
    if (!sent) this.notify('终端创建失败：与后端的连接不可用', { color: 'warning' });
  }
  subscribeTerminalOutput(id: string, cols: number, rows: number) {
    const sizeChanged = this.terminalsStore.resize(id, cols, rows);
    if (this.terminalsStore.needsSubscribe(id, cols, rows)) {
      const sent = this.options.ws.send({
        type: 'terminal.subscribe',
        payload: { terminalId: id, cols, rows },
      });
      if (sent) this.terminalsStore.markSubscribed(id, cols, rows);
      return;
    }
    if (sizeChanged) {
      this.options.ws.send({ type: 'terminal.resize', payload: { terminalId: id, cols, rows } });
    }
  }
  writeTerminal(id: string, data: string) {
    if (data === '') return;
    this.options.ws.send({ type: 'terminal.input', payload: { terminalId: id, data } });
  }
  resizeTerminal(id: string, cols: number, rows: number) {
    this.terminalsStore.resize(id, cols, rows);
    this.options.ws.send({ type: 'terminal.resize', payload: { terminalId: id, cols, rows } });
  }
  closeTerminal(id: string) {
    this.options.ws.send({ type: 'terminal.close', payload: { terminalId: id } });
  }
  terminalFrame(id: string): PanelTerminalFrame | undefined {
    return this.terminalsStore.frame(id);
  }
  // ── 右侧栏面板：智能体总线 ─────────────────────────────────────────
  toAgentBusMember(raw: unknown): PanelAgentBusMember | undefined {
    if (raw === null || typeof raw !== 'object') return void 0;
    const item = raw as Record<string, unknown>;
    const agentId = typeof item.agentId === 'string' ? item.agentId : '';
    const sessionId = typeof item.sessionId === 'string' ? item.sessionId : '';
    if (agentId === '' || sessionId === '') return void 0;
    return {
      agentId,
      sessionId,
      kind: typeof item.kind === 'string' ? item.kind : 'subagent',
      ...(typeof item.template === 'string' ? { template: item.template } : {}),
      name: typeof item.name === 'string' ? item.name : agentId,
      task: typeof item.task === 'string' ? item.task : '',
      ...(typeof item.cwd === 'string' ? { cwd: item.cwd } : {}),
      depth: typeof item.depth === 'number' ? item.depth : 0,
      ...(typeof item.parentSessionId === 'string'
        ? { parentSessionId: item.parentSessionId }
        : {}),
      ...(typeof item.parentAgentId === 'string' ? { parentAgentId: item.parentAgentId } : {}),
      rootSessionId: typeof item.rootSessionId === 'string' ? item.rootSessionId : this.sessionId,
      status: typeof item.status === 'string' ? item.status : 'running',
      ...(typeof item.startedAt === 'number' ? { startedAt: item.startedAt } : {}),
      ...(typeof item.finishedAt === 'number' ? { finishedAt: item.finishedAt } : {}),
      ...(typeof item.finishReason === 'string' ? { finishReason: item.finishReason } : {}),
      ...(typeof item.error === 'string' ? { error: item.error } : {}),
    };
  }
  toAgentBusMessage(raw: unknown): PanelAgentBusMessage | undefined {
    if (raw === null || typeof raw !== 'object') return void 0;
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id : '';
    if (id === '') return void 0;
    return {
      id,
      ...(typeof item.rootSessionId === 'string' ? { rootSessionId: item.rootSessionId } : {}),
      fromAgentId: typeof item.fromAgentId === 'string' ? item.fromAgentId : '',
      fromName: typeof item.fromName === 'string' ? item.fromName : '',
      toAgentId: typeof item.toAgentId === 'string' ? item.toAgentId : null,
      ...(typeof item.toName === 'string' ? { toName: item.toName } : {}),
      channel: typeof item.channel === 'string' ? item.channel : '',
      kind: typeof item.kind === 'string' ? item.kind : 'chat',
      content: typeof item.content === 'string' ? item.content : '',
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
      ...(typeof item.boardKind === 'string' ? { boardKind: item.boardKind } : {}),
    };
  }
  toAgentBoardNote(raw: unknown): PanelAgentBoardNote | undefined {
    if (raw === null || typeof raw !== 'object') return void 0;
    const item = raw as Record<string, unknown>;
    const id = typeof item.id === 'string' ? item.id : '';
    if (id === '') return void 0;
    return {
      id,
      kind: typeof item.kind === 'string' ? item.kind : 'rule',
      ...(typeof item.title === 'string' ? { title: item.title } : {}),
      content: typeof item.content === 'string' ? item.content : '',
      authorName: typeof item.authorName === 'string' ? item.authorName : '',
      createdAt: typeof item.createdAt === 'number' ? item.createdAt : Date.now(),
    };
  }
  applyAgentBusEvent(payload: Record<string, unknown>) {
    const root = typeof payload.rootSessionId === 'string' ? payload.rootSessionId : '';
    if (root !== '' && this.sessionId !== '' && root !== this.sessionId) return;
    const type = typeof payload.type === 'string' ? payload.type : '';
    if (type === 'member') {
      const member = this.toAgentBusMember(payload.member);
      if (member === void 0) return;
      const members = [...this.agentBusState.members];
      const index = members.findIndex(
        (item) => item.agentId === member.agentId && item.sessionId === member.sessionId,
      );
      if (index >= 0) members[index] = member;
      else members.push(member);
      this.agentBusState = { ...this.agentBusState, members };
      this.emit();
      return;
    }
    if (type === 'message') {
      const message = this.toAgentBusMessage(payload.message);
      if (message === void 0) return;
      if (this.agentBusState.messages.some((item) => item.id === message.id)) return;
      this.agentBusState = {
        ...this.agentBusState,
        messages: [...this.agentBusState.messages, message].slice(-500),
      };
      this.emit();
      return;
    }
    if (type === 'board') {
      const note = this.toAgentBoardNote(payload.note);
      if (note === void 0) return;
      this.agentBusState = {
        ...this.agentBusState,
        boardRules: [...this.agentBusState.boardRules.filter((item) => item.id !== note.id), note],
      };
      this.emit();
      return;
    }
    if (type === 'board-removed') {
      const id = typeof payload.id === 'string' ? payload.id : '';
      if (id === '') return;
      this.agentBusState = {
        ...this.agentBusState,
        boardRules: this.agentBusState.boardRules.filter((item) => item.id !== id),
      };
      this.emit();
    }
  }
  async refreshAgentBus() {
    if (this.sessionId === '') return;
    try {
      const response = await this.options.http.get<MossAgentBusSnapshotResponse>(
        '/api/agent-bus/snapshot',
        {
          query: { root: this.sessionId, limit: 200 },
        },
      );
      const rawMembers: readonly unknown[] = Array.isArray(response?.members)
        ? response.members
        : [];
      const rawMessages: readonly unknown[] = Array.isArray(response?.messages)
        ? response.messages
        : [];
      const rawRules: readonly unknown[] = Array.isArray(response?.board?.rules)
        ? response.board.rules
        : [];
      const members = rawMembers
        .map((item) => this.toAgentBusMember(item))
        .filter((item): item is PanelAgentBusMember => item !== void 0);
      const messages = rawMessages
        .map((item) => this.toAgentBusMessage(item))
        .filter((item): item is PanelAgentBusMessage => item !== void 0);
      const boardRules = rawRules
        .map((item) => this.toAgentBoardNote(item))
        .filter((item): item is PanelAgentBoardNote => item !== void 0);
      this.agentBusState = { members, messages, boardRules };
      this.emit();
    } catch {}
  }
  async cancelSubagent(sessionId: string): Promise<boolean> {
    try {
      const response = await this.options.http.post<MossSubagentCancelResponse>(
        '/api/subagents/cancel',
        { sessionId },
      );
      return response?.ok === true;
    } catch {
      return false;
    }
  }
  // ── 右侧栏面板：文件变更 ───────────────────────────────────────────
  async refreshFileHistory() {
    if (this.sessionId === '') return;
    try {
      const response = await this.options.http.get<MossFileHistoryResponse>(
        `/api/file-history/${encodeURIComponent(this.sessionId)}`,
      );
      const rawEntries: readonly unknown[] = Array.isArray(response?.entries)
        ? response.entries
        : [];
      const entries = rawEntries
        .filter(
          (item): item is Record<string, unknown> => item !== null && typeof item === 'object',
        )
        .map((item): PanelFileHistoryEntry => ({
          id: typeof item.id === 'string' ? item.id : '',
          absPath: typeof item.absPath === 'string' ? item.absPath : '',
          ...(typeof item.destPath === 'string' ? { destPath: item.destPath } : {}),
          toolName: typeof item.toolName === 'string' ? item.toolName : '',
          operation: typeof item.operation === 'string' ? item.operation : '',
          timestamp: typeof item.timestamp === 'string' ? item.timestamp : '',
          ...(typeof item.rolledBackAt === 'string' ? { rolledBackAt: item.rolledBackAt } : {}),
        }));
      const rawFiles: readonly unknown[] = Array.isArray(response?.files) ? response.files : [];
      const files = rawFiles
        .filter(
          (item): item is Record<string, unknown> => item !== null && typeof item === 'object',
        )
        .map((item): PanelFileChange => {
          const operation: PanelFileChange['operation'] =
            item.operation === 'create' ||
            item.operation === 'edit' ||
            item.operation === 'delete' ||
            item.operation === 'move'
              ? item.operation
              : 'edit';
          return {
            absPath: typeof item.absPath === 'string' ? item.absPath : '',
            operation,
            ...(typeof item.diff === 'string' ? { diff: item.diff } : {}),
            added: typeof item.added === 'number' ? item.added : 0,
            removed: typeof item.removed === 'number' ? item.removed : 0,
            ...(typeof item.bytesBefore === 'number' ? { bytesBefore: item.bytesBefore } : {}),
            ...(typeof item.bytesAfter === 'number' ? { bytesAfter: item.bytesAfter } : {}),
            ...(typeof item.reason === 'string' ? { reason: item.reason } : {}),
            ...(typeof item.lastTs === 'number' ? { lastTs: item.lastTs } : {}),
            ...(typeof item.entryCount === 'number' ? { entryCount: item.entryCount } : {}),
          };
        });
      this.fileHistoryState = { entries, files };
      this.emit();
    } catch {}
  }
  // ── 输入触发：命令/技能、工作台、注入块 ─────────────────────────────
  async refreshMentionData() {
    try {
      const [commandsResponse, skillsResponse, workspacesResponse] = await Promise.all([
        this.options.http
          .get<MossCommandsResponse>('/api/commands')
          .catch(() => ({ commands: [] })),
        this.options.http.get<MossSkillsResponse>('/api/skills').catch(() => ({ skills: [] })),
        this.options.http
          .get<MossWorkspacesResponse>('/api/workspaces')
          .catch(() => ({ workspaces: [] })),
      ]);
      const entries: PanelMentionCommand[] = [];
      const seen = new Set<string>();
      const commandRows: readonly MossCommandRow[] = Array.isArray(commandsResponse?.commands)
        ? commandsResponse.commands
        : [];
      for (const raw of commandRows) {
        if (raw === null || typeof raw !== 'object') continue;
        if (raw.enabled === false) continue;
        const name = typeof raw.name === 'string' ? raw.name.trim() : '';
        const prompt = typeof raw.prompt === 'string' ? raw.prompt : '';
        if (name === '' || prompt === '' || seen.has(name)) continue;
        seen.add(name);
        entries.push({
          name,
          source: 'command',
          description: typeof raw.description === 'string' ? raw.description : '',
          prompt,
          ...(typeof raw.argumentHint === 'string' && raw.argumentHint !== ''
            ? { argumentHint: raw.argumentHint }
            : {}),
        });
      }
      const skillRows: readonly MossSkillRow[] = Array.isArray(skillsResponse?.skills)
        ? skillsResponse.skills
        : [];
      for (const raw of skillRows) {
        if (raw === null || typeof raw !== 'object') continue;
        if (raw.enabled === false) continue;
        const name = typeof raw.name === 'string' ? raw.name.trim() : '';
        const prompt = typeof raw.prompt === 'string' ? raw.prompt : '';
        if (name === '' || prompt === '' || seen.has(name)) continue;
        seen.add(name);
        entries.push({
          name,
          source: 'skill',
          description: typeof raw.description === 'string' ? raw.description : '',
          prompt,
        });
      }
      this.mentionCommands = entries;
      const workspaces: PanelWorkspace[] = [];
      const workspaceRows: readonly MossWorkspaceRow[] = Array.isArray(
        workspacesResponse?.workspaces,
      )
        ? workspacesResponse.workspaces
        : [];
      for (const raw of workspaceRows) {
        if (raw === null || typeof raw !== 'object') continue;
        const id = typeof raw.id === 'string' ? raw.id : '';
        if (id === '') continue;
        workspaces.push({
          id,
          name: typeof raw.name === 'string' && raw.name !== '' ? raw.name : id,
          ...(typeof raw.description === 'string' ? { description: raw.description } : {}),
          installed: raw.installed === true,
          ...(typeof raw.iconEmoji === 'string' && raw.iconEmoji !== ''
            ? { icon: raw.iconEmoji }
            : {}),
        });
      }
      this.workspaces = workspaces;
      this.emit();
    } catch {}
  }
  setCurrentWorkspace(id: string) {
    const next = typeof id === 'string' ? id.trim() : '';
    if (next === '' || next === this.currentWorkspaceId) return;
    this.currentWorkspaceId = next;
    this.emit();
  }
  /**
   * WebUI 同款命令注入：正文中命中 `/名称`（或 `、` / `／` 触发）且名称属于
   * 自定义命令 / 技能时，把模板（`$ARGUMENTS` 已替换）作为 `<<<MOSS-INJECT>>>`
   * 注入块追加到消息末尾；可见正文保持原样。
   */
  buildSubmissionMessage(text: string) {
    if (typeof text !== 'string' || text === '') return text;
    const entries = this.mentionCommands;
    if (entries.length === 0) return text;
    const names = [...new Set(entries.map((entry) => entry.name))]
      .filter((name) => name !== '')
      .sort((left, right) => right.length - left.length);
    if (names.length === 0) return text;
    const escaped = names.map((name) => name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    // 与 WebUI `mention-data.ts` 同口径：触发符在行首或空白后，名称按最长优先匹配，
    // 右侧不额外限定（名称被已知命令前缀命中即展开，多余字符留在参数里）。
    const matcher = new RegExp(`(^|\\s)[\\/、／](${escaped.join('|')})`, 'u');
    const match = matcher.exec(text);
    if (match === null) return text;
    const entry = entries.find((item) => item.name === match[2]);
    if (entry === undefined) return text;
    const tokenStart = match.index + match[1].length;
    const tokenEnd = match.index + match[0].length;
    const args = (text.slice(0, tokenStart) + text.slice(tokenEnd)).trim();
    const template = entry.prompt.includes('$ARGUMENTS')
      ? entry.prompt.replace(/\$ARGUMENTS/g, args)
      : args !== ''
        ? `${entry.prompt}\n\n${args}`
        : entry.prompt;
    return `${text}\n\n<<<MOSS-INJECT>>>\n${template}`;
  }
  async contextReport() {
    if (this.sessionId === '') return [];
    try {
      const stats = await this.options.http.get<Record<string, unknown>>(
        `/api/context/${encodeURIComponent(this.sessionId)}/context-status`,
      );
      return Object.entries(stats).map(([key, value]) => `${key}: ${String(value)}`);
    } catch {
      return [];
    }
  }
  async usageReport() {
    try {
      const response = await this.options.http.get<Record<string, unknown>>('/api/usage/overview');
      return Object.entries(response).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
    } catch {
      return [];
    }
  }
  async refreshUsage() {
    if (this.sessionId === '') return;
    try {
      const stats = await this.options.http.get<MossContextStatsSnapshot>(
        `/api/context/${encodeURIComponent(this.sessionId)}/stats`,
      );
      this.applyContextStats(stats);
    } catch {}
  }
  /**
   * 把上下文引擎的 stats 投影进状态栏（ctx 占用 / 窗口 / 缓存命中 / tokens）。
   *
   * 字段名以 `/api/context/:id/stats` 的真实返回为准：
   * `windowTokens`、`breakdown.total`、`usedTokensReal`、
   * `lastUsage{promptTokens,completionTokens,cachedTokens}`。
   * 之前这里读的是 `contextWindow` / `usedTokens`（两个都不存在），所以
   * `contextOccupancy` 永远拿不到值——状态栏的 ctx 字段与上下文进度条因此
   * 从首帧起就是空的，缓存命中率也永远没有样本。
   *
   * 口径与 WebUI `StatsBar` 一致：占用取引擎真实读数（`usedTokensReal`
   * 优先，没有则用 `breakdown.total`），tokens 取最近一次请求的 usage。
   * 同一份数据也由 WS `context-stats-updated` 推送（见 handleInbound）。
   * @param stats - 上下文引擎统计（不可信形状，逐字段校验）。
   */
  applyContextStats(stats: MossContextStatsSnapshot) {
    const breakdown = stats.breakdown;
    const realUsed = typeof stats.usedTokensReal === 'number' ? stats.usedTokensReal : void 0;
    const used = realUsed ?? (typeof breakdown?.total === 'number' ? breakdown.total : void 0);
    const window2 =
      typeof stats.windowTokens === 'number' ? stats.windowTokens : this.contextWindow;
    if (used !== void 0) {
      this.contextOccupancy = { usedTokens: used, contextWindow: window2, source: 'backend' };
    }
    if (window2 !== void 0) this.contextWindow = window2;
    const last = stats.lastUsage;
    if (last != null && typeof last.promptTokens === 'number') {
      const prompt = Math.max(0, last.promptTokens);
      const output = typeof last.completionTokens === 'number' ? last.completionTokens : 0;
      const cached = typeof last.cachedTokens === 'number' ? last.cachedTokens : 0;
      const uncached = Math.max(0, prompt - cached);
      this.tokens = {
        input: uncached,
        output,
        cacheRead: cached,
        cacheWrite: 0,
        peak: { input: uncached, output, cacheRead: cached, cacheWrite: 0 },
        idle: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      };
      this.lastUsage = {
        input: uncached,
        output,
        cacheRead: cached,
        cacheWrite: 0,
        at: Date.now(),
      };
    }
    this.emit();
  }
  // ── 文件提及 ───────────────────────────────────────────────────────
  async listFileCandidates(
    query: string,
    options: { signal?: AbortSignal; topK?: number } | undefined,
  ): Promise<readonly FileCandidate[]> {
    try {
      // 后端 /api/filesystem/search-files 必须带 dir（缺省直接返回空列表）；
      // q 为空时返回该目录浅层文件，供 `#` 菜单打开即列出当前目录。
      const response = await this.options.http.get<MossFileSearchResponse>(
        '/api/filesystem/search-files',
        {
          query: { dir: this.cwd, q: query, limit: options?.topK ?? 20 },
          signal: options?.signal,
        },
      );
      const rawFiles: readonly unknown[] = Array.isArray(response?.files) ? response.files : [];
      return rawFiles
        .filter(
          (item): item is Record<string, unknown> => item !== null && typeof item === 'object',
        )
        .map((item, index): FileCandidate => {
          const path = typeof item.path === 'string' ? item.path : '';
          const name =
            typeof item.name === 'string' && item.name !== ''
              ? item.name
              : (path.split(/[\\/]/).pop() ?? path);
          return {
            id: path,
            path,
            displayPath: path,
            name,
            kind: 'file',
            score: 1 - index / 100,
          };
        })
        .filter((item) => item.path !== '');
    } catch {
      return [];
    }
  }
  async listFiles(): Promise<readonly string[]> {
    const candidates = await this.listFileCandidates('', { topK: 200 });
    return candidates.map((candidate) => candidate.path);
  }
  // ── 工作台 ─────────────────────────────────────────────────────────
  async listWorkspaces(): Promise<readonly TuiWorkspaceTarget[]> {
    try {
      const response = await this.options.http.get<MossWorkspacesResponse>('/api/workspaces');
      return (response.workspaces ?? []).map((workspace): TuiWorkspaceTarget => {
        const path = String(workspace.path ?? workspace.id ?? '');
        const title = String(workspace.name ?? workspace.title ?? workspace.id ?? '');
        return {
          uri: path,
          cwd: path,
          label: title,
          kind: 'local',
          badge: '',
        };
      });
    } catch {
      return [];
    }
  }
  async listWorkspaceRegistry() {
    return [];
  }
  async removeWorkspace(_path: string) {
    return false;
  }
  async renameWorkspaceAt(_path: string, _title: string) {
    return false;
  }
  async resolveWorkspace(reference: string): Promise<TuiWorkspaceTarget | undefined> {
    return { uri: reference, cwd: reference, label: reference, kind: 'local', badge: '' };
  }
  async switchWorkspace(target: TuiWorkspaceTarget) {
    const path = target.cwd;
    if (typeof path !== 'string' || path === '') return false;
    this.cwd = path;
    this.displayCwd = path;
    this.emit();
    return this.newSession();
  }
  async renameWorkspace(_title: string) {
    return false;
  }
  workspaceCommands() {
    return [];
  }
  async runWorkspaceCommand(_name: string, _input: string) {
    return void 0;
  }
  // ── 轨迹 ───────────────────────────────────────────────────────────
  traceEvents() {
    return this.traceMutable;
  }
  trajectorySource() {
    return this.traceMutable.length === 0 ? 'empty' : 'supported';
  }
  trajectoryLanes() {
    return [];
  }
  trajectoryLaneEvents(_agentId: string, _descendants: boolean | undefined) {
    return [];
  }
  trajectoryBackendLabel() {
    return 'MOSS';
  }
  // ── 展示偏好 ───────────────────────────────────────────────────────
  setDiffLayout(layout: 'auto' | 'split' | 'unified') {
    this.diffLayout = layout;
    writeTuiPrefs({ diffLayout: layout });
    this.emit();
  }
  setThinkingFold(mode: 'preview' | 'full') {
    this.thinkingFold = mode;
    this.projectState.thinkingFold = mode;
    writeTuiPrefs({ thinkingFold: mode });
    this.emit();
  }
  setJobGroupFold(mode: JobGroupFoldMode) {
    this.jobGroupFold = mode;
    this.emit();
  }
  setToolBackground(background: ToolBackground) {
    this.toolBackground = background;
    this.emit();
  }
  setScrollGutter(mode: ScrollGutterMode) {
    this.scrollGutter = mode;
    writeTuiPrefs({ scrollGutter: mode === 'hidden' ? 'none' : mode });
    this.emit();
  }
  setPageMargin(setting: PageMarginSetting) {
    const normalized = normalizePageMargin(setting);
    this.pageMargin = normalized;
    applyPageMargin(normalized);
    writeTuiPrefs({ pageMargin: normalized });
    this.emit();
  }
  setFoldTerminalCommand(enabled: boolean) {
    this.foldTerminalCommand = enabled;
    this.emit();
  }
  setTurnUsageRow(enabled: boolean) {
    this.turnUsageRow = enabled;
    this.emit();
  }
  setPromptSessionLabel(enabled: boolean) {
    this.promptSessionLabel = enabled;
    this.emit();
  }
  setExpandEditor(enabled: boolean) {
    this.expandEditor = enabled;
    this.emit();
  }
  setSmoothStreaming(enabled: boolean) {
    this.smoothStreaming = enabled;
    this.emit();
  }
  setStatusBar(config: Partial<StatusBarConfig>) {
    this.statusBar = normalizeStatusBar({ ...this.statusBar, ...config });
    writeTuiPrefs({ statusBar: this.statusBar });
    this.emit();
  }
  setActivityFrames(name: string) {
    this.activityFrames = name;
    writeTuiPrefs({ activityFrames: name });
    this.emit();
    return true;
  }
  setSplashFont(setting: SplashFontSetting) {
    this.splashFont = setting;
    writeTuiPrefs({ splashFont: setting });
    this.emit();
  }
  setBrand(setting: BrandSetting) {
    this.brand = setting;
    this.emit();
  }
  setMinimalUi(enabled: boolean) {
    this.minimalUi = enabled;
    this.minimal = enabled;
    setMinimalUiMode(enabled);
    writeTuiPrefs({ minimalUi: enabled });
    this.emit();
  }
  setMinimal(enabled: boolean) {
    this.setMinimalUi(enabled);
  }
  // ── 附件图片（首版不启用） ────────────────────────────────────────
  stagedImageGeneration() {
    return 0;
  }
  async stageImage(_input: StagedImageInput) {
    return '';
  }
  async stageComposerImage(_input: StagedImageInput, _generation2: number) {
    return { stageId: '' };
  }
  hasStagedImage(stageId: string) {
    return this.stagedImages.has(stageId);
  }
  discardStagedImage(stageId: string) {
    this.stagedImages.delete(stageId);
  }
  stagedImage(stageId: string) {
    return this.stagedImages.get(stageId);
  }
  stagedImageLimits() {
    return void 0;
  }
  attachContext(input: {
    source: 'panel';
    sourceId: string;
    title: string;
    content: string;
    truncated?: boolean;
  }) {
    this.attachedContextsMutable.push({
      source: 'panel',
      id: `${input.sourceId}:${this.attachedContextsMutable.length}`,
      sourceId: input.sourceId,
      title: input.title,
      content: input.content,
      chars: typeof input.content === 'string' ? input.content.length : 0,
      truncated: input.truncated ?? false,
    });
    this.attachedContexts = [...this.attachedContextsMutable];
    this.emit();
  }
  detachContext(id: string) {
    const index = this.attachedContextsMutable.findIndex((item) => item.id === id);
    if (index < 0) return;
    this.attachedContextsMutable.splice(index, 1);
    this.attachedContexts = [...this.attachedContextsMutable];
    this.emit();
  }
  // ── 本地报告 ───────────────────────────────────────────────────────
  pushLocal(
    title: string,
    lines: readonly string[],
    options: { readonly lineLimit?: number; readonly preserveWhitespace?: boolean } | undefined,
  ) {
    const time = Date.now();
    this.rows = [
      ...this.rows,
      {
        id: this.rowIds.value++,
        kind: 'local',
        text: title,
        time,
      },
    ];
    for (const line of lines) {
      this.rows.push({
        id: this.rowIds.value++,
        kind: 'local-output',
        text: options?.preserveWhitespace === true ? line : line.trim(),
        time,
      });
    }
    this.projectState.rows = this.rows;
    this.emit();
  }
  exportSession() {
    return null;
  }
  initWorkspace() {
    return null;
  }
  doctorInfo() {
    return [
      `backend: ${MOSS_BACKEND_LABEL}`,
      `session: ${this.sessionId === '' ? '(new)' : this.sessionId}`,
      `cwd: ${this.cwd}`,
      `model: ${this.model === '' ? '(unset)' : this.model}`,
      `provider: ${this.provider === '' ? '(unset)' : this.provider}`,
    ];
  }
  // ── MOSS 专属能力：全部不可用（UI 自动隐藏） ───────────────────────
  capabilities() {
    return MOSS_AGENT_CAPABILITIES;
  }
  commandCompletions(input: string) {
    const query = /^[\/、／]/u.test(input) ? input.slice(1).toLowerCase() : '';
    return this.commandList
      .filter((command) => command.name.toLowerCase().startsWith(query))
      .map((command) => ({
        ...command,
        replacement: `/${command.name}`,
        commandLine: `/${command.name}`,
      }));
  }
  async runExternalCommand(_name: string, _rawInput: string) {
    return void 0;
  }
  async runExternalCommandOutcome(_name: string, _rawInput: string) {
    return void 0;
  }
  get pluginScene() {
    return void 0;
  }
  openPluginScene(_id: string) {
    return false;
  }
  closePluginScene() {}
  async sideQuestion(_question: string) {
    return { answer: null, error: 'unsupported' };
  }
  backendChannels() {
    return void 0;
  }
  backendModes() {
    return void 0;
  }
  backendMcp() {
    return void 0;
  }
  backendInit() {
    return void 0;
  }
  backendGoals() {
    return void 0;
  }
  async editTimeline(_request: TimelineEditRequest): Promise<TimelineEditOutcome> {
    return { ok: false, reason: 'unavailable' };
  }
  async listPresets() {
    return [];
  }
  async switchPreset(_presetId: string) {
    return false;
  }
  async rewindTo(_row: ChatRow, _mode: string | null | undefined) {
    return null;
  }
  async promptRewind(_row: ChatRow) {
    return null;
  }
  async buildSessionTree() {
    return null;
  }
  async rewindToNode(_sessionId: string, _seq: number, _mode: 'rewind' | 'fork' | undefined) {
    return null;
  }
  async forkSession() {
    return false;
  }
  async describeCredential(_ref: string) {
    return void 0;
  }
  providerSetup() {
    return void 0;
  }
  async oauthProviderStatuses() {
    return void 0;
  }
  backendAuth() {
    return void 0;
  }
  settingsHost() {
    return void 0;
  }
  settingsSections() {
    return [];
  }
  subscribeSettingsSections(_listener: () => void) {
    return () => {};
  }
  async pluginsInfo(_args: string) {
    return [];
  }
  async pluginPanelBundles() {
    return [];
  }
  pluginPanelAvailable() {
    return false;
  }
  subscribePluginBundles(_listener: () => void) {
    return () => {};
  }
  async listSubagents(): Promise<string[]> {
    if (this.sessionId === '') return [];
    try {
      const response = await this.options.http.get<MossAgentBusSnapshotResponse>(
        '/api/agent-bus/snapshot',
        {
          query: { root: this.sessionId, limit: 200 },
        },
      );
      const rawMembers: readonly unknown[] = Array.isArray(response?.members)
        ? response.members
        : [];
      const members = rawMembers
        .map((item) => this.toAgentBusMember(item))
        .filter((item): item is PanelAgentBusMember => item !== void 0 && item.kind === 'subagent');
      if (members.length === 0) return ['暂无子代理活动'];
      return members.map((item) => {
        const mark =
          item.status === 'running'
            ? '*'
            : item.status === 'completed'
              ? '+'
              : item.status === 'failed'
                ? 'x'
                : '-';
        const task = item.task === '' ? '' : ` - ${item.task.slice(0, 40)}`;
        return `${mark} ${item.name} (${item.status})${task}`;
      });
    } catch {
      return [];
    }
  }
  agentViewRows() {
    return EMPTY_AGENT_VIEW_ROWS;
  }
  subscribeAgentView(_listener: () => void) {
    return () => {};
  }
  async dispatchBackgroundAgent(_prompt: string): Promise<AgentViewDispatchResult> {
    return { ok: false, reason: 'failed', error: 'unsupported' };
  }
  async stopBackgroundAgent(_sessionId: string) {
    return false;
  }
  async attachToAgent(_sessionId: string): Promise<ResumeResult> {
    return { ok: false, reason: 'failed', error: 'unsupported' };
  }
  async peekAgentSession(sessionId: string) {
    return this.previewSession(sessionId);
  }
  async backgroundCurrent(): Promise<BackgroundResult> {
    return { ok: false };
  }
  async replyToAgent(_sessionId: string, _text: string) {
    return false;
  }
  /** 供入口在退出时调用。 */
  exit() {
    this.options.requestExit?.();
  }
}
