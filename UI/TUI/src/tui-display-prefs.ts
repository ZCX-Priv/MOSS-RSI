// UI/TUI/src/tui-display-prefs.ts
import type {
  CacheScope,
  JobGroupFoldMode,
  PageMarginMode,
  PageMarginSetting,
  PageMarginSpec,
  ScrollGutterMode,
  StatusBarConfig,
  ToolBackground,
} from './view/contracts/channel-display';
export type {
  CacheScope,
  ToolBackground,
  ScrollGutterMode,
  PageMarginSetting,
  PageMarginMode,
  PageMarginSpec,
  StatusBarConfig,
  JobGroupFoldMode,
} from './view/contracts/channel-display';

/** 插件页脚字段接入状态行的位置，按用户的 `statusBar.pluginFieldsOrder`
 *  分组经索引映射得到的列表顺序排列。结构上与 `view/status.ts` 中的
 *  `TuiStatusFieldSlot` 保持完全一致（有脚本比较两个字面量集合）。 */
const STATUS_FIELD_SLOTS = ['left-tail', 'right-head', 'right-tail'] as const;
type StatusFieldSlot = (typeof STATUS_FIELD_SLOTS)[number];

/** `statusBar.pluginFieldsOrder` 的“显示全部”token——默认值。 */
const ALL_PLUGIN_FIELDS = '*';

/** `tuiStatus.setField` 接受的键语法，使设置层
 *  绝不会写入准入会拒绝的键。与
 *  `view/status.ts` 中的 KEY_PATTERN 保持同步（有脚本比较源码）。 */
const PLUGIN_FIELD_KEY = /^[a-z][a-z0-9_-]*(:[a-z][a-z0-9_-]*)*$/u;

/**
 * Defaults keep the essential route/context information visible.
 *
 * MOSS 的口径与 WebUI `StatsBar` 对齐（模型名 + ctx 占用 + 缓存命中率 +
 * 输入/输出 tokens），再加 TUI 自己的实时速率 tps；费用估算、目标徽章、
 * 思考档位这类 TUI 独有装饰默认关闭，需要的人在 /settings 里单独打开。
 */
export const DEFAULT_STATUS_BAR: Readonly<StatusBarConfig> = Object.freeze({
  compact: true,
  model: true,
  thinking: false,
  cwd: true,
  contextUsage: true,
  cache: true,
  // 默认请求/会话；窄页脚保留会话速率。
  cacheScope: 'both',
  tokens: true,
  cost: false,
  tps: true,
  gitBranch: false,
  sessionTitle: false,
  sessionId: false,
  goal: false,
  mode: false,
  // 默认开启（2026-09-10，用户要求）：分段条是唯一
  // 逐段上下文细分所显示的，因此从未打开
  // /settings 完全缺少它。`/settings → statusBar.contextBar`
  // （或 配置文件 的 `contextBar: false`）仍会将其关闭。
  contextBar: true,
  activity: false,
  trajectory: false,
  // 底部提示行（`? 查看快捷键`）。默认开着：这一行是状态区的第三行，
  // 关掉时它仍以固定高度挂载（hover 详情要落在这里），于是永远是一条
  // 空行——发送框与状态行之间凭空多一行留白。
  shortcutHint: true,
  // 常驻界面中的第三方文本：默认开启（一个插件
  // 注册了要求显示的字段），并有一个开关可静默所有
  // 它们而不禁用插件。
  pluginFields: true,
  // `pluginFields` 下的逐字段层：`*` 表示“全部，各自按其
  // 插件声明的槽位、注册顺序”——即此
  // 键已存在，因此升级不会改变任何东西。
  pluginFieldsOrder: ALL_PLUGIN_FIELDS,
});

const TOOL_BACKGROUNDS = new Set<ToolBackground>(['none', 'subtle', 'strong']);
const CACHE_SCOPES = new Set<CacheScope>(['request', 'session', 'both']);
const JOB_GROUP_FOLDS = new Set<JobGroupFoldMode>(['auto', 'always', 'never']);
const SCROLL_GUTTERS = new Set<ScrollGutterMode>(['timeline', 'scrollbar', 'hidden']);

/** 除两个非布尔成员外的所有状态栏成员；`normalizeStatusBar` 仅在值为布尔值时
 *  复制这些成员。特意从默认值派生：向 `StatusBarConfig`/`DEFAULT_STATUS_BAR`
 *  添加布尔成员时无需在此重复，否则 `normalizeStatusBar` 会静默丢弃其配置值。
 *  非布尔成员必须同时出现在此 Exclude 和下面的过滤器中：遗漏 Exclude 会使
 *  复制循环无法编译，遗漏过滤器则会在运行时将该值覆盖为布尔值。 */
type BooleanStatusBarKey = Exclude<keyof StatusBarConfig, 'pluginFieldsOrder' | 'cacheScope'>;
const STATUS_BAR_BOOLEAN_KEYS: readonly BooleanStatusBarKey[] = (
  Object.keys(DEFAULT_STATUS_BAR) as (keyof StatusBarConfig)[]
).filter((key): key is BooleanStatusBarKey => key !== 'pluginFieldsOrder' && key !== 'cacheScope');

/** 解析后的 `statusBar.pluginFieldsOrder`。`invalid` 是设置屏幕
 *  拒绝保存的值；渲染器将其视为 `all`。 */
type ParsedPluginFieldsOrder =
  | { readonly mode: 'all' }
  | { readonly mode: 'none' }
  | { readonly mode: 'groups'; readonly groups: readonly (readonly string[])[] }
  | { readonly mode: 'invalid'; readonly reason: 'groups' | 'token' | 'duplicate' | 'sentinel' };

/** 严格解析单个 `statusBar.pluginFieldsOrder` 值：
 *  - `*` — 所有插件字段（默认）；
 *  - `''`（或三个空组）— 无；
 *  - 否则恰好三个 `;` 分隔的组，每组为逗号分隔的键，组索引选择槽位，
 *    组顺序决定序列。
 *  任何其他形态都是 `invalid`：设置屏幕阻止保存，渲染器回退到 `all`，
 *  因此手工编辑的拼写错误最多只会显示多于要求的字段，绝不会静默隐藏插件。 */
function parsePluginFieldsOrder(value: string): ParsedPluginFieldsOrder {
  const trimmed = value.trim();
  if (trimmed === ALL_PLUGIN_FIELDS) return { mode: 'all' };
  if (trimmed === '') return { mode: 'none' };
  const parts = trimmed.split(';');
  if (parts.length !== STATUS_FIELD_SLOTS.length) return { mode: 'invalid', reason: 'groups' };
  // 哨兵是整值形式：`*;a;b` 不得被读作键列表。
  if (parts.some((part) => part.includes(ALL_PLUGIN_FIELDS)))
    return { mode: 'invalid', reason: 'sentinel' };
  const seen = new Set<string>();
  const groups: string[][] = [];
  for (const part of parts) {
    const body = part.trim();
    if (body === '') {
      groups.push([]);
      continue;
    }
    const group: string[] = [];
    for (const raw of body.split(',')) {
      const key = raw.trim().toLowerCase();
      // 空 token 是输入错误（`a,,b`、`a,`），而不是静默空操作。
      if (key === '' || !PLUGIN_FIELD_KEY.test(key)) return { mode: 'invalid', reason: 'token' };
      // 一个键出现在两个组中会让"移到此处"在……时成为静默空操作
      // 旧位置未被移除；改为拒绝写入。
      if (seen.has(key)) return { mode: 'invalid', reason: 'duplicate' };
      seen.add(key);
      group.push(key);
    }
    groups.push(group);
  }
  // `;;` 在结构上没问题，且与 `''` 含义相同。
  return seen.size === 0 ? { mode: 'none' } : { mode: 'groups', groups };
}

/** 将解析后的组渲染回规范文本（去首尾空白、小写、
 *  组间一个分隔符）。 */
function formatPluginFieldsOrder(groups: readonly (readonly string[])[]): string {
  return groups.map((group) => group.join(',')).join(';');
}

/** 归一化设置/配置层的值：有效值转换为规范
 *  形式，无效字符串予以保留（以便设置界面显示并修正
 *  它），非字符串值变为默认的 `*`。 */
function normalizePluginFieldsOrder(value: unknown): string {
  if (typeof value !== 'string') return ALL_PLUGIN_FIELDS;
  const parsed = parsePluginFieldsOrder(value);
  if (parsed.mode === 'invalid') return value.trim();
  if (parsed.mode === 'all') return ALL_PLUGIN_FIELDS;
  if (parsed.mode === 'none') return '';
  return formatPluginFieldsOrder(parsed.groups);
}

/** 页脚渲染所依赖的结构最小值——使此模块无需
 *  导入 `view/runtime` 类型。 */
interface StatusFieldOrderEntry {
  readonly key: string;
  readonly slot: StatusFieldSlot;
}

const NO_ORDERED_FIELDS: readonly StatusFieldOrderEntry[] = Object.freeze([]);

/** 将用户列表应用到实时字段注册表。`all`（以及任何无效
 *  值）返回输入数组本身——默认模式不分配任何东西；
 *  `none` 返回共享空数组；`groups` 按列表顺序返回新条目，
 *  槽位取自组索引（用户的组覆盖
 *  插件声明的槽位）。未知键被跳过。 */
export function applyPluginFieldsOrder<T extends StatusFieldOrderEntry>(
  fields: readonly T[],
  order: string,
): readonly T[] {
  const parsed = parsePluginFieldsOrder(order);
  if (parsed.mode === 'all' || parsed.mode === 'invalid') return fields;
  if (parsed.mode === 'none') return NO_ORDERED_FIELDS as readonly T[];
  const byKey = new Map(fields.map((field) => [field.key, field] as const));
  const ordered: T[] = [];
  parsed.groups.forEach((group, index) => {
    const slot = STATUS_FIELD_SLOTS[index] as StatusFieldSlot;
    for (const key of group) {
      const field = byKey.get(key);
      if (field === undefined) continue;
      // 每个键一个条目：解析器拒绝重复项，这里只保留
      // 防御性的双重渲染不可能。
      byKey.delete(key);
      ordered.push({ ...field, slot } as T);
    }
  });
  return ordered;
}

/** 与 toolBackground 相同的规范化契约；`timeline` 是默认值。 */
export function normalizeScrollGutter(value: unknown): ScrollGutterMode {
  return typeof value === 'string' && SCROLL_GUTTERS.has(value as ScrollGutterMode)
    ? (value as ScrollGutterMode)
    : 'timeline';
}

/** 仅三种文档化的作用域能通过；其他任何值（手动编辑产生的拼写错误、
 *  数字、null）都会回退到默认值 `both`。Config schema 也使用
 *  此逻辑，因此一个多余字符串只会被解析而不是导致整个文档失败。 */
function normalizeCacheScope(value: unknown): CacheScope {
  return typeof value === 'string' && CACHE_SCOPES.has(value as CacheScope)
    ? (value as CacheScope)
    : 'both';
}

/** 将部分设置值合并到稳定的状态栏默认值之上。 */
export function normalizeStatusBar(value: unknown): StatusBarConfig {
  const normalized: StatusBarConfig = { ...DEFAULT_STATUS_BAR };
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return normalized;

  const input = value as Record<string, unknown>;
  for (const key of STATUS_BAR_BOOLEAN_KEYS) {
    if (typeof input[key] === 'boolean') normalized[key] = input[key];
  }
  // 手写的无效列表保持原样，因此
  // 设置屏幕可以显示它，而渲染器将其读作 `all`。
  normalized.pluginFieldsOrder = normalizePluginFieldsOrder(
    input.pluginFieldsOrder ?? DEFAULT_STATUS_BAR.pluginFieldsOrder,
  );
  normalized.cacheScope = normalizeCacheScope(input.cacheScope);
  return normalized;
}

/** 命中率所除的三个缓存分桶——最新请求用量与
 *  会话总计共享的最小形状，保持结构化，使本模块
 *  永不导入界面的快照类型。 */
interface CacheHitRateInput {
  readonly input: number;
  /** 当生产者（或从未建模缓存的测试夹具）省略它时缺失。 */
  readonly cacheRead?: number;
  readonly cacheWrite?: number;
}

/**
 * 在一个字段中使用最新用量样本、会话总计或请求/会话。
 * 缺失任一侧时隐藏这对内容，避免单个值暗示错误的范围。
 */
export function formatCacheHitRateFor(
  scope: CacheScope,
  lastUsage: CacheHitRateInput | undefined,
  tokens: CacheHitRateInput,
): string | undefined {
  const request = formatCacheHitRate(lastUsage);
  const session = formatCacheHitRate(tokens);
  if (scope === 'request') return request;
  if (scope === 'session') return session;
  // 两个作用域读数相同就只写一个：MOSS 的 session 总量直接来自最近一次
  // 请求的 usage（见 view/runtime 的 applyContextStats），`98.2%/98.2%`
  // 这种成对读数只是在同一行里重复自己。
  if (request !== undefined && request === session) return request;
  return request === undefined || session === undefined ? undefined : `${request}/${session}`;
}

/** 缺失的缓存桶计为零；空总计没有比率。 */
export function formatCacheHitRate(usage: CacheHitRateInput | undefined): string | undefined {
  if (usage === undefined) return undefined;
  const cacheRead = usage.cacheRead ?? 0;
  const total = (usage.input ?? 0) + cacheRead + (usage.cacheWrite ?? 0);
  if (!Number.isFinite(total) || total <= 0) return undefined;
  return `${((cacheRead / total) * 100).toFixed(1)}%`;
}

/** 请求/会话对所需的可用页脚宽度。 */
const CACHE_SCOPE_NARROW_COLUMNS = 80;

/** 解析状态行实际渲染的内容：在低于 {@link CACHE_SCOPE_NARROW_COLUMNS} 时
 *  `both` 降级为 `session`；其他所有设置
 *  原样通过。垂直布局（信息面板）不得使用此函数。 */
export function resolveCacheScope(configured: CacheScope, columns: number): CacheScope {
  return configured === 'both' && columns < CACHE_SCOPE_NARROW_COLUMNS ? 'session' : configured;
}

function formatTokenCount(value: number): string {
  const rounded = Math.max(0, Math.round(value));
  if (rounded < 1_000) return String(rounded);
  if (rounded < 1_000_000) return `${(rounded / 1_000).toFixed(rounded < 10_000 ? 1 : 0)}k`;
  return `${(rounded / 1_000_000).toFixed(rounded < 10_000_000 ? 1 : 0)}m`;
}

/**
 * 为未来的状态行消费者格式化上下文窗口用量。
 * 无效或不可用的输入有意不产生字段。
 */
export function formatContextUsage(
  used: number | undefined,
  contextWindow: number | undefined,
  compact = true,
): string | undefined {
  if (
    !Number.isFinite(used) ||
    !Number.isFinite(contextWindow) ||
    used === undefined ||
    contextWindow === undefined ||
    contextWindow <= 0
  ) {
    return undefined;
  }
  const safeUsed = Math.max(0, used);
  const percent = Math.min(999, (safeUsed / contextWindow) * 100);
  const percentText = `${percent < 10 ? percent.toFixed(1) : Math.round(percent)}%`;
  const counts = `${formatTokenCount(safeUsed)}/${formatTokenCount(contextWindow)}`;
  return compact ? `${percentText} (${counts})` : `${counts} (${percentText})`;
}

/** 各预设的页面内边距：`{ x }` = 每侧的空白列数，`{ y }` = 顶部/底部的空白
 *  行数。`normal` 是默认值，与原先硬编码的内边距
 *  一致（2 列 / 1 行）。 */
const PAGE_MARGIN_PRESETS: Readonly<
  Record<PageMarginMode, { readonly x: number; readonly y: number }>
> = Object.freeze({
  none: { x: 0, y: 0 },
  slim: { x: 1, y: 1 },
  normal: { x: 2, y: 1 },
  roomy: { x: 4, y: 2 },
});

const DEFAULT_PAGE_MARGIN: PageMarginMode = 'normal';

/** 自定义 spec 边界：超出此范围布局要么无用（40 列
 *  终端会被饿死）要么纯属浪费。 */
const PAGE_MARGIN_MAX_X = 8;
const PAGE_MARGIN_MAX_Y = 4;

const PAGE_MARGIN_MODES = new Set<PageMarginMode>(['none', 'slim', 'normal', 'roomy']);
// `N`（行默认为 1）或 `NxN` / `N×N` / `N,N`——设置字段与
// 配置文件 both write through this; CJK 全角逗号/乘号 also accepted for
// 中文用户无需切换布局即可输入。
const PAGE_MARGIN_SPEC_RE = /^(\d{1,2})(?:[xx,，](\d{1,2}))?$/u;

function isPageMarginMode(value: string): value is PageMarginMode {
  return PAGE_MARGIN_MODES.has(value as PageMarginMode);
}

/** 解析自定义 spec（将 `N` 规范化为 `Nx1`）；无效
 *  或越界时为 undefined。 */
function parsePageMarginSpec(text: string): PageMarginSpec | undefined {
  const match = PAGE_MARGIN_SPEC_RE.exec(text.trim().toLowerCase());
  if (match === null) return undefined;
  const x = Number.parseInt(match[1]!, 10);
  const y = match[2] === undefined ? 1 : Number.parseInt(match[2]!, 10);
  if (x > PAGE_MARGIN_MAX_X || y > PAGE_MARGIN_MAX_Y) return undefined;
  return `${x}x${y}` as PageMarginSpec;
}

/** 规范化不可信/配置层的值而不修改输入：
 *  预设名称和有效的自定义规格原样通过，其余一切
 *  回退到默认预设。 */
export function normalizePageMargin(value: unknown): PageMarginSetting {
  if (typeof value === 'string') {
    if (isPageMarginMode(value)) return value;
    const spec = parsePageMarginSpec(value);
    if (spec !== undefined) return spec;
  }
  return DEFAULT_PAGE_MARGIN;
}

/** 将存储的设置解析为几何尺寸（预设查表，自定义
 *  规格按其数字解析；无法解析的一律 → 默认预设）。 */
export function resolvePageMargin(setting: PageMarginSetting): {
  readonly x: number;
  readonly y: number;
} {
  if (isPageMarginMode(setting)) return PAGE_MARGIN_PRESETS[setting];
  const spec = parsePageMarginSpec(setting);
  if (spec !== undefined) {
    const [x, y] = spec.split('x');
    return {
      x: Number.parseInt(x!, 10),
      y: Number.parseInt(y!, 10),
    };
  }
  return PAGE_MARGIN_PRESETS[DEFAULT_PAGE_MARGIN];
}

// ── 实时模块 store ─────────────────────────────────────────────────
// 组件直接读取的设置（useSyncExternalStore），而非
// 通过通道：PageMargin 位于 Chat 之上，因此通道的版本
// 递增（它会重渲染 Chat 之下的所有内容）无法触及它；Markdown
// 按内容记忆化并从许多父级挂载，因此通过 prop 传递
// 给每个图表会在每次编辑时重渲染整个 transcript。
// 设置监视将每个应用的值镜像到其存储中；插件
// 在树挂载前从配置初始化各 store。

type LiveSetting<T> = {
  /** 订阅变更；返回取消订阅函数。 */
  subscribe: (listener: () => void) => () => void;
  /** 当前应用值（已规范化；是原始类型，因此其标识稳定）。 */
  get: () => T;
  /** 应用新值（已规范化，未变化时为空操作）；返回实际应用的值。 */
  apply: (value: unknown) => T;
};

function createLiveSetting<T>(initial: T, normalize: (value: unknown) => T): LiveSetting<T> {
  const listeners = new Set<() => void>();
  let state = initial;
  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    get: () => state,
    apply(value) {
      const next = normalize(value);
      if (next !== state) {
        state = next;
        for (const listener of [...listeners]) listener();
      }
      return next;
    },
  };
}

const pageMarginStore = createLiveSetting<PageMarginSetting>(
  DEFAULT_PAGE_MARGIN,
  normalizePageMargin,
);
export const subscribePageMargin = pageMarginStore.subscribe;
export const getPageMarginSetting = pageMarginStore.get;
/** 返回最终应用的值——插件将其镜像到 channel。 */
export const applyPageMargin = pageMarginStore.apply;

/** ```mermaid 围栏是否渲染为制表符框图（设置项
 *  `moss-tui.mermaidDiagrams`，默认开启）。只有显式 `false` 才保留
 *  围栏源码。 */
const mermaidDiagramsStore = createLiveSetting<boolean>(true, (value) => value !== false);
export const subscribeMermaidDiagrams = mermaidDiagramsStore.subscribe;
export const getMermaidDiagrams = mermaidDiagramsStore.get;

/**
 * 围栏代码块如何自我装框（设置 `moss-tui.codeFrameStyle`）：`light`（默认）
 * 是开放轨框架——顶部有角 + 语言标签，左侧轨带一列内边距，无右墙或底边；
 * `full` 用右墙（跨换行行连续，随布局边框）和底边封闭盒子。
 * 窄终端回退（净正文宽度 < 8）始终为普通 ANSI 围栏，无论此设置为何。
 */
type CodeFrameStyle = 'light' | 'full';
const CODE_FRAME_STYLES = new Set<CodeFrameStyle>(['light', 'full']);

function normalizeCodeFrameStyle(value: unknown): CodeFrameStyle {
  return typeof value === 'string' && CODE_FRAME_STYLES.has(value as CodeFrameStyle)
    ? (value as CodeFrameStyle)
    : 'light';
}

/** 在渲染时读取，因此已定格的代码块在变化时重新渲染。 */
const codeFrameStyleStore = createLiveSetting<CodeFrameStyle>('light', normalizeCodeFrameStyle);
export const subscribeCodeFrameStyle = codeFrameStyleStore.subscribe;
export const getCodeFrameStyle = codeFrameStyleStore.get;

/**
 * `present` 交付卡片是否显示 Nerd Font 文件类型图标
 * （设置项 `moss-tui.nerdFontIcons`，默认关闭）。关闭时保留字体安全的
 * 四格类型徽标；开启时假定使用 Nerd Font Mono，其字形占一个终端单元格。
 */
const nerdFontIconsStore = createLiveSetting<boolean>(false, (value) => value === true);
export const subscribeNerdFontIcons = nerdFontIconsStore.subscribe;
export const getNerdFontIcons = nerdFontIconsStore.get;

/**
 * 回复中的 LaTeX 数学公式如何渲染（设置项 `moss-tui.mathRendering`）：
 * `auto` 选择最佳可用后端（目前是 Unicode 渲染器），
 * `image` 在终端支持图形时将完整块级公式排版为终端图像
 * （其他情况使用 Unicode；在跨终端验证完成前需显式启用，
 * 之后 `auto` 会采用它），
 * `unicode` 固定使用 Unicode 渲染器，`source` 始终显示 TeX。
 */
type MathRendering = 'auto' | 'image' | 'unicode' | 'source';
const MATH_RENDERING_MODES = new Set<MathRendering>(['auto', 'image', 'unicode', 'source']);

function normalizeMathRendering(value: unknown): MathRendering {
  return typeof value === 'string' && MATH_RENDERING_MODES.has(value as MathRendering)
    ? (value as MathRendering)
    : 'auto';
}

/** 在渲染时读取，因此已定型的转录块在变化时重新渲染。 */
const mathRenderingStore = createLiveSetting<MathRendering>('auto', normalizeMathRendering);
export const subscribeMathRendering = mathRenderingStore.subscribe;
export const getMathRendering = mathRenderingStore.get;

/**
 * 独立公式渲染为图像时的尺寸设置（设置项
 * `moss-tui.mathImageScale`）：`auto` 与正文大小一致，`large` 和
 * `xlarge` 将独立数学公式设得更大。尺寸是终端图像唯一的清晰度杠杆——
 * 光栅按每像素一个设备像素绘制，因此
 * 更大的公式字面上就是每条笔画拥有更多像素。行内公式保持
 * 基础缩放：它们只有一行单元，限制了分辨率。
 */
type MathImageScale = 'auto' | 'large' | 'xlarge';
const MATH_IMAGE_SCALES = new Set<MathImageScale>(['auto', 'large', 'xlarge']);

function normalizeMathImageScale(value: unknown): MathImageScale {
  return typeof value === 'string' && MATH_IMAGE_SCALES.has(value as MathImageScale)
    ? (value as MathImageScale)
    : 'auto';
}

/** 在渲染时读取，因此已定型的转录块在变化时重新渲染。 */
const mathImageScaleStore = createLiveSetting<MathImageScale>('auto', normalizeMathImageScale);
export const subscribeMathImageScale = mathImageScaleStore.subscribe;
export const getMathImageScale = mathImageScaleStore.get;

/**
 * 公式图像背后是什么（设置项 `moss-tui.mathImageBacking`）：
 * `transparent` 只绘制公式自身的像素，因此终端
 * 背景（包括壁纸）会透出来；`terminal` 先将其合成到
 * 终端背景色上，这在繁杂背景上是更沉稳的选择，
 * 也是唯一能让柔和抗锯齿边缘保持平滑的选项
 * （Sixel 不支持部分透明度）。
 */
type MathImageBacking = 'transparent' | 'terminal';
const MATH_IMAGE_BACKINGS = new Set<MathImageBacking>(['transparent', 'terminal']);

function normalizeMathImageBacking(value: unknown): MathImageBacking {
  return typeof value === 'string' && MATH_IMAGE_BACKINGS.has(value as MathImageBacking)
    ? (value as MathImageBacking)
    : 'transparent';
}

const mathImageBackingStore = createLiveSetting<MathImageBacking>(
  'transparent',
  normalizeMathImageBacking,
);
export const subscribeMathImageBacking = mathImageBackingStore.subscribe;
export const getMathImageBacking = mathImageBackingStore.get;

/**
 * transcript 照片或插图背后是什么（设置 `moss-tui.imageBacking`）：
 * `transparent` 只绘制栅格自身的像素，因此终端背景（包括壁纸）会在
 * 抗锯齿边缘和透明角落透出——Sixel 的二元 alpha 会丢弃最柔和的像素，
 * 因此边缘以少许平滑度换取通透；`terminal` 先合成到终端背景色上
 * （任何背景上边缘都平滑）。照片大多不透明，因此可见差异在边缘。
 */
type ImageBacking = 'transparent' | 'terminal';
const IMAGE_BACKINGS = new Set<ImageBacking>(['transparent', 'terminal']);

function normalizeImageBacking(value: unknown): ImageBacking {
  return typeof value === 'string' && IMAGE_BACKINGS.has(value as ImageBacking)
    ? (value as ImageBacking)
    : 'transparent';
}

const imageBackingStore = createLiveSetting<ImageBacking>('transparent', normalizeImageBacking);
export const subscribeImageBacking = imageBackingStore.subscribe;
export const getImageBacking = imageBackingStore.get;

// ── Side panel (侧栏) ────────────────────────────────────────────────
// 设置 `moss-tui.sidePanel.*`。这些是模块级实时 store（而非
// 通道状态）：布局需要它们优先于通道的版本递增——
// Ctrl+B 切换必须重新渲染 Chat，即使……没有任何
// 会话已改变——且 /settings + 配置文件 通过相同的
// apply* 函数（插件的 applyDisplay 在此镜像它们，就像
// pageMargin）。按键切换是会话级的：它们会改动实时 store 但
// 从不写入用户设置层，因此重启后会回到
// 配置的默认值。

/** 面板 id 语法（插件注册在 `plugin:sub` 命名空间下）。 */
export const SIDE_PANEL_ID_PATTERN = /^[a-z][a-z0-9_-]*(:[a-z][a-z0-9_-]*)*$/;

/** 匿名激活没有持久身份。三段地址不会与
 * 已验证 Component 的两段面板地址冲突。 */
function isTemporarySidePanelId(id: string): boolean {
  return /^session:act[0-9]+:[a-z][a-z0-9_-]*$/u.test(id);
}

/** 旧的匿名地址无法归属到过去的激活记录。 */
function isLegacyAnonymousSidePanelId(id: string): boolean {
  return /^act[0-9]+:[a-z][a-z0-9_-]*$/u.test(id);
}

/** 每个内置面板的 id，按默认布局顺序排列。这是
 *  `ALL_SIDE_PANELS` 的顺序骨架，而不是启用状态的快照：
 *  解析器会丢弃未注册的 id。 */
const DEFAULT_SIDE_PANEL_IDS =
  'summary,files,terminal,agents,changes,todo,task-timeline,jobs,subagents,info,trajectory,workspace,btw,plugins';

/** Default enabled set: WebUI 右侧栏对齐的 5 个标签（顺序同 WebUI：任务摘要 →
 *  文件 → 终端 → 智能体 → 文件变更）。旧 TUI 面板仍注册，可在 /settings 的
 *  sidePanel.panels 或 /panel 管理里手动启用。 */
const DEFAULT_ENABLED_SIDE_PANELS = 'summary,files,terminal,agents,changes';

/** `sidePanel.panels` 的“全部显示”标记值。在该值下，启用集合跟随注册表：
 *  稍后注册的插件面板会出现（注销的会离开），无需任何设置写入，
 *  且选择器把同一值读作“全部勾选”。 */
const ALL_SIDE_PANELS = '*';

function normalizeBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

/** Chat 占内容宽度的比例；无效值折叠为默认值，
 *  且该值经过合理性钳制（几何计算会按宽度进一步钳制）。 */
function normalizeSidePanelRatio(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0.68;
  return Math.min(0.95, Math.max(0.1, value));
}

/** 解析后的 `sidePanel.panels`。`*` 是“所有已注册面板”；`''` 是设置屏幕的清除
 *  （使用默认值）；否则是确切的 id，按 PanelBar 顺序。`invalid` 是所有写入路径
 *  都拒绝的：设置门控拒绝草稿，`normalizeSidePanelPanels`（存储及设置字段的 `format`）
 *  丢弃不可用 token。`resolveSidePanelIds` 仍会为传入未规范化文本的调用方
 *  将原始无效值折叠为 `all`——PanelBar 和设置屏幕从不这样做。 */
type ParsedSidePanelPanels =
  | { readonly mode: 'all' }
  | { readonly mode: 'empty' }
  | { readonly mode: 'list'; readonly ids: readonly string[] }
  | { readonly mode: 'invalid'; readonly reason: 'sentinel' | 'token' | 'temporary' | 'empty' };

/** 严格解析单个 `sidePanel.panels` 值（设置保存门控）。 */
function parseSidePanelPanels(value: string): ParsedSidePanelPanels {
  const trimmed = value.trim();
  if (trimmed === ALL_SIDE_PANELS) return { mode: 'all' };
  if (trimmed === '') return { mode: 'empty' };
  // 哨兵是整值形式：`*,todo` 不得被读作 id 列表。
  if (trimmed.split(',').some((token) => token.trim() === ALL_SIDE_PANELS)) {
    return { mode: 'invalid', reason: 'sentinel' };
  }
  const ids: string[] = [];
  const seen = new Set<string>();
  for (const raw of trimmed.split(',')) {
    const id = raw.trim().toLowerCase();
    // 容忍 `a,,b` / 尾随逗号：旧闸门如此，且存储
    // 以相同方式规范化。
    if (id === '') continue;
    // 临时地址能通过语法检查但没有持久身份，因此
    // 保存它会持久化一个之后运行无法兑现的名称（issue #1695）。
    if (SIDE_PANEL_ID_PATTERN.test(id) && isTemporarySidePanelId(id)) {
      return { mode: 'invalid', reason: 'temporary' };
    }
    if (!SIDE_PANEL_ID_PATTERN.test(id)) return { mode: 'invalid', reason: 'token' };
    if (seen.has(id)) continue;
    seen.add(id);
    ids.push(id);
  }
  // `,` 不指定任何名称：拒绝写入，而不是把它折叠成清除
  // （这会静默重新启用默认集合）。
  return ids.length > 0 ? { mode: 'list', ids } : { mode: 'invalid', reason: 'empty' };
}

/** 配置/存储入口的宽容规范化：`*`、非字符串、空白或全为畸形的值都折叠为 `*`；
 *  否则 token 小写化、去重并保持顺序。与选择器的严格门控不同，此处丢弃畸形 token——
 *  拼写错误绝不能卡住布局——而未知但格式正确的 id 会保留，因为插件可能在
 *  会话后期注册它们。临时地址也会被丢弃：它是会话状态，存储值永远不能声称拥有它。 */
function normalizeSidePanelPanels(value: unknown): string {
  if (typeof value !== 'string') return ALL_SIDE_PANELS;
  const trimmed = value.trim();
  if (trimmed === ALL_SIDE_PANELS) return ALL_SIDE_PANELS;
  const seen = new Set<string>();
  for (const token of trimmed.split(',')) {
    const id = token.trim().toLowerCase();
    if (id === '' || id === ALL_SIDE_PANELS) continue;
    if (!SIDE_PANEL_ID_PATTERN.test(id) || isTemporarySidePanelId(id)) continue;
    seen.add(id);
  }
  return seen.size > 0 ? [...seen].join(',') : ALL_SIDE_PANELS;
}

/** 本次运行隐藏了哪些临时面板。
 *
 *  临时面板（`session:actN:…`）没有持久化身份，因此其
 *  复选框无法写入存储值——存储值也无法命名
 *  它。其开关改为会话状态：隐藏一个面板会移动此集合，
 *  而每次 apply 都不改动它，因此重放 `sidePanel.panels`（启动、
 *  设置保存、实时监听快照）绝不会让临时面板复活或被埋没。 */
let hiddenTemporarySidePanelIds: readonly string[] = Object.freeze([]);
const hiddenTemporarySidePanelListeners = new Set<() => void>();

export function getHiddenTemporarySidePanels(): readonly string[] {
  return hiddenTemporarySidePanelIds;
}

export function subscribeHiddenTemporarySidePanels(listener: () => void): () => void {
  hiddenTemporarySidePanelListeners.add(listener);
  return () => void hiddenTemporarySidePanelListeners.delete(listener);
}

/** 将一个持久化 id 映射回它所指向的运行时 id。
 *  `component:` 编码的地址仅对已注册的旧式匿名面板解析：
 *  该编码的存在是为了让旧值中遗留的裸 `actN:x` 保持为
 *  未被认领的占位符，而不会被归属到本次运行的激活上。 */
function runtimeSidePanelId(id: string, registered: ReadonlySet<string>): string {
  const prefix = 'component:';
  if (!id.startsWith(prefix)) return id;
  const runtimeId = id.slice(prefix.length);
  return isLegacyAnonymousSidePanelId(runtimeId) && registered.has(runtimeId) ? runtimeId : id;
}

/** 给定存储值与实时注册表（id 按注册顺序）时，
 *  “哪些面板已启用”的唯一推导逻辑。
 *
 *  - `*`（以及任何非法的原始值）：先是默认顺序的内置面板，
 *    然后是按注册顺序排列的所有其他已注册面板——与旧版注册时追加
 *    产生的尾部顺序相同，因此升级不会改变可见的标签页顺序。
 *  - 显式列表：按其自身顺序排列的 id——`component:` 编码的项
 *    解码为其所指的面板，尚无任何方认领的 id 保持原样（它会
 *    作为占位符保留，直到某插件注册它）。裸 `actN:x` 永不生效：
 *    旧的匿名地址无法归属到本次运行的激活（#1695），因此即使某个面板
 *    恰好响应该运行时 id，它也不会启用任何东西。已注册的临时面板加入
 *    尾部，除非 `hiddenTemporary` 指名了它们：存储值无法为一个它叫不出名字的面板
 *    代言。 */
export function resolveSidePanelIds(
  configured: string | undefined,
  registered: readonly string[],
  hiddenTemporary: readonly string[] = [],
): readonly string[] {
  const parsed = parseSidePanelPanels(configured ?? ALL_SIDE_PANELS);
  if (parsed.mode === 'list') {
    const claimed = new Set(registered);
    const ids = parsed.ids
      .filter((id) => !isLegacyAnonymousSidePanelId(id))
      .map((id) => runtimeSidePanelId(id, claimed));
    for (const id of registered) {
      if (!isTemporarySidePanelId(id) || hiddenTemporary.includes(id) || ids.includes(id)) continue;
      ids.push(id);
    }
    return ids;
  }
  const remaining = new Set(registered);
  const ids: string[] = [];
  for (const id of DEFAULT_SIDE_PANEL_IDS.split(',')) {
    if (!remaining.delete(id)) continue;
    ids.push(id);
  }
  for (const id of registered) {
    if (!remaining.delete(id)) continue;
    if (hiddenTemporary.includes(id)) continue;
    ids.push(id);
  }
  return ids;
}

const sidePanelSplitEnabledStore = createLiveSetting<boolean>(true, (value) =>
  normalizeBoolean(value, true),
);
export const subscribeSidePanelSplitEnabled = sidePanelSplitEnabledStore.subscribe;
export const getSidePanelSplitEnabled = sidePanelSplitEnabledStore.get;

const sidePanelOpenStore = createLiveSetting<boolean>(false, (value) =>
  normalizeBoolean(value, false),
);
export const subscribeSidePanelOpen = sidePanelOpenStore.subscribe;
export const getSidePanelOpen = sidePanelOpenStore.get;
export const applySidePanelOpen = sidePanelOpenStore.apply;

const sidePanelRatioStore = createLiveSetting<number>(0.68, normalizeSidePanelRatio);
export const subscribeSidePanelRatio = sidePanelRatioStore.subscribe;
export const getSidePanelRatio = sidePanelRatioStore.get;
export const applySidePanelRatio = sidePanelRatioStore.apply;

const sidePanelPanelsStore = createLiveSetting<string>(
  DEFAULT_ENABLED_SIDE_PANELS,
  normalizeSidePanelPanels,
);
export const subscribeSidePanelPanels = sidePanelPanelsStore.subscribe;
export const getSidePanelPanels = sidePanelPanelsStore.get;

/**
 * btw 线程上下文设置（设置 `moss-tui.btw.*`）：追问携带的最近完成轮数
 * 与总字符预算。clamp 规则与线程 store 的防御性钳制（sidePanel/btw/
 * threads.ts 的 normalizeRecentTurnsLimit / selectContextTurns）一致——
 * 两道闸门同规则，先到者生效；这里管 /settings 与 配置文件 的入口，
 * store 侧兜住不经设置的直接调用。
 */
const BTW_CONTEXT_TURNS_MIN = 1;
const BTW_CONTEXT_TURNS_MAX = 8;
const BTW_CONTEXT_TURNS_DEFAULT = 4;

/** 总预算下限护住单答派生（perAnswer = min(8k, budget/2)）：再小就只剩
 *  当前问句本身，上下文功能名存实亡。 */
const BTW_CONTEXT_BUDGET_MIN = 1_000;
const BTW_CONTEXT_BUDGET_MAX = 200_000;
const BTW_CONTEXT_BUDGET_DEFAULT = 24_000;

function normalizeBtwContextTurns(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return BTW_CONTEXT_TURNS_DEFAULT;
  return Math.min(BTW_CONTEXT_TURNS_MAX, Math.max(BTW_CONTEXT_TURNS_MIN, Math.round(value)));
}

function normalizeBtwContextBudget(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return BTW_CONTEXT_BUDGET_DEFAULT;
  return Math.min(BTW_CONTEXT_BUDGET_MAX, Math.max(BTW_CONTEXT_BUDGET_MIN, Math.round(value)));
}

const btwContextTurnsStore = createLiveSetting<number>(
  BTW_CONTEXT_TURNS_DEFAULT,
  normalizeBtwContextTurns,
);
export const subscribeBtwContextTurns = btwContextTurnsStore.subscribe;
export const getBtwContextTurns = btwContextTurnsStore.get;

const btwContextBudgetStore = createLiveSetting<number>(
  BTW_CONTEXT_BUDGET_DEFAULT,
  normalizeBtwContextBudget,
);
export const getBtwContextBudget = btwContextBudgetStore.get;
