// UI/TUI/src/view/contracts/events.ts
/**
 * Agent 领域事件词汇表（docs/agent-backend-design.md）：一个
 * 超集，每个后端转换器都发出它，共享投影器
 * （`src/view/projection.ts`）消费它。回放与实时使用同一套
 * 词汇表；缺少某项能力的后端对其不发出任何事件，而不是
 * 发出假事件。
 *
 * 身份标识：`seq` 负责排序与去重；`anchor` 是后端原生的
 * 恢复/回退锚点；`turn`/`step` 定位一次模型调用；`attemptId`
 * 标识一次流式尝试；`callId` 将工具调用与其结果配对。
 *
 * 仅类型，无 I/O：本模块只导入宿主平面的视图类型
 * （UI 自己的词汇表），绝不导入厂商包。
 */
import type {
  AgentMessageView,
  ChannelGoal,
  TodoPanelItem,
  TranscriptImage,
} from './channel-view';
import type { ToolCallPresentation, ToolResultPresentation } from './presentation';

/**
 * 单个内容块的中性视图。只有 `text` 块携带通道会读取的文本；
 * 其他所有类型都不透明透传（翻译器可能按引用移交其原生块数组；
 * 投影器只读取 `type` 与 `text`）。
 */
export interface ContentBlockView {
  readonly type: string;
  readonly text?: string;
}

/** 助手消息块；`reasoning` 块携带思考文本。 */
type AssistantBlock = ContentBlockView;

/** UI 安全的懒加载图像门面（附件字节按需加载）。 */
export type ImageRef = TranscriptImage;

/**
 * 一次模型调用的 token 用量。字段保持可选并原样
 * 复制：持久历史可能缺少某个计数，而“未知”必须
 * 能与 0 区分（吞吐量会回退为字符估算）。
 */
export interface UsageDelta {
  readonly input?: number;
  readonly output?: number;
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
}

/** 后端报告的会话成本（后端自报费用）。 */
interface CostReport {
  readonly amount: number;
  readonly currency: string;
  /** `backend` = 由后端报告；`estimate` = 本地计算。 */
  readonly source: 'backend' | 'estimate';
}

/**
 * turn 关闭的原因。`other` 保留共享词汇表没有对应名称的
 * 后端原生关闭原因（MOSS 的 `max-tokens`、`forked`），使其仍渲染
 * 为 `turn <label>`。
 */
export type TurnEndReason =
  | { readonly kind: 'completed' }
  | { readonly kind: 'aborted'; readonly cause?: 'disposed' }
  | { readonly kind: 'interrupted' }
  | { readonly kind: 'error'; readonly message: string; readonly category?: string }
  | { readonly kind: 'blocked'; readonly detail?: string }
  | { readonly kind: 'other'; readonly label: string };

/** 后端尚未认领的一条排队用户输入。 */
interface PendingItem {
  /** 该提交由 channel 生成的 `clientMessageId`。 */
  readonly id: string;
  readonly text: string;
  readonly placement: 'steer' | 'followup';
}

/** 权限提示的一个选项，使用后端自身的词汇。 */
export interface PermissionOptionView {
  readonly id: string;
  readonly kind: 'allow-once' | 'allow-always' | 'reject';
  /**
   * 后端自己的措辞（allow-always 选项说明它将记住什么）；
   * 缺失 = 其 `kind` 的通用本地化标签，在渲染时解析，
   * 因此切换语言会重新绘制。
   */
  readonly label?: string;
}

/**
 * 一个停放的权限提示。除 `requestId`、
 * `toolName` 和 `options` 之外的所有内容都是后端可能知道的可选展示信息；
 * 面板显示存在的部分。
 */
export interface PermissionRequestView {
  readonly requestId: string;
  readonly toolName: string;
  /** 受门控的工具调用（将提示与其卡片配对）。 */
  readonly callId?: string;
  /** 模型发送的工具输入（对 UI 不透明）。 */
  readonly input?: Readonly<Record<string, unknown>>;
  /** 该动作的简短名词短语（"Write"、"Read file"）。 */
  readonly displayName?: string;
  /** 完整的提示语句（当后端渲染时）。 */
  readonly title?: string;
  /** 补充说明（授予后将允许什么）。 */
  readonly description?: string;
  /** 后端为何请求（其决策原因）。 */
  readonly reason?: string;
  /** 受门控动作（命令、文件、URL）的单行渲染。 */
  readonly command?: string;
  /** 触发询问的允许目录之外的路径。 */
  readonly blockedPath?: string;
  /** 发起请求的子代理（当调用在其内部运行时）。 */
  readonly agentId?: string;
  /** 误触按键绝不能批准：拒绝在前，无一键批准。 */
  readonly defaultToNo?: boolean;
  /** 不得提供持久的"不再询问"选项。 */
  readonly suppressAlwaysAllow?: boolean;
  /** 用户配置的询问规则强制产生此提示（也没有始终允许选项）。 */
  readonly matchedAskRule?: {
    readonly source: string;
    readonly toolName: string;
    readonly ruleContent?: string;
  };
  /** 提供 `mcp__*` 工具的 MCP 服务器（不可信的显示文本）。 */
  readonly mcpServer?: { readonly name: string; readonly source: string };
  /** 拒绝可携带用户的自由文本原因返回给模型。 */
  readonly feedback?: boolean;
  readonly options: readonly PermissionOptionView[];
}

/** 权限提示的最终结果。 */
export type PermissionOutcome = 'allow-once' | 'allow-always' | 'rejected' | 'cancelled';

/**
 * 单个问题的计划审查呈现（决策卡片面板）：
 * `approve` 以及每个 `approveAlso` 标签都表示批准（干净答案，绝不带
 * 反馈）；`decline` 指定反馈答案所选择的继续规划选项
 * （缺失 = 第一个不批准的选项）。
 */
export interface PlanReviewIntentView {
  readonly kind: 'plan-review';
  readonly approve: string;
  readonly approveAlso?: readonly string[];
  readonly decline?: string;
}

/** 结构化询问中的一个问题（`ask_user_question` / `AskUserQuestion`）。 */
interface QuestionItemView {
  readonly question: string;
  /** 显式的认证用途；独立于秘密输入或呈现方式。 */
  readonly purpose?: 'auth';
  readonly header?: string;
  /** 长文本正文（正在审查的计划）。 */
  readonly detail?: string;
  readonly options: readonly { readonly label: string; readonly description?: string }[];
  readonly multiSelect?: boolean;
  readonly intent?: PlanReviewIntentView;
  /** 仅由选项回答它（无自由文本行）。 */
  readonly hideCustomInput?: boolean;
  /** 问题首次显示时被选中 / 聚焦的选项标签。 */
  readonly defaultSelected?: readonly string[];
  /** 该问题涉及的 URL（在支持处渲染为链接）。 */
  readonly link?: string;
  /**
   * 答案为机密（token、密码）：输入时面板用 `•` 遮蔽自由文本行，
   * 已答记录显示 `••••` 而非答案。答案本身原样到达后端。
   * 缺失 = 普通问题。
   */
  readonly secret?: true;
}

/** 一个停靠的结构化询问。 */
export interface QuestionRequestView {
  readonly requestId: string;
  readonly callId?: string;
  readonly agentId?: string;
  readonly questions: readonly QuestionItemView[];
}

/** 子代理报告的 token 用量。 */
export interface SubagentUsage {
  readonly input?: number;
  readonly output?: number;
  /** 子 agent 目前消耗的所有 token（仅知总数时）。 */
  readonly total?: number;
  readonly toolUses?: number;
  readonly durationMs?: number;
}

/** 后台任务生命周期状态。 */
export type TaskStatus = 'pending' | 'running' | 'completed' | 'failed' | 'stopped';

/** 一条后端命令（斜杠菜单项）。 */
export interface CommandInfo {
  readonly name: string;
  readonly description?: string;
  readonly argumentHint?: string;
}

/** 订阅 / 速率限制利用率窗口。 */
interface RateLimitView {
  readonly windows: readonly {
    readonly name: string;
    readonly utilization: number;
    readonly resetsAt?: number;
  }[];
}

/** 后端记录的目标快照（channel 拥有 `roundsStarted`）。 */
export type GoalSnapshot = Omit<ChannelGoal, 'roundsStarted'>;

/** 所有 Agent Domain 事件。 */
export type AgentEvent =
  // ── 会话 ────────────────────────────────────────────────────────────
  /** 会话已打开：身份、cwd 与起始配置。 */
  | {
      readonly type: 'session.ready';
      readonly sessionId: string;
      readonly cwd: string;
      readonly model: string;
      readonly provider?: string;
      readonly title?: string;
      readonly permissionMode?: string;
      readonly effort?: string;
      readonly contextWindow?: number;
      readonly backendVersion?: string;
    }
  /** 会话标题已更改（`user` = 用户重命名；`auto` = 自动生成）。 */
  | { readonly type: 'session.title'; readonly title: string; readonly source: 'user' | 'auto' }
  /** 会话强调色已改变；`''` 清除为默认值。 */
  | { readonly type: 'session.color'; readonly color: string }
  /** 会话的有效工作目录已更改；打开时所处的项目
   *  （`session.ready.cwd`）仍是其身份。 */
  | { readonly type: 'session.cwd'; readonly cwd: string }
  /** 后端就地重置了对话（MOSS `conversation_reset`）。 */
  | { readonly type: 'session.reset'; readonly trigger: string }
  /** 后端的会话状态已更改。 */
  | {
      readonly type: 'session.status';
      readonly status: 'idle' | 'running' | 'requires-action' | 'disposed';
    }
  // ── 轮次与步骤 ───────────────────────────────────────────────────────────
  /** 一个轮次已开启。 */
  | {
      readonly type: 'turn.start';
      readonly turn: number;
      readonly origin: 'user' | 'system' | 'notification';
      readonly userMessageId?: string;
      readonly time: number;
    }
  /** 一个轮次已关闭。 */
  | {
      readonly type: 'turn.end';
      readonly turn: number;
      readonly reason: TurnEndReason;
      readonly time: number;
      readonly usage?: UsageDelta;
      readonly cost?: CostReport;
    }
  /** 一个步骤（一次模型调用及其工具）已开启。 */
  | { readonly type: 'step.start'; readonly turn: number; readonly step: number }
  /** 一个步骤已关闭。 */
  | { readonly type: 'step.end'; readonly turn: number; readonly step: number }
  // ── 用户侧 ─────────────────────────────────────────────────────────────
  /**
   * 一条 user 角色消息到达持久记录。`text` 是面向 transcript 的文本
   * （`user` 的第一个文本块，`compaction` 的摘要）；`blocks` 是模型看到的全部内容。
   * `injected` 消息（plugin/skill 上下文）永不渲染为气泡。
   *
   * `command-output` 有两种来源：后端记录为输入的输出（通道已实时绘制的
   * `!`/`!!` 命令），以及后端命令自身的应答（`/usage`、`/diff`），
   * 后者没有通道侧回显并设置 `displayLive`。
   */
  | {
      readonly type: 'user.message';
      readonly id: string;
      readonly anchor: string;
      readonly seq: number;
      readonly turn?: number;
      readonly time: number;
      readonly source:
        | 'user'
        | 'injected'
        | 'goal'
        | 'compaction'
        | 'command-output'
        | 'notification'
        | 'team-message';
      readonly text: string;
      readonly blocks: readonly ContentBlockView[];
      readonly images?: readonly ImageRef[];
      /** 仅 `compaction`：部分替换；省略表示整个上下文表面。 */ readonly compactionScope?: 'partial';
      /** 可选的仅摘要折叠预览；文本和块保持完整。 */ readonly compactPreview?: string;
      /** 可选的来源标签：`injected` 使用 `'hook'`；`command-output` + `displayLive` 使用报告标题（例如 `/usage`）。 */ readonly label?: string;
      /** `team-message`：发送成员的名称。 */ readonly sender?: string;
      /** 仅 `command-output`：在实时处理中也要绘制该行（后端自行应答；没有可依赖的通道侧回显）。报告的 `label` 成为其 `local` 标题；没有时投影器回退到通用的 `command-output-title`。 */ readonly displayLive?: boolean;
    }
  /**
   * 后端未认领用户输入队列的快照（替换前一个快照）。
   * `claimed`/`discarded` 指明本次变更中离开队列的 id：
   * 已认领的输入成为某回合的一部分，已丢弃的则永远不会
   * （其通道侧伴随项也必须丢弃）。`dropped` 是
   * 后端自行做出的丢弃（会话结束、钩子或父级
   * 取消了该回合），而非本客户端请求的丢弃：该输入从未运行，
   * 因此通道保留它，供用户再次发送。投递状态未知的
   * 输入（在连接断开前已发送）仍保持 `discarded`：
   * 将其视为未投递保留可能会触发第二次运行（#1651）。
   */
  | {
      readonly type: 'pending.changed';
      readonly items: readonly PendingItem[];
      readonly claimed?: readonly string[];
      readonly discarded?: readonly string[];
      readonly dropped?: readonly string[];
    }
  // ── 助手流 ─────────────────────────────────────────────────────────────
  /** 一次流式尝试在 (turn, step) 处开启；仍处于打开状态的更早尝试
   *  会被取代。`firstTokenTime`（若已知）记录后端首个输出信号
   *  （包括隐藏推理）的时间戳，而不是请求提交时间。
   *  没有它时，吞吐量从首个内容增量开始计算。 */
  | {
      readonly type: 'assistant.attempt.start';
      readonly attemptId: string;
      readonly turn: number;
      readonly step: number;
      readonly model?: string;
      readonly parentCallId?: string;
      readonly firstTokenTime?: number;
    }
  /**
   * 一个流式增量。实时增量按 `attemptId` 路由（投影器从未见过其打开
   * 的尝试的增量会采用当前打开的步骤：重连情况）；
   * 带位置的增量（`seq` + `turn`/`step`，旧式持久块）直接应用到
   * 该步骤，并按 `seq` 去重。`other` 标记
   * 非内容流记录（块边界、用量、完成）。
   */
  | {
      readonly type: 'assistant.delta';
      readonly attemptId: string;
      readonly index: number;
      readonly time: number;
      readonly parentCallId?: string;
      readonly turn?: number;
      readonly step?: number;
      readonly seq?: number;
      readonly delta:
        | { readonly kind: 'text'; readonly text: string }
        | { readonly kind: 'reasoning'; readonly text: string }
        | { readonly kind: 'reasoning-tokens'; readonly estimated: number }
        | {
            readonly kind: 'tool-args';
            readonly callId: string;
            readonly partialJson: string;
            readonly name?: string;
          }
        | { readonly kind: 'other' };
    }
  /**
   * 一次流式尝试已关闭。`abandoned`/`aborted` 会丢弃其临时
   * 行。带 `turn`/`step` 时，该结束是一条按位置定位的持久记录
   * （MOSS `assistant/attempt`）：即使没有匹配的实时尝试，
   * 它也会丢弃该步骤；不带时只结算匹配的实时尝试。
   */
  | {
      readonly type: 'assistant.attempt.end';
      readonly attemptId: string;
      readonly outcome: 'committed' | 'abandoned' | 'aborted';
      readonly turn?: number;
      readonly step?: number;
    }
  /**
   * 已稳定的助手消息。`canonical` = 这些块是此次尝试的完整
   * 记录（它们省略的临时内容会被移除）；
   * `turn`/`step` 仅在早于它们的遗留历史上缺失。
   */
  | {
      readonly type: 'assistant.message';
      readonly seq: number;
      readonly anchor: string;
      readonly turn?: number;
      readonly step?: number;
      readonly attemptId: string;
      readonly time: number;
      readonly model?: string;
      readonly blocks: readonly AssistantBlock[];
      readonly images?: readonly ImageRef[];
      readonly usage?: UsageDelta;
      readonly interrupted?: true;
      readonly canonical: boolean;
      readonly parentCallId?: string;
    }
  /** 一次模型调用的用量，与回复分开报告。按 seq 记账
   *  token 和费用，不创建或修改转录行。 */
  | {
      readonly type: 'usage';
      readonly seq: number;
      readonly turn: number;
      readonly step?: number;
      readonly usage: UsageDelta;
      readonly time: number;
      readonly model?: string;
    }
  // ── 工具 ──────────────────────────────────────────────────────────────
  /** 已发出工具调用。 */
  | {
      readonly type: 'tool.call';
      readonly seq: number;
      readonly anchor?: string;
      readonly turn: number;
      readonly step: number;
      readonly callId: string;
      readonly name: string;
      readonly argsJson: string;
      readonly parentCallId?: string;
      readonly agentId?: string;
      readonly presentation?: ToolCallPresentation;
      readonly time: number;
    }
  /**
   * 一个工具调用已落定。`text` 是结果文本块拼接而成（卡片
   * 显示的正文）；`errorText` 恰在 `isError` 时设置。
   */
  | {
      readonly type: 'tool.result';
      readonly seq: number;
      readonly turn: number;
      readonly step: number;
      readonly callId: string;
      readonly isError: boolean;
      readonly time: number;
      readonly content: readonly ContentBlockView[];
      readonly text: string;
      readonly errorText?: string;
      readonly images?: readonly ImageRef[];
      readonly structured?: unknown;
      readonly meta?: unknown;
      readonly presentation?: ToolResultPresentation;
      readonly parentCallId?: string;
    }
  /** 运行中的工具报告了进度。 */
  | {
      readonly type: 'tool.progress';
      readonly callId: string;
      readonly elapsedMs: number;
      readonly parentCallId?: string;
    }
  /**
   * 运行中工具的实时输出：追加的一段其迄今打印的内容
   * （命令到达的 stdout/stderr；包括原始文本、ANSI 和回车符）。
   * 仅用于显示且是瞬态的：投影器在运行中的卡片上保留
   * 有界尾部，并在 `tool.result` 落定该调用时丢弃它
   * （结果携带正式记录的输出），因此它
   * 绝不会成为持久历史的一部分。针对投影器未知的调用
   * （从未打开、已落定）的块会被忽略。后端发送时会
   * 按帧合并（`wake: 'frame'`）并限速。
   */
  | {
      readonly type: 'tool.output';
      readonly callId: string;
      readonly text: string;
      readonly time: number;
      readonly parentCallId?: string;
    }
  // ── 人在回路 ────────────────────────────────────────────────────────────
  /** 有权限提示正在等待用户。 */
  | { readonly type: 'permission.request'; readonly request: PermissionRequestView }
  /** 权限提示已落定。 */
  | {
      readonly type: 'permission.settled';
      readonly requestId: string;
      readonly outcome: PermissionOutcome;
    }
  /** 有结构化提问正在等待用户。 */
  | { readonly type: 'question.request'; readonly request: QuestionRequestView }
  /** 结构化提问已结算（已回答或取消）。 */
  | { readonly type: 'question.settled'; readonly requestId: string }
  // ── 子代理与后台任务 ────────────────────────────────────────────────────────
  /**
   * 一个子 agent 已启动。`parentCallId` 指明委派的工具调用（其
   * 通道：子通道事件以 `parentCallId` 携带它）。同一通道的第二次启动
   * 会补全第一次：若后端在调用之后才获知
   * 子 agent 自己的 id（MOSS：`task_started` 跟在
   * `Agent` 工具调用之后），会将该通道的子 agent 重新键控为新的 `agentId`。
   * `depth` = 派生嵌套层级（1 = 由主循环派生）。
   * `parentAgentId` = 派生此子 agent 的 agent，前提是后端
   * 能将其作为事实陈述（MOSS 恢复：来自磁盘
   * 转录的 `parent_agent_id`，或委派调用所在的那份转录）。缺失 =
   * 父级尚不可知。Depth 1 仍表示主循环的子级，但
   * 绝不单凭 depth 推断父级：agent 树只
   * 由后端实际报告的父级构建。
   */
  | {
      readonly type: 'subagent.start';
      readonly agentId: string;
      readonly parentCallId?: string;
      readonly parentAgentId?: string;
      readonly description: string;
      readonly kind?: string;
      readonly model?: string;
      readonly background: boolean;
      readonly depth?: number;
      readonly time: number;
    }
  /** 子代理报告了进度。 */
  | {
      readonly type: 'subagent.progress';
      readonly agentId: string;
      readonly summary?: string;
      readonly lastTool?: string;
      readonly usage?: SubagentUsage;
    }
  /** 子代理已结束。 */
  | {
      readonly type: 'subagent.end';
      readonly agentId: string;
      readonly status: 'completed' | 'failed' | 'cancelled' | 'unknown';
      readonly summary?: string;
      readonly usage?: SubagentUsage;
      readonly time: number;
    }
  /**
   * 一个后台任务已启动。`callId` 是确认它的工具调用 id；`command` 在已知时
   * 为完整调用命令。`hidden` = 后端声明不属于活动的内务工作（无卡片、
   * 无活动标签、无结算提示）。
   */
  | {
      readonly type: 'task.start';
      readonly taskId: string;
      readonly kind: string;
      readonly description: string;
      readonly command?: string;
      readonly callId?: string;
      readonly background: boolean;
      readonly outputFile?: string;
      readonly hidden?: boolean;
      readonly time: number;
    }
  /**
   * 后台任务发生了变化。`outputFile` = 任务写入输出的
   * 位置（按后端报告的值；读取方会校验）；`progress` =
   * 单行实时状态。
   */
  | {
      readonly type: 'task.update';
      readonly taskId: string;
      readonly patch: {
        readonly status?: TaskStatus;
        readonly description?: string;
        readonly error?: string;
        readonly background?: boolean;
        readonly outputFile?: string;
        readonly progress?: string;
      };
    }
  /** 观测到后台任务的输出（`callId` = 读取它的工具调用）。 */
  | {
      readonly type: 'task.output';
      readonly taskId: string;
      readonly text: string;
      readonly time: number;
      readonly callId?: string;
    }
  /** 后台任务已完成。 */
  | {
      readonly type: 'task.end';
      readonly taskId: string;
      readonly status: 'completed' | 'failed' | 'stopped';
      readonly summary?: string;
      readonly outputFile?: string;
      readonly time: number;
    }
  /** 活跃后台任务的完整集合（替换之前的集合）。 */
  | { readonly type: 'tasks.snapshot'; readonly taskIds: readonly string[] }
  // ── 上下文与模式 ──────────────────────────────────────────────────────────
  /** 上下文压缩已开始（`cancellable` 仅对此进程可中止的压缩为 true）。 */
  | {
      readonly type: 'compaction.start';
      readonly trigger: 'manual' | 'auto';
      readonly cancellable: boolean;
      readonly time: number;
    }
  /** 压缩模型调用额外产生了 `outputChars` 个字符。 */
  | { readonly type: 'compaction.progress'; readonly outputChars: number }
  /** 一次压缩已关闭（已提交或已放弃）。`contextReplaced` 确认
   *  替换发生，区别于宿主无结果的压缩括号。 */
  | {
      readonly type: 'compaction.end';
      readonly ok: boolean;
      readonly contextReplaced?: boolean;
      readonly summary?: string;
      readonly preTokens?: number;
      readonly postTokens?: number;
      readonly error?: string;
      readonly time: number;
    }
  /** 模型的上下文窗口已知。 */
  | { readonly type: 'context.capacity'; readonly contextWindow: number }
  /** 后端测量的上下文用量。 */
  | {
      readonly type: 'context.usage';
      readonly used: number;
      readonly max?: number;
      readonly categories?: readonly {
        readonly name: string;
        readonly tokens: number;
        readonly kind: string;
      }[];
    }
  /** 会话的模型已更改。 */
  | {
      readonly type: 'model.changed';
      readonly model: string;
      readonly provider?: string;
      readonly source: 'user' | 'fallback' | 'resume' | 'settings';
    }
  /** 推理强度已变更（`null` = 后端默认值）。 */
  | { readonly type: 'effort.changed'; readonly effort: string | null }
  /** 后端原生模式（权限模式）已变更。 */
  | { readonly type: 'mode.changed'; readonly modeId: string }
  /** 后端的命令列表已更改。 */
  | { readonly type: 'commands.changed'; readonly commands: readonly CommandInfo[] }
  /**
   * 目标变更（MOSS 原生）。`operation: 'round'` 仅将已准入轮次计数器推进到
   * `round`；`clear` 丢弃目标；带 `goal` 的任何其他操作替换快照
   * （`roundsStarted` 缺失 = 保留当前计数）。
   */
  | {
      readonly type: 'goal.change';
      readonly goal?: GoalSnapshot;
      readonly operation: string;
      readonly roundsStarted?: number;
      readonly round?: number;
    }
  /** 最新的待办列表快照。 */
  | { readonly type: 'todo.write'; readonly items: readonly TodoPanelItem[] }
  /**
   * 已选择一个 agent 预设（MOSS 原生）。`aliases` 是指代同一预设的
   * 名称，因此在旧名称下记录的转录会显示
   * 用户当前使用的拼写。
   */
  | {
      readonly type: 'preset.selected';
      readonly preset: string;
      readonly aliases?: readonly string[];
    }
  /** 活动的系统提示文本（空文本会清除它）。 */
  | { readonly type: 'system.prompt'; readonly text: string }
  /**
   * 下一次模型调用的请求配置（MOSS `request/header`）：
   * 用量归属的模型（缺失 = 未知，回退到
   * 会话模型）以及声明时的推理 effort。
   */
  | { readonly type: 'request.header'; readonly model?: string; readonly effort?: string }
  // ── 代理间消息 ───────────────────────────────────────────────────────────
  /**
   * 观察到的 agent↔agent 中继：MOSS 父级的 SendMessage 工具
   * 调用/结果，由后端转换器在调用流式传输时发出，
   * 并在其结果落定时再次发出（相同 `message.messageId`；状态只会
   * 前进，无法识别的结果标记为 'unknown'，而不是猜测
   * 投递状态）。MOSS 中继源直接在适配器侧从持久化的
   * 会话事件中折叠，因此不会在此发出事件。
   */
  | { readonly type: 'agent.message'; readonly message: AgentMessageView }
  // ── 通知 ──────────────────────────────────────────────────────────────
  /** 给用户的后端通知。 */
  | {
      readonly type: 'notice';
      readonly level: 'info' | 'notice' | 'warning' | 'error';
      readonly text: string;
      readonly key?: string;
      readonly callId?: string;
    }
  /** 订阅 / 速率限制利用率已变更。 */
  | { readonly type: 'rate-limit'; readonly info: RateLimitView }
  /** 词汇表中没有名称的后端原生事件（插件渲染器接缝）。 */
  | { readonly type: 'custom'; readonly nativeType: string; readonly data: unknown };

/** 每个事件的 `type` 标签。 */
type AgentEventType = AgentEvent['type'];

/** 将联合类型收窄为单个变体。 */
export type AgentEventOf<T extends AgentEventType> = Extract<AgentEvent, { readonly type: T }>;

/** 批次元数据：`replay` = 正在重绘的已定型历史，而非实时。 */
export interface AgentEventMeta {
  readonly replay: boolean;
  /**
   * 通道发布该批次有多紧急：`sync`（持久变更，默认值）、
   * `frame`（高频流数据，合并到下一个渲染帧）、
   * `none`（本身没有任何渲染器可见内容）。后端
   * 知道自己的哪些输入是 token 速率级的；空批次仍
   * 携带其来源的唤醒信号。
   */
  readonly wake?: 'sync' | 'frame' | 'none';
}
