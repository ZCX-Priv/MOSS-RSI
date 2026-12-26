// UI/TUI/src/ink/render-node-to-output.ts
import indentString from 'indent-string';

import { applyTextStyles } from './colorize';
import type { DOMElement } from './dom';
import { GEOMETRY_TRACE_ENABLED, noteScrollGeometry } from './geometry-trace';
import { getMaxWidth } from './get-max-width';
import type { Rectangle } from './layout/geometry';
import { LayoutDisplay, LayoutEdge, type LayoutNode } from './layout/node';
import { lineWidth } from './line-width-cache';
import type { CachedLayout } from './node-cache';
import { nodeCache, pendingClears, type TextNoSelectRun, textPaintCache } from './node-cache';
import type { Output } from './output';
import type { SoftWrapFlag } from './output';
import { renderBorder } from './render-border';
import { countPaintedFlankColumns, type Screen } from './screen';
import { squashTextNodesToSegments, type StyledSegment } from './squash-text-nodes';
import { stringWidth } from './string-width';
import type { Color, TextDecoration } from './styles';
import { isXtermJs } from './terminal';
import type { TerminalImagePlacement } from './terminal-image';
import { terminalImageSourceFromAttributes } from './terminal-image';
import {
  decoratedWrapBudget,
  deriveHang,
  type HangInfo,
  hangWidthAt,
  rebuildHangPrefix,
  wrapDecoratedLine,
} from './text-decoration';
import { widestLine } from './widest-line';
import { wrapText } from './wrap-text';

// 与 ScrollKeybindingHandler.tsx 中的 detectXtermJsWheel() 一致——曲线
// 与 drain 必须在终端检测上一致。TERM_PROGRAM 检查是同步的
// 回退；isXtermJs() 是权威的 XTVERSION 探测结果。
function isXtermJsHost(): boolean {
  return process.env.TERM_PROGRAM === 'vscode' || isXtermJs();
}

// 每帧暂存：当任何节点的 yoga 位置/尺寸与……不同时设置
// 其缓存值，或某个子节点被移除。由 ink.tsx 读取以决定
// 本帧是否需要全量损伤重锤（PR #20120）。
// 同时适用于 alt-screen 和 main-screen。稳态帧
// （spinner 跳动、时钟跳动、向固定高度框追加文本）不会
// 平移布局 → 收窄损伤边界 → O(变化单元格) 差异，而不是
// O(rows×cols).
let layoutShifted = false;

/** 重置每帧布局偏移标志。 */
export function resetLayoutShifted(): void {
  layoutShifted = false;
}

/**
 * 本帧是否有任何节点的布局位置或尺寸发生变化，或有子节点被移除。
 * @returns 本帧需要全量重绘路径时为 true。
 */
export function didLayoutShift(): boolean {
  return layoutShifted;
}

// DECSTBM 滚动优化提示。当 ScrollBox 的 scrollTop 发生变化
// 帧间（且没有其他移动），log-update.ts 可以发出一个
// 硬件滚动（DECSTBM + SU/SD），而不是重写整个
// 视口。top/bottom 是从 0 开始计数的包含式屏幕行；delta > 0 =
// 内容上移（scrollTop 增加，CSI n S）。
/**
 * DECSTBM 滚动优化提示：当 ScrollBox 的 scrollTop 在
 * 帧间变化且没有其他移动时，log-update.ts 可以发出硬件
 * 滚动（DECSTBM + SU/SD），而不是重写整个视口。
 * top/bottom 是从 0 开始含端点的屏幕行；delta > 0 表示内容
 * 上移（scrollTop 增加，CSI n S）。
 */
export type ScrollHint = { top: number; bottom: number; delta: number };
/**
 * 在被平移的行内，滚动容器 x 范围之外最多允许存在多少
 * 已绘制列，超过后则拒绝 DECSTBM 快速路径并改用
 * 盒子裁剪的完整路径：硬件滚动会移走这些
 * 列，差异必须写回每个被移走的单元格。空白边距
 * 和 1-2 列的槽轨符合条件；同级拆分列不符合。
 */
const DECSTBM_MAX_FLANK_COLUMNS = 4;

/**
 * ScrollBox 的滚动快路径：blit 上一帧的滚动区 + DECSTBM 硬件滚动 + 只重绘
 * 边缘行，稳定区直接沿用 prevScreen 的像素。
 *
 * 关闭（2026-12，真机报告）：这条路径在「内容高度变化 + 视口滚动」同帧发生
 * 时，稳定区沿用的是上帧像素，而终端实际滚动的行数与模型侧模拟可能不一致，
 * 结果是同一帧里既留下残字（已滚出视口的内容碎片、宽字符的一格）又留下
 * 空白块——发送消息后输入框上方那片"黑块"就是它，而模型开始流式输出时
 * heightDelta ≠ delta 让 safeForFastPath 变 false、自动退回全量路径，黑块
 * 于是"自己好了"。
 *
 * 关掉后：滚动帧不捕获 ScrollHint，layoutShifted 走全量重绘，next.screen
 * 每帧由真实树重算。代价是滚动帧多写一个视口大小的字节——视口通常 30~40
 * 行，换取像素与布局的确定性。整条快路径的代码保留，需要时改回 true。
 */
const SCROLL_BLIT_FAST_PATH: boolean = false;

let scrollHint: ScrollHint | null = null;

// 上一帧中 position:absolute 节点的矩形，用于
// ScrollBox 的 blit+shift 第三遍修复（见使用处）。记录于
// 三条路径——全量渲染 nodeCache.set、节点级 blit 提前返回、
// blitEscapingAbsoluteDescendants——使干净覆盖层的连续滚动
// 仍拥有该矩形。
let absoluteRectsPrev: CachedLayout[] = [];
let absoluteRectsCur: CachedLayout[] = [];

// 当前帧的 position:absolute 节点及其绘制矩形，用于
// 指针命中测试。hitTest 的包含递归无法到达一个
// 在父矩形 OUTSIDE 绘制的绝对定位子节点（OverlayAbove 使用
// bottom:'100%' 将选择器浮于 transcript 之上——点击点
// 位于覆盖层内但在每个祖先矩形之外，因此该子树
// 被跳过，且覆盖层的处理器不可达）。分发器会查询
// 先处理此列表，按反向绘制顺序（越后 = 视觉上越在上层）。
type AbsoluteHitEntry = { node: DOMElement; rect: Rectangle };
let absoluteHitList: AbsoluteHitEntry[] = [];

// 符合遮挡条件的表面（设置了 occlusionColor，未设置 backgroundColor）
// 并采用上次遍历每个表面时做出的覆盖决策。一个
// 被干净子树拷贝跳过的表面——或在图像之前绘制
// 在遍历顺序中更晚注册的——保留针对……做出的决策
// 较旧的 placement 集合，因此其覆盖滞后于图像的出现、移动、
// 或消失在它后面。getOcclusionMismatchNodes() 会重新检查每个
// 记录的表面与帧末 placement 集合对比，以便 renderer.ts 可以
// 在它自己调度的帧上重新遍历过期表面（无 React commit
// 用于修正覆盖所需）。
type OcclusionSurface = {
  node: DOMElement;
  x: number;
  y: number;
  width: number;
  height: number;
  filled: boolean;
};
let occlusionSurfacesPrev: OcclusionSurface[] = [];
let occlusionSurfacesCur: OcclusionSurface[] = [];

/**
 * 当前帧按绘制顺序排列的绝对定位节点。
 * @returns 只读列表；反向迭代以实现最上层优先的命中测试。
 */
export function getAbsoluteHitList(): readonly AbsoluteHitEntry[] {
  return absoluteHitList;
}

/** 为下一帧重置滚动提示并轮换每帧缓冲区。 */
export function resetScrollHint(): void {
  scrollHint = null;
  absoluteRectsPrev = absoluteRectsCur;
  absoluteRectsCur = [];
  absoluteHitList = [];
  occlusionSurfacesPrev = occlusionSurfacesCur;
  occlusionSurfacesCur = [];
}

/** 当节点有自己的背景或声明为 `opaque` 时，它会填满
 *  其矩形的每个单元格；其他情况则给下层留下空隙。 */
function paintsOwnRect(node: DOMElement): boolean {
  return node.style.opaque === true || node.style.backgroundColor !== undefined;
}

/** 已就绪的终端图像放置是否与给定屏幕矩形重叠
 *  — `occlusionColor` 的绘制条件。会检查上一
 *  帧的放置（浮层可能覆盖位于更早树位置、
 *  本帧尚未绘制的图像）以及当前帧的放置
 *  （图像可能出现在已打开浮层的后方）；
 *  交叠判断和 graphicsReady 语义与
 *  Output.hasPreviousImageInRegion 相同。 */
function terminalImageBehindRect(
  output: Output,
  x: number,
  y: number,
  width: number,
  height: number,
): boolean {
  const left = Math.floor(x);
  const top = Math.floor(y);
  const occlusionWidth = Math.floor(width);
  const occlusionHeight = Math.floor(height);
  if (output.hasPreviousImageInRegion(left, top, occlusionWidth, occlusionHeight)) {
    return true;
  }
  const right = left + occlusionWidth;
  const bottom = top + occlusionHeight;
  return output
    .getImages()
    .some(
      (placement) =>
        placement.graphicsReady !== false &&
        placement.x < right &&
        placement.x + placement.columns > left &&
        placement.y < bottom &&
        placement.y + placement.rows > top,
    );
}

function sameRect(a: CachedLayout, b: CachedLayout): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

/** 来自当前帧注册项的已就绪放置是否与
 *  该矩形重叠——getOcclusionMismatchNodes 的帧末判定依据。与
 *  遍历时检查不同，它不查询上一帧：比图像存活更久的
 *  覆盖层必须被纠正，并且 reuseImages 即使在干净子树 blit 下
 *  也会将每个仍有效的放置保留在当前集合中。
 *  坐标已预先向下取整（OcclusionSurface 记录）。 */
function currentImageBehindRect(
  images: readonly TerminalImagePlacement[],
  x: number,
  y: number,
  width: number,
  height: number,
): boolean {
  const right = x + width;
  const bottom = y + height;
  return images.some(
    (placement) =>
      placement.graphicsReady !== false &&
      placement.x < right &&
      placement.x + placement.columns > x &&
      placement.y < bottom &&
      placement.y + placement.rows > y,
  );
}

/**
 * 帧末检查：是否有某个上一帧的绝对叠加层腾出了当前叠加层矩形未覆盖的
 * 单元格（叠加层缩小或移动了）？
 *
 * 不透明/填充的绝对叠加层（输入上方的 OverlayAbove 选择器、工具提示）绘制
 * 在非兄弟子树之上（例如在树序中更早渲染的转录 ScrollBox）。当这样的矩形
 * 缩小时，它腾出的单元格在 prevScreen 中只存在叠加层自己的像素；下层子树
 * 是干净的，因此它的 blit 会恢复那些过期像素，而差异永远不会清除它们（现场
 * 报告：斜杠菜单在过滤使其变窄后仍保留旧行，直到任意无关重绘）。DOM 移除
 * 覆盖关闭情形（consumeAbsoluteRemovedFlag）；本检查覆盖缩小/移动：调用方
 * 毒化下一帧（不带 prevScreen 渲染），使腾出的单元格从真实树重新推导。
 * 变大没问题——完全包含上一矩形的当前矩形会在本帧自行重绘整个区域——但仅当
 * 该当前节点不透明（自身背景或 `opaque`）时成立。透明的绝对节点（跨越转录的
 * 点击捕获器）自身不绘制任何东西，因此它无法代替不透明兄弟卡片缩小时腾出的
 * 单元格：下方干净的子树会从 prevScreen 把旧卡片的像素 blit 回来（现场报告：
 * 把图像预览换成更小的图像后，更宽卡片的边框和标题仍留在屏幕上）。
 */
export function hasOverlayVacatedCells(): boolean {
  if (absoluteRectsPrev.length === 0) return false;
  outer: for (const prev of absoluteRectsPrev) {
    if (prev.width <= 0 || prev.height <= 0) continue;
    for (const cur of absoluteRectsCur) {
      // 保持其精确矩形的节点没有腾空任何区域，无论是否不透明。
      // 没有这个，横跨转录区的透明点击捕获器
      // 从未被“覆盖”，并在预览期间污染每一帧
      // 打开（完全重新渲染而非 blit 快速路径）。
      if (cur.opaque !== true && !sameRect(cur, prev)) continue;
      if (
        cur.x <= prev.x &&
        cur.y <= prev.y &&
        cur.x + cur.width >= prev.x + prev.width &&
        cur.y + cur.height >= prev.y + prev.height
      ) {
        // 当前覆盖层仍完全覆盖此先前矩形。
        continue outer;
      }
    }
    return true;
  }
  return false;
}

/**
 * 帧末检查：记录的被覆盖决策不再与
 * 本帧终端图片放置一致的遮挡面。
 *
 * 两条路径会使某个面过期：(1) 它先于同帧中
 * 在遍历顺序里更晚注册的图片绘制——output.getImages() 当时尚未
 * 接纳该放置，而上一帧也没有图片；(2) 干净子树 blit
 * 完全跳过了该面，恢复了其旧单元格，
 * 而它背后的图片出现、移动或被移除。调用方
 * 重新遍历每个过期面（markDirty）并调度一帧，
 * 使覆盖跟随图片变化，即使没有待处理的 React 提交。
 * @param output - 需重新裁定其 previous/current 放置的输出。
 * @returns 记录决策不匹配的面（节点）；可能为空。
 */
export function getOcclusionMismatchNodes(output: Output): DOMElement[] {
  const stale: DOMElement[] = [];
  const walked = new Set<DOMElement>();
  // 每个表面一份快照：getImages() 重新扫描操作
  // 每个放置位置的流，因此对每个表面调用它会是二次方复杂度。
  const images = output.getImages();
  for (const surface of occlusionSurfacesCur) {
    walked.add(surface.node);
    if (
      currentImageBehindRect(images, surface.x, surface.y, surface.width, surface.height) !==
      surface.filled
    ) {
      stale.push(surface.node);
    }
  }
  for (const surface of occlusionSurfacesPrev) {
    if (walked.has(surface.node)) continue;
    if (
      currentImageBehindRect(images, surface.x, surface.y, surface.width, surface.height) !==
      surface.filled
    ) {
      stale.push(surface.node);
    }
  }
  return stale;
}

/**
 * 本帧捕获的滚动提示，或 null。
 * @returns 滚动提示，未捕获时为 null。
 */
export function getScrollHint(): ScrollHint | null {
  return scrollHint;
}

// 在此之后仍有 pendingScrollDelta 剩余的 ScrollBox DOM 节点（若有）
// 本帧的排空。renderer.ts 在渲染后调用 markDirty(it)，使下一
// 帧的根 blit 检查失败，我们向下继续排空。
// 没有它，渲染流程清除 scrollbox 的脏标记之后，
// 下一帧会 blit 根节点而永远不到达 scrollbox——排空停滞。
let scrollDrainNode: DOMElement | null = null;

/** 为下一帧清除待处理的滚动排空节点。 */
export function resetScrollDrainNode(): void {
  scrollDrainNode = null;
}

/**
 * 仍在排空待处理滚动增量的 ScrollBox 节点，或 null。
 * @returns 排空中的 ScrollBox 节点，或 null。
 */
export function getScrollDrainNode(): DOMElement | null {
  return scrollDrainNode;
}

// 本帧触发了底部跟随滚动事件。当流式内容
// 触发 scrollTop = maxScroll，ScrollBox 记录增量 +
// 此处为视口边界。ink.tsx 在渲染后消费它，以平移任何活跃的
// 通过 -delta 调整文本选区，使高亮锚定到文本
// （原生终端行为——选区会随着内容在屏幕上向上移动
// 滚动，最终在顶部被裁剪）。frontFrame 屏幕缓冲区
// 此时仍保存旧内容——captureScrolledRows 读取
// 在前后交换之前从它读取以保留文本用于复制。
// 滚轮排空也在此报告（issue #438）：pendingScrollDelta 排空
// 下方记录其带符号的每帧增量（负值 = 内容移动
// 向下、向上滚轮）以便选区也跟随滚轮滚动。一个
// 每帧每个 ScrollBox 一个事件；当多个盒在同一……中滚动时
// 帧，ink.tsx 将选区归属到最内层视口
// 包含它（见 pickFollowForSelection）。
/**
 * 本帧记录的底部跟随滚动：滚动增量和
 * 视口边界，由 ink.tsx 消费以平移活动文本
 * 选区，使高亮保持锚定在文本上。
 */
type FollowScroll = {
  delta: number;
  viewportTop: number;
  viewportBottom: number;
  viewportLeft?: number;
  viewportRight?: number;
  /** 当前视口行通过此偏移量映射到之前的屏幕行。 */
  screenRowOffset?: number;
};
let followScrolls: FollowScroll[] = [];

/**
 * ScrollBox 视口边缘变化但内容没有滚动：盒子周围装饰的挂载
 * 或卸载（新消息胶囊、粘性提示词标题、
 * 工作指示器、提示词多行增长）会在 scrollTop 静止不动时
 * 移动边缘，因此不会触发 FollowScroll。`delta`
 * 因此始终为 0——该类型继承 FollowScroll 只是为了让
 * pickFollowForSelection 能依据先前的边界归因变化
 * （viewportTop/viewportBottom 携带旧边缘，正是
 * 锚点包含判断所需）。两个边缘等量移动是视口
 * 平移，而非边缘缩放：其 rowDelta 必须移动选区
 * 而不捕获或弹出滚动欠账。ink.tsx 将它们与
 * followScrolls 一同消费，并分别派发这两种几何变化。
 */
type ViewportResize = FollowScroll & {
  /** 几何类型：chrome 边缘变化或同高度视口移动。 */
  kind: 'edge-resize' | 'translate';
  /** 本帧 ScrollBox 自身的带符号屏幕行位移。仅边缘
   *  变化为 0；在框上方挂载的 chrome 行会移动它。 */
  boxDeltaY?: number;
  /** `translate` 引起的屏幕行移动量；边缘尺寸调整时为 0。 */
  rowDelta: number;
  /** 本帧布局之前的视口边界（= frontFrame 的）。 */
  prevTop: number;
  prevBottom: number;
  /** 本帧布局之后的视口边界。 */
  top: number;
  bottom: number;
};
let viewportResizes: ViewportResize[] = [];

/**
 * 在不参考滚动状态的情况下对视口边缘变化分类。一个合法的
 * 同高度范围若两条边移动了相同的非零距离，则是
 * 屏幕空间平移；其他任何变化都是边缘尺寸调整。非法
 * 范围有意留在尺寸调整路径上，使其折叠守卫能够
 * 安全地清除或保留选区。
 * @param prevTop - 之前的视口顶行。
 * @param prevBottom - 之前的视口底行。
 * @param top - 当前视口顶行。
 * @param bottom - 当前视口底行。
 * @returns 该视口事件的几何类型。
 */
function classifyViewportChange(
  prevTop: number,
  prevBottom: number,
  top: number,
  bottom: number,
): 'edge-resize' | 'translate' {
  const valid = (lo: number, hi: number): boolean =>
    Number.isFinite(lo) && Number.isFinite(hi) && lo <= hi;
  if (!valid(prevTop, prevBottom) || !valid(top, bottom)) return 'edge-resize';
  const topDelta = top - prevTop;
  const bottomDelta = bottom - prevBottom;
  return topDelta !== 0 && topDelta === bottomDelta ? 'translate' : 'edge-resize';
}

/**
 * 读取并清除本帧的视口尺寸变化事件。每帧每个
 * ScrollBox 最多一个；除非某个盒子的边缘移动，否则为空。
 * @returns 本帧的视口尺寸变化事件；没有时为空。
 */
export function consumeViewportResizes(): ViewportResize[] {
  const v = viewportResizes;
  viewportResizes = [];
  return v;
}

/**
 * 读取并清除本帧记录的跟随滚动事件。每个 ScrollBox 最多
 * 一个（既跟随又排空的盒只报告跟随——
 * 跟随分支在排空运行前清除 pendingScrollDelta）；
 * 多个盒在同一帧滚动时可各自报告。
 * @returns 本帧的跟随滚动事件；没有时为空。
 */
export function consumeFollowScroll(): FollowScroll[] {
  const f = followScrolls;
  followScrolls = [];
  return f;
}

// ── 原生终端排空（iTerm2/Ghostty/等——按比例事件） ──
// 每帧应用的最小行数。超过此值后，排空按比例（约 3/4
// 剩余量）以便大批量突发在 log₄ 帧内追上，而尾部
// 平滑减速。硬上限为 innerHeight-1，以便 DECSTBM 提示触发。
const SCROLL_MIN_PER_FRAME = 4;

// ── xterm.js（VS Code）平滑排空 ──
// 低待处理量（≤5）会在一帧内全部排空——缓慢的滚轮点击应当
// 即时（点击 → 可见跳跃 → 完成），而不是一行一帧的微卡顿。
// 更高的待处理量以小的固定步长排空，使快速滚动动画
// 保持平滑（无大跳变）。Pending >MAX 时截断多余部分。
const SCROLL_INSTANT_THRESHOLD = 5; // ≤ 此值：一次性排空
const SCROLL_HIGH_PENDING = 12; // HIGH 步骤的阈值
const SCROLL_STEP_MED = 2; // 待处理（INSTANT, HIGH）：追赶
const SCROLL_STEP_HIGH = 3; // 待处理 ≥ HIGH：快速闪烁
const SCROLL_MAX_PENDING = 30; // 超出此值则吸附

// xterm.js 自适应排空。返回已应用的行数；修改 pendingScrollDelta。
function drainAdaptive(node: DOMElement, pending: number, innerHeight: number): number {
  const sign = pending > 0 ? 1 : -1;
  let abs = Math.abs(pending);
  let applied = 0;
  // 截断超出动画窗口的余量，避免大幅滑动继续惯性滑行。
  if (abs > SCROLL_MAX_PENDING) {
    applied += sign * (abs - SCROLL_MAX_PENDING);
    abs = SCROLL_MAX_PENDING;
  }
  // ≤5：全部排空（慢速点击 = 立即）。超过：小的固定步长。
  const step =
    abs <= SCROLL_INSTANT_THRESHOLD
      ? abs
      : abs < SCROLL_HIGH_PENDING
        ? SCROLL_STEP_MED
        : SCROLL_STEP_HIGH;
  applied += sign * step;
  const rem = abs - step;
  // 将总量限制在 innerHeight-1，以便触发 DECSTBM blit+shift 快速路径
  // （与 drainProportional 一致）。超出部分留在 pendingScrollDelta 中。
  const cap = Math.max(1, innerHeight - 1);
  const totalAbs = Math.abs(applied);
  if (totalAbs > cap) {
    const excess = totalAbs - cap;
    node.pendingScrollDelta = sign * (rem + excess);
    return sign * cap;
  }
  node.pendingScrollDelta = rem > 0 ? sign * rem : undefined;
  return applied;
}

// 原生按比例排空。step = max(MIN, floor(abs*3/4))，上限为
// innerHeight-1，以便触发 DECSTBM + blit+shift 快速路径。
function drainProportional(node: DOMElement, pending: number, innerHeight: number): number {
  const abs = Math.abs(pending);
  const cap = Math.max(1, innerHeight - 1);
  const step = Math.min(cap, Math.max(SCROLL_MIN_PER_FRAME, (abs * 3) >> 2));
  if (abs <= step) {
    node.pendingScrollDelta = undefined;
    return pending;
  }
  const applied = pending > 0 ? step : -step;
  node.pendingScrollDelta = pending - applied;
  return applied;
}

// OSC 8 超链接转义序列。空参数（;;）——ansi-tokenize 只
// 识别这一确切前缀。id= 参数（用于分组换行行）
// 在终端输出时于 termio/osc.ts 的 link() 中添加。
const OSC = '\u001B]';
const BEL = '\u0007';

function wrapWithOsc8Link(text: string, url: string): string {
  // 与 osc()/link() 的净化一致：C0/C1 控制符可能终止 OSC
  // 载荷或向终端走私转义序列；空格被编码
  // 以便 URL 保持其含义而不破坏参数边界。
  const safeUrl = url.replace(/[\x00-\x1f\x7f-\x9f]/g, '').replaceAll(' ', '%20');
  return `${OSC}8;;${safeUrl}${BEL}${text}${OSC}8;;${BEL}`;
}

/**
 * 建立纯文本中每个字符位置到其段索引的映射。
 * 返回一个数组，其中 charToSegment[i] 是字符 i 的段索引。
 * @param segments - 要映射其字符的带样式段。
 * @returns 一个将每个纯文本字符索引映射到其段索引的数组。
 */
function buildCharToSegmentMap(segments: StyledSegment[]): number[] {
  const map: number[] = [];
  for (let i = 0; i < segments.length; i++) {
    const len = segments[i]!.text.length;
    for (let j = 0; j < len; j++) {
      map.push(i);
    }
  }
  return map;
}

/**
 * 通过把每个字符映射回其原始片段，为折行后的文本应用样式。
 * 即使文本跨行折行，也能保留逐片段样式。
 * @param wrappedPlain - 要设置样式的折行纯文本。
 * @param segments - 原始的带样式片段。
 * @param charToSegment - 原始纯文本的字符到片段索引映射。
 * @param originalPlain - 原始未折行的纯文本。
 * @param trimEnabled - 是否启用空白裁剪（wrap-trim 模式）。
 *   为 true 时，跳过原始文本中已从输出里裁掉的空白。
 *   为 false（wrap 模式）时，只跳过标记为 'gap' 的分隔符。
 * @param softWrap - 来自 wrapWithSoftWrap 的逐行标志；'gap' 行
 *   的前导分隔空格被省略，因此跳过那个原始字符。
 * @returns 带样式的折行文本。
 */
function applyStylesToWrappedText(
  wrappedPlain: string,
  segments: StyledSegment[],
  charToSegment: number[],
  originalPlain: string,
  trimEnabled: boolean = false,
  softWrap?: SoftWrapFlag[],
): string {
  const lines = wrappedPlain.split('\n');
  const resultLines: string[] = [];

  let charIndex = 0;
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx++) {
    const line = lines[lineIdx]!;
    if (softWrap?.[lineIdx] === 'gap') charIndex++;

    // 在裁剪模式下，跳过从此行被裁掉的前导空白。
    // 仅当原始文本有空白但输出行不以
    // 带空白（意味着它被裁剪过）。如果两者都有空白，则
    // 空白被保留，我们不应跳过。
    if (trimEnabled && line.length > 0) {
      const lineStartsWithWhitespace = /\s/.test(line[0]!);
      const originalHasWhitespace =
        charIndex < originalPlain.length && /\s/.test(originalPlain[charIndex]!);

      // 仅当原始内容有空白而行没有时才跳过
      if (originalHasWhitespace && !lineStartsWithWhitespace) {
        while (charIndex < originalPlain.length && /\s/.test(originalPlain[charIndex]!)) {
          charIndex++;
        }
      }
    }

    let styledLine = '';
    let runStart = 0;
    let runSegmentIndex = charToSegment[charIndex] ?? 0;

    for (let i = 0; i < line.length; i++) {
      const currentSegmentIndex = charToSegment[charIndex] ?? runSegmentIndex;

      if (currentSegmentIndex !== runSegmentIndex) {
        // 刷新当前段
        const runText = line.slice(runStart, i);
        const segment = segments[runSegmentIndex];
        if (segment) {
          let styled = applyTextStyles(runText, segment.styles);
          if (segment.hyperlink) {
            styled = wrapWithOsc8Link(styled, segment.hyperlink);
          }
          styledLine += styled;
        } else {
          styledLine += runText;
        }
        runStart = i;
        runSegmentIndex = currentSegmentIndex;
      }

      charIndex++;
    }

    // 刷新最后一段
    const runText = line.slice(runStart);
    const segment = segments[runSegmentIndex];
    if (segment) {
      let styled = applyTextStyles(runText, segment.styles);
      if (segment.hyperlink) {
        styled = wrapWithOsc8Link(styled, segment.hyperlink);
      }
      styledLine += styled;
    } else {
      styledLine += runText;
    }

    resultLines.push(styledLine);

    // 跳过原始中对应此换行的换行字符。
    // 当原始文本包含实际换行（而不仅是
    // 折行插入的换行符）。否则 charIndex 会失去同步
    // 因为换行在 originalPlain/charToSegment 中但不在
    // 分割行。
    if (charIndex < originalPlain.length && originalPlain[charIndex] === '\n') {
      charIndex++;
    }

    // 在修剪模式下，跳过换行时被替换为换行的空白。
    // 我们跳过原始文本中的空白，直到到达匹配
    // 下一行的第一个字符。这处理诸如以下情况：
    // - "AB   \tD" 折行为 "AB\n\tD" - 跳过空格直到遇到制表符
    // 在非裁剪模式下，空白会被保留，因此无需跳过。
    if (trimEnabled && lineIdx < lines.length - 1) {
      const nextLine = lines[lineIdx + 1]!;
      const nextLineFirstChar = nextLine.length > 0 ? nextLine[0] : null;

      // 跳过空白，直到遇到匹配下一行首字符的字符
      while (charIndex < originalPlain.length && /\s/.test(originalPlain[charIndex]!)) {
        // 若找到下一行起始字符则停止
        if (nextLineFirstChar !== null && originalPlain[charIndex] === nextLineFirstChar) {
          break;
        }
        charIndex++;
      }
    }
  }

  return resultLines.join('\n');
}

/**
 * 折行文本并记录哪些输出行是软折行续行
 * （即其前面的 `\n` 是自动折行插入的，而非源码中的换行）。
 * wrapAnsi 本就独立处理每个输入行，因此这里按输入行折行
 * 与整串一次性折行输出完全相同，同时还能标记
 * 各片段的来源。
 * 截断模式从不添加换行（cli-truncate 是整串处理），因此
 * 它们直接通过且 softWrap 为 undefined——不做追踪，行为
 * 与引入 softWrap 之前的路径相同。
 *
 * `wrapLine` 为带装饰文本替换逐行折行（见
 * wrapDecoratedLine）；没有它时每行都在 maxWidth 处折行。
 * 在 'wrap' 模式下，当一个词恰好填满宽度时，wrap-ansi 会把分隔空格
 * 移到下一行行首；该空格被省略且该行标记为 'gap'
 * （行数和最宽行均不变）。
 */
function wrapWithSoftWrap(
  plainText: string,
  maxWidth: number,
  textWrap: Parameters<typeof wrapText>[2],
  wrapLine?: (line: string) => string[],
): { wrapped: string; softWrap: SoftWrapFlag[] | undefined } {
  if (textWrap !== 'wrap' && textWrap !== 'wrap-trim') {
    return {
      wrapped: wrapText(plainText, maxWidth, textWrap),
      softWrap: undefined,
    };
  }
  const origLines = plainText.split('\n');
  const outLines: string[] = [];
  const softWrap: SoftWrapFlag[] = [];
  for (const orig of origLines) {
    const pieces =
      wrapLine !== undefined ? wrapLine(orig) : wrapText(orig, maxWidth, textWrap).split('\n');
    for (let i = 0; i < pieces.length; i++) {
      const piece = pieces[i]!;
      // 空白片段保留其宽度用于复制拼接和尾部修剪。
      if (
        i > 0 &&
        textWrap === 'wrap' &&
        piece.startsWith(' ') &&
        stringWidth(pieces[i - 1]!) === maxWidth &&
        stringWidth(piece.trim()) > 0
      ) {
        outLines.push(piece.slice(1));
        softWrap.push('gap');
        continue;
      }
      outLines.push(piece);
      softWrap.push(i > 0);
    }
  }
  return { wrapped: outLines.join('\n'), softWrap };
}

// 如果父容器是 `<Box>`，文本节点将被视为独立节点，在
// 树，并将在布局中有自己的坐标。
// 为确保文本节点正确对齐，取第一个文本节点的 X 和 Y
// 并将其用作其余节点的偏移
// 只考虑第一个节点，因为其他文本节点不能有 margin 或 padding，
// 因此它们的坐标无论如何都相对于第一个节点
function applyPaddingToText(node: DOMElement, text: string, softWrap?: SoftWrapFlag[]): string {
  const yogaNode = node.childNodes[0]?.yogaNode;

  if (yogaNode) {
    const rawOffsetX = yogaNode.getComputedLeft();
    const rawOffsetY = yogaNode.getComputedTop();
    const offsetX = Number.isFinite(rawOffsetX) ? Math.max(0, Math.floor(rawOffsetX)) : 0;
    const offsetY = Number.isFinite(rawOffsetY) ? Math.max(0, Math.floor(rawOffsetY)) : 0;
    text = '\n'.repeat(offsetY) + indentString(text, offsetX);
    if (softWrap && offsetY > 0) {
      // 为每个填充行前置 `false`，以便索引保持对齐
      // 用 text.split('\n')。原地修改——调用方拥有该数组。
      softWrap.unshift(...Array<SoftWrapFlag>(offsetY).fill(false));
    }
  }

  return text;
}

/** 在新位置重新应用已排序、不重叠的装饰段。 */
function pushNoSelectRuns(
  output: Output,
  x: number,
  y: number,
  runs: readonly TextNoSelectRun[] | undefined,
): void {
  if (runs === undefined) return;
  const bx = Math.floor(x);
  const by = Math.floor(y);
  // 长块可以在每一行交替硬/软掩码。缓存命中
  // 必须定位到视口，而不是扫描所有源行。
  let lo = 0;
  let hi = runs.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    const run = runs[mid]!;
    if (by + run.offset + run.height <= 0) lo = mid + 1;
    else hi = mid;
  }
  for (let i = lo; i < runs.length; i++) {
    const run = runs[i]!;
    if (by + run.offset >= output.height) break;
    if (run.width <= 0 || run.height <= 0) continue;
    if (!output.isRectVisible(bx, by + run.offset, run.width, run.height)) continue;
    output.noSelect({ x: bx, y: by + run.offset, width: run.width, height: run.height });
  }
}

/**
 * 绘制一个带装饰的文本叶子（Styles.decoration）。步骤与普通 ink-text 绘制相同
 * （压平为片段、换行、重新应用样式），然后逐视觉行添加装饰：上方的标题行、
 * 每行前的前缀，或在换行延续上悬挂前缀。全部通过一次 output.write 输出，
 * 使单元、softWrap 簿记和复制清除能看到屏幕最终持有的行。
 * 装饰列用 output.noSelect 标记，与 NoSelect 盒子使用同一平面。
 */
/** 节点子树内所有 #text 的原始文本拼接（textPaintCache 命中校验用）。 */
function rawTextOfNode(node: DOMElement): string {
  let out = '';
  for (const child of node.childNodes) {
    if (child.nodeName === '#text') {
      const value = (child as { nodeValue?: string }).nodeValue;
      if (value !== undefined) out += value;
    } else {
      out += rawTextOfNode(child as DOMElement);
    }
  }
  return out;
}

function paintDecoratedTextNode(
  node: DOMElement,
  x: number,
  y: number,
  output: Output,
  maxWidth: number,
  paddingLeft: number,
  paddingTop: number,
  decoration: TextDecoration,
  inheritedBackgroundColor: Color | undefined,
): void {
  const segments = squashTextNodesToSegments(
    node,
    inheritedBackgroundColor ? { backgroundColor: inheritedBackgroundColor } : undefined,
  );
  const plainText = segments.map((s) => s.text).join('');
  const paintSource = rawTextOfNode(node);
  const prefix = decoration.prefix;
  const prefixWidth = prefix?.width ?? 0;
  const textWrap = node.style.textWrap ?? 'wrap';
  const wraps = textWrap === 'wrap' || textWrap === 'wrap-trim';

  // 标题行，在给定填充单元时补齐到节点宽度，并
  // 当头部本身更宽时裁剪到它：测量将其计为
  // 恰好一行。
  let headerRow =
    decoration.header === undefined
      ? undefined
      : decoration.headerFill === undefined
        ? decoration.header
        : decoration.header +
          decoration.headerFill.repeat(Math.max(0, maxWidth - stringWidth(decoration.header)));
  if (headerRow !== undefined && stringWidth(headerRow) > maxWidth) {
    headerRow = wrapText(headerRow, maxWidth, 'truncate');
  }

  // 仅头部装饰（空围栏块）：一行 noSelect。
  if (plainText === '') {
    if (headerRow === undefined) return;
    // 整个标题行被排除在选择之外，无论是否填充。
    const width = Math.max(stringWidth(headerRow), maxWidth);
    const runs: TextNoSelectRun[] = width > 0 ? [{ offset: 0, height: 1, width }] : [];
    textPaintCache.set(node, {
      maxWidth,
      background: inheritedBackgroundColor,
      paddingLeft,
      paddingTop,
      source: paintSource,
      text: headerRow,
      lines: [headerRow],
      softWrap: undefined,
      decoration,
      noSelectRuns: runs.length > 0 ? runs : undefined,
    });
    output.write(Math.floor(x), Math.floor(y), headerRow, undefined, [headerRow]);
    pushNoSelectRuns(output, x, y, runs);
    return;
  }

  // 与 measureDecoratedText 相同的决策和逐行折行：如果有任何行
  // 超出预算时，每一行都经过 wrapDecoratedLine。
  const rawLines = plainText.split('\n');
  const budget = decoratedWrapBudget(decoration, maxWidth);
  const needsWrapping = wraps && rawLines.some((raw) => lineWidth(raw) > budget);

  let styled: string;
  let softWrap: SoftWrapFlag[] | undefined;
  if (needsWrapping) {
    const wrap = (t: string, w: number): string => wrapText(t, w, textWrap);
    const w = wrapWithSoftWrap(plainText, maxWidth, textWrap, (line) =>
      wrapDecoratedLine(line, line, maxWidth, decoration, wrap),
    );
    softWrap = w.softWrap;
    if (segments.length === 1) {
      const segment = segments[0]!;
      styled = w.wrapped
        .split('\n')
        .map((line) => {
          let styledLine = applyTextStyles(line, segment.styles);
          if (segment.hyperlink) {
            styledLine = wrapWithOsc8Link(styledLine, segment.hyperlink);
          }
          return styledLine;
        })
        .join('\n');
    } else {
      const charToSegment = buildCharToSegmentMap(segments);
      styled = applyStylesToWrappedText(
        w.wrapped,
        segments,
        charToSegment,
        plainText,
        textWrap === 'wrap-trim',
        w.softWrap,
      );
    }
  } else {
    styled = segments
      .map((segment) => {
        let styledText = applyTextStyles(segment.text, segment.styles);
        if (segment.hyperlink) {
          styledText = wrapWithOsc8Link(styledText, segment.hyperlink);
        }
        return styledText;
      })
      .join('');
  }

  const contentRows = softWrap?.length ?? rawLines.length;
  styled = applyPaddingToText(node, styled, softWrap);

  const rows = styled.split('\n');
  const flags: SoftWrapFlag[] = softWrap ?? new Array<SoftWrapFlag>(rows.length).fill(false);
  const noSelectRuns: TextNoSelectRun[] = [];
  // applyPaddingToText 放在内容上方的行。
  const paddingRows = rows.length - contentRows;

  let headerOffset = 0;
  if (headerRow !== undefined) {
    rows.unshift(headerRow);
    flags.unshift(false);
    headerOffset = 1;
    const headerWidth = Math.max(stringWidth(headerRow), maxWidth);
    if (headerWidth > 0) {
      noSelectRuns.push({ offset: 0, height: 1, width: headerWidth });
    }
  }

  if (prefixWidth > 0 && prefix !== undefined) {
    for (let r = headerOffset; r < rows.length; r++) {
      rows[r] = prefix.text + rows[r]!;
      const ns = (flags[r] ? prefix.continuationNoSelect : undefined) ?? prefix.noSelect ?? 0;
      if (ns <= 0) continue;
      const last = noSelectRuns.at(-1);
      if (last?.width === ns && last.offset + last.height === r) last.height++;
      else noSelectRuns.push({ offset: r, height: 1, width: ns });
    }
  } else if (decoration.hang === true) {
    // 续行获得其源行的前导结构：竖线
    // 重复为字形，标记/复选框/缩进变成空格。该
    // 前缀从该行的第一行解析，且从不宽于
    // 换行为之预留的挂起。注入的列是 noSelect，因此
    // 复制的字节与未换行的行匹配。
    const firstContentRow = headerOffset + paddingRows;
    let sourceLine = -1;
    let lineStart = headerOffset;
    let lineHang: HangInfo | null | undefined;
    let runStart = -1;
    let runWidth = 0;
    const closeRun = (endRow: number): void => {
      if (runStart >= 0 && endRow > runStart && runWidth > 0) {
        noSelectRuns.push({ offset: runStart, height: endRow - runStart, width: runWidth });
      }
      runStart = -1;
      runWidth = 0;
    };
    for (let r = headerOffset; r < rows.length; r++) {
      if (!flags[r]) {
        closeRun(r);
        lineStart = r;
        lineHang = undefined;
        if (r >= firstContentRow) sourceLine++;
        continue;
      }
      if (lineHang === undefined) {
        // null：此行绘制其续行时不带前缀
        // （无结构，或太窄无法容纳结构；参见 hangWidthAt）。
        lineHang =
          hangWidthAt(rawLines[sourceLine] ?? '', maxWidth) > 0
            ? (deriveHang(rows[lineStart]!) ?? null)
            : null;
      }
      if (lineHang === null) {
        closeRun(r);
        continue;
      }
      rows[r] = rebuildHangPrefix(rows[lineStart]!, lineHang) + rows[r]!;
      if (runStart >= 0 && runWidth === lineHang.width) continue;
      closeRun(r);
      runStart = r;
      runWidth = lineHang.width;
    }
    closeRun(rows.length);
  }

  const text = rows.join('\n');
  textPaintCache.set(node, {
    maxWidth,
    background: inheritedBackgroundColor,
    paddingLeft,
    paddingTop,
    source: paintSource,
    text,
    lines: rows,
    softWrap: flags,
    decoration,
    noSelectRuns: noSelectRuns.length > 0 ? noSelectRuns : undefined,
  });
  output.write(Math.floor(x), Math.floor(y), text, flags, rows);
  pushNoSelectRuns(output, x, y, noSelectRuns);
}
/**
 * 将已布局的节点子树渲染到输出缓冲区。
 * 在 yoga 布局树后，每个节点被绘制到输出对象，之后写入终端。
 * @param node - 要渲染的 DOM 节点。
 * @param output - 接收绘制操作的输出缓冲区。
 * @param options - 渲染选项：子节点坐标偏移、用于 blit 的上一帧屏幕、
 *   是否跳过节点自身的 blit，以及继承的背景色。
 */
function renderNodeToOutput(
  node: DOMElement,
  output: Output,
  options: {
    offsetX?: number;
    offsetY?: number;
    prevScreen: Screen | undefined;
    // 强制此节点向下遍历而不是 blit 自己的矩形，同时
    // 仍向子节点传递 prevScreen。用于非不透明的绝对
    // 覆盖在脏裁剪区域上：叠加层的完整矩形
    // 透明间隙（prevScreen 中过期的底层内容），但其
    // 不透明后代更窄的矩形可以安全 blit。
    skipSelfBlit?: boolean;
    inheritedBackgroundColor?: Color;
  },
): void {
  const {
    offsetX = 0,
    offsetY = 0,
    prevScreen,
    skipSelfBlit = false,
    inheritedBackgroundColor,
  } = options;
  const { yogaNode } = node;

  if (yogaNode) {
    if (yogaNode.getDisplay() === LayoutDisplay.None) {
      // 如果节点在变为隐藏之前可见，则清除旧位置
      if (node.dirty) {
        const cached = nodeCache.get(node);
        if (cached) {
          output.clear({
            x: Math.floor(cached.x),
            y: Math.floor(cached.y),
            width: Math.floor(cached.width),
            height: Math.floor(cached.height),
          });
          // 也丢弃后代的缓存——hideInstance 的 markDirty 会向上遍历
          // 仅此，因此后代的 .dirty 保持 false。它们的 nodeCache 条目
          // 以隐藏前的矩形存活。取消隐藏时，如果位置没有移动，
          // 干净子树 blit 检查通过，并从……复制 EMPTY 单元格
          // prevScreen（在此清除）→ 内容消失。
          dropSubtreeCache(node);
          layoutShifted = true;
        }
      }
      return;
    }

    // Yoga 中的 left 和 top 位置相对于其父节点
    const x = offsetX + yogaNode.getComputedLeft();
    const yogaTop = yogaNode.getComputedTop();
    let y = offsetY + yogaTop;
    const width = yogaNode.getComputedWidth();
    const height = yogaNode.getComputedHeight();
    const imageSource =
      node.nodeName === 'ink-image'
        ? terminalImageSourceFromAttributes(node.attributes)
        : undefined;
    const imageAdmitted =
      imageSource === undefined
        ? false
        : output.image(
            node,
            x,
            y,
            width,
            height,
            imageSource,
            node.style.backgroundColor ?? inheritedBackgroundColor,
          );

    // 锚定在其父节点上方的绝对定位覆盖层
    // （bottom='100%'）在其内容……时计算出负的屏幕 y
    // 高于锚点上方的空间。不要在此将 y 钳制为 0：
    // 将节点下移会破坏底部锚定约定——
    // 面板的 BOTTOM 会越过锚点溢出并绘制到……之上
    // 其下方的 composer/状态行（小终端 overlay 报告）。
    // 改为让 y<0 的行自然裁剪：setCellAt 丢弃位于……之上的单元格
    // 第 0 行且 blitRegion 在屏幕空间钳制，因此面板保持其
    // 底部钉在锚点处，只丢失最顶部的行——
    // 与包含块上方 CSS 裁剪相同的语义。生产方
    // 通过将覆盖层的 maxHeight 设为实际……来完全避免这种情况
    // 锚点上方的空间（OverlayAbove），因此裁剪是最后的
    // 重新排序，而非布局。

    // 检查是否可以跳过此子树（布局未变的干净节点）。
    // 从上一屏幕 blit 单元格，而不是重新渲染。
    const cached = nodeCache.get(node);
    // 节点的有效（EFFECTIVE）背景 = 自身背景 + 继承背景。当它
    // 自上一帧以来发生变化（悬停开/关切换一行的
    // backgroundColor，父级的 bg 交换会改变每个子级继承的
    // 值），prevScreen 仍持有旧背景——一个干净的子节点
    // 拷贝它会复活过期颜色（卡住的悬停高亮：
    // 一旦 bg 被移除，该行的填充会被跳过，其干净子节点
    // 然后 blit 之前的带背景单元格，帧等于 prevScreen，
    // diff 什么也找不到，高亮永不清除）。与……比较
    // 上一次渲染记录的值，并在它……时拒绝拷贝
    // 已移动。
    // `occlusionColor` 仅在……时才提升为真实背景
    // 终端图像位于此节点矩形之后（参见 Styles 文档）：
    // 常见帧中的透明 overlay 表面，被覆盖的图像
    // 否则放置。
    const occlusionBackground =
      node.style.backgroundColor === undefined &&
      node.style.occlusionColor !== undefined &&
      terminalImageBehindRect(output, x, y, width, height)
        ? node.style.occlusionColor
        : undefined;
    if (node.style.occlusionColor !== undefined && node.style.backgroundColor === undefined) {
      occlusionSurfacesCur.push({
        node,
        x: Math.floor(x),
        y: Math.floor(y),
        width: Math.floor(width),
        height: Math.floor(height),
        filled: occlusionBackground !== undefined,
      });
    }
    const effectiveBg =
      node.style.backgroundColor ?? occlusionBackground ?? inheritedBackgroundColor;
    const bgChanged = cached?.bg !== effectiveBg;
    const imageBackingChanged =
      node.nodeName === 'ink-image' &&
      output.terminalImagesEnabled &&
      imageAdmitted !== output.hadPreviousImage(node);
    if (
      !node.dirty &&
      !skipSelfBlit &&
      // 背景节点每帧重新发出其阴影：其下方的单元格
      // 可能已被较早的同级节点重写（流式文本），并且
      // 只有在绘制顺序中位于此节点处的 shade 才会变暗
      // 它们而不触碰其后绘制的卡片。
      node.style.backdrop === undefined &&
      node.pendingScrollDelta === undefined &&
      cached &&
      cached.x === x &&
      cached.y === y &&
      cached.width === width &&
      cached.height === height &&
      !bgChanged &&
      !imageBackingChanged &&
      prevScreen
    ) {
      const fx = Math.floor(x);
      const fy = Math.floor(y);
      const fw = Math.floor(width);
      const fh = Math.floor(height);
      if (output.reuseImages(node)) {
        if (node.style.position === 'absolute' && paintsOwnRect(node)) {
          output.selectionOcclusion(
            { x: fx, y: fy, width: fw, height: fh },
            paneIdsForSurface(node),
            prevScreen,
          );
        }
        output.blit(prevScreen, fx, fy, fw, fh);
        if (node.style.position === 'absolute') {
          absoluteRectsCur.push(cached);
          absoluteHitList.push({ node, rect: cached });
        }
        // 绝对定位的后代可以绘制到此节点的布局边界之外
        // （例如 position='absolute' bottom='100%' 的斜杠菜单会浮动
        // 上方）。如果被裁剪的脏兄弟节点重新渲染并覆盖了那些
        // 单元格，上面的 blit 只恢复了该节点自身的矩形 — 那
        // 绝对定位后代的单元格丢失。从 prevScreen 重新 blit 它们
        // 以便覆盖层得以保留。
        blitEscapingAbsoluteDescendants(node, output, prevScreen, fx, fy, fw, fh);
        return;
      }
    }

    // 重新渲染时从旧位置清除过期内容。
    // 脏：内容已改变。移动：位置/尺寸已改变（例如同级
    // 上方改变了高度），旧单元格仍在终端上。
    const positionChanged =
      cached !== undefined &&
      (cached.x !== x || cached.y !== y || cached.width !== width || cached.height !== height);
    if (positionChanged) {
      layoutShifted = true;
    }
    if (cached && (node.dirty || positionChanged)) {
      output.clear(
        {
          x: Math.floor(cached.x),
          y: Math.floor(cached.y),
          width: Math.floor(cached.width),
          height: Math.floor(cached.height),
        },
        node.style.position === 'absolute',
      );
    }

    // 删除前读取——hasRemovedChild 会禁用 prevScreen blit
    // 对同级节点禁用，以防止恢复陈旧的溢出内容。
    const clears = pendingClears.get(node);
    const hasRemovedChild = clears !== undefined;
    if (hasRemovedChild) {
      layoutShifted = true;
      for (const rect of clears) {
        output.clear({
          x: Math.floor(rect.x),
          y: Math.floor(rect.y),
          width: Math.floor(rect.width),
          height: Math.floor(rect.height),
        });
      }
      pendingClears.delete(node);
    }

    // Yoga 将此节点压缩到零高度（在高度受限的
    // 父节点）且某个兄弟节点落在同一 y。跳过渲染——两者都会
    // 写入同一行；如果兄弟节点的内容更短，此节点的
    // 尾部字符残影（例如 "false" + "true" = "truee"）。上方的清除
    // 已处理 visible→squeezed 过渡。
    //
    // 同级重叠检查是关键的：Yoga 的像素网格舍入
    // 可以让盒子 h=0 却仍为它留下一行（下一个同级在
    // y+1，而不是 y）。HelpV2 的第三快捷键列命中此情况——跳过
    // 无条件从 /help 输出中丢弃最后一行。
    if (height === 0 && siblingSharesY(node, yogaNode)) {
      nodeCache.set(node, { x, y, width, height, top: yogaTop, opaque: paintsOwnRect(node) });
      node.dirty = false;
      return;
    }

    // Text 是绘制叶子节点：与 box 不同，它不能拥有逃逸的覆盖层。
    // 保留上方旧位置清理，但在 squash/wrap/style 之前剔除。
    if (
      node.nodeName === 'ink-text' &&
      width > 0 &&
      height > 0 &&
      !output.isRectVisible(x, y, width, height)
    ) {
      nodeCache.delete(node);
      node.dirty = false;
      return;
    }

    if (node.nodeName === 'ink-raw-ansi') {
      // 预渲染的 ANSI 内容。生产方已按宽度折行并
      // 发出了终端就绪的转义码。跳过压缩、测量、折行和
      // 样式重新应用——output.write() 会直接把 ANSI 解析进单元格。
      const text = node.attributes['rawText'] as string;
      if (text) {
        output.write(x, y, text);
      }
    } else if (node.nodeName === 'ink-text') {
      // 部分可见的长块在每个滚动/流式帧都会移动。
      // 节点 blit 无法在新的 y 复用它，但其预处理行可以。
      // 保留一份当前准备结果，独立于共享的换行 LRU
      // （单个大型工具/代码块本身就可能溢出该缓存）。
      const maxWidth = Math.min(getMaxWidth(yogaNode), output.width - x);
      const paddingNode = node.childNodes[0]?.yogaNode;
      const paddingLeft = paddingNode?.getComputedLeft() ?? 0;
      const paddingTop = paddingNode?.getComputedTop() ?? 0;
      const decoration = node.style.decoration;
      // 受约束的 flex 列可以将文本节点的高度挤压到其
      // 折行后的行数。绘制每一行会溢出到那些行中，即
      // 为后续兄弟节点保留的布局（重叠段落和
      // 表）；将绘制裁剪到布局实际分配的行。
      const reservedRows = Math.max(0, Math.round(height));
      const prepared = textPaintCache.get(node);
      const currentRaw = rawTextOfNode(node);
      if (
        prepared !== undefined &&
        prepared.source === currentRaw &&
        prepared.maxWidth === maxWidth &&
        prepared.background === inheritedBackgroundColor &&
        prepared.paddingLeft === paddingLeft &&
        prepared.paddingTop === paddingTop &&
        prepared.decoration === decoration
      ) {
        if (reservedRows > 0) {
          output.write(
            x,
            y,
            prepared.text,
            prepared.softWrap,
            prepared.lines.length > reservedRows
              ? prepared.lines.slice(0, reservedRows)
              : prepared.lines,
          );
          pushNoSelectRuns(output, x, y, prepared.noSelectRuns);
        }
      } else if (decoration !== undefined) {
        if (reservedRows > 0) {
          paintDecoratedTextNode(
            node,
            x,
            y,
            output,
            maxWidth,
            paddingLeft,
            paddingTop,
            decoration,
            inheritedBackgroundColor,
          );
        }
      } else {
        const segments = squashTextNodesToSegments(
          node,
          inheritedBackgroundColor ? { backgroundColor: inheritedBackgroundColor } : undefined,
        );

        // 首先获取纯文本以检查是否需要换行
        const plainText = segments.map((s) => s.text).join('');

        if (plainText.length > 0 && reservedRows > 0) {
          // 使用与测量相同的内容约束，而不是取整后的
          // 像素网格盒子。屏幕外溢出仍会在终端边缘裁剪。
          const textWrap = node.style.textWrap ?? 'wrap';

          // 检查是否需要换行
          const needsWrapping = widestLine(plainText) > maxWidth;

          let text: string;
          let softWrap: SoftWrapFlag[] | undefined;
          if (needsWrapping && segments.length === 1) {
            // 单片段：先对纯文本折行，再对每一行应用样式
            const segment = segments[0]!;
            const w = wrapWithSoftWrap(plainText, maxWidth, textWrap);
            softWrap = w.softWrap;
            text = w.wrapped
              .split('\n')
              .map((line) => {
                let styled = applyTextStyles(line, segment.styles);
                // 按行应用 OSC 8 超链接，使每一行独立
                // 可点击。output.ts 按换行拆分并逐个 tokenize
                // 单独每一行，因此围绕整个块的单个包装器
                // 只会将超链接应用于第一行。
                if (segment.hyperlink) {
                  styled = wrapWithOsc8Link(styled, segment.hyperlink);
                }
                return styled;
              })
              .join('\n');
          } else if (needsWrapping) {
            // 带折行的多片段：先对纯文本折行，再重新应用
            // 根据字符位置确定每个段的样式。这保留了
            // 逐段样式，即使文本跨行换行。
            const w = wrapWithSoftWrap(plainText, maxWidth, textWrap);
            softWrap = w.softWrap;
            const charToSegment = buildCharToSegmentMap(segments);
            text = applyStylesToWrappedText(
              w.wrapped,
              segments,
              charToSegment,
              plainText,
              textWrap === 'wrap-trim',
              softWrap,
            );
            // 超链接在 applyStylesToWrappedText 中按文本段处理，通过
            // wrapWithOsc8Link，类似样式按文本段应用的方式。
          } else {
            // 无需换行：直接应用样式
            text = segments
              .map((segment) => {
                let styledText = applyTextStyles(segment.text, segment.styles);
                if (segment.hyperlink) {
                  styledText = wrapWithOsc8Link(styledText, segment.hyperlink);
                }
                return styledText;
              })
              .join('');
          }

          text = applyPaddingToText(node, text, softWrap);

          const lines = text.split('\n');
          textPaintCache.set(node, {
            maxWidth,
            background: inheritedBackgroundColor,
            paddingLeft,
            paddingTop,
            source: currentRaw,
            text,
            lines,
            softWrap,
            decoration: undefined,
            noSelectRuns: undefined,
          });
          output.write(
            x,
            y,
            text,
            softWrap,
            lines.length > reservedRows ? lines.slice(0, reservedRows) : lines,
          );
        }
      }
    } else if (node.nodeName === 'ink-image' && imageAdmitted && output.terminalImagesEnabled) {
      // Kitty 放置使用极端的负 z-index，以便后续终端
      // 单元格可以覆盖它们。带颜色的祖先已经填充了此
      // 矩形，不过，那些非默认背景的单元格也会隐藏
      // 图像本身。仅将图像拥有的单元格替换为默认
      // 背景空格；布局和周围继承的颜色保持完好。
      //
      // Sixel 反而将光栅绘制在单元格之上，因此其底层可能
      // （并且必须）携带 surface 背景：光栅会覆盖那些
      // 单元格，而终端默认空白会显示为黑洞
      // 光栅漏掉单元格的任何位置——右侧的宽高比取整
      // 边缘，或被抑制的放置，其单元格该帧不再
      // 重绘。
      const rawImageWidth = Math.floor(width);
      const rawImageHeight = Math.floor(height);
      const imageWidth = Number.isFinite(rawImageWidth) ? Math.max(0, rawImageWidth) : 0;
      const imageHeight = Number.isFinite(rawImageHeight) ? Math.max(0, rawImageHeight) : 0;
      // Sixel 仅在放置具有……时才将光栅绘制在单元格之上
      // 用于合成的背景色。透明放置（无
      // 背景）改为保留 Kitty 规则：空白单元格，因此壁纸
      // 或半透明终端在墨迹周围透出。
      const backingColor = output.opaqueImageBacking
        ? (output.imagePlacementBackground(node) as Color | undefined)
        : undefined;
      const imageLine = ' '.repeat(imageWidth);
      const fillLine =
        backingColor === undefined
          ? imageLine
          : applyTextStyles(imageLine, { backgroundColor: backingColor });
      output.write(Math.floor(x), Math.floor(y), Array(imageHeight).fill(fillLine).join('\n'));
      output.imageBacking(node);
      for (const child of node.childNodes) {
        if (child.nodeName !== '#text') dropSubtreeCache(child as DOMElement);
      }
    } else if (node.nodeName === 'ink-box' || node.nodeName === 'ink-image') {
      const boxBackgroundColor =
        node.style.backgroundColor ?? occlusionBackground ?? inheritedBackgroundColor;

      // 将此盒的区域标记为不可选择（全屏文本
      // 选择）。noSelect 操作在……中的 blit/写入之后应用
      // output.get()，因此无论渲染进……什么，这都会胜出
      // 该区域。在干净子树路径上，blitRegion 保留
      // 与从 prevScreen 复制的单元格并列的 noSelect 位图。
      //
      // 'from-left-edge' 从第 0 列开始扩展排除，使任何
      // 上游缩进（工具前缀、树线）也被覆盖
      // — 跨 diff 装订线的多行拖动不应拾取
      // `  ⎿  ` 前缀位于第 0 行，或其下方的空白单元格位于第 1+ 行。
      if (node.style.position === 'absolute' && paintsOwnRect(node)) {
        output.selectionOcclusion(
          {
            x: Math.floor(x),
            y: Math.floor(y),
            width: Math.floor(width),
            height: Math.floor(height),
          },
          paneIdsForSurface(node),
        );
      }
      if (node.style.selectionPane !== undefined) {
        output.selectionPane(
          {
            x: Math.floor(x),
            y: Math.floor(y),
            width: Math.floor(width),
            height: Math.floor(height),
          },
          node.style.selectionPane,
          node.style.selectionPaneViewport,
        );
      }
      if (node.style.noSelect) {
        const boxX = Math.floor(x);
        const fromEdge = node.style.noSelect === 'from-left-edge';
        output.noSelect({
          x: fromEdge ? 0 : boxX,
          y: Math.floor(y),
          width: fromEdge ? boxX + Math.floor(width) : Math.floor(width),
          height: Math.floor(height),
        });
      }

      const overflowX = node.style.overflowX ?? node.style.overflow;
      const overflowY = node.style.overflowY ?? node.style.overflow;
      const clipHorizontally = overflowX === 'hidden' || overflowX === 'scroll';
      const clipVertically = overflowY === 'hidden' || overflowY === 'scroll';
      const isScrollY = overflowY === 'scroll';

      const needsClip = clipHorizontally || clipVertically;
      let y1: number | undefined;
      let y2: number | undefined;
      if (needsClip) {
        const x1 = clipHorizontally ? x + yogaNode.getComputedBorder(LayoutEdge.Left) : undefined;

        const x2 = clipHorizontally
          ? x + yogaNode.getComputedWidth() - yogaNode.getComputedBorder(LayoutEdge.Right)
          : undefined;

        y1 = clipVertically ? y + yogaNode.getComputedBorder(LayoutEdge.Top) : undefined;

        y2 = clipVertically
          ? y + yogaNode.getComputedHeight() - yogaNode.getComputedBorder(LayoutEdge.Bottom)
          : undefined;

        output.clip({ x1, x2, y1, y2 });
      }

      if (isScrollY) {
        // 滚动容器遵循 ScrollBox 组件结构：
        // 单个 flexShrink:0 的 content-wrapper 子节点（不会收缩
        // 以适配），其子节点是可滚动项。scrollHeight
        // 来自包装器的固有 Yoga 高度。该包装器被
        // 渲染时其 Y 平移 -scrollTop；其子节点
        // 对照可见窗口进行剔除。
        const padTop = yogaNode.getComputedPadding(LayoutEdge.Top);
        const innerHeight = Math.max(
          0,
          (y2 ?? y + height) - (y1 ?? y) - padTop - yogaNode.getComputedPadding(LayoutEdge.Bottom),
        );

        const content = node.childNodes.find((c) => (c as DOMElement).yogaNode) as
          DOMElement | undefined;
        const contentYoga = content?.yogaNode;
        // scrollHeight 是内容包装器的固有高度。
        // 不要添加 getComputedTop() —— 那是包装器的偏移
        // 位于视口内（等于滚动容器的
        // paddingTop），且 innerHeight 已减去内边距，因此
        // 包含它会重复计算内边距并夸大 maxScroll。
        let scrollHeight = contentYoga?.getComputedHeight() ?? 0;
        // 防御性范围下限：包装器的 Yoga 高度可能少一行
        // 小于其子节点布局后的范围（引擎的 flex-basis
        // 测量缓存与子节点最终子树布局可能相差
        // 一行——在恢复长会话时测得：wrapper 286，而
        // 最后一行的底部位于 287，在强制重新布局中保持稳定）。
        // 偏小的 scrollHeight 将 maxScroll 钳制到真实底部之下，因此
        // sticky 固定会把视口停高一行，尾行被剔除
        // 贴着视口边缘——永久不可见且不可达
        // （任何滚动位置都不会显示它；用户失去最新的
        // 消息）。子节点的真实范围是权威下限。
        // O(direct children)——窗口化列表使其很小，且
        // 绘制器紧接着遍历相同的节点。
        if (content !== undefined) {
          for (const child of content.childNodes) {
            const childYoga = (child as DOMElement).yogaNode;
            if (childYoga === undefined) continue;
            const bottom = childYoga.getComputedTop() + childYoga.getComputedHeight();
            if (bottom > scrollHeight) scrollHeight = bottom;
          }
        }
        // 在覆盖之前捕获之前的滚动边界——到底部
        // 跟随检查与上一帧的最大值比较。
        const prevScrollHeight = node.scrollHeight ?? scrollHeight;
        const prevViewportHeight = node.scrollViewportHeight;
        const prevInnerHeight = prevViewportHeight ?? innerHeight;
        const prevViewportTop = node.scrollViewportTop;
        node.scrollHeight = scrollHeight;
        node.scrollViewportHeight = innerHeight;
        // 视口高度变化是唯一没有滚动通知的几何变化
        // 覆盖：盒子上方/下方的界面挂载或卸载（胶囊、
        // 固定标题、回顾行）或终端改变行数 —
        // 视口调整大小且无滚动增量、无粘性翻转，
        // 而根据 handle 边界绘制的订阅者仍持有
        // 上一过程的几何。仅在真正的过渡时触发
        // 在两次过程之间：第一帧（`undefined`）没有观察到
        // 变化，且 scrollTop/scrollViewportTop 的移动在……上被排除
        // 用途（见 DOMElement.onViewportHeightChange）。在……中调用
        // 渲染阶段，如同下方的 onStickyRestore。
        if (prevViewportHeight !== undefined && prevViewportHeight !== innerHeight) {
          node.onViewportHeightChange?.();
        }
        // 可滚动区域（在……内）的绝对屏幕缓冲区行
        // padding）开始。通过 ScrollBoxHandle.getViewportTop() 暴露，以便
        // 拖拽滚动可以检测拖拽何时离开滚动视口。
        const boxY = y1 ?? y;
        const boxDeltaY = node.scrollBoxY === undefined ? 0 : boxY - node.scrollBoxY;
        node.scrollBoxY = boxY;
        node.scrollViewportTop = boxY + padTop;
        // 视口边缘变化但没有滚动增量（chrome 挂载/卸载
        // 围绕盒子）——记录以供 ink.tsx 中的选区平移使用。
        // prevViewportTop 已定义 ⇒ 上一帧写入了两个边界，因此
        // prevInnerHeight 是该帧的真实高度（?? 回退仅
        // 在首帧触发，prevViewportTop 检查会跳过它）。
        const viewportBottom = node.scrollViewportTop + innerHeight - 1;
        const screenRowOffset =
          prevViewportTop !== undefined &&
          classifyViewportChange(
            prevViewportTop,
            prevViewportTop + prevInnerHeight - 1,
            node.scrollViewportTop,
            viewportBottom,
          ) === 'translate'
            ? node.scrollViewportTop - prevViewportTop
            : boxDeltaY;
        if (
          prevViewportTop !== undefined &&
          (node.scrollViewportTop !== prevViewportTop ||
            viewportBottom !== prevViewportTop + prevInnerHeight - 1)
        ) {
          const prevViewportBottom = prevViewportTop + prevInnerHeight - 1;
          const kind = classifyViewportChange(
            prevViewportTop,
            prevViewportBottom,
            node.scrollViewportTop,
            viewportBottom,
          );
          viewportResizes.push({
            delta: 0,
            viewportTop: prevViewportTop,
            viewportLeft: Math.floor(x),
            viewportRight: Math.floor(x + width) - 1,
            viewportBottom: prevViewportBottom,
            kind,
            boxDeltaY,
            rowDelta: kind === 'translate' ? node.scrollViewportTop - prevViewportTop : 0,
            prevTop: prevViewportTop,
            prevBottom: prevViewportBottom,
            top: node.scrollViewportTop,
            bottom: viewportBottom,
          });
        }

        const maxScroll = Math.max(0, scrollHeight - innerHeight);
        // scrollAnchor：滚动使锚定元素的顶部位于
        // 视口顶部（加上偏移）。Yoga 是最新的——相同的 calculateLayout
        // 刚刚生成 scrollHeight 的那一趟。确定性替代方案
        // 到 scrollTo(N)，它固化的数字因节流的……而过期
        // 渲染；元素 ref 将读取推迟到现在。一次性对齐。
        // 之前的一个缓动定位版本（在约 5 帧内按比例排空）
        // 移动了 scrollTop 而未触发 React 的 notify → 父级的量化
        // store 快照从未更新 → StickyTracker 获得过期的范围 props
        // → firstVisible 错误。另外：SCROLL_MIN_PER_FRAME=4 配合 snap-at-1
        // 在 delta=2 时永远乒乓。平滑需要排空结束通知
        // 管道；先发布即时版本。stickyScroll 会覆盖。
        if (node.scrollAnchor) {
          const anchorTop = node.scrollAnchor.el.yogaNode?.getComputedTop();
          if (anchorTop != null) {
            node.scrollTop = anchorTop + node.scrollAnchor.offset;
            node.pendingScrollDelta = undefined;
            node.scrollFollowPending = false;
            node.scrollPaintedTop = undefined;
          }
          node.scrollAnchor = undefined;
        }
        // 底部跟随。位置性：如果 scrollTop 位于（或越过）
        // 之前的最大值，固定到新的最大值。滚走 → 停止跟随；
        // 滚回（或 scrollToBottom/sticky 属性）→ 恢复。sticky
        // 标志在冷启动时按位或进来（首次布局前 scrollTop=0）
        // 以及从远处 scrollToBottom（标志在 scrollTop 移动前设置）
        // — 命令式字段优先于属性，以便
        // scrollTo/scrollBy 可以打破粘性。pendingDelta<0 保护：
        // 不要在内容竞相涌入时取消进行中的向上滚动。
        // 在跟随之前捕获 scrollTop，以便 ink.tsx 可以平移任何
        // 按相同增量处理活动文本选区（原生终端行为：
        // 视图继续滚动，高亮随文本向上移动）。
        const scrollTopBeforeFollow = node.scrollTop ?? 0;
        const sticky = node.stickyScroll ?? Boolean(node.attributes['stickyScroll']);
        const prevMaxScroll = node.scrollPrevMax ?? Math.max(0, prevScrollHeight - prevInnerHeight);
        // 位置检查仅在内容增长时有效——虚拟化可能
        // 暂时收缩 scrollHeight（尾部卸载 + 过期 heightCache
        // spacer）使 scrollTop >= prevMaxScroll 因产物而非
        // 因为用户在底部。
        const grew = scrollHeight >= prevScrollHeight;
        // 收缩帧是测量产物，不是真实内容丢失：
        // 跟随它（或钳制到其更小的 maxScroll）会把一个
        // 显式滚离的视图向上 — 当……时一路到 0
        // 瞬态测量低于视口。冻结
        // 该帧的位置；下一次增长帧会重新校验它。
        const shrunk = scrollHeight < prevScrollHeight;
        // 只有真正增长（或已稳定的测量）才刷新可信的
        // 位置性底部检查使用的 maxScroll——否则
        // 产物收缩之后的帧会与收缩后的
        // maxScroll 并把滚动中的视图猛拉到底部（opentui #709：
        // 内容尺寸变化不得重置手动滚动状态）。
        if (!shrunk) node.scrollPrevMax = maxScroll;
        // 位置在底部也会在无增长帧触发，当
        // 滚动位置已经处于 maxScroll：一次向下滚轮
        // 恰好落在底部会重新钉住跟随（并恢复
        // 下方的 stickyScroll），以便“N 条新消息”胶囊在……后清除
        // 用户滚回底部——否则 sticky 会一直失效到下一次
        // 内容增长，而空闲流会让胶囊卡住。
        // `followBottom={false}` 让列表退出位置钉住，同时
        // 保持显式滚动（及显式 stickyScroll）不变。
        const followBottom =
          node.attributes['followBottom'] !== false && node.attributes['followBottom'] !== 'false';
        const atBottom =
          sticky ||
          (followBottom &&
            scrollTopBeforeFollow >= prevMaxScroll &&
            (grew || scrollTopBeforeFollow >= maxScroll));
        if (atBottom && (node.pendingScrollDelta ?? 0) >= 0 && !shrunk) {
          node.scrollTop = maxScroll;
          node.pendingScrollDelta = undefined;
          // 同步标志，使 useVirtualScroll 的 isSticky() 与位置
          // 状态——sticky 已坏但位于底部（滚轮抖动、点击选择
          // 在最大值）否则会让 useVirtualScroll 的钳制保持
          // 视口落后于新的流式内容。scrollTo/scrollBy 设置
          // false；这会恢复 true，与 scrollToBottom() 的效果相同。
          // 仅当 (a) 位置在底部且 (b) 标志
          // 被 scrollTo/scrollBy 显式打破（===false）。当
          // 未定义（从未由用户操作设置）时不要动它——设置它
          // 会使粘性标志默认开启并锁定
          // 直接写入 scrollTop（例如 alt-screen-perf 测试）。
          if (node.stickyScroll === false && scrollTopBeforeFollow >= prevMaxScroll) {
            node.stickyScroll = true;
            node.onStickyRestore?.();
          }
        }
        // 选择跟随记录在下方的绘制钳制之后：
        // 请求的 scrollTop 可能超前于已挂载窗口，且
        // 按请求增量平移选区会捕获
        // 仍在屏幕上的（重复的复制行）。
        // 排空 pendingScrollDelta。原生终端（按比例突发
        // 事件）使用按比例 drain；xterm.js（VS Code、稀疏事件 +
        // 应用侧加速曲线）使用自适应小步 drain。isXtermJs()
        // 取决于异步 XTVERSION 探测，但到此运行的时候
        // （pendingScrollDelta 只由滚轮事件设置，在……之后 >>50ms
        // 启动）探测已解析 — 与……相同的时间保证
        // 滚轮加速曲线所依赖的。
        let cur = node.scrollTop ?? 0;
        // 显式跳转会重置 scrollPaintedTop。在……之后解析其基线
        // 锚点/底部定位，但在同批次滚轮被排空之前。
        // 与绘制钳制保持一致：归一化负锚点不算滚动。
        const followOrigin =
          node.scrollPaintedTop === undefined
            ? Math.max(0, shrunk && !sticky ? cur : Math.min(cur, maxScroll))
            : scrollTopBeforeFollow;
        const pending = node.pendingScrollDelta;
        const cMin = node.scrollClampMin;
        const cMax = node.scrollClampMax;
        // 单边钳制是有效的：粘性虚拟化仅设置
        // 最小值（sticky->manual 过渡期间的向上滚动保护）
        // 并为底部跟随保留最大值为开放状态。
        if (pending !== undefined && pending !== 0) {
          // 排空即使越过钳制也会继续 — 下方的渲染钳制
          // 无论如何都将视觉保持在挂载边缘。硬停止
          // 在此会导致走走停停的抖动：排空触边 → 暂停 → React
          // 提交 → 钳制放宽 → 排空恢复 → 又到边缘。让它
          // scrollTop 平滑推进而钳制滞后，会带来连续的
          // 以 React 提交速率进行视觉滚动（钳制每……追上
          // 提交）。但当已经超过钳制值时限制排空，以便
          // scrollTop 不会领先已挂载范围 5000 行
          // （否则滑动上限需要 200 次提交才能追上 = 漫长的
          // 边缘处感知到的停顿）。越过钳制的排空上限约 4 行/
          // 帧，大致匹配 React 的滑动速率，使间隙保持
          // 有界，且输入停止后追赶很快。
          const pastClamp =
            (pending < 0 && cMin !== undefined && cur < cMin) ||
            (pending > 0 && cMax !== undefined && cur > cMax);
          const eff = pastClamp ? Math.min(4, innerHeight >> 3) : innerHeight;
          cur += isXtermJsHost()
            ? drainAdaptive(node, pending, eff)
            : drainProportional(node, pending, eff);
        } else if (pending === 0) {
          // 相反的 scrollBy 调用抵消为零 — 清除，以免我们
          // 调度无限循环的空操作排空帧。
          node.pendingScrollDelta = undefined;
        }
        // 在收缩帧上保留帧前位置（测量
        // 产物），而不是钳制到收缩后的 maxScroll —
        // 钳制会在内容重新增长后仍保留该拉扯。
        // 例外：STICKY 视图必须保持固定在底部。一次宽度
        // 变更会清除 MessageList 的行高缓存，使
        // 估算的 scrollHeight；冻结收缩前的 scrollTop 然后
        // 会把它停在缩小后全部内容之外——每个子节点都被剔除且
        // 该帧只绘制底部边框。加上调整大小的擦除
        // （needsEraseBeforePaint）最终会变成纯空白屏幕，
        // 只有输入框，且空闲应用不会产生后续帧
        // 来治愈它（用户报告的窗格宽度抖动导致的全屏丢失——
        // issue #421；repro-resize-blank）。将粘性视图钳制到收缩后的
        // maxScroll 正是其契约 —— 显示底部。
        let scrollTop = Math.max(0, shrunk && !sticky ? cur : Math.min(cur, maxScroll));
        // 虚拟滚动钳制：如果 scrollTop 越过了当前已挂载的
        // 范围（在 React 重渲染前突发 PageUp），则在……边缘渲染
        // 已挂载的子节点而不是空白间隔。不要写回
        // node.scrollTop——钳制值仅用于本次绘制；真实
        // scrollTop 保持不变，以便 React 的下次提交看到目标并挂载
        // 正确的范围。此处不调度 scrollDrainNode 可保持
        // 钳制被动——React 的 commit → resetAfterCommit → onRender 会
        // 用新边界再次绘制。
        // 将两个边界都限制在 maxScroll：钳制边界来自
        // MessageList 的高度估算值，而 maxScroll 来自
        // 该帧的实际 Yoga 高度。宽度变化会重置估算
        // （行高缓存清除），而过期的边界可能指向……之外
        // 收缩的内容底部——绘制视口随后完全位于
        // 低于内容，且每个子节点都被剔除为空白（粘性
        // 全屏丢失——问题 #421；repro-resize-blank）。不存在任何可渲染内容
        // 低于 maxScroll，无论估算值如何声称。
        const clamped = Math.max(
          Math.min(cMin ?? -Infinity, maxScroll),
          Math.min(scrollTop, Math.min(cMax ?? Infinity, maxScroll)),
        );
        node.scrollTop = scrollTop;
        // 钳制触及顶部/底部会消费任何余量。设置 drainPending
        // 仅在钳制后执行，以免调度无用的空操作帧。
        if (scrollTop !== cur) node.pendingScrollDelta = undefined;
        if (node.pendingScrollDelta !== undefined) scrollDrainNode = node;
        // 选择跟随：按本帧实际绘制的内容平移，
        // 而不是请求的 scrollTop。虚拟滚动钳制可能保持
        // 绘制在挂载窗口边缘数帧，而
        // 排空运行；延迟的剩余部分会在……的那一帧发出
        // 绘制追赶，恰好一次（scrollFollowPending）。
        const nominalDelta = scrollTop - followOrigin;
        const previousPaintedTop = node.scrollPaintedTop ?? followOrigin;
        if (nominalDelta !== 0) node.scrollFollowPending = true;
        // 跳转本身也可能落在挂载钳制之后。只有进度
        // 在其基线与滚轮目标之间的部分属于新的
        // 跟随；追上跳跃不得成为延迟的滚轮债务。
        const followedTop =
          clamped < Math.min(previousPaintedTop, scrollTop) ||
          clamped > Math.max(previousPaintedTop, scrollTop)
            ? previousPaintedTop
            : clamped;
        const paintedDelta = followedTop - previousPaintedTop;
        node.scrollPaintedTop = followedTop;
        if (node.scrollFollowPending && paintedDelta !== 0) {
          const followVpTop = node.scrollViewportTop ?? 0;
          followScrolls.push({
            delta: paintedDelta,
            viewportTop: followVpTop,
            viewportLeft: Math.floor(x),
            viewportRight: Math.floor(x + width) - 1,
            viewportBottom: followVpTop + innerHeight - 1,
            screenRowOffset,
          });
        }
        // 绘制位置追上了请求位置，drain 已完成
        // 空：没有延迟的选区增量残留。显式跳转重置
        // 基线，因此只有之后的滚轮才能建立新的跟随欠量。
        if (
          node.scrollFollowPending &&
          clamped === scrollTop &&
          (node.pendingScrollDelta ?? 0) === 0
        ) {
          node.scrollFollowPending = false;
        }
        // 几何取证（#421/#433）：决定此节点位置的所有
        // 视口已绘制——在所有钳制之后捕获，以便追踪显示
        // 最终的 renderScrollTop，而非请求的值。
        if (GEOMETRY_TRACE_ENABLED) {
          noteScrollGeometry({
            sticky,
            shrunk,
            grew,
            atBottom,
            scrollTopBeforeFollow,
            cur,
            scrollTop,
            renderScrollTop: clamped,
            scrollHeight,
            prevScrollHeight,
            innerHeight,
            maxScroll,
            prevMaxScroll,
            clampMin: cMin ?? null,
            clampMax: cMax ?? null,
          });
        }
        // 恰好落在底部的手动滚动会重新固定 sticky
        // 立即在本帧——上方的跟随块恢复只
        // 在后续帧发生时触发，但空闲流（轮次结束、
        // 无 tick）不产生任何内容，导致粘性失效且
        // 新消息胶囊卡在峰值计数。只恢复标志
        // 被 scrollTo/scrollBy 显式打破的（=== false）；
        // 收缩产物帧和仍在排空的滚动被排除。
        // `followBottom={false}` 在此也退出：显式滚动
        // 落在底部（包括 maxScroll 为 0 的适配列表）
        // 不得重新启用 :1637 刚刚禁用的位置性跟随。
        if (
          followBottom &&
          !shrunk &&
          node.stickyScroll === false &&
          node.pendingScrollDelta === undefined &&
          scrollTop >= maxScroll
        ) {
          node.stickyScroll = true;
          node.onStickyRestore?.();
        } else if (pending !== undefined && node.pendingScrollDelta === undefined) {
          // 排空和边界钳制会在句柄的输入……之后修改它
          // 通知。发布一次稳定后的位置，以便虚拟
          // 窗口可以收紧，而无需依赖无关的 React tick。
          // 底部重新钉住已经通知了上面相同的订阅者。
          node.onScrollDrainEnd?.();
        }
        scrollTop = clamped;

        if (content && contentYoga) {
          // 计算内容包装器的绝对渲染位置，考虑滚动
          // 应用偏移，然后带剔除地渲染其子节点。
          const contentX = x + contentYoga.getComputedLeft();
          const contentY = y + contentYoga.getComputedTop() - scrollTop;
          // layoutShifted 检测缺口：当 scrollTop 移动 >= 视口
          // 高度（批量 PageUp、快速滚轮），每个可见子节点都会获得
          // 被剔除（缓存丢弃），且每个新可见的子节点都没有
          // 缓存 — 因此子节点的 positionChanged 检查无法触发。
          // 内容包装器的缓存 y（编码了 -scrollTop）是
          // 唯一存活以见证滚动的节点。
          const contentCached = nodeCache.get(content);
          let hint: ScrollHint | null = null;
          if (!SCROLL_BLIT_FAST_PATH && contentCached && contentCached.y !== contentY) {
            // 快路径关闭：内容位移了但稳定区不能沿用上帧像素，声明"布局变了"
            // 让下游走全量重绘（见 SCROLL_BLIT_FAST_PATH）。
            layoutShifted = true;
          } else if (contentCached && contentCached.y !== contentY) {
            // delta = newScrollTop - oldScrollTop（正数 = 向下滚动）。
            // 如果容器本身未移动，则捕获 DECSTBM 提示
            // 且移动适合视口之内 — 否则走完整
            // 无论如何都需要重写，layoutShifted 仍是回退。
            const delta = contentCached.y - contentY;
            const regionTop = Math.floor(y + contentYoga.getComputedTop());
            const regionBottom = regionTop + innerHeight - 1;
            // DECSTBM + SU/SD 滚动整个终端行 —— ANSI 没有
            // 列作用域的硬件滚动 — 而此快速路径的边缘
            // 重绘仅覆盖盒自身的 x 范围。模型侧的
            // 下方的移动因此是列作用域限于该盒子的：两侧
            // 在 next.screen 中保留正确的单元格，log-update 模拟
            // 上一帧的全宽硬件滚动，而
            // 移动操作的全宽损坏使帧差异比较
            // 两侧单元格并将它们写回终端。（在此之前
            // 模型移动的作用域也是全宽的，因此 prev 和 next
            // 对被移位的两侧达成一致，没有任何东西修复它们，且
            // 损坏一直存在 — 所报告的 "滚动 agents 面板会破坏
            // 分隔线接缝和聊天列"。）两侧修复的代价
            // O(绘制的两侧单元格)，因此硬件路径只在……时才值得
            // 而两侧几乎为空（空白页面边距、1-2
            // 列装订线轨道）；宽的已绘制侧翼（兄弟列
            // 在拆分时）走下方的完整路径，会重绘整个盒子
            // 裁剪到自身边界。
            const flankColumns = prevScreen
              ? countPaintedFlankColumns(
                  prevScreen,
                  regionTop,
                  regionBottom,
                  Math.floor(x),
                  Math.floor(x) + Math.floor(width),
                )
              : Number.MAX_SAFE_INTEGER;
            const inBoxScroll =
              cached?.y === y &&
              cached.height === height &&
              innerHeight > 0 &&
              Math.abs(delta) < innerHeight;
            if (inBoxScroll && flankColumns <= DECSTBM_MAX_FLANK_COLUMNS) {
              hint = { top: regionTop, bottom: regionBottom, delta };
              scrollHint = hint;
            } else if (!inBoxScroll) {
              layoutShifted = true;
            }
          }
          // 快速路径：滚动（已捕获提示）且 prevScreen 可用。
          // 将 prevScreen 的滚动区域 blit 到 next.screen，原地移动
          // 按增量（镜像 DECSTBM），然后只渲染边缘行。该
          // 嵌套裁剪使子节点写入不进入稳定行——一个高子节点
          // 跨越 edge+stable 的仍会渲染，但 stable 单元格
          // 裁剪，保留 blit。避免重新渲染每个可见
          // 子节点（对长的语法高亮转录代价高昂）。
          //
          // 当 content.dirty（例如……底部的流式文本
          // 滚动），我们仍使用快速路径——脏子节点几乎
          // 始终位于边缘行（底部，新内容出现的位置）。
          // 边缘渲染之后，稳定行中的任何脏子节点都
          // 在第二遍重新渲染，以避免显示过期的 blit
          // 内容。
          //
          // 防护：快速路径只处理纯滚动或底部追加。
          // 子节点移除/插入会以某种方式改变内容高度，
          // 与滚动增量不匹配 — 回退到完整路径，以便
          // 被移除的子节点不留下过期单元格，且被移动的兄弟节点
          // 在其新位置渲染。
          const scrollHeight = contentYoga.getComputedHeight();
          const prevHeight = contentCached?.height ?? scrollHeight;
          const heightDelta = scrollHeight - prevHeight;
          // 注意：向上滚动 + 流式增长（delta < 0, heightDelta > 0）
          // 故意留在快速路径之外。虚拟化移动
          // 同一帧上的 topPad 间隔符（每个已挂载行的 yogaTop
          // 偏移），因此追加内容的屏幕映射无法从
          // 基于 prevHeight - 加宽的边缘区域会漏掉行并留下
          // 将陈旧副本 blit 到新副本旁边（内容重复）。
          // 上游观察到同类缺陷（"内容渗出
          // 在向上滚动 + 流式传输期间通过”）并选择了完整路径。
          const safeForFastPath =
            !hint || heightDelta === 0 || (hint.delta > 0 && heightDelta === hint.delta);
          const graphicsInScrollRegion =
            hint !== null &&
            output.hasPreviousImageInRegion(
              Math.floor(x),
              hint.top,
              Math.floor(width),
              hint.bottom - hint.top + 1,
            );
          // 捕获提示时上方会设置 scrollHint。如果 safeForFastPath
          // 为 false 时，完整路径渲染的 next.screen 与……不匹配
          // DECSTBM 偏移——发出 DECSTBM 会留下陈旧行（表现为
          // 向上滚动 + 流式期间内容渗漏）。清除它。
          if (!safeForFastPath || graphicsInScrollRegion) scrollHint = null;
          if (hint && prevScreen && safeForFastPath && !graphicsInScrollRegion) {
            const { top, bottom, delta } = hint;
            const rawW = Math.floor(width);
            const w = Number.isFinite(rawW) ? Math.max(0, rawW) : 0;
            output.blit(prevScreen, Math.floor(x), top, w, bottom - top + 1);
            // 完整行携带软换行元数据及其单元格。一个窄的
            // 列会使两侧的行元数据保持活跃；差异会修复
            // 终端滚动整行后的那些侧翼。
            if (Math.floor(x) === 0 && w === output.width) {
              output.shift(top, bottom, delta);
            } else {
              output.shift(top, bottom, delta, Math.floor(x), w);
            }
            // 边缘行：新内容进入视口。
            const edgeTop = delta > 0 ? bottom - delta + 1 : top;
            const edgeBottom = delta > 0 ? bottom : top - delta - 1;
            output.clear({
              x: Math.floor(x),
              y: edgeTop,
              width: w,
              height: edgeBottom - edgeTop + 1,
            });
            output.clip({
              x1: undefined,
              x2: undefined,
              y1: edgeTop,
              y2: edgeBottom + 1,
            });
            // 在第一次遍历前快照脏子节点 —— 第一次
            // 过程会清除脏标志，而跨越边缘的子节点会
            // 没有此快照时第二遍会遗漏。
            const dirtyChildren = content.dirty
              ? new Set(content.childNodes.filter((c) => (c as DOMElement).dirty))
              : null;
            renderScrolledChildren(
              content,
              output,
              contentX,
              contentY,
              hasRemovedChild,
              undefined,
              // 在子节点局部坐标中剔除到边缘（contentY 偏移的逆）。
              edgeTop - contentY,
              edgeBottom + 1 - contentY,
              boxBackgroundColor,
              true,
            );
            output.unclip();

            // 第二遍：重新渲染稳定行中其屏幕
            // 位置与移动放置它们旧像素的位置不匹配。
            // 覆盖两种情况：
            //   1. 脏子节点——它们的内容已变，blit 的像素是
            //      无论位置如何都会过时。
            //   2. 清理中间增长点下方的子节点 — 当一个脏的
            //      其上方的兄弟节点增长时，它们的 yogaTop 增加但
            //      scrollTop 增加相同的量（粘性），因此它们的
            //      screenY 是恒定的。移动把它们的旧像素移到了
            //      screenY-delta（错误）；它们应停留在 screenY。没有
            //      这一点，位于偏移位置的 spinner/tmux-monitor 幽灵
            //      在流式传输期间（例如三重 spinner、胶囊重复）。
            //   对于底部追加（常见情况），所有干净子节点都
            //   增长点上方；它们的 screenY 减少了 delta，且
            //   移动将它们放在了正确位置 — 此处跳过，快速
            //   路径保留。
            if (dirtyChildren) {
              const edgeTopLocal = edgeTop - contentY;
              const edgeBottomLocal = edgeBottom + 1 - contentY;
              const spaces = ' '.repeat(w);
              // 跟踪目前迭代的子节点累计高度变化。
              // 干净子节点的 yogaTop 不变当且仅当此值为零（无
              // 其上方的兄弟节点增长/收缩/挂载）。当为零时，跳过
              // 检查 cached.y−delta === screenY 化简为 delta === delta
              // （恒真）→ 跳过且不读取 yoga。恢复 O(dirty)
              // #24536 所交换掉的：对于底部追加，脏子节点
              // 在最后（所有干净子节点都跳过）；对于虚拟滚动范围
              // 移动 topSpacer 收缩 + 新项高度自行平衡
              // 在到达干净块前归零。中间增长
              // 使偏移非零 → 增长后的干净子节点
              // 点落到 yoga + 下方的细粒度检查，
              // 保留幽灵框修复。
              let cumHeightShift = 0;
              for (const childNode of content.childNodes) {
                const childElem = childNode as DOMElement;
                const isDirty = dirtyChildren.has(childNode);
                if (!isDirty && cumHeightShift === 0) {
                  if (nodeCache.has(childElem)) continue;
                  // 未缓存 = 上一帧被剔除，现在重新进入。blit
                  // 从未绘制它 → 回退到 yoga + 渲染。
                  // 高度未变（干净），因此 cumHeightShift 保持 0。
                }
                const cy = childElem.yogaNode;
                if (!cy) continue;
                const childTop = cy.getComputedTop();
                const childH = cy.getComputedHeight();
                const childBottom = childTop + childH;
                if (isDirty) {
                  const prev = nodeCache.get(childElem);
                  cumHeightShift += childH - (prev ? prev.height : 0);
                }
                // 跳过被剔除的子节点（视口之外）
                if (childBottom <= scrollTop || childTop >= scrollTop + innerHeight) continue;
                // 跳过完全位于边缘行内的子节点（已渲染）
                if (childTop >= edgeTopLocal && childBottom <= edgeBottomLocal) continue;
                const screenY = Math.floor(contentY + childTop);
                // 到达此处的干净子节点满足 cumHeightShift ≠ 0 或
                // 无缓存。精确复核：cached.y − delta 是
                // 偏移留下旧像素的位置；若它等于新的 screenY，则
                // blit 正确（偏移在此子节点重新平衡，或
                // yogaTop 恰好抵消）。无缓存 → blit 绝不
                // 已绘制它 → 渲染。
                if (!isDirty) {
                  const childCached = nodeCache.get(childElem);
                  if (childCached && Math.floor(childCached.y) - delta === screenY) {
                    continue;
                  }
                }
                // 用空格擦除此子节点的区域以覆盖陈旧
                // 已 blit 的内容 —— output.clear() 只扩大损坏范围且
                // 不能将 blit 已写入的单元格清零。
                const screenBottom = Math.min(
                  Math.floor(contentY + childBottom),
                  Math.floor((y1 ?? y) + padTop + innerHeight),
                );
                const fillTop = Math.max(screenY, top);
                if (fillTop < screenBottom) {
                  const fill = Array(screenBottom - fillTop)
                    .fill(spaces)
                    .join('\n');
                  output.write(Math.floor(x), fillTop, fill);
                  output.clip({
                    x1: undefined,
                    x2: undefined,
                    y1: screenY,
                    y2: screenBottom,
                  });
                  renderNodeToOutput(childElem, output, {
                    offsetX: contentX,
                    offsetY: contentY,
                    prevScreen: undefined,
                    inheritedBackgroundColor: boxBackgroundColor,
                  });
                  output.unclip();
                }
              }
            }

            // 第三遍：修复其中偏移副本的绝对
            // 覆盖层已落地。blit 复制了 prevScreen 单元格，包括
            // 覆盖层像素（覆盖层在此 ScrollBox 之后渲染，因此它们
            // 绘制进 prevScreen 的滚动区域）。移动后，那些
            // 像素位于 (rect.y - delta) — 边缘渲染和……都不
            // 覆盖层自身的重新渲染会覆盖它们。擦除并重新渲染
            // ScrollBox 内容，以便 diff 写入正确的单元格。
            const spaces = absoluteRectsPrev.length ? ' '.repeat(w) : '';
            for (const r of absoluteRectsPrev) {
              if (r.y >= bottom + 1 || r.y + r.height <= top) continue;
              const shiftedTop = Math.max(top, Math.floor(r.y) - delta);
              const shiftedBottom = Math.min(bottom + 1, Math.floor(r.y + r.height) - delta);
              // 若完全位于边缘行内（已渲染）则跳过。
              if (shiftedTop >= edgeTop && shiftedBottom <= edgeBottom + 1) continue;
              if (shiftedTop >= shiftedBottom) continue;
              const fill = Array(shiftedBottom - shiftedTop)
                .fill(spaces)
                .join('\n');
              output.write(Math.floor(x), shiftedTop, fill);
              output.clip({
                x1: undefined,
                x2: undefined,
                y1: shiftedTop,
                y2: shiftedBottom,
              });
              renderScrolledChildren(
                content,
                output,
                contentX,
                contentY,
                hasRemovedChild,
                undefined,
                shiftedTop - contentY,
                shiftedBottom - contentY,
                boxBackgroundColor,
                true,
              );
              output.unclip();
            }
          } else {
            // 完整路径。两种子情况：
            //
            // 没有可用提示地滚动（大跳转、容器移动）：
            // prevScreen 中的子节点位置已过期。清除视口
            // 并禁用 blit，使子节点不恢复移动后的内容。
            //
            // 无滚动（spinner tick、内容编辑）：……中的子节点位置
            // prevScreen 仍然有效。跳过视口清除并传递
            // prevScreen，以便未变化的子节点 blit。脏子节点已经
            // 通过自身的缓存矩形清除自我清理。没有这个，一个
            // ScrollBox 内的 spinner 每……都强制全内容重写
            // 帧 —— 在 tmux 上的宽终端（无 BSU/ESU）中，
            // 带宽跨过块边界并导致帧撕裂。
            const scrolled = contentCached && contentCached.y !== contentY;
            if (scrolled && y1 !== undefined && y2 !== undefined) {
              output.clear({
                x: Math.floor(x),
                y: Math.floor(y1),
                width: Math.floor(width),
                height: Math.floor(y2 - y1),
              });
            }
            // positionChanged（ScrollBox 高度缩小 — 胶囊挂载）意味着一个
            // 跨越旧底边的子节点会 blit 其完整缓存的
            // 越过新裁剪的矩形。output.ts 现在会裁剪 blit，但也
            // 在此禁用 prevScreen，以便部分行的子节点重新渲染在
            // 正确的边界，而不是 blit 被裁剪（截断）的旧
            // 矩形。
            renderScrolledChildren(
              content,
              output,
              contentX,
              contentY,
              hasRemovedChild,
              scrolled || positionChanged ? undefined : prevScreen,
              scrollTop,
              scrollTop + innerHeight,
              boxBackgroundColor,
            );
          }
          nodeCache.set(content, {
            x: contentX,
            y: contentY,
            width: contentYoga.getComputedWidth(),
            height: contentYoga.getComputedHeight(),
          });
          content.dirty = false;
        }
      } else {
        // 在渲染子节点之前用背景色填充内部。
        // 这覆盖了内边距区域和空白空间；子文本继承
        // 通过 inheritedBackgroundColor 传递颜色，使写入的单元格也
        // 获取背景。
        // 对子节点禁用 prevScreen：填充会覆盖整个
        // 每次渲染的内部，因此来自 prevScreen 的子 blit 会恢复
        // 过期的单元格（若背景变化则为错误背景）叠加在新填充之上。
        // 背景板：为较早节点绘制在此矩形下方的任何内容着色
        // 在此节点自身填充和子节点置于其上之前。
        if (node.style.backdrop !== undefined) {
          output.shade({
            x: Math.floor(x),
            y: Math.floor(y),
            width: Math.floor(width),
            height: Math.floor(height),
          });
        }
        const ownBackgroundColor = node.style.backgroundColor ?? occlusionBackground;
        // Sixel 图像节点拥有栅格通常会覆盖绘制的单元格。当
        // 不接纳任何放置——模态抑制了图形，解码
        // 仍在等待，或失败——那些单元格仍必须读作
        // 封闭表面：上方已接纳的分支用……绘制了它们
        // 相同的继承颜色，因此不写入它们会让 diff 把它们还原
        // 变成终端默认空白，并在卡片中打出黑洞。
        const imageSurfaceColor =
          output.opaqueImageBacking && node.nodeName === 'ink-image'
            ? (ownBackgroundColor ?? inheritedBackgroundColor)
            : undefined;
        const fillColor = ownBackgroundColor ?? imageSurfaceColor;
        if (fillColor || node.style.opaque) {
          const borderLeft = yogaNode.getComputedBorder(LayoutEdge.Left);
          const borderRight = yogaNode.getComputedBorder(LayoutEdge.Right);
          const borderTop = yogaNode.getComputedBorder(LayoutEdge.Top);
          const borderBottom = yogaNode.getComputedBorder(LayoutEdge.Bottom);
          const innerWidth = Math.floor(width) - borderLeft - borderRight;
          const innerHeight = Math.floor(height) - borderTop - borderBottom;
          if (innerWidth > 0 && innerHeight > 0) {
            const spaces = ' '.repeat(innerWidth);
            const fillLine = fillColor
              ? applyTextStyles(spaces, { backgroundColor: fillColor })
              : spaces;
            const fill = Array(innerHeight).fill(fillLine).join('\n');
            output.write(x + borderLeft, y + borderTop, fill);
          }
        }

        renderChildren(
          node,
          output,
          x,
          y,
          hasRemovedChild,
          // backgroundColor 和 opaque 都会禁用子节点 blit：填充
          // 每次渲染都会覆盖整个内部，因此任何布局位置
          // 发生偏移的子节点都会从 prevScreen blit 出过期单元格
          // 位于新填充之上。bgChanged（有效背景已移动，
          // 例如移除悬停高亮）必须为该……禁用子节点 blit
          // 同样的原因：旧填充位于 prevScreen 中，而子节点的
          // blit 会使其复活——随后帧等于 prevScreen 且
          // 差异永远不会清除过时的高亮。
          node.nodeName === 'ink-image' || ownBackgroundColor || node.style.opaque || bgChanged
            ? undefined
            : prevScreen,
          boxBackgroundColor,
        );
      }

      if (needsClip) {
        output.unclip();
      }

      // 在子节点之后渲染边框，以确保它不被子节点覆盖
      // 清除操作。当子节点收缩时，它清除旧区域，
      // 它可能与父节点边框现在所在的位置重叠。
      // 边框的单元格属于它围住的表面：传递节点的
      // 有效背景，使它们永不回退到终端默认
      // （彩色表面周围的黑色边框，以及……处的黑洞
      // Sixel 光栅否则会被边框行或列暴露）。
      renderBorder(
        x,
        y,
        node,
        output,
        node.style.backgroundColor ?? occlusionBackground ?? inheritedBackgroundColor,
      );
      // 子级写入会清除行标记，因此在绘制后记录续行。
      if (node.style.softWrapContinuation !== undefined) {
        const continuation = node.style.softWrapContinuation;
        const contentEnd = Math.floor(x) + Math.abs(continuation);
        output.softWrapRow(
          Math.floor(y),
          continuation < 0 ? -contentEnd : contentEnd,
          Math.floor(x),
        );
      }
    } else if (node.nodeName === 'ink-root') {
      renderChildren(node, output, x, y, hasRemovedChild, prevScreen, inheritedBackgroundColor);
    }

    // 缓存布局边界以用于脏跟踪
    const rect: CachedLayout = {
      x,
      y,
      width,
      height,
      top: yogaTop,
      bg: effectiveBg,
      opaque: paintsOwnRect(node),
    };
    nodeCache.set(node, rect);
    if (node.style.position === 'absolute') {
      absoluteRectsCur.push(rect);
      absoluteHitList.push({ node, rect });
    }
    node.dirty = false;
  }
}

// 溢出污染：内容向右/下溢出，因此干净兄弟节点
// 位于脏/已移除兄弟节点 AFTER，prevScreen 中可能包含陈旧溢出。
// 在脏子节点之后禁用兄弟节点的 blit——但仍传递 prevScreen
// 到脏子节点本身，使它的干净后代可以 blit。脏
// 子节点自身的 blit 检查已失败（node.dirty=true，由 markDirty 设置
// 在 dom.ts 中），因此
// 传递 prevScreen 仅有益于其子树。
// 对于被移除的子节点，我们不知道它们的原始位置，因此
// 保守地为所有情况禁用 blit。
//
// 被裁剪的子节点（两轴均为 overflow hidden/scroll）不会溢出
// 到后续兄弟节点上——它们的内容被限制在其布局边界内。
// 对它们跳过污染守卫，以便后续兄弟节点仍可 blit。
// 否则，ScrollBox 内的 spinner 每次都会弄脏包装器
// tick 和底部提示区永不 blit → 每帧 100% 写入。
//
// 例外：绝对定位的被裁剪子节点，其布局边界可能
// 与任意兄弟节点重叠，因此裁剪没有帮助。
//
// 重叠污染（seenDirtyClipped）：后续的 ABSOLUTE 兄弟节点
// 位于脏的被裁剪子节点边界内的矩形会 blit 过期单元格
// 来自 prevScreen——被裁剪的子节点本帧刚重写了那些单元格。
// clipsBothAxes 跳过只防溢出（被裁剪的子节点
// 绘制到其边界外），而不是重叠（绝对定位同级绘制
// 它们内部）。对于非不透明的绝对定位同级节点，skipSelfBlit 强制
// 下降（全宽矩形存在透明间隙 → 过期拷贝）而
// 仍然传递 prevScreen，使不透明后代可以 blit 它们更窄的
// 矩形（NewMessagesPill 带 backgroundColor 的内部 Text）。不透明
// 绝对兄弟节点填满其整个矩形——直接 blit 是安全的。
function renderChildren(
  node: DOMElement,
  output: Output,
  offsetX: number,
  offsetY: number,
  hasRemovedChild: boolean,
  prevScreen: Screen | undefined,
  inheritedBackgroundColor: Color | undefined,
): void {
  let seenDirtyChild = false;
  let seenDirtyClipped = false;
  for (const childNode of node.childNodes) {
    const childElem = childNode as DOMElement;
    // 在渲染前捕获 dirty——renderNodeToOutput 会清除该标志
    const wasDirty = childElem.dirty;
    const isAbsolute = childElem.style.position === 'absolute';
    renderNodeToOutput(childElem, output, {
      offsetX,
      offsetY,
      prevScreen: hasRemovedChild || seenDirtyChild ? undefined : prevScreen,
      // 在 seenDirtyClipped 上短路（常见情况下为 false），因此
      // 不透明/背景读取不会逐子节点逐帧进行。
      skipSelfBlit:
        seenDirtyClipped &&
        isAbsolute &&
        !childElem.style.opaque &&
        childElem.style.backgroundColor === undefined,
      inheritedBackgroundColor,
    });
    if (wasDirty && !seenDirtyChild) {
      if (!clipsBothAxes(childElem) || isAbsolute) {
        seenDirtyChild = true;
      } else {
        seenDirtyClipped = true;
      }
    }
  }
}

function clipsBothAxes(node: DOMElement): boolean {
  const ox = node.style.overflowX ?? node.style.overflow;
  const oy = node.style.overflowY ?? node.style.overflow;
  return (ox === 'hidden' || ox === 'scroll') && (oy === 'hidden' || oy === 'scroll');
}

// 当 Yoga 将盒子挤压到 h=0 时，幽灵只会在某个同级
// 落在相同计算顶部时发生——然后两者写入该行，而
// 较短内容会让较长内容的尾部保持可见。Yoga 的像素网格
// 取整可能得到 h=0，同时仍推进下一兄弟节点的顶部
// （HelpV2 的第三快捷键列），因此仅 h=0 不够。
function siblingSharesY(node: DOMElement, yogaNode: LayoutNode): boolean {
  const parent = node.parentNode;
  if (!parent) return false;
  const myTop = yogaNode.getComputedTop();
  const siblings = parent.childNodes;
  const idx = siblings.indexOf(node);
  for (let i = idx + 1; i < siblings.length; i++) {
    const sib = (siblings[i] as DOMElement).yogaNode;
    if (!sib) continue;
    return sib.getComputedTop() === myTop;
  }
  // 没有带 yoga 节点的下一个同级——检查上一个。一串 h=0 的盒子
  // 尾部的会彼此共享 y。
  for (let i = idx - 1; i >= 0; i--) {
    const sib = (siblings[i] as DOMElement).yogaNode;
    if (!sib) continue;
    return sib.getComputedTop() === myTop;
  }
  return false;
}

// 当节点 blit 时，其绝对定位后代若绘制在
// 节点的布局边界未被 blit 覆盖（它只复制
// 节点自身的矩形）。如果脏兄弟节点重渲染并覆盖了那些
// 单元格，我们必须从 prevScreen 重新拷贝它们，以便覆盖层保留。
// 示例：CommandSuggestions 的斜杠菜单使用 position='absolute' bottom='100%'
// 以浮于提示之上；上方 ScrollBox 中的 spinner tick 会重新渲染
// 并覆盖那些单元格。没有这一点，菜单会在下一帧消失。
function paneIdsForSurface(node: DOMElement): ReadonlySet<string> {
  const ids = new Set<string>();
  // 浮层保留在其祖先列中；仅其下方不相关的窗格被隐藏。
  for (let parent = node.parentNode; parent; parent = parent.parentNode) {
    if (parent.style.selectionPane !== undefined) ids.add(parent.style.selectionPane);
  }
  const visit = (element: DOMElement): void => {
    if (element.style.selectionPane !== undefined) ids.add(element.style.selectionPane);
    for (const child of element.childNodes) if (child.nodeName !== '#text') visit(child);
  };
  visit(node);
  return ids;
}

function blitEscapingAbsoluteDescendants(
  node: DOMElement,
  output: Output,
  prevScreen: Screen,
  px: number,
  py: number,
  pw: number,
  ph: number,
): void {
  const pr = px + pw;
  const pb = py + ph;
  for (const child of node.childNodes) {
    if (child.nodeName === '#text') continue;
    const elem = child as DOMElement;
    if (elem.style.position === 'absolute') {
      const cached = nodeCache.get(elem);
      if (cached) {
        absoluteRectsCur.push(cached);
        absoluteHitList.push({ node: elem, rect: cached });
        const cx = Math.floor(cached.x);
        const cy = Math.floor(cached.y);
        const cw = Math.floor(cached.width);
        const ch = Math.floor(cached.height);
        // 仅 blit 超出父级布局边界的矩形——
        // 父矩形内的单元格已被父级拷贝覆盖。
        if (paintsOwnRect(elem)) {
          output.selectionOcclusion(
            { x: cx, y: cy, width: cw, height: ch },
            paneIdsForSurface(elem),
            prevScreen,
          );
        }
        if (cx < px || cy < py || cx + cw > pr || cy + ch > pb) {
          output.blit(prevScreen, cx, cy, cw, ch);
        }
      }
    }
    // 递归 — 绝对定位后代可以任意深度嵌套
    blitEscapingAbsoluteDescendants(elem, output, prevScreen, px, py, pw, ph);
  }
}

// 带视口剔除地渲染滚动容器的子节点。
// scrollTopY..scrollBottomY 是子级局部 Yoga 坐标中的可见窗口
// （即 getComputedTop() 的返回值）。完全在此窗口之外的子节点
// 会被跳过；它们的 nodeCache 条目会被删除，这样如果它们重新进入
// 视口稍后它们不会为现在已被占用的位置发出过期清除
// 被兄弟节点。
function renderScrolledChildren(
  node: DOMElement,
  output: Output,
  offsetX: number,
  offsetY: number,
  hasRemovedChild: boolean,
  prevScreen: Screen | undefined,
  scrollTopY: number,
  scrollBottomY: number,
  inheritedBackgroundColor: Color | undefined,
  // 为 true 时（DECSTBM 快速路径），被剔除的子节点保留其缓存——
  // blit+shift 将稳定行放入 next.screen，因此陈旧缓存是
  // 从不读取。避免每帧遍历 O(total_children * subtree_depth)。
  preserveCulledCache = false,
): void {
  let seenDirtyChild = false;
  // 跟踪目前已遍历的脏子节点的累计高度偏移。当
  // 为零时，干净子节点的 yogaTop 不变（其上方没有兄弟节点变大），
  // 因此 cached.top 是新的，剔除检查会跳过 yoga。底部追加
  // 脏子节点在最后 → 所有先前干净子节点命中缓存 →
  // O(dirty) 而非 O(mounted)。中间增长叶节点在……后位移非零
  // 脏子节点 → 后续子节点 yoga 读取（对于正确……是必需的
  // 剔除，因为它们的 yogaTop 已偏移）。
  let cumHeightShift = 0;
  for (const childNode of node.childNodes) {
    const childElem = childNode as DOMElement;
    const cy = childElem.yogaNode;
    if (cy) {
      const cached = nodeCache.get(childElem);
      let top: number;
      let height: number;
      if (cached?.top !== undefined && !childElem.dirty && cumHeightShift === 0) {
        top = cached.top;
        height = cached.height;
      } else {
        top = cy.getComputedTop();
        height = cy.getComputedHeight();
        if (childElem.dirty) {
          cumHeightShift += height - (cached ? cached.height : 0);
        }
        // 刷新缓存顶部，使下一帧的 cumShift===0 路径保持
        // 正确。对于 preserveCulledCache=true 的被剔除子节点，这
        // 是唯一的刷新点 — 没有它，中间增长帧
        // 留下过时的顶部，下一帧会误触发。
        if (cached) cached.top = top;
      }
      const bottom = top + height;
      if (bottom <= scrollTopY || top >= scrollBottomY) {
        // 被剔除 — 在可见窗口之外。从……中丢弃过期缓存条目
        // 该子树，因此当此子节点重新进入时不会触发清除
        // 在现被兄弟节点占据的位置。视口清除在
        // 滚动变化处理可见区域重绘。
        if (!preserveCulledCache) dropSubtreeCache(childElem);
        continue;
      }
    }
    const wasDirty = childElem.dirty;
    renderNodeToOutput(childElem, output, {
      offsetX,
      offsetY,
      prevScreen: hasRemovedChild || seenDirtyChild ? undefined : prevScreen,
      inheritedBackgroundColor,
    });
    if (wasDirty) {
      seenDirtyChild = true;
    }
  }
}

function dropSubtreeCache(node: DOMElement): void {
  nodeCache.delete(node);
  for (const child of node.childNodes) {
    if (child.nodeName !== '#text') {
      dropSubtreeCache(child as DOMElement);
    }
  }
}

export { renderNodeToOutput };
