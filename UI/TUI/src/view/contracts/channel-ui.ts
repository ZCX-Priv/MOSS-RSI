// UI/TUI/src/view/contracts/channel-ui.ts
/** 宿主拥有的进程内 Channel 契约。不导入运行时或上游模块。 */
import type { AgentCapabilities } from './channel-capabilities';
import type {
  CommandCompletion,
  FileCandidate,
  LocalCommand,
  RecapOutcome,
} from './channel-catalog';
import type {
  BrandSetting,
  JobGroupFoldMode,
  PageMarginSetting,
  ScrollGutterMode,
  SessionModeSpec,
  SpinnerMode,
  SplashFontSetting,
  StatusBarConfig,
  ToolBackground,
} from './channel-display';
import type { ChannelPanelData } from './channel-panels';
import type {
  ForeignImportOutcome,
  ForeignSessionRow,
  ForeignSource,
  PreviewEntry,
  SessionSummary,
  SessionTreeData,
  TuiRewindMode,
} from './channel-session';
import type {
  OAuthProviderStatus,
  OAuthSetupHost,
  ProviderSetupHost,
  SettingsHost,
  TuiSettingsSection,
} from './channel-settings';
import type {
  AgentStatus,
  AgentViewDispatchResult,
  AgentViewRow,
  AttachedContext,
  BackendChannelInput,
  BackendChannelOption,
  BackendModeOption,
  BackgroundJobState,
  BackgroundResult,
  ChannelCapabilities,
  ChannelCostReport,
  ChannelGoal,
  ChannelRateLimit,
  ChannelSceneMetadata,
  ChannelSelection,
  ChannelSessionRef,
  ChatRow,
  CompactionStatus,
  ComposerImageRef,
  ComposerSubmission,
  ContextBreakdown,
  ContextOccupancy,
  CredentialStatus,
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
} from './channel-view';
import type {
  TuiWorkspaceCommand,
  TuiWorkspaceCommandResult,
  TuiWorkspaceEntry,
  TuiWorkspaceTarget,
} from './channel-workspace';

/** 单个后端会话的登录界面（`TuiRuntime.backendAuth`）。 */
interface BackendAuthHost {
  /** 报告状态、呈现 OAuth，然后在登录或登出后重新连接。 */
  login(
    present: (
      oauth: OAuthSetupHost,
      provider: string,
    ) => Promise<'added' | 'updated' | 'deleted' | 'signed-out' | 'cancelled' | 'failed'>,
  ): Promise<void>;
  /** 仅移除此后端的主机 OAuth 凭证，绝不涉及其原生登录。 */
  logout?(): Promise<boolean>;
}

/** 为插件侧边面板投影的 bundle 条目。后端无关：
 *  只包含面板渲染的标量字段，不含宿主包类型。 */
export interface PluginPanelBundle {
  readonly name: string;
  readonly title: string;
  readonly version: string | undefined;
  readonly enabled: boolean;
  /** 当该 bundle 由用户安装（而非组合所拥有）时为 true。 */
  readonly installed: boolean;
  readonly removable: boolean;
  /** 当该 bundle 是安装提供的可选功能时为 true。 */
  readonly optional: boolean;
  readonly readOnlyReason: string | undefined;
  readonly error: { readonly code: string } | undefined;
  /** UI 分组提示。 */
  readonly group: 'extra' | 'experimental' | 'base';
  /** 此 bundle 贡献的加载器条目数。 */
  readonly rows: number;
  /** 此 bundle 应用的补丁覆盖数。 */
  readonly overrides: number;
}

/** 已绑定后端会话的中继配置文件管理。 */
export interface BackendChannelsHost {
  snapshot(): {
    readonly channels: readonly BackendChannelOption[];
    readonly activeId: string | undefined;
  };
  activate(id: string): { readonly ok: boolean; readonly restart: boolean };
  importFromSettings():
    { readonly option: BackendChannelOption; readonly restart: boolean } | undefined;
  save(input: BackendChannelInput): BackendChannelOption | undefined;
  remove(id: string): boolean;
  peekImport():
    { readonly baseUrl?: string; readonly tiers: Readonly<Record<string, string>> } | undefined;
}
export interface BackendModesHost {
  snapshot(): { modes: readonly BackendModeOption[]; currentIndex: number };
  set(id: string): Promise<boolean>;
}
interface BackendMcpHost {
  reconnect(name: string): Promise<boolean>;
  toggle(name: string, enabled: boolean): Promise<boolean>;
}
/** 已绑定会话的类型化 `goals` 能力（非 MOSS 会话上的
 *  `/goal`）：每次调用在后端接受变更后 resolve 为 true
 *  （目标本身以 `goal.change` 到达），在报告
 *  失败后 resolve 为 false。 */
interface BackendGoalsHost {
  set(objective: string, options?: { readonly tokenBudget?: number }): Promise<boolean>;
  pause(): Promise<boolean>;
  resume(): Promise<boolean>;
  clear(): Promise<boolean>;
}

/**
 * 屏幕渲染的公共通道接口：完整转录和实时
 * 状态快照（token、spinner、工作活动、目标、待办、已加载
 * 上下文）以及 TUI 可执行的每个操作（提交、引导、取消、
 * 回退、恢复、模型切换等）。实现修改内部状态
 * 并递增 `version`，使订阅的屏幕重新渲染。
 */
export interface TuiRuntime {
  /** 单调版本——每次变更递增，使屏幕可以重新渲染。 */
  readonly version: number;
  /**
   * 右侧栏 WebUI 对齐面板（任务摘要 / 文件 / 终端 / 智能体 / 文件变更）的数据与
   * 动作接缝；未提供时对应面板显示「当前后端不支持」。
   */
  readonly panelData?: ChannelPanelData;
  /**
   * 此通道背后是否存在活动会话。仅当启动会话仍在打开中或该打开失败后
   * 为 `false`：仍接受输入，但 composer 拒绝发送，且只运行纯本地命令
   * （`isBootSafeCommand`）。
   */
  readonly ready: boolean;
  /** 启动会话未能打开的原因（期间它保持未打开状态，
   *  占位符仍绑定）；一旦采纳某个会话即清除。 */
  readonly startupFailure: string | undefined;
  readonly rows: readonly ChatRow[];
  /** 来自 IDE 通道的实时编辑器选区（undefined = 无 IDE / 无选区 / 链路断开）。
   *  Protocol-2 推送携带编辑器缓冲区自身的文本；提交路径原样附加它，
   *  仅对 Protocol-1 推送回退为从磁盘读取文件。 */
  readonly selection: ChannelSelection | undefined;
  readonly status: AgentStatus | 'starting' | 'disposed';
  readonly sessionTitle: string;
  /** 每会话强调色名称（`/color`），未设置时为 ''——通过
   *  `session/color` 日志事件持久化，使其在 resume/rewind 后仍保留。渲染为
   *  提示输入框边框 + 会话标签 chip 强调色（cc/sessionColors）。 */
  readonly sessionColor: string;
  readonly agentId: string;
  /** 所绑定 agent 背后会话的身份。由会话作用域的
   *  消费者读取 —— 活动投影以会话为键，而这两个 id
   *  只是约定上相等（二者都生成为 `SessionId`），因此
   *  会话必须能自行命名，而不是从 agent 推断。 */
  readonly sessionId: string;
  /** TUI 拥有的 generation，每次活动 Agent 重新绑定时变化。 */
  readonly agentBindingGeneration: number;
  /** 绑定会话的跨后端身份（`backendId` + 后端自己的
   *  会话 id）；随每次重新绑定更新。 */
  readonly sessionRef: ChannelSessionRef;
  /** 绑定的后端会话支持什么，以纯数据表示：UI 隐藏
   *  能力缺失的命令和操作提示，而不是让它们
   *  失败。MOSS 会话支持 TUI 提供的一切。不同于
   *  {@link TuiRuntime.capabilities}，后者描述当前
   *  MOSS 代理的组装配载了什么（压缩、`/plan`、技能等）。 */
  readonly backendCapabilities: ChannelCapabilities;
  /** 后端自身报告的会话费用（MOSS 的
   *  `total_cost_usd`），后端未报告时为 undefined；
   *  此时状态行回退到其本地估算。 */
  readonly costReport: ChannelCostReport | undefined;
  /** 后端报告的订阅用量窗口
   *  `rate_limit_event`），未报告时为 undefined。 */
  readonly rateLimit: ChannelRateLimit | undefined;
  /** 已绑定会话存在早于已绘制转录的持久历史
   *  （压缩在恢复前将其截断）：“加载更早”即使在
   *  没有行被折叠时也显示，且 `loadOlder()` 会将其前置。 */
  readonly olderHistory: boolean;
  /** `moss-tui.recapOnOpen`（默认开启）：会话打开/恢复时自动将会话尾部
   *  总结为暗色的 AutoRecapRow。实时读取（设置服务），因此 `/settings`
   *  的更改会在下次切换会话时生效；无设置服务 → 开启。 */
  readonly autoRecapOnOpen: boolean;
  /** 此挂载注册所在的设置命名空间——Config 所有者的
   *  Loader id（参见 `resolveSettingsNamespace`），而非固定插件名，
   *  因此支持自定义挂载 id。通过 `describe()`/`listNamespaces()`
   *  查找 TUI 分区的读取点必须匹配此值；
   *  字面量 `'moss-tui'` 会静默错过每个非默认挂载。 */
  readonly settingsNamespace: string;
  /** 解析后的模型 id（来自插件配置）。 */
  readonly model: string;
  /** 当通道映射表明运行时回显的 id 并非实际处理请求的模型时，
   *  实时模型的显示名称（中继通道会
   *  回显请求的 id；backends/MOSS/modelEnv.ts 会从用户的
   *  ANTHROPIC_*_MODEL 环境变量加上本地 model-names.json 解析它）。
   *  存在时 UI 渲染它而不是 `model`；归因和
   *  匹配继续使用 `model`。 */
  readonly modelDisplay: string | undefined;
  /** 活动代理的提供方路由。 */
  readonly provider: string;
  /** 原始 配置文件 `provider` 键（未设置时为 undefined）——
   *  启动时固定，`/reload` 绝不能覆盖。 */
  readonly configuredProvider: string | undefined;
  /** 原始 配置文件 `model` 键（未设置时为 undefined）。 */
  readonly configuredModel: string | undefined;
  /** 显式的 配置文件 `preset`（undefined = 名单默认值胜出）——`/reload`
   *  不得覆盖静态部署选择。 */
  readonly configuredPreset: string | undefined;
  /** 显式的 配置文件 `activityFrames`（undefined = 偏好/默认值生效）。 */
  readonly configuredActivityFrames: string | undefined;
  /** 配置文件 中显式的 `lang`（undefined = 以 settings/lang.json 为准）。 */
  readonly configuredLang: string | undefined;
  /** 会话助手消息的累计 token 总数。 */
  readonly tokens: TokenUsage;
  /** 本会话主会话用量按模型分桶（费用估算输入）。与 `tokens` 并行累计，
   *  既有 `tokens` 语义与显示不变；会话中途换模型时历史用量留在原模型桶。 */
  readonly mainCost: SessionCostByModel;
  /** 子代理 durable 用量按 (provider, model) 分桶快照（费用估算输入）。 */
  readonly subagentCost: readonly SubagentCostEntry[];
  /** 会话的工作目录。 */
  readonly cwd: string;
  /** 面向用户的 cwd（远程 POSIX 路径/URI，而非主机别名）。 */
  readonly displayCwd: string;
  /** 会话打开后移动到的目录（MOSS 的 `working_directory`
   *  工具、worktree）。`cwd` 仍是项目目录；undefined = 从未记录。 */
  readonly workingDirectory: string | undefined;
  /** 当前 git 分支，当 cwd 位于 git 工作树内时。 */
  readonly gitBranch: string | undefined;
  /** 在 turn/start 与 turn/end 之间为 true——驱动工作 spinner。 */
  readonly working: boolean;
  /** 此会话历史正在进行的压缩；没有运行时为 undefined
   *  （参见 {@link CompactionStatus}）。必填且可为 undefined 而非
   *  可选：效果清单映射 `keyof TuiRuntime`，而
   *  可选成员会用 `undefined` 拓宽键联合，从而破坏
   *  清单自身的 `Record` 约束。 */
  readonly compaction: CompactionStatus | undefined;
  /** 当用户请求的中止（Ctrl+C/Esc 中断）尚未收敛时为 true——
   *  还没有 turn/start 或 turn/end 使被中止的回合退役。
   *  Chat 使用它，以便中止卡住时再次按 Ctrl+C 可强制退出。 */
  readonly cancelPending: boolean;
  /** 工作时加载动画应呈现的阶段。 */
  readonly spinnerMode: SpinnerMode;
  /** 本回合以文本流式输出的字符数（供给 spinner 的 token 计数器）。 */
  readonly responseChars: number;
  /** 本轮次仍在进行中的工具调用数。 */
  readonly activeToolCount: number;
  /** turn/start 的挂钟毫秒时间（加载动画计时器）。 */
  readonly turnStart: number;
  /** 最后一条用户提示文本（粘性标题 + 状态栏）。 */
  readonly lastUserText: string;
  /** 瞬态通知，最新的在最后。 */
  readonly notifications: readonly NotificationItem[];
  /** 适配器公布的模型路由上下文容量（已知时）。 */
  readonly contextWindow: number | undefined;
  /** 最新请求头的推理 effort，适配器设置时存在。 */
  readonly reasoningEffort: string | undefined;
  /** 当前路由的推理 effort 级别 id，低 → 高（最后一项
   *  是最高档）。供最高档触发的 UI（effort ignition）使用。 */
  readonly effortLevels: readonly string[] | undefined;
  /** 最近一次请求的用量（上下文占比 + 缓存命中来自这里，而非累计总量——
   *  每次请求的输入就是上下文）。`at` 是产出消息的事件时间，因此引用该请求
   *  的读数可以说明测量时间。 */
  readonly lastUsage:
    | { input: number; output: number; cacheRead: number; cacheWrite: number; at: number }
    | undefined;
  /** 最近一个已结束轮次的账本：该轮用量汇总、重试次数、时间跨度、
   *  model/effort。保留到下一轮结束，使页脚的轮次小摘要能在下一轮运行时
   *  读取它而不混淆两者。任何轮次结束之前为 undefined。 */
  readonly turnUsage: TurnUsageSummary | undefined;
  /** 最近结束的轮次如何关闭，在每次轮次结束时直接由
   *  `turn.end.reason` 投影。有意与
   *  {@link turnUsage} 分离：该账本仅由报告了
   *  使用量的轮次发出，否则没有使用量的失败或取消轮次会让
   *  上一轮的结果继续保留（或者在首轮时什么都没有）。
   *  下一轮开始时清除。 */
  readonly turnOutcome: TurnOutcome | undefined;
  /** 自当前绑定以来的实时结束；排除重放并在渲染批处理中保留。 */
  readonly liveTurnEnds: number;
  /**
   * 上下文占用——页脚 `ctx` 字段、分段上下文条、工作活动行的 `⚠ ctx N%` 前缀、
   * `/tokens` + `/status` 以及上下文偏低警告的唯一事实来源。读取自 MOSS 自身的
   * `contextPressure` 会话投影（`projectedTokens ?? pressureTokens`，
   * 与 Web UI 显示的同一个数值），并由该投影的变更推送刷新——绝不在每次渲染时折叠计算。
   *
   * 仅在尚无任何信息时为 `undefined`：还没有请求且还没有计量器（一个
   * 裸 `配置文件` 组合）。{@link ContextOccupancy.source} 说明是哪条路径给出的答案；
   * 关于与官方“什么都不渲染”行为的刻意偏离，见 `view/context-occupancy.ts`。
   *
   * 采用“必需且可为 undefined”而非可选，与 `compaction` 一致：
   * `view/contracts/ui-policy.ts` 中的 effect 清单遍历
   * `keyof TuiRuntime`，可选成员会扩大该联合类型。
   */
  readonly contextOccupancy: ContextOccupancy | undefined;
  /**
   * 占用总量由什么组成，来自同一计量器单元的 `contextBreakdown` 投影
   * （系统提示 / 请求信封工具模式 / 其余所有）。分段条将其与 {@link contextSegments}
   * 连接以加权其五个填充；当挂载的计量器不发布组成信息时为 `undefined`，
   * 此时条仅使用那些估算值。
   *
   * 从不是总量：只有 {@link contextOccupancy} 的分子回答窗口有多满
   * （见该类型自身的文档）。
   */
  readonly contextBreakdown: ContextBreakdown | undefined;
  /**
   * 屏幕上会话的 Agent Team（当会话是团队成员时，
   * 为其 Lead 的名册和任务板）。没有团队时为 `undefined`：
   * 后端没有团队，或团队仅是其隐式 Lead。
   */
  readonly team: TeamView | undefined;
  /**
   * 屏幕所示会话的任务时间线（MOSS：可选 timeline
   * bundle 的 `timeline` 会话投影）。当后端未发布任何内容时为 `undefined` ——
   * 该 bundle 关闭，或后端没有时间线。
   * 与 `team` 出于相同的清单原因，属于 required-and-undefined。
   */
  readonly timeline: TimelineView | undefined;
  /**
   * 会话的工具调用所指向的非本地执行主机（MOSS：
   * `workingDirectoryHost` 投影）。在本地运行时为 `undefined`。
   */
  readonly executionHost: ExecutionHost | undefined;
  /** 当前/最后回合响应的每秒输出 token 数，已知时存在。 */
  readonly tps: number | undefined;
  /** 每轮 tps 采样（迷你折线历史），最旧在前。 */
  readonly tpsSamples: readonly { tps: number; at: number }[];
  /** 工作活动指示器预设名称（`MOSS`/`moon`/…/`random`）。 */
  readonly activityFrames: string | undefined;
  /** Edit/Write diff 展示偏好（`auto`/`split`/`unified`）。 */
  readonly diffLayout: 'auto' | 'split' | 'unified';
  /** 思考块显示（`preview` = 每步 2-3 行实时流 + 折叠；
   *  `full` = 展开直到回合结束）。 */
  readonly thinkingFold: 'preview' | 'full';
  /** 连续后台作业卡片的分组/折叠（设置项 `moss-tui.jobGroupFold`）：
   *  `auto` 将已稳定的 3 个及以上卡片折叠为其摘要行，`always` 折叠任意
   *  2 个及以上的卡片，`never` 从不自动折叠（点击标题仍可手动折叠单个连续组）。 */
  readonly jobGroupFold: JobGroupFoldMode;
  /** 实时工具卡片的背景处理。 */
  readonly toolBackground: ToolBackground;
  /** 全屏转录右侧边栏显示的内容（设置项
   *  `moss-tui.scrollGutter`：turn 时间线 / 比例滚动条 /
   *  无）。 */
  readonly scrollGutter: ScrollGutterMode;
  /** 根页面内边距（设置 `moss-tui.pageMargin`）：预设名
   *  （`none` / `slim` / `normal`（默认）/ `roomy`）或自定义 `NxM`
   *  规格（每侧列数 × 上下行数）使整个 UI 从
   *  终端边缘内缩——没有自身视口内边距的终端（裸
   *  WSL、tmux、SSH）否则会紧贴屏幕边框。 */
  readonly pageMargin: PageMarginSetting;
  /** 终端卡片头部折叠（设置项 `moss-tui.foldTerminalCommand`）：
   *  将多行命令标题折叠为其第一行 + 计数提示。 */
  readonly foldTerminalCommand: boolean;
  /** transcript 中的轮次用量账本行（设置项 `moss-tui.turnUsageRow`，
   *  默认关闭）：结束每个轮次的那条低调右对齐行。
   *  仅用于显示：账本本身始终为 `turnUsage`、/tokens、/status 和页脚悬停
   *  而收集。 */
  readonly turnUsageRow: boolean;
  /** 会话名 chip 是否显示在提示框顶边的右侧
   *  （设置项 `moss-tui.promptSessionLabel`；默认关闭）。 */
  readonly promptSessionLabel: boolean;
  /** 全屏草稿编辑器是否启用（设置项
   *  `moss-tui.expandEditor`；默认开启）——门控 ⛶ 交互入口和
   *  expandEditor 快捷键。 */
  readonly expandEditor: boolean;
  /** 平滑流式显现（设置项 `moss-tui.smoothStreaming`，默认开启）：
   *  实时到达的助手文本、展开的 thinking 和工具调用正文以约 30fps 的显现
   *  节奏绘制，而不是随每次 provider 突发而跳跃。 */
  readonly smoothStreaming: boolean;
  /** 实时状态页脚的可见性和紧凑度偏好。 */
  readonly statusBar: Readonly<StatusBarConfig>;
  /** 头部启动画面的大字字体（设置项 `moss-tui.splashFont`）：
   *  `daily`（默认值）按本地日期轮换，其他 id 固定该字体——
   *  注册表参见 `components/splashFonts.ts`。 */
  readonly splashFont: SplashFontSetting;
  /** 品牌外观（设置项 `moss-tui.brand`）：`auto`（默认值）跟随
   *  当前活动后端——MOSS 统一使用品牌默认主题；其他值固定一种外观。
   *  参见 `branding.ts`。 */
  readonly brand: BrandSetting;
  /** 应用品牌外观变更（见公开的 Channel 类型）。 */
  setBrand(setting: BrandSetting): void;
  /** Minimal UI (settings key `moss-tui.minimal`, labeled 极简界面 /
   *  "Minimal UI"): no header splash, no emoji glyphs, no decorative colors;
   *  code highlight and tool colors stay. This is the INTERFACE switch and
   *  has nothing to do with the kernel's agent preset `minimal` (极简模式 /
   *  "Minimal"), which changes the model-facing tool catalog. */
  readonly minimalUi: boolean;
  /** @deprecated {@link minimalUi} 重命名前的别名；读取同一个标志。
   *  保留是因为插件场景通过 `TuiSceneProps.channel`（已发布的接口面）
   *  接收此端口。请使用 `minimalUi`。
   *
   *  移除计划：v0.13——重命名与弃用别名首次发布于
   *  v0.12.0，从而按 `docs/plugins.md` 对冻结接缝的承诺，留出一个已发布的
   *  次版本弃用窗口。在 v0.13 中删除 `minimal`（以及下方的
   *  `setMinimal()`，还有 `view/contracts/ui-policy.ts` 中的
   *  `'setMinimal': 'mutate'` 行），前提是完成一次具体审计：
   *  扫描场景插件的消费面——本仓库的 `src/**`
   *  再导出，以及 moss-tui-ecosystem 组织内通过 `TuiSceneProps.channel`
   *  触达的每个插件——查找对 `.minimal` 的读取或对
   *  `.setMinimal(` 的调用。零消费者命中 → 在 v0.13 删除；若在该节点
   *  发现命中，则在同一版本中迁移，而不是再次推迟移除。 */
  readonly minimal: boolean;
  /** 是否显示工作活动行（config.activity）；该行
   *  本身从插件的会话投影读取，而非此端口。 */
  readonly activityEnabled: boolean;
  /** 分段上下文栏行是否显示在状态页脚中
   *  （config.contextBar；状态/模式行不受影响）。 */
  readonly contextBarEnabled: boolean;
  /**
   * 当前同一会话的目标投影（当存在目标时）。从会话日志中的
   * 持久化目标事件实时推导——顶层
   * `goal/change` 快照（每次目标变更都会追加一个）加上
   * 推进计数器的目标来源续跑轮次——因此该
   * 快照能实时跟踪创建/编辑/暂停/恢复/完成/阻塞/清除，
   * 并在恢复/回溯时正确重放。
   */
  readonly goal: ChannelGoal | undefined;
  /**
   * 最新的待办列表快照（`todo/write` 整表事件，后写
   * 覆盖先写）。仅日志的 UI 状态，实时更新并在重放时更新。
   */
  readonly todos: readonly TodoPanelItem[];
  /**
   * 此代理的新对话将加载的上下文快照
   * （系统提示章节、动态上下文、工作区指令、技能
   * 目录、工具），在启动时及每次代理切换时计算。加载中
   * 或无法组装快照时为 `undefined`——启动
   * 面板在它到达前保持隐藏。
   */
  readonly loadedContext: LoadedContext | undefined;
  /**
   * 在模型工作时提交、尚未被某个回合认领的消息
   * （`steer` → 运行中回合的下一个步骤边界，`followup` →
   * 回合结束后）。由代理收件箱事件驱动。
   */
  readonly pending: readonly PendingMessage[];
  /**
   * 生效的斜杠命令：内置本地命令加上从 MOSS 命令注册表合并的插件注册命令
   * （plan/goal/……）。注册表是外部名称的真相来源——插件不会遮蔽任何东西；
   * 名称冲突时本地命令优先。
   */
  readonly commandList: readonly LocalCommand[];
  /** 上下文感知的斜杠补全，包括插件子命令。 */
  commandCompletions(input: string): readonly CommandCompletion[];
  /**
   * 当前 agent 的构成实际提供的能力（压缩、裁剪、
   * 问卷、技能，以及 `/compact` 和 `/plan` 所走的路由），
   * 每项事实的证据记录在
   * `view/runtime/capabilities.ts` 中。
   *
   * 通过 agent 自身的预设作用域链从实时服务解析——
   * 绝不来自预设 id 表——因此把某项服务加回来的用户预设
   * 无需修改消费者即可获得完整功能集。消费者用它
   * 带理由地拒绝，而不是在使用时失败，并在帮助和 `/`
   * 补全中标记缺少某项能力的条目。
   */
  capabilities(): AgentCapabilities;
  /**
   * 针对实时代理运行插件注册的斜杠命令（MOSS
   * `moss-commands` 注册表）：记录 `command/run`/`command/done` 并返回
   * 处理程序的结果文本——处理程序静默成功时为 `''`，
   * 注册表没有该命令时为 `undefined`（调用方回退
   * 到将该行发送给模型）。
   */
  runExternalCommand(
    name: string,
    rawInput: string,
    images?: readonly ComposerImageRef[],
  ): Promise<string | undefined>;
  /** 拥有草稿的输入框所用的详细配套接口。`undefined` 表示
   * 注册表已不再有该命令，因此草稿保持不动。 */
  runExternalCommandOutcome(
    name: string,
    rawInput: string,
    images?: readonly ComposerImageRef[],
  ): Promise<ExternalCommandOutcome | undefined>;
  /**
   * 当前替换对话的插件注册全屏场景（`moss-tui-scenes`
   * 运行时），若有。聊天屏幕渲染其组件而非转录
   * ——与轨迹场景相同的整终端处理——并将键盘交给它；
   * `undefined` 时正常渲染
   * 对话。
   */
  readonly pluginScene: ChannelSceneMetadata | undefined;
  /**
   * 按 id 打开已注册的插件场景。插件命令处理函数通常
   * 直接调用运行时（`ctx.tuiScenes.open`）；此透传让
   * 宿主侧 UI 代码无需接触 配置文件 服务即可做同样的事。
   */
  openPluginScene(id: string): boolean;
  /** 关闭打开的插件场景（若有；否则为空操作）。 */
  closePluginScene(): void;
  /** 侧问：无工具单轮 LLM 调用，复用当前会话上下文；结果不落 session log。 */
  sideQuestion(
    question: string,
    options?: { signal?: AbortSignal; onText?: (delta: string) => void },
  ): Promise<{ answer: string | null; error?: string }>;
  /**
   * 此应用按内容类型对上下文的估算——分段条五个填充背后的权重
   * （计量器自身的组成见 {@link contextBreakdown}，存在时优先）。
   * 从不是总量：条的长度和读数来自 {@link contextOccupancy}，
   * `barSegments` 只用这些数字加权该权威跨度（其消息侧，或在无计量器值时
   * 使用整个组成）。
   */
  readonly contextSegments: {
    system: number;
    prompt: number;
    assistant: number;
    thinking: number;
    tools: number;
  };
  /** 当前会话派生的活跃子代理。 */
  readonly subagents: readonly SubagentState[];
  /** 原生控制操作；不可用的提供方安全地返回 false。 */
  readonly subagentControl: SubagentControl;
  /**
   * 当前会话的后台作业（`run_in_background` 工具工作），从 MOSS 作业
   * 注册表实时跟踪。组合中没有作业服务时为空。驱动 `/jobs` 面板、
   * transcript 作业卡片和状态行标签。
   */
  readonly backgroundJobs: readonly BackgroundJobState[];
  /** 以后台任务所属代理的权限取消该任务。 */
  readonly jobControl: JobControl;
  subscribe: (listener: () => void) => () => void;
  /** 当前 composer 代数。异步粘贴续体在 I/O 前捕获它，
   *  且不得修改其他会话的草稿。 */
  stagedImageGeneration(): number;
  /** 校验并持久化粘贴的图片，返回其提示占位符。 */
  stageImage(input: StagedImageInput): Promise<string>;
  /** 草稿安全的输入框配套接口：将持久化绑定到一个会话 epoch，
   * 并返回一个不透明能力，其可见标签归 Prompt 所有。 */
  stageComposerImage(input: StagedImageInput, generation: number): Promise<StagedImageHandle>;
  /** 某个能力在当前输入组件会话中是否仍有效。 */
  hasStagedImage(stageId: string): boolean;
  /** 撤销为已不存在的草稿暂存的能力。
   * 持久附件存储仍按内容寻址；此处仅释放
   * 可编辑编辑器的查找表及其预览门面。 */
  discardStagedImage(stageId: string): void;
  /** 某个不透明能力背后的暂存图像，与转录行使用相同的
   *  惰性读取外观；被淘汰或清除后为 undefined。 */
  stagedImage(stageId: string): TranscriptImage | undefined;
  /** 配置档的图片粘贴限制，供必须在读取字节之前
   *  就限定工作量的调用方使用（Finder 路径是不可信输入）。当组合中没有
   *  附件服务时为 undefined。 */
  stagedImageLimits():
    | {
        readonly maxImageBytes: number;
        readonly maxImagesPerMessage: number;
        readonly maxImageDimension: number;
        readonly maxImagePixels: number;
      }
    | undefined;
  /**
   * 侧边面板为下一次提交暂存的上下文（"Send to Chat"，
   * 侧边面板设计 §6.7），最旧的在前。输入框在输入行上方为每个
   * 条目渲染一个芯片；捕获它们的提交会消费并
   * 清空列表，且每个会话级重置（恢复/回退/新建/
   * 模型切换）都会随其他会话投影一起清空它。
   */
  readonly attachedContexts: readonly AttachedContext[];
  /**
   * 将一个面板上下文暂存到输入区。正文在暂存时会限制在共享的
   * `MENTION_MAX_FILE_CHARS` 上限内（`truncated` 记录
   * 截断；调用方重新暂存已截断的快照时会将其传回，
   * 而不是让截断后的正文被当作完整正文读取），并且重复的
   * `sourceId` + `title` 会替换现有条目，而不是堆叠
   * 第二个标签。
   */
  attachContext(input: {
    source: 'panel';
    sourceId: string;
    title: string;
    content: string;
    truncated?: boolean;
  }): void;
  /** 按其 `id` 丢弃一个已暂存上下文（未知 id 为空操作）。 */
  detachContext(id: string): void;

  submit(text: string, images?: readonly ComposerImageRef[]): void;
  /**
   * 将消息 steer 进正在运行的 turn：在
   * 下一个步骤边界注入，agent 继续运行而不中止。
   */
  steer(text: string, images?: readonly ComposerImageRef[]): void;
  /** 将待处理消息从收件箱取回（Alt+Up）以重新编辑。 */
  removePending(id: string): boolean;
  /** 中止进行中的 turn（工作期间按 `Ctrl+C`）。只要 `cancelPending`
   *  保持 true 就说明中止尚未收敛；在该窗口内再次按
   *  Ctrl+C 时 Chat 会强制退出。 */
  cancel(): void;
  /** 中止进行中的回合并立即处理 `texts`（在队列有输入时按
   *  Ctrl+Enter）：中止稳定后每个文本都会作为 followup 重新入队，
   *  因此新回合会立即开始。返回入队的数量。 */
  interruptAndDeliver(inputs: readonly (string | ComposerSubmission)[]): number;
  /** 有排队输入时按 Esc：中止轮次并将排队的预览停驻为
   *  停靠区，与 MOSS 一样。后端会随中止的轮次丢弃其排队副本，
   *  在用户发送停靠区（⏎ / `deliverDocked`）或撤回条目
   *  （Alt+↑ / ↑ 编辑器）之前，不会有任何东西重新投递它们。
   *  返回停靠的数量；0 表示没有新的内容被停驻（调用方
   *  仍可 `cancel`）。 */
  interruptAndDock(): number;
  /** 立即投递所有停靠的排队消息（空草稿时按 ⏎），按 FIFO、恰好一次。
   *  仍在等待中断回执裁定的行会保持停靠，因为它们的后端副本仍可能运行；
   *  该调用会通知有多少条被暂留。返回已发送的数量。 */
  deliverDocked(): number;
  /**
   * 无损交换：在一次队列写入中，将停靠行 `id` 撤回输入框，并把实时草稿
   * （文本 + 暂存图像）作为新的停靠行停放在待处理尾部。不发送任何内容，
   * 也不丢失撤销历史。后端从未见过停放的草稿，因此它位于中断回执围栏之外：
   * 正在结算的回执不得将其取消停靠。
   * 当 `id` 不再是停靠行（期间被认领、丢弃或取消停靠），或未结算的中断回执
   * 仍占用该行时返回 false。
   */
  swapDockedForDraft(
    id: string,
    draft: { text: string; images?: readonly ComposerImageRef[] },
  ): boolean;
  /** 将没有任何后端持有的输入（/restart 会承接上一进程的
   *  队列，其图像会重新暂存）作为已持有、未投递的停靠行
   *  停靠在待处理尾部，并附上提示。在用户发送
   *  停靠区之前不会发送任何内容。返回持有的数量；空白文本会跳过。 */
  holdInputs(inputs: readonly (string | ComposerSubmission)[]): number;
  /** 将对话回退到过去的用户消息（双 Esc 回退）：
   *  通过该消息分叉会话，换入新代理，并
   *  返回消息文本以供重新编辑——不可写时返回 `null`。
   *  `mode` 是用户选择的插件提供的回退模式
   *  （tui/rewind-prompt 接缝），普通对话回退时为 null。 */
  rewindTo(row: ChatRow, mode?: string | null): Promise<string | null>;
  /**
   * 回退决策提示（tui/rewind-prompt 事件）：在选择器确认
   * 消息时、确认面板渲染之前询问。'cancel' 否决回退
   * （原因已通过 toast 提示），`{ modes }` 为确认面板添加插件
   * 选项，null 表示无意见（普通确认）。
   */
  promptRewind(row: ChatRow): Promise<{ modes: readonly TuiRewindMode[] } | 'cancel' | null>;
  /**
   * /tree 屏幕的会话家族树：
   * 实时会话的完整谱系——祖先、兄弟、后代——
   * 跨分叉会话拼接成一棵消息级树。当会话持久化
   * 不可用或家族加载期间实时会话已切换时，返回 `null`
   * （并发出通知）。
   */
  buildSessionTree(): Promise<SessionTreeData | null>;
  /**
   * 会话树分叉：`rewind` 丢弃选中的用户回合（其提示
   * 作为返回文本返回），`fork` 保留选中的条目。`seq` 是
   * 树条目在 `sessionId` 日志内的源事件 seq；`sessionId` 可以
   * 是任何家族成员（采用已失效分支会在选中点分叉它）。
   * Null = 被拒绝（通道已通知原因）。
   */
  rewindToNode(sessionId: string, seq: number, mode?: 'rewind' | 'fork'): Promise<string | null>;
  /** `/fork`：在当前会话末端将其分叉为一个持久化副本，
   *  用户通过 `/resume` 进入——实时会话保持运行不受影响。 */
  forkSession(): Promise<boolean>;
  /** 将实时 agent 切换到持久化会话，并回放其历史。 */
  resumeTo(sessionId: string): Promise<ResumeResult>;
  /** 开始新对话（`/new`）：全新的 agent + 会话，
   *  记录清空，恢复标记遗忘。 */
  newSession(): Promise<boolean>;
  /** 由 TUI 和可选提供者贡献的工作区目标。 */
  listWorkspaces(): Promise<readonly TuiWorkspaceTarget[]>;
  /**
   * 持久工作区注册表，保持自身顺序。
   *
   * 工作区主页面的侧边栏由此构建（而非
   * `listWorkspaces`）：这是用户实际注册进入的账本，因此
   * 每个工作区都存在条目——包括会话全部
   * 消失、目录已删除或从未有过会话的工作区。
   */
  listWorkspaceRegistry(): Promise<readonly TuiWorkspaceEntry[]>;
  /** 移除工作区注册；目录及其会话日志保留。 */
  removeWorkspace(path: string): Promise<boolean>;
  /** 重命名拥有 `path` 的持久工作区（仅标题；路径不可变）。 */
  renameWorkspaceAt(path: string, title: string): Promise<boolean>;
  /** 解析绝对路径、文件 URL 或提供商 URI。 */
  resolveWorkspace(reference: string): Promise<TuiWorkspaceTarget | undefined>;
  /** 在所选工作区中启动新会话。 */
  switchWorkspace(target: TuiWorkspaceTarget): Promise<boolean>;
  /** 重命名当前的持久工作区。 */
  renameWorkspace(title: string): Promise<boolean>;
  /** 提供方拥有的工作区子命令。 */
  workspaceCommands(): readonly Pick<TuiWorkspaceCommand, 'name' | 'aliases' | 'description'>[];
  runWorkspaceCommand(name: string, input: string): Promise<TuiWorkspaceCommandResult | undefined>;
  /** 切换实时模型（`/model` 选择器）：在同一会话上选择下一个请求的
   *  路由；其 ID、历史和 agent 保持不变。 */
  switchModel(provider: string, model: string): Promise<boolean>;
  /** 实时路由的 effort 等级 + 适配器默认值，用于 `/effort` 滑块；
   *  不支持/不可用时通知后 `efforts` 为空。当梯级是 CLI 标准的兼容性提议
   *  （模型行未声明自身层级）时 `levelsFallback` 为 true——滑块将其标记为如此，
   *  而不是暗示这是模型的列表。带路由时，为 `/model` 预览该模型而不改变实时状态，
   *  也不发出 unsupported/single-tier 通知。 */
  listEfforts(route?: { provider: string; model: string }): Promise<{
    efforts: readonly EffortOption[];
    defaultEffort: string | undefined;
    levelsFallback?: true;
  }>;
  /** 按 id 设置一个 effort 级别（对照适配器列表校验）；
   *  id 不可用时返回 false 并发出通知。持久化方式同旧的
   *  Shift+Tab 循环（~/.moss/tui/effort.json）。 */
  setEffort(id: string): Promise<boolean>;
  /** 重新设定未来会话的默认推理强度（配置文件 `effort` → 持久化的
   *  /effort 选择 → 适配器默认值）。当当前代理的路由提供该级别时，
   *  也会重新固定它，使变更在其下次请求时生效。 */
  setDefaultEffort(id: string | undefined): void;
  /** 当前生效的会话模式（从会话日志匹配，或
   *  Shift+Tab 最后应用的那个）。 */
  readonly mode: SessionModeSpec;
  /** `mode` 在配置循环中的索引；0 是未标记的基础模式。 */
  readonly modeIndex: number;
  /** Shift+Tab：前进到下一个已配置的会话模式。 */
  cycleMode(): Promise<void>;
  backendChannels(): BackendChannelsHost | undefined;
  backendModes(): BackendModesHost | undefined;
  backendMcp(): BackendMcpHost | undefined;
  /** 后端拥有的 `/init`；MOSS 保留其同步 initWorkspace 路径。 */
  backendInit(): { run(): Promise<boolean> } | undefined;
  /** 具有类型化 `goals` 能力的会话上的 `/goal`；否则为
   *  undefined（MOSS 的 /goal 是其命令注册表行）。 */
  backendGoals(): BackendGoalsHost | undefined;
  /**
   * 通过后端自身的时间线服务对会话任务时间线应用一次用户编辑
   * （优先级、暂停或继续请求、讨论备注、树移除）。
   * 请求或备注也会发布到对话中，与 Web 客户端
   * 一样。从不抛出异常：服务缺失、会话繁忙或
   * 后端拒绝都会解析为 `{ ok: false }`。
   */
  editTimeline(request: TimelineEditRequest): Promise<TimelineEditOutcome>;
  /** 读取官方权限预设名册和当前身份。 */
  permissionPresets(): PermissionPresetSnapshot;
  /**
   * TUI 侧的权限预设切换：驱动持久的 `permission/preset` 路径
   * （与该命令驱动的处理器相同）。当持久身份确认目标时解析为 true。
   * 绝不透传给模型。
   */
  runPermissionPreset(name: string): Promise<boolean>;
  /** 当前会话运行所用的预设（issue #8），在创建/恢复时从其
   *  日志解析；未挂载名册时为 undefined。 */
  readonly agentPreset: string | undefined;
  /** 名单为 `/preset` 选择器提供的预设（无名单时为空）。 */
  listPresets(): Promise<readonly PresetOption[]>;
  /** 切换 agent 预设（`/preset`）：空白会话会就地
   *  替换组合（官方 `recompose` + 记录 `agent-preset/selected`）；已
   *  启动的会话会被锁定，因此该选择改为作为未来会话的默认值
   *  持久化。当名册缺失、id
   *  未知/损坏，或当前有回合正在运行时返回 false。 */
  switchPreset(presetId: string): Promise<boolean>;
  /** 重置可见的对话记录（`/clear`）。 */
  clear(): void;
  /**
   * 从会话日志重新渲染早于当前内存窗口的行（超出 {@link ChannelState.rows}
   * 上限的行会被折叠收起；此操作将其恢复以供查看）。返回恢复的行数；
   * 若整个日志已全部物化则返回 0。
   */
  loadOlder(): number;
  /** 在提示输入上方推送一条临时通知。返回一个
   *  提前关闭句柄（自动超时仍作为兜底运行）。 */
  notify(
    text: string,
    options?: { color?: NotificationItem['color']; timeoutMs?: number },
  ): () => void;
  /** 切换工作活动指示器预设（`/activity`）：校验名称、将其持久化到
   *  `~/.moss/tui/working-activity.json`，并立即重新渲染指示器；
   *  名称未知或偏好无法写入时返回 false。 */
  setActivityFrames(name: string): boolean;
  /** 所有已注册 provider 路由公布的模型（LLM 服务缺失时为空）。 */
  listModels(): Promise<readonly LlmModelInfo[]>;
  /** 相同路由的提供方显示标识（选择器分组标签）。 */
  listProviders(): Promise<readonly LlmProviderInfo[]>;
  /** 丢弃 `/model <provider/id>` 补全缓存，使下一次 `/model ` 重新获取反映
   *  provider 目录的变化（`/provider` 的增/改/删、OAuth 登录/登出）——
   *  与选择器每次打开时重新获取已提供的一致性相同。 */
  invalidateModelCompletion(): void;
  /** 当前 agent 的完整技能目录，用于 `/skills`（issue #204）—— 名称、
   *  描述、调用标志和来源桶。注册表读取失败或不完整时为
   *  Undefined（选择器显示错误）；仅当未挂载注册表或
   *  它确实为空时才为空。 */
  listSkills(): Promise<readonly SkillInfo[] | undefined>;
  /** 用于登录状态展示的安全凭据元数据；无该服务时为 undefined。 */
  describeCredential(ref: string): Promise<CredentialStatus | undefined>;
  /** `/provider` 向导的运行时能力，基于设置 /
   *  凭据 / llm 接缝；当组合缺少它们时为 undefined
   *  （不带 moss-base 服务的裸 配置文件 启动）。 */
  providerSetup(): ProviderSetupHost | undefined;
  /** 来自已挂载的 moss-auth 风格插件的 OAuth 登录状态；没有该插件时为
   *  undefined，使登录状态展示与之前完全一致。 */
  oauthProviderStatuses(): Promise<readonly OAuthProviderStatus[] | undefined>;
  /**
   * 绑定后端会话自身的登录（状态行、在宿主 OAuth 登录中预选后端
   * provider、用新凭证重连）；对 MOSS 会话为 undefined，其登录状态
   * 报告 MOSS 凭证。
   */
  backendAuth(): BackendAuthHost | undefined;
  /**
   * `/settings` 界面的运行时能力，基于 settings / credentials 接缝；
   * 组合中缺少设置服务时为 undefined（此时界面将插件区块渲染为不可用，
   * 命名空间为只读）。
   */
  settingsHost(): SettingsHost | undefined;
  /** 来自 `tuiSettingsSections` 接缝的插件声明设置节
   *  （接缝或所有提供者缺失时为空）。 */
  settingsSections(): readonly TuiSettingsSection[];
  /** 订阅设置分区的注册/注销事件。 */
  subscribeSettingsSections(listener: () => void): () => void;
  /** 结构化的 `@` 文件补全，使用会话的远程 fs 服务。 */
  listFileCandidates(
    query: string,
    options?: { signal?: AbortSignal; topK?: number },
  ): Promise<readonly FileCandidate[]>;
  /** 向后兼容的顶层/递归列表。 */
  listFiles(): Promise<readonly string[]>;
  /** 持久化后端存储的所有会话，已分类且未过滤
   *  ——由浏览器（`/resume`）决定某个视图显示其中哪些。 */
  /** 用于首屏绘制的最近一次成功的来源范围列表；绝不权威。 */
  cachedSessions(): readonly SessionSummary[] | undefined;
  listSessions(
    onEnriched?: (summary: SessionSummary) => void,
    onPartial?: (rows: readonly SessionSummary[]) => void,
  ): Promise<readonly SessionSummary[]>;
  /** 本机上已有对话的其他编码代理（廉价的
   *  存在性探测；不读取也不记忆任何内容）。 */
  listForeignSources(): Promise<readonly ForeignSource[]>;
  /** 一个来源的对话，最新的在前；`onRow` 在扫描发现行时
   *  逐行流式回调。未变化的对话在一次运行内不会重复读取。 */
  listForeignSessions(
    agentId: string,
    onRow?: (row: ForeignSessionRow) => void,
  ): Promise<readonly ForeignSessionRow[]>;
  /** 导入一个外部对话（若尚不存在）；对正在导入的
   *  对话的重复请求会加入进行中的导入。 */
  importForeignSession(agentId: string, key: string): Promise<ForeignImportOutcome>;
  /** 持久化会话的尾部交换记录，供浏览器预览。 */
  previewSession(sessionId: string): Promise<readonly PreviewEntry[]>;
  /** 将会话标记为下次启动时供 `moss-tui --resume` 使用。 */
  setResumeTarget(sessionId: string): void;
  /** 重命名当前会话（`/rename`）：追加一个 `session/title`
   *  事件，状态行和 /resume 选择器都读取它。 */
  renameSession(title: string): void;
  /** 设置当前会话的强调色（`/color <name>`）：追加一个
   *  `session/color` 事件；'' 将其清除回主题默认值。 */
  setSessionColor(color: string): void;
  /** 生成会话近期活动的回顾（`/recap`）：对尾部交流做一次无工具的 LLM 调用，
   *  返回一行摘要以及可选的建议标题。答案纯属 UI 状态，绝不进入会话日志。 */
  recapRecent(options?: {
    signal?: AbortSignal;
    onText?: (delta: string) => void;
  }): Promise<RecapOutcome>;
  /** 删除持久化会话（`/resume` 选择器 ctrl+d）：移除其日志
   *  目录、其最近使用条目，以及指向此处的 resume 标记。
   *  对实时会话或缺失/不可写日志返回 false。 */
  deleteSession(sessionId: string): Promise<boolean>;
  /** 重命名任意持久化会话（`/resume` 选择器 ctrl+r）：
   *  向其日志追加 `session/title` 事件（实时会话走正常的
   *  重命名路径）。日志缺失或无法解码时返回 false。 */
  renameSessionTo(sessionId: string, title: string): Promise<boolean>;
  /** 手动压缩会话历史（`/compact`）；叶子缺少压缩服务时通知为空操作。 */
  compact(): void;
  /** 中止进行中的手动压缩（运行期间按 `Esc`）。没有压缩在运行，
   *  或运行中的压缩属于其他进程/宿主时为空操作：只有
   *  此通道自身的请求携带可触发的中止信号。 */
  cancelCompact(): void;
  /** 在对话记录中渲染多行本地报告（`/status`、
   *  `/doctor`、…）：一个 `local` 行加上每行一个 `local-output` 行。
   *  `lineLimit` 覆盖默认的每行单元预算，用于那些行本身就是
   *  载荷的报告（`/goal` 的目标），以免被裁剪。
   *  `preserveWhitespace` 为分节报告（`/plugin list`）保留
   *  前导缩进和空行；默认会压平每一行。 */
  pushLocal(
    title: string,
    lines: readonly string[],
    options?: { readonly lineLimit?: number; readonly preserveWhitespace?: boolean },
  ): void;
  /** 用于 /mcp 的 MCP 服务器/工具状态：每服务器一行，或设置指引。 */
  mcpStatus(): string[];
  /** 将对话记录写入会话 cwd 下的 `moss-tui-export-<ts>.md`；
   *  返回写入路径，失败时为 null。 */
  exportSession(): string | null;
  /** 在会话 cwd 中创建 `AGENTS.md`（MOSS 工作区上下文文件）；
   *  返回路径，已存在时返回 `'exists'`，失败时返回 null。 */
  initWorkspace(): string | null;
  /** 用于 `/doctor` 的环境诊断。 */
  doctorInfo(): string[];
  /** 用于 `/plugin` 的插件契约/授权/账本诊断（C-070 信任
   *  横幅首行；`check <path>` 运行 validatePlugin + negotiate），外加
   *  来自宿主插件服务的该配置的 bundle 与行。该服务
   *  是可选的：缺失时返回诊断信息与原因。 */
  pluginsInfo(args: string): Promise<string[]>;
  /** 插件侧边栏的结构化 bundle 数据。每个条目仅携带
   *  面板所需的标量字段；该服务是可选的——
   *  缺失时返回空数组。 */
  pluginPanelBundles(): Promise<readonly PluginPanelBundle[]>;
  /** 本次启动是否具有可选的 profile 插件服务。面板
   *  用此区分“服务缺失”与“服务存在但无
   *  包”：`pluginPanelBundles()` 对两者都回答 `[]`。 */
  pluginPanelAvailable(): boolean;
  /** 订阅宿主 plugin-manager bundle 变更（`plugin-manager/changed`）。
   *  返回取消订阅函数。 */
  subscribePluginBundles(listener: () => void): () => void;
  /** `/agents` 的子代理行（MOSS 子代理服务；服务
   *  缺失时为空消息）。 */
  listSubagents(): Promise<string[]>;
  /**
   * 代理视图行快照：本进程中每个活动代理，加上每个没有活动代理拥有的
   * 持久化会话，顺序为需要输入/工作中优先，然后按最近活跃排序。
   * 读取开销低；可订阅变化。
   */
  agentViewRows(): readonly AgentViewRow[];
  /** {@link agentViewRows} 的变更馈送：在 agent 生命周期/状态
   *  变化时触发，以及——经节流——在后台 agent 的会话事件时触发。 */
  subscribeAgentView(listener: () => void): () => void;
  /**
   * 派发一个新的后台会话（`agent view` 输入）：在本进程中创建
   * 一个 agent，将提示作为用户消息投递，并让
   * TUI 保持附着在其当前会话上。新会话会持续运行直到
   * 完成其回合或被停止 —— 它仅在本进程存活期间
   * 存在。
   */
  dispatchBackgroundAgent(prompt: string): Promise<AgentViewDispatchResult>;
  /** 停止后台会话（Ctrl+X）：中止其回合并释放其
   *  代理；持久日志保留以供恢复。对已附加的
   *  会话或本 TUI 不拥有的会话返回 false。 */
  stopBackgroundAgent(sessionId: string): Promise<boolean>;
  /**
   * 将 TUI 终端附加到会话（`agent view` Enter/→）：实时
   * 代理原地采用（其句柄成为通道的句柄），
   * 持久化代理通过持久化接缝恢复。先前
   * 附加的代理不会被销毁——它继续作为后台
   * 会话运行，除非它已经空闲且没有历史。
   */
  attachToAgent(sessionId: string): Promise<ResumeResult>;
  /** 任意会话的尾部交互——实时 agent 在本进程中存活时
   *  取自其内存日志，否则取自持久化产物。 */
  peekAgentSession(sessionId: string): Promise<readonly PreviewEntry[]>;
  /** `/bg`——将已附加的会话转入后台：把 TUI 切换到新的代理，而当前代理
   *  继续运行。代理视图会将其列为后台会话；`backgroundedSessionId` 是此次
   *  移动的返回目标（"Esc 返回该对话"）。 */
  backgroundCurrent(): Promise<BackgroundResult>;
  /** 从代理视图的速览面板向会话发送一条跟进用户消息。
   *  实时会话直接接收；没有活跃代理拥有的会话
   *  无法接受回复（返回 false + 提示先附加）。 */
  replyToAgent(sessionId: string, text: string): Promise<boolean>;
  /**
   * 释放此通道注册的 host-registry 条目（skill 斜杠命令）。
   *
   * `commandService.register` 将注册绑定到它自己的上下文，而非调用方的，
   * 因此除非释放，否则这些条目会比此通道活得更久：在 launcher 重组后，
   * 陈旧注册仍会应答，但新通道会看到名称已被占用并停止管理它们，冻结菜单。
   * 插件在其 teardown 效果中调用此方法，真正的 配置文件 上下文就在那里。
   */

  /**
   * 实时代理的会话事件日志（不可变快照，每次追加时
   * 替换——moss-session 缓存冻结数组）——`/trace`
   * 轨迹视图的数据源。屏幕已经会在 `version`
   * 变化时重新渲染，因此每次渲染读取它的视图会实时跟踪
   * 实时事件；代理切换（/resume /rewind /new）会立即反映。
   */
  traceEvents(): readonly RawTrajEvent[];
  /**
   * 轨迹源自身的三态报告（见 {@link TrajectorySource}）：当组合根本没有挂载
   * 轨迹源时为 'unsupported'，挂载了时为 'empty'/'supported'
   * （MOSS 扩展读取其原始历史；任何其他后端通过核心的 AgentEvent 折叠）。
   * 每个轨迹界面（/trace、Ctrl+T、侧边栏标签、⤢ 出口）都读取此值而非
   * 根据事件计数猜测，因此“尚未适配”绝不会显示为“尚无轮次”。
   */
  trajectorySource(): TrajectorySource;
  /**
   * 轨迹的下钻通道：已挂载来源将其子通道事件折叠进
   * 各自日志的每个 subagent。不归属任何通道的来源
   * （目前是 MOSS 原始历史）返回空名册，此时
   * 不提供范围过滤器，而不是在主账本上
   * 伪造一个。
   */
  trajectoryLanes(): readonly TrajectoryLane[];
  /**
   * 单个 lane 自己的原始事件快照（未设置 `descendants`），或按发射顺序
   * 合并的代理整个子树（已设置 `descendants`）。与 {@link traceEvents}
   * 遵循相同的仅追加、前缀同一性契约，因此作用域折叠与主折叠一样保持增量。
   */
  trajectoryLaneEvents(agentId: string, descendants?: boolean): readonly RawTrajEvent[];
  /**
   * 命名已挂载轨迹来源的本地化短语标签（原始 MOSS 会话日志，或后端中性的
   * AgentEvent 折叠），使全屏视图说明它正在读取的内容，而不是根据
   * 后端 id 猜测。
   */
  trajectoryBackendLabel(): string;
  setDiffLayout(layout: 'auto' | 'split' | 'unified'): void;
  setThinkingFold(mode: 'preview' | 'full'): void;
  setJobGroupFold(mode: JobGroupFoldMode): void;
  setToolBackground(background: ToolBackground): void;
  setScrollGutter(mode: ScrollGutterMode): void;
  setPageMargin(setting: PageMarginSetting): void;
  setFoldTerminalCommand(enabled: boolean): void;
  setTurnUsageRow(enabled: boolean): void;
  setPromptSessionLabel(enabled: boolean): void;
  setExpandEditor(enabled: boolean): void;
  setSmoothStreaming(enabled: boolean): void;
  setStatusBar(config: Partial<StatusBarConfig>): void;
  setSplashFont(setting: SplashFontSetting): void;
  /** 应用极简 UI 变更（见公开的 Channel 类型）。 */
  setMinimalUi(enabled: boolean): void;
  /** @deprecated {@link setMinimalUi} 重命名前的别名。为调用
   *  `channel.setMinimal()` 的插件场景保留；请使用 `setMinimalUi`。
   *
   *  移除计划：v0.13，与上面的 `minimal` 同一次审计 —— 对
   *  `.minimal` / `.setMinimal(` 做场景插件消费扫描，剩余调用方
   *  为零时移除。 */
  setMinimal(enabled: boolean): void;
}
