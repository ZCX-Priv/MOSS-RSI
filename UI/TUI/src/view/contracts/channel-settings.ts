// UI/TUI/src/view/contracts/channel-settings.ts
/** 宿主拥有的进程内 Channel 契约。不导入运行时或上游模块。 */
import type { LocalizedDescriptions } from './channel-catalog';
import type { LlmDiscoveredModel } from './channel-view';

/**
 * 向导所需的运行时能力，由 channel 通过 `ctx.settings` / `ctx.credentials` /
 * `ctx.llm` 实现。`channel.providerSetup()` 返回 `undefined` 表示裸 配置文件
 * 启动（无 moss-base 服务），此时该命令拒绝运行。
 */
export interface ProviderSetupHost {
  /** 可通过 `llm-pi-ai` 设置节激活的目录路由。 */
  listCatalogProviders(): readonly CatalogProviderCandidate[];
  /**
   * 可编辑/可删除的集合：用户层自身携带的
   * 提供方配置。从组合基类继承的配置有意
   * 不在此列 —— unset 只清除用户层，因此列出继承的
   * 路由会承诺一次删除，实际却静默恢复为基类的值。
   */
  listConfiguredProviders(): readonly ConfiguredProvider[];
  /**
   * 已存储 profile 在任意设置层中将 `ref` 命名为 `apiKeyEnv` 的路由
   * （用户层 + 继承的基础层），排除 `exceptRoute`。影响凭据的
   * 决策（删除清理、共享密钥确认）必须通过此函数，
   * 绝不能通过 {@link listConfiguredProviders}：后者只列出用户
   * 层（可删除集合），因此基础 provider 或组合基础
   * 路由若共享该 ref 会被忽略，其密钥会被销毁。
   */
  listRefUsers(ref: string, exceptRoute?: string): readonly string[];
  /** 该路由是否已存在 profile（任意层）。 */
  routeExists(route: string): boolean;
  /** 探测草稿端点；草稿 key 永不持久化。 */
  discoverModels(request: {
    provider?: string;
    baseURL?: string;
    api?: string;
    apiKey?: string;
  }): Promise<readonly LlmDiscoveredModel[]>;
  /** 进程环境是否已提供此 ref（遮蔽）。 */
  envShadows(ref: string): boolean;
  /** 被遮蔽 ref 的进程环境变量值；不存在时为 undefined。 */
  envValue(ref: string): string | undefined;
  /**
   * 读取当前存储的值用于回滚；该 ref 下不存在凭证时返回 undefined。
   * 仅在 {@link envShadows} 为 false 时调用，因此值来自可写/已播种的存储，
   * 绝不来自环境变量。
   */
  readCredential(ref: string): Promise<string | undefined>;
  /** 将 key 持久化到 ref 下；被环境变量遮蔽或无效时拒绝。 */
  writeCredential(ref: string, value: string): void | Promise<void>;
  /** 对刚写入凭证的尽力回滚。 */
  removeCredential(ref: string): void | Promise<void>;
  /**
   * 将提供商 profile 持久化到 `llm-pi-ai.providers.<route>`；
   * 当适配器校验认为其不可用时 reject。供新增
   * 流程使用，该流程的意图是写入整个 profile。
   */
  writeProfile(route: string, profile: Record<string, unknown>): Promise<void>;
  /**
   * 在 `llm-pi-ai.providers.<route>` 内应用定向路径操作。编辑必须
   * 走这里，绝不能走 {@link writeProfile}：替换整个
   * 对象会静默丢弃向导未建模的所有字段
   * （`headers`、`timeoutMs`、`retryPolicy`、`displayName`、…）。路径
   * 相对于 profile 对象，因此 `['baseURL']` 只修补
   * 用户选中的那一项；未知字段因未被触及而保持不变。
   */
  mutateProfile(route: string, ops: readonly ProfilePathOp[]): Promise<void>;
  /** 取消 `llm-pi-ai.providers.<route>` 下的配置文件。 */
  removeProfile(route: string): Promise<void>;
  /** OAuth 登录界面；未挂载 moss-auth 风格插件时缺失。 */
  readonly oauth?: OAuthSetupHost;
}

/** 已挂载适配器提供用于激活的一个目录路由。 */
interface CatalogProviderCandidate {
  readonly provider: string;
  readonly displayName: string;
}

/**
 * 从设置节读取的一条用户新增提供商路由。解析出的
 * 字段驱动编辑/删除选择器行、目录/自定义划分
 * （`isCatalog`）以及密钥保留问题（`ref` + `shadowed`）。
 */
interface ConfiguredProvider {
  readonly route: string;
  /** 当配置文件指定凭据引用时的凭据 ref（profile.apiKeyEnv）。 */
  readonly ref: string;
  /** 进程环境是否遮蔽该 ref（环境提供的 key）。 */
  readonly shadowed: boolean;
  /**
   * 该路由是否属于已安装的目录——以 llm 适配器报告的真实成员关系为准，
   * 绝不从配置形态推断：目录配置可能带有显式的 `api` 覆盖，
   * 但仍是目录路由。
   */
  readonly isCatalog: boolean;
  /** 配置档案设置时的 baseURL。 */
  readonly baseURL?: string;
  /** 存储配置中显式的 `api` 覆盖；catalog 路由也可以
   *  携带一个，因此仅凭此不能判断路由类型。 */
  readonly api?: string;
  /** 生效配置需要自定义请求头，而匿名
   *  发现请求无法从命名路由继承这些请求头。 */
  readonly hasCustomHeaders?: boolean;
  /** 启用的模型 id；undefined 表示整个目录保持提供。 */
  readonly models?: readonly string[];
  /**
   * 存储的原始 `profile.models` 条目（普通对象，按顺序）。针对性的
   * 模型列表重写会为保留的 id 复用这些条目，使向导
   * 从未了解的字段（`input`、`compat` 等）在编辑后得以保留。
   */
  readonly modelEntries?: readonly Record<string, unknown>[];
  /** 仍提供完整目录的路由上的逐模型覆盖。 */
  readonly modelOverrides?: Readonly<Record<string, Record<string, unknown>>>;
}

/** 本地 /provider 模型编辑器暴露的能力字段。 */
export interface ProviderModelCapabilities {
  readonly contextWindow?: number;
  readonly maxTokens?: number;
  readonly reasoningEfforts?: false | Readonly<Record<string, string | null>>;
  readonly input?: readonly ('text' | 'image')[];
}

/** 进程内、仅草稿的选项编辑器；绝不作为面向模型的询问的一部分。 */
export interface ProviderModelEditor {
  readonly reasoningEditable: boolean;
  read(id: string): {
    readonly values: ProviderModelCapabilities;
    readonly defaults: ProviderModelCapabilities;
  };
  /** 替换草稿中的四个可编辑覆盖项，保留其他字段。 */
  save(id: string, values: ProviderModelCapabilities): void;
  edited(id: string): boolean;
}

/** 提供方配置档案内的单个路径操作，相对于档案对象。 */
type ProfilePathOp =
  { op: 'set'; path: readonly string[]; value: unknown } | { op: 'unset'; path: readonly string[] };

/**
 * 宿主的 OAuth api，采用结构化类型，使此代码树永不导入插件：
 * 挂载 moss-auth（或任何导出此形状的模块）会启用向导的
 * OAuth 分支；没有它时，向导行为与之前完全一致。
 */
export interface OAuthSetupHost {
  providers(): Promise<readonly OAuthProviderStatus[]>;
  login(provider?: string, signal?: AbortSignal): Promise<OAuthLoginResult>;
  logout(provider: string): Promise<boolean>;
}

/** moss-auth 风格插件挂载的一个支持 OAuth 的 provider（仅脱敏状态）。 */
export interface OAuthProviderStatus {
  readonly provider: string;
  readonly label: string;
  readonly oauthLabel: string;
  readonly loginLabel: string | undefined;
  readonly signedIn: boolean;
  readonly expiresAt: number | undefined;
  readonly expired: boolean;
}

/** 一次成功的 OAuth 登录。 */
interface OAuthLoginResult {
  readonly provider: string;
  readonly oauthLabel: string;
  /** 对于没有 token 过期的 Host 所有账户授权为 undefined。 */
  readonly expiresAt: number | undefined;
}

/**
 * 设置界面所需的运行时能力，由 channel 通过 moss 的 `settings` /
 * `credentials` 接缝实现。`channel.settingsHost()` 返回 `undefined`
 * 表示组合中缺少这些能力（裸 配置文件 启动），此时界面将各命名空间
 * 显示为只读。
 */
export interface SettingsHost {
  /** 每个已注册命名空间，密钥已脱敏，按注册顺序。 */
  listNamespaces(): readonly SettingsNamespaceView[];
  /** 针对命名空间的写路径操作，由其当前修订号栅栏保护。 */
  write(ns: string, ops: readonly SettingsPathOp[], expectedRevision?: number): Promise<void>;
  /** 是否有任意层在 `ref` 下提供凭证。 */
  credentialConfigured(ref: string): Promise<boolean>;
  /** 持久化凭据；不透明的宿主授权按身份校验。 */
  writeCredential(ref: string, value: string, authorization?: object): Promise<void>;
}

/** 命名空间持久化文档中的可恢复故障（显示为徽章）。 */
type SettingsNamespaceWarning =
  { readonly id: 'unreadable' } | { readonly id: 'recovered'; readonly backup: string };

/** 屏幕读取到的一个设置命名空间（密钥已脱敏）。 */
interface SettingsNamespaceView {
  readonly ns: string;
  /** 原始用户段的单调修订号；用于围栏写入。 */
  readonly revision: number;
  /** 'live' 立即生效；'restart' 需要重新启动。 */
  readonly applies: 'live' | 'restart';
  /** 当前解析后的值（所有层组合）。 */
  readonly value: unknown;
  /** 原始用户层；此处存在的路径即用户覆盖。 */
  readonly user: unknown;
  /**
   * 用户文档下方的组合层（当设置服务报告它时）。
   * 基础值已设置的字段无法通过清除用户覆盖
   * 回退到“未设置”：基础值会继续生效。
   */
  readonly base?: unknown;
  /** 命名空间自身文档中的故障（如果存在）。 */
  readonly warning?: SettingsNamespaceWarning;
}

type SettingsPathOp =
  { op: 'set'; path: readonly string[]; value: unknown } | { op: 'unset'; path: readonly string[] };

/** TUI 设置屏幕中一个插件的分区。 */
export interface TuiSettingsSection {
  /**
   * 本节编辑的设置命名空间。应与插件在 moss 设置服务上注册的
   * 命名空间一致；当组合未提供该命名空间时，
   * 界面会将本节标记为不可用。
   */
  ns: string;
  /** 分区标题（英文；也作为回退）。 */
  title: string;
  /** 提供商拥有的标题翻译。 */
  descriptions?: LocalizedDescriptions;
  /**
   * 此分区渲染在设置屏幕的哪个顶层页面（标签页）上。
   * 声明相同 `id` 的分区共享一个页面；第一个声明
   * 为其命名。缺省：该分区与其他所有无页分区一起
   * 加入屏幕的默认 "general" 页面，并且只有当至少一个分区
   * 声明了自己的页面时，标签条才会出现。
   */
  page?: TuiSettingsPage;
  /** 可选导航组，按显示顺序排列。 */
  groups?: readonly TuiSettingsGroup[];
  /** 可编辑字段，按显示顺序。 */
  fields: readonly TuiSettingsField[];
}

/** 设置屏幕的一个顶层页面（标签页）。 */
export interface TuiSettingsPage {
  /** 稳定标识符；声明相同 id 的分区共享同一页面。 */
  id: string;
  /** 页面标题（英文；同时作为回退值）。 */
  title: string;
  /** 提供商拥有的标题翻译。 */
  descriptions?: LocalizedDescriptions;
}

/** 一个设置分区内的可选导航组。 */
export interface TuiSettingsGroup {
  /** 稳定标识符，在分区内唯一。 */
  id: string;
  /** 组标题（英文；也作为回退）。 */
  title: string;
  /** 提供商拥有的标题翻译。 */
  descriptions?: LocalizedDescriptions;
  /**
   * 根页面呈现方式。'page'（默认）渲染一个导航
   * 行，在子页面中打开该组的字段——适用于深层、内聚的
   * 领域。'inline' 在小标题下直接将字段渲染在
   * 根页面上——适用于浅层主题，此时子页面往返所需
   * 的点击次数超过排序带来的收益。子页面导航（Esc 返回、
   * 焦点重置）仅对 'page' 组存在。
   */
  mode?: 'inline' | 'page';
}

export interface TuiSettingsField {
  /**
   * 从节根开始的键路径，采用设置服务的 `mutate` 路径
   * 词汇（对象键；字典键直接命名其条目）。
   */
  path: readonly string[];
  /** 简短字段标签（英文；也作为回退）。 */
  label: string;
  /** 提供商拥有的标签翻译。 */
  descriptions?: LocalizedDescriptions;
  /** 渲染在字段下方的可选单行帮助。 */
  hint?: string;
  /** 提供商拥有的提示翻译。 */
  hintDescriptions?: LocalizedDescriptions;
  /** 可选的分组 id；分组字段渲染在该组的子页面上。 */
  group?: string;
  kind: TuiSettingsFieldKind;
  /**
   * `kind: 'select'` 的可选项；任何带选项的字段（包括文本混合类型——
   * 例如页面边距预设）在设置列表中也可通过 ←/→ 循环切换，而 Enter 保留
   * 该类型自身的动作（select 循环切换，text 打开编辑器输入自定义值）。
   */
  options?: readonly TuiSettingsFieldOption[];
  /** 从当前路由的只读 effort 目录解析选择项。
   * 省略的字段保留其声明的静态选项。 */
  optionsSource?: 'effort';
  /** `kind: 'text' | 'number'` 的输入占位符。 */
  placeholder?: string;
  /**
   * 凭据控件（对应 Web 卡片的 CardSecretSpec）：字面值
   * 绝不会随设置文档传递——每次打开时草稿都为空，
   * 空草稿不写入任何内容，输入的草稿会通过 `ref` 下的
   * 凭据接缝写入。界面只显示是否已
   * 配置值。可选授权属于宿主控件，
   * 会从插件可见投影中省略。
   */
  secret?: { ref: string; authorization?: object };
  /**
   * 将存储的值渲染为草稿文本。默认按类型的转换
   * （字符串原样、数字经由 `String`、布尔/选择项按值）。
   */
  format?(value: unknown): string;
  /**
   * 此草稿文本所暂存的写入，当文本不是该字段可接受的值时为
   * `undefined` —— 无效草稿会阻止保存而不是
   * 被丢弃。默认为该 kind 的转换（空的文本/数字
   * 草稿会暂存一次清除，让该字段重新继承组合
   * 层的值）。
   */
  parse?(text: string): TuiSettingsFieldWrite | undefined;
}

/** TUI 设置界面知道如何渲染的控件类型。 */
export type TuiSettingsFieldKind = 'text' | 'number' | 'boolean' | 'select';

export interface TuiSettingsFieldOption {
  /** 存储的值。 */
  value: string;
  /** 显示标签（英文；也作为回退）。 */
  label: string;
  /** 提供商拥有的标签翻译。 */
  descriptions?: LocalizedDescriptions;
}

/** 保存该部分时单字段草稿暂存的写入。 */
type TuiSettingsFieldWrite = { kind: 'set'; value: unknown } | { kind: 'clear' };
