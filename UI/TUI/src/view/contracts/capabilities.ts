// UI/TUI/src/view/contracts/capabilities.ts
/**
 * 类型化的可选会话能力（docs/agent-backend-design.md）。
 * 每个成员都是可选的：缺失表示后端不支持它，通道会明确说明而非静默无操作。
 *
 * `native` 是尚未能力化的专家的逃生舱。下面的标记接口不携带任何厂商类型；
 * 每个后端在其目录内部扩展自己的标记，且只有该目录可以读取它
 * （由 `verify:boundary` 强制执行）。
 */
import type { WorkingActivityView } from './channel-view';
import type { AgentEvent, CommandInfo, PermissionRequestView } from './events';
import type { AgentSessionRef } from './refs';

/** MOSS 逃生出口。 */
interface MossNative {
  readonly kind: 'moss';
}

/** 用户对一个权限提示的决定。 */
export type PermissionDecision =
  | { readonly kind: 'allow-once' }
  /** 当提示提供多个始终允许选项时，`optionId` 选定其中一个。 */
  | { readonly kind: 'allow-always'; readonly optionId?: string }
  /** `message` 是用户自己的原因，会转达给模型。 */
  | { readonly kind: 'reject'; readonly message?: string };

/** 对一个结构化提问的回答，按问题顺序排列。 */
interface QuestionAnswers {
  readonly answers: readonly { readonly selected: readonly string[]; readonly custom?: string }[];
}

/** 可选模型。 */
interface ModelOption {
  readonly provider?: string;
  readonly id: string;
  readonly label: string;
  readonly description?: string;
}

/** 一个模型引用。 */
interface ModelRef {
  readonly provider?: string;
  readonly model: string;
}

/** 模型切换所做的操作。 */
type ModelSwitchOutcome =
  { readonly kind: 'switched' } | { readonly kind: 'refused'; readonly reason: string };

/** 可选的推理力度级别。 */
interface EffortOption {
  readonly id: string;
  readonly label: string;
}

/** 可选的后端原生模式。 */
interface ModeOption {
  readonly id: string;
  readonly label: string;
  /** 说明该模式作用的一行（选择器的第二行）；
   *  后端没有补充时缺失。 */
  readonly description?: string;
}

/** 后端通道的只读映射与连接详情。 */
interface ChannelProfileView {
  readonly id: string;
  readonly name: string;
  /** 精确的 requested-id → 实际模型，按文件顺序排列。 */
  readonly models: readonly { readonly from: string; readonly to: string }[];
  /** 层级关键词 → 实际模型，按文件顺序（`default` = 任意模型规则）。 */
  readonly tiers: readonly { readonly tier: string; readonly to: string }[];
  /** 连接：端点、是否存储了 token，以及
   *  通道私有环境键（绝不是 token 字面量）；在仅映射的
   *  通道上缺失。`fingerprint` 命名整个连接
   *  （端点 + token + 环境）而不暴露任何秘密：相同
   *  指纹即同一连接，因此在它们之间切换无需
   *  重启。 */
  readonly connection?: {
    readonly baseUrl?: string;
    readonly hasToken: boolean;
    readonly envKeys: readonly string[];
    readonly fingerprint: string;
  };
}

/**
 * 后端接受图像的限制（composer 的限制模型：接受的媒体类型、
 * 单张与单条消息的字节数、每条消息的图像数，以及入口关卡重采样到的
 * 单边 / 总像素上限）。
 */
interface ImageLimitsView {
  readonly mediaTypes: readonly string[];
  readonly maxImageBytes: number;
  readonly maxImagesPerMessage: number;
  readonly maxMessageImageBytes: number;
  readonly maxImageDimension: number;
  readonly maxImagePixels: number;
}

/** 回退会改变的内容。 */
interface RewindPreview {
  readonly filesChanged: readonly string[];
  readonly insertions?: number;
  readonly deletions?: number;
}

/**
 * 回退做了什么。`session` 是要继续的对话：当
 * 对话被回退时是新会话（后端在选中消息之前切分的分叉）
 * ——通道会打开并采用它——或仅文件回退后的
 * 绑定会话本身。`files` 是文件恢复更改的内容
 * （当文件被恢复时）。
 */
type RewindOutcome =
  /** `conversationError`：文件已恢复，但对话
   *  回退随后失败（`session` 是已绑定的那个）——这是用户必须
   *  知晓的部分结果，绝不能报告为什么都没做。 */
  | {
      readonly kind: 'rewound';
      readonly session: AgentSessionRef;
      readonly files?: RewindPreview;
      readonly conversationError?: string;
    }
  | { readonly kind: 'refused'; readonly reason: string };

/** 一个 MCP 服务器的状态。 */
interface McpServerView {
  readonly name: string;
  readonly status: string;
  readonly toolCount?: number;
}

/** 一个具名上下文贡献者及其 token 成本。 */
interface ContextItemView {
  readonly name: string;
  readonly tokens: number;
}

/** 后端测量的上下文用量。 */
interface ContextUsageView {
  readonly used: number;
  readonly max?: number;
  readonly categories: readonly {
    readonly name: string;
    readonly tokens: number;
    readonly kind: string;
  }[];
  /** 系统提示分节。 */
  readonly sections?: readonly ContextItemView[];
  /** 为 cwd 加载的指令 / 记忆文件。 */
  readonly files?: readonly { readonly path: string; readonly tokens: number }[];
  /** 描述在上下文中的技能。 */
  readonly skills?: readonly ContextItemView[];
  /** 上下文中的工具（MCP 工具用 `server`）。 */
  readonly tools?: readonly (ContextItemView & { readonly server?: string })[];
}

/** 已登录账户摘要（绝不是电子邮件地址）。 */
interface AccountView {
  readonly organization?: string;
  readonly subscription?: string;
  readonly provider?: string;
  /** 后端所用凭据的来源（后端词汇）。 */
  readonly tokenSource?: string;
  readonly apiKeySource?: string;
}

/** 会话运行所使用的凭证及其续期方式。 */
interface SessionAuthView {
  /** 用于登录状态展示的本地化行（来源、账户；绝不含 token 材料）。 */
  readonly lines: readonly string[];
}

/** 一个实时会话的每项可选能力。 */
export interface SessionCapabilities {
  readonly pendingRetraction?: {
    remove(clientMessageId: string): boolean;
    /** 撤回选中的 id，并可选地中止回合。先前的
     *  中止可能仍在收敛，而新输入已进入队列。
     *  仅返回同步撤回的结果；保留所有其他收件箱副本。 */
    interrupt?(
      clientMessageIds: readonly string[],
      options: { abortTurn: boolean },
    ): ReadonlySet<string>;
  };
  readonly permissions?: {
    respond(requestId: string, decision: PermissionDecision): void;
    pending(): readonly PermissionRequestView[];
  };
  readonly questions?: {
    respond(requestId: string, answers: QuestionAnswers): void;
    cancel(requestId: string): void;
  };
  readonly models?: {
    list(): Promise<readonly ModelOption[]>;
    current(): ModelRef;
    set(ref: ModelRef): Promise<ModelSwitchOutcome>;
    /** 当实时 id 是别名时服务该会话的模型名称。
     *  展示层用它显示；数据面保留所请求的 id。 */
    display?(): string | undefined;
  };
  readonly effort?: {
    /** 当 `levels()` 提供 CLI 标准层级（low → max）时设置，
     *  因为当前模型行没有声明自己的层级（中继通道的
     *  自定义行）。CLI 无论如何都接受任何 effortLevel 标志，
     *  因此在此提供标准阶梯并标记，让
     *  选择器能够说明这一点。未定义 = 列表是模型自己的（或
     *  没有列表）。 */
    readonly levelsFallback?: true;
    /** 在后端拥有可靠目录（包括有效的空阶梯）之前为 false。 */
    readonly levelsAvailable?: boolean;
    levels(): readonly EffortOption[];
    /** 预览目录中的模型，不切换会话或其努力级别。 */
    forModel?(ref: ModelRef): {
      readonly levels: readonly EffortOption[];
      readonly defaultEffort?: string;
      readonly levelsFallback?: true;
    };
    current(): string | undefined;
    set(id: string | null): Promise<void>;
  };
  readonly modes?: {
    list(): readonly ModeOption[];
    /**
     * Shift+Tab 循环可以遍历的模式。缺省 = 循环原样遍历
     * `list()`。后端可以声明更窄的循环：应仅通过显式选择
     * 进入的模式（MOSS 的 `bypassPermissions` 在 /permission
     * 选择器中）会被排除在外，因此条件反射式的按键
     * 绝不会落到那里。该收窄在此声明，
     * 使 UI 永不需要硬编码模式名称来塑造循环。
     */
    cycle?(): readonly ModeOption[];
    current(): string;
    set(id: string): Promise<void>;
  };
  /**
   * 后端的中继通道配置（MOSS 后端的 channels.json）：
   * /channel 选择器的名册、当前选择（模型显示通过其映射解析），
   * 以及设置导入。同步：该存储是一个小型
   * 尽力而为的文件，类似 prefs.ts。
   */
  readonly channels?: {
    list(): readonly ChannelProfileView[];
    /** 活动通道的 id；没有活动通道时为 undefined。 */
    activeId(): string | undefined;
    /** 切换活动通道（持久化；未知 id 为空操作）。 */
    setActive(id: string): void;
    /** 导入/刷新由 CLI 设置环境所暗示的通道配置；环境变量中没有任何可导入
     *  内容时返回 undefined。连接信息（base URL + auth token）也会一并导入：
     *  token 移入凭证存储，配置只保留其引用。 */
    importFromSettings(): ChannelProfileView | undefined;
    /** 用连接字段插入或更新一个配置档（/channel 向导）：
     *  给定的 token 送入凭据接缝，配置档只保留其
     *  引用。 */
    save(input: {
      readonly id: string;
      readonly name: string;
      /** undefined = 保留已存字段；'' 将其清除。 */
      readonly baseUrl?: string;
      /** Undefined = 保留已存储的 token；'' 会将其移除（及其 ref）。 */
      readonly token?: string;
      /** Undefined = 保留；提供记录会替换整个映射。 */
      readonly env?: Readonly<Record<string, string>>;
      readonly models?: Readonly<Record<string, string>>;
      readonly tiers?: Readonly<Record<string, string>>;
    }): ChannelProfileView;
    /** 删除一个配置档（及其存储的 token）；未知 id 返回 false。 */
    remove(id: string): boolean;
    /** CLI 设置环境为一次导入持有的内容（向导的提议）：
     *  基础 URL 和可吸收的层级规则，不创建任何东西。 */
    peekSettingsImport():
      { readonly baseUrl?: string; readonly tiers: Readonly<Record<string, string>> } | undefined;
  };
  readonly compact?: { run(): Promise<void> };
  /** 运行后端自己的项目指令初始化。 */
  readonly init?: { run(): Promise<void> };
  /**
   * 回退到某条用户消息（`anchor` = 其 `user.message.anchor`）：
   * `preview` 报告恢复文件会产生哪些变化（无法恢复时抛出异常）；
   * `rewind` 恢复文件、对话或两者（先恢复文件）。
   */
  readonly rewind?: {
    preview?(anchor: string): Promise<RewindPreview>;
    rewind(anchor: string, mode: 'conversation' | 'files' | 'both'): Promise<RewindOutcome>;
  };
  /** 会话的持久化副本（给定 `anchor` 时包含到
   *  该位置）；活动会话不受影响。 */
  readonly fork?: { fork(anchor?: string, title?: string): Promise<AgentSessionRef> };

  /** 子代理：按 channel 所知的 id 停止一个，或从持久
   *  store 读取某个子级自己的记录。 */
  readonly subagents?: {
    interrupt(agentId: string): Promise<boolean>;
    /** 子代理自身来自后端持久存储的完整转录
     *  （MOSS：getSubagentMessages 经回放翻译器转为
     *  AgentEvents）。缺省 = 后端没有转录数据源；
     *  读取失败时拒绝。 */
    history?(agentId: string, window?: SubagentTranscriptWindow): Promise<SubagentTranscriptPage>;
    /** 子代理消息如何到达此会话。 */
    messaging?: 'parent-mediated';
    /** 父级用于转发消息的原生模型工具。 */
    readonly messagingTool?: string;
  };
  /**
   * 后台任务：`stop` 请求后端停止某个任务；`readOutput`
   * 读取其输出的尾部（由后端限定长度；任务没有可读输出时
   * 拒绝）。
   */
  readonly tasks?: {
    stop(taskId: string): Promise<boolean>;
    readOutput?(taskId: string): Promise<string>;
  };
  /**
   * “加载更早内容”背后的持久化记录：只读、同步且
   * 有界（用户点击会等待它）。`record()` 重放后端为
   * 所绑定会话持久化的所有内容；折叠行由它恢复，
   * 通过稳定的锚点匹配（user / assistant `anchor`、工具
   * `callId`）。当前无法读取时为 undefined。`older()` 返回
   * 比 `history()` 已重放内容更早的下一片（被压缩
   * 截断的历史），最旧优先，并推进越过它；没有更早内容
   * 时该片为空。`hasOlder()` 说明是否可能还存在更早内容。
   */
  readonly transcript?: {
    record(): readonly AgentEvent[] | undefined;
    hasOlder(): boolean;
    older(): readonly AgentEvent[];
  };
  readonly mcp?: {
    status(): Promise<readonly McpServerView[]>;
    reconnect?(name: string): Promise<void>;
    toggle?(name: string, enabled: boolean): Promise<void>;
  };
  /**
   * 基于当前对话的一次无工具、单答案旁路调用（`/btw`、`/recap`）：
   * 它所做的一切都不会进入会话记录。答案流式输出到 `onText`；
   * `answer: null` 且无 `error` = 调用方中止。
   */
  readonly sideQuery?: {
    ask(
      prompt: string,
      options?: { readonly signal?: AbortSignal; readonly onText?: (delta: string) => void },
    ): Promise<{ readonly answer: string | null; readonly error?: string }>;
  };
  /** 重命名会话（由后端持久化；报告为
   *  `session.title{source:'user'}` 事件）。 */
  readonly rename?: { rename(title: string): Promise<void> };
  /** 会话的强调色（`/color`），按会话保存；报告为
   *  `session.color` 事件（'' = 主题默认值）。 */
  readonly color?: { current(): string; set(color: string): void };
  /**
   * 后端在消息本身中接收图像（MOSS：base64 块）：
   * 通道在这些限制下于内存中暂存粘贴与 `@` 提及的图像，
   * 而不是走 MOSS 附件服务，并将其 facade 按块顺序
   * 作为 `AgentInput.images` 交给 `submit`。
   */
  readonly images?: { readonly limits: ImageLimitsView };
  readonly commands?: {
    list(): Promise<readonly CommandInfo[]>;
  };
  readonly context?: { usage(detail: 'summary' | 'full'): Promise<ContextUsageView> };
  readonly account?: { info(): Promise<AccountView> };
  /**
   * 会话的登录：先显示 `status()`，然后为 `oauthProvider`
   * 提供宿主的 OAuth 登录，并调用 `reconnect()`，使下一轮
   * 使用新凭据运行。
   */
  readonly auth?: {
    readonly oauthProvider?: string;
    status(): Promise<SessionAuthView>;
    /** 后端拥有的登录流程；可选回调提供宿主 OAuth
     * 登录并报告是否已保存凭证。 */
    login?(loginOAuth?: () => Promise<boolean>): Promise<void>;
    reconnect(): Promise<void>;
  };
  /**
   * 后端自身的工作活动行，前提是它自行折叠生成（
   * MOSS 后端会这样做；MOSS 会话则通过
   * `moss-working-activity` 插件的会话投影发布，并
   * 在此处不提供能力）。会话工作期间，每个阶段或行变化产生一个 `WorkingActivityView`；
   * 晚到的订阅者会在订阅时收到一次最新值。
   * 缺失（或静默）→ UI 保持经典旋转加载指示器。
   */
  readonly workingActivity?: {
    subscribe(listener: (view: WorkingActivityView) => void): () => void;
  };
  /** 后端特定的 `/doctor` 行（版本漂移、可执行文件等），已由
   *  后端本地化。 */
  readonly diagnostics?: { lines(): readonly string[] };
  /**
   * 会话的目标（非 MOSS 会话上的 `/goal`；MOSS 保留自己的
   * 命令注册表行）：设置或替换目标，可选带
   * token 预算；暂停、恢复或清除它。后端将
   * 结果目标报告为 `goal.change` 事件（测量到
   * 预算时带上 `budget`）；这些调用只请求变更。
   */
  readonly goals?: {
    set(objective: string, options?: { readonly tokenBudget?: number }): Promise<void>;
    pause(): Promise<void>;
    resume(): Promise<void>;
    clear(): Promise<void>;
  };
  /** 尚未被类型化能力覆盖的后端专家。 */
  readonly native: { readonly moss?: MossNative };
}

/**
 * subagent 自身对话记录的一页，从后端的持久化
 * 存储中读取。事件是子泳道叶子事件（assistant.message /
 * tool.call / tool.result，最旧的在前），使用与实时泳道
 * 流量相同的词汇；parentAgentId 是子消息的 parent_agent_id：
 * null = 深度为 1 的子节点（由主循环创建）或从未记录它的
 * 旧格式元数据。
 */
export interface SubagentTranscriptPage {
  readonly events: readonly AgentEvent[];
  readonly parentAgentId: string | null;
  /** 事件覆盖的 SessionMessage uuid（去重键：实时尾部
   *  与重叠的重载会丢弃这些已涵盖的内容）。 */
  readonly uuids: readonly string[];
  /** 此页第一条消息之前，磁盘上存在更早的消息。 */
  readonly hasOlder: boolean;
  /** 磁盘记录在此页第一条消息之前持有的消息数
   *  （下一个更早窗口请求 skipFromStart - count）。 */
  readonly skippedFromStart: number;
  /** 当原生源没有绝对记录计数时的不透明游标。 */
  readonly sourceCursor?: string;
}

/** 更早分片的请求：`count` 条消息，结束于
 *  `skipFromStart` 之前（已显示页面的分页记录）。 */
export interface SubagentTranscriptWindow {
  readonly count: number;
  readonly skipFromStart: number;
  readonly sourceCursor?: string;
}
