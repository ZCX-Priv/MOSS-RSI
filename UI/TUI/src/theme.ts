// UI/TUI/src/theme.ts
/**
 * MOSS 颜色主题：品牌深色（moss-night）与浅色（moss-day），以及
 * Gentle Mist Blue（雾蓝）与 Sakura Pink（樱）两套配色家族。
 *
 * 活动调色板由 ThemeProvider 在启动时通过 OSC 11 查询终端背景色决定；
 * auto 伪主题按检测结果解析为 light 或 dark。
 */

export type Theme = {
  autoAccept: string;
  bashBorder: string;
  /** 主品牌/焦点颜色。 */
  accent: string;
  toolNameMutate: string;
  toolNameExec: string;
  /** 主品牌/焦点微光颜色。 */
  accentShimmer: string;
  /** 工作活动指示器颜色。 */
  activity: string;
  /** 工作活动指示器的微光颜色。 */
  activityShimmer: string;
  permission: string;
  permissionShimmer: string;
  planMode: string;
  ide: string;
  promptBorder: string;
  promptBorderShimmer: string;
  text: string;
  inverseText: string;
  inactive: string;
  inactiveShimmer: string;
  subtle: string;
  suggestion: string;
  remember: string;
  background: string;
  // 语义颜色
  success: string;
  error: string;
  warning: string;
  merged: string;
  warningShimmer: string;
  // 差异颜色
  diffAdded: string;
  diffRemoved: string;
  diffAddedDimmed: string;
  diffRemovedDimmed: string;
  diffAddedWord: string;
  diffRemovedWord: string;
  // 工具卡片表面（两个深度级别；卡片本身采用较暗
  // 阴影，diff 上下文行用较浅的那个，变更行用 diff 调色板）
  toolCardBackground: string;
  toolCardBackgroundDim: string;
  /** 关闭工具背景时，`present` 交付卡片保持的暖色外观。 */
  presentCardWarm: string;
  /** 交付表面的色调：深色调色板上为深紫罗兰，浅色上为薰衣草紫。 */
  presentCardTint: string;
  // 工具状态点，按工具类别（错误始终以红色 ✗ 获胜）
  toolDotExec: string;
  toolDotRead: string;
  toolDotWrite: string;
  toolDotWeb: string;
  toolDotTask: string;
  // Diff 语法高亮（用户主题可以覆盖其中任意一项）
  syntaxKeyword: string;
  syntaxString: string;
  syntaxComment: string;
  syntaxNumber: string;
  syntaxFunction: string;
  syntaxType: string;
  syntaxVariable: string;
  syntaxOperator: string;
  syntaxPunctuation: string;
  syntaxConstant: string;
  // Agent 颜色
  // Grove 颜色
  professionalBlue: string;
  // 界面外壳颜色
  chromeYellow: string;
  // 曾经硬编码的主题化界面元素：上下文栏按内容类型的
  // 段填充（系统 → 工具，按条的顺序）、思考努力充能
  // 配对（顶层扫光 / `❯` 前缀 / 等级徽章）以及提示光标。
  // `cursor` 样式绘制了插入符和原子图像 token 的焦点。
  contextBarSystem: string;
  contextBarPrompt: string;
  contextBarAssistant: string;
  contextBarThinking: string;
  contextBarTools: string;
  /** 努力充能颜色：波峰、充能的 `❯` 及徽标。 */
  ignition: string;
  /** 点火波淡出的位置（其静止端），即带颜色。 */
  ignitionDim: string;
  /**
   * 绘制的插入符 / 图像 token 焦点填充。空值使用反显；
   * 普通 TTY 插入符则继承终端的光标设置。
   */
  cursor: string;
  // TUI V2 颜色
  /** 吉祥物身体颜色。 */
  /** 输入/编辑器背景颜色。 */
  inputBackground: string;
  userMessageBackground: string;
  userMessageBackgroundHover: string;
  messageActionsBackground: string;
  selectionBg: string;
  bashMessageBackgroundColor: string;
  memoryBackgroundColor: string;
  rate_limit_fill: string;
  rate_limit_empty: string;
  fastMode: string;
  fastModeShimmer: string;
  userPromptLabel: string;
  // 子代理消息颜色
  subagentBullet: string;
  subagentDescription: string;
  subagentModel: string;
  subagentElapsed: string;
  subagentToolName: string;
  subagentStatusRunning: string;
  subagentStatusCompleted: string;
  subagentStatusFailed: string;
};

/**
 * 前语义主题文件和插件描述符使用的主题键。
 * 将此输入兼容面与已解析的 Theme 契约分开：
 * 暴露给消费者的调色板只包含语义键。
 */
type DeprecatedThemeKey = 'briefLabelYou';

const RETIRED_THEME_KEYS = [
  'red_FOR_SUBAGENTS_ONLY',
  'blue_FOR_SUBAGENTS_ONLY',
  'green_FOR_SUBAGENTS_ONLY',
  'yellow_FOR_SUBAGENTS_ONLY',
  'purple_FOR_SUBAGENTS_ONLY',
  'orange_FOR_SUBAGENTS_ONLY',
  'pink_FOR_SUBAGENTS_ONLY',
  'cyan_FOR_SUBAGENTS_ONLY',
  'rainbow_red',
  'rainbow_red_shimmer',
  'rainbow_orange',
  'rainbow_orange_shimmer',
  'rainbow_yellow',
  'rainbow_yellow_shimmer',
  'rainbow_green',
  'rainbow_green_shimmer',
  'rainbow_blue',
  'rainbow_blue_shimmer',
  'rainbow_indigo',
  'rainbow_indigo_shimmer',
  'rainbow_violet',
  'rainbow_violet_shimmer',
] as const;
type RetiredThemeKey = (typeof RETIRED_THEME_KEYS)[number];
const retiredThemeKeys: ReadonlySet<string> = new Set(RETIRED_THEME_KEYS);

/** 已废弃、未使用的调色板槽位仅在输入边界被接受。 */
export function isRetiredThemeKey(value: string): value is RetiredThemeKey {
  return retiredThemeKeys.has(value);
}

export type ThemeColorKey = keyof Theme | DeprecatedThemeKey | RetiredThemeKey;

const DEPRECATED_THEME_KEY_ALIASES: Readonly<Record<DeprecatedThemeKey, keyof Theme>> =
  Object.freeze({
    briefLabelYou: 'userPromptLabel',
  });

/** 将旧版持久化/插件键转换为其语义键。 */
export function normalizeThemeKey(value: string): keyof Theme | undefined {
  if (Object.prototype.hasOwnProperty.call(DEPRECATED_THEME_KEY_ALIASES, value)) {
    return DEPRECATED_THEME_KEY_ALIASES[value as DeprecatedThemeKey];
  }
  return Object.prototype.hasOwnProperty.call(darkTheme, value)
    ? (value as keyof Theme)
    : undefined;
}

/** 某键在主题输入边界是否被接受，包括别名。 */
export function isThemeColorKey(value: unknown): value is ThemeColorKey {
  return typeof value === 'string' && normalizeThemeKey(value) !== undefined;
}

/**
 * 内置主题名称，按显示顺序排列：MOSS 品牌双主题在最前，其后是雾蓝与樱系列。
 */
export const THEME_NAMES = [
  'moss-night',
  'moss-day',
  'dark',
  'dark-ansi',
  'light',
  'pink-night',
  'pink-ansi',
  'pink-day',
] as const;

/**
 * 名称是否为内置调色板（THEME_NAMES 成员，绝非主题文件
 * 可叠加的基础角色）。
 */
export function isBuiltInThemeName(name: string): boolean {
  return THEME_NAMES.includes(name as (typeof THEME_NAMES)[number]);
}

/**
 * `auto` 伪主题：不是调色板，而是跟随终端背景的
 * 长期请求（OSC 11，在跟随它的终端中跟踪系统主题）。
 * 可在任何接受主题名的地方选择
 * （/theme、MOSS_TUI_THEME、~/.moss/tui/theme.json）；getTheme() 通过下方的
 * auto base 将其解析为最后检测到的 `light`/`dark` 调色板。
 */
export const AUTO_THEME_NAME = 'auto';

/**
 * `auto` 当前解析到的调色板，在模块级镜像一份，
 * 使 getTheme('auto') 在没有上下文时也能用于非 React 渲染。
 * ThemeProvider 在每次检测时（启动与运行时切换）都会设置它；
 * 在首次检测稳定之前默认为 `dark`（即检测前的
 * 现状，偏向深色以保证可读性）。
 */
let autoBase: 'light' | 'dark' = 'dark';

/**
 * 记录 `auto` 应解析到的调色板。在 `auto` 激活期间，每次
 * 终端背景检测后由 ThemeProvider 调用。
 * @param name - 检测到的基础调色板。
 */
export function setAutoThemeBase(name: 'light' | 'dark'): void {
  autoBase = name;
}

/** `auto` 当前解析到的调色板（`light` 或 `dark`）。 */
export function getAutoThemeBase(): 'light' | 'dark' {
  return autoBase;
}

/**
 * 任意主题名称：内置调色板（`light`/`dark`/`dark-ansi`）、来自
 * ~/.moss/tui/themes/<name>.json 的用户主题，或宿主运行时贡献。
 * 总能通过 getTheme() 解析为具体调色板（未知名称回退到 `dark`）。
 */
export type ThemeName = string;

const rgb = (hex: string): string => {
  const n = parseInt(hex.slice(1), 16);
  return `rgb(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255})`;
};

/** 上下文条五个已用段的填充，按条顺序。 */
type ContextBarRamp = Pick<
  Theme,
  | 'contextBarSystem'
  | 'contextBarPrompt'
  | 'contextBarAssistant'
  | 'contextBarThinking'
  | 'contextBarTools'
>;

/**
 * Gentle Mist Blue 的上下文条渐变——MOSS 蓝色系。该条
 * 从未针对浅色特化，因此该色系的深色和浅色预设共享它；只有
 * 点火对在两者之间不同。
 */
const MIST_BAR_RAMP: ContextBarRamp = {
  contextBarSystem: rgb('#22305F'), // 深藏青色
  contextBarPrompt: rgb('#2B3D78'), // 藏青色
  contextBarAssistant: rgb('#344A92'), // 靛蓝
  contextBarThinking: rgb('#4D6BFE'), // MOSS 品牌蓝
  contextBarTools: rgb('#5A7CFF'), // lighter blue
};

/**
 * Gentle Mist Blue 深色适配。蓝色直接取自卡片
 * （#27478C–#ABC2EC）；中性色偏暖（派生自 #F6F3ED/#343945），使
 * 调色板在深色终端上显得平静而非赛博硬朗。
 */
const darkTheme: Theme = {
  autoAccept: rgb('#B3A0D4'), // 柔和紫罗兰色
  bashBorder: rgb('#D194AE'), // 雾玫瑰色
  accent: rgb('#7DA1DE'), // 柔和强调色 —— 雾品牌蓝
  toolNameMutate: rgb('#E5C07B'), // 柔和金色 —— Edit/Write（暖色强调）
  toolNameExec: rgb('#56B6C2'), // 雾青色 —— Bash/执行工具
  accentShimmer: rgb('#ABC2EC'), // 用于微光效果的边框蓝
  activity: rgb('#7DA1DE'),
  activityShimmer: rgb('#ABC2EC'),
  permission: rgb('#ABC2EC'), // 边框蓝 —— 面板/对话框强调色
  permissionShimmer: rgb('#C9D7F2'),
  planMode: rgb('#7FAE99'), // 柔和的鼠尾草绿
  ide: rgb('#5E88CC'), // 强调蓝
  promptBorder: rgb('#55606F'), // 柔和蓝灰色
  promptBorderShimmer: rgb('#7DA1DE'),
  text: rgb('#E8E6E0'), // 暖米白色（来自 #F6F3ED）
  inverseText: rgb('#22262E'), // 深暖炭灰色（来自 #343945）
  inactive: rgb('#8D95A6'), // 雾灰蓝色 —— 供 dimColor 使用
  inactiveShimmer: rgb('#AAB2C2'),
  subtle: rgb('#5E6673'), // 更暗的蓝灰色
  suggestion: rgb('#ABC2EC'), // 边框蓝 —— 焦点/选择
  remember: rgb('#ABC2EC'),
  background: rgb('#5E88CC'), // 强调蓝 —— 徽标填充
  success: rgb('#82B89D'), // 雾绿色（来自 #4E9675）
  error: rgb('#DA8A93'), // 柔和玫瑰色
  warning: rgb('#D8B270'), // 柔和琥珀色
  merged: rgb('#B3A0D4'), // 柔和紫罗兰色（匹配 autoAccept）
  warningShimmer: rgb('#E4C78E'),
  diffAdded: rgb('#27392C'),
  diffRemoved: rgb('#3E2A2C'),
  diffAddedDimmed: rgb('#2B352C'),
  diffRemovedDimmed: rgb('#362B2C'),
  diffAddedWord: rgb('#57956B'),
  diffRemovedWord: rgb('#B26671'),
  toolCardBackground: rgb('#242B3A'), // 更浅的蓝灰色卡片表面
  toolCardBackgroundDim: rgb('#1C2330'), // 更深的蓝色基底
  presentCardWarm: rgb('#422A16'), // 用于 `present` 的深琥珀色交付外观
  presentCardTint: rgb('#5A2AAE'), // 深紫罗兰色让深色外观保持深色
  toolDotExec: rgb('#7FAE99'), // 鼠尾草绿 —— bash/pwsh
  toolDotRead: rgb('#82B8C7'), // 青蓝色 —— 读取/grep/glob
  toolDotWrite: rgb('#B3A0D4'), // 柔和紫罗兰色 —— 编辑/写入
  toolDotWeb: rgb('#7DA1DE'), // 雾蓝色 —— 网络搜索/抓取
  toolDotTask: rgb('#D194AE'), // 雾玫瑰色 —— 子代理/任务
  syntaxKeyword: rgb('#78A0D6'), // 柔和的锚点蓝
  syntaxString: rgb('#79AD91'), // 雾绿色，独特但不过度霓虹饱和
  syntaxComment: rgb('#74808D'), // 中性蓝灰色
  syntaxNumber: rgb('#C89B70'), // 柔化的暖琥珀色
  syntaxFunction: rgb('#6FAEB5'), // 柔和青色
  syntaxType: rgb('#A98FBF'), // 柔化的紫罗兰色
  syntaxVariable: rgb('#C9D1D9'), // 接近文本色
  syntaxOperator: rgb('#93A1B0'), // 蓝灰色
  syntaxPunctuation: rgb('#7A8694'), // 暗蓝灰色
  syntaxConstant: rgb('#C98291'), // 柔化的玫瑰色
  professionalBlue: rgb('#7DA1DE'),
  chromeYellow: rgb('#D8B270'),
  // 主题化前的值，现可覆盖：mist 家族的 bar 色阶（与
  // `light`）以及充能对——在终端自身深色上的亮蓝
  // 基底。
  ...MIST_BAR_RAMP,
  ignition: rgb('#82B9FF'),
  ignitionDim: rgb('#1B1E28'),
  // 每个内置项都故意让插入符为空：空保持
  // 调色板一直有的反显块，主题可选择启用
  // 通过命名填充来着色块。
  cursor: '',
  inputBackground: rgb('#000000'),
  userMessageBackground: '', // 用户轮次：无填充，仅粗体着色文本
  userMessageBackgroundHover: rgb('#3B5BDB'), // 悬停/展开：带着色文本的蓝色块
  messageActionsBackground: rgb('#2E333D'),
  selectionBg: rgb('#3B4A66'), // 深色上的雾蓝色调
  bashMessageBackgroundColor: rgb('#2C3038'),
  memoryBackgroundColor: rgb('#30353D'),
  rate_limit_fill: rgb('#7DA1DE'),
  rate_limit_empty: rgb('#3C414B'),
  fastMode: rgb('#E09A58'),
  fastModeShimmer: rgb('#EAB478'),
  // 用户消息强调色
  userPromptLabel: rgb('#D77757'),
  subagentBullet: rgb('#D194AE'),
  subagentDescription: rgb('#E8E6E0'),
  subagentModel: rgb('#8D95A6'),
  subagentElapsed: rgb('#8D95A6'),
  subagentToolName: rgb('#7DA1DE'),
  subagentStatusRunning: rgb('#7DA1DE'),
  subagentStatusCompleted: rgb('#82B89D'),
  subagentStatusFailed: rgb('#DA8A93'),
};


/**
 * Gentle Mist Blue 浅色主题——严格的原始卡片。蓝色只承担品牌、焦点、
 * 交互和高亮；正文文本保持墨灰，置于暖米白系之上
 * （background #F6F3ED、surface #EEE5D2、surface-alt #E4D9E5）。
 */
const lightTheme: Theme = {
  autoAccept: rgb('#9B86B8'), // 柔和紫罗兰色（来自 surface-alt pink-mist）
  bashBorder: rgb('#C07A93'), // 柔和玫瑰色（来自 surface-alt pink-mist）
  accent: rgb('#3F6CC4'), // 主蓝色 —— 品牌
  toolNameMutate: rgb('#8A6A00'), // 深金色 —— Edit/Write（暖色强调）
  toolNameExec: rgb('#0F7A8A'), // 深青色 —— Bash/执行工具
  accentShimmer: rgb('#5E88CC'), // 用于微光效果的强调蓝
  activity: rgb('#3F6CC4'),
  activityShimmer: rgb('#5E88CC'),
  permission: rgb('#3F6CC4'), // 主蓝色 —— 面板/对话框强调色
  permissionShimmer: rgb('#5E88CC'),
  planMode: rgb('#4E9675'), // 鼠尾草绿
  ide: rgb('#5E88CC'), // 强调蓝
  promptBorder: rgb('#ABC2EC'), // 边框蓝
  promptBorderShimmer: rgb('#7DA1DE'), // 柔和强调色
  text: rgb('#343945'), // Ink
  inverseText: rgb('#F6F3ED'), // 暖米白色（用于彩色填充上）
  inactive: rgb('#8991A0'), // 弱化文本 —— 供 dimColor 使用
  inactiveShimmer: rgb('#626978'), // Text-secondary
  subtle: rgb('#A6ADBA'), // 对比度低于非活动
  suggestion: rgb('#3F6CC4'), // 主蓝色 —— 焦点/选择
  remember: rgb('#27478C'), // 深轮廓色 —— 选择器标题
  background: rgb('#3F6CC4'), // 主蓝色 —— 徽标填充
  success: rgb('#4E9675'),
  error: rgb('#C65D6B'), // 柔和玫瑰红
  warning: rgb('#C08A3E'), // 柔和琥珀色
  merged: rgb('#9B86B8'), // 柔和紫罗兰色（匹配 autoAccept）
  warningShimmer: rgb('#D0A050'),
  diffAdded: rgb('#DCEBDD'),
  diffRemoved: rgb('#F2DEDE'),
  diffAddedDimmed: rgb('#E4EFE5'),
  diffRemovedDimmed: rgb('#F5E6E4'),
  diffAddedWord: rgb('#A9D3B4'),
  diffRemovedWord: rgb('#E5B3AE'),
  toolCardBackground: rgb('#FFFFFF'), // 中性白面板表面
  toolCardBackgroundDim: rgb('#FFFFFF'), // 白色工具卡片基底
  presentCardWarm: rgb('#FFF0E0'), // 用于 `present` 的浅桃色交付外观
  presentCardTint: rgb('#ADA6FF'), // 浅色外观上的柔和薰衣草色
  toolDotExec: rgb('#4E7A4E'),
  toolDotRead: rgb('#3F7E8F'),
  toolDotWrite: rgb('#7A5CA8'),
  toolDotWeb: rgb('#4A63A8'),
  toolDotTask: rgb('#B04A5A'),
  syntaxKeyword: rgb('#3F68B5'), // 清晰的主蓝色，不过度霓虹饱和
  syntaxString: rgb('#3F805F'), // 可读的柔和绿色
  syntaxComment: rgb('#7D858F'), // 中性蓝灰色
  syntaxNumber: rgb('#A7652B'), // 暖琥珀色强调
  syntaxFunction: rgb('#2E7E8A'), // 柔和青色
  syntaxType: rgb('#7E55A4'), // 柔化的紫罗兰色
  syntaxVariable: rgb('#343945'),
  syntaxOperator: rgb('#5B6672'),
  syntaxPunctuation: rgb('#9AA0A8'),
  syntaxConstant: rgb('#A84472'), // 柔和玫瑰色强调
  professionalBlue: rgb('#5E88CC'),
  chromeYellow: rgb('#C99A3F'),
  // 与 `dark` 相同的界面元素（bar 和 caret 从来不是浅色专属），除了
  // ignition 对：主题化之前代码在白底上选用的浅色变体。
  ...MIST_BAR_RAMP,
  ignition: rgb('#1E5FEB'),
  ignitionDim: rgb('#F0F0F2'),
  cursor: '',
  inputBackground: rgb('#F6F3ED'),
  userMessageBackground: '', // 用户轮次：浅色模式下无填充，仅着色文本
  userMessageBackgroundHover: rgb('#DCE4FB'), // 悬停/展开时的微妙蓝色调
  messageActionsBackground: rgb('#E4D9E5'),
  selectionBg: rgb('#D5DEF2'), // 暖白上的雾蓝色调
  bashMessageBackgroundColor: rgb('#EAE1D3'),
  memoryBackgroundColor: rgb('#E4D9E5'),
  rate_limit_fill: rgb('#7DA1DE'),
  rate_limit_empty: rgb('#DDD5C7'),
  fastMode: rgb('#D98E4A'),
  fastModeShimmer: rgb('#E2A465'),
  // 用户消息强调色（浅底档）
  userPromptLabel: rgb('#C96442'),
  subagentBullet: rgb('#C07A93'),
  subagentDescription: rgb('#343945'),
  subagentModel: rgb('#8991A0'),
  subagentElapsed: rgb('#8991A0'),
  subagentToolName: rgb('#3F6CC4'),
  subagentStatusRunning: rgb('#3F6CC4'),
  subagentStatusCompleted: rgb('#4E9675'),
  subagentStatusFailed: rgb('#C65D6B'),
};




/**
 * 仅使用 16 种标准 ANSI 颜色的深色 ANSI 主题，用于
 * 不支持真彩色的终端。
 *
 * 用户主题（~/.moss/tui/themes/ 中的 JSON 文件）和宿主运行时主题
 * 会覆盖这三个基础主题之一——参见 customTheme.ts 和适配器接缝。
 * `getTheme` 通过 ThemeProvider 注册的解析器解析静态主题，
 * 然后查询可选的运行时解析器。
 */
const darkAnsiTheme: Theme = {
  autoAccept: 'ansi:magentaBright',
  bashBorder: 'ansi:magentaBright',
  accent: 'ansi:blueBright',
  toolNameMutate: 'ansi:yellowBright',
  toolNameExec: 'ansi:cyanBright',
  accentShimmer: 'ansi:cyanBright',
  activity: 'ansi:blueBright',
  activityShimmer: 'ansi:cyanBright',
  permission: 'ansi:blueBright',
  permissionShimmer: 'ansi:blueBright',
  planMode: 'ansi:cyanBright',
  ide: 'ansi:blue',
  promptBorder: 'ansi:white',
  promptBorderShimmer: 'ansi:whiteBright',
  text: 'ansi:whiteBright',
  inverseText: 'ansi:black',
  inactive: 'ansi:white',
  inactiveShimmer: 'ansi:whiteBright',
  subtle: 'ansi:white',
  suggestion: 'ansi:blueBright',
  remember: 'ansi:blueBright',
  background: 'ansi:cyanBright',
  success: 'ansi:greenBright',
  error: 'ansi:redBright',
  warning: 'ansi:yellowBright',
  merged: 'ansi:magentaBright',
  warningShimmer: 'ansi:yellowBright',
  diffAdded: 'ansi:green',
  diffRemoved: 'ansi:red',
  diffAddedDimmed: 'ansi:green',
  diffRemovedDimmed: 'ansi:red',
  diffAddedWord: 'ansi:greenBright',
  diffRemovedWord: 'ansi:redBright',
  toolCardBackground: 'ansi:blackBright',
  toolCardBackgroundDim: 'ansi:black',
  presentCardWarm: 'ansi:blackBright', // ANSI 调色板中不存在深琥珀色
  presentCardTint: 'ansi:magenta', // 在 ANSI 调色板中无法混合；基础外观保持
  toolDotExec: 'ansi:greenBright',
  toolDotRead: 'ansi:cyanBright',
  toolDotWrite: 'ansi:magentaBright',
  toolDotWeb: 'ansi:blueBright',
  toolDotTask: 'ansi:redBright',
  syntaxKeyword: 'ansi:blueBright',
  syntaxString: 'ansi:greenBright',
  syntaxComment: 'ansi:blackBright',
  syntaxNumber: 'ansi:yellowBright',
  syntaxFunction: 'ansi:cyanBright',
  syntaxType: 'ansi:magentaBright',
  syntaxVariable: 'ansi:white',
  syntaxOperator: 'ansi:white',
  syntaxPunctuation: 'ansi:blackBright',
  syntaxConstant: 'ansi:redBright',
  professionalBlue: 'ansi:blueBright',
  chromeYellow: 'ansi:yellowBright',
  // 该 bar 在 16 色空间内保持蓝/青色阶梯（truecolor 的
  // 上述渐变有五级是 ANSI 调色板无法表达的）。ignition
  // wave 按构造就是真彩色渐变——SGR 按列发出——
  // 因此 ANSI 基础携带主题前代码所发出的同一对。
  contextBarSystem: 'ansi:blackBright',
  contextBarPrompt: 'ansi:blue',
  contextBarAssistant: 'ansi:blueBright',
  contextBarThinking: 'ansi:cyan',
  contextBarTools: 'ansi:cyanBright',
  ignition: rgb('#82B9FF'),
  ignitionDim: rgb('#1B1E28'),
  cursor: '',
  inputBackground: 'ansi:black',
  userMessageBackground: '',
  userMessageBackgroundHover: 'ansi:blue',
  messageActionsBackground: 'ansi:blackBright',
  selectionBg: 'ansi:blue',
  bashMessageBackgroundColor: 'ansi:black',
  memoryBackgroundColor: 'ansi:blackBright',
  rate_limit_fill: 'ansi:yellow',
  rate_limit_empty: 'ansi:white',
  fastMode: 'ansi:redBright',
  fastModeShimmer: 'ansi:redBright',
  // MOSS 用户消息强调色的 16 色近似（与 error/fastMode 同用
  // redBright，靠粗体和行首 ❯ 区分——ANSI 底盘没有更近的暖橙槽）
  userPromptLabel: 'ansi:redBright',
  subagentBullet: 'ansi:magentaBright',
  subagentDescription: 'ansi:whiteBright',
  subagentModel: 'ansi:white',
  subagentElapsed: 'ansi:white',
  subagentToolName: 'ansi:cyanBright',
  subagentStatusRunning: 'ansi:blueBright',
  subagentStatusCompleted: 'ansi:greenBright',
  subagentStatusFailed: 'ansi:redBright',
};

/**
 * Sakura Pink 的上下文条渐变：花朵从梅紫加深到淡花瓣
 * 尖端。夜间和白天共享前四步；`pink-day` 只将尖端
 * 回退一步（参见其 `contextBarTools`）。
 */
const PINK_BAR_RAMP: ContextBarRamp = {
  contextBarSystem: rgb('#6E1B3C'), // 梅色
  contextBarPrompt: rgb('#9B2C55'),
  contextBarAssistant: rgb('#C24D78'),
  contextBarThinking: rgb('#E879A0'),
  contextBarTools: rgb('#F7B7CC'), // pale petal tip
};

/**
 * Sakura Pink 深色适配。粉色来自花朵（#F27BA6–#F8AFC6）；
 * 中性色偏暖（派生自 #F0E4E9/#2B1E25），使调色板在深色终端上
 * 显得柔和而非霓虹。角色基底：`dark`。
 */
const pinkNightTheme: Theme = {
  autoAccept: rgb('#B598D9'),
  bashBorder: rgb('#E08CA8'),
  accent: rgb('#F27BA6'),
  toolNameMutate: rgb('#E5C07B'),
  toolNameExec: rgb('#72C4CF'),
  accentShimmer: rgb('#F8AFC6'),
  activity: rgb('#F27BA6'),
  activityShimmer: rgb('#F8AFC6'),
  permission: rgb('#F2A0BF'),
  permissionShimmer: rgb('#F8C1D6'),
  planMode: rgb('#7FB596'),
  ide: rgb('#E0709A'),
  promptBorder: rgb('#6E4A58'),
  promptBorderShimmer: rgb('#E08CA8'),
  text: rgb('#F0E4E9'),
  inverseText: rgb('#2B1E25'),
  inactive: rgb('#A8929C'),
  inactiveShimmer: rgb('#C4B0B9'),
  subtle: rgb('#77646D'),
  suggestion: rgb('#F2A0BF'),
  remember: rgb('#F2A0BF'),
  background: rgb('#D9648F'),
  success: rgb('#8FC9A4'),
  error: rgb('#E66A6A'),
  warning: rgb('#E3B56C'),
  merged: rgb('#B598D9'),
  warningShimmer: rgb('#F0CB8E'),
  diffAdded: rgb('#2E3A2F'),
  diffRemoved: rgb('#402A31'),
  diffAddedDimmed: rgb('#2F3630'),
  diffRemovedDimmed: rgb('#392830'),
  diffAddedWord: rgb('#5E9B72'),
  diffRemovedWord: rgb('#C96B7B'),
  toolCardBackground: rgb('#2E2229'),
  toolCardBackgroundDim: rgb('#241A20'),
  presentCardWarm: rgb('#3E242A'), // 用于 `present` 的暖梅色交付外观
  presentCardTint: rgb('#5A2AAE'), // 深紫罗兰色让深色外观保持深色
  toolDotExec: rgb('#7FB596'),
  toolDotRead: rgb('#7FB6C9'),
  toolDotWrite: rgb('#C29BDF'),
  toolDotWeb: rgb('#F27BA6'),
  toolDotTask: rgb('#E0A0AE'),
  syntaxKeyword: rgb('#E08CA8'),
  syntaxString: rgb('#8FC9A4'),
  syntaxComment: rgb('#857481'),
  syntaxNumber: rgb('#E3B56C'),
  syntaxFunction: rgb('#7FC4CE'),
  syntaxType: rgb('#C29BDF'),
  syntaxVariable: rgb('#DDD2D8'),
  syntaxOperator: rgb('#A8929C'),
  syntaxPunctuation: rgb('#8A7680'),
  syntaxConstant: rgb('#E0709A'),
  professionalBlue: rgb('#E08CA8'),
  chromeYellow: rgb('#E3B56C'),
  inputBackground: rgb('#000000'),
  userMessageBackground: '',
  userMessageBackgroundHover: rgb('#7E3A55'),
  messageActionsBackground: rgb('#362A31'),
  selectionBg: rgb('#55303E'),
  bashMessageBackgroundColor: rgb('#2E242A'),
  memoryBackgroundColor: rgb('#322630'),
  rate_limit_fill: rgb('#F27BA6'),
  rate_limit_empty: rgb('#43333B'),
  fastMode: rgb('#E09A58'),
  fastModeShimmer: rgb('#ECB478'),
  userPromptLabel: rgb('#FFDF80'),
  subagentBullet: rgb('#E0A0BE'),
  subagentDescription: rgb('#F0E4E9'),
  subagentModel: rgb('#A8929C'),
  subagentElapsed: rgb('#A8929C'),
  subagentToolName: rgb('#F27BA6'),
  subagentStatusRunning: rgb('#F27BA6'),
  subagentStatusCompleted: rgb('#8FC9A4'),
  subagentStatusFailed: rgb('#E66A6A'),
  // 该家族的 bar 色阶与波峰。`ignition` 携带品牌粉色，而不是
  // 比它起始的霓虹色 #FF2D6F 更……——波峰读起来像辉光，而
  // 完全饱和的品红使它成为深色终端上最刺眼的东西（
  // 更柔和的波峰也在色带上获得更高对比度：6.56:1 对
  // `ignitionDim`，从 4.71:1 提升）。
  ...PINK_BAR_RAMP,
  ignition: rgb('#F27BA6'),
  ignitionDim: rgb('#241A20'),
  cursor: '',
};

/**
 * Sakura Pink 浅色适配。暖调米白面板（#FBF3F0）搭配墨色文本
 * （#3D2B33），以同样的花朵粉色承载品牌与焦点。角色基础：
 * `light`。
 */
const pinkDayTheme: Theme = {
  autoAccept: rgb('#8F6BAC'),
  bashBorder: rgb('#C05C7E'),
  accent: rgb('#DE6E96'),
  toolNameMutate: rgb('#8A6A00'),
  toolNameExec: rgb('#0E7A8A'),
  accentShimmer: rgb('#F2A0BF'),
  activity: rgb('#E879A0'),
  activityShimmer: rgb('#F2A0BF'),
  permission: rgb('#D5517F'),
  permissionShimmer: rgb('#E879A0'),
  planMode: rgb('#43916B'),
  ide: rgb('#C43D6C'),
  promptBorder: rgb('#EFC4D4'),
  promptBorderShimmer: rgb('#D988A9'),
  text: rgb('#3D2B33'),
  inverseText: rgb('#FBF3F0'),
  inactive: rgb('#9A8790'),
  inactiveShimmer: rgb('#9E6E82'),
  subtle: rgb('#B3A3AC'),
  suggestion: rgb('#D5517F'),
  remember: rgb('#B03A63'),
  background: rgb('#D5517F'),
  success: rgb('#3E9468'),
  error: rgb('#C24D5C'),
  warning: rgb('#B97F2E'),
  merged: rgb('#8F6BAC'),
  warningShimmer: rgb('#CE9840'),
  diffAdded: rgb('#DFF0E2'),
  diffRemoved: rgb('#F7E0E4'),
  diffAddedDimmed: rgb('#E8F3EA'),
  diffRemovedDimmed: rgb('#F9E9EC'),
  diffAddedWord: rgb('#8CCFA4'),
  diffRemovedWord: rgb('#E6A3B0'),
  toolCardBackground: rgb('#F9ECF1'),
  toolCardBackgroundDim: rgb('#F2E0E9'),
  presentCardWarm: rgb('#FFF0EA'), // 用于 `present` 的浅桃色交付外观
  presentCardTint: rgb('#ADA6FF'), // 浅色外观上的柔和薰衣草色
  toolDotExec: rgb('#4E7A5A'),
  toolDotRead: rgb('#3F7E8F'),
  toolDotWrite: rgb('#7A5CA8'),
  toolDotWeb: rgb('#C24D78'),
  toolDotTask: rgb('#B04A5A'),
  syntaxKeyword: rgb('#C24470'),
  syntaxString: rgb('#3F805F'),
  syntaxComment: rgb('#8B7F88'),
  syntaxNumber: rgb('#A6602B'),
  syntaxFunction: rgb('#2E7E8A'),
  syntaxType: rgb('#7E55A4'),
  syntaxVariable: rgb('#3D2B33'),
  syntaxOperator: rgb('#5F5260'),
  syntaxPunctuation: rgb('#A3959E'),
  syntaxConstant: rgb('#A84472'),
  professionalBlue: rgb('#CE5A80'),
  chromeYellow: rgb('#C99A3F'),
  inputBackground: rgb('#FBF3F0'),
  userMessageBackground: '',
  userMessageBackgroundHover: rgb('#F0DCE6'),
  messageActionsBackground: rgb('#F3E4EB'),
  selectionBg: rgb('#F3D7E0'),
  bashMessageBackgroundColor: rgb('#F5EAE0'),
  memoryBackgroundColor: rgb('#F3E4EB'),
  rate_limit_fill: rgb('#D988A9'),
  rate_limit_empty: rgb('#E8DAD2'),
  fastMode: rgb('#D98E4A'),
  fastModeShimmer: rgb('#E2A465'),
  userPromptLabel: rgb('#A67600'),
  subagentBullet: rgb('#C05C7E'),
  subagentDescription: rgb('#3D2B33'),
  subagentModel: rgb('#9A8790'),
  subagentElapsed: rgb('#9A8790'),
  subagentToolName: rgb('#D5517F'),
  subagentStatusRunning: rgb('#D5517F'),
  subagentStatusCompleted: rgb('#3E9468'),
  subagentStatusFailed: rgb('#C24D5C'),
  // night 预设的色阶，仅将浅色尖端后退一步：night 的
  // #F7B7CC 与 #E8E8E8 空闲填充的对比度为 1.36:1，day 尖端 #EE8FB0
  // 为 1.86:1。波峰也不能跟随 night 的——#F27BA6 为 2.14:1
  // 在此调色板的 blush 上，因此波浪加深的原因与
  // 内置浅色配对也是如此。`ignitionDim` 是 wave 的近白色
  // 依附于其上，呼应 mist 浅色预设的 #F0F0F2。
  ...PINK_BAR_RAMP,
  contextBarTools: rgb('#EE8FB0'),
  ignition: rgb('#B03A63'),
  ignitionDim: rgb('#FFE3EC'),
  cursor: '',
};

/**
 * 16 种标准 ANSI 颜色下的 Sakura Pink，适用于不支持 truecolor 的终端。
 * 品红承载品牌色，与 truecolor 变体一致。角色 base：
 * 有意选用 `dark-ansi`：16 色空间没有粉色槽位，因此
 * 83 个键中有 58 个使用 base 自身的值，只有此处列出的键会变化。
 * `cursor` 与其他内置主题一样保持为空（反色视频光标）。
 */
/**
 * MOSS 品牌主题：深空任务控制台。
 *
 * 由雾蓝深色档派生，覆盖品牌、中性色、语义状态、卡片面板与上下文条等
 * 关键槽位：冷白正文 + 深空蓝层级 + 红瞳点睛，控制台结构由冷蓝承担，
 * 语义状态仍沿用成功/警告/错误色系。其余槽位继承深色档。
 */
const mossNightTheme: Theme = {
  ...darkTheme,
  accent: rgb('#5B8CFF'),
  accentShimmer: rgb('#A9C4FF'),
  activity: rgb('#5B8CFF'),
  activityShimmer: rgb('#A9C4FF'),
  permission: rgb('#7FAEFF'),
  permissionShimmer: rgb('#C2D6FF'),
  ide: rgb('#5B8CFF'),
  professionalBlue: rgb('#5B8CFF'),
  suggestion: rgb('#8FB4FF'),
  remember: rgb('#A9C4FF'),
  promptBorder: rgb('#2D3E63'),
  promptBorderShimmer: rgb('#5B8CFF'),
  bashBorder: rgb('#F06A6A'),
  text: rgb('#DCE7F7'),
  inverseText: rgb('#0B1220'),
  inactive: rgb('#8FA2C0'),
  inactiveShimmer: rgb('#B8C8E4'),
  subtle: rgb('#5A6D8C'),
  success: rgb('#63C99A'),
  error: rgb('#F06A78'),
  warning: rgb('#E8B567'),
  warningShimmer: rgb('#F4CC8C'),
  merged: rgb('#9E8CF0'),
  autoAccept: rgb('#9E8CF0'),
  toolCardBackground: rgb('#101B2E'),
  toolCardBackgroundDim: rgb('#0B1424'),
  selectionBg: rgb('#223A63'),
  userMessageBackgroundHover: rgb('#2B4A82'),
  messageActionsBackground: rgb('#16243C'),
  memoryBackgroundColor: rgb('#16243C'),
  bashMessageBackgroundColor: rgb('#101B2E'),
  inputBackground: rgb('#0A1322'),
  background: rgb('#3D6DE6'),
  toolNameMutate: rgb('#E0A84F'),
  toolNameExec: rgb('#5CC8C4'),
  toolDotExec: rgb('#63C99A'),
  toolDotRead: rgb('#6FC3DB'),
  toolDotWrite: rgb('#B09CF4'),
  toolDotWeb: rgb('#6B9BFF'),
  toolDotTask: rgb('#E58FB4'),
  contextBarSystem: rgb('#1A2B55'),
  contextBarPrompt: rgb('#244074'),
  contextBarAssistant: rgb('#2E5BB8'),
  contextBarThinking: rgb('#4C7DFF'),
  contextBarTools: rgb('#8FB4FF'),
  ignition: rgb('#9CC2FF'),
  ignitionDim: rgb('#17213A'),
};

/** MOSS 品牌浅色档：同一套冷色身份，明度反转（冷白纸底）。 */
const mossDayTheme: Theme = {
  ...lightTheme,
  accent: rgb('#2456C6'),
  accentShimmer: rgb('#3E6FE0'),
  activity: rgb('#2456C6'),
  activityShimmer: rgb('#3E6FE0'),
  permission: rgb('#2456C6'),
  permissionShimmer: rgb('#5C86E8'),
  ide: rgb('#2456C6'),
  professionalBlue: rgb('#2456C6'),
  suggestion: rgb('#2456C6'),
  remember: rgb('#1B3F97'),
  promptBorder: rgb('#AEBEDC'),
  promptBorderShimmer: rgb('#2456C6'),
  bashBorder: rgb('#C7352C'),
  text: rgb('#13213B'),
  inverseText: rgb('#FFFFFF'),
  inactive: rgb('#5E6F8D'),
  inactiveShimmer: rgb('#435774'),
  subtle: rgb('#8A9AB6'),
  success: rgb('#1F7A55'),
  error: rgb('#C23A46'),
  warning: rgb('#9A6410'),
  warningShimmer: rgb('#B47A1C'),
  merged: rgb('#7A5CA8'),
  autoAccept: rgb('#7A5CA8'),
  toolCardBackground: rgb('#F4F8FF'),
  toolCardBackgroundDim: rgb('#EAF1FC'),
  selectionBg: rgb('#D6E2FB'),
  userMessageBackgroundHover: rgb('#D2E0FA'),
  messageActionsBackground: rgb('#E1EAF7'),
  memoryBackgroundColor: rgb('#E1EAF7'),
  bashMessageBackgroundColor: rgb('#E4EDFA'),
  inputBackground: rgb('#F6F9FF'),
  background: rgb('#2456C6'),
  toolNameMutate: rgb('#8A6400'),
  toolNameExec: rgb('#0E7480'),
  toolDotExec: rgb('#1F7A55'),
  toolDotRead: rgb('#256D82'),
  toolDotWrite: rgb('#5B43A8'),
  toolDotWeb: rgb('#2456C6'),
  toolDotTask: rgb('#A83F60'),
  contextBarSystem: rgb('#D4E0F7'),
  contextBarPrompt: rgb('#B7CBEF'),
  contextBarAssistant: rgb('#89A8E6'),
  contextBarThinking: rgb('#4C7DFF'),
  contextBarTools: rgb('#2456C6'),
  ignition: rgb('#1E5FEB'),
  ignitionDim: rgb('#EDF2FC'),
};

const pinkAnsiTheme: Theme = {
  ...darkAnsiTheme,
  // 品牌、焦点与活动：品红对替换基底的蓝对。
  accent: 'ansi:magentaBright',
  accentShimmer: 'ansi:magentaBright',
  activity: 'ansi:magentaBright',
  activityShimmer: 'ansi:magentaBright',
  permission: 'ansi:magentaBright',
  permissionShimmer: 'ansi:magentaBright',
  ide: 'ansi:magenta',
  suggestion: 'ansi:magentaBright',
  remember: 'ansi:magentaBright',
  background: 'ansi:magentaBright',
  toolDotWeb: 'ansi:magenta',
  syntaxKeyword: 'ansi:magentaBright',
  // 真正的覆盖而非遗留：base 的 `syntaxType` 也是洋红
  // （如此处的 `syntaxKeyword`），因此删除这一行会使两者冲突。
  syntaxType: 'ansi:blueBright',
  professionalBlue: 'ansi:magentaBright',
  // 带色调的表面。
  userMessageBackgroundHover: 'ansi:magenta',
  selectionBg: 'ansi:magenta',
  rate_limit_fill: 'ansi:magentaBright',
  subagentStatusRunning: 'ansi:magentaBright',
  // 16 色条形阶梯：底色的暗锚点、两个品红色
  // 携带 sakura 品牌，然后 white/whiteBright 作为浅色尖端（
  // 16 色空间没有更浅的粉色）。ignition wave 按列绘制
  // 在 truecolor 中的列，因此其对保持 hex——那里的 `ansi:*` 值会回退
  // 回退到蓝色对而不是渲染——并且其波峰匹配
  // 真彩夜间预设，而非霓虹色 #FF2D6F。
  contextBarPrompt: 'ansi:magenta',
  contextBarAssistant: 'ansi:magentaBright',
  contextBarThinking: 'ansi:white',
  contextBarTools: 'ansi:whiteBright',
  ignition: rgb('#F27BA6'),
  ignitionDim: rgb('#241A20'),
};

interface NormalizedThemeCacheEntry {
  readonly signature: string;
  readonly palette: Theme;
}

const normalizedThemeCache = new WeakMap<object, NormalizedThemeCacheEntry>();

/** 包含每个自有值，使可变的旧版解析器无法提供过期数据。 */
function themeObjectSignature(raw: Record<string, unknown>): string {
  return Object.keys(raw)
    .sort()
    .map((key) => `${key.length}:${key}=${typeof raw[key]}:${String(raw[key])}`)
    .join('|');
}

/**
 * 规范化旧解析器或插件返回的调色板。解析器是
 * 进程本地扩展点，因此已加载的插件在本包升级后仍可能
 * 返回语义化之前的键。两种形式同时存在时规范
 * 键优先；别名会从解析后的调色板中移除，
 * 使每个消费者看到一种稳定的 Theme 形状。
 */
export function normalizeThemePalette(value: unknown): Theme | undefined {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  const hasDeprecatedKey = (Object.keys(DEPRECATED_THEME_KEY_ALIASES) as DeprecatedThemeKey[]).some(
    (key) => Object.prototype.hasOwnProperty.call(raw, key),
  );
  if (!hasDeprecatedKey && !Object.keys(raw).some(isRetiredThemeKey)) return value as Theme;
  const signature = themeObjectSignature(raw);
  const cached = normalizedThemeCache.get(raw);
  if (cached?.signature === signature) return cached.palette;
  const normalized = { ...raw };
  for (const key of RETIRED_THEME_KEYS) delete normalized[key];
  for (const [deprecated, canonical] of Object.entries(DEPRECATED_THEME_KEY_ALIASES) as [
    DeprecatedThemeKey,
    keyof Theme,
  ][]) {
    if (normalized[canonical] === undefined && typeof normalized[deprecated] === 'string') {
      normalized[canonical] = normalized[deprecated];
    }
    delete normalized[deprecated];
  }
  const palette = Object.freeze(normalized as Theme);
  normalizedThemeCache.set(raw, { signature, palette });
  return palette;
}

/**
 * 将主题名称解析为具体的调色板。
 * @param themeName - 要解析的主题（内置、`auto` 或用户主题名）。
 * @returns 匹配的调色板；`auto` 解析为检测到的基准主题（light/dark），
 *   未知名称回退到 `dark`。
 */
export function getTheme(themeName: ThemeName): Theme {
  switch (themeName) {
    case 'light':
      return lightTheme;
    // `dark` 是显式分支（不是默认）：内置基础必须
    // 解析而不触碰自定义主题解析器——parseCustomTheme
    // 在解析器仍可能建立索引时调用 getTheme(base)，而一个
    // 那里的解析器往返会递归地重新进入主题文件解析。
    case 'dark':
      return darkTheme;
    case 'dark-ansi':
      return darkAnsiTheme;
    // 内置底色必须在不触碰自定义主题解析器的情况下解析
    // （理由与上方的 `dark` 相同）；sakura 系列和品牌配对
    // 遵循相同规则。
    case 'moss-night':
      return mossNightTheme;
    case 'moss-day':
      return mossDayTheme;
    case 'pink-night':
      return pinkNightTheme;
    case 'pink-ansi':
      return pinkAnsiTheme;
    case 'pink-day':
      return pinkDayTheme;
    case AUTO_THEME_NAME:
      return autoBase === 'light' ? lightTheme : darkTheme;
    default: {
      // 静态文件主题优先于运行时贡献。一个
      // 返回 undefined 的解析器会拒绝该名称，并让下一个
      // 层尝试；两层仍回退到下方的暗色恒等。
      const custom = customThemeResolver?.(themeName);
      if (custom !== undefined) return normalizeThemePalette(custom) ?? darkTheme;
      const runtime = runtimeThemeResolver?.(themeName);
      return normalizeThemePalette(runtime) ?? darkTheme;
    }
  }
}

/** 完全构建调色板的解析器。undefined 表示“不是我的”。 */
type ThemeResolver = (name: string) => Theme | undefined;

/**
 * 将用户主题名称映射为完整构建调色板的解析器（参见
 * customTheme.ts）。由 ThemeProvider 在启动时接线，使非 React 渲染
 * （markdown 行内代码）通过 getActiveTheme() 解析用户主题。
 */
let customThemeResolver: ThemeResolver | undefined;

/** 运行时解析器注册，最新宿主优先；清理移除一个 token。 */
interface RuntimeResolverRegistration {
  readonly token: object;
  readonly resolver: ThemeResolver;
}

let runtimeThemeResolver: ThemeResolver | undefined;

/**
 * 活动主题解析后的调色板是否在浅色背景上渲染。内置主题基于解析后调色板的身份判断
 * （auto 解析到共享的浅色/深色实例，因此这覆盖了按主题名称比较会漏掉的
 * 浅色终端下的 auto），自定义与运行时主题则基于 ink-text 的亮度判断
 * （浅色调色板搭配深色墨色）。调色板的 `background` 字段是徽章填充色，
 * 不是终端背景——绝不能作为亮度信号。配色对变体（effort ignition 色调）使用此判断。
 */
export function isLightThemeActive(themeName: ThemeName): boolean {
  const theme = getTheme(themeName);
  // 内置主题按调色板身份判断，绝不按亮度。ANSI 调色板
  // 完全没有可解析的墨色，且未来的 truecolor 调整不得静默
  // 翻转整个色系的对比方向。
  if (
    theme === mossDayTheme ||
    theme === lightTheme ||
    theme === pinkDayTheme
  )
    return true;
  if (
    theme === mossNightTheme ||
    theme === darkTheme ||
    theme === darkAnsiTheme ||
    theme === pinkNightTheme ||
    theme === pinkAnsiTheme
  )
    return false;
  // 自定义或运行时主题：按文本墨色亮度判定——浅底配深墨（ink）、深底配亮墨。
  // 调色板的 background 字段是徽标填充色而非终端背景，不能作判据。墨色走
  // `parseFixedColor`：校验器放行的写法（hex、带空白的 `rgb()`）都判得出来，只认紧凑
  // `rgb()` 会把 hex 墨的浅色主题按深色算；`ansi:*` 没有绝对通道值，维持按深色算。
  const ink = parseFixedColor(theme.text);
  if (ink === undefined) return false;
  return 0.299 * ink[0] + 0.587 * ink[1] + 0.114 * ink[2] < 140;
}

/**
 * 实心光标块的字形颜色：选择调色板墨水色（`text` 或
 * `inverseText`）中与声明的 `cursor` 填充对比度更好的那个。
 * 内置主题不声明填充，因此它们全都返回 `inverseText` 并
 * 保持反显光标；而绘制浅色块的用户或插件主题
 * （此时近白的反显墨水对比度为 2.50:1，而墨水文本为
 * 4.82:1）则会得到可读的墨水色。解析器无法读取的填充或墨水
 * （任何 `ansi:*` 调色板）也保持 `inverseText`：这正是
 * 光标键出现之前所有调色板的行为。
 */
export function cursorGlyphColor(theme: Theme): 'text' | 'inverseText' {
  const fill = parseFixedColor(theme.cursor);
  const ink = parseFixedColor(theme.text);
  const inverse = parseFixedColor(theme.inverseText);
  if (fill === undefined || ink === undefined || inverse === undefined) return 'inverseText';
  return contrastRatio(fill, ink) > contrastRatio(fill, inverse) ? 'text' : 'inverseText';
}

/**
 * 固定通道颜色的 sRGB 通道值（`#rgb`、`#rrggbb`、`#rrggbbaa`、
 * `rgb()`）；对于 16 色的 `ansi:*` 形式则返回 undefined——这里
 * 不携带通道值，其消费者会回退而不是猜测。旧版运行时解析器
 * 返回的调色板也可能完全省略该键，因此 undefined 是
 * 正常输入，不是编程错误。
 *
 * 接受 `#rrggbbaa` 是因为校验器接受它，而渲染器
 * （chalk）会丢弃 alpha 字节：可见通道就是前六位十六进制数字。
 * 只读取三位/六位十六进制曾使 `#000000` 和 `#000000ff`——
 * 屏幕上相同的背景——走相反的对比度分支。
 */
function parseFixedColor(color: string | undefined): readonly [number, number, number] | undefined {
  if (typeof color !== 'string') return undefined;
  const trimmed = color.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6}|[0-9a-f]{8})$/i.exec(trimmed);
  if (hex !== null) {
    const digits =
      hex[1]!.length === 3 ? [...hex[1]!].map((digit) => digit + digit).join('') : hex[1]!;
    // 切片停在六位数字，因此此处的尾随 alpha 字节被忽略
    // 正如 SGR 发射器忽略它一样。
    return [
      parseInt(digits.slice(0, 2), 16),
      parseInt(digits.slice(2, 4), 16),
      parseInt(digits.slice(4, 6), 16),
    ];
  }
  const form = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/i.exec(trimmed);
  if (form === null) return undefined;
  return [Number(form[1]), Number(form[2]), Number(form[3])];
}

/** 两个 sRGB 颜色之间的 WCAG 对比度，用于选择填充上的字形颜色。 */
function contrastRatio(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
): number {
  const channel = (value: number): number => {
    const c = value / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  const luminance = (color: readonly [number, number, number]): number =>
    0.2126 * channel(color[0]) + 0.7152 * channel(color[1]) + 0.0722 * channel(color[2]);
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
  return (hi + 0.05) / (lo + 0.05);
}

/**
 * 注册自定义主题解析器。由 ThemeProvider 调用一次；解析器对未知名称
 * 必须返回 `undefined`，以便 getTheme 回退到 `dark`。
 * @param resolver - 将用户主题名解析为构建好的调色板。
 */
export function registerCustomThemeResolver(resolver: ThemeResolver): void {
  customThemeResolver = resolver;
}

/**
 * 名称是否可通过内置主题、静态自定义解析器或
 * 可选运行时解析器解析。此处有意与
 * customTheme.isThemeAvailable() 保持分离，后者的契约仅限静态文件。
 */
export function isThemeAvailable(themeName: ThemeName): boolean {
  if (themeName === AUTO_THEME_NAME || isBuiltInThemeName(themeName)) return true;
  try {
    return (
      customThemeResolver?.(themeName) !== undefined ||
      runtimeThemeResolver?.(themeName) !== undefined
    );
  } catch {
    return false;
  }
}

/**
 * 启动时选择的主题，在模块级保留镜像，使非 React 渲染
 * （terminal-utils/markdown.ts 中的 markdown 行内代码）无需 context 即可解析调色板颜色。
 * ThemeProvider 在检测确定后设置一次。
 */
let activeThemeName: ThemeName = 'dark';

/**
 * 设置模块级活动主题；ThemeProvider 在背景检测落定后
 * 调用一次，并在每次运行时主题切换时调用。
 * @param name - 要激活的主题。
 */
export function setActiveThemeName(name: ThemeName): void {
  activeThemeName = name;
}

/**
 * 为非 React 渲染解析当前活动主题。
 * @returns 模块级活动主题的调色板。
 */
/** 模块级当前主题的名称（setActiveThemeName 的镜像）。 */
export function getActiveThemeName(): ThemeName {
  return activeThemeName;
}

export function getActiveTheme(): Theme {
  return getTheme(activeThemeName);
}
