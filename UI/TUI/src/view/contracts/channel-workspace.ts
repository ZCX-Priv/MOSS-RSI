// UI/TUI/src/view/contracts/channel-workspace.ts
/** 宿主拥有的进程内 Channel 契约。不导入运行时或上游模块。 */

export interface TuiWorkspaceTarget {
  /** 稳定的、用户可粘贴的目标标识符。 */
  uri: string;
  /** 记录在 MOSS 会话头中的宿主端 cwd。 */
  cwd: string;
  /** 紧凑的选择器/状态标签。 */
  label: string;
  /** 可选的次级选择器文案。 */
  description?: string;
  kind: TuiWorkspaceKind;
  /** 提供商拥有的紧凑徽章；TUI 不解释它。 */
  badge: string;
}

export type TuiWorkspaceKind = 'local' | 'provider';

/**
 * 主屏幕侧边栏所看到的单个持久工作区。
 *
 * 特意与 {@link TuiWorkspaceTarget} 区分：target 回答“会话可以在哪里运行”
 * （包含 provider 以及实时 cwd），而 entry 回答“用户注册了什么”——
 * 账本自身的顺序、id、标题，以及当前挂有多少个会话。没有会话的工作区
 * 在此是真实的一行（且对任何基于会话派生的列表不可见），已注册但随后被删除的
 * 目录仍然是一行，以便用户将其移除。
 */
export interface TuiWorkspaceEntry {
  /** 账本记录 id（一个 uuid）；跨重命名稳定。 */
  id: string;
  /** 创建时记录的规范目录路径。 */
  path: string;
  /** 持久显示标题，已由注册表提供默认值。 */
  title: string;
  /** 当记录的目录在磁盘上不再存在时为 false。 */
  present: boolean;
  /** 当前附加到此工作区的会话。 */
  sessionCount: number;
}

export interface TuiWorkspaceCommand {
  name: string;
  aliases?: readonly string[];
  description: string;
  run(
    input: string,
    context: { cwd: string },
    signal?: AbortSignal,
  ): Promise<TuiWorkspaceCommandResult> | TuiWorkspaceCommandResult;
}

export type TuiWorkspaceCommandResult =
  | { kind: 'choices'; title: string; choices: readonly TuiWorkspaceChoice[] }
  | { kind: 'target'; target: TuiWorkspaceTarget };

export interface TuiWorkspaceChoice {
  id: string;
  label: string;
  description?: string;
  badge?: string;
  choose(signal?: AbortSignal): Promise<TuiWorkspaceCommandResult> | TuiWorkspaceCommandResult;
  /** 此选项聚焦时用 Tab 进入的可选内联编辑器。 */
  input?: {
    initialValue?: string;
    placeholder?: string;
    submit(
      value: string,
      signal?: AbortSignal,
    ): Promise<TuiWorkspaceCommandResult> | TuiWorkspaceCommandResult;
  };
}
