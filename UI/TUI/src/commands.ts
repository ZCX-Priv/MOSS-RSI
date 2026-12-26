// UI/TUI/src/commands.ts
import type { LocalCommand, LocalizedDescriptions } from './view/contracts/channel-catalog';
export type {
  LocalCommand,
  LocalizedDescriptions,
  CommandCompletion,
} from './view/contracts/channel-catalog';
/**
 * MOSS 的本地斜杠命令，以 `/name — description` 形式呈现。
 * 内置命令集与来自 MOSS 命令注册表（`moss-commands`）的插件注册命令
 * （plan/goal/…）合并；Chat 界面中的 `runCommand` 会分派这两种命令。
 *
 * 名称冲突时本地命令优先：合并时会跳过本地命令已声明其名称的注册表
 * 描述符（`channel/skill-catalog.ts`），Chat 的分支判断也会在注册表
 * 路径之前响应本地名称。`/compact` 就是现成的例子——TUI 自己的事务
 * 是主路径，官方 `moss-command-compact` 处理器仅在本地路径无法执行时
 * 作为回退（见 `view/runtime/capabilities.ts`）。
 */

import { getLang, tOr } from './i18n';

/** 由本地功能/插件贡献的斜杠命令树中的一个子项。 */
interface CommandCompletionNode {
  name: string;
  aliases?: readonly string[];
  description: string;
  descriptions?: LocalizedDescriptions;
  tag?: string;
  /** 可选的 i18n 键；插件节点通常依赖回退文本。 */
  descriptionKey?: string;
  /**
   * 将此行标记为语法示例而非候选项：它只是拼出一种
   * 形态，而不是这个人输入的内容。因此 Tab 会原样交回草稿，
   * 而不是写入占位符；Enter 按原样运行草稿——
   * 在裸参数位置就是子命令本身（其用法行），
   * 一旦输入了 spec 就是那个 spec。`/plugin install `
   * 显示三种形态，而 Tab 和 Enter 都无法插入或安装
   * 占位符，仅仅看起来像占位符的真实 spec 也绝不会被吞掉。
   */
  example?: true;
}

/**
 * 值是否能占据一个命令补全 token。保持与
 * {@link completeCommands} 接受的语法一致；需要
 * 空前缀的调用方单独处理该情况。
 */
export function isCommandCompletionToken(value: string): boolean {
  return /^[a-z0-9_.:\/-]+$/iu.test(value);
}

/**
 * 内置斜杠命令（名称 + 描述对）。插件注册的命令
 * 在运行时合并进来；名称冲突时本地命令优先。
 */
const LOCAL_COMMANDS: LocalCommand[] = [
  // 对话
  { name: 'new', description: 'Start a new conversation' },
  { name: 'clear', description: 'Clear the conversation' },
  { name: 'compact', description: 'Summarize earlier turns to free context space' },
  { name: 'resume', description: 'Continue a saved session' },
  { name: 'rename', description: 'Rename the current session' },
  { name: 'recap', description: 'Generate a recap of recent session activity' },
  { name: 'rewind', description: 'Return the session to an earlier message' },
  { name: 'tree', description: 'Browse the session family tree (rewind / fork / adopt)' },
  { name: 'fork', description: 'Fork the current session into a resumable copy' },
  { name: 'export', description: 'Save the session as a Markdown file' },
  { name: 'copy', description: 'Copy an assistant reply to the clipboard' },
  { name: 'btw', description: 'Ask a quick side question without interrupting the conversation' },
  { name: 'trace', description: 'Show the session event trace timeline' },
  { name: 'agentview', description: 'Open the agent view (all sessions)' },
  { name: 'bg', description: 'Open the session manager (MOSS backgrounds this session first)' },
  {
    name: 'background',
    description: 'Open the session manager (MOSS backgrounds this session first)',
    tag: 'alias of /bg',
  },
  // 会话 / 环境
  { name: 'context', description: 'Show loaded context details' },
  { name: 'status', description: 'Show session status' },
  { name: 'cost', description: 'Show session token usage' },
  { name: 'config', description: 'Show the MOSS configuration source' },
  { name: 'reload', description: 'Reload preference files from disk and apply live' },
  { name: 'settings', description: 'View and edit plugin settings' },
  {
    name: 'setup',
    description:
      'Re-run the first-run guide (accounts + models / language + theme / model + workspace / shortcuts)',
  },
  { name: 'doctor', description: 'Run environment checks' },
  {
    name: 'migrate',
    description:
      'Import conversations from other coding agents',
  },
  { name: 'init', description: 'Create AGENTS.md in the working directory' },
  { name: 'agents', description: 'Show subagents of this session' },
  { name: 'team', description: "Agent Teams: show status or switch this session's team (on/off)" },
  { name: 'jobs', description: 'Show background jobs of this session' },
  { name: 'panel', description: 'Side panel: toggle / focus / zoom / switch panels' },
  // 模型 / 显示
  { name: 'activity', description: 'Switch the working-activity indicator preset' },
  { name: 'preset', description: 'Switch the agent preset' },
  { name: 'theme', description: 'Switch the color theme (auto, built-in or custom)' },
  { name: 'color', description: 'Set the current session accent color' },
  { name: 'lang', description: 'Switch the UI language (en / zh)' },
  { name: 'model', description: 'Show the active model' },
  { name: 'effort', description: 'Adjust the reasoning effort (slider)' },
  { name: 'thinking', description: 'Toggle extended thinking display' },
  { name: 'tokens', description: 'Show session token usage' },
  // 账户 / 策略
  {
    name: 'provider',
    description: 'Add, edit or delete an LLM provider (catalog or custom API endpoint)',
  },
  { name: 'add-dir', description: 'Show the filesystem policy scope' },
  { name: 'hooks', description: 'Show hooks status' },
  { name: 'mcp', description: 'Show MCP status' },
  { name: 'skills', description: 'List available skills' },
  {
    name: 'plugin',
    description:
      'Open the plugins panel to manage plugins; `list`/`info` inspect entries, `diagnostics` prints the full report',
  },
  // Skills 通过 MOSS 注册表发现并在运行时添加。
  // 同名的本地条目会在冲突过滤中胜出。
  // 杂项 / 此叶子不适用
  { name: 'vim', description: 'Turn Vim keybindings on or off' },
  { name: 'terminal-setup', description: 'Show terminal setup instructions' },
  { name: 'connect', description: 'Connect to a remote machine' },
  { name: 'workspace', description: 'Resume, rename, or open a workspace' },
  { name: 'home', description: 'Workspace home: manage workspaces and open their sessions' },
  // 帮助 / 退出
  { name: 'help', description: 'Show shortcuts and commands' },
  { name: 'tips', description: 'Show usage tips and shortcuts' },
  { name: 'restart', description: 'Restart MOSS and resume this session' },
  { name: 'exit', description: 'Exit MOSS' },
  { name: 'quit', description: 'Exit MOSS', tag: 'alias of /exit' },
  { name: 'q', description: 'Exit MOSS', tag: 'alias of /exit' },
];

/**
 * `/goal`，由支持 goals 的后端提供（类型化的 `goals` 能力；
 * 通道核心的 `backendGoals` 宿主）。与 /permission 一样，
 * 特意不是 LOCAL_COMMANDS 条目：MOSS 自身的 /goal 是 `moss-command-goal`
 * registry 行，本地条目会遮蔽它。能力快照追加该名称（channel/capabilities.ts），
 * session-controls 在此使用它。在不支持该能力的后端上，类型化命令被拒绝为不可用
 * （`isUnavailableLocalCommand`）。
 */
const BACKEND_GOAL_COMMAND: LocalCommand = {
  name: 'goal',
  description: 'Set or show the session goal',
  descriptionKey: 'cmd-desc-goal',
};

/**
 * 输入的名称是否是绑定的后端所缺少的内置命令。这样的
 * 行既不能运行也不能传给模型：调用方会显示
 * `cmd-unavailable-backend`。快照缺失（部分嵌入器通道）
 * 表示所有命令都受支持。当快照表明不提供目标时，
 * `/goal` 也算作此类（后端没有 `goals` 能力；
 * 不含该标志的快照早于该能力，提供所有功能）。
 */
export function isUnavailableLocalCommand(
  name: string,
  capabilities: { readonly commands: readonly string[]; readonly goals?: boolean } | undefined,
): boolean {
  if (capabilities === undefined) return false;
  if (name === BACKEND_GOAL_COMMAND.name) return capabilities.goals === false;
  return (
    LOCAL_COMMANDS.some((command) => command.name === name) && !capabilities.commands.includes(name)
  );
}

/**
 * 隐藏的斜杠命令：有意不在 `/` 建议菜单或帮助中
 * 暴露，但键入时仍被识别为本地命令。它们
 * 被排除在 `LOCAL_COMMANDS` 之外，使 `filterCommands`/`completeCommands` 永不
 * 显示它们；分发通过 {@link HIDDEN_COMMAND_NAMES} 识别它们。
 */
const HIDDEN_COMMANDS: readonly LocalCommand[] = [];

/** 隐藏命令的名称，用于快速分发/查找。 */
const HIDDEN_COMMAND_NAMES: ReadonlySet<string> = new Set(
  HIDDEN_COMMANDS.map((command) => command.name),
);

/**
 * 输入是否指定了隐藏命令（与 {@link isLocalCommandName} 相同的
 * 可选斜杠裁剪规则）。
 */
export function isHiddenCommandName(input: string): boolean {
  const name = input.replace(/^[\/、／]/u, '').trim();
  return HIDDEN_COMMAND_NAMES.has(name);
}

/**
 * 通道尚未就绪（`TuiRuntime.ready` 为 false）时允许运行的
 * 命令：纯本地命令。其他一切在分发前被拒绝。
 */
const BOOT_SAFE_COMMAND_NAMES: ReadonlySet<string> = new Set([
  'exit',
  'quit',
  'q',
  'help',
  'tips',
  'theme',
  'lang',
  'vim',
  // 手动打开会话：启动时打开失败后的重试。Run
  // 当 open 仍在进行时，绑定会丢弃启动候选。
  'new',
  'resume',
]);

/** 命令名（不带斜杠）是否可在通道就绪前运行。 */
export function isBootSafeCommand(name: string): boolean {
  return BOOT_SAFE_COMMAND_NAMES.has(name);
}

/**
 * 解析命令在当前 UI 语言下的描述。`LOCAL_COMMANDS` 中的英文文本
 * （以及外部命令在注册表中的自身文本）
 * 作为回退；中文翻译位于 i18n 字典的
 * `cmd-desc-<name>` 下。在调用时解析——组件会在
 * 渲染期间调用它，因此 `/lang` 切换会立即重绘描述。
 * @param command - 要本地化描述的命令。
 */
export function localizedDescription(command: LocalCommand & { descriptionKey?: string }): string {
  const translated = command.descriptions?.[getLang()];
  if (translated !== undefined) return translated;
  return tOr(command.descriptionKey ?? `cmd-desc-${command.name}`, command.description);
}

/**
 * channel 在回合流式进行时拒绝运行的命令，映射到
 * 拒绝提示的 i18n key。此表是“门禁说什么”以及 `/` 建议浮层
 * 下沉影响运行中对话的行的唯一事实来源——因此拒绝文案与浮层
 * 标注绝不会漂移。是否拒绝某命令仍位于每个
 * 门禁自身的 `state.working` / `channel.working` 分支——即
 * `src/view/` 下的 11 处提前退出，以及共享相同拒绝逻辑的 UI 侧门禁——
 * 因此新增门禁意味着在此新增条目：当 `src/view/` 下的
 * `working` 提前退出用自己的字面 key 通知时，
 * 或当新名称未经有意识的修改就加入此字典时，
 * `scripts/verify-command-hold.ts` 会失败。门禁中的 `t(...)` 调用会锁定
 * key 类型，因此从字典中移除条目会导致构建失败。
 */
export const WORKING_GATE_NOTICES = {
  new: 'new-session-while-working',
  compact: 'compact-while-working',
  fork: 'fork-while-working',
  model: 'model-switch-while-working',
  preset: 'preset-agent-running',
  workspace: 'workspace-switch-working',
  // `/restart` 故意没有门控：它是回合的恢复出口
  // 其 abort 永不收敛（参见 WORKING_CONVERSATION_COMMANDS）。
  // `/resume` 和核心的 `/rewind` 在回合中拒绝，在会话切换
  // 事务。`/resume` 键留在这里，用于该核心路径以及
  // `resumeFailureText`，但其 ROW 不在灰区 —— 参见
  // GRAY_ZONE_EXEMPT_COMMANDS。
  resume: 'resume-while-working',
  rewind: 'rewind-while-working',
  channel: 'channel-switch-while-working',
  timeline: 'timeline-transfer-while-working',
} as const;

/**
 * 确实有各自回合中拒绝提示、但其行仍留在浮层普通区域的命令：
 * 该命令只是打开一个浏览器，拒绝属于其内部
 * 独立且需单独确认的操作。
 *
 * `/resume` 打开会话管理器（`Chat.tsx` 的 `setSupervisorOpen`）；
 * 逐行切换是单独的操作，会停放（PARK）原会话并让其回合
 * 继续运行（`session-resume.ts`），因此命令和切换都不会
 * 中断运行中的回合——这也是 `/tree` 位于普通区域的
 * 同样原因。它的 key 仍留在 {@link WORKING_GATE_NOTICES} 中，因为核心自身的
 * 会话切换事务在未获得 MOSS 扩展的后端上仍会拒绝回合中切换
 * （MOSS，`core/session-switch.ts`），而 `resumeFailureText`
 * 会连同该原因一起报告。
 */
const GRAY_ZONE_EXEMPT_COMMANDS: readonly string[] = ['resume'];

/**
 * 可以在回合流式输出期间运行、但作用于对话本身而非运行中回合的命令：
 * `clear` 清空可见视图（运行中的回合会继续向其中写入，`local-actions.ts`），
 * `exit`（及其 `quit`/`q` 别名）则拆除进程——以及运行中的回合。
 *
 * `/restart` 也属于这里，而且它的存在是承重的：它重启进程并恢复本会话，
 * 这是走出一个中止永不收敛的回合的唯一出路（忽略自身 `AbortSignal` 的工具
 * 会让 `working` 永远为 true，且每个进程内门闸都卡住）。在回合中途拒绝它
 * 造成了 bug 报告中最糟糕的死胡同——“无法中断，而 `/restart` 又说回合
 * 正在运行”。`Chat.tsx` 的回应是发出运行中回合将被中断的警告，然后重启。
 *
 * `/rewind` 曾经位于这里，因为它只在目标被确认后才取消
 * （`session-rewind.ts`），而替换对话正是它的全部目的。当会话切换事务长出
 * 自己的回合中途拒绝后，它移到了 {@link WORKING_GATE_NOTICES}：在 MOSS 下
 * 扩展仍会取消并重新武装，但核心的 rewind 路径会拒绝，而一条命令不能两者
 * 兼是。`/tree` 刻意不进入这两个家族：它只打开族谱浏览器（`Chat.tsx`
 * `setTreeOpen(true)`）且不触碰运行中的回合——其按节点的 rewind/fork/adopt
 * 是各自独立、分别确认的动作（`session-tree-actions.ts`），而浏览树是检查
 * 而非影响（issue #1072 审查：在真实回合上实测——`/tree` 不会中断）。
 * `/resume` 出于同样原因属于同一常规区域，尽管它确实为核心拒绝持有一个
 * 通知 key：见 {@link GRAY_ZONE_EXEMPT_COMMANDS}。
 */
const WORKING_CONVERSATION_COMMANDS: readonly string[] = ['clear', 'exit', 'quit', 'q', 'restart'];

/**
 * 命令如何影响正在运行的对话：
 * - `gated`——轮次运行时被通道拒绝（参见
 *   {@link WORKING_GATE_NOTICES}）；
 * - `conversation`——允许，但会结束当前对话（进程退出）；
 * - `inject`——将一行引导进当前轮次（技能）。
 * `undefined` 表示普通区域：类似消息的命令，或
 * 不干扰运行中对话的命令。
 */
type WorkingHold = 'gated' | 'conversation' | 'inject';

/**
 * 根据命令对运行中对话的影响进行分类。
 * @param name 裸命令名或补全路径（`model MOSS-chat`）；
 *   只分类第一个 token，因此受门控命令的每个子命令
 *   （`/model <id>`、`/workspace rename <t>`）都会继承父级的保持状态。
 * @param skill 该条目是否为用户可调用的技能。
 * @returns 保持状态；普通区域为 `undefined`。
 */
export function workingHoldOf(name: string, skill?: boolean): WorkingHold | undefined {
  if (skill === true) return 'inject';
  const root =
    name
      .replace(/^[\/、／]/u, '')
      .trim()
      .split(/[\t ]+/u)[0]
      ?.toLowerCase() ?? '';
  if (root === '') return undefined;
  if (GRAY_ZONE_EXEMPT_COMMANDS.includes(root)) return undefined;
  if (Object.hasOwn(WORKING_GATE_NOTICES, root)) return 'gated';
  return WORKING_CONVERSATION_COMMANDS.includes(root) ? 'conversation' : undefined;
}

/**
 * 将斜杠命令行解析为名称及其后原样输入
 * （包含分隔空白）——与 MOSS 命令注册表
 * 使用相同的拆分方式，因此 `/plan off` 分发 `plan`，输入为 ` off`。
 *
 * @param line - 完整的候选命令行。
 * @returns 解析出的名称和原始输入；当该行
 *   不是命令时为 `undefined`。
 */
export function parseCommandName(line: string): { name: string; rawInput: string } | undefined {
  // 斜杠别名与 WebUI 一致：`/`、`、`、`／` 都可作为命令起始符。
  const match = /^[\/、／]([a-z][a-z0-9_-]*)(?=$|[\t\n\r ])/.exec(line);
  if (match === null) return undefined;
  return { name: match[1], rawInput: line.slice(match[0].length) };
}

/**
 * 输入是否命名了本地命令。单独输入时，本地命令绝不能
 * 发送给模型；尾随空白合法。
 * @param input - 候选命令行（斜杠可选）。
 * @param list - 要匹配的命令列表；默认为 LOCAL_COMMANDS。
 * @returns 当修剪后的输入命名了 `list` 中的命令时为 true。
 */
export function isLocalCommandName(
  input: string,
  list: readonly LocalCommand[] = LOCAL_COMMANDS,
): boolean {
  // 末尾空白是合法的（Tab 补全会在……后留下一个空格
  // 名称，以便用户输入参数）。
  const name = input.replace(/^[\/、／]/u, '').trim();
  return HIDDEN_COMMAND_NAMES.has(name) || list.some((command) => command.name === name);
}
