// UI/TUI/src/view/contracts/channel-display.ts
/** 宿主拥有的进程内 Channel 契约。不导入运行时或上游模块。 */

/**
 * Spinner 呈现阶段：spinner 应传达的
 * 当前回合阶段。
 */
export type SpinnerMode = 'requesting' | 'thinking' | 'responding' | 'tool-use' | 'tool-input';

/** 应用于工具调用卡片的背景处理。 */
export type ToolBackground = 'none' | 'subtle' | 'strong';

/**
 * 全屏对话记录的右侧边栏显示什么：
 *  - `timeline`：轮次轨道——每个用户轮次一个刻度（按对话
 *    顺序，而非滚动比例），高亮当前轮次，点击可跳转；
 *  - `scrollbar`：经典比例滑块——可见窗口在整个内容中的
 *    位置/大小，点击轨道可滚动到那里；
 *  - `hidden`：无边栏；对话记录占用全部宽度。
 */
export type ScrollGutterMode = 'timeline' | 'scrollbar' | 'hidden';

/** 存储的页面边距设置：预设名称或自定义规格。 */
export type PageMarginSetting = PageMarginMode | PageMarginSpec;

/**
 * 连续的后台作业卡片（设置 `moss-tui.jobGroupFold`）：≥2 个相邻作业卡片的
 * 连续段始终渲染为一个组（链轨 + 摘要头）；此设置决定该连续段何时也折叠进该头。
 *  - `auto`（默认）：3+ 的连续段在每个成员都定稿后折叠；
 *  - `always`：任何 2+ 的连续段都折叠，包括存活成员；
 *  - `never`：保留每张卡片——点击头仍可手动折叠一个连续段，Ctrl+O 仍展开全部。
 */
export type JobGroupFoldMode = 'auto' | 'always' | 'never';

/**
 * 根页面内边距（设置项 `moss-tui.pageMargin`）：某些终端自带
 * 视口内边距（Windows Terminal 默认 8px、GUI
 * 模拟器），其他终端——裸 WSL、tmux、SSH——则没有，因此 UI 文本
 * 紧贴屏幕边缘。设置值可以是预设名称
 * （none/slim/normal/roomy）或自定义规格（见 {@link PageMarginSpec}）。
 * 解析后的几何尺寸由 `PageMargin`（Chat 上方的
 * 根内边距盒子）渲染；通道为测试携带该设置，
 * 下方模块存储才是盒子本身订阅的对象（通道的版本
 * 递增只会重新渲染 Chat 以下部分）。
 */
export type PageMarginMode = 'none' | 'slim' | 'normal' | 'roomy';

/** 自定义 spec：`NxM`——每侧 N 个空白列，顶部/底部 M 个空白行
 *  （例如 `3x1`）。 */
export type PageMarginSpec = `${number}x${number}`;

/**
 * 为头部启动画面大字注册的字体 id。字形与度量位于
 * `components/splashFonts.ts`，其注册表以此联合类型为键——因此在此声明
 * 却无表项的字体在那里会编译报错。
 */
export type SplashFontId =
  'bold' | 'square' | 'bevel' | 'wide' | 'dot' | 'stencil' | 'classic' | 'slab' | 'shadow';

/**
 * 存储的大字设置（设置项 `moss-tui.splashFont`）：`daily`（默认值）
 * 按本地日期轮换；其他成员固定该字体样式。
 * 归一化回 `daily` 的逻辑属于 `components/splashFonts.ts`。
 */
export type SplashFontSetting = 'daily' | SplashFontId;

/**
 * 存储的品牌外观设置（设置项 `moss-tui.brand`）：`auto`（默认值）
 * 跟随当前活动后端（由 `branding.ts` 解析）；其他成员
 * 固定一种外观。归一化回 `auto` 的逻辑属于 `branding.ts`。
 */
export type BrandSetting = 'auto' | 'moss';

/**
 * 状态页脚报告哪个提示词缓存命中率（设置项
 * `statusBar.cacheScope`），与是否显示无关：
 *  - `request`：最新使用量样本——“本次请求”；
 *  - `session`：整个会话累计的 token；
 *  - `both`（默认）：`request/session`，请求命中率在前。
 * 窄终端会将 `both` 渲染为 `session`（参见 `resolveCacheScope`）。
 */
export type CacheScope = 'request' | 'session' | 'both';

/** 状态页脚中可单独选择的字段。 */
export interface StatusBarConfig {
  /** 空间允许时优先使用紧凑的单行呈现。 */
  compact: boolean;
  /** 实时模型 id。 */
  model: boolean;
  /** 推理力度 / 思考模式。 */
  thinking: boolean;
  /** 会话工作目录。 */
  cwd: boolean;
  /** 当前上下文窗口消耗量。 */
  contextUsage: boolean;
  /** 提示缓存命中率。 */
  cache: boolean;
  /** {@link cache} 报告哪种命中率：请求自身的（`request`）、会话累计的
   *  （`session`），或两者以 `request/session` 形式（`both`）。与
   *  {@link cache} 开关正交，后者只决定是否显示命中率。 */
  cacheScope: CacheScope;
  /** 累计的输入/输出 token 总数。 */
  tokens: boolean;
  /** 估算的会话花费（≈¥，MOSS 官方定价——仅对模型
   *  有已知价格的MOSS provider 显示）。 */
  cost: boolean;
  /** 实时与近期输出速度。 */
  tps: boolean;
  /** 当前 git 分支。 */
  gitBranch: boolean;
  /** 当前会话标题。 */
  sessionTitle: boolean;
  /** 短会话 id（# + 前 8 个字符），与会话日志文件名一致。 */
  sessionId: boolean;
  /** 目标存在时的紧凑目标芯片（阶段字形 + 轮数）。 */
  goal: boolean;
  /** 非默认会话模式。 */
  mode: boolean;
  /** 位于独立页脚行的分段上下文进度条。 */
  contextBar: boolean;
  /** 空闲工作活动摘要。 */
  activity: boolean;
  /** 渲染在页脚右边缘的迷你轨迹尾迹。 */
  trajectory: boolean;
  /** 空闲时的 `? for shortcuts` 提醒；隐藏时快捷键仍然可用。 */
  shortcutHint: boolean;
  /** 插件贡献的页脚字段（`tuiStatus.setField`）。关闭仅
   *  停止渲染；插件保留其注册。 */
  pluginFields: boolean;
  /** 插件页脚字段的显式有序列表——逐字段层
   *  位于 {@link pluginFields} 之下。`''` 表示不显示任何字段；`'*'`（默认值）表示
   *  按插件声明的槽位和注册顺序显示全部字段；
   *  其他值必须恰好是三个以 `;` 分隔的组，其索引选择
   *  槽位（`left-tail; right-head; right-tail`），其顺序选择
   *  槽位内的排列顺序。列出的键会覆盖其插件声明的槽位。 */
  pluginFieldsOrder: string;
}

export interface SessionModeSpec {
  /** 稳定 id；除非设置了 `label` 或该 id 是本地化的
   *  内置项（`default`/`plan`/`full`），否则也是显示名称。 */
  id: string;
  /** 可选的显示标签；优先于内置 i18n 名称。 */
  label?: string;
  /** 计划模式开/关（moss-plan-mode `/plan`）。 */
  plan?: boolean;
  /** 沙箱模式覆盖（moss-sandbox-policy `sandbox/mode`）。 */
  sandbox?: 'read-only' | 'workspace-write' | 'danger-full-access';
  /** 审批策略覆盖（moss-user-approval `approval/policy`）。 */
  approval?: 'ask' | 'never';
  /** 持久化的 MOSS 权限预设标识（`permission/preset`）。 */
  permission?: string;
}
