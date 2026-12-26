// UI/TUI/src/components/side-panel/dimensions.ts
/**
 * 侧边栏几何：关于“能否分栏，若能每列多宽”的唯一事实来源。
 * 只有纯函数——验证脚本在边界宽度处直接断言
 * 这些表。
 *
 * 锚点（侧边栏设计文档 §4.2）：
 * - CHAT_MIN_COLUMNS 保证双列转录的栏间距
 *   （ink/timeline-rail.ts 中 RAIL_MIN_TERMINAL_WIDTH = 60）加上工具卡片
 *   缩进仍可读；
 * - PANEL_MIN_COLUMNS 是 Jobs 面板变体保持可辨认的
 *   最窄宽度；
 * - 一切都由这些最小值推导——绝不用硬编码的
 *   'columns < 100' 式阈值。
 *
 * 宽度始终是数值（Math.floor）：ink 会相对包含内边距的父盒
 * 解析 %，因此百分比列会说谎（见
 * PageMargin.tsx 的 content-box 注释）。
 */

const CHAT_MIN_COLUMNS = 64;
const PANEL_MIN_COLUMNS = 28;
const DIVIDER_COLUMNS = 1;

/** 缩放请求的目标（聊天占比）；聊天列不会低于
 *  CHAT_MIN_COLUMNS，因此实际比例通常更大。 */
const ZOOM_TARGET_RATIO = 0.2;

/** 面板聚焦时 +/- 键绑定的键盘调整步长（列）。 */
export const RESIZE_STEP_COLUMNS = 4;

/** 分割仍能让两侧可用的最小内容宽度。 */
export function canSplit(columns: number): boolean {
  return columns >= CHAT_MIN_COLUMNS + PANEL_MIN_COLUMNS + DIVIDER_COLUMNS;
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** 给定内容宽度下可行的聊天占比范围（两端均包含）。 */
function ratioRange(columns: number): { readonly min: number; readonly max: number } {
  if (columns <= 0) return { min: 0, max: 1 };
  return {
    min: Math.min(1, CHAT_MIN_COLUMNS / columns),
    max: Math.max(0, (columns - PANEL_MIN_COLUMNS - DIVIDER_COLUMNS) / columns),
  };
}

/** 将存储的比例限制到当前宽度可行的范围内。 */
function clampRatio(columns: number, ratio: number): number {
  const range = ratioRange(columns);
  return clamp(ratio, Math.min(range.min, range.max), range.max);
}

export interface SidePanelSplit {
  readonly chat: number;
  readonly panel: number;
}

/** 针对内容宽度和聊天占比的分割几何。 */
export function resolveSplit(columns: number, ratio: number): SidePanelSplit {
  const chat = clamp(
    Math.floor(columns * ratio),
    CHAT_MIN_COLUMNS,
    columns - PANEL_MIN_COLUMNS - DIVIDER_COLUMNS,
  );
  return { chat, panel: columns - chat - DIVIDER_COLUMNS };
}

/** 缩放几何：面板接管；聊天至少保留 CHAT_MIN_COLUMNS。 */
function resolveZoom(columns: number): SidePanelSplit {
  return resolveSplit(columns, ZOOM_TARGET_RATIO);
}

interface SidePanelGeometryInput {
  readonly columns: number;
  readonly open: boolean;
  readonly zoom: boolean;
  readonly ratio: number;
}

/**
 * 解析有效布局。null 表示“不分割”（chat 占据
 * 全部内容宽度）；此时调用方的渲染与当前完全一致。
 */
export function resolveSidePanelGeometry(input: SidePanelGeometryInput): SidePanelSplit | null {
  const { columns, open, zoom, ratio } = input;
  if (!open || !canSplit(columns)) return null;
  return zoom ? resolveZoom(columns) : resolveSplit(columns, ratio);
}

/** 键盘调整大小：按 deltaColumns 对应宽度移动聊天占比，
 *  钳制到此终端的可行范围。 */
export function nudgeRatio(columns: number, ratio: number, deltaColumns: number): number {
  if (columns <= 0) return ratio;
  return clampRatio(columns, ratio + deltaColumns / columns);
}
