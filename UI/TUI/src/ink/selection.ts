// UI/TUI/src/ink/selection.ts
/**
 * 全屏模式的文本选择状态。
 *
 * 在屏幕缓冲区坐标（0 起始的 col/row）中跟踪线性选择。选择基于行：
 * 从 (startCol, startRow) 到 (endCol, endRow)（含）的单元，跨行边界换行。
 * 这与终端原生选择行为一致（不是矩形/块选择）。
 *
 * 选择存储为 ANCHOR（拖动开始处）+ FOCUS（当前光标位置）。
 * 渲染的高亮规范化为 start ≤ end。
 */

import { clamp } from './layout/geometry';
import type { Screen, StylePool } from './screen';
import { cellAt, cellAtIndex, CellWidth, setCellStyleId } from './screen';
import type { TerminalImagePlacement } from './terminal-image';

type Point = { col: number; row: number };

/**
 * 屏幕行触及的一个复制区域：一个其单元格不是文本的
 * 矩形（作为终端图像绘制的公式），连同它所代表的
 * 文本。该文本是公式的源码（见 Image.copyText），
 * 插入位置为 `at`，即行自身文本中的字符偏移。
 */
type SelectionRegion = {
  readonly at: number;
  /** 区域的稳定 id（Screen.copyRegion）。 */
  readonly id: number;
  readonly text: string;
};

/**
 * 从单个屏幕行提取的文本，加上它触及的复制区域。
 * 区域特意放在 `text` 之外传递：行的字符是模型
 * 输出，因此其中任何内容都不得被重新解读为元数据（早先的设计
 * 将区域序列化进文本，让普通内容得以冒充
 * 它们 —— 见 getSelectedText）。
 */
type SelectionRow = {
  readonly text: string;
  /** 该行延续上一行：`\n` 来自自动换行，而
   *  非源文本。在提取时捕获，因为屏幕的
   *  softWrap 位图会随内容变化。 */
  readonly sw: boolean;
  /** 区域插入，按 `at` 升序排列。 */
  readonly regions: readonly SelectionRegion[];
};

/**
 * 全屏模式的选择状态：anchor/focus 单元格对，加上
 * 拖拽滚动期间捕获的屏外行累加器。
 */
export type SelectionState = {
  /** 鼠标按下的位置。无选择时为 null。 */
  anchor: Point | null;
  /** 当前拖动位置（拖动时在鼠标移动时更新）。 */
  focus: Point | null;
  /** 在鼠标按下与抬起之间为 true。 */
  isDragging: boolean;
  /** 单调的选择即复制修订号：在拖拽完成或键盘扩展时
   *  前进，绝不在滚动/调整大小或重复释放时前进。 */
  settledRevision: number;
  /** 用于词/行模式：来自第一次多击的初始
   *  词/行边界。拖拽从此跨度扩展到当前鼠标位置处的
   *  词/行，因此即使向后拖过原始词/行，
   *  原始词/行仍保持选中。Null ⇔ 字符模式。kind
   *  告知 extendSelection 是吸附到词还是行边界。 */
  anchorSpan: { lo: Point; hi: Point; kind: 'word' | 'line' } | null;
  /** 拖拽滚动期间滚动到视口上方的行，以提取行的
   *  形式保存（文本 + 换行位 + 复制区域）。屏幕缓冲区
   *  只保存当前视口，因此如果没有这个累加器，
   *  向下拖过底部边缘后，一旦锚点被钳制，选区的顶部就会丢失。
   *  由 getSelectedText 将其前置到屏幕上的行之前。
   *  在开始/清除时重置。最新的在末尾。 */
  scrolledOffAbove: SelectionRow[];
  /** 对称：向上拖拽时从下方滚出的行。追加存储；
   *  最新的在前。 */
  scrolledOffBelow: SelectionRow[];
  /** 钳制前的锚点行。在 shiftSelection 钳制锚点时设置，
   *  以便反向滚动能恢复真实位置并弹出累加器。
   *  没有它，PgDn（钳制锚点）→ PgUp 会让锚点停在错误的
   *  行，且 scrolledOffAbove 过时——高亮 ≠ 复制。锚点在界内时
   *  为 undefined（无钳制债务）。在开始/清除时清空。 */
  virtualAnchorRow?: number;
  /** 焦点同理。 */
  virtualFocusRow?: number;
  /** 钳制前的锚点列，当反向滚动将已捕获的锚点行带回视口时恢复。
   *  没有它时，完全滚出又滚回的选区会保留边缘列（0 / width-1），
   *  从而截断复制出的首行/末行。 */
  virtualAnchorCol?: number;
  /** 焦点同理。 */
  virtualFocusCol?: number;
  /** 两个端点都越过了同一视口边缘。整个选区
   *  位于 scrolledOffAbove/Below 中；getSelectedText 不得再读取
   *  被夹紧的边缘行，该行现在属于新内容。 */
  offScreen?: 'above' | 'below';
  /** 由最后一次拖拽中跟随偏移记录的视口边界。在
   *  活动拖拽期间，如果滚轮将两端都推出同一边缘，会钳制
   *  而不是清除（手势必须存活）；finishSelection 随后
   *  会重新检查这些边界，如果提交时选区仍完全在边缘之外，
   *  则丢弃选区——幽灵高亮防护只是延迟，并未
   *  移除。尚未运行任何拖拽偏移时为 undefined。 */
  dragBounds?: { top: number; bottom: number };
  /** 若启动此选区的鼠标按下设置了 alt
   *  修饰键（SGR 按钮位 0x08）则为 true。在 macOS xterm.js 上这是
   *  VS Code 的 macOptionClickForcesSelection 处于 OFF 的信号——
   *  如果它是 ON，xterm.js 会为原生选择消费该事件，
   *  我们就永远收不到它。页脚用它来显示正确的提示。 */
  lastPressHadAlt: boolean;
  /** 高亮下方各行的滚动指纹（哈希）。Ink 的渲染循环每帧刷新它；
   *  两帧之间发生变化而没有配对的跟随位移，意味着屏幕内容在静止的选择下被原地替换
   *  （流式 transcript 覆盖了高亮覆盖的行），从这些坐标复制会读到当前位于那里的文本——
   *  而非用户高亮的内容。在首帧观察到选择之前为 null。 */
  coveredFingerprint: number | null;
  /** `getSelectedText` 为 `coveredFingerprint` 那一帧产出的文本。
   *  指纹是廉价的逐帧预过滤：它对被覆盖的单元格
   *  加上决定这些单元格布局的两个软折行输入做哈希，
   *  因此它可能在复制文本保持逐字节不变时发生变化（把
   *  下一行的折行位从 0 翻转为超过选区最后一列的值，
   *  只会切换尾部空白的裁剪，当选区列已填满时是
   *  不可见的）。仅凭该哈希判断过期会拒绝合法的复制——
   *  在流式尾部写到完全别处时却提示“选区下的内容已变更；复制
   *  已取消”。因此判定会重新检查产出的文本，即复制
   *  实际会交付的那些字节，只有当它们不同时才锁定。基线建立前为 null。 */
  coveredText: string | null;
  /** 采集指纹时的几何键（start/end row:col）。任何
   *  用户驱动的几何变化（拖拽移动、按词/按行扩展、
   *  键盘平移、多次点击）都会重新建立基线而不是进行判定 ——
   *  该守卫只会指控一个静止不动、其文本却在
   *  底下被替换的高亮。由 refreshSelectionFingerprint 负责维护。 */
  coveredGeometry: string | null;
  /** 当覆盖的行在未与跟随协调的情况下发生变化后保持粘滞。
   *  提交时复制（copySelectionNoClear）会拒绝并清除，
   *  而不是输出被替换的文本。在 start/clear 时清除。 */
  stale: boolean;
  /** 方向感知的 noSelect 围栏。当本次手势锚定在 noSelect 单元（例如从侧面板列内
   *  开始的拖动）时为 true：仅对该手势，noSelect 单元参与高亮、词边界和复制文本——
   *  面板文本变为可选择/可复制。锚定在其他任何位置的手势保持原样排除，
   *  因此源自聊天区的拖动仍然永不捕获面板字形（设计文档 §4.6）。
   *  每次手势由 startSelection 根据锚点单元的位设置一次；由 clearSelection 重置。 */
  includeNoSelectCells: boolean;
  /** 包含锚点的 noSelect 单元格列范围（与 includeNoSelectCells
   *  同一手势类别）：选区矩形会被钳制到
   *  它，因此从面板发起并垂直移动的拖拽在每个覆盖行上只选择
   *  面板的列——中间行的聊天列永远不会被捕获。
   *  没有围栏的手势为 undefined。 */
  fence?: { colStart: number; colEnd: number };
  paneId?: string;
};

/**
 * 创建没有活动选区的新选择状态。
 * @returns 空选择状态。
 */
export function createSelectionState(): SelectionState {
  return {
    anchor: null,
    focus: null,
    isDragging: false,
    settledRevision: 0,
    anchorSpan: null,
    scrolledOffAbove: [],
    scrolledOffBelow: [],
    lastPressHadAlt: false,
    coveredFingerprint: null,
    coveredText: null,
    coveredGeometry: null,
    stale: false,
    includeNoSelectCells: false,
  };
}

/**
 * 在 (col, row) 开始一次新的拖拽选择：设置锚点，将状态标记为
 * 正在拖拽，并清空所有累积器。焦点在第一次拖拽移动之前保持
 * null，因此单纯点击绝不会高亮任何单元格。
 * @param s - 要修改的选择状态。
 * @param col - 屏幕缓冲区坐标中的锚点列。
 * @param row - 屏幕缓冲区坐标中的锚点行。
 * @param screen - 当前帧的屏幕（若调用方持有）：锚点单元格的
 * noSelect 位用于初始化 includeNoSelectCells（方向围栏——
 * 见 SelectionState）。在针对手工构建的屏幕直接驱动状态的测试中
 * 省略；此时该标志保持 false。
 */
export function startSelection(s: SelectionState, col: number, row: number, screen?: Screen): void {
  s.anchor = { col, row };
  // 方向围栏：锚定在 noSelect 单元格上意味着该手势是
  // 在排除区域（侧面板列）内选择——其单元格
  // 必须参与，拖拽才能高亮/复制任何内容。
  // 锚定在其他位置可保持排除（§4.6：源自聊天的拖动从不
  // 捕获面板字形）。
  s.includeNoSelectCells =
    screen !== undefined &&
    row >= 0 &&
    row < screen.height &&
    col >= 0 &&
    col < screen.width &&
    screen.noSelect[row * screen.width + col] === 1;
  // 列栅栏：锚点周围连续的 noSelect 段。钳制
  // 选区矩形（见 selectionBounds），因此垂直面板拖动绝不会
  // 在中间行捕获聊天列。
  if (s.includeNoSelectCells && screen !== undefined) {
    const rowOff = row * screen.width;
    let colStart = col;
    while (colStart > 0 && screen.noSelect[rowOff + colStart - 1] === 1) colStart -= 1;
    let colEnd = col;
    while (colEnd + 1 < screen.width && screen.noSelect[rowOff + colEnd + 1] === 1) colEnd += 1;
    s.fence = { colStart, colEnd };
  } else {
    s.fence = undefined;
  }
  s.paneId = undefined;
  let paneWidth = Infinity;
  for (const [id, rows] of screen?.selectionPanes ?? []) {
    const span = rows.get(row);
    if (
      !span ||
      col < span.start ||
      col >= span.end ||
      span.end - span.start >= paneWidth ||
      span.excluded?.some((range) => col >= range.start && col < range.end)
    )
      continue;
    paneWidth = span.end - span.start;
    s.paneId = id;
    s.fence = { colStart: span.start, colEnd: span.end - 1 };
    s.includeNoSelectCells = false;
  }
  // 焦点直到首次拖动移动时才设置。没有……的点击-释放
  // 拖动使焦点为 null → hasSelection/selectionBounds 返回 false/null
  // 通过 `!s.focus` 检查，因此单纯点击绝不会高亮单元格。
  s.focus = null;
  s.isDragging = true;
  s.anchorSpan = null;
  s.scrolledOffAbove = [];
  s.scrolledOffBelow = [];
  s.virtualAnchorRow = undefined;
  s.virtualFocusRow = undefined;
  s.virtualAnchorCol = undefined;
  s.virtualFocusCol = undefined;
  s.offScreen = undefined;
  s.dragBounds = undefined;
  s.lastPressHadAlt = false;
  s.coveredFingerprint = null;
  s.coveredText = null;
  s.coveredGeometry = null;
  s.stale = false;
}

/**
 * 跟踪拖拽位置：将焦点更新为 (col, row)。未拖拽时
 * 为空操作，且锚点单元格处的首次移动会被忽略，
 * 使单纯点击永远不会变成单格选区。
 * @param s - 要变更的选区状态。
 * @param col - 当前鼠标列。
 * @param row - 当前鼠标行。
 */
export function updateSelection(s: SelectionState, col: number, row: number): void {
  if (!s.isDragging) return;
  // 首次移动与锚点位于同一单元格时是空操作。处于 mode 的终端
  // 1002 可能在锚点单元格触发拖动事件（亚像素抖动，或
  // 移动-释放对）。在这里设置焦点会把单纯的点击变成
  // 一个 1 格的选区并通过 useCopyOnSelect 覆盖剪贴板。一旦
  // 焦点已设置（真正的拖动），我们正常跟踪，包括回到锚点。
  if (!s.focus && s.anchor && s.anchor.col === col && s.anchor.row === row) return;
  s.focus = { col, row };
  // 新的鼠标位置会取代缩放钳制遗留的任何虚拟焦点
  // 后面（当装饰遮住其行时 shiftSelection 会钳制焦点）——
  // moveFocus 所做的相同重置。没有这个，下一次 shift 会计算
  // 来自过时的移动前行数据的 rawFocus。
  s.virtualFocusRow = undefined;
  s.virtualFocusCol = undefined;
  s.offScreen = undefined;
}

/**
 * 结束拖拽：清除 dragging 标志，同时保留 anchor/focus，
 * 使高亮保持可见且文本可被复制。在 Esc 或清除型复制操作时
 * 调用 clearSelection 丢弃选区。
 *
 * 延迟幽灵守卫：一次拖拽若滚动到两端都完全离开同一
 * 视口边缘（按住按钮时滚轮滚走），会在此处、提交时
 * 被丢弃，而不是在拖拽过程中——进行中的手势必须
 * 挺过滚轮，但完全留在屏幕外的已提交选区
 * 会作为不可见的幽灵残留（见 shiftSelectionForFollow）。
 * @param s - 要修改的选择状态。
 */
export function finishSelection(s: SelectionState): void {
  const wasDragging = s.isDragging;
  s.isDragging = false;
  if (s.dragBounds !== undefined) {
    const { top, bottom } = s.dragBounds;
    s.dragBounds = undefined;
    if (selectionFullyOffEdge(s, top, bottom)) {
      clearSelection(s);
    }
  }
  if (wasDragging && hasSelection(s)) s.settledRevision += 1;
  // 自动复制后保留 anchor/focus；Escape 清除高亮。
}

/**
 * 将选择重置为空状态：没有 anchor、focus、span，也没有
 * 滚出屏幕的累加器。
 * @param s - 要修改的选择状态。
 */
export function clearSelection(s: SelectionState): void {
  s.anchor = null;
  s.focus = null;
  s.isDragging = false;
  s.anchorSpan = null;
  s.scrolledOffAbove = [];
  s.scrolledOffBelow = [];
  s.virtualAnchorRow = undefined;
  s.virtualFocusRow = undefined;
  s.virtualAnchorCol = undefined;
  s.virtualFocusCol = undefined;
  s.offScreen = undefined;
  s.dragBounds = undefined;
  s.lastPressHadAlt = false;
  s.coveredFingerprint = null;
  s.coveredText = null;
  s.coveredGeometry = null;
  s.stale = false;
  s.includeNoSelectCells = false;
  s.fence = undefined;
  s.paneId = undefined;
}

// Unicode 感知的单词字符匹配器：字母（任意文字）、数字、
// 以及 iTerm2 默认视为单词组成部分的标点集合。
// 匹配 iTerm2 的默认值意味着双击像
// `/usr/bin/bash` 或 `~/.accent/config.json` 会选择整个内容，
// 这是大多数 macOS 终端用户养成的肌肉记忆。
// iTerm2 默认的"被视为单词一部分的字符"：/-+\~_.
const WORD_CHAR = /[\p{L}\p{N}_/.\-+~\\]/u;

/**
 * 用于双击扩展选词的字符类别。与所点击单元格类别相同的
 * 单元格都会纳入选区；类别变化
 * 即为边界。匹配典型终端模拟器行为（iTerm2 等）：
 * 双击 `foo` 选中 `foo`，双击 `->` 选中 `->`，双击空格
 * 选中整段空白。
 */
function charClass(c: string): 0 | 1 | 2 {
  if (c === ' ' || c === '') return 0;
  if (WORD_CHAR.test(c)) return 1;
  return 2;
}

/**
 * 查找 (col, row) 处同类字符连续段的边界。若点击
 * 越界或落在 noSelect 单元格上则返回 null。供
 * selectWordAt（初始双击）和 extendWordSelection（拖动）使用。
 */
function wordBoundsAt(
  screen: Screen,
  col: number,
  row: number,
  includeNoSelect = false,
): { lo: number; hi: number } | null {
  if (row < 0 || row >= screen.height) return null;
  const width = screen.width;
  const noSelect = screen.noSelect;
  const rowOff = row * width;

  // 如果点击落在宽字符的间隔尾部，则回退到
  // 头部，使类别检查看到实际的字素。
  let c = col;
  if (c > 0) {
    const cell = cellAt(screen, c, row);
    if (cell && cell.width === CellWidth.SpacerTail) c -= 1;
  }
  if (c < 0 || c >= width || (!includeNoSelect && noSelect[rowOff + c] === 1)) return null;

  const startCell = cellAt(screen, c, row);
  if (!startCell) return null;
  const cls = charClass(startCell.char);

  // 向左扩展：包含同类单元格，在 noSelect 或
  // 类别变化。SpacerTail 单元格会被跳过（宽字符头部
  // 在前一列决定类别）。
  let lo = c;
  while (lo > 0) {
    const prev = lo - 1;
    if (!includeNoSelect && noSelect[rowOff + prev] === 1) break;
    const pc = cellAt(screen, prev, row);
    if (!pc) break;
    if (pc.width === CellWidth.SpacerTail) {
      // 跨过占位符到达宽字符头部
      if (prev === 0 || (!includeNoSelect && noSelect[rowOff + prev - 1] === 1)) break;
      const head = cellAt(screen, prev - 1, row);
      if (!head || charClass(head.char) !== cls) break;
      lo = prev - 1;
      continue;
    }
    if (charClass(pc.char) !== cls) break;
    lo = prev;
  }

  // 向右扩展：相同逻辑，跳过 spacer 尾部。
  let hi = c;
  while (hi < width - 1) {
    const next = hi + 1;
    if (!includeNoSelect && noSelect[rowOff + next] === 1) break;
    const nc = cellAt(screen, next, row);
    if (!nc) break;
    if (nc.width === CellWidth.SpacerTail) {
      // 将间隔尾部包含在选择范围内（它属于
      // hi 处的宽字符）并继续越过它。
      hi = next;
      continue;
    }
    if (charClass(nc.char) !== cls) break;
    hi = next;
  }

  return { lo, hi };
}

/** 若 a < b 返回 -1，a > b 返回 1，相等返回 0（阅读顺序：先行后列）。 */
function comparePoints(a: Point, b: Point): number {
  if (a.row !== b.row) return a.row < b.row ? -1 : 1;
  if (a.col !== b.col) return a.col < b.col ? -1 : 1;
  return 0;
}

/**
 * 通过在屏幕缓冲区中扫描同类字符段的边界来选择 (col, row) 处的词。
 * 原地修改选择。若点击越界或落在 noSelect 单元上则为无操作。
 * 设置 isDragging=true 和 anchorSpan，使后续拖动逐词扩展选择（macOS 原生行为）。
 * @param s - 要修改的选择状态。
 * @param screen - 用于扫描词边界的屏幕缓冲区。
 * @param col - 点击列。
 * @param row - 点击行。
 */
export function selectWordAt(s: SelectionState, screen: Screen, col: number, row: number): void {
  const b = wordBoundsAt(
    screen,
    clamp(col, s.fence?.colStart ?? 0, s.fence?.colEnd ?? screen.width - 1),
    row,
    s.includeNoSelectCells,
  );
  if (!b) return;
  const lo = { col: Math.max(b.lo, s.fence?.colStart ?? 0), row };
  const hi = { col: Math.min(b.hi, s.fence?.colEnd ?? screen.width - 1), row };
  s.anchor = lo;
  s.focus = hi;
  s.isDragging = true;
  s.anchorSpan = { lo, hi, kind: 'word' };
}

// 可打印 ASCII 减去终端 URL 分隔符。限制为单
// 单码元 ASCII 保持 cell-count === string-index，因此列跨度
// 下方的检查是精确的（无宽字符/字素漂移）。
const URL_BOUNDARY = new Set([...'<>"\'` ']);
function isUrlChar(c: string): boolean {
  if (c.length !== 1) return false;
  const code = c.charCodeAt(0);
  return code >= 0x21 && code <= 0x7e && !URL_BOUNDARY.has(c);
}

/**
 * 在屏幕缓冲区中扫描 (col, row) 处的纯文本 URL。镜像终端原生的 Cmd+Click URL 检测，
 * 全屏模式的鼠标跟踪会拦截它。当单元没有 OSC 8 超链接时由 getHyperlinkAt 作为回退调用。
 * @param screen - 要扫描的屏幕缓冲区。
 * @param col - 点击列。
 * @param row - 点击行。
 * @returns 点击位置处的 URL，单元不属于纯文本 URL 时为 undefined。
 */
export function findPlainTextUrlAt(screen: Screen, col: number, row: number): string | undefined {
  if (row < 0 || row >= screen.height) return undefined;
  const width = screen.width;
  const noSelect = screen.noSelect;
  const rowOff = row * width;

  let c = col;
  if (c > 0) {
    const cell = cellAt(screen, c, row);
    if (cell && cell.width === CellWidth.SpacerTail) c -= 1;
  }
  if (c < 0 || c >= width || noSelect[rowOff + c] === 1) return undefined;

  const startCell = cellAt(screen, c, row);
  if (!startCell || !isUrlChar(startCell.char)) return undefined;

  // 向左/右扩展到 URL 字符运行的边界。URL 是 ASCII
  // （CellWidth.Narrow，1 码元），因此命中非 ASCII/宽字符/间隔
  // 单元格是边界——无需像 wordBoundsAt 那样跨过间隔。
  let lo = c;
  while (lo > 0) {
    const prev = lo - 1;
    if (noSelect[rowOff + prev] === 1) break;
    const pc = cellAt(screen, prev, row);
    if (!pc || pc.width !== CellWidth.Narrow || !isUrlChar(pc.char)) break;
    lo = prev;
  }
  let hi = c;
  while (hi < width - 1) {
    const next = hi + 1;
    if (noSelect[rowOff + next] === 1) break;
    const nc = cellAt(screen, next, row);
    if (!nc || nc.width !== CellWidth.Narrow || !isUrlChar(nc.char)) break;
    hi = next;
  }

  let token = '';
  for (let i = lo; i <= hi; i++) token += cellAt(screen, i, row)!.char;

  // 在 [lo, hi] 上 1 单元格 = 1 字符（仅 ASCII 运行），因此字符串索引 =
  // 列偏移。找到点击处或其之前的最后一个 scheme 锚点——
  // 像 `https://a.com,https://b.com` 这样的运行有两个，点击
  // 第二个应返回第二个 URL，而不是两者的贪婪匹配。
  const clickIdx = c - lo;
  const schemeRe = /(?:https?|file):\/\//g;
  let urlStart = -1;
  let urlEnd = token.length;
  for (let m; (m = schemeRe.exec(token));) {
    if (m.index > clickIdx) {
      urlEnd = m.index;
      break;
    }
    urlStart = m.index;
  }
  if (urlStart < 0) return undefined;
  let url = token.slice(urlStart, urlEnd);

  // 去除尾随的句子标点。对于闭合符 () ] }，仅当
  // 如果不平衡——`/wiki/Foo_(bar)` 保留 `)`，`/arr[0]` 保留 `]`。
  const OPENER: Record<string, string> = { ')': '(', ']': '[', '}': '{' };
  while (url.length > 0) {
    const last = url.at(-1)!;
    if ('.,;:!?'.includes(last)) {
      url = url.slice(0, -1);
      continue;
    }
    const opener = OPENER[last];
    if (!opener) break;
    let opens = 0;
    let closes = 0;
    for (let i = 0; i < url.length; i++) {
      const ch = url.charAt(i);
      if (ch === opener) opens++;
      else if (ch === last) closes++;
    }
    if (closes > opens) url = url.slice(0, -1);
    else break;
  }

  // urlStart 已保证 click >= URL 起点；检查右边缘。
  if (clickIdx >= urlStart + url.length) return undefined;

  return url;
}

/**
 * 选中整行。设置 isDragging=true 和 anchorSpan，以便
 * 后续拖拽按行扩展选区。锚点/焦点
 * 跨度为从第 0 列到 width-1；getSelectedText 会处理 noSelect 跳过
 * 和尾部空白裁剪，使复制的文本仅为可见
 * 行内容。
 * @param s - 要修改的选区状态。
 * @param screen - 提供行宽度的屏幕缓冲区。
 * @param row - 要选中的行。
 */
export function selectLineAt(s: SelectionState, screen: Screen, row: number): void {
  if (row < 0 || row >= screen.height) return;
  const lo = { col: s.fence?.colStart ?? 0, row };
  const hi = { col: s.fence?.colEnd ?? screen.width - 1, row };
  s.anchor = lo;
  s.focus = hi;
  s.isDragging = true;
  s.anchorSpan = { lo, hi, kind: 'line' };
}

/**
 * 将词/行模式选择扩展到 (col, row) 处的词/行。锚点范围（最初多次点击的词/行）
 * 保持选中；选择从该范围扩展到当前鼠标位置的词/行。当鼠标位于 noSelect 单元
 * 或越界时，词模式回退到原始单元，因此拖入边槽仍会扩展。
 * @param s - 要修改的选择状态。
 * @param screen - 用于扫描词边界的屏幕缓冲区。
 * @param col - 当前鼠标列。
 * @param row - 当前鼠标行。
 */
export function extendSelection(s: SelectionState, screen: Screen, col: number, row: number): void {
  if (!s.isDragging || !s.anchorSpan) return;
  const span = s.anchorSpan;
  s.virtualFocusRow = undefined;
  s.virtualFocusCol = undefined;
  s.offScreen = undefined;
  let mLo: Point;
  let mHi: Point;
  if (span.kind === 'word') {
    const b = wordBoundsAt(
      screen,
      clamp(col, s.fence?.colStart ?? 0, s.fence?.colEnd ?? screen.width - 1),
      row,
      s.includeNoSelectCells,
    );
    mLo = { col: Math.max(b ? b.lo : col, s.fence?.colStart ?? 0), row };
    mHi = { col: Math.min(b ? b.hi : col, s.fence?.colEnd ?? screen.width - 1), row };
  } else {
    const r = clamp(row, 0, screen.height - 1);
    mLo = { col: s.fence?.colStart ?? 0, row: r };
    mHi = { col: s.fence?.colEnd ?? screen.width - 1, row: r };
  }
  if (comparePoints(mHi, span.lo) < 0) {
    // 鼠标目标结束于锚点跨度之前：向后扩展。
    s.anchor = span.hi;
    s.focus = mLo;
  } else if (comparePoints(mLo, span.hi) > 0) {
    // 鼠标目标开始于锚点跨度之后：向前扩展。
    s.anchor = span.lo;
    s.focus = mHi;
  } else {
    // 鼠标与锚定跨度重叠：只选择锚定跨度。
    s.anchor = span.lo;
    s.focus = span.hi;
  }
}

/** 语义化键盘焦点移动。参见 ink.tsx 中的 moveSelectionFocus
 *  了解如何应用屏幕边界 + 行换行。 */
export type FocusMove = 'left' | 'right' | 'up' | 'down' | 'lineStart' | 'lineEnd';

/**
 * 将焦点设为 (col, row)，用于键盘扩展选择（shift+arrow）。
 * 锚点保持不变；选区根据焦点相对于锚点的移动位置
 * 增长或缩小。会降为字符模式（清除 anchorSpan）——
 * 原生 macOS 也是如此：双击选词之后按 shift+arrow
 * 从词边缘逐字符扩展，而不是逐词。已滚出的累积器
 * 会被保留：对拖拽滚动过的选区做键盘扩展
 * 会保留屏幕外的行。调用方传入的坐标已钳制/回绕。
 * @param s - 要修改的选择状态。
 * @param col - 焦点列。
 * @param row - 焦点行。
 */
export function moveFocus(s: SelectionState, col: number, row: number): void {
  if (!s.focus) return;
  s.anchorSpan = null;
  s.focus = { col, row };
  // 显式用户重新定位——任何陈旧的虚拟焦点（来自先前
  // shiftSelection 钳制）不再反映意图。锚点保持不动，以便
  // virtualAnchorRow 对其自身往返仍然有效。
  s.virtualFocusRow = undefined;
  s.virtualFocusCol = undefined;
  s.offScreen = undefined;
  s.settledRevision += 1;
}

/**
 * 将选区按 dRow 平移，并限制在 [minRow, maxRow] 内。用于键盘滚动
 * （PgUp/PgDn/ctrl+u/d/b/f）以及渲染器的选区跟随过程。已释放的选区会移动
 * 两端（文本锚定）；实时拖拽传入 moveFocus=false，使只有锚点跟随文本，
 * 焦点留在按住的指针下。任何触及钳制边界的点，其列会重置到全宽边缘——
 * 其原始内容已滚出屏幕并由 captureScrolledRows 捕获。原始列保存在
 * virtualAnchorCol/virtualFocusCol 中，并在反向滚动带回该行时恢复。
 *
 * allowClear=false 会保留完全滚出屏幕的选区：捕获的行仍可复制，反向滚动
 * 会恢复端点。实时拖拽路径使用它，使滚轮无法中止手势；已释放路径也使用它，
 * 使用户在滚走后仍可复制。
 *
 * @param s - 要修改的选区状态。
 * @param dRow - 带符号的行偏移量。
 * @param minRow - 允许的最小行（视口顶部）。
 * @param maxRow - 允许的最大行（视口底部）。
 * @param width - 屏幕宽度，用于钳制边缘的列。
 * @param allowClear - 当两端离开同一边缘时清除（默认 true）。
 * @param moveFocus - 同时移动焦点（实时拖拽时为 false）。
 */
export function shiftSelection(
  s: SelectionState,
  dRow: number,
  minRow: number,
  maxRow: number,
  width: number,
  allowClear = true,
  moveFocus = true,
): void {
  if (!s.anchor) return;
  if (!s.focus) {
    // 持续按住的按压在首次移动前没有焦点，但其文本锚点
    // 必须已经跟随滚动，而不把点击变成选区。
    shiftAnchor(s, dRow, minRow, maxRow);
    return;
  }
  // 虚拟行跟踪钳制前位置，以便反向滚动恢复
  // 正确。没有它，clamp(5→0) + shift(+10) = 10，而不是真实的 5，
  // 且 scrolledOffAbove 保持陈旧（高亮 ≠ 复制）。
  const vAnchor = (s.virtualAnchorRow ?? s.anchor.row) + dRow;
  // 实时拖拽将焦点保持在鼠标处：只有锚点跟随文本。
  const vFocus = moveFocus ? (s.virtualFocusRow ?? s.focus.row) + dRow : s.focus.row;
  if (
    allowClear &&
    ((vAnchor < minRow && vFocus < minRow) || (vAnchor > maxRow && vFocus > maxRow))
  ) {
    clearSelection(s);
    return;
  }
  s.offScreen =
    vAnchor < minRow && vFocus < minRow
      ? 'above'
      : vAnchor > maxRow && vFocus > maxRow
        ? 'below'
        : undefined;
  // 当前位于视口上方/下方的已选中行数。旧
  // 只要选区短于……，端点过冲欠账就会被多算
  // 滚动距离（两个端点都远离屏幕），因此反向
  // 滚动会弹出每个已捕获的行，即使被选中的行尚未
  // 尚未重新进入。改为统计所选跨度。
  const selStart = Math.min(vAnchor, vFocus);
  const selEnd = Math.max(vAnchor, vFocus);
  const aboveRows = Math.max(0, Math.min(selEnd, minRow - 1) - selStart + 1);
  const belowRows = Math.max(0, selEnd - Math.max(selStart, maxRow + 1) + 1);
  // 行按反向捕获顺序从视口边缘重新进入：
  // 上方最新的条目（END）会最先回来，因此保留最旧的 FRONT
  // 行。下方是对称的：最新在 FRONT，保留最旧的 END。
  if (aboveRows < s.scrolledOffAbove.length) {
    s.scrolledOffAbove = aboveRows > 0 ? s.scrolledOffAbove.slice(0, aboveRows) : [];
  }
  if (belowRows < s.scrolledOffBelow.length) {
    s.scrolledOffBelow = belowRows > 0 ? s.scrolledOffBelow.slice(-belowRows) : [];
  }
  // 当反向滚动使该点……时恢复钳制前的列
  // 回到视口中；在它第一次离开时存储。没有
  // 这个，完全滚出又滚回的选区保持边缘
  // 列并截断首/末条复制行。
  if (vAnchor < minRow || vAnchor > maxRow) {
    s.virtualAnchorCol ??= s.anchor.col;
  } else if (s.virtualAnchorCol !== undefined) {
    s.anchor.col = s.virtualAnchorCol;
    s.virtualAnchorCol = undefined;
  }
  if (moveFocus) {
    if (vFocus < minRow || vFocus > maxRow) {
      s.virtualFocusCol ??= s.focus.col;
    } else if (s.virtualFocusCol !== undefined) {
      s.focus.col = s.virtualFocusCol;
      s.virtualFocusCol = undefined;
    }
  }
  // 钳制列取决于哪个边缘（而不是 dRow 方向）：虚拟跟踪
  // 意味着在 dRow>0 的反向……期间，顶部被钳制的点可以保持顶部钳制
  // 偏移 —— 基于 dRow 的 clampCol 会给出底部列。
  const shift = (p: Point, vRow: number): Point => {
    if (vRow < minRow) return { col: s.fence?.colStart ?? 0, row: minRow };
    if (vRow > maxRow) return { col: s.fence?.colEnd ?? width - 1, row: maxRow };
    return { col: p.col, row: vRow };
  };
  s.anchor = shift(s.anchor, vAnchor);
  if (moveFocus) {
    s.focus = shift(s.focus, vFocus);
    s.virtualFocusRow = vFocus < minRow || vFocus > maxRow ? vFocus : undefined;
  }
  s.virtualAnchorRow = vAnchor < minRow || vAnchor > maxRow ? vAnchor : undefined;
  // anchorSpan 不做虚拟跟踪：它用于拖动时按词/行扩展，
  // 与键盘滚动往返场景无关。
  if (s.anchorSpan) {
    const sp = (p: Point): Point => {
      const r = p.row + dRow;
      if (r < minRow) return { col: 0, row: minRow };
      if (r > maxRow) return { col: width - 1, row: maxRow };
      return { col: p.col, row: r };
    };
    s.anchorSpan = {
      lo: sp(s.anchorSpan.lo),
      hi: sp(s.anchorSpan.hi),
      kind: s.anchorSpan.kind,
    };
  }
}

/**
 * 将锚点行偏移 dRow，钳制在 [minRow, maxRow] 内。用于拖动滚动：
 * 当 ScrollBox 滚动 N 行时，原本位于锚点下的内容现在处于不同的视口行，
 * 因此锚点必须跟随它。焦点保持不变（仍位于鼠标位置）。
 * @param s - 要修改的选择状态。
 * @param dRow - 带符号的行偏移量。
 * @param minRow - 允许的最低行（视口顶部）。
 * @param maxRow - 允许的最高行（视口底部）。
 */
export function shiftAnchor(s: SelectionState, dRow: number, minRow: number, maxRow: number): void {
  if (!s.anchor) return;
  // 与 shiftSelection/shiftSelectionForFollow 相同的虚拟行跟踪：
  // drag→follow 转换会移交给 shiftSelectionForFollow，它读取
  // （virtualAnchorRow ?? anchor.row）。没有这个，拖拽阶段钳制
  // 使 virtual 保持 undefined → follow 会从已钳制的
  // 行，低估总漂移 → shiftSelection 的不变量恢复
  // 过早清除有效的拖动阶段累加器条目。
  const raw = (s.virtualAnchorRow ?? s.anchor.row) + dRow;
  s.anchor = { col: s.anchor.col, row: clamp(raw, minRow, maxRow) };
  s.virtualAnchorRow = raw < minRow || raw > maxRow ? raw : undefined;
  // anchorSpan 未虚拟跟踪（词/行扩展，与……无关
  // 键盘滚动往返）— 从当前行做简单钳制。
  if (s.anchorSpan) {
    const shift = (p: Point): Point => ({
      col: p.col,
      row: clamp(p.row + dRow, minRow, maxRow),
    });
    s.anchorSpan = {
      lo: shift(s.anchorSpan.lo),
      hi: shift(s.anchorSpan.hi),
      kind: s.anchorSpan.kind,
    };
  }
}

/**
 * 选区的两端是否严格越过 [minRow, maxRow] 的同一
 * 边缘——完全离屏条件。行通过虚拟（钳制前）
 * 跟踪器读取，因此先钳制再反向的滚动
 * 会按真实位置求值。由 finishSelection 的延迟
 * 提交时检查调用（shiftSelectionForFollow 保留自己的内联副本）。
 */
function selectionFullyOffEdge(s: SelectionState, minRow: number, maxRow: number): boolean {
  const rawAnchor = s.virtualAnchorRow ?? s.anchor?.row;
  const rawFocus = s.virtualFocusRow ?? s.focus?.row;
  if (rawAnchor === undefined || rawFocus === undefined) return false;
  return (rawAnchor < minRow && rawFocus < minRow) || (rawAnchor > maxRow && rawFocus > maxRow);
}

/**
 * 当 ScrollBox 在高度不变的情况下移动时，平移选区的屏幕坐标。
 * 这是布局移动，而非内容滚动：已有的
 * 离屏行累加器保持不变，且两个视口边缘移动
 * 相同的量。拖拽期间只有文本锚点移动；释放后，
 * 当两个端点都归属于旧视口时，两端一起移动。
 * @param s - 要修改的选区状态。
 * @param rowDelta - 从旧视口到新视口的带符号屏幕行位移。
 * @param oldTop - 布局移动前的视口顶部。
 * @param oldBottom - 布局移动前的视口底部。
 * @param newTop - 布局移动后的视口顶部。
 * @param newBottom - 布局移动后的视口底部。
 * @returns 当选区因离开视口而被清除时返回 true。
 */
export function shiftSelectionForViewportTranslation(
  s: SelectionState,
  rowDelta: number,
  oldTop: number,
  oldBottom: number,
  newTop: number,
  newBottom: number,
): boolean {
  if (!s.anchor) return false;
  if (newTop > newBottom) {
    clearSelection(s);
    return true;
  }
  if (oldTop > oldBottom) return false;
  if (rowDelta === 0 || newBottom - oldBottom !== rowDelta || newTop - oldTop !== rowDelta)
    return false;
  const dRow = rowDelta;

  if (!s.focus || s.isDragging) {
    // 实时拖拽期间焦点是屏幕局部的（鼠标），因此只有文本
    // 锚点跟随移动后的视口。裸按压还没有焦点，且
    // 遵循相同的仅锚点规则。
    shiftAnchor(s, dRow, newTop, newBottom);
    return false;
  }
  // 释放后的选区若跨越到静态装饰区，则部分属于
  // 该 chrome。保持它固定，而不是瞬移静态端点。
  if (
    s.anchor.row < oldTop ||
    s.anchor.row > oldBottom ||
    s.focus.row < oldTop ||
    s.focus.row > oldBottom
  ) {
    return false;
  }

  const rawAnchor = (s.virtualAnchorRow ?? s.anchor.row) + dRow;
  const rawFocus = (s.virtualFocusRow ?? s.focus.row) + dRow;
  if (
    s.offScreen === undefined &&
    ((rawAnchor < newTop && rawFocus < newTop) || (rawAnchor > newBottom && rawFocus > newBottom))
  ) {
    clearSelection(s);
    return true;
  }
  s.anchor = { col: s.anchor.col, row: clamp(rawAnchor, newTop, newBottom) };
  s.focus = { col: s.focus.col, row: clamp(rawFocus, newTop, newBottom) };
  s.virtualAnchorRow = rawAnchor < newTop || rawAnchor > newBottom ? rawAnchor : undefined;
  s.virtualFocusRow = rawFocus < newTop || rawFocus > newBottom ? rawFocus : undefined;
  if (s.anchorSpan) {
    const shift = (p: Point): Point => ({
      col: p.col,
      row: clamp(p.row + dRow, newTop, newBottom),
    });
    s.anchorSpan = {
      lo: shift(s.anchorSpan.lo),
      hi: shift(s.anchorSpan.hi),
      kind: s.anchorSpan.kind,
    };
  }
  return false;
}

/**
 * Translate the selection for a SCROLLBOX VIEWPORT RESIZE: chrome mounting
 * or unmounting around a ScrollBox (the new-messages pill, the sticky
 * prompt header, the working spinner, prompt multi-line growth) moves the
 * viewport edges WITHOUT any scroll delta — no followScroll event fires, so
 * the follow path never runs and the endpoints keep pointing at stale screen
 * rows. The visible failure: the anchor strands BELOW the shrunken viewport
 * (exactly onto the pill text row when the pill mounts), pickFollowForSelection
 * then rejects every subsequent follow event (anchor outside the viewport),
 * wheel tracking silently dies, and copy-on-select spans whatever the
 * highlight happens to cover — including the chrome row itself ("↓ 回到底部"
 * leaking into bottom-to-top copies, and the rows that scrolled under the
 * dead highlight never reaching the scrolledOff accumulators).
 *
 * Each SHRINKING edge contributes a band of rows the chrome covered:
 *   - top band [oldTop, newTop-1] (chrome above — sticky prompt header)
 *   - bottom band [newBottom+1, oldBottom] (chrome below — pill/spinner)
 * captureScrolledRows preserves the band's text from the PREVIOUS frame's
 * screen (the caller passes frontFrame.screen — the swap hasn't happened)
 * before this frame's paint overwrites it with chrome cells. Growth edges
 * have no band to capture; the shift below just re-widens the clamp.
 *
 * shiftSelection then re-clamps the logical endpoints to the new bounds.
 * A box move translates the text anchor; a live focus stays at the pointer
 * unless chrome covered its row. Captured rows are popped only as their
 * selected span actually re-enters. A released, previously visible selection
 * wholly covered by chrome still clears; an already retained off-screen
 * selection survives valid geometry changes.
 *
 * Degenerate bounds are handled explicitly: a collapsed new viewport
 * (innerHeight 0 — chrome taller than the box) clears the selection, an
 * invalid old range is a no-op, and neither ever reaches clamp/shiftSelection
 * with min > max.
 * @param s - the selection state to mutate.
 * @param screen - the PREVIOUS frame's screen buffer providing the band
 *   text (and the width for clamp-edge columns).
 * @param oldTop - viewport top before this frame's layout.
 * @param oldBottom - viewport bottom before this frame's layout.
 * @param newTop - viewport top after this frame's layout.
 * @param newBottom - viewport bottom after this frame's layout.
 */
export function shiftSelectionForViewportResize(
  s: SelectionState,
  screen: Screen,
  oldTop: number,
  oldBottom: number,
  newTop: number,
  newBottom: number,
  boxDeltaY = 0,
): void {
  if (!s.anchor) return;
  // 退化区间。ScrollBox 可能完全塌缩——装饰高于
  // 盒子将 innerHeight 驱动为 0，使 viewportBottom = top-1——并且
  // clamp/shiftSelection 随后会在 min > max 下运行，并留下
  // 端点指向任意行。折叠的 NEW 视口不包含
  // 根本没有可选行：每个选中行都在界面元素下，而界面元素是
  // 正是 shiftSelection 两端都在视口外的情况 → 清除。一个
  // 无效的旧区间意味着选区本不可能在……中被跟踪
  // 它 → 无需翻译，保持状态不变。
  if (newTop > newBottom) {
    clearSelection(s);
    return;
  }
  if (oldTop > oldBottom) return;
  // 用上一帧坐标表示的新视口。盒子移动
  // 即使其屏幕空间底部未移动，也可能覆盖底行。
  const visibleTop = newTop - boxDeltaY;
  const visibleBottom = newBottom - boxDeltaY;
  const focusOffset = s.isDragging ? -boxDeltaY : 0;
  if (visibleTop > oldTop) {
    captureScrolledRows(
      s,
      screen,
      oldTop,
      Math.min(oldBottom, visibleTop - 1),
      'above',
      0,
      focusOffset,
    );
  }
  if (visibleBottom < oldBottom) {
    captureScrolledRows(
      s,
      screen,
      Math.max(oldTop, visibleBottom + 1),
      oldBottom,
      'below',
      0,
      focusOffset,
    );
  }
  // 只有文本原点随盒子移动；实时焦点保持在
  // 指针。将其未转换的原始行送入同样的钳制处理，以便
  // 覆盖指针的界面元素仍不能进入复制范围。
  if (s.isDragging && s.focus) {
    s.virtualFocusRow = (s.virtualFocusRow ?? s.focus.row) - boxDeltaY;
  }
  // 之前捕获的完全离屏选区在 chrome 变化后仍然保留。
  // 对完全被覆盖的已释放屏幕选区保留现有清除
  // 由界面元素。重新进入的选中行由 shiftSelection 的欠账弹出，
  // 而非仅靠视口增长（远处的选区可能尚未返回）。
  shiftSelection(
    s,
    boxDeltaY,
    newTop,
    newBottom,
    screen.width,
    !s.isDragging && s.offScreen === undefined,
  );
}

/** 本帧由 ScrollBox 报告的滚动事件（跟随或滚轮
 *  排空）：带符号增量加上该框的视口边界。在结构上
 *  与 render-node-to-output 中的 FollowScroll 相同。 */
type ScrollEvent = {
  delta: number;
  viewportTop: number;
  viewportBottom: number;
  viewportLeft?: number;
  viewportRight?: number;
  /** 当前视口行通过此偏移量映射到之前的屏幕行。 */
  screenRowOffset?: number;
};

/**
 * 当多个 ScrollBox 在同一帧内滚动时（例如转录仍在排空滚轮
 * 突发滚动，同时某个浮层面板的盒子也在滚动），
 * 选择选区归属的滚动事件。选区跟随包含锚点的
 * 最内层视口：浮层面板渲染在转录之上，
 * 因此重叠行内的选区属于面板，
 * 而非其下方被遮挡的转录。位于所有视口之外的选区
 * （页脚/提示词、静态文本）不跟随任何东西——滚动
 * 不会移动其下的内容。
 * @param events - 本帧的滚动事件（带符号的增量）。
 * @param anchorRow - 选区锚点的屏幕行；无活动选区时
 *   为 null。
 * @returns 选区应据此平移的事件，或 null。
 */
export function pickFollowForSelection<T extends ScrollEvent>(
  events: T[],
  anchorRow: number | null,
  anchorCol?: number,
): T | null {
  if (anchorRow === null) return null;
  let best: T | null = null;
  let bestHeight = Infinity;
  for (const e of events) {
    if (
      anchorCol !== undefined &&
      (anchorCol < (e.viewportLeft ?? 0) || anchorCol > (e.viewportRight ?? Infinity))
    )
      continue;
    if (anchorRow < e.viewportTop || anchorRow > e.viewportBottom) continue;
    const height = e.viewportBottom - e.viewportTop;
    if (best === null || height < bestHeight) {
      best = e;
      bestHeight = height;
    }
  }
  return best;
}

/**
 * 选择处于活动状态（即 anchor 和 focus 均已设置）时为 true。
 * @param s - 要检查的选择状态。
 * @returns 选择处于活动状态时为 true。
 */
export function hasSelection(s: SelectionState): boolean {
  return s.anchor !== null && s.focus !== null;
}

/**
 * 规范化的选区边界：按阅读顺序 start 始终在 end 之前。
 * 无活动选区时返回 null。
 * @param s - 要检查的选择状态。
 * @returns 规范化的起始/结束单元格；无活动选区时返回 null。
 */
function selectionBounds(s: SelectionState): {
  start: { col: number; row: number };
  end: { col: number; row: number };
} | null {
  if (!s.anchor || !s.focus) return null;
  const start = comparePoints(s.anchor, s.focus) <= 0 ? s.anchor : s.focus;
  const end = comparePoints(s.anchor, s.focus) <= 0 ? s.focus : s.anchor;
  // 栅栏钳制（面板起始手势）：将矩形限制到
  // 锚点的 noSelect 列在每一行上运行——在……内部的垂直拖拽
  // 侧面板只选择面板列，绝不选择聊天列
  // 共享中间行。
  if (s.fence !== undefined) {
    const colStart = clamp(start.col, s.fence.colStart, s.fence.colEnd);
    const colEnd = clamp(end.col, s.fence.colStart, s.fence.colEnd);
    if (start.row === end.row && colStart > colEnd) return null;
    return { start: { col: colStart, row: start.row }, end: { col: colEnd, row: end.row } };
  }
  return { start, end };
}

function paneSpan(s: SelectionState, screen: Screen, row: number) {
  return s.paneId === undefined ? undefined : screen.selectionPanes?.get(s.paneId)?.get(row);
}

function paneCellVisible(s: SelectionState, screen: Screen, row: number, col: number): boolean {
  return !paneSpan(s, screen, row)?.excluded?.some(
    (range) => col >= range.start && col < range.end,
  );
}

function selectedWrap(s: SelectionState, screen: Screen, row: number): number {
  return s.paneId === undefined
    ? (screen.softWrap[row] ?? 0)
    : (paneSpan(s, screen, row)?.wrap ?? 0);
}

/** 当面板水平重排时将逻辑文本偏移映射回单元格。
 * 使用与复制路径相同的 noSelect、wrap 与字素规则。语义图像区域无法映射到
 * 字符单元格，保留过期防护。
 */
function paneTextMap(
  s: SelectionState,
  screen: Screen,
): { text: string; points: Point[] } | undefined {
  const spans = screen.selectionPanes?.get(s.paneId!);
  if (!spans) return;
  let text = '';
  const points: Point[] = [];
  for (const [row, span] of [...spans].sort(([a], [b]) => a - b)) {
    if (
      screen.noSelect
        .subarray(row * screen.width + span.start, row * screen.width + span.end)
        .every((bit) => bit === 1)
    )
      continue;
    const data = extractRowText(screen, row, span.start, span.end - 1, true, false, s);
    if (data.regions.length > 0) return;
    if (text.length > 0 && !data.sw) {
      text += '\n';
      points.push({ col: span.start, row });
    }
    const rowPoints: Point[] = [];
    for (let col = span.start; col < span.end; col++) {
      if (screen.noSelect[row * screen.width + col] === 1 || !paneCellVisible(s, screen, row, col))
        continue;
      const cell = cellAt(screen, col, row);
      if (!cell || cell.width === CellWidth.SpacerTail || cell.width === CellWidth.SpacerHead)
        continue;
      for (let i = 0; i < cell.char.length; i++) rowPoints.push({ col, row });
    }
    text += data.text;
    for (let i = 0; i < data.text.length; i++)
      points.push(rowPoints[i] ?? { col: span.end - 1, row });
  }
  return { text: text.trimEnd(), points: points.slice(0, text.trimEnd().length) };
}

/** 窗格重排时按逻辑偏移而非屏幕列重新锚定。 */
export function refreshSelectionPane(
  s: SelectionState,
  screen: Screen,
  previous?: Screen,
): boolean {
  if (s.paneId === undefined || s.anchor === null) return false;
  const span =
    paneSpan(s, screen, s.anchor.row) ??
    screen.selectionPanes?.get(s.paneId)?.values().next().value;
  if (!span) {
    clearSelection(s);
    return true;
  }
  // 捕获的锚点不再表示被钳制到视口边缘的那一行。
  // 其替代品可能在同一 diff 窗格内具有不同的跨度；
  // 即使锚点离开，视口窗格仍提供其列几何。
  if (s.virtualAnchorRow !== undefined && !span.viewport) return false;
  const old = s.fence;
  const delta = span.start - (old?.colStart ?? span.start);
  const changed = delta !== 0 || old?.colEnd !== span.end - 1;
  if (changed && s.focus && previous) {
    const bounds = selectionBounds(s)!;
    const before = paneTextMap(s, previous);
    const after = paneTextMap(s, screen);
    if (before && after && before.text === after.text) {
      const first = before.points.findIndex((point) => comparePoints(point, bounds.start) >= 0);
      let last = before.points.length - 1;
      while (last >= 0 && comparePoints(before.points[last]!, bounds.end) > 0) last--;
      if (first >= 0 && last >= first && after.points[first] && after.points[last]) {
        const reverse = comparePoints(s.anchor, s.focus) > 0;
        s.anchor = { ...after.points[reverse ? last : first]! };
        s.focus = { ...after.points[reverse ? first : last]! };
        // 重新映射的点再次可见：旧的钳制列会
        // 恢复 resize 前窗格中的过期列。行保持跟踪
        // 用于屏幕外捕获的范围。
        s.virtualAnchorCol = undefined;
        s.virtualFocusCol = undefined;
        s.offScreen = undefined;
        // 完成的词/行选区不再需要旧的屏幕跨度。
        s.anchorSpan = null;
      } else s.stale = true;
    } else {
      // 同时替换/裁剪内容的 resize 不能证明
      // 旧选区仍表示它。绝不认可已变化的剪贴板字节。
      s.stale = true;
    }
  } else if (changed) {
    for (const point of new Set([s.anchor, s.focus, s.anchorSpan?.lo, s.anchorSpan?.hi])) {
      if (point) point.col = clamp(point.col + delta, span.start, span.end - 1);
    }
    if (s.virtualAnchorCol !== undefined) {
      s.virtualAnchorCol = clamp(s.virtualAnchorCol + delta, span.start, span.end - 1);
    }
    if (s.virtualFocusCol !== undefined) {
      s.virtualFocusCol = clamp(s.virtualFocusCol + delta, span.start, span.end - 1);
    }
  }
  s.fence = { colStart: span.start, colEnd: span.end - 1 };
  return changed;
}

/** 从单个屏幕行提取文本，以及它触及的复制区域。
 *  当下一行是软换行续行（screen.softWrap[row+1]!==0）时，
 *  钳制到该内容结束列并跳过尾部裁剪，使
 *  词分隔空格在拼接后得以保留。钳制为何必要见 Screen.softWrap
 *  的说明。 */
function extractRowText(
  screen: Screen,
  row: number,
  colStart: number,
  colEnd: number,
  continuesSelection: boolean,
  includeNoSelect = false,
  selection?: SelectionState,
): SelectionRow {
  const noSelect = screen.noSelect;
  const copyRegion = screen.copyRegion;
  const rowOff = row * screen.width;
  const next =
    row + 1 < screen.height
      ? selection
        ? selectedWrap(selection, screen, row + 1)
        : screen.softWrap[row + 1]!
      : 0;
  const contentEnd = Math.abs(next);
  const lastCol = contentEnd > 0 ? Math.min(colEnd, contentEnd - 1) : colEnd;
  let line = '';
  const regions: SelectionRegion[] = [];
  let lastRegion = 0;
  for (let col = colStart; col <= lastCol; col++) {
    if (selection && !paneCellVisible(selection, screen, row, col)) continue;
    // 跳过标记为 noSelect 的单元格（槽位、行号、diff 标记），除非
    // 此手势锚定在 noSelect 区域内（方向围栏：
    // 源自面板的拖动会选择面板文本）。在 cellAt 之前检查以避免
    // 被排除单元格的解码成本。
    if (!includeNoSelect && noSelect[rowOff + col] === 1) continue;
    // 复制区域（公式图像）为其每个连续段贡献一个条目
    // 单元格：它所代表的文本，位于这些单元格在此处占据的偏移处。
    // resolveCopyRegions 每次选择插入一次。
    const region = copyRegion?.[rowOff + col] ?? 0;
    if (region !== 0) {
      if (region !== lastRegion) {
        regions.push({ at: line.length, id: region, text: screen.copyTexts?.get(region) ?? '' });
      }
      lastRegion = region;
      continue;
    }
    lastRegion = 0;
    const cell = cellAt(screen, col, row);
    if (!cell) continue;
    // 跳过 spacer 尾部（宽字符的后半部分）——头部已经
    // 包含完整字素。SpacerHead 是行尾的空白。
    if (cell.width === CellWidth.SpacerTail || cell.width === CellWidth.SpacerHead) {
      continue;
    }
    line += cell.char;
  }
  // 仅当选区连接到下一行时才恢复被省略的分隔符。
  if (continuesSelection && next < 0 && colStart <= lastCol && lastCol === contentEnd - 1)
    line += ' ';
  // 尾部裁剪只能吃掉最后区域之后写入的空白：一个
  // 区域的单元格是内容（公式的框），因此分隔它的空格
  // 来自其之前文本的……得以保留。它所替代的标记从未
  // 空白，这正是过去保护该空格的东西。
  const tail = regions.length > 0 ? regions[regions.length - 1]!.at : 0;
  return {
    text: contentEnd > 0 ? line : line.slice(0, tail) + line.slice(tail).replace(/\s+$/, ''),
    sw: (selection ? selectedWrap(selection, screen, row) : screen.softWrap[row]) !== 0,
    regions,
  };
}

/**
 * 应用提取行的复制区域：一个区域的文本按阅读顺序在其第一行出现一次；
 * 只包含空白单元和已复制区域的行（块公式图像的下部行）被丢弃；
 * 多行区域另起一行，不带其左侧的缩进。
 *
 * 区域作为数据到达（id + offset + text），从不作为 `text` 内的字符：
 * 一行的字符是模型输出，其中任何内容都不得被回读为元数据。
 */
function resolveCopyRegions(rows: readonly SelectionRow[]): { text: string; sw: boolean }[] {
  const emitted = new Set<number>();
  const resolved: { text: string; sw: boolean }[] = [];
  for (const row of rows) {
    if (row.regions.length === 0) {
      resolved.push({ text: row.text, sw: row.sw });
      continue;
    }
    let copied = false;
    let repeated = false;
    let text = '';
    let at = 0;
    for (const region of row.regions) {
      const start = Math.min(region.at, row.text.length);
      text += row.text.slice(at, start);
      at = start;
      if (emitted.has(region.id)) {
        repeated = true;
        continue;
      }
      emitted.add(region.id);
      copied = true;
      if (region.text.includes('\n') && text.trim() === '') text = '';
      text += region.text;
    }
    text += row.text.slice(at);
    if (repeated && !copied && text.trim() === '') continue;
    resolved.push({ text, sw: row.sw });
  }
  return resolved;
}

/** 选中文本的累加器，将软换行的行合并回逻辑行。push(text, sw) 仅在
 *  sw=false（即该行开始一个新的逻辑行）时在 text 之前追加换行符。
 *  sw=true 的行会拼接到上一行之后。 */
function joinRows(lines: string[], text: string, sw: boolean | undefined): void {
  if (sw && lines.length > 0) {
    lines[lines.length - 1] += text;
  } else {
    lines.push(text);
  }
}

/**
 * 对高亮覆盖的各行重新计算哈希，并在它们于本帧内发生变化、却没有配套的
 * 位移时锁存 `stale`。
 *
 * 复制读取的是提交时刻占据高亮屏幕坐标的任意文本。当转录记录在原位替换
 * 这些行而高亮保持不动时（流式输出覆盖已折叠的行、卡片在锚点下方收起），
 * 复制到的就是移入的内容——明显错误的文本，而不是宽度 bug 造成的乱码。
 * 跟随/缩放位移让高亮锚定在会移动的文本上；本守卫捕获的是互补的情形：
 * 坐标静止，内容移动。
 *
 * 每个渲染帧调用一次（渲染后、交换前），作用于复制将要读取的那一帧。
 * 哈希通过单元格的 TEXT——`charPool.get(charId)`——而非其池索引，覆盖
 * 每个被覆盖行中的每个可见单元格（与 getSelectedText 相同的可见性规则：
 * 跳过 noSelect 和 spacer 单元格），再加上决定这些单元格如何排布成行的
 * 两个软换行输入（该行自身的 `softWrap[row]`，以及 extractRowText 读取
 * 作为本行内容结束位置的 `softWrap[row + 1]`）。styleId 被排除，使选区
 * 叠加层和语法高亮本身不会触发该守卫。
 *
 * 为什么用内容而不是 charId：charId 是指向分代 CharPool 的索引，不是
 * 稳定标识。Ink.resetPools()（ink.tsx）大约每 5 分钟换入一个全新的
 * CharPool，并通过 migrateScreenPools 重新 intern 前台帧，因此同一个字形
 * 会以不同的编号回来。对 id 做哈希会把这种重新编号读成“被覆盖的行变了”，
 * 从而以内容过期提示拒绝一次完全合法的复制——在什么都没被替换的屏幕上
 * 误报。池查找是一次数组索引加上 1-2 个码元的哈希循环，实测完整 200x50
 * 选区约 0.05ms（200x200 约 0.14ms），即不比直接对 id 做哈希差。
 *
 * 哈希只是预过滤器；裁决依据是复制出的文本。对换行输入做哈希可以保留
 * 一份廉价的屏幕签名，但这些输入可能在复制将要输出的字节完全不变时发生
 * 移动：把下一行的换行位从 0 翻到超出选区最后一列的值，只会切换行尾空白
 * 的裁剪，而在选中的列已经填满时这是不可见的（实测：流式尾部在高亮下方
 * 很远的位置写入了一行，换行记账随之移动，守卫却拒绝了一次合法复制——
 * 高亮明明还精确地停在正确文本上，却弹出了“选区下方内容已变化”的提示）。
 * 因此当哈希变化时，这里会把 `getSelectedText` 与基线文本比较，只有在
 * 字节确实不同时才锁存——与复制本身输出的表达式相同，这使得裁决既完备
 * （不漏掉真实替换）又可靠（不拒绝未变文本）。文本只做比较，不逐帧存储：
 * 提取只在几何变化（每次拖动运动一次）和疑似变化时运行，从不在稳态帧
 * 运行。
 *
 * @param s - 要计算指纹的选区状态。
 * @param screen - 本帧的屏幕缓冲区。
 * @param coordinated - 当本帧平移了选区端点（跟随位移或视口缩放）时为
 *   true；此类帧中指纹变化是预期内的内容滚动，而非覆盖。
 * @returns 当本次调用中有非配套的变化锁存了 `stale` 时返回 true。
 */
export function refreshSelectionFingerprint(
  s: SelectionState,
  screen: Screen,
  coordinated: boolean,
): boolean {
  const b = selectionBounds(s);
  if (!b) {
    s.coveredFingerprint = null;
    s.coveredText = null;
    s.coveredGeometry = null;
    return false;
  }
  // 任何几何变化都会重新基线化：拖拽移动、单词/行扩展、
  // 键盘平移、多次点击——用户重新定义了高亮内容，因此
  // 下一次复制合法地读取新带的当前文本。只有
  // 静止高亮可能过时。
  const geometry = `${b.start.row}:${b.start.col}-${b.end.row}:${b.end.col}`;
  if (geometry !== s.coveredGeometry) {
    // 被动跟随/resize 必须记录其几何信息，而不解锁
    // 在此帧或下一个静止帧上过期选择。
    if (!coordinated) s.stale = false;
    s.coveredGeometry = geometry;
    s.coveredFingerprint = null;
    s.coveredText = null;
  }
  if (s.stale) return false;
  if (s.paneId !== undefined) {
    const text = getSelectedText(s, screen);
    const changed = s.coveredText !== null && s.coveredText !== text && !coordinated;
    s.coveredText = text;
    if (changed) s.stale = true;
    return changed;
  }
  const { cells, noSelect, width, height, charPool, softWrap } = screen;
  const copyRegion = screen.copyRegion;
  const copyTexts = screen.copyTexts;
  const coveredRegions = new Set<number>();
  let h = 0x811c9dc5;
  for (let row = b.start.row; row <= b.end.row; row++) {
    if (row < 0 || row >= height) continue;
    const rowOff = row * width;
    // 列边界精确镜像 getSelectedText：边界行哈希
    // 仅从 start.col / 到 end.col。追加到……的流式文本
    // 被覆盖的行位于所选列范围之外（稳定的头部被选中，
    // 实时尾部仍在写入）不得锁存过期值——复制将不会
    // 仍读取那些列。
    let colStart = row === b.start.row ? b.start.col : 0;
    let colEnd = row === b.end.row ? b.end.col : width - 1;
    // 镜像 getSelectedText 的围栏交集（相同标志、相同行）：
    // 哈希必须恰好覆盖复制操作会读取的那些单元格。
    if (s.fence !== undefined) {
      colStart = Math.max(colStart, s.fence.colStart);
      colEnd = Math.min(colEnd, s.fence.colEnd);
      if (colStart > colEnd) continue;
    }
    for (let col = colStart; col <= colEnd; col++) {
      const ci = (rowOff + col) * 2;
      // word1 的低 2 位是单元格宽度；SpacerTail/SpacerHead 携带
      // 自身没有文本。
      if ((cells[ci + 1]! & 3) >= CellWidth.SpacerTail) continue;
      // 镜像 extractRowText 的 noSelect 跳过（相同栅栏标志）：哈希
      // 必须恰好覆盖复制会读取的单元格。
      if (noSelect![rowOff + col] === 1 && !s.includeNoSelectCells) continue;
      // 复制区域（公式图像）也是内容：其单元格是空白的，
      // 因此若没有这一项，静止高亮下替换的公式
      // 会哈希相同，而复制的 SOURCE 已改变。将 id 折入
      // 在其位置，使用其自身常量，使 id 永远不会代替
      // 顶替相邻单元格的码元；区域 TEXT 随后跟随
      // 单元格循环。
      const region = copyRegion?.[rowOff + col] ?? 0;
      if (region !== 0) {
        coveredRegions.add(region);
        h = Math.imul(h ^ 0x7feb352d ^ region, 0x9e3779b9);
      }
      // 通过池解析 id 并哈希实际字符——
      // getSelectedText 为该单元格会发出的确切字符串。两个
      // 持有相同 glyph 的池哈希相同，因此代际
      // 池交换在此不可见；不同的字形则不是。
      const ch = charPool.get(cells[ci]!);
      for (let k = 0; k < ch.length; k++) {
        h = Math.imul(h ^ ch.charCodeAt(k), 0x01000193);
      }
    }
    // 行分隔符 + 该行的软换行位：getSelectedText 连接一个
    // 换行行接到上一行且没有换行符（softWrap[row]!==0）
    // 但否则会发出真实换行——相同的单元格，翻转的
    // 换行位产生不同的副本，因此指纹必须能看到它。
    h = Math.imul(h ^ 0x9e3779b9 ^ (softWrap[row]! !== 0 ? 0x51ed270b : 0), 0x85ebca6b);
    // 下方行是此行的复制输入。extractRowText 读取
    // softWrap[row + 1] 作为本行的内容末尾：!== 0 表示该行换行
    // 进入下一个，这会将最后一列钳制到
    // min(colEnd, contentEnd - 1) 并抑制尾随空白裁剪。
    // 因此只翻转下一行的换行位会重写最后
    // 被覆盖行的尾随列（"A" → "A         "）用每个
    // 被覆盖的单元格未变——守卫必须看到换行，而不仅仅是
    // 单元格。精确哈希 extractRowText 消费的内容（0 = 未折行），以便
    // 不移动钳制位置的 contentEnd 变化仍然不可见
    // 而不是变成误报。
    const next = row + 1 < height ? softWrap[row + 1]! : 0;
    const contentEnd = Math.abs(next);
    const wrapClamp = contentEnd > 0 ? Math.min(colEnd, contentEnd - 1) + 1 : 0;
    h = Math.imul(h ^ 0x27d4eb2f ^ (next < 0 ? -wrapClamp : wrapClamp), 0x165667b1);
  }
  // 区域贡献的字节存在于单元格外（Screen.copyTexts），
  // 因此在此对其哈希——按 id 顺序，位于上方位置项之后，使
  // 来源变化会改变哈希，下方字节判定可以拒绝它。
  //
  // Id 和文本码元都作为普通数字折叠，而图片 id
  // 可以等于某个码元（id 65 紧邻以 "A" 开头的源）：
  // 没有分隔符时，`id 65 + "AY"` 的哈希与 `id 1, "XA"` 加上
  // `id 65, "Y"`，而守卫漏掉了该交换。将 id 归并到其自身的
  // 常量并以长度界定文本。（这是指纹，而非
  // 双射 —— 下方的字节比较即为裁决。）
  for (const id of [...coveredRegions].sort((a, b) => a - b)) {
    const regionText = copyTexts?.get(id) ?? '';
    h = Math.imul(h ^ 0x7feb352d ^ id, 0x01000193);
    h = Math.imul(h ^ regionText.length, 0x01000193);
    for (let k = 0; k < regionText.length; k++) {
      h = Math.imul(h ^ regionText.charCodeAt(k), 0x01000193);
    }
  }
  if (s.coveredFingerprint === null) {
    // 观察到该选区的第一帧：建立基线，不做判定。文本是
    // 也在此捕获——它是下一次哈希变化所依据的真实基准
    // 作为判断依据，且只能在基线帧为……时读取
    // 仍在屏幕上。
    s.coveredFingerprint = h;
    s.coveredText = getSelectedText(s, screen);
    return false;
  }
  if (h === s.coveredFingerprint) return false;
  // 哈希变了：根据发出的文本而非哈希做判定。一个 wrap 位
  // 在选区下方翻转（或任何其他不改变
  // 复制将发送的字节）不得拒绝合法的复制。
  const text = getSelectedText(s, screen);
  if (text === s.coveredText) {
    // 相同字节，不同布局簿记：接受并重新基线。
    s.coveredFingerprint = h;
    return false;
  }
  s.coveredFingerprint = h;
  s.coveredText = text;
  if (coordinated) return false;
  s.stale = true;
  return true;
}

/**
 * 从屏幕缓冲区的选区范围内提取文本。
 * 各行以换行连接，除非屏幕的 softWrap 位图
 * 将某行标记为自动折行续行——这些行会拼接到
 * 上一行，使复制的文本匹配逻辑源码行，
 * 而非视觉上的折行布局。每个逻辑行最后一个
 * 片段上的尾随空白会被裁剪。宽字符占位格会被
 * 跳过。拖拽滚动期间滚出视口的行
 * 会连同其捕获的 softWrap 位一起从
 * scrolledOffAbove/Below 累加器重新拼接回来。
 * @param s - 要读取的选区状态。
 * @param screen - 要从中提取的屏幕缓冲区。
 * @returns 选中的文本；无活动选区时
 *   返回空字符串。
 */
export function getSelectedText(s: SelectionState, screen: Screen): string {
  const b = selectionBounds(s);
  if (!b) return '';
  const { start, end } = b;
  const lines: string[] = [];

  const rows: SelectionRow[] = [];
  // 当两个端点都离开同一边缘时，钳制后的 start/end 不是
  // 已选中：它们现在指向新内容。累加器已经持有
  // 整个选择，因此完全跳过可见读取。
  if (s.offScreen === 'above') {
    rows.push(...s.scrolledOffAbove);
  } else if (s.offScreen === 'below') {
    rows.push(...s.scrolledOffBelow);
  } else {
    for (let i = 0; i < s.scrolledOffAbove.length; i++) {
      rows.push(s.scrolledOffAbove[i]!);
    }

    for (let row = start.row; row <= end.row; row++) {
      let rowStart = row === start.row ? start.col : 0;
      let rowEnd = row === end.row ? end.col : screen.width - 1;
      // Fence（面板来源的手势）适用于每一行，而不仅是
      // 端点：中间行不得跨越到聊天列中。
      const pane = paneSpan(s, screen, row);
      if (s.paneId !== undefined && !pane) continue;
      const fence = pane ? { colStart: pane.start, colEnd: pane.end - 1 } : s.fence;
      if (fence !== undefined) {
        rowStart = Math.max(rowStart, fence.colStart);
        rowEnd = Math.min(rowEnd, fence.colEnd);
        if (rowStart > rowEnd) continue;
      }
      if (
        s.paneId !== undefined &&
        (screen.noSelect
          .subarray(row * screen.width + rowStart, row * screen.width + rowEnd + 1)
          .every((bit) => bit === 1) ||
          pane?.excluded?.some((range) => range.start <= rowStart && range.end > rowEnd))
      )
        continue;
      rows.push(
        extractRowText(
          screen,
          row,
          rowStart,
          rowEnd,
          row < end.row || s.scrolledOffBelow.length > 0,
          s.includeNoSelectCells,
          s,
        ),
      );
    }

    for (let i = 0; i < s.scrolledOffBelow.length; i++) {
      rows.push(s.scrolledOffBelow[i]!);
    }
  }

  for (const row of resolveCopyRegions(rows)) joinRows(lines, row.text, row.sw);

  return lines.join('\n');
}

/**
 * 在拖动滚动期间，从即将滚出视口的行中捕获文本，且要在 scrollBy 覆盖它们
 * 之前。只捕获与选区相交的行，锚点侧边界行使用选区的列边界。捕获锚点行
 * 之后，anchor.col 和 anchorSpan 的列都重置为窗格边界，使后续捕获和最终
 * 的 getSelectedText 不会把过期的列约束重新施加到已不在原始锚点下的内容上。
 * 两个 span 列都重置（不只是近侧）：在被阻断的反向后拖动可能翻转方向，
 * extendSelection 随后会读取相反的 span 侧——否则该侧仍会保留原始单词
 * 边界，并截断随后捕获的一行。
 *
 * side='above'：从顶部滚出的行（向下拖动，anchor=start）。
 * side='below'：从底部滚出的行（向上拖动，anchor=end）。
 * @param s - 要更新的选区状态。
 * @param screen - 从中读取行的屏幕缓冲区。
 * @param firstRow - 即将滚出的第一个视口行。
 * @param lastRow - 即将滚出的最后一个视口行。
 * @param side - 行从哪个视口边缘滚出。
 * @param screenRowOffset - 捕获行减去此偏移量即索引前一屏幕。
 * @param focusRowOffset - 将屏幕本地拖动焦点映射回待定位移之前。
 */
export function captureScrolledRows(
  s: SelectionState,
  screen: Screen,
  firstRow: number,
  lastRow: number,
  side: 'above' | 'below',
  screenRowOffset = 0,
  focusRowOffset = 0,
): void {
  if (!s.anchor || !s.focus || firstRow > lastRow) return;
  // 捕获逻辑端点，而不是它们的视口边缘占位符。
  // 实时拖动使焦点保持在屏幕局部：将其新范围映射回
  // 本帧的传出行也包含超出旧焦点的内容。
  const anchor = {
    col: s.virtualAnchorCol ?? s.anchor.col,
    row: s.virtualAnchorRow ?? s.anchor.row,
  };
  const focus = {
    col: s.virtualFocusCol ?? s.focus.col,
    row: (s.virtualFocusRow ?? s.focus.row) + focusRowOffset,
  };
  const forward = comparePoints(anchor, focus) <= 0;
  const start = forward ? anchor : focus;
  const end = forward ? focus : anchor;
  // 只有移动之后选中的行才属于传出捕获。
  // 这也处理实时拖动跨其锚点反转方向的情况。
  const lo = Math.max(firstRow, start.row);
  const hi = Math.min(lastRow, end.row);
  if (lo > hi) return;

  const width = screen.width;
  const edgeLo = s.fence?.colStart ?? 0;
  const edgeHi = s.fence?.colEnd ?? width - 1;
  const captured: SelectionRow[] = [];
  for (let row = lo; row <= hi; row++) {
    const screenRow = row - screenRowOffset;
    const pane = paneSpan(s, screen, screenRow);
    if (s.paneId !== undefined && !pane) continue;
    const colStart = Math.max(
      row === start.row ? start.col : 0,
      pane?.start ?? s.fence?.colStart ?? 0,
    );
    const colEnd = Math.min(
      row === end.row ? end.col : width - 1,
      pane ? pane.end - 1 : (s.fence?.colEnd ?? width - 1),
    );
    if (
      colStart > colEnd ||
      (s.paneId !== undefined &&
        (screen.noSelect
          .subarray(screenRow * width + colStart, screenRow * width + colEnd + 1)
          .every((bit) => bit === 1) ||
          pane?.excluded?.some((range) => range.start <= colStart && range.end > colEnd)))
    )
      continue;
    captured.push(
      extractRowText(
        screen,
        screenRow,
        colStart,
        colEnd,
        row < end.row || s.scrolledOffBelow.length > 0,
        s.includeNoSelectCells,
        s,
      ),
    );
  }

  if (side === 'above') {
    // 最新行放在上方累积器的底部（最接近
    // 屏幕内容按阅读顺序）。
    s.scrolledOffAbove.push(...captured);
    // 我们刚捕获选区的顶部。锚点（=起始，当
    // 向下拖拽）现在指向将滚出的内容；其
    // 列约束被应用到了捕获的行。重置到窗格边缘，使
    // 下一个 tick 和最终的 getSelectedText 读取整行。
    if (anchor.row === start.row && lo === start.row) {
      s.virtualAnchorCol ??= anchor.col;
      s.anchor = { col: edgeLo, row: s.anchor.row };
      if (s.anchorSpan) {
        s.anchorSpan = {
          kind: s.anchorSpan.kind,
          lo: { col: edgeLo, row: s.anchorSpan.lo.row },
          hi: { col: edgeHi, row: s.anchorSpan.hi.row },
        };
      }
    }
  } else {
    // 最新的行放在下方累加器的顶部 — 它们
    // 最接近屏幕内容。
    s.scrolledOffBelow.unshift(...captured);
    if (anchor.row === end.row && hi === end.row) {
      s.virtualAnchorCol ??= anchor.col;
      s.anchor = { col: edgeHi, row: s.anchor.row };
      if (s.anchorSpan) {
        s.anchorSpan = {
          kind: s.anchorSpan.kind,
          lo: { col: edgeLo, row: s.anchorSpan.lo.row },
          hi: { col: edgeHi, row: s.anchorSpan.hi.row },
        };
      }
    }
  }
}

/** 可见行上选中的列，排除空行和尾部填充。 */
function selectedRowColumns(
  screen: Screen,
  selection: SelectionState,
  row: number,
  start: Point,
  end: Point,
): { start: number; end: number } | null {
  if (row < 0 || row >= screen.height) return null;
  const width = screen.width;
  let colStart = Math.max(0, row === start.row ? start.col : 0);
  let colEnd = row === end.row ? Math.min(end.col, width - 1) : width - 1;
  const pane = paneSpan(selection, screen, row);
  if (selection.paneId !== undefined && !pane) return null;
  const fence = pane ? { colStart: pane.start, colEnd: pane.end - 1 } : selection.fence;
  if (fence !== undefined) {
    colStart = Math.max(colStart, fence.colStart);
    colEnd = Math.min(colEnd, fence.colEnd);
  }
  if (colStart > colEnd) return null;
  const rowOff = row * width;
  // 查找最后一个内容单元格时忽略排除列：其中的文本
  // 侧面板不得扩展源自聊天的高亮或光标。
  const rowStart = fence?.colStart ?? 0;
  let rowEnd = Math.min(fence?.colEnd ?? width - 1, width - 1);
  const wrappedEnd = row + 1 < screen.height ? selectedWrap(selection, screen, row + 1) : 0;
  if (wrappedEnd > 0) rowEnd = Math.min(rowEnd, wrappedEnd - 1);
  for (let col = rowEnd; col >= rowStart; col--) {
    const idx = rowOff + col;
    if (
      !paneCellVisible(selection, screen, row, col) ||
      (screen.noSelect[idx] === 1 && !selection.includeNoSelectCells)
    )
      continue;
    const cell = cellAtIndex(screen, idx);
    if (cell.width === CellWidth.SpacerTail || cell.width === CellWidth.SpacerHead) continue;
    if ((screen.copyRegion?.[idx] ?? 0) !== 0 || cell.char.trim() !== '') {
      // 软换行片段保留源分隔空格；硬行
      // 修剪尾随空白，同时保留完整的末尾宽字形。
      colEnd = Math.min(
        colEnd,
        wrappedEnd > 0 ? rowEnd : col + (cell.width === CellWidth.Wide ? 1 : 0),
      );
      return colStart <= colEnd ? { start: colStart, end: colEnd } : null;
    }
  }
  return null;
}

/**
 * 解析可见选择的焦点侧边缘。空白行和
 * 填充不能拥有原生光标；向锚点步进直到找到被选中的
 * 内容。宽字形使用其头部单元格，与文本复制一致。
 */
export function getSelectionCursor(screen: Screen, selection: SelectionState): Point | null {
  if (selection.offScreen !== undefined) return null;
  const bounds = selectionBounds(selection);
  if (bounds === null) return null;
  const forward = comparePoints(selection.anchor!, selection.focus!) <= 0;
  const firstRow = Math.max(0, bounds.start.row);
  const lastRow = Math.min(screen.height - 1, bounds.end.row);
  const step = forward ? -1 : 1;
  for (let row = forward ? lastRow : firstRow; row >= firstRow && row <= lastRow; row += step) {
    const columns = selectedRowColumns(screen, selection, row, bounds.start, bounds.end);
    if (columns === null) continue;
    for (
      let col = forward ? columns.end : columns.start;
      col >= columns.start && col <= columns.end;
      col += step
    ) {
      const idx = row * screen.width + col;
      if (
        !paneCellVisible(selection, screen, row, col) ||
        (screen.noSelect[idx] === 1 && !selection.includeNoSelectCells)
      )
        continue;
      const cell = cellAtIndex(screen, idx);
      if (cell.width === CellWidth.SpacerTail || cell.width === CellWidth.SpacerHead) continue;
      return { col, row };
    }
  }
  return null;
}

/**
 * 通过更改选区范围内每个单元格的样式，将选区叠加层直接应用到屏幕缓冲区。
 * 在渲染器生成 Frame 之后、diff 之前调用——正常的 diffEach
 * 随后会把重新着色的单元格当作普通变化拾取，因此 LogUpdate
 * 保持为纯 diff 引擎，不感知选区。
 *
 * 使用*纯色*选区背景（由主题经 StylePool.
 * setSelectionBg 提供），它*替换*每个单元格的背景而*保留*其前景——
 * 与原生终端选区一致。此前使用 SGR-7 反转（逐单元格交换 fg/bg），
 * 在语法高亮文本上碎片化严重：每个不同的前景色都变成不同的背景条纹。
 *
 * 使用 StylePool 缓存，因此拖拽时每个单元格的唯一工作是 Map
 * 查找 + 打包整数写入。
 * @param screen - 要重新着色的屏幕缓冲区。
 * @param selection - 要突出显示其范围的选区。
 * @param stylePool - 提供选区背景的样式池。
 */
export function applySelectionOverlay(
  screen: Screen,
  selection: SelectionState,
  stylePool: StylePool,
  images: readonly TerminalImagePlacement[] = [],
): void {
  if (selection.offScreen !== undefined) return;
  const b = selectionBounds(selection);
  if (!b) return;
  const { start, end } = b;
  const width = screen.width;
  const noSelect = screen.noSelect;
  const covered = imageCoveredCells(images, width, screen.height);
  for (let row = start.row; row <= end.row && row < screen.height; row++) {
    const columns = selectedRowColumns(screen, selection, row, start, end);
    if (columns === null) continue;
    const rowOff = row * width;
    for (let col = columns.start; col <= columns.end; col++) {
      const idx = rowOff + col;
      // 跳过 noSelect 单元格 — 装订线在视觉上保持不变，所以
      // 明确它们不属于复制内容。周围的可选单元格
      // 仍高亮，使选区范围保持可见。一个手势
      // 锚定在 noSelect 单元格上（方向围栏）会反转此逻辑：
      // 这些单元格是选择的对象，因此必须高亮。
      if (
        !paneCellVisible(selection, screen, row, col) ||
        (noSelect[idx] === 1 && !selection.includeNoSelectCells)
      )
        continue;
      // 跳过被终端图像绘制覆盖的单元格：Kitty 绘制图像
      // 位于具有非默认背景的单元格之下，因此高亮单元格
      // 会隐藏图像（被选中的公式变成空白框）。
      if (covered?.has(idx) === true) continue;
      const cell = cellAtIndex(screen, idx);
      setCellStyleId(screen, col, row, stylePool.withSelectionBg(cell.styleId));
    }
  }
}

/**
 * 本帧实际绘制的终端图像下方的屏幕单元格索引
 * （未等待光栅、未被后续叠加层完全覆盖），
 * 没有时为 undefined。
 */
function imageCoveredCells(
  images: readonly TerminalImagePlacement[],
  width: number,
  height: number,
): Set<number> | undefined {
  let covered: Set<number> | undefined;
  for (const image of images) {
    if (image.graphicsReady === false || image.occludedFully === true) continue;
    const rect = image.clip ?? image;
    const top = Math.max(0, Math.floor(rect.y));
    const left = Math.max(0, Math.floor(rect.x));
    const bottom = Math.min(height, Math.floor(rect.y) + rect.rows);
    const right = Math.min(width, Math.floor(rect.x) + rect.columns);
    for (let row = top; row < bottom; row++) {
      for (let col = left; col < right; col++) (covered ??= new Set()).add(row * width + col);
    }
  }
  return covered;
}
