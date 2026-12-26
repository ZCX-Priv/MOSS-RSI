// UI/TUI/src/view/contracts/channel-session.ts
/** 宿主拥有的进程内 Channel 契约。不导入运行时或上游模块。 */

/** 插件提供的一个额外回退模式（例如“同时恢复文件”）。 */
export interface TuiRewindMode {
  /** 在 `TuiRewindDoneEvent.mode` 中回传的稳定 id。 */
  id: string;
  /** 确认窗格中显示的单行标签。 */
  label: string;
  /** 标签下方的可选暗色描述。 */
  description?: string;
}

export interface SessionTreeData {
  readonly roots: readonly TreeNode[];
  /** 从家族根到实时末端的路径上的节点 id（`•` 标记）。 */
  readonly activePath: ReadonlySet<string>;
  /** 实时会话的最后一个节点（初始光标目标）。 */
  readonly activeLeafId: string | null;
  /** 每会话的显示事实（屏幕中的分支头标签）。 */
  readonly sessions: ReadonlyMap<string, SessionTreeMeta>;
  /** 每会话回退 UX 事实（丢弃回合警告、分支采用目标）。 */
  readonly rewindFacts: ReadonlyMap<string, SessionRewindFacts>;
  /** 当家族超过上限且远端分支被丢弃时为 true。 */
  readonly truncated: boolean;
  readonly sessionCount: number;
}

export interface TreeNode {
  /** `${sessionId}:${seq}`，占位符则为 `${sessionId}:head`。 */
  readonly id: string;
  /** 仅在会话的占位节点上为 null（空分支 / 无法读取的日志）。 */
  readonly entry: TreeEntry | null;
  /** 此节点所属链的会话。 */
  readonly sessionId: string;
  /** 会话链首个节点上为 true（渲染分叉/会话标记）。 */
  branchHead: boolean;
  children: TreeNode[];
}

/** 一条可显示的日志条目；标识 = (sessionId, seq)。 */
export interface TreeEntry {
  readonly sessionId: string;
  /** 该会话日志内的源事件 seq（分叉锚点）。 */
  readonly seq: number;
  readonly kind: TreeEntryKind;
  /** 单行预览（空白折叠，有上限）。 */
  readonly text: string;
  /** 不设上限的可搜索文本（类型 + 工具名 + 内容）。 */
  readonly searchText: string;
  /** 事件挂钟时间。 */
  readonly time: number;
  /** kind 为 'tool' 时的工具结果（提取期间由 tool/result 确定）。 */
  readonly toolStatus?: 'running' | 'ok' | 'error';
  /** 额外标记（例如仅块助手文本的 `aborted`）。 */
  readonly label?: string;
  /** 对日志自身第一轮（完整日志的 turn 0）的条目为 true。
   *  其中只有 USER 条目不可回退（丢弃 turn 0 需要边界 -1，“无法回退到第一条消息”），
   *  因此界面会提前拒绝它们，而不是在确认时失败；非用户的 turn-0 条目可以正常回退
   *  （在其步骤的 step/end 处做轮内截断，或 turn 0 的结束 turn/end）。
   *  截断尾部永不设置：其第一个可见轮次可相对完整日志正常回退，
   *  rewindToNode 正是在那里计算边界。 */
  readonly firstTurn?: boolean;
}

/** 可显示的条目类型（ChatRow 类型的子集，加上 fork 结构）。 */
export type TreeEntryKind = 'user' | 'assistant' | 'tool' | 'compact' | 'interrupt' | 'notice';

export interface SessionTreeMeta {
  readonly title?: string;
  readonly createdAt: number;
  readonly live: boolean;
  readonly unreadable: boolean;
  /** 因浏览预算用尽而日志未读（占位节点）。 */
  readonly unloaded: boolean;
}

/** 每会话回退 UX 事实，在构建时从已加载事件推导。 */
export interface SessionRewindFacts {
  /** 按 seq 顺序排列的自身回合。起始被裁掉的回合（覆盖率 /
   *  预算头部裁剪）没有范围——其条目找不到匹配，
   *  确认 UX 保持静默而不是猜测。 */
  readonly turns: readonly TurnRange[];
  /** 为此会话显示的自身条目。 */
  readonly ownEntries: number;
  /** 已加载的事件到达日志末端（见 FamilySession.tailComplete）。 */
  readonly tailComplete: boolean;
  /** “采用此分支”的 fork 目标：日志中最后一个 turn/end 序号。仅当
   *  tailComplete 成立且存在已关闭轮次时才设置——尾部被截断的读取中，
   *  最后一个 turn/end 并非分支末端，在那里 fork 会静默丢弃用户想要保留的
   *  未见尾部。 */
  readonly tipBoundary?: number;
}

/** 会话的一个自身轮次，就所加载事件所能显示的范围而言。 */
export interface TurnRange {
  /** turn/start 的 seq。 */
  readonly start: number;
  /** turn/end 的 seq，回合未结束时为最后已加载事件的 seq。 */
  readonly end: number;
  /** (start, end] 内可显示的自有条目。 */
  readonly entries: number;
  /** 已见到 turn/end（未结束回合的 end 只是已加载的尾部）。 */
  readonly closed: boolean;
}

/**
 * 浏览器为单个会话显示的所有内容，且不包含任何需要无界读取才能获知的东西。
 *
 * 后半部分是不变量而非偶然：这里的每个字段都来自持久化头部、一次 `stat`，
 * 或日志某一端的有界窗口。会话的完整统计（轮数、工具总数、token 消耗）
 * 需要折叠整个事件日志，那是轨迹场景的用途——浏览器在 4 MB 日志上保持响应，
 * 因为它从不提出那么大的问题。
 */
export interface SessionSummary {
  /** 公开的后端归档状态；已归档行仍可用于谱系。 */
  readonly archived?: boolean;
  readonly id: string;
  /**
   * 目录中列出此会话的后端（`MOSS`、`acp:<agent>`）；
   * MOSS 会话则缺失。
   */
  readonly backendId?: string;
  readonly kind: SessionKind;
  readonly title: SessionTitle;
  /** 头部记录的工作目录；未记录时为 ''。 */
  readonly cwd: string;
  readonly createdAt: number;
  /**
   * 最后活动时间：日志自身 mtime 与此安装最后使用记录中较晚者。
   * 两者都是“此会话最后被触碰时间”的下界——mtime 捕获另一客户端的写入
   * （moss web 会追加到同一存储），记录捕获此安装执行的恢复。
   * 两个下界中较晚者是可得的最佳答案，且与复合值不同，
   * 不存在拼接不同来源两半的风险：这是带两个见证者的单一标量。
   */
  readonly updatedAt: number;
  /** 日志大小（字节）；后端没有每会话文件时为 undefined。 */
  readonly bytes: number | undefined;
  /**
   * 日志中是否包含人类消息（包括纯图片输入），或者读取
   * 结果不确定。返回 false 需要完整成功的扫描；
   * 未知日志必须保持可见且不进入空会话清理。
   *
   * `list()` 报告的是*已物化*的会话，而非对话：一个
   * 只记录过自身启动策略的会话是真实存储的会话，但
   * 没有可恢复的内容。回答这一点是消费者的职责——头信息
   * 并不承诺它——而处理错误正是过去每次启动都会在选择器里
   * 累积一个空行的原因。
   */
  readonly hasPrompt: boolean;
  /** 会话所组合自的 Agent 预设，部署记录了该信息时存在。 */
  readonly agentPreset: string | undefined;
  /** 日志尾部窗口中最后见到的模型（若有记录）。 */
  readonly model: string | undefined;
  /** 来自运行描述符的子代理标签（仅 `subagent` 类型）。 */
  readonly label: string | undefined;
  /** 此安装上次使用该会话时记录的 Git 分支。 */
  readonly branch: string | undefined;
  /** 有多少个子代理运行将此会话命名为父会话。 */
  readonly childCount: number;
}

/**
 * TUI 在打开持久化会话之前对它的了解。
 *
 * 这里的类型形态正是本特性的核心。选择器过去运行在
 * `{ id, title, cwd, createdAt, updatedAt }` 上，它的每个缺陷都
 * 由此派生：它无法区分委托的子 agent 运行与普通对话，
 * 因为从未携带这一区分；也无法说明某行为何被如此标记，
 * 因为标签到达时没有附带其来源。因此下面的类型同时携带两者——
 * 以封闭和类型表示的种类，以及每个派生标签连同产生它的
 * 证据。
 *
 * @module @moss/tui/sessions/types
 */

/**
 * 持久化会话*是什么*，由其不可变的头部一次性决定。
 *
 * 采用封闭和类型而非一对布尔值：`isSubagent`/`isFork` 会
 * 允许第四种无意义的组合，而且每个读取方都得
 * 重新推导二者之间的优先级。在这里一次性决定，也是对
 * 引发这项工作的缺陷的修复——`origin` 和 `parentSession` 曾到达
 * 选择器却被直接丢弃。
 *
 * 判别依据是 `origin`，绝不是 `parentSession`。`/rewind` 派生的分支
 * 带有 `parentSession` 而没有 `origin`，因此仅按血缘过滤会
 * 把用户自己的回退分支连同子 agent 一起静默隐藏。
 */
export type SessionKind =
  /** 用户发起的一段对话。 */
  | { readonly kind: 'root' }
  /**
   * 一个 `/rewind` 分叉：继承了其父日志前缀的真实对话。
   * `parent` 是其定义要素，因此绝不会缺失。
   */
  | { readonly kind: 'fork'; readonly parent: string }
  /**
   * 一次委派的子代理运行。`origin: 'subagent'` 是权威依据，因此
   * 谱系链接按发现结果报告——头部未记录父级的运行
   * 仍然是子代理运行。
   */
  | {
      readonly kind: 'subagent';
      readonly parent: string | undefined;
      readonly depth: number;
    };

/**
 * 显示标题及其背后的依据。
 *
 * 来源随文本一起传递，因为 UI 会消费它：`fallback`
 * 标题会变暗，而不是被当作会话真的叫这个名字来展示；
 * 想知道某行为什么带 fallback 标签的读者也能得到解释。
 * 无人消费的来源只是装饰；这个来源会改变渲染结果。
 */
interface SessionTitle {
  readonly text: string;
  readonly source: TitleSource;
}

/** 哪种证据产生了会话的显示标题。 */
export type TitleSource =
  /** 在会话自身开启之后追加的 `session/title` 事件——一次重命名。 */
  | 'renamed'
  /** 会话的第一个 `session/title`，为它自动写入。 */
  | 'auto'
  /** 无标题事件；由开头的用户提示代替。 */
  | 'prompt'
  /** 无可读内容；用工作目录的 basename 代替。 */
  | 'fallback';

/** 预览窗格中的一次交互，最新的在最后。 */
export interface PreviewEntry {
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly at: number | undefined;
}

/** 可浏览其本地对话的外部编码代理
 *  （会话屏幕来源标签页）。仅列出有数据的来源。 */
export interface ForeignSource {
  readonly agentId: string;
  readonly label: string;
}

/**
 * 来源标签页中列出的一条外部对话。关于来源存储的一切
 * 都留在 `key` 后面：UI 将其交回给导入逻辑，
 * 从不解释它。
 */
export interface ForeignSessionRow {
  readonly agentId: string;
  /** importForeignSession 的不透明句柄；在源内唯一。 */
  readonly key: string;
  readonly title: string;
  /** 源未记录时为 ''。 */
  readonly cwd: string;
  /** 最后活动时间，epoch 毫秒。 */
  readonly updatedAt: number;
}

/** 选择外部对话所导致的结果。 */
export type ForeignImportOutcome =
  /** 现在导入（`created`）或已存在：打开 `sessionId`。 */
  | { readonly kind: 'ready'; readonly sessionId: string; readonly created: boolean }
  /** 其工作目录已不存在；未导入任何内容。 */
  | { readonly kind: 'cwd-missing'; readonly cwd: string }
  | {
      readonly kind: 'failed';
      readonly reason:
        'missing' | 'too-large' | 'not-a-session' | 'write-failed' | 'unknown-source';
      readonly detail?: string;
    };
