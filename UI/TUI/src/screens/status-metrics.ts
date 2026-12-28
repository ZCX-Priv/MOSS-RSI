// UI/TUI/src/screens/status-metrics.ts
/**
 * 状态栏指标渲染器：
 *  - 分段上下文进度条（按内容类型使用莫兰迪粉彩
 *    分段，空白区域与用量读数右对齐，
 *    采用最大余数法分配列宽）。
 *  - 流式 TPS 仪表：流式传输时显示实时 1/8 单元仪表，每轮完成后显示
 *    最小-最大归一化迷你折线图；颜色为绿色 ≥ 50 tps、
 *    黄色 ≥ 20、低于则红色。
 */
import { t } from '../i18n';
import { colorize } from '../ink/colorize';
import { stringWidth } from '../ink/string-width';
import type { Color } from '../ink/styles';
import type { Theme } from '../theme';
import { resolveContextOccupancy } from '../view/context-occupancy';
import type { ContextBreakdown, ContextOccupancy } from '../view/contracts/channel-view';

/**
 * 屏幕渲染所用的占用读数。
 *
 * 通道会发布 `contextOccupancy`（见
 * `view/context-occupancy.ts`）；本函数为不携带该成员的端口
 * 解析同一读数——包括 verify/repro 测试框架交给真实屏幕的
 * 部分通道字面量，以及针对旧端口构建的第三方场景。
 * 通道本身始终发布它，因此生产渲染只有一个来源，
 * 且已存在的成员绝不会被质疑。
 * @param channel - 通道表面（或其部分）。
 * @returns 用于页脚/进度条/警告的占用；未知时为 `undefined`。
 */
export function channelContextOccupancy(channel: {
  readonly contextOccupancy?: ContextOccupancy | undefined;
  readonly lastUsage?: { input: number; cacheRead: number; cacheWrite: number } | undefined;
  readonly contextWindow: number | undefined;
}): ContextOccupancy | undefined {
  if (channel.contextOccupancy !== undefined) return channel.contextOccupancy;
  // 与通道自身访问器使用的公式相同；没有投影值可以
  // 在此被遮蔽，因为此分支仅在端口没有时运行。
  return resolveContextOccupancy(undefined, channel.lastUsage, channel.contextWindow);
}

/** 上下文条分段，按条中顺序排列——填充每一段的主题键、
 *  其标签对，以及调色板缺少该键时的回退填充色
 *  （主题化之前的 MOSS 蓝色系，对深色主题友好：深海军蓝 → 品牌
 *  蓝，中性灰的可用段）。
 *
 *  条内已使用的段不绘制任何文本：填充色就是全部
 *  信号（社区反馈——旧的 `s`/`p`/`t` 字母在
 *  一行本就装饰性的内容上读起来像噪音）。因此 `labels` 仅用于悬停
 *  分解：索引 0 是可读名称，索引 1 是窄终端下
 *  补充行回退使用的短形式。导出供可悬停的 JSX 条
 *  （ContextBarView）使用，它会重新推导出与本模块 ANSI 路径
 *  渲染相同的列划分。 */
export const USED_SEGMENTS = [
  { key: 'system', themeKey: 'contextBarSystem', fallback: '#22305F', labels: ['system', 'sys'] }, // 深藏青色
  { key: 'prompt', themeKey: 'contextBarPrompt', fallback: '#2B3D78', labels: ['prompt', 'pr'] }, // 藏青色
  {
    key: 'assistant',
    themeKey: 'contextBarAssistant',
    fallback: '#344A92',
    labels: ['assistant', 'ast'],
  }, // 靛蓝
  {
    key: 'thinking',
    themeKey: 'contextBarThinking',
    fallback: '#4D6BFE',
    labels: ['thinking', 'th'],
  }, // MOSS 品牌蓝
  { key: 'tools', themeKey: 'contextBarTools', fallback: '#5A7CFF', labels: ['tools', 'tl'] }, // lighter blue
] as const;

/** 渲染期取一个已用分段的填充色（品牌档渲染时读取，见 `branding.ts`）：品牌在
 *  档时品牌表优先——那是「切后端整屏换色」的语义，与当前主题声明了什么无关；
 *  其余情形原样返回入参（主题声明的键或固定 ramp）。 */
export function usedSegmentColor(segment: { key: string; color: Color }): Color {
  // MOSS 只有一个品牌档：分段颜色直接取主题声明。
  return segment.color;
}

/** The five used-segment fills a palette declares, in bar order. A palette
 *  predating the keys (community themes) keeps the fixed ramp above, so both
 *  the JSX bar and its hover legend stay renderable without the theme.
 *
 *  纯粹的调色板投影：只回答「这个调色板声明了什么」。品牌覆盖在渲染点叠加
 *  （`usedSegmentColor`），两套机制因此不会互相顶掉。 */
export function contextBarSegmentColors(theme?: Theme): readonly Color[] {
  return USED_SEGMENTS.map((segment) => (theme?.[segment.themeKey] ?? segment.fallback) as Color);
}

/** 后端报告占用率但无组成时的单个已用块。 */
export function contextBarUsedColor(colors?: readonly Color[]): Color {
  const segment = USED_SEGMENTS[2];
  return usedSegmentColor({ key: segment.key, color: colors?.[2] ?? segment.fallback });
}

/** 按上下文内容类型划分的本地 token 估算（system、prompt、assistant、thinking、tools）。 */
export type ContextSegments = Record<(typeof USED_SEGMENTS)[number]['key'], number>;

/** 空闲段颜色：浅灰填充、深灰读数。导出以便
 *  JSX 条（ContextBarView）和悬停 chip 绘制与
 *  ANSI 路径相同的空闲色，而不是重新声明十六进制值。 */
export const FREE_SEGMENT_FILL = '#E8E8E8';
export const FREE_SEGMENT_TEXT = '#4A4A4A';

const ANSI_RE = /\x1b\[[0-9;]*m/g;
const stripAnsi = (text: string): string => text.replace(ANSI_RE, '');
const plainWidth = (text: string): number => Array.from(stripAnsi(text)).length;

function ansiColor(mode: 38 | 48, hex: string, text: string): string {
  return colorize(text, hex, mode === 38 ? 'foreground' : 'background');
}

const background = (hex: string, text: string): string => ansiColor(48, hex, text);

/** 紧凑 token 计数：`988`、`3.4k`、`12k`、`1.0M`。
 * @param count - 原始 token 计数；负值钳制为零。
 * @returns 紧凑计数后的字符串。
 */
function formatTokens(count: number): string {
  const value = Math.max(0, Math.round(count));
  if (value < 1000) return String(value);
  if (value < 10000) return `${(value / 1000).toFixed(1)}k`;
  if (value < 1000000) return `${Math.round(value / 1000)}k`;
  if (value < 10000000) return `${(value / 1000000).toFixed(1)}M`;
  return `${Math.round(value / 1000000)}M`;
}

/** 上下文压力阈值，供进度条读数的着色、ctx
 *  字段的悬停仪表以及 contextPressurePct 的琥珀/红页脚约定共享
 *  （琥珀 ≥ 80%，红 ≥ 95%）。 */
const PRESSURE_WARN = 80;
const PRESSURE_DANGER = 95;

/** 上下文占用率所处的压力等级：上下文宽裕时为 undefined，
 *  之后为共享的 `warning` / `error` 主题色。
 * @param pct - 上下文占用百分比（0–100+）。
 * @returns 主题颜色键；低于琥珀色阈值时为 undefined。
 */
export function contextPressureStep(pct: number): 'warning' | 'error' | undefined {
  if (pct >= PRESSURE_DANGER) return 'error';
  if (pct >= PRESSURE_WARN) return 'warning';
  return undefined;
}

// --- 上下文条 ---

/**
 * 条形图右对齐的用量读数，最长形式优先：token 计数和
 * 百分比（`13k/64k 19.5%`），一旦空闲段太窄
 * 无法容纳计数，则只显示百分比。
 * @param usedTokens - 使用中的上下文 token 总数。
 * @param contextWindow - 以 token 计的上下文窗口大小。
 * @returns 读数阶梯，最宽选项优先。
 */
export function contextBarReadout(usedTokens: number, contextWindow: number): readonly string[] {
  const percent = `${((usedTokens / contextWindow) * 100).toFixed(1)}%`;
  return [`${formatTokens(usedTokens)}/${formatTokens(contextWindow)} ${percent}`, percent];
}

// --- 上下文条 ---

/**
 * 以空白填充到 `width` 个单元格，并右对齐第一个
 * 能放下的读数选项。由 ANSI 字符串路径（renderContextBar）和可悬停的
 * JSX 条（ContextBarView）共享，使两者渲染出完全相同的读数。
 */
export function rightAlignBarText(options: readonly string[], width: number): string {
  if (width <= 0) return '';
  const content = Array.from({ length: width }, () => ' ');
  for (const option of options) {
    const start = width - plainWidth(option);
    if (start < 0) continue;
    for (const [offset, char] of Array.from(option).entries()) {
      content[start + offset] = char;
    }
    break;
  }
  return content.join('');
}

/**
 * 五个填充段的权重，按条形顺序——条形据此绘制的组成：计量器的
 * `contextBreakdown` 与其未细分部分仍有用的估算合并。
 *
 * MOSS 的计量器为其能看到的组成计价（`contextBreakdown`：系统提示词、最新
 * 请求信封的工具 schema，以及其他所有可见表面节点，包括注入的上下文）。
 * 本应用自己的 `segments` 估算对计量器未细分的部分仍有用：消息侧，只有
 * 转录能区分人类提示词与助手文本、推理和工具结果。因此合并方式为：
 *
 *  - `system` ← 计量器的 `systemTokens`；
 *  - `tools` ← 计量器的 `toolsTokens`（工具 schema，任何转录估算都看不到）
 *    加上本应用的工具结果估算；
 *  - `prompt`/`assistant`/`thinking` ← 计量器的 `messageTokens` 按估算报告
 *    的比例分配。
 *
 * 一套权重供给该组成的所有读取者：条形自身的列拆分（`contextBarColumns`，
 * 可悬停的孪生组件也会调用它）和悬停图例（`contextBarBreakdown`），使指针
 * 下的数字描述其上方对应的填充段。
 *
 * 没有计量器值时这就是仅凭估算——原有行为——而无论怎样，条形都跨越占用率
 * 所决定的跨度，因为权重只划分占用率已经固定的跨度。
 * @param segments - 每种内容类型已使用的 token（本应用的估算）。
 * @param breakdown - 计量器的组成（当 MOSS 后端发布时）。
 * @returns 每个已使用填充段一个权重，按条形顺序。
 */
export function barSegments(
  segments: ContextSegments,
  breakdown: ContextBreakdown | undefined,
): ContextSegments {
  if (breakdown === undefined) return segments;
  const promptEst = Math.max(0, segments.prompt ?? 0);
  const assistantEst = Math.max(0, segments.assistant ?? 0);
  const thinkingEst = Math.max(0, segments.thinking ?? 0);
  const toolsEst = Math.max(0, segments.tools ?? 0);
  const estimatedMessages = promptEst + assistantEst + thinkingEst + toolsEst;
  // 没有可共享它的估算（部分通道字面量，或首帧之前的
  // 回放折叠时）：消息侧保持未归属，而不是虚构归属。
  const scale =
    estimatedMessages > 0 ? Math.max(0, breakdown.messageTokens) / estimatedMessages : 0;
  return {
    system: Math.max(0, breakdown.systemTokens),
    prompt: promptEst * scale,
    assistant: assistantEst * scale,
    thinking: thinkingEst * scale,
    tools: Math.max(0, breakdown.toolsTokens) + toolsEst * scale,
  };
}

/**
 * 将构成权重归因到唯一的权威 token 总量上：
 * 最大余数法，整数之和恰好等于该总量，这样悬停图例中的
 * 数字相加就等于旁边显示的读数，而不是报告另一个
 * 无关的总量。
 *
 * 全零权重——完全未知构成——不做任何归因：进度条
 * 将其测量跨度绘制为一个 `unclassified` 块，因此图例将该块
 * 命名为测得的 `used`，而不是凭空造出五个相等的切片。
 * @param weights - 构成权重，每个已用填充段一个。
 * @param total - 要归因的 token 数（占用的分子）。
 * @returns 总和为 `total` 的整数权重（total 非正时全为零）。
 */
export function attributeBarTokens(weights: ContextSegments, total: number): ContextSegments {
  const budget = Math.max(0, Math.round(total));
  const values = USED_SEGMENTS.map((segment) => Math.max(0, weights[segment.key] ?? 0));
  const attributed =
    values.reduce((sum, value) => sum + value, 0) <= 0
      ? values.map(() => 0)
      : allocateProportionally(values, budget);
  return Object.fromEntries(
    USED_SEGMENTS.map((segment, index) => [segment.key, attributed[index] ?? 0]),
  ) as ContextSegments;
}

/** 上下文条悬停明细的一项：填充色、放在色块旁的
 *  名称，以及已并入 `label` 的 token 数
 *  （`system 1.2k`）。 */
type ContextBarBreakdownEntry = {
  /** `system` … `tools`，或 `free`。 */
  key: string;
  /** 芯片标签，例如 `thinking 5.0k`。 */
  label: string;
  /** 分段的填充色——悬停芯片用它绘制，这正是
   *  将每个数字关联回条形切片的方式。 */
  color: Color;
};

/** 明细条目之间的分隔符，由下方的宽度阶梯选择。 */
type ContextBarBreakdown = {
  readonly entries: readonly ContextBarBreakdownEntry[];
  readonly separator: string;
};

/**
 * 上下文条的悬停明细——条本身不再携带的图例。本地内容估算在前，
 * 实测空闲空间在后。当组合信息不可用时，用一个实测的已用条目替代各项估算。
 *
 * `columns` 选择标签形式：行宽足够时使用可读名称与 ` · ` 分隔符，
 * 然后是短形式，最后是裸空格分隔符（颜色 chip 已经分隔了各条目）。
 * 调用方将每个条目渲染为 `chip + space + label`，适配测试测量的正是这个。
 *
 * @param segments - 各内容类型的本地 token 估算。
 * @param usedTokens - 已用 token 总数；余量即空闲条目。
 * @param contextWindow - 以 token 计的上下文窗口大小。
 * @param columns - 终端宽度；此处已减去页脚自身的内边距。
 * @param colors - 条的填充：`used`（按条顺序，来自调色板）以及空闲段的
 *   填充。缺失字段回退到固定渐变/灰色。
 * @returns 明细条目以及用于连接它们的分隔符。
 */
export function contextBarBreakdown(
  segments: ContextSegments,
  usedTokens: number,
  contextWindow: number,
  columns: number,
  colors?: { used?: readonly Color[]; freeFill?: Color },
): ContextBarBreakdown {
  if (contextWindow <= 0) return { entries: [], separator: ' | ' };
  const freeTokens = Math.max(0, contextWindow - usedTokens);
  const raw: { key: string; tokens: number; color: Color; labels: readonly string[] }[] = [];
  for (const [index, segment] of USED_SEGMENTS.entries()) {
    const tokens = segments[segment.key];
    if (tokens > 0 && usedTokens > 0) {
      raw.push({
        key: segment.key,
        tokens,
        // 调用点解析出的调色板声明值优先；没有声明才回落到品牌表 / 固定 ramp。
        color: usedSegmentColor({
          key: segment.key,
          color: (colors?.used?.[index] ?? segment.fallback) as Color,
        }),
        labels: segment.labels,
      });
    }
  }
  if (raw.length === 0 && usedTokens > 0) {
    raw.push({
      key: 'used',
      tokens: usedTokens,
      color: contextBarUsedColor(colors?.used),
      labels: [t('context-bar-used')],
    });
  }
  if (freeTokens > 0) {
    raw.push({
      key: 'free',
      tokens: freeTokens,
      color: colors?.freeFill ?? FREE_SEGMENT_FILL,
      labels: ['free'],
    });
  }
  if (raw.length === 0) return { entries: [], separator: ' | ' };
  // 页脚内边距（每侧 1 格）加上轨迹 wake 的余量，
  // 共享此行：明细多出一个单元格就会截断其尾部。
  const budget = columns - 6;
  // 最宽形式优先；没有适合的时最后一档胜出（该行随后
  // 像其他悬停详情一样截断）。
  const rungs = [
    { separator: ' | ', labelIndex: 0 },
    { separator: ' ', labelIndex: 0 },
    { separator: ' ', labelIndex: 1 },
  ] as const;
  let rung: { separator: string; labelIndex: number } = { separator: ' ', labelIndex: 1 };
  for (const candidate of rungs) {
    rung = candidate;
    const labels = raw.map((entry) => breakdownLabel(entry, candidate.labelIndex));
    // 每个条目一个芯片单元格，在补充行上为每个标签加前缀。
    // 用渲染器自己的辅助函数以终端单元格计量，而非 UTF-16
    // 单位：` · ` 分隔符属于东亚歧义宽度，且标签集是
    // 之后可以随意增加非 ASCII 名称。
    const rendered =
      labels.reduce((sum, label) => sum + stringWidth(label), 0) +
      labels.length +
      stringWidth(candidate.separator) * (labels.length - 1);
    if (rendered <= budget) break;
  }
  return {
    entries: raw.map((entry) => ({
      key: entry.key,
      color: entry.color,
      label: breakdownLabel(entry, rung.labelIndex),
    })),
    separator: rung.separator,
  };
}

function breakdownLabel(
  entry: { key: string; tokens: number; labels: readonly string[] },
  labelIndex: number,
): string {
  const name = entry.labels[labelIndex] ?? entry.labels[0] ?? entry.key;
  return `${name} ${formatTokens(entry.tokens)}`;
}

/** 最大余数法列分配。 */
function allocateProportionally(values: readonly number[], columns: number): number[] {
  if (columns <= 0) return values.map(() => 0);
  const total = values.reduce((sum, value) => sum + value, 0);
  if (total <= 0) return values.map(() => 0);
  const rawColumns = values.map((value) => (value / total) * columns);
  const allocatedColumns = rawColumns.map(Math.floor);
  let remaining = columns - allocatedColumns.reduce((sum, value) => sum + value, 0);
  const largestRemainders = rawColumns
    .map((value, index) => ({ index, remainder: value - Math.floor(value) }))
    .sort((left, right) => right.remainder - left.remainder);
  for (const slot of largestRemainders) {
    if (remaining <= 0) break;
    allocatedColumns[slot.index] = (allocatedColumns[slot.index] ?? 0) + 1;
    remaining--;
  }
  return allocatedColumns;
}

/** 共享固定的已用列预算，放得下时保持小分段可见。 */
function allocateBarColumns(values: readonly number[], width: number): number[] {
  const visibleUsedSegments = USED_SEGMENTS.map((_, index) => index).filter(
    (index) => (values[index] ?? 0) > 0,
  );
  if (visibleUsedSegments.length === 0 || visibleUsedSegments.length >= width) {
    return allocateProportionally(values, width);
  }
  const minimumColumns = Array.from({ length: values.length }, () => 0);
  for (const index of visibleUsedSegments) {
    minimumColumns[index] = 1;
  }
  const remainingColumns = allocateProportionally(values, width - visibleUsedSegments.length);
  return minimumColumns.map((minimum, index) => minimum + (remainingColumns[index] ?? 0));
}

/** 占用率确定已用/空闲边界；估算只划分已用部分。 */
export function contextBarColumns(
  segments: ContextSegments,
  usedTokens: number,
  contextWindow: number,
  width: number,
): { used: number[]; unclassified: number; free: number } {
  const columns = Math.max(0, Math.floor(width));
  const ratio = contextWindow > 0 ? Math.min(1, Math.max(0, usedTokens / contextWindow)) : 0;
  const usedWidth = Math.round(columns * ratio);
  const used = allocateBarColumns(
    USED_SEGMENTS.map((segment) => segments[segment.key]),
    usedWidth,
  );
  return {
    used,
    unclassified: usedWidth - used.reduce((sum, value) => sum + value, 0),
    free: columns - usedWidth,
  };
}

// --- 迷你上下文栏（页脚 ctx-field 悬停） ---

/** 按压力着色的文本：低于 80% 为绿色，≥ 80 为琥珀色，≥ 95 为红色。
 * @param pct - 上下文占用百分比（0–100+）。
 * @param text - 要着色的文本。
 * @returns 感知能力的着色文本。
 */
function pressureColor(pct: number, text: string): string {
  const key = contextPressureStep(pct) ?? 'success';
  return colorize(text, colorHex(key), 'foreground');
}

/** 用于页脚 ctx 字段悬停时的紧凑 1/8 单元上下文量表：`▕██████▋···▏`，
 *  填充与上下文占用成比例，按琥珀/红色压力阈值着色。与 TPS 量表使用相同的块渐变。
 * @param usedTokens - 正在使用的上下文 token 总数。
 * @param contextWindow - 上下文窗口大小（token）。
 * @param width - 量表宽度（终端列，填充单元，不含括号）。
 * @returns ANSI 量表字符串，窗口非正时为 ''。
 */
export function renderMiniContextBar(
  usedTokens: number,
  contextWindow: number,
  width = 10,
): string {
  if (contextWindow <= 0 || width <= 0) return '';
  const pct = Math.min(100, Math.max(0, (usedTokens / contextWindow) * 100));
  const frac = pct / 100;
  const eighths = Math.round(frac * width * 8);
  const full = Math.floor(eighths / 8);
  const rem = eighths % 8;
  let fill = '█'.repeat(Math.min(full, width));
  if (full < width && rem > 0) {
    fill += HBLOCKS[rem];
  }
  const track = TRACK.repeat(Math.max(0, width - fill.length));
  return `▕${pressureColor(pct, fill)}${`\x1b[2m${track}\x1b[22m`}▏`;
}

// --- TPS 仪表 + 迷你走势图 ---

const BLOCKS = ['▁', '▂', '▃', '▄', '▅', '▆', '▇', '█'];
const HBLOCKS = [' ', '▏', '▎', '▍', '▌', '▋', '▊', '▉'];
const GAUGE_LEN = 11;
const GAUGE_FLOOR = 40;
const TRACK = '|';
const FAST = 50;
const MED = 20;

/** 速度颜色：绿色 ≥ 50，黄色 ≥ 20，低于则红色。
 * @param tps - 每秒 token 数；用于选择颜色阈值。
 * @param text - 要着色的文本。
 * @returns 感知能力的着色文本。
 */
export function speedColor(tps: number, text: string): string {
  const color = tps >= FAST ? 'success' : tps >= MED ? 'warning' : 'error';
  return colorize(text, colorHex(color), 'foreground');
}

function colorHex(key: 'success' | 'warning' | 'error'): string {
  // MOSS 深色主题值（theme.ts），经由共享颜色策略传递。
  const palette: Record<string, string> = {
    success: '#4eba65',
    warning: '#ca8a04',
    error: '#ff6b80',
  };
  return palette[key] ?? '#ffffff';
}

/** 实时 1/8 单元格水平仪表：`▕███████▋···▏`。
 * @param tps - 当前每秒 token 数。
 * @param peak - 缩放峰值；低于 40 的值改为以地板值缩放。
 * @returns ANSI 仪表字符串。
 */
export function renderTpsGauge(tps: number, peak: number): string {
  const scale = Math.max(peak, GAUGE_FLOOR);
  const frac = Math.min(1, Math.max(0, scale > 0 ? tps / scale : 0));
  const eighths = Math.round(frac * GAUGE_LEN * 8);
  const full = Math.floor(eighths / 8);
  const rem = eighths % 8;
  let fill = '█'.repeat(full);
  if (full < GAUGE_LEN && rem > 0) {
    fill += HBLOCKS[rem];
  }
  const track = TRACK.repeat(Math.max(0, GAUGE_LEN - fill.length));
  return `▕${speedColor(tps, fill)}${`\x1b[2m${track}\x1b[22m`}▏`;
}

/** 最小-最大归一化的 12 样本迷你折线：`▁▄▇▅▂▁▇█▅▃▆▇`。
 * @param samples - Turn TPS 样本；仅渲染最后 12 个。
 * @returns ANSI 迷你折线字符串。
 */
export function renderTpsSparkline(samples: readonly { tps: number }[]): string {
  const vals = samples.slice(-12);
  if (vals.length === 0) return '\x1b[2m' + TRACK.repeat(12) + '\x1b[22m';
  let min = Infinity;
  let max = 0;
  for (const { tps } of vals) {
    if (tps < min) min = tps;
    if (tps > max) max = tps;
  }
  const range = max - min;
  return vals
    .map(({ tps }) => {
      const norm =
        range < 1e-6
          ? max > 0
            ? 4
            : 0
          : Math.min(7, Math.max(0, Math.round(((tps - min) / range) * 7)));
      return speedColor(tps, BLOCKS[norm] ?? '▁');
    })
    .join('');
}

/** 滚动统计：60 秒平均、历史均值和 p95。
 * @param samples - 回合 TPS 样本及其毫秒时间戳。
 * @param nowMs - 当前时间（毫秒）；60 秒滚动窗口保留 `nowMs - at <= 60_000` 的样本。
 * @returns 60 秒平均、历史均值和历史 p95（空样本列表时全为零）。
 */
export function tpsStats(
  samples: readonly { tps: number; at: number }[],
  nowMs: number,
): {
  avg: number;
  mean: number;
  p95: number;
} {
  if (samples.length === 0) return { avg: 0, mean: 0, p95: 0 };
  const window = samples.filter((sample) => nowMs - sample.at <= 60_000);
  const avg =
    window.length > 0 ? window.reduce((sum, sample) => sum + sample.tps, 0) / window.length : 0;
  const mean = samples.reduce((sum, sample) => sum + sample.tps, 0) / samples.length;
  const sorted = [...samples].map((sample) => sample.tps).sort((a, b) => a - b);
  const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)] ?? 0;
  return { avg, mean, p95 };
}
