// UI/TUI/src/view/contracts/channel-view.ts
/** 宿主拥有的进程内 Channel 契约。不导入运行时或上游模块。 */

/** 实时编辑器选区投影（IDE 选区通道）：当 IDE 推送时，
 *  为编辑器缓冲区自身的文本（协议 2 —— 包含未保存的编辑），
 *  外加坐标。结构上镜像适配器的
 *  SelectionSnapshot，但不从适配器层导入（此端口
 *  不接受任何运行时或上游导入）。 */
export interface ChannelSelection {
  /** 相对于工作区或绝对的文件路径，按扩展报告的原样。 */
  readonly path: string;
  /** 第一个选中的行，从 0 开始。 */
  readonly startLine: number;
  /** 最后选中的行，从 0 开始且包含该行。 */
  readonly endLine: number;
  /** 当编辑器选区折叠为空时为 true。 */
  readonly isEmpty: boolean;
  /**
   * 协议 2：编辑器缓冲区中选区的自身文本，与用户所见
   * 完全一致。提交路径原样附带它；缺失时
   * （协议 1 推送）回退为从磁盘读取文件。
   */
  readonly text?: string;
  /** 协议 2：文本来源的编辑器文档版本。 */
  readonly documentVersion?: number;
}

/** 某次已消费的选区为已提交消息贡献的内容，记录在用户行旁边，
 *  以便 transcript 渲染 "Selected N lines from <file>" 指示。`lines` 是
 *  钳制后实际附加的行数——模型实际收到的结果，而非请求值。 */
export interface SelectionAttachment {
  readonly lines: number;
  /** 扩展报告的原样路径（绝对路径或相对于工作区）。 */
  readonly path: string;
}

/**
 * 侧边栏暂存到输入区的一个上下文（“Send to Chat”，§6.7）：
 * 面板行自身的标题加上面向模型的文本。输入区会在
 * 输入行上方为每个条目渲染一个标签，而下一次提交会追加
 * `<attached-context …>` 块——与相邻的 IDE
 * 选区通道执行的一次性消费相同（暂存上下文会由携带它的
 * 消息消耗掉）。
 */
export interface AttachedContext {
  /** 由通道生成的稳定句柄（`ctx-N`），用于分离单个条目。 */
  readonly id: string;
  /** 上下文来自何处。目前只有面板；判别字段是
   *  显式的，避免未来的来源被误认为面板行。 */
  readonly source: 'panel';
  /** 贡献行在其面板内部的身份（任务 id、会话
   *  id 等）——与 `title` 配对构成替换键。 */
  readonly sourceId: string;
  /** 面向用户的 composer chip 标签（例如 `Job #142`）。 */
  readonly title: string;
  /** 面向模型的主体，已上限为 `MENTION_MAX_FILE_CHARS`。 */
  readonly content: string;
  /** 截断上限后 `content` 的长度——模型实际将得到的内容。 */
  readonly chars: number;
  /** 面板内容超过上限并在附加时被截断则为 true；
   *  随后块构建器会追加可见的 `[… truncated]` 标记。 */
  readonly truncated: boolean;
}

/**
 * 后端为其自身会话发布的一个工作活动行值。
 * 与 MOSS `moss-working-activity` 插件的会话投影形状相同，
 * 因此没有该插件的后端（MOSS 自己折叠）也能提供相同的
 * 工作行。消费者在渲染前用 `asActivityView` 收窄类型，
 * 因此格式错误的值会被丢弃，而不是显示成半成品。
 */
export interface WorkingActivityView {
  /** 该行处于哪个阶段；`idle` 表示“不渲染任何内容”。 */
  readonly phase: 'idle' | 'waiting' | 'thinking' | 'tool' | 'done';
  /** 后端在 `updatedAt` 时渲染的那一行。 */
  readonly line: string;
  /** `line` 是否计入已用时间（此端口发布落定后的文案，
   *  因此除非后端重新渲染该行，后端给出的值为 `false`）。 */
  readonly live: boolean;
  /** 当该行描述正在运行的工具时的工具动作动词。 */
  readonly label?: string;
  /** 工具详情片段（路径 / 命令 / 模式），若有。 */
  readonly detail?: string;
  /** 当前显示的风趣短语或 `⏵` 自我叙述（若有）。 */
  readonly phrase?: string;
  /** 当前轮次中完成的工具。 */
  readonly toolCount: number;
  /** 当前阶段开始的挂钟时间。 */
  readonly phaseStartedAt: number;
  /** 当前轮次开始的墙钟时间（尚未开始任何轮次时为 0）。 */
  readonly turnStartedAt: number;
  /** 最后一个折叠事件的时间戳（该值的新鲜度）。 */
  readonly updatedAt: number;
  /** 该行渲染时使用的语言。 */
  readonly lang: 'zh' | 'en';
}

/**
 * 一行渲染的转录。MOSS 会话日志是事实来源：
 * 行派生自 `session/event` 记录（以及初始的
 * `agent.session.events` 重放），绝不来自乐观的本地状态。
 */
export interface ChatRow {
  id: number;
  kind:
    | 'user'
    | 'assistant'
    | 'tool'
    | 'notice'
    | 'reasoning'
    | 'interrupt'
    | 'local'
    | 'local-output'
    | 'compact'
    | 'subagent'
    | 'job'
    | 'turn-summary';
  /** 非人类用户行的额外标签（例如 `steering`）。 */
  label?: string;
  /** 由另一个 agent 发送的 `user` 行（Agent Teams 同伴消息）：其名称。 */
  sender?: string;
  /** 中断行：后端名称，与本地化记录文本分开保存。 */
  interruptBackend?: string;
  /** `!command` 行的实际执行位置。 */
  executionTarget?: string;
  text: string;
  /** 折叠紧凑行的仅摘要预览；文本保持完整。 */
  compactPreview?: string;
  /** 持久会话图像块，通过附件存储懒加载。 */
  images?: readonly TranscriptImage[];
  /** 当 assistant 步骤仍在流式输出块时为 true。 */
  streaming?: boolean;
  /** 保持已定型的推理行展开，直到当前回合结束。 */
  thinkingOpen?: boolean;
  /** 出现在 `tool` 行上；卡片模型。 */
  tool?: ToolRow;
  /** 存在于 `turn-summary` 行上；该轮次的用量台账。 */
  turnUsage?: TurnUsageSummary;
  /** 存在于 `subagent` 行上；子 agent 状态快照。 */
  subagent?: SubagentRow;
  /** 存在于 `job` 行上；后台任务状态快照。 */
  job?: JobRow;
  /** 出现在共享 ≥2 个连续卡片运行的 `job` 行上：
   *  分组装饰（链轨 + 折叠摘要）。渲染派生状态：
   *  仅写入转录行预处理阶段的浅拷贝
   *  （行可能从会话投影冻结到达），绝不由
   *  投影写入，也绝不写入共享行对象。 */
  jobGroup?: JobGroupRow;
  /** 事件的挂钟时间（transcript 模式元数据，助手行）。 */
  time?: number;
  /** 定型后出现在 `reasoning` 行上：思考的实际耗时。 */
  durationMs?: number;
  /** 出现在仅以估算 token 数报告思考（无思考文本）的后端的
   *  `reasoning` 行上：最新的估算值。
   *  一旦有文本到达，文本仍优先于计数。 */
  reasoningTokens?: number;
  /** 来源会话事件 seq——出现在每个由日志派生的行上（用户行上
   *  是 rewind 分叉锚点；其余行用于窗口下限记账）。 */
  seq?: number;
  /** 当行的后端自身持久锚点不是该行的
   *  `seq` 时使用：`user` 行的回退锚点（MOSS 消息 uuid）、
   *  `assistant`/`reasoning` 行的消息（MOSS API 消息 id，
   *  "load earlier" 用它查找折叠行来自的记录）；在 MOSS 行上
   *  缺失，因为其锚点就是 seq 本身。 */
  anchor?: string;
  /** 该行的完整文本被折叠以保持转录窗口有界时为 true
   *  （见 MAX_ROWS）；会话日志仍保留完整内容，
   *  loadOlder() 可恢复它。 */
  folded?: boolean;
  /** loadOlder() 从日志恢复该行时为 true；恢复的行
   *  豁免于下一次折叠处理，使恢复不会被立即撤销。 */
  restored?: boolean;
  /** 在由 LIVE 事件处理创建的行上为 true（非重放/恢复/折叠
   *  还原）——平滑流式显示仅对新到达的
   *  内容动画；重放的历史必须完整绘制。在创建实时行时设置，
   *  同一行稍后的实时结算会重新设置，重放批次
   *  （投影 `apply(…, { replay: true })`）会将其丢弃。 */
  fresh?: boolean;
  /** 出现在提交时消耗了实时 IDE 选择的用户行上：
   *  转录会在气泡上方渲染 "Selected N lines" 指示器。 */
  selectionAttached?: SelectionAttachment;
}

/** 工具调用卡片状态：单次工具调用的呈现。 */
export interface ToolRow {
  readonly callId: string;
  readonly name: string;
  /** 模型产生的原始 JSON 参数（显示时截断）。 */
  argsText: string;
  /** 完整参数，Ctrl+O 详细模式开启时显示；行折叠时
   *  丢弃（会话日志保留它）。 */
  argsFull?: string;
  status: 'running' | 'ok' | 'error';
  resultText?: string;
  /** 完整结果文本，在 Ctrl+O 详细模式开启时显示。 */
  resultFull?: string;
  errorText?: string;
  /** 来自 moss-tools `presentCall` 的工具自有渲染意图（diff/terminal/
   *  generic）。驱动结构化卡片主体而非原始文本。 */
  callView?: ToolCallView;
  /** 来自 `presentResult` 的工具自有完成态视图（已应用的 diff
   *  hunk、终端输出、读取内容……）。一旦设置即优先于 callView。 */
  resultView?: ToolResultView;
  /** 调用的墙钟开始时间（运行时显示实时耗时）。 */
  startedAt: number;
  /** 已确定的挂钟持续时间，由 tool/result 写入。 */
  durationMs?: number;
  /**
   * 运行中调用的实时输出（`tool.output`）：投影器保留的
   * 有界尾部（最多 200 行 / 16 KiB），原始内容 —— 包含 ANSI 和回车符；
   * 卡片会清理它显示的少数几行。当调用没有实时打印任何内容时
   * 缺失；结果稳定后移除。
   */
  liveOutput?: string;
  /** 为保持 `liveOutput` 有界而从头部丢弃的整行数。 */
  liveOutputDropped?: number;
}

/**
 * 代理声明为最终交付物的一个文件（`present`）。`path` 是
 * 模型书写的路径，也是卡片显示的内容；`target`（若存在）
 * 是结果解析出的绝对路径（点击目标和
 * 元数据来源，因此后续工作目录变化无法重定向它）。
 * `description` 是模型为用户附上的可选说明。
 */
export interface ToolPresentedFile {
  readonly path: string;
  /** 产出工具解析出的绝对路径（若其报告了）。 */
  readonly target?: string;
  readonly description?: string;
  /** 当呈现器能 stat 到文件时的大小（字节）。 */
  readonly size?: number;
  /** 呈现器能 stat 时的最后修改时间（Unix 纪元毫秒）。 */
  readonly mtimeMs?: number;
}

/** 待处理调用的渲染意图（moss-tools ToolCallView 的结构子集；
 *  `files` 是本应用为显式交付自有的卡片，见
 *  {@link ToolPresentedFile}）。 */
export type ToolCallView = ToolViewMeta &
  (
    | { readonly card: 'generic'; readonly title: string; readonly kind?: string }
    | {
        readonly card: 'terminal';
        readonly title: string;
        readonly description?: string;
        readonly cwd?: string;
      }
    | { readonly card: 'diff'; readonly title: string; readonly diffs: readonly ToolFileDiff[] }
    | { readonly card: 'files'; readonly files: readonly ToolPresentedFile[] }
  );

/**
 * 工具视图的可选后端装饰：工具显示名的 i18n 键
 * （`tool-name-*`；缺失 = 卡片本地化原始工具 id）
 * 及其颜色族（缺失 = 由工具 id 推导）。
 */
export interface ToolViewMeta {
  readonly displayKey?: string;
  readonly category?: 'mutate' | 'exec' | 'other';
  /** 此卡片目标的单个文件（当其头部命名了一个文件时）：
   *  卡片给该段加下划线，并在点击时打开文件菜单。仅当
   *  恰好存在一个目标且标题携带此路径时设置（
   *  `view/patch-tool.ts` 中的 `apply_patch` 重写）；缺失时
   *  由现有的 `path`/参数解析负责。 */
  readonly filePath?: string;
}

/**
 * 工具呈现中的一项文件变更：修改前/后文本
 * （moss-tools FileDiff；差异为显示而计算），或者——对于
 * 只有补丁的后端——一个文件的统一 diff hunk，其
 * 真实行号由卡片显示（`@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n`；
 * 文件头可选）。`change` 标记新增/删除的文件；
 * `movePath` 标记移动文件的目标位置。
 */
export type ToolFileDiff =
  | {
      readonly path: string;
      /** 先前内容。`null` 表示没有可用的前置镜像（新
       *  文件，或调用时覆盖且呈现器无法读取其先前内容）
       *  ——并不表示旧文件为空。 */
      readonly oldText: string | null;
      readonly newText: string;
      /** 文本首行所在的文件行号（从 1 起），仅当
       *  生产者知道该文本是整份文件映像（或已知切片）时设置。
       *  缺失表示位置未知：统一卡片会渲染各个
       *  hunk，但不打印文件行号，而不是凭空编造
       *  （#250 P2-3、#1777）。 */
      readonly oldStart?: number;
      readonly newStart?: number;
    }
  | {
      readonly path: string;
      readonly patch: string;
      readonly change?: 'add' | 'delete' | 'update';
      readonly movePath?: string;
    };

/** 已完成调用的渲染意图（moss-tools 的 ToolResultView 的结构子集，
 *  外加本应用的 `files` 交付卡片）。`web` 结果和
 *  未知形状回退为原始文本。 */
export type ToolResultView = ToolViewMeta &
  (
    | {
        readonly card: 'generic';
        readonly title?: string;
        readonly content?: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
      }
    | {
        readonly card: 'terminal';
        readonly title?: string;
        readonly output?: string;
        readonly exitCode?: number;
        readonly signal?: string;
      }
    | { readonly card: 'diff'; readonly title?: string; readonly diffs: readonly ToolFileDiff[] }
    | {
        readonly card: 'read';
        readonly title?: string;
        readonly path?: string;
        readonly content?: ReadonlyArray<{ readonly type: string; readonly text?: string }>;
      }
    | { readonly card: 'files'; readonly files: readonly ToolPresentedFile[] }
    | {
        readonly card: 'search';
        readonly shape: 'matches';
        readonly title?: string;
        readonly files: ReadonlyArray<{
          readonly path: string;
          readonly matches: ReadonlyArray<{ readonly lineNumber: number; readonly line: string }>;
        }>;
        readonly truncated: boolean;
        readonly total: number;
      }
    | {
        readonly card: 'search';
        readonly shape: 'paths';
        readonly title?: string;
        readonly paths: readonly string[];
        readonly truncated: boolean;
        readonly total: number;
      }
  );

export interface SubagentRow {
  agentId: string;
  runId?: string;
  description: string;
  /** 来自父目录的面向模型名称（rc.2 payload v3）：根为
   *  `lead`，后代路径形如 `reviewer/checker`。在名称出现之前
   *  记录的历史子代理上缺失。 */
  name?: string;
  /** 来自内核目录事件的持久创建模式；在父日志的
   *  `subagent/catalog` 事实到达之前缺失（仅总线发现）。 */
  mode?: 'one-shot' | 'continuable' | 'unknown';
  provider?: string;
  model?: string;
  effort?: string;
  status: SubagentState['status'];
  startedAt: number;
  completedAt?: number;
  durationMs?: number;
  outputLines: string[];
  toolCalls: SubagentState['toolCalls'];
  tokens?: SubagentState['tokens'];
  summary?: string;
  stopReason?: string;
  error?: string;
  /** 在后台运行（委托调用在启动时已返回）。 */
  background?: boolean;
  /** 派发嵌套深度：1 = 由主循环派发，N+1 = 由深度 N 的 agent 派发。 */
  depth?: number;
}

/** 子代理的一次已稳定运行，在可继续的子代理于同一 `agentId` 下
 *  开启下一次运行后保留。通道失败计数读取这些而不是
 *  实时行（后者始终只保存最新一次运行）。 */
interface SubagentSettledRun {
  readonly runId: string;
  readonly provider?: string;
  readonly status: SubagentStatus;
}

export interface SubagentState {
  agentId: string;
  runId?: string;
  description: string;
  /** 来自父目录的面向模型名称（rc.2 payload v3）：根为
   *  `lead`，后代路径形如 `reviewer/checker`。在名称出现之前
   *  记录的历史子代理上缺失。 */
  name?: string;
  /** 来自 `subagent/catalog` 的持久创建模式（one-shot 会耗尽；
   *  continuable 可跨 epoch 存活并接受后续提示）。 */
  mode?: 'one-shot' | 'continuable' | 'unknown';
  provider?: string;
  model?: string;
  effort?: string;
  status: SubagentStatus;
  startedAt: number;
  completedAt?: number;
  endedAt?: number;
  /** 此子代理已稳定的运行记录，最旧在前且有界。可继续的子代理
   *  在各次运行间复用 `agentId`，因此实时状态只描述
   *  最新一次运行；通道失败计数改为读取此历史。 */
  settledRuns?: readonly SubagentSettledRun[];
  local?: boolean;
  parentSessionId?: string;
  sessionId?: string;
  stopReason?: string;
  error?: string;
  /** 面向旧消费者的兼容投影。 */
  output: string[];
  outputEvents: SubagentOutputLine[];
  toolCalls: SubagentToolCall[];
  tokens?: SubagentTokenUsage;
  /** 后端自己的工具计数报告（`usage.tool_uses`）。优先于
   *  本地保存的记录，后者会遗漏 lane 帧。 */
  reportedToolUses?: number;
  /** 后端自身的时长报告（`usage.duration_ms`），不含
   *  宿主的接收延迟；按 run 计（恢复的 run 报告自己的时长）。 */
  reportedDurationMs?: number;
  /** 后端最后一次看到子代理运行的工具（`task_progress`）。 */
  lastTool?: string;
  summary?: string;
  /** 在后台运行（委托调用在启动时已返回）。 */
  background?: boolean;
  /** 派发嵌套深度：1 = 由主循环派发，N+1 = 由深度 N 的 agent 派发。 */
  depth?: number;
  /** 生成此子级的 agent，前提是后端将其作为事实给出
   *  （MOSS 恢复回填：`parent_agent_id` / 委派的
   *  转录本）。缺失 = 父级未知：depth 1 仍表示主循环
   *  子级，但不会仅凭深度推断更深的树。驱动
   *  工作台的父级/兄弟面板。 */
  parentAgentId?: string;
}

/** 适配器和所有视图使用的统一子代理活动领域模型。 */

export type SubagentStatus =
  'starting' | 'running' | 'completed' | 'failed' | 'cancelled' | 'unknown';

export interface SubagentOutputLine {
  kind: SubagentOutputKind;
  text: string;
  at: number;
  /** 当该行仍在吸收流式增量时为 false。 */
  settled?: boolean;
}

export type SubagentOutputKind = 'text' | 'thinking' | 'tool' | 'error' | 'system';

export interface SubagentToolCall {
  id?: string;
  name: string;
  status: 'running' | 'completed' | 'failed';
  startedAt: number;
  endedAt?: number;
  argsPreview?: string;
  resultPreview?: string;
  error?: string;
}

interface SubagentTokenUsage {
  input?: number;
  output?: number;
  total?: number;
  context?: number;
}

/** 单条镜像任务行的输出流标签；缺省 = 普通 stdout。 */
type BackgroundJobOutputChannel = 'stdout' | 'stderr' | 'log';

/** 一行镜像输出。`channel` 沿用内核分块标签（`stderr` 渲染为红色，
 * `log` = 模型永远看不到的生产者叙述）；`gapBefore` 标记该行之前丢失的
 * 字节（环形缓冲淘汰 / 生产者间隙）——UI 会在其上方渲染一个暗色的
 * `…dropped…` 横幅。 */
export interface BackgroundJobOutputLine {
  text: string;
  channel?: BackgroundJobOutputChannel;
  gapBefore?: true;
}

/** 作为实时 transcript 卡片的一个后台任务（见 `kind: 'job'`）。 */
export interface JobRow {
  id: string;
  kind: string;
  label: string;
  status: BackgroundJobStatus;
  detail?: string;
  /** 实时生产者进度行（`3/10`、阶段名）；定型时清除。 */
  progress?: string;
  startedAt: number;
  finishedAt?: number;
  /** 供给卡片三行瀑布流的镜像输出尾部。 */
  outputLines: readonly BackgroundJobOutputLine[];
}

/**
 * 连续一组后台任务卡片的组装饰。
 *
 * 一批 `run_in_background` 调用会以 N 张相邻卡片的形式出现（任务
 * 投影在一次同步中推送整个名单），每张卡片都要付出一个空白
 * 分隔行——一堆几乎相同的行，没人会逐张去读。因此转录将
 * ≥2 个相邻任务行视为一个组：成员之间去掉空行，
 * 左侧共享一条链式轨道，组标题汇总这一批任务；
 * 所有成员定稿后，整个组折叠为仅剩那行标题
 * （点击 / Ctrl+O 展开）。
 *
 * 派生状态：它附着在每轮对行的浅拷贝上（共享行可能来自
 * 会话投影而处于冻结状态），以便渲染器和高度签名都能读取它，
 * 且每当可见行窗口重建时都会从头重新计算。
 */
export interface JobGroupRow {
  /** 组标题行：唯一渲染标题/折叠线的成员。 */
  head: boolean;
  /** 最后一个成员：用 `╰` 封口线闭合圆角轨道。 */
  last: boolean;
  /** 运行中的成员数（≥2——单个作业卡片保持不分组）。 */
  count: number;
  /** 整个分组折叠进标题行（仅在头部有意义）。 */
  folded: boolean;
  /** 仍然存活的成员（running + stopping）。 */
  running: number;
  completed: number;
  failed: number;
  killed: number;
  /** 最早成员开始时间。 */
  startedAt: number;
  /** 最新成员完成时间；有任何成员仍在活动时缺省。 */
  endedAt?: number;
}

/**
 * 面向 UI 的后台作业投影（`/jobs` 面板、转录卡片、状态栏小标签、完成提示）。
 *
 * 领域模型位于 MOSS 作业注册表之上。
 * 该注册表是可选服务，TUI 从不硬依赖它：channel.ts 通过本地结构类型
 * （{@link JobsRuntime}）访问它，因此不含 jobs 插件的组合也能原样加载 UI，
 * 只是该功能静默关闭。
 *
 * 两条注册表规则塑造了这里的一切：
 *
 * - `read()` 是消费式的（每个作业一个游标），且终态读取会把作业标记为已
 *   报告，这会吃掉所属代理的 `job_output` 增量并抑制其完成通知。因此 UI
 *   从不调用 `read()`。输出镜像分两层：当内核事件总线可达时
 *   （`events.subscribe`，真实注册表上存在），UI 维护自己的字节游标，并在
 *   每个 `output` 事件上拉取非消费式的 `readAt` 增量——无需模型轮询即可
 *   实时输出；在没有总线的内核上，则回退为在代理自身的 `job_output` 工具
 *   结果流经会话事件日志时进行镜像（{@link BackgroundJobStore.onOutputSeen}）。
 * - 作业是进程本地的并带所有者围栏。`list(agent)` 恰好返回当前对话拥有的
 *   作业（加上无主作业）；存活期间消失的作业是被拆除取消的（所有者释放 /
 *   会话切换），并被冻结为 `killed`，使任何转录卡片都不会永远跳动。
 *
 * @module jobs
 */

/** 终端 / 实时生命周期状态，镜像自注册表契约。 */
export type BackgroundJobStatus = 'running' | 'stopping' | 'completed' | 'killed' | 'failed';

/** 会话助手消息的累计 token 总数。 */
export interface TokenUsage {
  input: number;
  output: number;
  /** 整个会话的提示缓存命中 token（按命中费率计价）。 */
  cacheRead: number;
  /** 整个会话的提示缓存写入 token（按未缓存输入计价）。 */
  cacheWrite: number;
  /** 高峰时段 token（按高峰费率计费）——每次用量按其事件时间归入
   *  对应桶，因此跨越两个时间窗的会话按各自窗口计价，而不是
   *  全部按当前费率计价。 */
  peak: TokenBucket;
  /** 非高峰时段 token（按空闲费率计费）。 */
  idle: TokenBucket;
}

/** One 计费时段（高峰/空闲）的 token 累计。 */
export interface TokenBucket {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

/** 一个模型的峰谷计价桶（与 {@link TokenUsage} 的 peak/idle 同构）。 */
export interface CostTokenBuckets {
  peak: TokenBucket;
  idle: TokenBucket;
}

/** 一个已完成轮次的使用量账本：该轮次各
 * 助手消息使用量之和。每条消息报告自身的请求，因此总和
 * 即该轮次总量，并与累计 `tokens` 保持分离（后端的
 * 轮次级报告不得再叠加其上）。缺失的传输
 * 字段保持缺失：`cacheKnown` 区分“路由报告缓存为零”
 * 与“路由完全不报告缓存”，因此 UI 绝不会显示凭空捏造的
 * 零。 */
/**
 * 一个回合如何结束，使用所有后端将自身关闭原因映射到的共享
 * 词汇：`completed` 运行到结尾，`interrupted` 被用户取消
 * （或因崩溃而成为孤儿），`error` 失败，`stopped` 因
 * 后端释放了会话而结束（不是用户操作）。
 */
export type TurnOutcome = 'completed' | 'interrupted' | 'error' | 'stopped';

export interface TurnUsageSummary {
  readonly input: number;
  readonly output: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  /** 本轮线上存在任何缓存字段时为 true。 */
  readonly cacheKnown: boolean;
  /** 本回合内失败并被取代的尝试（API
   * 重试）；0 表示不渲染重试分段。 */
  readonly retries: number;
  /** turn.start → turn.end 的挂钟跨度（毫秒）。 */
  readonly durationMs: number;
  /** 本回合最后一次请求运行的模型 id，后端报告时才有；
   *  缺失时不用会话模型猜测。 */
  readonly model?: string;
  /** 当 `model` 与上一回合不同（或为首个带模型的
   * 回合）时为 true。仅此时该行才显示模型名，因为每回合重复
   * 未变的模型是噪音；命令仍能看到它。 */
  readonly noteModel?: boolean;
  /** 该轮次请求固定的推理强度（已知时）。 */
  readonly effort?: string;
  /** 回合如何结束；被中断回合的账本是不完整的，
   * 该行会说明。被释放的会话为 `stopped`：同样不完整，但不是
   * 用户中断，因此渲染时不带该标记。 */
  readonly outcome: TurnOutcome;
}

/**
 * 本会话主会话用量按模型分桶（费用估算输入，见 estimateCostFromBucketsCny）。
 * `channel.tokens` 的语义与既有显示不变；本字段只服务计价，会话中途换模型时
 * 历史用量留在原模型桶，不会被新模型重估。
 */
export interface SessionCostByModel {
  [model: string]: CostTokenBuckets;
}

/**
 * 子代理 durable 用量按 (provider, model) 分桶——子代理各自模型不同，价格
 * 也就不同；未计价判定由计价纯函数按 provider/model 完成。
 */
export interface SubagentCostEntry {
  provider: string;
  model: string;
  buckets: CostTokenBuckets;
}

/** 显示在提示输入框上方的临时状态消息。 */
export interface NotificationItem {
  id: number;
  text: string;
  /** 主题颜色键；默认为 dim。 */
  color?: 'error' | 'warning' | 'success';
  /** 经过这么多 ms 后自动消失（默认 4000）；0 = 粘性，
   *  仅通过提前消失句柄移除。 */
  timeoutMs: number;
}

/**
 * 会话进行中的压缩（`/compact`，或轮次边界处的自动压力压缩），
 * 即输入框上方状态行的渲染形式。宿主不暴露比例进度：压缩是两个持久会话事件
 * 之间的一次模型调用，因此这只携带可观察的内容——括号何时打开、
 * 该调用是否已开始产生输出、已产生多少，以及此进程是否可以中止它。
 */
export interface CompactionStatus {
  /** 压缩区间开启时的挂钟毫秒时间。 */
  readonly startedAt: number;
  /** 在摘要器输出第一个 chunk 之前为 `prefill`：重放
   *  对话前缀是一个漫长的静默阶段，没有可计数的内容。
   *  输出开始流式传输后为 `summary`。 */
  readonly phase: 'prefill' | 'summary';
  /** 压缩模型调用流式输出的字符数（见 `phase`）。 */
  readonly outputChars: number;
  /** 仅对本进程启动的压缩为 true，因此只有它能中止。 */
  readonly cancellable: boolean;
}

/**
 * 在通道上暴露的持久同会话目标投影（参见
 * {@link Channel['goal']}）。镜像目标领域的 `GoalSnapshot` +
 * 重放计数器；在本地声明，使 UI 无需依赖 moss-goal。
 */
export interface ChannelGoal {
  id: string;
  revision: number;
  objective: string;
  phase: 'active' | 'paused' | 'blocked' | 'complete';
  /** 允许的目标轮次总上限。 */
  maxGoalRounds: number;
  /** 迄今允许的最高续接轮次。 */
  roundsStarted: number;
  /** 仅在 `phase` 为 `blocked` 时存在。 */
  blockedReason?: { code: string; message: string };
  /**
   * 按 token 与时间预算目标的 backend（MOSS）在此报告消耗；目标面板和
   * 状态行随后显示它而非轮次计数。MOSS 目标不携带预算（仍显示轮次读数）。
   * `tokenBudget: null` = 无上限。
   */
  budget?: { tokensUsed: number; tokenBudget: number | null; timeUsedSeconds: number };
}

/** 最新 todo 列表快照中的一项（对应 moss-tool-todo 的
 *  `TodoItem`；本地声明，使适配器无需依赖该插件）。 */
export interface TodoPanelItem {
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
}

/**
 * 当前代理的新对话将加载的所有内容的快照：
 * 组装好的系统提示（有序章节、动态上下文、工具）、
 * 基线发现将注入的工作区指令文件，以及技能目录。
 * 在本地声明，使屏幕和辅助函数消费自包含的
 * 契约，而不是 moss-system-prompt/moss-skill 类型。
 */
export interface LoadedContext {
  /** 严格变量插值后的有序系统提示词分段。 */
  readonly sections: readonly LoadedContextEntry[];
  /** 动态上下文贡献（运行时快照片段）。 */
  readonly contexts: readonly LoadedContextEntry[];
  /** 为 cwd 发现的工作区指令文件（AGENTS.md 家族）。 */
  readonly files: readonly LoadedContextFile[];
  /** 当技能注册表已挂载时，模型可调用的技能。 */
  readonly skills: readonly LoadedContextSkill[];
  /** 按组装顺序排列的模型可见工具。 */
  readonly tools: readonly LoadedContextTool[];
}

/** 一个具名 prompt 贡献及其模型可见文本。 */
export interface LoadedContextEntry {
  /** 提供方声明的名称（例如 `moss:identity`、`deployment:persona`）。 */
  readonly name: string;
  /** 模型为此条目接收到的插值后文本。 */
  readonly text: string;
}

/** 一个已发现的工作区指令文件（AGENTS.md 系列）。 */
interface LoadedContextFile {
  /** 面向模型的路径（例如 `./AGENTS.md`）。 */
  readonly displayPath: string;
}

/** 来自技能注册表的一个可由模型调用的技能。 */
interface LoadedContextSkill {
  readonly name: string;
  readonly description: string;
}

/** 来自提示组装的一个模型可见工具。 */
interface LoadedContextTool {
  readonly name: string;
  readonly description: string;
}

/** @internal */
/** 在模型工作期间提交、尚未被 turn 认领的一条用户消息。
 *  `steer` 落在运行中 turn 的下一个步骤边界；
 *  `followup` 等待该 turn 结束。 */
export interface PendingMessage {
  id: string;
  text: string;
  images: readonly ComposerImageRef[];
  placement: 'steer' | 'followup';
  /** 因中断（Esc，与 MOSS 一致）而停靠在通道侧：
   *  后端随中止的回合丢弃了其排队副本，此预览是
   *  唯一剩余的副本，在用户发送停靠区（⏎ / deliverDocked）
   *  或撤回它（Alt+↑ / ↑ 编辑器）之前不会投递任何内容。 */
  docked?: boolean;
  /** 因会话结束或其后端自行丢弃而停靠：
   *  没有后端持有副本，因此它会存活到切换到下一个会话之后。 */
  orphaned?: boolean;
  /** 提交时携带的“Send to Chat”上下文。停靠栏稍后会重发
   *  此行，此时 `consumeAttachedContexts()` 已取走实时 chip，
   *  因此快照随行一起传递，否则模型会丢失该上下文。 */
  contexts?: readonly AttachedContext[];
}

/**
 * Subagent 行：显示 subagent 的生命周期（started → running → completed/failed）。
 * 由 agent.task 事件和历史事件派生。
 */
/**
 * subagent 自身转录的一页（agent 能力的返回值；
 * 在此起别名，使 UI 端口保持不导入模块）。
 */
export type SubagentTranscriptView = import('./capabilities').SubagentTranscriptPage;
export interface SubagentControl {
  interrupt(agentId: string): boolean;
  /** 子级的完整转录本来源（MOSS 的磁盘子通道，或
   *  当组合提供会话持久化时 MOSS 子级自身的会话日志）。
   *  缺失 = 无转录本来源：不渲染转录本 UI，
   *  改为显示带有保留范围说明的降级尾部。
   *  Null = 不存在这样的子级。 */
  history?(
    agentId: string,
    window?: import('./capabilities').SubagentTranscriptWindow,
  ): Promise<SubagentTranscriptView | null>;
  /** 用户→agent 消息能力，仅当所绑定会话的后端实际提供时
   *  才存在；当该成员缺失时，输入框不渲染。
   *  仅由真实传输支撑：MOSS 的父级中介中继，
   *  MOSS 的直接可续传提示控制平面。 */
  message?: AgentMessageControl;
}

// ── agent-team 消息域 ───────────────────────────────────────────

/** 一条消息如何传达到代理。由后端声明
 *  传输方式；绝不猜测：
 *  'parent-mediated' —— 父模型通过其自身的 SendMessage 工具转发；
 *  'direct-continuable' —— 人类提示控制平面发送到
 *  可继续子代理的收件箱；
 *  'agent-relay' —— 相邻代理之间由模型编写的转发。 */
export type AgentMessageVia = 'parent-mediated' | 'direct-continuable' | 'agent-relay';

/** 一条消息的投递状态。折叠是单调的：视图只会
 *  前进，'unknown' 是有效的终态（从未可观测到任何投递事实），
 *  且没有显式后端事实时任何状态都不会越过 'queued'。
 *  被收件箱接受即为 'queued'，而非已读或已执行。 */
export type AgentMessageState =
  'issued' | 'queued' | 'delivered' | 'held' | 'refused' | 'expired' | 'unknown';

/** 团队中一个代理的后端中立身份：其后端寻址所用的
 *  稳定 id（MOSS 任务/调用 id、MOSS 持久子会话
 *  id），加上实际已知的展示事实。 */
export interface AgentIdentity {
  readonly agentId: string;
  readonly parentAgentId?: string;
  readonly sessionId?: string;
  /** 父级可用于寻址子级的稳定名称。缺省 = 不支持按名称
   *  寻址：通过 id 区分或隐藏提交入口。 */
  readonly name?: string;
  /** 创建标签（委托的描述）。 */
  readonly label?: string;
  readonly mode?: 'one-shot' | 'continuable' | 'unknown';
  readonly status?: SubagentStatus;
}

/** 一条发往 agent 的已观察或已提交消息。 */
export interface AgentMessageView {
  /** 已接受消息的持久 inbox/会话消息 id，绝不是本地提交 id
   *  （那是 intentId；两者要保持区分）。MOSS 的 SendMessage 观察没有
   *  子代理 inbox id：由父工具调用 id（在父 transcript 中持久化）来标识它。 */
  readonly messageId: string;
  /** channel 铸造的提交 id，当此视图源自
   *  本地 composer 提交时存在。 */
  readonly intentId?: string;
  /** 发送方：agent id / session id、保留的 'user'，或当仅知道泳道时
   *  缺失（父泳道观察渲染为
   *  父级）。 */
  readonly from?: string;
  /** 目标：agent id / 会话 id，或要求父级寻址的
   *  名称（MOSS 父级中介，解析之前）。 */
  readonly to?: string;
  readonly via: AgentMessageVia;
  readonly text: string;
  readonly state: AgentMessageState;
  /** 反向引用此视图的来源事实：父工具调用 id、
   *  持久会话 seq，或提示回执的消息 id。 */
  readonly sourceRef?: string;
  readonly observedAt: number;
  /** 该观测搭载的父会话；未知时缺省。 */
  readonly parentSessionId?: string;
}

/** 向代理的一次输入提交。 */
export interface AgentMessageSubmitInput {
  /** 稳定的子项 id（选择器所选的 AgentIdentity）。 */
  readonly targetId: string;
  /** 显示名称，当传输按名称寻址时。 */
  readonly targetName?: string;
  readonly text: string;
  /** Enter = 'queue'；仅当控件如此声明时 Ctrl+Enter = 'steer'。 */
  readonly delivery: 'queue' | 'steer';
  /** 接受前的调用方取消。 */
  readonly signal?: AbortSignal;
}

/** 单次提交的稳定结果。ok 表示传输层已接受该消息（`state` 说明进展到
 *  哪一步，没有后端事实时绝不会超过 'queued'）。失败原因使用通知渲染的
 *  固定词汇，因此不需要原始供应商错误文本。 */
export type AgentMessageSubmitResult =
  | {
      readonly ok: true;
      readonly intentId: string;
      readonly messageId?: string;
      readonly state: AgentMessageState;
    }
  | {
      readonly ok: false;
      readonly reason:
        | 'not-resumable'
        | 'unauthorized'
        | 'delivery-unavailable'
        | 'parent-unavailable'
        | 'target-ambiguous'
        | 'unavailable'
        | 'cancelled'
        | 'failed';
      readonly message?: string;
    };

/** 通道可提供的用户→agent 消息能力。仅在后端有真实
 *  传输时才存在；没有它则不渲染
 *  输入框。 */
export interface AgentMessageControl {
  readonly via: AgentMessageVia;
  /** 此处是否支持 steer 投递（Ctrl+Enter）（MOSS 直连：
   *  支持；MOSS 经由父级中转时始终是 followup，从不中断
   *  父 turn）。 */
  readonly steer: boolean;
  /** 可寻址的子级，按名册顺序排列。仅列出传输层实际可以
   *  接管的子级（MOSS：直接可续传的目录条目；MOSS：
   *  已知的 subagent 名册）。当后端名册读取失败时
   *  会 reject，使读取失败绝不会被误认为空名册。 */
  listTargets(): Promise<readonly AgentIdentity[]>;
  /** 提交一条输入框文本。传输接受它或以稳定原因失败后
   *  即解决（草稿留在调用方）。 */
  submit(input: AgentMessageSubmitInput): Promise<AgentMessageSubmitResult>;
  /** 此会话观察到的中继事实，最旧在前（from → to
   *  摘要，即 Messages 页面）。仅包含有真实来源的消息：MOSS
   *  AgentMessageSource 中继或 MOSS SendMessage 观察。 */
  messages(): readonly AgentMessageView[];
}

/** 被跟踪作业的一个有界时间线事件：生命周期和
 *  输出排空观测按到达顺序排列，接收时打上挂钟时间戳。
 *  存储为每个作业保留有界环，因此这是观测日志而非
 *  完整历史：比环更旧的条目已消失，面板
 *  会说 "latest" 而不是暗示完整性。 */
export interface JobTimelineEvent {
  readonly kind: 'started' | 'progress' | 'output' | 'gap' | 'stopping' | 'settled';
  readonly at: number;
  /** 进度行（progress）或终态详情（settled），
   *  当事件携带文本时。 */
  readonly text?: string;
  /** 本次输出排空观测到的字节数（output 事件）。 */
  readonly bytes?: number;
  /** drain 的通道标签，当内核块携带时。 */
  readonly channel?: BackgroundJobOutputChannel;
}

/** UI 渲染的一个受跟踪任务。 */
export interface BackgroundJobState {
  id: string;
  kind: string;
  label: string;
  /** 启动作业的完整命令，取自原始工具调用的参数（`command`/`text`）；
   *  注册表中的标签是友好描述。当启动确认从未流过时（不含工具卡的重放、
   *  子代理一次性作业……）该字段缺失。 */
  command?: string;
  status: BackgroundJobStatus;
  detail?: string;
  /** 实时生产者进度行（`3/10`、阶段名）；定型时清除。 */
  progress?: string;
  startedAt: number;
  finishedAt?: number;
  /** 最近看到的输出尾部，最新在后。当内核输出环的事件总线
   *  可达时从中镜像（使用 UI 自己的字节游标进行非消费式 `readAt`），
   *  否则回退到 `job_output` 工具结果尾部。 */
  outputLines: BackgroundJobOutputLine[];
  /** 最后一次镜像输出读取的纪元毫秒（接收时间）。 */
  lastOutputAt?: number;
  /** 通过内核环形缓冲区观察到的总输出字节数（`output.total`）。 */
  outputTotalBytes?: number;
  /** 在保留尾部之前有字节被丢弃时为 true（环形缓冲淘汰
   *  或生产者间隙）——面板显示丢失横幅。 */
  outputDropped?: boolean;
  /** 生产者保留的溢出文件，保存完整的输出流。 */
  spillPaths?: readonly string[];
  /** 后端写入任务输出的位置（按后端报告的值）；
   *  任务显示在屏幕上期间，输出尾部从该处读取。 */
  outputFile?: string;
  /** 最近看到的生成方进度行。实时的 `progress` 在稳定时
   *  会被清除，但聚焦的详情仍显示生成方最后所说的内容
   *  （附带观察时间和作为来源的生成方类型）。 */
  lastProgress?: string;
  /** 观察到 `lastProgress` 的时间（接收挂钟）。 */
  lastProgressAt?: number;
  /** 此任务观察到的输出不连续（环形缓冲区淘汰和
   *  生产者间隙）。仅是一个计数：间隙之后的字节已丢失，且
   *  绝不估算。 */
  gapCount?: number;
  /** 有界的观测时间线；对于历史早于 store 生命周期的
   *  任务（恢复的名单）为 undefined/空。 */
  timeline?: readonly JobTimelineEvent[];
}

/**
 * 后台任务行控制（`/jobs` 面板）：使用拥有该任务的代理自身
 * 会用的同等权限取消（`job_kill`）。当任务服务缺失或任务
 * 未知/属于外部时返回 false。
 */
export interface JobControl {
  kill(id: string): boolean;
  /**
   * 任务的卡片或面板条目已在屏幕上：保持其输出尾部新鲜
   * （按需读取输出的后端在被观察时最多每秒轮询一次）。
   * 返回 unwatch；缺省 = 输出是推送的。
   */
  watchOutput?(id: string): () => void;
}

export interface StagedImageInput {
  data: Uint8Array;
  mediaType: ChannelImageMediaType;
  name?: string;
  /** 字节读取来源的绝对本地路径，用于预览卡片的
   *  路径行。不交给附件存储，也从不持久化。 */
  path?: string;
}

/** 会话转录中一个持久图片块的 UI 安全门面。 */
export interface TranscriptImage {
  readonly id: string;
  readonly width: number;
  readonly height: number;
  readonly name?: string;
  /** 已验证的媒体类型，当持久引用携带时。 */
  readonly mediaType?: string;
  /** 存储的字节大小（当持久引用携带时）。 */
  readonly bytes?: number;
  /**
   * 本进程中这些字节暂存来源的绝对本地路径：粘贴或拖放的文件，或
   * 剪贴板位图的临时导出文件。仅用于显示且从不持久化——持久事件携带的是
   * 内容哈希，因此从会话日志恢复的图像没有该路径。
   */
  readonly path?: string;
  /**
   * 当 `path` 保存的字节与 `read()` 返回的字节完全一致时为 true——
   * 例如 `present` 交付物这类文件支持的图像。预览的 "open original"
   * 操作随后会原地打开该文件，而不是按内容哈希导出
   * 临时副本。暂存附件不设置此项：它们存储的
   * 字节可能与源文件不同，因此副本才更准确。
   */
  readonly pathIsOriginal?: boolean;
  read(signal?: AbortSignal): Promise<Uint8Array>;
}

/** 适配后的粘贴最终变成了什么，让输入框可以报告它，而不是
 * 让重新编码悄无声息地发生。仅当入口门控不得不
 * 改动字节时才存在。尺寸与媒体类型是 STORE 对其持久化内容的
 * 报告（它自身还会进一步归一化），即用户实际得到的内容。 */
interface StagedImageAdjustment {
  /** 这些字节声明的媒体类型（粘贴文件的类型）。 */
  readonly sourceMediaType: ChannelImageMediaType;
  /** 存储针对已存字节报告的媒体类型。 */
  readonly mediaType: ChannelImageMediaType;
  /** 存储所报告的已存像素尺寸。 */
  readonly width: number;
  readonly height: number;
  /** 存储的图像比 gate 交付的更小。 */
  readonly resized: boolean;
  /** 此门控将 alpha 通道合成到不透明背景上。 */
  readonly flattened: boolean;
}

/** 为一个已暂存的编辑器图片返回的不透明能力。
 * 可见的 `[Image #N]` 标签故意缺失：PromptInput 负责展示
 * 编号，而此 id 是不可复用的附件身份。 */
export interface StagedImageHandle {
  readonly stageId: string;
  /** 入口闸门在需要时如何适配粘贴的字节。 */
  readonly adjustment?: StagedImageAdjustment;
}

/** 一个可见的 composer token，绑定到其不透明的暂存图片能力。 */
export interface ComposerImageRef {
  readonly token: string;
  readonly stageId: string;
}

/** 文本以及属于该确切草稿的图片能力。 */
export interface ComposerSubmission {
  /** 仅出现在经 interruptAndDeliver 传回的排队预览上：
   *  支持定向撤回的后端必须在重发前确认此副本。 */
  readonly pendingId?: string;
  readonly text: string;
  readonly images?: readonly ComposerImageRef[];
  /** “Send to Chat”快照是提交所携带的内容：被停驻而非发送的
   *  行会保留它们，因此其稍后投递时仍会携带那些标签已被提交
   *  消耗的面板正文。 */
  readonly contexts?: readonly AttachedContext[];
}

/** 一条已稳定 MOSS 注册表命令的 UI 安全投影。跨适配器
 * 边界保留结果类型，使编辑器能保留被
 * 拒绝的图片草稿，而不是将错误文本当作成功。 */
export type ExternalCommandOutcome =
  | { readonly kind: 'success'; readonly text: string; readonly consumeDraft: true }
  | { readonly kind: 'error'; readonly text: string; readonly consumeDraft: boolean };

/** 采用持久会话的可观察结果。 */
export type ResumeResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: 'working' }
  | { readonly ok: false; readonly reason: 'unavailable' }
  | { readonly ok: false; readonly reason: 'cancelled' }
  | {
      readonly ok: false;
      readonly reason: 'failed';
      readonly error: string;
      readonly code?: 'owned-elsewhere';
    }
  /**
   * 另一个 TUI 进程当前挂载了此会话。两个进程
   * 驱动同一会话会把写入交错到单个仅追加
   * 转录中，因此拒绝挂载而非竞态。`pid` 指明
   * 持有者，使界面能说明哪个终端拥有它；该声明会在
   * 该进程退出后自行清除（参见 `sessionMounts`）。
   */
  | { readonly ok: false; readonly reason: 'occupied'; readonly pid: number };

/**
 * 由 {@link createChannel} 拥有的可变通道状态：屏幕的响应式存储。
 * 屏幕订阅并在 `version` 递增时重新渲染；各字段镜像公开的 {@link Channel}
 * 契约，`@internal` 的 emit 钩子属于实现内部。
 */
/** `/effort` 滑块的一个适配器自有的推理强度级别。 */
export interface EffortOption {
  id: string;
  name: string;
  description?: string;
}

/**
 * 适配器拥有的权限名册快照。`options` 从不包含
 * 官方的 `custom` 哨兵；它仅由 `current` 表示。
 */
export interface PermissionPresetSnapshot {
  readonly availability: PermissionPresetAvailability;
  readonly options: readonly PermissionPresetOption[];
  readonly current?: PermissionPresetCurrent;
  /** 会话已选择实验性的 `auto` 预设，因此其
   *  会话级风险确认已消耗（Shift+Tab 规则）。 */
  readonly autoConfirmed?: boolean;
}

type PermissionPresetAvailability = 'runtime' | 'legacy' | 'unavailable';

export interface PermissionPresetOption {
  readonly value: string;
  readonly name: string;
  readonly description?: string;
  /** 其配置 bundle 无法确认的运行时内置 id。
   *  在选择器和当前选中项中保留注册表的措辞。 */
  readonly useRegistryText?: true;
}

interface PermissionPresetCurrent extends PermissionPresetOption {
  readonly kind: 'preset' | 'custom';
}

/**
 * 一种后端原生权限模式（非 MOSS 会话可声明的类型化 `modes`
 * 能力）。端口重述能力自身的
 * {id, label}，使 UI 层永不导入代理领域。
 */
export interface BackendModeOption {
  readonly id: string;
  readonly name: string;
  /** 选择器在名称下方显示的一行说明（后端
   *  未声明时缺失）。 */
  readonly description?: string;
}

/**
 * 一个中继通道配置（MOSS 会话声明的类型化 `channels`
 * 能力；存储为 backends/MOSS/channels.json）。该端口
 * 重述能力自身的视图，使 UI 层永不导入
 * agent 域。选择器的行与映射视图都基于
 * 这些条目渲染。
 */
export interface BackendChannelOption {
  readonly id: string;
  readonly name: string;
  /** 确切的 请求 id → 实际模型 条目，按文件顺序。 */
  readonly models: readonly { readonly from: string; readonly to: string }[];
  /** 层级关键字 → 实际模型条目，按文件顺序（`default` = 任意
   *  模型规则）。 */
  readonly tiers: readonly { readonly tier: string; readonly to: string }[];
  /** 连接字段（绝不是 token 字面量）；仅映射通道上
   *  缺失。指纹相等 = 同一连接，因此
   *  后端宿主无需密钥即可决定重启还是刷新。 */
  readonly connection?: {
    readonly baseUrl?: string;
    readonly hasToken: boolean;
    readonly envKeys: readonly string[];
    readonly fingerprint: string;
  };
}

/** 中继配置文件写入；省略的字段保留其已存储的值。 */
export interface BackendChannelInput {
  readonly id: string;
  readonly name: string;
  readonly baseUrl?: string;
  /** Undefined = 保留；'' 移除存储的 token 及其 ref。 */
  readonly token?: string;
  readonly env?: Readonly<Record<string, string>>;
  readonly models?: Readonly<Record<string, string>>;
  readonly tiers?: Readonly<Record<string, string>>;
}

/** @internal */
/** `/preset` 选择器中的一个名单条目（见 {@link Channel.listPresets}）。 */
export interface PresetOption {
  id: string;
  name?: string;
  description?: string;
  /** 当名单将此预设标记为不可加载时存在（原样显示）。 */
  broken?: string;
  isDefault: boolean;
}

/** 活动 agent 目录中的一个技能，用于 `/skills` 选择器（issue #204）。 */
export interface SkillInfo {
  readonly name: string;
  readonly description: string;
  /** 当 `/name` 可调用它时为 true（它出现在 `/` 菜单中，问题 #86）。 */
  readonly userInvocable: boolean;
  /** 发现来源桶（bundled / user-* / project-* / runtime 等）。 */
  readonly source: string;
}

/** 用于配置与状态界面的无密钥凭据元数据。 */
export interface CredentialStatus {
  configured: boolean;
  source?: string;
  writable: boolean;
}

/** 代理视图列表中的一行。 */
export interface AgentViewRow {
  /** 会话 id —— attach/dispatch 的目标。 */
  readonly id: string;
  /** 显示标题（会话标题，或从 prompt/cwd 回退）。 */
  readonly title: string;
  /** 会话运行所在的绝对工作目录。 */
  readonly cwd: string;
  /** 由会话最近输出派生的单行活动摘要。 */
  readonly summary: string;
  readonly status: AgentViewStatus;
  /** 当本会话的 agent 在此进程中存活时为 true（✻ 对比 ∙）。 */
  readonly live: boolean;
  /** 当这是 TUI 终端所附加的会话时为 true。 */
  readonly current: boolean;
  /** 会话创建时的 Unix 纪元毫秒时间戳。 */
  readonly createdAt: number;
  /** 会话最近活动的 Unix 纪元毫秒。 */
  readonly updatedAt: number;
}

/**
 * agent 视图中一个会话的状态。
 * 状态词汇：
 * `working`——轮次正在运行；`needs-input`——该 agent 有一个
 * 停驻的审批请求；`idle`——存活并等待下一个提示词；
 * `completed`——存活的 agent，其最后一轮已结束（任务完成，等待中）；
 * `failed`——最后一轮以错误结束；`stopped`——会话的
 * 进程已消失（仅持久化）。
 */
export type AgentViewStatus =
  'working' | 'needs-input' | 'idle' | 'completed' | 'failed' | 'stopped';

/** 派发新后台会话的可观察结果。 */
export type AgentViewDispatchResult =
  | { readonly ok: true; readonly sessionId: string }
  | { readonly ok: false; readonly reason: 'unavailable' }
  | { readonly ok: false; readonly reason: 'failed'; readonly error: string };

/** 将附加会话转入后台的可观测结果。 */
export type BackgroundResult =
  { readonly ok: true; readonly backgroundedSessionId: string } | { readonly ok: false };

/**
 * 已绑定后端会话的纯只读能力快照，用于 UI
 * 决策（提供哪些命令、渲染哪些交互元素）。它是
 * 数据，绝不是能力句柄：动作归通道所有。
 */
export interface ChannelCapabilities {
  /** 绑定会话的后端 id（`moss`、`MOSS`、`acp:<agent>`）。 */
  readonly backendId: string;
  /** 面向用户的后端名称（状态通知、`cmd-unavailable-backend`）。 */
  readonly backendLabel: string;
  /** 此后端支持的本地斜杠命令名称（菜单、Tab、派发）。 */
  readonly commands: readonly string[];
  /** 排队的输入可被同步撤回（Alt+Up）。 */
  readonly retractPending: boolean;
  readonly permissions: boolean;
  readonly models: boolean;
  readonly modelRoutes: 'backend' | 'providers';
  readonly effort: boolean;
  readonly modes: boolean;
  readonly compact: boolean;
  /** `/init` 初始化项目指令（MOSS：使用其现有模板）。 */
  readonly init: boolean;
  readonly rewind: boolean;
  readonly fork: boolean;
  readonly resume: boolean;
  /** 明确标记为归档时，目录移除会保留转录。 */
  readonly deleteAction?: 'archive';
  readonly subagents: boolean;
  readonly tasks: boolean;
  readonly mcp: boolean;
  /** `/context` 读取后端测量的上下文报告。 */
  readonly context: boolean;
  /** 登录后端会话（MOSS：MOSS 凭据）。 */
  readonly login: boolean;
  /** `/btw` 和 `/recap` 会在对话上运行一次侧调用。 */
  readonly sideQuery: boolean;
  /** `/rename` 重命名会话。 */
  readonly rename: boolean;
  /** `/color` 保留每会话的强调色。 */
  readonly color: boolean;
  /** `/channel` 管理后端的中继渠道配置（MOSS 的
   *  channels.json）。在其他所有后端（包括 MOSS）上均为 false：这是唯一一个
   *  MOSS 会话默认不具备的标志。 */
  readonly channels: boolean;
  /** `/goal` 是否受支持：MOSS 通过其命令注册表行提供，其他
   *  后端通过其带类型的 `goals` 能力提供。False = `/goal`
   *  在该后端上因不可用而被拒绝。 */
  readonly goals: boolean;
}

/**
 * UI 视角的跨后端会话身份。结构上等同于 Agent
 * Domain 的 `AgentSessionRef`（src/agent/refs.ts）；在此重述，因为
 * 端口从不导入自身目录之外的内容。
 */
export interface ChannelSessionRef {
  readonly backendId: string;
  readonly sessionId: string;
}

/** 订阅用量窗口（`five_hour`、`seven_day` 等）：利用率
 *  0–1 以及已知时的重置时间（epoch 秒）。 */
export interface ChannelRateLimit {
  readonly windows: readonly {
    readonly name: string;
    readonly utilization: number;
    readonly resetsAt?: number;
  }[];
}

/** 后端报告（或本地估算）的会话成本。 */
export interface ChannelCostReport {
  readonly currency: string;
  readonly amount: number;
  readonly source: 'backend' | 'estimate';
}

export type AgentStatus = 'idle' | 'running';
export interface LlmModelInfo {
  provider: string;
  id: string;
  name: string;
  description?: string;
  inputModalities?: readonly string[];
}
export interface LlmProviderInfo {
  id: string;
  name: string;
}
export interface LlmDiscoveredModel {
  id: string;
  name?: string;
  contextWindow?: number;
  maxTokens?: number;
  inputModalities?: readonly string[];
}
export type ChannelImageMediaType = 'image/png' | 'image/jpeg' | 'image/webp' | 'image/gif';
export interface ChannelSceneMetadata {
  readonly id: string;
  readonly title?: string;
}
export interface RawTrajEvent {
  readonly type: string;
  readonly seq: number;
  readonly time: number;
  readonly data: unknown;
}

/**
 * channel 轨迹源报告的内容。一个组合要么挂载了
 * 轨迹源，要么没有，这取决于挂载了什么
 * （后端无关核心挂载 AgentEvent 折叠；MOSS 扩展
 * 将其替换为原始历史），绝不取决于 backendId 查找。
 *
 *   'supported'    已挂载源且有事件（MOSS 原始视图；
 *                  MOSS 经由 AgentEvent 折叠）；
 *   'empty'        已挂载源，只是该会话尚无事件；
 *                  唯一可以承诺“回合发生后就有数据”的状态；
 *   'unsupported'  根本没有挂载源：界面如实说明，而非
 *                  假装成空会话，不承诺未来数据，并
 *                  保持全屏出口禁用。
 */
export type TrajectorySource = 'supported' | 'empty' | 'unsupported';

/**
 * One trajectory drilldown lane (cross-agent drilldown): a subagent whose
 * child-lane events the mounted source folded into their own raw-event log.
 * The scope filter (当前 Agent / 父回合 / 全部后代) refolds those logs on
 * demand; a source that attributes no lanes reports none and the filter is
 * not offered.
 */
export interface TrajectoryLane {
  /** 子代理的 id（通道日志的查找键）。 */
  readonly agentId: string;
  /** 锚定此泳道的委托工具调用（泳道路由器的键）。 */
  readonly callId?: string;
  /** 子代理的描述，当启动事件携带时。 */
  readonly label?: string;
  readonly model?: string;
  /** 派生此 agent 的泳道（undefined = 主会话）。 */
  readonly parentAgentId?: string;
  /** 派生嵌套层级：1 = 由主循环派生。 */
  readonly depth: number;
}

/**
 * 每个占用率界面共享的唯一上下文占用读数：页脚的 `ctx` 字段及其悬停详情、
 * 分段上下文条、工作活动行的 `⚠ ctx N%` 前缀、`/tokens` + `/status`，
 * 以及上下文不足警告。
 *
 * 特意与上次请求的计费用量分开，后者仍是缓存命中率和成本读数的来源：
 * “上次请求花费多少”和“窗口现在多满”是不同的问题
 * （见 `view/context-occupancy.ts`）。
 */
export interface ContextOccupancy {
  /** 下一次请求将占用的 token 数。 */
  readonly usedTokens: number;
  /** 用于相除的窗口；没有路由公布容量时为 `undefined`。 */
  readonly contextWindow: number | undefined;
  /**
   * 哪个来源给出了答案：MOSS 的 `contextPressure` 投影、后端的
   * 实测占用率，或在两个占用来源都没有读数时
   * 最近一次已稳定请求的计费用量。
   */
  readonly source: 'projection' | 'backend' | 'sample';
}

/**
 * 上下文的构成，按 MOSS 自身 token 计量器的计价方式：即发布
 * {@link ContextOccupancy} 的同一单元的启发式构成部分
 * （`contextBreakdown`：系统提示词 / 最新请求信封中的工具 schema /
 * 其余所有可见表面节点，包括注入的上下文）。
 *
 * 这三者只是构成，绝不是总量——计量器自身的约定如此，
 * 因为其固定密度估算器会低估 CJK 文本和 JSON schema 的价格。
 * 只有占用的分子回答“窗口有多满”；这些数字
 * 只是把该答案（以及本应用在其之上估算的部分）拆分到
 * 进度条的各个填充段上。当挂载的计量器早于该投影时缺失。
 */
export interface ContextBreakdown {
  /** 最后一个非空保留系统提示的启发式 token 数。 */
  readonly systemTokens: number;
  /** 最新请求信封中工具 schema 的启发式 token 数。 */
  readonly toolsTokens: number;
  /** 其他所有可见表面节点的启发式 token（包括被取代的系统
   *  提示和注入的上下文）。 */
  readonly messageTokens: number;
}

/** Agent Team 的一条持久名册记录。 */
export interface TeamMember {
  /** 成员的会话 id（Lead 的会话 id 即团队 id）。 */
  readonly id: string;
  /** 永久的面向模型名称；Lead 始终是 `lead`。 */
  readonly name: string;
  readonly role: 'lead' | 'teammate';
  /** 仅持久生命周期；回合是否在运行来自
   *  成员自己的会话（队友则看其子代理行）。 */
  readonly phase: 'provisioning' | 'active' | 'failed';
  /** 子代理的创建标签（`subagent/catalog` 标签），当后端
   *  提供时。任务板和 subagent 行负责实时文本。 */
  readonly description?: string;
  readonly error?: string;
}

/** Agent Team 的一个未删除共享任务。 */
export interface TeamTask {
  readonly id: string;
  readonly revision: number;
  readonly subject: string;
  readonly description: string;
  readonly status: 'pending' | 'in_progress' | 'completed';
  readonly blockedBy: readonly string[];
  readonly writeScopes: readonly string[];
  readonly ownerName?: string;
  /** 每个阻塞项都已完成，因此任务可被认领。 */
  readonly ready: boolean;
  /** 与进行中任务写入范围的重叠提示。 */
  readonly writeScopeWarnings: readonly string[];
}

/**
 * 以屏幕所示会话的 Lead 会话为根的 Agent Team，按其
 * 后端发布的形式。仅当有团队可展示时才存在：至少
 * 一个队友、一个任务、一个已保存的选择，或一次投影失败 ——
 * 旧式会话隐式的单成员团队（只有 Lead）视为没有团队。
 */
export interface TeamView {
  /** Lead 会话 id；在队友内部与所绑定的会话不同。 */
  readonly leadSessionId: string;
  /**
   * 后端如何提供团队信息。`roster` 是旧版传输格式，携带持久成员
   * （`0.2.2-rc.1` 及更早版本）；`switch` 是按会话的选择传输格式
   * （`{enabled, tasks, failure}`），其中的成员是 Lead 当前的子代理，
   * 由 UI 拼接。
   */
  readonly mode: 'roster' | 'switch';
  /**
   * 根会话保存的 Team 选择。`roster` 后端仅在该功能开启时挂载服务，
   * 因此其视图始终为启用状态；`switch` 后端可以发布一个禁用的根，
   * 其任务板仍可读取。
   */
  readonly enabled: boolean;
  readonly members: readonly TeamMember[];
  readonly tasks: readonly TeamTask[];
  /** 第一条被拒绝的持久化记录；成员和任务此时为
   *  最后有效状态。 */
  readonly failure?: string;
}

// ── 任务时间线（MOSS `timeline` 会话投影） ───────────────────

/** 单个任务时间线任务的生命周期。分组由叶子推导。 */
export type TimelineTaskStatus = 'pending' | 'active' | 'paused' | 'blocked' | 'done' | 'retired';

/** 用户指定的优先级；未指定的子项继承其父项的。 */
export type TimelinePriority = 'P0' | 'P1' | 'P2' | 'P3';

/** 任务树中的一个任务（叶子或分组），按后端发布的形式。 */
export interface TimelineTask {
  /** agent 分配的 id，在其树内唯一。 */
  readonly id: string;
  /** 父任务 id；顶层任务为 `null`。 */
  readonly parent: string | null;
  readonly title: string;
  readonly description: string;
  readonly status: TimelineTaskStatus;
  /** 叶子完成单位 `[completed, total]`（`total > 0`）。 */
  readonly done: readonly [number, number];
  /** 同级之间的相对工作量（进度权重）。 */
  readonly weight: number;
  /** 预估剩余分钟数（若 agent 提供了）。 */
  readonly remaining: number | null;
  readonly mode: 'serial' | 'parallel';
  /** agent 记录的最新简短结果或原因。 */
  readonly note: string;
  /** 较长的证据与影响说明文本。 */
  readonly details: string;
  /** 任务自身的优先级；`null` = 继承（或无）。 */
  readonly priority: TimelinePriority | null;
  /** 最后一次更改的挂钟时间。 */
  readonly updatedAt: number;
}

/** 一棵任务树：一个目标及其任务，按 agent 编写的顺序。 */
export interface TimelineTree {
  readonly id: string;
  readonly title: string;
  readonly description: string;
  readonly tasks: readonly TimelineTask[];
  readonly createdAt: number;
}

/** 讨论备注或工作请求所针对的对象。 */
export type TimelineTarget =
  | { readonly kind: 'tree'; readonly tree: string }
  | { readonly kind: 'task'; readonly tree: string; readonly task: string }
  | { readonly kind: 'report'; readonly report: string };

/** 用户备注（或暂停/继续请求）与 agent 的回复。 */
export interface TimelineAnnotation {
  readonly id: string;
  readonly target: TimelineTarget;
  readonly text: string;
  readonly createdAt: number;
  readonly reply: { readonly text: string; readonly createdAt: number } | null;
  /** 存在于暂停/继续请求上。`outcome` 在计划确认前保持 null。 */
  readonly control?: {
    readonly action: 'pause' | 'resume';
    readonly delivery: 'sending' | 'accepted' | 'unknown';
    readonly outcome: {
      readonly status: 'applied' | 'completed' | 'unavailable' | 'answered' | 'superseded';
      readonly at: number;
    } | null;
  };
}

/** 一条定时（0 级）或汇总（1+ 级）进度报告。 */
export interface TimelineReport {
  readonly id: string;
  readonly level: number;
  readonly start: number;
  readonly end: number;
  readonly source: 'model' | 'no-activity';
  readonly summary: {
    readonly progress: readonly string[];
    readonly uncertainties: readonly string[];
    readonly userActions: readonly string[];
  };
}

/**
 * 屏幕上会话的任务时间线。仅在后端发布时存在
 * （可选的时间线 bundle 已开启）；其任务树在该会话中
 * 取代 Todo 列表。
 */
export interface TimelineView {
  readonly trees: readonly TimelineTree[];
  readonly annotations: readonly TimelineAnnotation[];
  /** 代理工作的树；第一棵树之前为 `null`。 */
  readonly activeTreeId: string | null;
  /** 最新的在最后。 */
  readonly reports: readonly TimelineReport[];
  /** 上一次报告失败，在下一次保存报告时清除。 */
  readonly error: string | null;
}

/** 任务时间线的一次用户编辑（`TuiRuntime.editTimeline`）。 */
export type TimelineEditRequest =
  /** 设置（或清除）任务的优先级。 */
  | {
      readonly kind: 'priority';
      readonly tree: string;
      readonly task: string;
      readonly priority: TimelinePriority | null;
    }
  /** 请求 agent 暂停或继续一个任务，`task` 缺失时为整棵树。 */
  | {
      readonly kind: 'control';
      readonly action: 'pause' | 'resume';
      readonly tree: string;
      readonly task?: string;
    }
  /** 保存讨论备注并将其发送给 agent。 */
  | { readonly kind: 'annotate'; readonly target: TimelineTarget; readonly text: string }
  /** 从会话中移除任务树及其讨论（仅空闲会话）。 */
  | { readonly kind: 'remove'; readonly tree: string };

/**
 * {@link TimelineEditRequest} 的结果。`posted` 表示消息是否
 * 到达了对话（仍在等待中的请求不会发布任何内容）。
 * 拒绝从不抛异常：`unavailable` = 本会话没有时间线服务，
 * `busy` = 编辑需要空闲会话，`failed` = 后端拒绝。
 */
export type TimelineEditOutcome =
  | { readonly ok: true; readonly posted: boolean }
  | {
      readonly ok: false;
      readonly reason: 'unavailable' | 'busy' | 'failed';
      readonly message?: string;
    };

/** 一个 `timeline_tasks` 结果回执：该更新推进的进度。 */
export interface TimelineReceipt {
  readonly tree: string;
  readonly title: string;
  /** 变更共享的分支（当它们共享时）。 */
  readonly branch: string | null;
  readonly before: number;
  readonly after: number;
  /** 变更任务总数；`tasks` 最多列出六个。 */
  readonly total: number;
  readonly tasks: readonly {
    readonly id: string;
    readonly title: string;
    readonly note: string;
    readonly status: TimelineTaskStatus;
    readonly before: number;
    readonly after: number;
  }[];
}

/** 会话工具调用所指向的非本地执行主机。 */
export interface ExecutionHost {
  /** 宿主的句柄。 */
  readonly id: string;
  /** 该主机上的绝对工作目录。 */
  readonly cwd: string;
}
