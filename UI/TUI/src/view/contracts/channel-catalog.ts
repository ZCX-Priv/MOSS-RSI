// UI/TUI/src/view/contracts/channel-catalog.ts
/** 宿主拥有的进程内 Channel 契约。不导入运行时或上游模块。 */

export interface LocalCommand {
  /** 不带斜杠的命令名称，例如 `clear`。 */
  name: string;
  /**
   * 在建议浮层中显示的一行描述——英文文本，
   * 也是没有 `cmd-desc-<name>` 字典条目的语言的回退
   * （参见 {@link localizedDescription}）。
   */
  description: string;
  /** 按活动 TUI 语言选择的 provider 自有翻译。 */
  descriptions?: LocalizedDescriptions;
  /** 显示在名称与描述之间的可选方括号标签。 */
  tag?: string;
  /**
   * 可选的 i18n 键，覆盖此条目描述所用的 `cmd-desc-<name>`。
   * 用于为能力缺失的条目重新描述（见
   * `view/runtime/capabilities.ts`）；在渲染时通过
   * `localizedDescription` 解析，因此切换 `/lang` 会在下次重绘时生效。
   */
  descriptionKey?: string;
  /** 当该命令由 MOSS 插件注册（而非内置）时为 true。 */
  external?: boolean;
  /** 此命令显式接受输入框图片时为 true。本地命令
   * 默认为 false；注册表条目镜像 `input.images`。 */
  acceptsImages?: boolean;
  /**
   * 当条目是由 MOSS 技能注册表发现的用户可调用技能时为 true
   * （issue #86）。技能条目仅用于补全：分发
   * 会将其作为纯文本落到模型，在那里 moss-tool-skill 的
   * 前置步骤钩子注入技能正文——与手动输入
   * `/skill-name` 走相同路径。帮助菜单隐藏它们（仅界面命令）。
   */
  skill?: boolean;
  /**
   * `backend`：绑定后端自身的命令（MOSS 自己的斜杠命令）。与 skill 条目一样
   * 仅用于补全：输入的行会原样作为提示文本发送给后端。同名的本地命令始终优先。
   */
  origin?: 'backend';
}

export type LocalizedDescriptions = Readonly<Partial<Record<'zh' | 'en', string>>>;

/**
 * 具体补全行：Enter 运行的命令行以及 Tab 插入的文本——
 * 示例行（`CommandCompletionNode.example`）则按原样运行草稿，
 * 并将同一草稿原封不动交给 Tab。
 */
export interface CommandCompletion extends LocalCommand {
  replacement: string;
  commandLine: string;
  descriptionKey?: string;
}

export interface FileCandidate {
  id: string;
  path: string;
  displayPath: string;
  name: string;
  kind: FileCandidateKind;
  score: number;
}

export type FileCandidateKind = 'file' | 'directory';

/**
 * 插件提及提供方（`ctx.tuiMentions`）贡献的一个 `@` 补全
 * 行。经宿主清理：`label`/`detail`/`section` 是单行
 * 渲染文本，`insertText` 是替换所键入
 * `@query` 的纯单行文本，自身不携带 `@` 提及 token。
 */
export interface ProvidedMentionCandidate {
  /** 在单个提供者内稳定（`providerId` + label + insertText）。 */
  id: string;
  kind: 'provided';
  providerId: string;
  /** 提供方的 `title`，显示在其贡献的每一行旁边。 */
  section: string;
  label: string;
  detail?: string;
  insertText: string;
}

/** `@` 触发的工作台切换候选（对齐 WebUI workspace 提及）。 */
export interface WorkspaceMentionCandidate {
  id: string;
  kind: 'workspace';
  workspaceId: string;
  name: string;
  description?: string;
}

/** `@`/`#` 补全弹窗的一行：文件、provider 项或工作区。 */
export type MentionCandidate = FileCandidate | ProvidedMentionCandidate | WorkspaceMentionCandidate;

/** 一次 recap 调用的结果，在 Channel 上暴露。 */
export interface RecapOutcome {
  /** 单行摘要，调用失败时为 null。 */
  summary: string | null;
  /** 建议的会话标题（当模型提供时）。 */
  title?: string;
  /** 人类可读的失败原因（缺少 llm、流错误等）。 */
  error?: string;
}
