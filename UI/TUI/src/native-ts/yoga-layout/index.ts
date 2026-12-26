// UI/TUI/src/native-ts/yoga-layout/index.ts
/**
 * yoga-layout（Meta 的 flexbox 引擎）的纯 TypeScript 移植。
 *
 * 与 src/ink/layout/yoga.ts 使用的 `yoga-layout/load` API 表面相匹配。
 * 上游 C++ 源码仅 CalculateLayout.cpp 就有约 2500 行；本移植是简化的单遍
 * flexbox 实现，覆盖 Ink 实际使用的功能子集：
 *   - flex-direction（row/column + reverse）
 *   - flex-grow / flex-shrink / flex-basis
 *   - align-items / align-self（stretch、flex-start、center、flex-end）
 *   - justify-content（全部六个值）
 *   - margin / padding / border / gap
 *   - width / height / min / max（point、percent、auto）
 *   - position: relative / absolute
 *   - display: flex / none
 *   - measure 函数（用于文本节点）
 *
 * 为规范一致性也实现了（Ink 不使用）：
 *   - margin: auto（主轴 + 交叉轴，覆盖 justify/align）
 *   - 子项触及 min/max 约束时的多遍 flex 钳制
 *   - 尺寸不确定时针对容器 min/max 的 flex-grow/shrink
 *
 * 为规范一致性也实现了（Ink 不使用）：
 *   - flex-wrap: wrap / wrap-reverse（多行 flex）
 *   - align-content（在交叉轴上定位换行后的行）
 *
 * 为规范一致性也实现了（Ink 不使用）：
 *   - display: contents（子项提升到祖父，盒子移除）
 *
 * 为规范一致性也实现了（Ink 不使用）：
 *   - baseline 对齐（align-items/align-self: baseline）
 *
 * 未实现（Ink 不使用）：
 *   - aspect-ratio
 *   - box-sizing: content-box
 *   - RTL 方向（Ink 始终传 Direction.LTR）
 *
 * 上游：https://github.com/facebook/yoga
 */

import {
  Align,
  BoxSizing,
  Dimension,
  Direction,
  Display,
  Edge,
  Errata,
  ExperimentalFeature,
  FlexDirection,
  Gutter,
  Justify,
  MeasureMode,
  Overflow,
  PositionType,
  Unit,
  Wrap,
} from './enums';

export {
  Align,
  BoxSizing,
  Dimension,
  Direction,
  Display,
  Edge,
  Errata,
  ExperimentalFeature,
  FlexDirection,
  Gutter,
  Justify,
  MeasureMode,
  Overflow,
  PositionType,
  Unit,
  Wrap,
};

// --
// 值类型

/**
 * 尺寸值：单位种类加数值。单位为 undefined 或 auto 时
 * 数值为 NaN。
 */
type Value = {
  unit: Unit;
  value: number;
};

const UNDEFINED_VALUE: Value = { unit: Unit.Undefined, value: NaN };
const AUTO_VALUE: Value = { unit: Unit.Auto, value: NaN };

function pointValue(v: number): Value {
  return { unit: Unit.Point, value: v };
}
function percentValue(v: number): Value {
  return { unit: Unit.Percent, value: v };
}

function resolveValue(v: Value, ownerSize: number): number {
  switch (v.unit) {
    case Unit.Point:
      return v.value;
    case Unit.Percent:
      return isNaN(ownerSize) ? NaN : (v.value * ownerSize) / 100;
    default:
      return NaN;
  }
}

function isDefined(n: number): boolean {
  return !isNaN(n);
}

// 用于布局缓存输入比较的 NaN 安全相等性判断
function sameFloat(a: number, b: number): boolean {
  return a === b || (a !== a && b !== b);
}

// --
// 布局结果（计算值）

type Layout = {
  left: number;
  top: number;
  width: number;
  height: number;
  measuredWidth: number;
  // 计算出的逐边值（解析为物理边）
  border: [number, number, number, number]; // left, top, right, bottom
  padding: [number, number, number, number];
  margin: [number, number, number, number];
};

// --
// 样式（输入值）

type Style = {
  direction: Direction;
  flexDirection: FlexDirection;
  justifyContent: Justify;
  alignItems: Align;
  alignSelf: Align;
  alignContent: Align;
  flexWrap: Wrap;
  overflow: Overflow;
  display: Display;
  positionType: PositionType;

  flexGrow: number;
  flexShrink: number;
  flexBasis: Value;

  // 由 Edge 枚举索引的 9 元素边数组
  margin: Value[];
  padding: Value[];
  border: Value[];
  position: Value[];

  // 由 Gutter 枚举索引的 3 元素装订线数组
  gap: Value[];

  width: Value;
  height: Value;
  minWidth: Value;
  minHeight: Value;
  maxWidth: Value;
  maxHeight: Value;
};

function defaultStyle(): Style {
  return {
    direction: Direction.Inherit,
    flexDirection: FlexDirection.Column,
    justifyContent: Justify.FlexStart,
    alignItems: Align.Stretch,
    alignSelf: Align.Auto,
    alignContent: Align.FlexStart,
    flexWrap: Wrap.NoWrap,
    overflow: Overflow.Visible,
    display: Display.Flex,
    positionType: PositionType.Relative,
    flexGrow: 0,
    flexShrink: 0,
    flexBasis: AUTO_VALUE,
    margin: new Array(9).fill(UNDEFINED_VALUE),
    padding: new Array(9).fill(UNDEFINED_VALUE),
    border: new Array(9).fill(UNDEFINED_VALUE),
    position: new Array(9).fill(UNDEFINED_VALUE),
    gap: new Array(3).fill(UNDEFINED_VALUE),
    width: AUTO_VALUE,
    height: AUTO_VALUE,
    minWidth: UNDEFINED_VALUE,
    minHeight: UNDEFINED_VALUE,
    maxWidth: UNDEFINED_VALUE,
    maxHeight: UNDEFINED_VALUE,
  };
}

// --
// 边缘解析——yoga 的 9 边缘模型折叠为 4 个物理边缘

const EDGE_LEFT = 0;
const EDGE_TOP = 1;
const EDGE_RIGHT = 2;
const EDGE_BOTTOM = 3;

function resolveEdge(
  edges: Value[],
  physicalEdge: number,
  ownerSize: number,
  // 对 margin/position 允许 auto；对 padding/border，auto 解析为 0
  allowAuto = false,
): number {
  // 优先级：特定边 > horizontal/vertical > all
  let v = edges[physicalEdge]!;
  if (v.unit === Unit.Undefined) {
    if (physicalEdge === EDGE_LEFT || physicalEdge === EDGE_RIGHT) {
      v = edges[Edge.Horizontal]!;
    } else {
      v = edges[Edge.Vertical]!;
    }
  }
  if (v.unit === Unit.Undefined) {
    v = edges[Edge.All]!;
  }
  // Start/End 在 LTR 下映射到 Left/Right（Ink 始终为 LTR）
  if (v.unit === Unit.Undefined) {
    if (physicalEdge === EDGE_LEFT) v = edges[Edge.Start]!;
    if (physicalEdge === EDGE_RIGHT) v = edges[Edge.End]!;
  }
  if (v.unit === Unit.Undefined) return 0;
  if (v.unit === Unit.Auto) return allowAuto ? NaN : 0;
  return resolveValue(v, ownerSize);
}

function resolveEdgeRaw(edges: Value[], physicalEdge: number): Value {
  let v = edges[physicalEdge]!;
  if (v.unit === Unit.Undefined) {
    if (physicalEdge === EDGE_LEFT || physicalEdge === EDGE_RIGHT) {
      v = edges[Edge.Horizontal]!;
    } else {
      v = edges[Edge.Vertical]!;
    }
  }
  if (v.unit === Unit.Undefined) v = edges[Edge.All]!;
  if (v.unit === Unit.Undefined) {
    if (physicalEdge === EDGE_LEFT) v = edges[Edge.Start]!;
    if (physicalEdge === EDGE_RIGHT) v = edges[Edge.End]!;
  }
  return v;
}

function isMarginAuto(edges: Value[], physicalEdge: number): boolean {
  return resolveEdgeRaw(edges, physicalEdge).unit === Unit.Auto;
}

// _hasAutoMargin / _hasPosition 快速路径标志的设置辅助函数。
// Unit.Undefined = 0, Unit.Auto = 3.
function hasAnyAutoEdge(edges: Value[]): boolean {
  for (let i = 0; i < 9; i++) if (edges[i]!.unit === 3) return true;
  return false;
}
function hasAnyDefinedEdge(edges: Value[]): boolean {
  for (let i = 0; i < 9; i++) if (edges[i]!.unit !== 0) return true;
  return false;
}

// 热路径：一趟解析全部 4 条物理边，写入 `out`。
// 等价于以 allowAuto=false 调用 resolveEdge() 4 次，但提升了
// 共享回退查找（Horizontal/Vertical/All/Start/End）并避免
// 每次调用 layoutNode() 都分配一个新的 4 元数组。
function resolveEdges4Into(
  edges: Value[],
  ownerSize: number,
  out: [number, number, number, number],
): void {
  // 将回退值提升一次——4 条逐边链共享这些读取。
  const eH = edges[6]!; // Edge.Horizontal
  const eV = edges[7]!; // Edge.Vertical
  const eA = edges[8]!; // Edge.All
  const eS = edges[4]!; // Edge.Start
  const eE = edges[5]!; // Edge.End
  const pctDenom = isNaN(ownerSize) ? NaN : ownerSize / 100;

  // 左：edges[0] → Horizontal → All → Start
  let v = edges[0]!;
  if (v.unit === 0) v = eH;
  if (v.unit === 0) v = eA;
  if (v.unit === 0) v = eS;
  out[0] = v.unit === 1 ? v.value : v.unit === 2 ? v.value * pctDenom : 0;

  // 上：edges[1] → Vertical → All
  v = edges[1]!;
  if (v.unit === 0) v = eV;
  if (v.unit === 0) v = eA;
  out[1] = v.unit === 1 ? v.value : v.unit === 2 ? v.value * pctDenom : 0;

  // 右：edges[2] → Horizontal → All → End
  v = edges[2]!;
  if (v.unit === 0) v = eH;
  if (v.unit === 0) v = eA;
  if (v.unit === 0) v = eE;
  out[2] = v.unit === 1 ? v.value : v.unit === 2 ? v.value * pctDenom : 0;

  // 下：edges[3] → Vertical → All
  v = edges[3]!;
  if (v.unit === 0) v = eV;
  if (v.unit === 0) v = eA;
  out[3] = v.unit === 1 ? v.value : v.unit === 2 ? v.value * pctDenom : 0;
}

// --
// 轴辅助函数

function isRow(dir: FlexDirection): boolean {
  return dir === FlexDirection.Row || dir === FlexDirection.RowReverse;
}
function isReverse(dir: FlexDirection): boolean {
  return dir === FlexDirection.RowReverse || dir === FlexDirection.ColumnReverse;
}
function crossAxis(dir: FlexDirection): FlexDirection {
  return isRow(dir) ? FlexDirection.Column : FlexDirection.Row;
}
function leadingEdge(dir: FlexDirection): number {
  switch (dir) {
    case FlexDirection.Row:
      return EDGE_LEFT;
    case FlexDirection.RowReverse:
      return EDGE_RIGHT;
    case FlexDirection.Column:
      return EDGE_TOP;
    case FlexDirection.ColumnReverse:
      return EDGE_BOTTOM;
  }
}
function trailingEdge(dir: FlexDirection): number {
  switch (dir) {
    case FlexDirection.Row:
      return EDGE_RIGHT;
    case FlexDirection.RowReverse:
      return EDGE_LEFT;
    case FlexDirection.Column:
      return EDGE_BOTTOM;
    case FlexDirection.ColumnReverse:
      return EDGE_TOP;
  }
}

// --
// 公共类型

/**
 * 类文本叶子节点的测量函数。接收可用宽度和高度
 * 及其测量模式，并返回测量出的内容尺寸。
 */
type MeasureFunction = (
  width: number,
  widthMode: MeasureMode,
  height: number,
  heightMode: MeasureMode,
) => { width: number; height: number };

// --
// 配置

/**
 * Yoga 配置：点缩放因子、errata 标志以及 web 默认
 * 行为。镜像 yoga-layout/load 的 Config API。
 */
type Config = {
  pointScaleFactor: number;
  errata: Errata;
  useWebDefaults: boolean;
  free(): void;
  isExperimentalFeatureEnabled(_: ExperimentalFeature): boolean;
  setExperimentalFeatureEnabled(_: ExperimentalFeature, __: boolean): void;
  setPointScaleFactor(factor: number): void;
  getErrata(): Errata;
  setErrata(errata: Errata): void;
  setUseWebDefaults(v: boolean): void;
};

function createConfig(): Config {
  const config: Config = {
    pointScaleFactor: 1,
    errata: Errata.None,
    useWebDefaults: false,
    free() {},
    isExperimentalFeatureEnabled() {
      return false;
    },
    setExperimentalFeatureEnabled() {},
    setPointScaleFactor(f) {
      config.pointScaleFactor = f;
    },
    getErrata() {
      return config.errata;
    },
    setErrata(e) {
      config.errata = e;
    },
    setUseWebDefaults(v) {
      config.useWebDefaults = v;
    },
  };
  return config;
}

// --
// 节点实现

/**
 * flexbox 布局树中的一个节点。保存样式输入、计算出的布局
 * 结果、父/子节点树以及布局缓存。与
 * yoga-layout/load 的 Node API 对应。
 */
export class Node {
  /** 节点的输入样式值。 */
  style: Style;
  /** 节点计算后的布局结果：位置、尺寸，以及解析后的边框、内边距和外边距。 */
  layout: Layout;
  /** 父节点，根节点为 null。 */
  parent: Node | null;
  /** 按插入顺序排列的子节点。 */
  children: Node[];
  /** 类文本叶节点的测量函数，未设置时为 null。 */
  measureFunc: MeasureFunction | null;
  /** 创建此节点时使用的配置。 */
  config: Config;
  /** 此节点或其子树自上次布局以来是否发生变化。 */
  isDirty_: boolean;
  /** 此节点是否为其父节点的基线参照。 */
  isReferenceBaseline_: boolean;

  /**
   * 每次布局的暂存（非公开 API）
   * 此节点在当前布局遍历中的 flex-basis。
   */
  _flexBasis = 0;
  /** 当前布局遍历中此节点的主轴尺寸。 */
  _mainSize = 0;
  /** 当前布局遍历中此节点的交叉轴尺寸。 */
  _crossSize = 0;
  /** 此节点所放置的 flex 行索引。 */
  _lineIndex = 0;
  /**
   * 是否存在任意 auto 外边距边。由样式设置器维护的
   * 快速路径标志。根据 CPU 剖析，定位循环在每个布局过程中对每个子节点调用 isMarginAuto 6 次、
   * 调用 resolveEdgeRaw(position) 4 次——1000 节点基准测试中约 11k 次调用，
   * 几乎全部返回 false/undefined，因为
   * 大多数节点没有 auto 外边距，也没有定位内缩。这些标志让
   * 我们用单个分支直接跳到常见情况。
   */
  _hasAutoMargin = false;
  /** 是否设置了任何位置内缩。 */
  _hasPosition = false;
  /**
   * 是否设置了任意内边距边。与每个 layoutNode() 顶部的 3 次
   * resolveEdges4Into 调用采用相同模式。在 1000 节点基准测试中，约 67%
   * 的此类调用操作于全 undefined 的边数组（大多数节点没有
   * 边框；只有列有内边距；只有叶子单元有外边距）——
   * 单分支跳过优于约 20 次属性读取 + 约 15 次比较 + 4 次写入
   * 零。
   */
  _hasPadding = false;
  /** 是否设置了任何边框边。 */
  _hasBorder = false;
  /** 是否设置了任何外边距边。 */
  _hasMargin = false;
  /**
   * 上一次布局调用缓存的可用宽度。脏标记布局缓存：
   * 对应上游 CalculateLayout.cpp 的 layoutNodeInternal，当子树干净且
   * 我们询问的正是已缓存答案的同一个问题时，完全跳过该子树。
   * 使用两个槽位，因为每个节点通常先经历一次测量调用
   * （performLayout=false，来自 computeFlexBasis），随后是一次布局
   * 调用（performLayout=true），且每次父级遍历的输入不同——
   * 单槽位会反复抖动。重新布局基准（弄脏一个叶子、重算根）
   * 借此从 2.7x 降到 1.1x：干净的兄弟节点直接跳过，只有
   * 脏链重新计算。
   */
  _lW = NaN;
  /** 上次布局调用的缓存可用高度。 */
  _lH = NaN;
  /** 上次布局调用的缓存宽度测量模式。 */
  _lWM: MeasureMode = 0;
  /** 上次布局调用的缓存高度测量模式。 */
  _lHM: MeasureMode = 0;
  /** 上次布局调用的缓存所有者宽度。 */
  _lOW = NaN;
  /** 上次布局调用的缓存所有者高度。 */
  _lOH = NaN;
  /** 上次布局调用是否强制了宽度。 */
  _lFW = false;
  /** 上次布局调用是否强制了高度。 */
  _lFH = false;
  /**
   * 缓存布局过程输出宽度，在缓存命中时恢复。_hasL 会提前存储
   * 输入（计算前），但 layout.width/height 会被
   * 多条目缓存以及随后使用不同输入的计算调用修改。
   * 若不存储输出，_hasL 命中时会返回
   * 上一次调用碰巧留下的 layout.width/height——即 scrollbox 的
   * vpH=33→2624 bug。像多条目缓存一样存储并恢复输出。
   */
  _lOutW = NaN;
  /** 缓存命中时恢复的布局阶段输出高度。 */
  _lOutH = NaN;
  _lOutMeasuredWidth = NaN;
  /** 单槽布局缓存是否持有有效条目。 */
  _hasL = false;
  /** 上次测量调用的缓存可用宽度。 */
  _mW = NaN;
  /** 上次测量调用的缓存可用高度。 */
  _mH = NaN;
  /** 上次测量调用的缓存宽度测量模式。 */
  _mWM: MeasureMode = 0;
  /** 上次测量调用的缓存高度测量模式。 */
  _mHM: MeasureMode = 0;
  /** 上次测量调用的缓存所有者宽度。 */
  _mOW = NaN;
  /** 上次测量调用的缓存所有者高度。 */
  _mOH = NaN;
  /** 缓存命中时恢复的测量阶段输出宽度。 */
  _mOutW = NaN;
  /** 缓存命中时恢复的测量阶段输出高度。 */
  _mOutH = NaN;
  _mOutMeasuredWidth = NaN;
  /** 单槽测量缓存是否持有有效条目。 */
  _hasM = false;
  /**
   * 当前布局过程中此节点的 Flex-basis，从 computeFlexBasis 缓存。
   * 对于干净子节点，basis 只依赖容器的内部尺寸——若这些未变，
   * 则完全跳过 layoutNode(performLayout=false) 递归。这是滚动的热路径：
   * 500 条消息的内容容器是脏的，其 499 个干净子节点在脏链的测量/布局
   * 级联时各被测量约 20 次。Basis 缓存在子节点边界处短路。
   */
  _fbBasis = NaN;
  /** 计算基准时所依据的缓存所有者宽度。 */
  _fbOwnerW = NaN;
  /** 计算基准时所依据的缓存所有者高度。 */
  _fbOwnerH = NaN;
  /** 计算基准时所依据的缓存可用主轴尺寸。 */
  _fbAvailMain = NaN;
  /** 计算基准时所依据的缓存可用交叉尺寸。 */
  _fbAvailCross = NaN;
  /** 计算基准时所依据的缓存交叉轴测量模式。 */
  _fbCrossMode: MeasureMode = 0;
  /**
   * _fbBasis 写入时的 generation。来自前一 generation 的脏节点缓存陈旧（子树已变），
   * 但在同一 generation 内缓存是新鲜的——脏链的测量→布局级联在新挂载项上
   * 每次 calculateLayout 会调用 computeFlexBasis ≥2^depth 次，而子树在调用间不变。
   * 以 generation 而非 isDirty_ 作为门控，让新挂载（虚拟滚动）在首次计算后命中缓存：
   * 105k 次访问 → 约 10k。
   */
  _fbGen = -1;
  /**
   * 多条目布局缓存的输入矩阵——存储（输入 → 计算出的
   * w,h），使与 _hasL 不同输入的命中能恢复正确的
   * 尺寸。上游 yoga 使用 16；4 足以覆盖 Ink 的脏链深度。
   * 打包为扁平数组，避免逐条目对象分配。槽位 i 使用
   * _cIn 中的索引 [i*8, i*8+8)（aW,aH,wM,hM,oW,oH,fW,fH）以及 _cOut 中的 [i*3, i*3+3)
   * （w,h,measuredWidth）。
   */
  _cIn: Float64Array | null = null;
  /** 缓存的尺寸以及用于测量它们的叶子宽度。 */
  _cOut: Float64Array | null = null;
  /** 多条目缓存最后一次写入时的代际。 */
  _cGen = -1;
  /** 已填充的缓存槽数量。 */
  _cN = 0;
  /**
   * 上一次真正执行计算的 MEASURE 阶段调用的代次（缓存
   * 未命中且 performLayout=false）。此类调用会递归并覆盖
   * 子树的 layout.* 字段，作为它当时探测的任意可用尺寸的
   * 草稿——该尺寸可能与节点最终尺寸不同。后续
   * 布局阶段的缓存命中只会恢复此节点自身的 w/h 并跳过
   * 子节点递归，使后代停留在草稿几何上（暖调整尺寸时
   * 106 对 105 的换行漂移）。因此布局阶段的提前返回必须
   * 在 _scratchGen === _generation 时拒绝命中。
   */
  _scratchGen = -1;
  /** 缓存数组中的 LRU 写入索引。 */
  _cWr = 0;

  constructor(config?: Config) {
    this.style = defaultStyle();
    this.layout = {
      left: 0,
      top: 0,
      width: 0,
      height: 0,
      measuredWidth: NaN,
      border: [0, 0, 0, 0],
      padding: [0, 0, 0, 0],
      margin: [0, 0, 0, 0],
    };
    this.parent = null;
    this.children = [];
    this.measureFunc = null;
    this.config = config ?? DEFAULT_CONFIG;
    this.isDirty_ = true;
    this.isReferenceBaseline_ = false;
    _yogaLiveNodes++;
  }

  // -- 树

  /**
   * 在给定索引处插入子节点并将此节点标记为脏。
   * @param child - 要插入的子节点。
   * @param index - 在 children 数组中的位置。
   */
  insertChild(child: Node, index: number): void {
    child.parent = this;
    this.children.splice(index, 0, child);
    this.markDirty();
  }
  /**
   * 从此节点移除子节点并将此节点标记为脏。当该
   * 子节点不是直接子节点时为空操作。
   * @param child - 要移除的子节点。
   */
  removeChild(child: Node): void {
    const idx = this.children.indexOf(child);
    if (idx >= 0) {
      this.children.splice(idx, 1);
      child.parent = null;
      this.markDirty();
    }
  }
  /**
   * 获取给定索引处的子节点。
   * @param index - 子节点位置。
   * @returns 子节点。
   */
  getChild(index: number): Node {
    return this.children[index]!;
  }
  /**
   * 获取子节点数量。
   * @returns 子节点计数。
   */
  getChildCount(): number {
    return this.children.length;
  }
  /**
   * 获取父节点。
   * @returns 父节点，根节点则为 null。
   */
  getParent(): Node | null {
    return this.parent;
  }

  // -- 生命周期

  /**
   * 释放此节点的引用并递减活动节点计数器。
   */
  free(): void {
    this.parent = null;
    this.children = [];
    this.measureFunc = null;
    this._cIn = null;
    this._cOut = null;
    _yogaLiveNodes--;
  }
  /**
   * 递归释放此节点及其所有后代。
   */
  freeRecursive(): void {
    for (const c of this.children) c.freeRecursive();
    this.free();
  }
  /**
   * 将此节点重置为默认样式、空子节点列表和初始
   * 布局缓存状态。
   */
  reset(): void {
    this.style = defaultStyle();
    this.layout.measuredWidth = NaN;
    this.children = [];
    this.parent = null;
    this.measureFunc = null;
    this.isDirty_ = true;
    this._hasAutoMargin = false;
    this._hasPosition = false;
    this._hasPadding = false;
    this._hasBorder = false;
    this._hasMargin = false;
    this._hasL = false;
    this._hasM = false;
    this._cN = 0;
    this._cWr = 0;
    this._fbBasis = NaN;
  }

  // -- 脏跟踪

  /**
   * 将此节点及其祖先标记为脏，使下一次布局重新计算它们。
   */
  markDirty(): void {
    this.isDirty_ = true;
    if (this.parent && !this.parent.isDirty_) this.parent.markDirty();
  }
  /**
   * 此节点或其子树是否需要重新布局。
   * @returns 脏标志。
   */
  isDirty(): boolean {
    return this.isDirty_;
  }
  /**
   * 是否有新的布局结果可用。在此移植中始终为 true。
   * @returns true。
   */
  hasNewLayout(): boolean {
    return true;
  }
  /**
   * 将当前布局标记为已见。此移植版本中为空操作。
   */
  markLayoutSeen(): void {}

  // -- 测量函数

  /**
   * 设置用于确定此叶子节点尺寸的测量函数，并标记为脏。
   * @param fn - 测量函数，传 null 清除。
   */
  setMeasureFunc(fn: MeasureFunction | null): void {
    this.measureFunc = fn;
    this.markDirty();
  }
  /**
   * 清除测量函数并将此节点标记为脏。
   */
  unsetMeasureFunc(): void {
    this.measureFunc = null;
    this.markDirty();
  }

  // -- 计算布局 getter

  /**
   * 获取计算后的 left 位置。
   * @returns 以像素为单位的左侧偏移。
   */
  getComputedLeft(): number {
    return this.layout.left;
  }
  /**
   * 获取计算后的 top 位置。
   * @returns 以像素为单位的顶部偏移。
   */
  getComputedTop(): number {
    return this.layout.top;
  }
  /**
   * 获取计算后的宽度。
   * @returns 以像素为单位的宽度。
   */
  getComputedWidth(): number {
    return this.layout.width;
  }
  /** 叶测量函数使用的内容宽度，像素取整之前。 */
  getComputedMeasureWidth(): number {
    return this.layout.measuredWidth;
  }
  /**
   * 获取计算后的高度。
   * @returns 以像素为单位的高度。
   */
  getComputedHeight(): number {
    return this.layout.height;
  }
  /**
   * 获取计算出的右侧内缩：父节点宽度减去此节点的
   * 右边缘位置。根节点为零。
   * @returns 右侧内缩，单位像素。
   */
  getComputedRight(): number {
    const p = this.parent;
    return p ? p.layout.width - this.layout.left - this.layout.width : 0;
  }
  /**
   * 获取计算出的底部内缩：父节点高度减去此节点的
   * 底边位置。根节点为零。
   * @returns 底部内缩，单位像素。
   */
  getComputedBottom(): number {
    const p = this.parent;
    return p ? p.layout.height - this.layout.top - this.layout.height : 0;
  }
  /**
   * 获取完整的计算布局框。
   * @returns 以像素为单位的 left、top、right、bottom、width 和 height。
   */
  getComputedLayout(): {
    left: number;
    top: number;
    right: number;
    bottom: number;
    width: number;
    height: number;
  } {
    return {
      left: this.layout.left,
      top: this.layout.top,
      right: this.getComputedRight(),
      bottom: this.getComputedBottom(),
      width: this.layout.width,
      height: this.layout.height,
    };
  }
  /**
   * 获取某条边计算后的边框宽度。
   * @param edge - 要读取的边。
   * @returns 边框宽度（像素）。
   */
  getComputedBorder(edge: Edge): number {
    return this.layout.border[physicalEdge(edge)]!;
  }
  /**
   * 获取某条边计算后的内边距。
   * @param edge - 要读取的边。
   * @returns 内边距（像素）。
   */
  getComputedPadding(edge: Edge): number {
    return this.layout.padding[physicalEdge(edge)]!;
  }
  /**
   * 获取某条边计算后的外边距。
   * @param edge - 要读取的边。
   * @returns 外边距（像素）。
   */
  getComputedMargin(edge: Edge): number {
    return this.layout.margin[physicalEdge(edge)]!;
  }

  // -- 样式设置器：尺寸

  /**
   * 用数字、'auto' 或百分比字符串、或 undefined 设置宽度。
   * @param v - 宽度值。
   */
  setWidth(v: number | 'auto' | string | undefined): void {
    this.style.width = parseDimension(v);
    this.markDirty();
  }
  /**
   * 以所有者宽度的百分比设置宽度。
   * @param v - 百分比值。
   */
  setWidthPercent(v: number): void {
    this.style.width = percentValue(v);
    this.markDirty();
  }
  /**
   * 将宽度设为 auto。
   */
  setWidthAuto(): void {
    this.style.width = AUTO_VALUE;
    this.markDirty();
  }
  /**
   * 用数字、'auto' 或百分比字符串、或 undefined 设置高度。
   * @param v - 高度值。
   */
  setHeight(v: number | 'auto' | string | undefined): void {
    this.style.height = parseDimension(v);
    this.markDirty();
  }
  /**
   * 以所有者高度的百分比设置高度。
   * @param v - 百分比值。
   */
  setHeightPercent(v: number): void {
    this.style.height = percentValue(v);
    this.markDirty();
  }
  /**
   * 将高度设为 auto。
   */
  setHeightAuto(): void {
    this.style.height = AUTO_VALUE;
    this.markDirty();
  }
  /**
   * 用数字、百分比字符串或 undefined 设置最小宽度。
   * @param v - 最小宽度值。
   */
  setMinWidth(v: number | string | undefined): void {
    this.style.minWidth = parseDimension(v);
    this.markDirty();
  }
  /**
   * 以所有者宽度的百分比设置最小宽度。
   * @param v - 百分比值。
   */
  setMinWidthPercent(v: number): void {
    this.style.minWidth = percentValue(v);
    this.markDirty();
  }
  /**
   * 用数字、百分比字符串或 undefined 设置最小高度。
   * @param v - 最小高度值。
   */
  setMinHeight(v: number | string | undefined): void {
    this.style.minHeight = parseDimension(v);
    this.markDirty();
  }
  /**
   * 以所有者高度的百分比设置最小高度。
   * @param v - 百分比值。
   */
  setMinHeightPercent(v: number): void {
    this.style.minHeight = percentValue(v);
    this.markDirty();
  }
  /**
   * 用数字、百分比字符串或 undefined 设置最大宽度。
   * @param v - 最大宽度值。
   */
  setMaxWidth(v: number | string | undefined): void {
    this.style.maxWidth = parseDimension(v);
    this.markDirty();
  }
  /**
   * 以所有者宽度的百分比设置最大宽度。
   * @param v - 百分比值。
   */
  setMaxWidthPercent(v: number): void {
    this.style.maxWidth = percentValue(v);
    this.markDirty();
  }
  /**
   * 用数字、百分比字符串或 undefined 设置最大高度。
   * @param v - 最大高度值。
   */
  setMaxHeight(v: number | string | undefined): void {
    this.style.maxHeight = parseDimension(v);
    this.markDirty();
  }
  /**
   * 以所有者高度的百分比设置最大高度。
   * @param v - 百分比值。
   */
  setMaxHeightPercent(v: number): void {
    this.style.maxHeight = percentValue(v);
    this.markDirty();
  }

  // -- 样式设置器：flex

  /**
   * 设置 flex 方向（主轴）。
   * @param dir - flex 方向值。
   */
  setFlexDirection(dir: FlexDirection): void {
    this.style.flexDirection = dir;
    this.markDirty();
  }
  /**
   * 设置 flex 增长因子。
   * @param v - 增长因子；undefined 重置为 0。
   */
  setFlexGrow(v: number | undefined): void {
    this.style.flexGrow = v ?? 0;
    this.markDirty();
  }
  /**
   * 设置 flex 收缩因子。
   * @param v - 收缩因子；undefined 重置为 0。
   */
  setFlexShrink(v: number | undefined): void {
    this.style.flexShrink = v ?? 0;
    this.markDirty();
  }
  /**
   * 设置 flex 简写。正值将 grow 设为 v、shrink 设为 1，
   * 且 basis 为 0；负值将 shrink 设为 -v；零或 undefined 重置
   * 两个因子。
   * @param v - flex 值。
   */
  setFlex(v: number | undefined): void {
    if (v === undefined || isNaN(v)) {
      this.style.flexGrow = 0;
      this.style.flexShrink = 0;
    } else if (v > 0) {
      this.style.flexGrow = v;
      this.style.flexShrink = 1;
      this.style.flexBasis = pointValue(0);
    } else if (v < 0) {
      this.style.flexGrow = 0;
      this.style.flexShrink = -v;
    } else {
      this.style.flexGrow = 0;
      this.style.flexShrink = 0;
    }
    this.markDirty();
  }
  /**
   * 用数字、'auto' 或百分比字符串设置 flex basis，或
   * undefined。
   * @param v - basis 值。
   */
  setFlexBasis(v: number | 'auto' | string | undefined): void {
    this.style.flexBasis = parseDimension(v);
    this.markDirty();
  }
  /**
   * 以所有者主轴尺寸的百分比设置 flex basis。
   * @param v - 百分比值。
   */
  setFlexBasisPercent(v: number): void {
    this.style.flexBasis = percentValue(v);
    this.markDirty();
  }
  /**
   * 将 flex basis 设为 auto。
   */
  setFlexBasisAuto(): void {
    this.style.flexBasis = AUTO_VALUE;
    this.markDirty();
  }
  /**
   * 设置 flex 换行模式。
   * @param wrap - 换行值。
   */
  setFlexWrap(wrap: Wrap): void {
    this.style.flexWrap = wrap;
    this.markDirty();
  }

  // -- 样式设置器：对齐

  /**
   * 设置此容器子项的 align-items 值。
   * @param a - 对齐值。
   */
  setAlignItems(a: Align): void {
    this.style.alignItems = a;
    this.markDirty();
  }
  /**
   * 设置此节点的 align-self 值。
   * @param a - 对齐值。
   */
  setAlignSelf(a: Align): void {
    this.style.alignSelf = a;
    this.markDirty();
  }
  /**
   * 设置换行行的 align-content 值。
   * @param a - 对齐值。
   */
  setAlignContent(a: Align): void {
    this.style.alignContent = a;
    this.markDirty();
  }
  /**
   * 设置主轴方向的 justify-content 值。
   * @param j - 对齐值。
   */
  setJustifyContent(j: Justify): void {
    this.style.justifyContent = j;
    this.markDirty();
  }

  // -- 样式 setter：display / position / overflow

  /**
   * 设置显示模式。
   * @param d - 显示值。
   */
  setDisplay(d: Display): void {
    this.style.display = d;
    this.markDirty();
  }
  /**
   * 获取显示模式。
   * @returns 显示值。
   */
  getDisplay(): Display {
    return this.style.display;
  }
  /**
   * 设置位置类型。
   * @param t - 位置类型值。
   */
  setPositionType(t: PositionType): void {
    this.style.positionType = t;
    this.markDirty();
  }
  /**
   * 用数字、百分比字符串或 undefined 设置位置内缩。
   * @param edge - 要设置的边。
   * @param v - 内缩值。
   */
  setPosition(edge: Edge, v: number | string | undefined): void {
    this.style.position[edge] = parseDimension(v);
    this._hasPosition = hasAnyDefinedEdge(this.style.position);
    this.markDirty();
  }
  /**
   * 以所有者尺寸的百分比设置位置内缩。
   * @param edge - 要设置的边。
   * @param v - 百分比值。
   */
  setPositionPercent(edge: Edge, v: number): void {
    this.style.position[edge] = percentValue(v);
    this._hasPosition = true;
    this.markDirty();
  }
  /**
   * 将位置内缩设为 auto。
   * @param edge - 要设置的边。
   */
  setPositionAuto(edge: Edge): void {
    this.style.position[edge] = AUTO_VALUE;
    this._hasPosition = true;
    this.markDirty();
  }
  /**
   * 设置溢出行为。
   * @param o - 溢出值。
   */
  setOverflow(o: Overflow): void {
    this.style.overflow = o;
    this.markDirty();
  }
  /**
   * 设置文本方向。
   * @param d - 方向值。
   */
  setDirection(d: Direction): void {
    this.style.direction = d;
    this.markDirty();
  }
  /**
   * 设置 box-sizing 模式。为 API 对齐而接受；
   * 此移植版未实现 content-box。
   * @param _ - box-sizing 值。
   */
  setBoxSizing(_: BoxSizing): void {
    // Not implemented — Ink doesn't use content-box
  }

  // -- 样式设置器：间距

  /**
   * 用数字、'auto' 或百分比字符串、或 undefined 设置外边距。
   * @param edge - 要设置的边。
   * @param v - 外边距值。
   */
  setMargin(edge: Edge, v: number | 'auto' | string | undefined): void {
    const val = parseDimension(v);
    this.style.margin[edge] = val;
    if (val.unit === Unit.Auto) this._hasAutoMargin = true;
    else this._hasAutoMargin = hasAnyAutoEdge(this.style.margin);
    this._hasMargin = this._hasAutoMargin || hasAnyDefinedEdge(this.style.margin);
    this.markDirty();
  }
  /**
   * 以所有者宽度的百分比设置外边距。
   * @param edge - 要设置的边。
   * @param v - 百分比值。
   */
  setMarginPercent(edge: Edge, v: number): void {
    this.style.margin[edge] = percentValue(v);
    this._hasAutoMargin = hasAnyAutoEdge(this.style.margin);
    this._hasMargin = true;
    this.markDirty();
  }
  /**
   * 将边距设置为 auto。
   * @param edge - 要设置的边。
   */
  setMarginAuto(edge: Edge): void {
    this.style.margin[edge] = AUTO_VALUE;
    this._hasAutoMargin = true;
    this._hasMargin = true;
    this.markDirty();
  }
  /**
   * 用数字、百分比字符串或 undefined 设置内边距。
   * @param edge - 要设置的边。
   * @param v - 内边距值。
   */
  setPadding(edge: Edge, v: number | string | undefined): void {
    this.style.padding[edge] = parseDimension(v);
    this._hasPadding = hasAnyDefinedEdge(this.style.padding);
    this.markDirty();
  }
  /**
   * 以所有者宽度的百分比设置内边距。
   * @param edge - 要设置的边。
   * @param v - 百分比值。
   */
  setPaddingPercent(edge: Edge, v: number): void {
    this.style.padding[edge] = percentValue(v);
    this._hasPadding = true;
    this.markDirty();
  }
  /**
   * 以点为单位设置边框宽度；undefined 清除该边。
   * @param edge - 要设置的边。
   * @param v - 边框宽度。
   */
  setBorder(edge: Edge, v: number | undefined): void {
    this.style.border[edge] = v === undefined ? UNDEFINED_VALUE : pointValue(v);
    this._hasBorder = hasAnyDefinedEdge(this.style.border);
    this.markDirty();
  }
  /**
   * 用数字、百分比字符串或 undefined 设置间隙。
   * @param gutter - 要设置的间隙轴。
   * @param v - 间隙值。
   */
  setGap(gutter: Gutter, v: number | string | undefined): void {
    this.style.gap[gutter] = parseDimension(v);
    this.markDirty();
  }
  /**
   * 以所有者尺寸的百分比设置间隙。
   * @param gutter - 要设置的间隙轴。
   * @param v - 百分比值。
   */
  setGapPercent(gutter: Gutter, v: number): void {
    this.style.gap[gutter] = percentValue(v);
    this.markDirty();
  }

  // -- 样式 getter（部分 —— 仅测试所需）

  /**
   * 获取 flex 方向。
   * @returns flex 方向值。
   */
  getFlexDirection(): FlexDirection {
    return this.style.flexDirection;
  }
  /**
   * 获取 justify-content 值。
   * @returns 对齐值。
   */
  getJustifyContent(): Justify {
    return this.style.justifyContent;
  }
  /**
   * 获取 align-items 值。
   * @returns 对齐值。
   */
  getAlignItems(): Align {
    return this.style.alignItems;
  }
  /**
   * 获取 align-self 值。
   * @returns 对齐值。
   */
  getAlignSelf(): Align {
    return this.style.alignSelf;
  }
  /**
   * 获取 align-content 值。
   * @returns 对齐值。
   */
  getAlignContent(): Align {
    return this.style.alignContent;
  }
  /**
   * 获取 flex grow 因子。
   * @returns grow 因子。
   */
  getFlexGrow(): number {
    return this.style.flexGrow;
  }
  /**
   * 获取 flex 收缩因子。
   * @returns 收缩因子。
   */
  getFlexShrink(): number {
    return this.style.flexShrink;
  }
  /**
   * 获取 flex basis 值。
   * @returns flex basis。
   */
  getFlexBasis(): Value {
    return this.style.flexBasis;
  }
  /**
   * 获取弹性换行模式。
   * @returns 换行值。
   */
  getFlexWrap(): Wrap {
    return this.style.flexWrap;
  }
  /**
   * 获取宽度值。
   * @returns 宽度样式值。
   */
  getWidth(): Value {
    return this.style.width;
  }
  /**
   * 获取 height 值。
   * @returns height 样式值。
   */
  getHeight(): Value {
    return this.style.height;
  }
  /**
   * 获取溢出行为。
   * @returns 溢出值。
   */
  getOverflow(): Overflow {
    return this.style.overflow;
  }
  /**
   * 获取位置类型。
   * @returns 位置类型值。
   */
  getPositionType(): PositionType {
    return this.style.positionType;
  }
  /**
   * 获取文本方向。
   * @returns 方向值。
   */
  getDirection(): Direction {
    return this.style.direction;
  }

  // -- 未使用的 API 桩（为保持 API 一致性而保留）

  /**
   * 将另一节点的样式复制到此节点。为 API 一致性而接受；
   * 在此移植中为空操作。
   * @param _ - 源节点。
   */
  copyStyle(_: Node): void {}
  /**
   * 设置节点变脏时调用的回调。为 API 对齐而接受；
   * 此移植版中为空操作。
   * @param _ - 回调。
   */
  setDirtiedFunc(_: unknown): void {}
  /**
   * 清除脏回调。为 API 一致性而接受；在此移植中为空操作。
   */
  unsetDirtiedFunc(): void {}
  /**
   * 设置此节点是否为其父级的基线参照。
   * @param v - 参照基线标志。
   */
  setIsReferenceBaseline(v: boolean): void {
    this.isReferenceBaseline_ = v;
    this.markDirty();
  }
  /**
   * 此节点是否为其父级的基线参照。
   * @returns 参照基线标志。
   */
  isReferenceBaseline(): boolean {
    return this.isReferenceBaseline_;
  }
  /**
   * 设置宽高比。为 API 对齐而接受；此移植版
   * 未实现 aspect-ratio。
   * @param _ - 宽高比。
   */
  setAspectRatio(_: number | undefined): void {}
  /**
   * 获取宽高比。在此移植中始终为 NaN。
   * @returns 宽高比。
   */
  getAspectRatio(): number {
    return NaN;
  }
  /**
   * 设置此节点是否始终构成包含块。为 API 对齐而接受；
   * 此移植版中为空操作。
   * @param _ - 标志。
   */
  setAlwaysFormsContainingBlock(_: boolean): void {}

  // -- 布局入口点

  /**
   * 对此节点的子树运行布局。重置剖析计数器，然后
   * 计算布局结果并写入此节点及所有后代。
   * @param ownerWidth - 包含块的宽度；无界时为 undefined。
   * @param ownerHeight - 包含块的高度；无界时为 undefined。
   * @param _direction - 为 API 一致性而接受；此移植始终为 LTR。
   */
  calculateLayout(
    ownerWidth: number | undefined,
    ownerHeight: number | undefined,
    _direction?: Direction,
  ): void {
    _yogaNodesVisited = 0;
    _yogaMeasureCalls = 0;
    _yogaCacheHits = 0;
    _generation++;
    const w = ownerWidth === undefined ? NaN : ownerWidth;
    const h = ownerHeight === undefined ? NaN : ownerHeight;
    layoutNode(
      this,
      w,
      h,
      isDefined(w) ? MeasureMode.Exactly : MeasureMode.Undefined,
      isDefined(h) ? MeasureMode.Exactly : MeasureMode.Undefined,
      w,
      h,
      true,
    );
    // Root 自身位置 = margin + position 内缩量（yoga 会应用 position
    // 到达根节点，即使没有父容器；这对舍入很重要
    // 因为根节点的绝对 top/left 为像素网格遍历提供起点）。
    const mar = this.layout.margin;
    const posL = resolveValue(resolveEdgeRaw(this.style.position, EDGE_LEFT), isDefined(w) ? w : 0);
    const posT = resolveValue(resolveEdgeRaw(this.style.position, EDGE_TOP), isDefined(w) ? w : 0);
    this.layout.left = mar[EDGE_LEFT] + (isDefined(posL) ? posL : 0);
    this.layout.top = mar[EDGE_TOP] + (isDefined(posT) ? posT : 0);
    roundLayout(this, this.config.pointScaleFactor, 0, 0);
  }
}

const DEFAULT_CONFIG = createConfig();

const CACHE_SLOTS = 4;
function cacheWrite(
  node: Node,
  aW: number,
  aH: number,
  wM: MeasureMode,
  hM: MeasureMode,
  oW: number,
  oH: number,
  fW: boolean,
  fH: boolean,
  wasDirty: boolean,
): void {
  if (!node._cIn) {
    node._cIn = new Float64Array(CACHE_SLOTS * 8);
    node._cOut = new Float64Array(CACHE_SLOTS * 3);
  }
  // 脏标记后的第一次写入会清除脏标记之前的过期条目。
  // _cGen < _generation 表示条目来自上一次 calculateLayout；
  // 如果 wasDirty，则子树自那时起已变化 → 旧尺寸失效。
  // 干净节点的旧条目保留——相同子树 → 相同结果，对于相同
  // 输入，因此跨代缓存有效（滚动热路径，其中
  // 499 条干净消息缓存命中，而一个脏叶子重新计算）。
  if (wasDirty && node._cGen !== _generation) {
    node._cN = 0;
    node._cWr = 0;
  }
  // LRU 写索引回绕；_cN 保持在 CACHE_SLOTS，以便读扫描始终
  // 检查所有已填充的槽位（不只是上次换行以来的）。
  const i = node._cWr++ % CACHE_SLOTS;
  if (node._cN < CACHE_SLOTS) node._cN = node._cWr;
  const o = i * 8;
  const cIn = node._cIn;
  cIn[o] = aW;
  cIn[o + 1] = aH;
  cIn[o + 2] = wM;
  cIn[o + 3] = hM;
  cIn[o + 4] = oW;
  cIn[o + 5] = oH;
  cIn[o + 6] = fW ? 1 : 0;
  cIn[o + 7] = fH ? 1 : 0;
  node._cOut![i * 3] = node.layout.width;
  node._cOut![i * 3 + 1] = node.layout.height;
  node._cOut![i * 3 + 2] = node.layout.measuredWidth;
  node._cGen = _generation;
}

// 将计算出的 layout.width/height 存入单槽缓存的输出字段。
// _hasL/_hasM 输入在 layoutNode 顶部（计算之前）提交；
// 输出必须在此处（计算之后）提交，以便缓存命中能恢复
// 正确的尺寸。没有这个，_hasL 命中会返回
// layout.width/height 由上次调用留下——可能是固有
// 来自 heightMode=Undefined 测量趟的内容高度，而非
// 来自布局过程的受限视口高度。这就是 scrollbox
// vpH=33→2624 缺陷：scrollTop 钳制到 0，视口变空白。
function commitCacheOutputs(node: Node, performLayout: boolean): void {
  if (performLayout) {
    node._lOutW = node.layout.width;
    node._lOutH = node.layout.height;
    node._lOutMeasuredWidth = node.layout.measuredWidth;
    // 一次完成的布局过程会在最终……重新布局整个子树
    // 约束——下方任何测量过程的暂存已被覆盖，
    // 使此节点可再次服务布局缓存命中。
    node._scratchGen = -1;
  } else {
    node._mOutW = node.layout.width;
    node._mOutH = node.layout.height;
    node._mOutMeasuredWidth = node.layout.measuredWidth;
    // 此次测量调用实际计算了：其递归覆盖了
    // 子树的 layout.* 作为探测尺寸的暂存。直到布局
    // 过程重新布局此子树，此处的布局缓存命中必须被拒绝
    // （见 _scratchGen）。叶子没有可损坏的子树——跳过它们，以便
    // 测量密集的文本节点保持其布局缓存命中。
    if (node.children.length > 0) node._scratchGen = _generation;
  }
}

// --
// 核心 flexbox 算法

// 性能分析计数器——每次 calculateLayout 重置，通过 getYogaCounters 读取。
// 每次 calculateLayout() 时递增。节点在……时标记 _fbGen/_cGen
// 它们的缓存被写入；gen === _generation 的缓存条目是
// 在本次阶段计算，无论 isDirty_ 状态如何都是新鲜的。
let _generation = 0;
let _yogaNodesVisited = 0;
let _yogaMeasureCalls = 0;
let _yogaCacheHits = 0;
let _yogaLiveNodes = 0;
/**
 * 获取自上次 calculateLayout 以来累积的性能分析计数器。
 * @returns visited、measured、cacheHits 和 live 计数。
 */
export function getYogaCounters(): {
  visited: number;
  measured: number;
  cacheHits: number;
  live: number;
} {
  return {
    visited: _yogaNodesVisited,
    measured: _yogaMeasureCalls,
    cacheHits: _yogaCacheHits,
    live: _yogaLiveNodes,
  };
}

function layoutNode(
  node: Node,
  availableWidth: number,
  availableHeight: number,
  widthMode: MeasureMode,
  heightMode: MeasureMode,
  ownerWidth: number,
  ownerHeight: number,
  performLayout: boolean,
  // 为 true 时，忽略此轴上的样式尺寸——flex 容器
  // 已经确定了主轴尺寸（flex-basis + grow/shrink 结果）。
  forceWidth = false,
  forceHeight = false,
): void {
  _yogaNodesVisited++;
  const style = node.style;
  const layout = node.layout;

  // 脏标记跳过：干净子树 + 匹配输入 → 布局对象已
  // 保存答案。缓存的布局结果也满足测量请求
  // （位置是尺寸的超集）；反之不成立。
  // 同代条目无论 isDirty_ 如何都是新鲜的——它们被
  // 在本次 calculateLayout 中计算过，子树此后未变。
  // 上一代条目需要 !isDirty_（脏节点来自……的缓存
  // 在脏状态过时之前）。
  // 仅对 MEASURE 调用绕过 sameGen——布局阶段的缓存命中会
  // 跳过子节点定位递归（STEP 5），使子节点停留在
  // 过期位置。Measure 调用只需要 w/h，缓存已存储。
  const sameGen = node._cGen === _generation && !performLayout;
  if (!node.isDirty_ || sameGen) {
    if (
      !node.isDirty_ &&
      node._hasL &&
      // 布局过程命中只恢复此节点自身的 w/h 并跳过
      // 子节点递归——在同代测量计算……期间是非法的
      // 已因不同探测尺寸将子树留在临时几何状态。
      !(performLayout && node._scratchGen === _generation) &&
      node._lWM === widthMode &&
      node._lHM === heightMode &&
      node._lFW === forceWidth &&
      node._lFH === forceHeight &&
      sameFloat(node._lW, availableWidth) &&
      sameFloat(node._lH, availableHeight) &&
      sameFloat(node._lOW, ownerWidth) &&
      sameFloat(node._lOH, ownerHeight)
    ) {
      _yogaCacheHits++;
      layout.width = node._lOutW;
      layout.height = node._lOutH;
      layout.measuredWidth = node._lOutMeasuredWidth;
      return;
    }
    // 多条目缓存：扫描匹配的输入，命中时恢复缓存的 w/h。
    // 覆盖脏祖先的 measure→layout 级联所导致的滚动情况
    // 为每个干净子节点产生 N>1 种不同的输入组合——单个 _hasL
    // 槽位反复失效，迫使完整子树递归。在有 500 条消息
    // scrollbox 和一个脏叶节点，这使脏叶重布局从
    // 76k 次 layoutNode 调用（21.7×nodes）降至 4k（1.2×nodes），6.86ms → 550µs。
    // 同代际检查覆盖新挂载（脏）节点，在……期间
    // 虚拟滚动——脏链会调用它们 ≥2^depth 次，第一次
    // 调用写入缓存，其余命中：105k 次访问 → 1593 节点树约 10k 次。
    if (
      node._cN > 0 &&
      (sameGen || !node.isDirty_) &&
      // 与 _hasL 相同的暂存保护：布局过程命中不得跳过子节点
      // 对测量暂存子树进行递归。
      !(performLayout && node._scratchGen === _generation)
    ) {
      const cIn = node._cIn!;
      for (let i = 0; i < node._cN; i++) {
        const o = i * 8;
        if (
          cIn[o + 2] === widthMode &&
          cIn[o + 3] === heightMode &&
          cIn[o + 6] === (forceWidth ? 1 : 0) &&
          cIn[o + 7] === (forceHeight ? 1 : 0) &&
          sameFloat(cIn[o]!, availableWidth) &&
          sameFloat(cIn[o + 1]!, availableHeight) &&
          sameFloat(cIn[o + 4]!, ownerWidth) &&
          sameFloat(cIn[o + 5]!, ownerHeight)
        ) {
          layout.width = node._cOut![i * 3]!;
          layout.height = node._cOut![i * 3 + 1]!;
          layout.measuredWidth = node._cOut![i * 3 + 2]!;
          _yogaCacheHits++;
          return;
        }
      }
    }
    if (
      !node.isDirty_ &&
      !performLayout &&
      node._hasM &&
      node._mWM === widthMode &&
      node._mHM === heightMode &&
      sameFloat(node._mW, availableWidth) &&
      sameFloat(node._mH, availableHeight) &&
      sameFloat(node._mOW, ownerWidth) &&
      sameFloat(node._mOH, ownerHeight)
    ) {
      layout.width = node._mOutW;
      layout.height = node._mOutH;
      layout.measuredWidth = node._mOutMeasuredWidth;
      _yogaCacheHits++;
      return;
    }
  }
  // 提前提交缓存输入，以便每条返回路径都留下有效条目。
  // 仅在 LAYOUT 过程中清除 isDirty_——测量过程（computeFlexBasis
  // → layoutNode(performLayout=false)）在同一
  // calculateLayout 调用。在测量期间清除脏标记会让后续
  // 布局趟命中上一次 calculateLayout 的 STALE _hasL 缓存
  // （在子节点插入之前），因此 ScrollBox 内容高度从不增长
  // 且粘性滚动永不跟随新内容。脏节点的 _hasL 条目
  // 按定义已过期——使其失效，以便布局过程重新计算。
  const wasDirty = node.isDirty_;
  if (performLayout) {
    node._lW = availableWidth;
    node._lH = availableHeight;
    node._lWM = widthMode;
    node._lHM = heightMode;
    node._lOW = ownerWidth;
    node._lOH = ownerHeight;
    node._lFW = forceWidth;
    node._lFH = forceHeight;
    node._hasL = true;
    node.isDirty_ = false;
    // 之前的方法在此处清除 _cN 以防止脏标记前的过期条目
    // 命中（长时间持续黑屏 bug）。现替换为
    // 代际标记：缓存检查要求 sameGen || !isDirty_，因此
    // 来自脏节点的上一代条目无法命中。在此清除
    // 会抹掉先前测量调用产生的同代新条目，
    // 强制在布局调用时重新计算。
    if (wasDirty) node._hasM = false;
  } else {
    node._mW = availableWidth;
    node._mH = availableHeight;
    node._mWM = widthMode;
    node._mHM = heightMode;
    node._mOW = ownerWidth;
    node._mOH = ownerHeight;
    node._hasM = true;
    // 不要清除 isDirty_。对 DIRTY 节点，使 _hasL 失效，以便即将
    // performLayout=true 调用会用新的子节点集合重新计算（否则
    // 粘性滚动从不跟随新内容——来自 4557bc9f9c 的 bug）。
    // 干净节点保留 _hasL：它们上一代的布局是
    // 仍然有效，它们出现在这里只是因为某个祖先为脏并调用了
    // 使用与缓存不同的输入。
    if (wasDirty) node._hasL = false;
  }

  // 以 ownerWidth 为基准解析 padding/border/margin（yoga 用 ownerWidth 计算 %）
  // 直接写入预分配的布局数组——避免每次
  // 一次 layoutNode 调用和 12 次 resolveEdge 调用（按 CPU profile 曾是第一大热点）。
  // 未设置任何边缘时完全跳过——四次写入零比……更便宜
  // resolveEdges4Into 为产生零值所做的约 20 次读取 + 约 15 次比较。
  const pad = layout.padding;
  const bor = layout.border;
  const mar = layout.margin;
  if (node._hasPadding) resolveEdges4Into(style.padding, ownerWidth, pad);
  else pad[0] = pad[1] = pad[2] = pad[3] = 0;
  if (node._hasBorder) resolveEdges4Into(style.border, ownerWidth, bor);
  else bor[0] = bor[1] = bor[2] = bor[3] = 0;
  if (node._hasMargin) resolveEdges4Into(style.margin, ownerWidth, mar);
  else mar[0] = mar[1] = mar[2] = mar[3] = 0;

  const paddingBorderWidth = pad[0] + pad[2] + bor[0] + bor[2];
  const paddingBorderHeight = pad[1] + pad[3] + bor[1] + bor[3];

  // 解析样式尺寸
  const styleWidth = forceWidth ? NaN : resolveValue(style.width, ownerWidth);
  const styleHeight = forceHeight ? NaN : resolveValue(style.height, ownerHeight);

  // 如果样式尺寸已定义，它会覆盖可用尺寸
  let width = availableWidth;
  let height = availableHeight;
  let wMode = widthMode;
  let hMode = heightMode;
  if (isDefined(styleWidth)) {
    width = styleWidth;
    wMode = MeasureMode.Exactly;
  }
  if (isDefined(styleHeight)) {
    height = styleHeight;
    hMode = MeasureMode.Exactly;
  }

  // 对节点自身尺寸应用 min/max 约束
  width = boundAxis(style, true, width, ownerWidth, ownerHeight);
  height = boundAxis(style, false, height, ownerWidth, ownerHeight);

  // 测量函数叶子节点
  if (node.measureFunc && node.children.length === 0) {
    const innerW = wMode === MeasureMode.Undefined ? NaN : Math.max(0, width - paddingBorderWidth);
    const innerH =
      hMode === MeasureMode.Undefined ? NaN : Math.max(0, height - paddingBorderHeight);
    _yogaMeasureCalls++;
    const measured = node.measureFunc(innerW, wMode, innerH, hMode);
    node.layout.measuredWidth = wMode === MeasureMode.Undefined ? measured.width : innerW;
    node.layout.width =
      wMode === MeasureMode.Exactly
        ? width
        : boundAxis(
            style,
            true,
            (measured.width ?? 0) + paddingBorderWidth,
            ownerWidth,
            ownerHeight,
          );
    node.layout.height =
      hMode === MeasureMode.Exactly
        ? height
        : boundAxis(
            style,
            false,
            (measured.height ?? 0) + paddingBorderHeight,
            ownerWidth,
            ownerHeight,
          );
    commitCacheOutputs(node, performLayout);
    // 即使是脏节点也写入缓存——虚拟……期间新挂载的项
    // 在首次布局时是脏的，但脏链的 measure→layout
    // 级联在每次 calculateLayout 中调用它们 ≥2^depth 次。在此写入
    // 使第二次及之后的调用命中缓存（isDirty_ 已在布局过程中清除
    // 如上）。实测：1593 节点的新挂载树从 105k 次访问降至 10k 次。
    cacheWrite(
      node,
      availableWidth,
      availableHeight,
      widthMode,
      heightMode,
      ownerWidth,
      ownerHeight,
      forceWidth,
      forceHeight,
      wasDirty,
    );
    return;
  }

  // 没有子节点也没有测量函数的叶子节点
  if (node.children.length === 0) {
    node.layout.width =
      wMode === MeasureMode.Exactly
        ? width
        : boundAxis(style, true, paddingBorderWidth, ownerWidth, ownerHeight);
    node.layout.height =
      hMode === MeasureMode.Exactly
        ? height
        : boundAxis(style, false, paddingBorderHeight, ownerWidth, ownerHeight);
    commitCacheOutputs(node, performLayout);
    // 即使是脏节点也写入缓存——虚拟……期间新挂载的项
    // 在首次布局时是脏的，但脏链的 measure→layout
    // 级联在每次 calculateLayout 中调用它们 ≥2^depth 次。在此写入
    // 使第二次及之后的调用命中缓存（isDirty_ 已在布局过程中清除
    // 如上）。实测：1593 节点的新挂载树从 105k 次访问降至 10k 次。
    cacheWrite(
      node,
      availableWidth,
      availableHeight,
      widthMode,
      heightMode,
      ownerWidth,
      ownerHeight,
      forceWidth,
      forceHeight,
      wasDirty,
    );
    return;
  }

  // 带子节点的容器 —— 运行 flexbox 算法
  const mainAxis = style.flexDirection;
  const crossAx = crossAxis(mainAxis);
  const isMainRow = isRow(mainAxis);

  const mainSize = isMainRow ? width : height;
  const crossSize = isMainRow ? height : width;
  const mainMode = isMainRow ? wMode : hMode;
  const crossMode = isMainRow ? hMode : wMode;
  const mainPadBorder = isMainRow ? paddingBorderWidth : paddingBorderHeight;
  const crossPadBorder = isMainRow ? paddingBorderHeight : paddingBorderWidth;

  const innerMainSize = isDefined(mainSize) ? Math.max(0, mainSize - mainPadBorder) : NaN;
  const innerCrossSize = isDefined(crossSize) ? Math.max(0, crossSize - crossPadBorder) : NaN;

  // 解析 gap
  const gapMain = resolveGap(style, isMainRow ? Gutter.Column : Gutter.Row, innerMainSize);

  // 将子节点划分为流式与绝对定位。display:contents 节点被
  // 透明——它们的子节点被提升到祖父的子节点列表中
  // （递归地），而 contents 节点本身得到零布局。
  const flowChildren: Node[] = [];
  const absChildren: Node[] = [];
  collectLayoutChildren(node, flowChildren, absChildren);

  // ownerW/H 是用于解析子节点百分比……的参考尺寸
  // 值。按 CSS，% 宽度相对于父级的 content-box 解析
  // 宽度。如果此节点的宽度不确定，子节点的百分比宽度也
  // 不确定 — 不要穿透到祖父级的尺寸。
  const ownerW = isDefined(width) ? width : NaN;
  const ownerH = isDefined(height) ? height : NaN;
  const isWrap = style.flexWrap !== Wrap.NoWrap;
  const gapCross = resolveGap(style, isMainRow ? Gutter.Row : Gutter.Column, innerCrossSize);

  // 步骤 1：为每个流式子节点计算 flex-basis 并分行。
  // 单行（NoWrap）容器始终只有一行；多行容器
  // 当累积的 basis+margin+gap 超过 innerMainSize 时中断。
  for (const c of flowChildren) {
    c._flexBasis = computeFlexBasis(
      c,
      mainAxis,
      innerMainSize,
      innerCrossSize,
      crossMode,
      ownerW,
      ownerH,
    );
  }
  const lines: Node[][] = [];
  if (!isWrap || !isDefined(innerMainSize) || flowChildren.length === 0) {
    for (const c of flowChildren) c._lineIndex = 0;
    lines.push(flowChildren);
  } else {
    // 换行决策使用经 min/max 钳制的基准（flexbox 规范 §9.3.5：
    // "hypothetical main size"），而非原始 flex-basis。
    let lineStart = 0;
    let lineLen = 0;
    for (let i = 0; i < flowChildren.length; i++) {
      const c = flowChildren[i]!;
      const hypo = boundAxis(c.style, isMainRow, c._flexBasis, ownerW, ownerH);
      const outer = Math.max(0, hypo) + childMarginForAxis(c, mainAxis, ownerW);
      const withGap = i > lineStart ? gapMain : 0;
      if (i > lineStart && lineLen + withGap + outer > innerMainSize) {
        lines.push(flowChildren.slice(lineStart, i));
        lineStart = i;
        lineLen = outer;
      } else {
        lineLen += withGap + outer;
      }
      c._lineIndex = lines.length;
    }
    lines.push(flowChildren.slice(lineStart));
  }
  const lineCount = lines.length;
  const isBaseline = isBaselineLayout(node, flowChildren);

  // 步骤 2+3：对每一行，解析弹性长度并布局子节点以
  // 测量交叉尺寸。跟踪每行消耗的主轴和最大交叉轴。
  const lineConsumedMain: number[] = new Array(lineCount);
  const lineCrossSizes: number[] = new Array(lineCount);
  // 基线布局跟踪每行的最大上升量（baseline + 前导边距），以便
  // 基线对齐的项目可以定位在 maxAscent - childBaseline。
  const lineMaxAscent: number[] = isBaseline ? new Array(lineCount).fill(0) : [];
  let maxLineMain = 0;
  let totalLinesCross = 0;
  for (let li = 0; li < lineCount; li++) {
    const line = lines[li]!;
    const lineGap = line.length > 1 ? gapMain * (line.length - 1) : 0;
    let lineBasis = lineGap;
    for (const c of line) {
      lineBasis += c._flexBasis + childMarginForAxis(c, mainAxis, ownerW);
    }
    // 根据可用的内部主轴空间解析弹性长度。对于不确定
    // 带 min/max 的容器，按钳制后的尺寸进行 flex。
    let availMain = innerMainSize;
    if (!isDefined(availMain)) {
      const mainOwner = isMainRow ? ownerWidth : ownerHeight;
      const minM = resolveValue(isMainRow ? style.minWidth : style.minHeight, mainOwner);
      const maxM = resolveValue(isMainRow ? style.maxWidth : style.maxHeight, mainOwner);
      if (isDefined(maxM) && lineBasis > maxM - mainPadBorder) {
        availMain = Math.max(0, maxM - mainPadBorder);
      } else if (isDefined(minM) && lineBasis < minM - mainPadBorder) {
        availMain = Math.max(0, minM - mainPadBorder);
      }
    }
    resolveFlexibleLengths(line, availMain, lineBasis, isMainRow, ownerW, ownerH);

    // 布局此行中的每个子节点以测量交叉轴
    let lineCross = 0;
    for (const c of line) {
      const cStyle = c.style;
      const childAlign = cStyle.alignSelf === Align.Auto ? style.alignItems : cStyle.alignSelf;
      const cMarginCross = childMarginForAxis(c, crossAx, ownerW);
      let childCrossSize = NaN;
      let childCrossMode: MeasureMode = MeasureMode.Undefined;
      const resolvedCrossStyle = resolveValue(
        isMainRow ? cStyle.height : cStyle.width,
        isMainRow ? ownerH : ownerW,
      );
      const crossLeadE = isMainRow ? EDGE_TOP : EDGE_LEFT;
      const crossTrailE = isMainRow ? EDGE_BOTTOM : EDGE_RIGHT;
      const hasCrossAutoMargin =
        c._hasAutoMargin &&
        (isMarginAuto(cStyle.margin, crossLeadE) || isMarginAuto(cStyle.margin, crossTrailE));
      // 单行 stretch 直接使用容器的交叉轴尺寸。
      // 多行换行测量固有交叉轴（Undefined 模式），以便
      // flex-grow 孙节点不会扩展到容器——该行
      // 先确定交叉轴尺寸，然后重新拉伸各项。
      if (isDefined(resolvedCrossStyle)) {
        childCrossSize = resolvedCrossStyle;
        childCrossMode = MeasureMode.Exactly;
      } else if (
        childAlign === Align.Stretch &&
        !hasCrossAutoMargin &&
        !isWrap &&
        isDefined(innerCrossSize) &&
        crossMode === MeasureMode.Exactly
      ) {
        childCrossSize = Math.max(0, innerCrossSize - cMarginCross);
        childCrossMode = MeasureMode.Exactly;
      } else if (!isWrap && isDefined(innerCrossSize)) {
        childCrossSize = Math.max(0, innerCrossSize - cMarginCross);
        childCrossMode = MeasureMode.AtMost;
      }
      const cw = isMainRow ? c._mainSize : childCrossSize;
      const ch = isMainRow ? childCrossSize : c._mainSize;
      layoutNode(
        c,
        cw,
        ch,
        isMainRow ? MeasureMode.Exactly : childCrossMode,
        isMainRow ? childCrossMode : MeasureMode.Exactly,
        ownerW,
        ownerH,
        performLayout,
        isMainRow,
        !isMainRow,
      );
      c._crossSize = isMainRow ? c.layout.height : c.layout.width;
      lineCross = Math.max(lineCross, c._crossSize + cMarginCross);
    }
    // 基线布局：行的交叉尺寸必须容纳 maxAscent + maxDescent 的
    // 基线对齐的子节点（yoga STEP 8）。仅适用于 row 方向。
    if (isBaseline) {
      let maxAscent = 0;
      let maxDescent = 0;
      for (const c of line) {
        if (resolveChildAlign(node, c) !== Align.Baseline) continue;
        const mTop = resolveEdge(c.style.margin, EDGE_TOP, ownerW);
        const mBot = resolveEdge(c.style.margin, EDGE_BOTTOM, ownerW);
        const ascent = calculateBaseline(c) + mTop;
        const descent = c.layout.height + mTop + mBot - ascent;
        if (ascent > maxAscent) maxAscent = ascent;
        if (descent > maxDescent) maxDescent = descent;
      }
      lineMaxAscent[li] = maxAscent;
      if (maxAscent + maxDescent > lineCross) {
        lineCross = maxAscent + maxDescent;
      }
    }
    // 子级 layoutNode(c) 遍历已通过……解析了 c.layout.margin[]
    // 使用相同 ownerW 的 resolveEdges4Into——直接读取，而不是
    // 通过 childMarginForAxis 重新解析 → 2× resolveEdge。
    const mainLead = leadingEdge(mainAxis);
    const mainTrail = trailingEdge(mainAxis);
    let consumed = lineGap;
    for (const c of line) {
      const cm = c.layout.margin;
      consumed += c._mainSize + cm[mainLead]! + cm[mainTrail]!;
    }
    lineConsumedMain[li] = consumed;
    lineCrossSizes[li] = lineCross;
    maxLineMain = Math.max(maxLineMain, consumed);
    totalLinesCross += lineCross;
  }
  const totalCrossGap = lineCount > 1 ? gapCross * (lineCount - 1) : 0;
  totalLinesCross += totalCrossGap;

  // 步骤 4：确定容器尺寸。按照 yoga 的步骤 9，对于
  // AtMost (FitContent) 和 Undefined (MaxContent) 时，节点尺寸适配其
  // 内容——AtMost 不是硬性钳制，项目可能溢出可用
  // 空间（CSS "fit-content" 行为）。只有 Scroll 溢出会钳制到
  // 可用尺寸。在……下分成多行的 wrap 容器
  // AtMost 会填充可用的主轴尺寸，因为它们在该边界处换行。
  const isScroll = style.overflow === Overflow.Scroll;
  const contentMain = maxLineMain + mainPadBorder;
  const finalMainSize =
    mainMode === MeasureMode.Exactly
      ? mainSize
      : mainMode === MeasureMode.AtMost && isScroll
        ? Math.max(Math.min(mainSize, contentMain), mainPadBorder)
        : isWrap && lineCount > 1 && mainMode === MeasureMode.AtMost
          ? mainSize
          : contentMain;
  const contentCross = totalLinesCross + crossPadBorder;
  const finalCrossSize =
    crossMode === MeasureMode.Exactly
      ? crossSize
      : crossMode === MeasureMode.AtMost && isScroll
        ? Math.max(Math.min(crossSize, contentCross), crossPadBorder)
        : contentCross;
  node.layout.width = boundAxis(
    style,
    true,
    isMainRow ? finalMainSize : finalCrossSize,
    ownerWidth,
    ownerHeight,
  );
  node.layout.height = boundAxis(
    style,
    false,
    isMainRow ? finalCrossSize : finalMainSize,
    ownerWidth,
    ownerHeight,
  );
  commitCacheOutputs(node, performLayout);
  // 即使节点为脏也写入缓存——虚拟滚动期间新挂载的项
  cacheWrite(
    node,
    availableWidth,
    availableHeight,
    widthMode,
    heightMode,
    ownerWidth,
    ownerHeight,
    forceWidth,
    forceHeight,
    wasDirty,
  );

  if (!performLayout) return;

  // 第 5 步：定位各行（align-content）和子项（justify-content +
  // align-items + 自动外边距）。
  const actualInnerMain = (isMainRow ? node.layout.width : node.layout.height) - mainPadBorder;
  const actualInnerCross = (isMainRow ? node.layout.height : node.layout.width) - crossPadBorder;
  const mainLeadEdgePhys = leadingEdge(mainAxis);
  const mainTrailEdgePhys = trailingEdge(mainAxis);
  const crossLeadEdgePhys = isMainRow ? EDGE_TOP : EDGE_LEFT;
  const crossTrailEdgePhys = isMainRow ? EDGE_BOTTOM : EDGE_RIGHT;
  const reversed = isReverse(mainAxis);
  const mainContainerSize = isMainRow ? node.layout.width : node.layout.height;
  const crossLead = pad[crossLeadEdgePhys]! + bor[crossLeadEdgePhys]!;

  // 对齐内容：在各行之间分配空闲交叉空间。单行
  // 容器为单行使用完整交叉尺寸（align-items 负责
  // 在其中定位）。
  let lineCrossOffset = crossLead;
  let betweenLines = gapCross;
  const freeCross = actualInnerCross - totalLinesCross;
  if (lineCount === 1 && !isWrap && !isBaseline) {
    lineCrossSizes[0] = actualInnerCross;
  } else {
    const remCross = Math.max(0, freeCross);
    switch (style.alignContent) {
      case Align.FlexStart:
        break;
      case Align.Center:
        lineCrossOffset += freeCross / 2;
        break;
      case Align.FlexEnd:
        lineCrossOffset += freeCross;
        break;
      case Align.Stretch:
        if (lineCount > 0 && remCross > 0) {
          const add = remCross / lineCount;
          for (let i = 0; i < lineCount; i++) lineCrossSizes[i]! += add;
        }
        break;
      case Align.SpaceBetween:
        if (lineCount > 1) betweenLines += remCross / (lineCount - 1);
        break;
      case Align.SpaceAround:
        if (lineCount > 0) {
          betweenLines += remCross / lineCount;
          lineCrossOffset += remCross / lineCount / 2;
        }
        break;
      case Align.SpaceEvenly:
        if (lineCount > 0) {
          betweenLines += remCross / (lineCount + 1);
          lineCrossOffset += remCross / (lineCount + 1);
        }
        break;
      default:
        break;
    }
  }

  // 对于 wrap-reverse，行从尾部交叉边缘堆叠。以
  // 顺序，但翻转容器内的交叉轴位置。
  const wrapReverse = style.flexWrap === Wrap.WrapReverse;
  const crossContainerSize = isMainRow ? node.layout.height : node.layout.width;
  let lineCrossPos = lineCrossOffset;
  for (let li = 0; li < lineCount; li++) {
    const line = lines[li]!;
    const lineCross = lineCrossSizes[li]!;
    const consumedMain = lineConsumedMain[li]!;
    const n = line.length;

    // 将带 Align.Stretch 的 auto-cross 子项重新拉伸到解析后的行
    // 交叉尺寸。换行后的行需要先测量其固有交叉尺寸。
    // 单行的初始拉伸要求 Exactly：AtMost/Undefined 会跳过它
    // 即使 innerCrossSize 已定义。
    if (isWrap || crossMode !== MeasureMode.Exactly) {
      for (const c of line) {
        const cStyle = c.style;
        const childAlign = cStyle.alignSelf === Align.Auto ? style.alignItems : cStyle.alignSelf;
        const crossStyleDef = isDefined(
          resolveValue(isMainRow ? cStyle.height : cStyle.width, isMainRow ? ownerH : ownerW),
        );
        const hasCrossAutoMargin =
          c._hasAutoMargin &&
          (isMarginAuto(cStyle.margin, crossLeadEdgePhys) ||
            isMarginAuto(cStyle.margin, crossTrailEdgePhys));
        if (childAlign === Align.Stretch && !crossStyleDef && !hasCrossAutoMargin) {
          const cMarginCross = childMarginForAxis(c, crossAx, ownerW);
          const target = Math.max(0, lineCross - cMarginCross);
          if (c._crossSize !== target) {
            const cw = isMainRow ? c._mainSize : target;
            const ch = isMainRow ? target : c._mainSize;
            layoutNode(
              c,
              cw,
              ch,
              MeasureMode.Exactly,
              MeasureMode.Exactly,
              ownerW,
              ownerH,
              performLayout,
              isMainRow,
              !isMainRow,
            );
            c._crossSize = target;
          }
        }
      }
    }

    // 该行的 Justify-content + 自动外边距
    let mainOffset = pad[mainLeadEdgePhys]! + bor[mainLeadEdgePhys]!;
    let betweenMain = gapMain;
    let numAutoMarginsMain = 0;
    for (const c of line) {
      if (!c._hasAutoMargin) continue;
      if (isMarginAuto(c.style.margin, mainLeadEdgePhys)) numAutoMarginsMain++;
      if (isMarginAuto(c.style.margin, mainTrailEdgePhys)) numAutoMarginsMain++;
    }
    const freeMain = actualInnerMain - consumedMain;
    const remainingMain = Math.max(0, freeMain);
    const autoMarginMainSize =
      numAutoMarginsMain > 0 && remainingMain > 0 ? remainingMain / numAutoMarginsMain : 0;
    if (numAutoMarginsMain === 0) {
      switch (style.justifyContent) {
        case Justify.FlexStart:
          break;
        case Justify.Center:
          mainOffset += freeMain / 2;
          break;
        case Justify.FlexEnd:
          mainOffset += freeMain;
          break;
        case Justify.SpaceBetween:
          if (n > 1) betweenMain += remainingMain / (n - 1);
          break;
        case Justify.SpaceAround:
          if (n > 0) {
            betweenMain += remainingMain / n;
            mainOffset += remainingMain / n / 2;
          }
          break;
        case Justify.SpaceEvenly:
          if (n > 0) {
            betweenMain += remainingMain / (n + 1);
            mainOffset += remainingMain / (n + 1);
          }
          break;
      }
    }

    const effectiveLineCrossPos = wrapReverse
      ? crossContainerSize - lineCrossPos - lineCross
      : lineCrossPos;

    let pos = mainOffset;
    for (const c of line) {
      const cMargin = c.style.margin;
      // c.layout.margin[] 已由内部的 resolveEdges4Into 填充
      // 上面的 layoutNode(c) 调用（相同的 ownerW）。直接读取解析后的值
      // 而不是通过 resolveEdge 重新运行边缘回退链 4 次。
      // 自动边距在 layout.margin 中解析为 0，因此 autoMarginMainSize
      // 替换仍使用针对样式的 isMarginAuto 检查。
      const cLayoutMargin = c.layout.margin;
      let autoMainLead = false;
      let autoMainTrail = false;
      let autoCrossLead = false;
      let autoCrossTrail = false;
      let mMainLead: number;
      let mMainTrail: number;
      let mCrossLead: number;
      let mCrossTrail: number;
      if (c._hasAutoMargin) {
        autoMainLead = isMarginAuto(cMargin, mainLeadEdgePhys);
        autoMainTrail = isMarginAuto(cMargin, mainTrailEdgePhys);
        autoCrossLead = isMarginAuto(cMargin, crossLeadEdgePhys);
        autoCrossTrail = isMarginAuto(cMargin, crossTrailEdgePhys);
        mMainLead = autoMainLead ? autoMarginMainSize : cLayoutMargin[mainLeadEdgePhys]!;
        mMainTrail = autoMainTrail ? autoMarginMainSize : cLayoutMargin[mainTrailEdgePhys]!;
        mCrossLead = autoCrossLead ? 0 : cLayoutMargin[crossLeadEdgePhys]!;
        mCrossTrail = autoCrossTrail ? 0 : cLayoutMargin[crossTrailEdgePhys]!;
      } else {
        // 快速路径：无自动外边距 — 直接读取解析后的值。
        mMainLead = cLayoutMargin[mainLeadEdgePhys]!;
        mMainTrail = cLayoutMargin[mainTrailEdgePhys]!;
        mCrossLead = cLayoutMargin[crossLeadEdgePhys]!;
        mCrossTrail = cLayoutMargin[crossTrailEdgePhys]!;
      }

      const mainPos = reversed
        ? mainContainerSize - (pos + mMainLead) - c._mainSize
        : pos + mMainLead;

      const childAlign = c.style.alignSelf === Align.Auto ? style.alignItems : c.style.alignSelf;
      let crossPos = effectiveLineCrossPos + mCrossLead;
      const crossFree = lineCross - c._crossSize - mCrossLead - mCrossTrail;
      if (autoCrossLead && autoCrossTrail) {
        crossPos += Math.max(0, crossFree) / 2;
      } else if (autoCrossLead) {
        crossPos += Math.max(0, crossFree);
      } else if (autoCrossTrail) {
        // stays at leading
      } else {
        switch (childAlign) {
          case Align.FlexStart:
          case Align.Stretch:
            if (wrapReverse) crossPos += crossFree;
            break;
          case Align.Center:
            crossPos += crossFree / 2;
            break;
          case Align.FlexEnd:
            if (!wrapReverse) crossPos += crossFree;
            break;
          case Align.Baseline:
            // 仅行方向（isBaselineLayout 已检查这点）。定位以便
            // 子节点的基线与该行的最大上升对齐。依据
            // yoga：top = currentLead + maxAscent - childBaseline + leadingPosition。
            if (isBaseline) {
              crossPos = effectiveLineCrossPos + lineMaxAscent[li]! - calculateBaseline(c);
            }
            break;
          default:
            break;
        }
      }

      // 相对位置偏移。快速路径：未设置位置 inset →
      // 跳过 4× resolveEdgeRaw + 4× resolveValue + 4× isDefined。
      let relX = 0;
      let relY = 0;
      if (c._hasPosition) {
        const relLeft = resolveValue(resolveEdgeRaw(c.style.position, EDGE_LEFT), ownerW);
        const relRight = resolveValue(resolveEdgeRaw(c.style.position, EDGE_RIGHT), ownerW);
        const relTop = resolveValue(resolveEdgeRaw(c.style.position, EDGE_TOP), ownerW);
        const relBottom = resolveValue(resolveEdgeRaw(c.style.position, EDGE_BOTTOM), ownerW);
        relX = isDefined(relLeft) ? relLeft : isDefined(relRight) ? -relRight : 0;
        relY = isDefined(relTop) ? relTop : isDefined(relBottom) ? -relBottom : 0;
      }

      if (isMainRow) {
        c.layout.left = mainPos + relX;
        c.layout.top = crossPos + relY;
      } else {
        c.layout.left = crossPos + relX;
        c.layout.top = mainPos + relY;
      }
      pos += c._mainSize + mMainLead + mMainTrail + betweenMain;
    }
    lineCrossPos += lineCross + betweenLines;
  }

  // 步骤 6：绝对定位的子节点
  for (const c of absChildren) {
    layoutAbsoluteChild(node, c, node.layout.width, node.layout.height, pad, bor);
  }
}

function layoutAbsoluteChild(
  parent: Node,
  child: Node,
  parentWidth: number,
  parentHeight: number,
  pad: [number, number, number, number],
  bor: [number, number, number, number],
): void {
  const cs = child.style;
  const posLeft = resolveEdgeRaw(cs.position, EDGE_LEFT);
  const posRight = resolveEdgeRaw(cs.position, EDGE_RIGHT);
  const posTop = resolveEdgeRaw(cs.position, EDGE_TOP);
  const posBottom = resolveEdgeRaw(cs.position, EDGE_BOTTOM);

  const rLeft = resolveValue(posLeft, parentWidth);
  const rRight = resolveValue(posRight, parentWidth);
  const rTop = resolveValue(posTop, parentHeight);
  const rBottom = resolveValue(posBottom, parentHeight);

  // 绝对定位子节点的百分比尺寸相对于包含
  // 块的 padding-box（父尺寸减去边框），依据 CSS §10.1。
  const paddingBoxW = parentWidth - bor[0] - bor[2];
  const paddingBoxH = parentHeight - bor[1] - bor[3];
  let cw = resolveValue(cs.width, paddingBoxW);
  let ch = resolveValue(cs.height, paddingBoxH);

  // 若 left+right 均已定义而 width 未定义，则推导 width
  if (!isDefined(cw) && isDefined(rLeft) && isDefined(rRight)) {
    cw = paddingBoxW - rLeft - rRight;
  }
  if (!isDefined(ch) && isDefined(rTop) && isDefined(rBottom)) {
    ch = paddingBoxH - rTop - rBottom;
  }

  layoutNode(
    child,
    cw,
    ch,
    isDefined(cw) ? MeasureMode.Exactly : MeasureMode.Undefined,
    isDefined(ch) ? MeasureMode.Exactly : MeasureMode.Undefined,
    paddingBoxW,
    paddingBoxH,
    true,
  );

  // 绝对定位子节点的外边距（在 insets 之外额外应用）
  const mL = resolveEdge(cs.margin, EDGE_LEFT, parentWidth);
  const mT = resolveEdge(cs.margin, EDGE_TOP, parentWidth);
  const mR = resolveEdge(cs.margin, EDGE_RIGHT, parentWidth);
  const mB = resolveEdge(cs.margin, EDGE_BOTTOM, parentWidth);

  const mainAxis = parent.style.flexDirection;
  const reversed = isReverse(mainAxis);
  const mainRow = isRow(mainAxis);
  const wrapReverse = parent.style.flexWrap === Wrap.WrapReverse;
  // alignSelf 对绝对定位子节点覆盖 alignItems（与流式子项相同）
  const alignment = cs.alignSelf === Align.Auto ? parent.style.alignItems : cs.alignSelf;

  // 位置
  let left: number;
  if (isDefined(rLeft)) {
    left = bor[0] + rLeft + mL;
  } else if (isDefined(rRight)) {
    left = parentWidth - bor[2] - rRight - child.layout.width - mR;
  } else if (mainRow) {
    // 主轴 —— justify-content，反向时翻转
    const lead = pad[0] + bor[0];
    const trail = parentWidth - pad[2] - bor[2];
    left = reversed
      ? trail - child.layout.width - mR
      : justifyAbsolute(parent.style.justifyContent, lead, trail, child.layout.width) + mL;
  } else {
    left =
      alignAbsolute(
        alignment,
        pad[0] + bor[0],
        parentWidth - pad[2] - bor[2],
        child.layout.width,
        wrapReverse,
      ) + mL;
  }

  let top: number;
  if (isDefined(rTop)) {
    top = bor[1] + rTop + mT;
  } else if (isDefined(rBottom)) {
    top = parentHeight - bor[3] - rBottom - child.layout.height - mB;
  } else if (mainRow) {
    top =
      alignAbsolute(
        alignment,
        pad[1] + bor[1],
        parentHeight - pad[3] - bor[3],
        child.layout.height,
        wrapReverse,
      ) + mT;
  } else {
    const lead = pad[1] + bor[1];
    const trail = parentHeight - pad[3] - bor[3];
    top = reversed
      ? trail - child.layout.height - mB
      : justifyAbsolute(parent.style.justifyContent, lead, trail, child.layout.height) + mT;
  }

  child.layout.left = left;
  child.layout.top = top;
}

function justifyAbsolute(
  justify: Justify,
  leadEdge: number,
  trailEdge: number,
  childSize: number,
): number {
  switch (justify) {
    case Justify.Center:
      return leadEdge + (trailEdge - leadEdge - childSize) / 2;
    case Justify.FlexEnd:
      return trailEdge - childSize;
    default:
      return leadEdge;
  }
}

function alignAbsolute(
  align: Align,
  leadEdge: number,
  trailEdge: number,
  childSize: number,
  wrapReverse: boolean,
): number {
  // wrap-reverse 会翻转交叉轴：flex-start/stretch 移向尾部，
  // flex-end 转到前缘（yoga 的 absoluteLayoutChild 翻转对齐值
  // 当包含块为 wrap-reverse 时）。
  switch (align) {
    case Align.Center:
      return leadEdge + (trailEdge - leadEdge - childSize) / 2;
    case Align.FlexEnd:
      return wrapReverse ? leadEdge : trailEdge - childSize;
    default:
      return wrapReverse ? trailEdge - childSize : leadEdge;
  }
}

function computeFlexBasis(
  child: Node,
  mainAxis: FlexDirection,
  availableMain: number,
  availableCross: number,
  crossMode: MeasureMode,
  ownerWidth: number,
  ownerHeight: number,
): number {
  // 同代缓存命中：basis 是在本次 calculateLayout 中计算的，因此
  // 无论 isDirty_ 如何它都是最新的。同时覆盖干净子节点（滚动
  // 跳过未变化消息）以及新挂载的脏子节点（虚拟
  // 滚动挂载新项——脏链的 measure→layout 级联
  // 会调用它 ≥2^depth 次，但子节点的子树不改变
  // 在同一次 calculateLayout 内的调用之间）。对于干净的、带
  // 来自上一代的缓存，若输入匹配也会命中——isDirty_
  // 门控，因为脏子节点的上一代缓存已陈旧。
  const sameGen = child._fbGen === _generation;
  if (
    (sameGen || !child.isDirty_) &&
    child._fbCrossMode === crossMode &&
    sameFloat(child._fbOwnerW, ownerWidth) &&
    sameFloat(child._fbOwnerH, ownerHeight) &&
    sameFloat(child._fbAvailMain, availableMain) &&
    sameFloat(child._fbAvailCross, availableCross)
  ) {
    return child._fbBasis;
  }
  const cs = child.style;
  const isMainRow = isRow(mainAxis);

  // 显式 flex-basis
  const basis = resolveValue(cs.flexBasis, availableMain);
  if (isDefined(basis)) {
    const b = Math.max(0, basis);
    child._fbBasis = b;
    child._fbOwnerW = ownerWidth;
    child._fbOwnerH = ownerHeight;
    child._fbAvailMain = availableMain;
    child._fbAvailCross = availableCross;
    child._fbCrossMode = crossMode;
    child._fbGen = _generation;
    return b;
  }

  // 主轴上的样式尺寸
  const mainStyleDim = isMainRow ? cs.width : cs.height;
  const mainOwner = isMainRow ? ownerWidth : ownerHeight;
  const resolved = resolveValue(mainStyleDim, mainOwner);
  if (isDefined(resolved)) {
    const b = Math.max(0, resolved);
    child._fbBasis = b;
    child._fbOwnerW = ownerWidth;
    child._fbOwnerH = ownerHeight;
    child._fbAvailMain = availableMain;
    child._fbAvailCross = availableCross;
    child._fbCrossMode = crossMode;
    child._fbGen = _generation;
    return b;
  }

  // 需要测量子节点以获取其自然尺寸
  const crossStyleDim = isMainRow ? cs.height : cs.width;
  const crossOwner = isMainRow ? ownerHeight : ownerWidth;
  let crossConstraint = resolveValue(crossStyleDim, crossOwner);
  let crossConstraintMode: MeasureMode = isDefined(crossConstraint)
    ? MeasureMode.Exactly
    : MeasureMode.Undefined;
  if (!isDefined(crossConstraint) && isDefined(availableCross)) {
    // 交叉轴空间要减掉子节点自己的交叉轴 margin——布局趟就是这么发的
    // (`childCrossSize = Math.max(0, innerCrossSize - cMarginCross)`，见本文件
    // 的 :1998/:2001)。少这一减，列容器里的折行文本会拿「容器内容宽」量出的
    // 高度当 flex-basis，而它的最终宽度是 content − margin：两者折行行数差 1
    // 时盒子矮一行，多出的末行被绘制到下一个兄弟（btw 的 ┈ 分割线）那一行再
    // 被覆盖——就是「分割线吃掉了答案末行」(issue #1526；btw 答案的
    // marginLeft=2、AutoRecapRow 的 marginLeft=1 都中过)。
    crossConstraint = Math.max(
      0,
      availableCross - childMarginForAxis(child, crossAxis(mainAxis), ownerWidth),
    );
    crossConstraintMode =
      crossMode === MeasureMode.Exactly && isStretchAlign(child)
        ? MeasureMode.Exactly
        : MeasureMode.AtMost;
  }

  // 上游 yoga（YGNodeComputeFlexBasisForChild）传入可用的内部
  // 在子树将调用 measure-func 时以 AtMost 模式传入宽度——这样文本
  // 节点不会将无约束的固有宽度报告为 flex-basis，这
  // 会迫使兄弟节点收缩，并让文本以错误的宽度换行。
  // 在此传 Undefined 会使 <Box flexGrow={1}> 内的 Ink <Text> 得到
  // width = 固有值而非可用值，在换行边界处丢失字符。
  //
  // 适用时机的两个约束：
  //   - 仅宽度。基准测量期间高度永不受约束——
  //     列容器必须按自然高度测量子节点，以便
  //     可滚动内容可以溢出（约束高度会裁剪 ScrollBox）。
  //   - 子树带有测量函数。纯布局子树（无测量函数）
  //     带 flex-grow 的子节点会增长到 AtMost 约束，
  //     膨胀基准（破坏 YGMinMaxDimensionTest 的 flex_grow_in_at_most
  //     其中 flexGrow:1 的子项应保持在基准 0，而不是增长到 100）。
  let mainConstraint = NaN;
  let mainConstraintMode: MeasureMode = MeasureMode.Undefined;
  if (isMainRow && isDefined(availableMain) && hasMeasureFuncInSubtree(child)) {
    mainConstraint = availableMain;
    mainConstraintMode = MeasureMode.AtMost;
  }

  const mw = isMainRow ? mainConstraint : crossConstraint;
  const mh = isMainRow ? crossConstraint : mainConstraint;
  const mwMode = isMainRow ? mainConstraintMode : crossConstraintMode;
  const mhMode = isMainRow ? crossConstraintMode : mainConstraintMode;

  layoutNode(child, mw, mh, mwMode, mhMode, ownerWidth, ownerHeight, false);
  const b = isMainRow ? child.layout.width : child.layout.height;
  child._fbBasis = b;
  child._fbOwnerW = ownerWidth;
  child._fbOwnerH = ownerHeight;
  child._fbAvailMain = availableMain;
  child._fbAvailCross = availableCross;
  child._fbCrossMode = crossMode;
  child._fbGen = _generation;
  return b;
}

function hasMeasureFuncInSubtree(node: Node): boolean {
  if (node.measureFunc) return true;
  for (const c of node.children) {
    if (hasMeasureFuncInSubtree(c)) return true;
  }
  return false;
}

function resolveFlexibleLengths(
  children: Node[],
  availableInnerMain: number,
  totalFlexBasis: number,
  isMainRow: boolean,
  ownerW: number,
  ownerH: number,
): void {
  // 按 CSS flexbox 规范 §9.7“解析弹性
  // Lengths”：分配空闲空间，检测最小/最大违规，冻结所有
  // 违反者，在未冻结子节点之间重新分配。重复直至稳定。
  const n = children.length;
  const frozen: boolean[] = new Array(n).fill(false);
  const initialFree = isDefined(availableInnerMain) ? availableInnerMain - totalFlexBasis : 0;
  // 将不灵活项冻结在其钳制基准上
  for (let i = 0; i < n; i++) {
    const c = children[i]!;
    const clamped = boundAxis(c.style, isMainRow, c._flexBasis, ownerW, ownerH);
    const inflexible =
      !isDefined(availableInnerMain) ||
      (initialFree >= 0 ? c.style.flexGrow === 0 : c.style.flexShrink === 0);
    if (inflexible) {
      c._mainSize = Math.max(0, clamped);
      frozen[i] = true;
    } else {
      c._mainSize = c._flexBasis;
    }
  }
  // 迭代分配直到无违规。每次迭代重新计算自由空间
  // 阶段：初始空闲空间减去冻结子节点超出其
  // （或低于）它们的基准。
  const unclamped: number[] = new Array(n);
  for (let iter = 0; iter <= n; iter++) {
    let frozenDelta = 0;
    let totalGrow = 0;
    let totalShrinkScaled = 0;
    let unfrozenCount = 0;
    for (let i = 0; i < n; i++) {
      const c = children[i]!;
      if (frozen[i]) {
        frozenDelta += c._mainSize - c._flexBasis;
      } else {
        totalGrow += c.style.flexGrow;
        totalShrinkScaled += c.style.flexShrink * c._flexBasis;
        unfrozenCount++;
      }
    }
    if (unfrozenCount === 0) break;
    let remaining = initialFree - frozenDelta;
    // 规范 §9.7 步骤 4c：如果 flex 因子之和 < 1，则只分配
    // initialFree × sum，而不是全部剩余空间（部分 flex）。
    if (remaining > 0 && totalGrow > 0 && totalGrow < 1) {
      const scaled = initialFree * totalGrow;
      if (scaled < remaining) remaining = scaled;
    } else if (remaining < 0 && totalShrinkScaled > 0) {
      let totalShrink = 0;
      for (let i = 0; i < n; i++) {
        if (!frozen[i]) totalShrink += children[i]!.style.flexShrink;
      }
      if (totalShrink < 1) {
        const scaled = initialFree * totalShrink;
        if (scaled > remaining) remaining = scaled;
      }
    }
    // 为所有未冻结子节点计算目标值与违规值
    let totalViolation = 0;
    for (let i = 0; i < n; i++) {
      if (frozen[i]) continue;
      const c = children[i]!;
      let t = c._flexBasis;
      if (remaining > 0 && totalGrow > 0) {
        t += (remaining * c.style.flexGrow) / totalGrow;
      } else if (remaining < 0 && totalShrinkScaled > 0) {
        t += (remaining * (c.style.flexShrink * c._flexBasis)) / totalShrinkScaled;
      }
      unclamped[i] = t;
      // 弹性项的 CSS `min-height: auto`：已测量的叶节点（ink-text /
      // raw-ansi）在 COLUMN 主轴中不得收缩到低于其测量的
      // 内容高度。没有这个下限，受约束的列会压缩一个
      // 换行文本块低于其绘制的行数，并且后续
      // 兄弟节点会被布局在文本最后几行之内（重叠
      // 段落/表格）。行主轴保持可收缩（文本换行）。
      const contentFloor = !isMainRow && c.measureFunc !== null ? c._flexBasis : 0;
      const clamped = Math.max(
        contentFloor,
        Math.max(0, boundAxis(c.style, isMainRow, t, ownerW, ownerH)),
      );
      c._mainSize = clamped;
      totalViolation += clamped - t;
    }
    // 按规范 §9.7 步骤 5 冻结：若 totalViolation 为零则全部冻结；若
    // 为正则冻结最小约束违反者；若为负则冻结最大约束违反者。
    if (totalViolation === 0) break;
    let anyFrozen = false;
    for (let i = 0; i < n; i++) {
      if (frozen[i]) continue;
      const v = children[i]!._mainSize - unclamped[i]!;
      if ((totalViolation > 0 && v > 0) || (totalViolation < 0 && v < 0)) {
        frozen[i] = true;
        anyFrozen = true;
      }
    }
    if (!anyFrozen) break;
  }
}

function isStretchAlign(child: Node): boolean {
  const p = child.parent;
  if (!p) return false;
  const align = child.style.alignSelf === Align.Auto ? p.style.alignItems : child.style.alignSelf;
  return align === Align.Stretch;
}

function resolveChildAlign(parent: Node, child: Node): Align {
  return child.style.alignSelf === Align.Auto ? parent.style.alignItems : child.style.alignSelf;
}

// 按 CSS Flexbox §8.5 / yoga 的 YGBaseline 计算节点基线。叶子节点
// （无子节点）使用自身高度。容器递归进入第一个
// 第一行上的基线对齐子节点（若没有则为第一个流式子节点
// 按基线对齐），返回该子节点的基线 + 其顶部偏移。
function calculateBaseline(node: Node): number {
  let baselineChild: Node | null = null;
  for (const c of node.children) {
    if (c._lineIndex > 0) break;
    if (c.style.positionType === PositionType.Absolute) continue;
    if (c.style.display === Display.None) continue;
    if (resolveChildAlign(node, c) === Align.Baseline || c.isReferenceBaseline_) {
      baselineChild = c;
      break;
    }
    if (baselineChild === null) baselineChild = c;
  }
  if (baselineChild === null) return node.layout.height;
  return calculateBaseline(baselineChild) + baselineChild.layout.top;
}

// 容器仅对行方向使用基线布局，当任一
// align-items 为 baseline，或任何流式子节点具有 align-self: baseline。
function isBaselineLayout(node: Node, flowChildren: Node[]): boolean {
  if (!isRow(node.style.flexDirection)) return false;
  if (node.style.alignItems === Align.Baseline) return true;
  for (const c of flowChildren) {
    if (c.style.alignSelf === Align.Baseline) return true;
  }
  return false;
}

function childMarginForAxis(child: Node, axis: FlexDirection, ownerWidth: number): number {
  if (!child._hasMargin) return 0;
  const lead = resolveEdge(child.style.margin, leadingEdge(axis), ownerWidth);
  const trail = resolveEdge(child.style.margin, trailingEdge(axis), ownerWidth);
  return lead + trail;
}

function resolveGap(style: Style, gutter: Gutter, ownerSize: number): number {
  let v = style.gap[gutter]!;
  if (v.unit === Unit.Undefined) v = style.gap[Gutter.All]!;
  const r = resolveValue(v, ownerSize);
  return isDefined(r) ? Math.max(0, r) : 0;
}

function boundAxis(
  style: Style,
  isWidth: boolean,
  value: number,
  ownerWidth: number,
  ownerHeight: number,
): number {
  const minV = isWidth ? style.minWidth : style.minHeight;
  const maxV = isWidth ? style.maxWidth : style.maxHeight;
  const minU = minV.unit;
  const maxU = maxV.unit;
  // 快速路径：未设置 min/max 约束。根据 CPU 性能分析，这是
  // 压倒性常见的情况（1000 节点基准上约 32k 次调用/布局，
  // 几乎全部 min/max 为 undefined）——跳过 2× resolveValue + 2× isNaN
  // 总是空操作。Unit.Undefined = 0。
  if (minU === 0 && maxU === 0) return value;
  const owner = isWidth ? ownerWidth : ownerHeight;
  let v = value;
  // 内联的 resolveValue：Unit.Point=1，Unit.Percent=2。`m === m` 即 !isNaN。
  if (maxU === 1) {
    if (v > maxV.value) v = maxV.value;
  } else if (maxU === 2) {
    const m = (maxV.value * owner) / 100;
    if (m === m && v > m) v = m;
  }
  if (minU === 1) {
    if (v < minV.value) v = minV.value;
  } else if (minU === 2) {
    const m = (minV.value * owner) / 100;
    if (m === m && v < m) v = m;
  }
  return v;
}

function zeroLayoutRecursive(node: Node): void {
  for (const c of node.children) {
    c.layout.left = 0;
    c.layout.top = 0;
    c.layout.width = 0;
    c.layout.height = 0;
    // 使布局缓存失效——没有它，取消隐藏 → calculateLayout 会找到
    // 子节点干净（!isDirty_）且 _hasL 完好，恢复缓存
    // _lOutW/_lOutH，并在定位子节点前返回。孙节点
    // 保持在 (0,0,0,0) 且渲染为不可见。isDirty_=true 也会门控 _cN 和
    // 通过其 (sameGen || !isDirty_) 检查得到 _fbBasis——_cGen/_fbGen 冻结
    // 隐藏期间，因此取消隐藏时 sameGen 为 false。
    c.isDirty_ = true;
    c._hasL = false;
    c._hasM = false;
    zeroLayoutRecursive(c);
  }
}

function collectLayoutChildren(node: Node, flow: Node[], abs: Node[]): void {
  // 将节点的子节点划分为流式和绝对定位列表，展平
  // display:contents 子树，使其子节点作为直接
  // 此节点的子节点（按 CSS display:contents 规范——该盒被移除
  // 出布局树，但其子节点保留，提升到祖父）。
  for (const c of node.children) {
    const disp = c.style.display;
    if (disp === Display.None) {
      c.layout.left = 0;
      c.layout.top = 0;
      c.layout.width = 0;
      c.layout.height = 0;
      zeroLayoutRecursive(c);
    } else if (disp === Display.Contents) {
      c.layout.left = 0;
      c.layout.top = 0;
      c.layout.width = 0;
      c.layout.height = 0;
      // 递归——嵌套的 display:contents 会一路提升。contents
      // 节点自身的 margin/padding/position/dimensions 会被忽略。
      collectLayoutChildren(c, flow, abs);
    } else if (c.style.positionType === PositionType.Absolute) {
      abs.push(c);
    } else {
      flow.push(c);
    }
  }
}

function roundLayout(node: Node, scale: number, absLeft: number, absTop: number): void {
  if (scale === 0) return;
  const l = node.layout;
  const nodeLeft = l.left;
  const nodeTop = l.top;
  const nodeWidth = l.width;
  const nodeHeight = l.height;

  const absNodeLeft = absLeft + nodeLeft;
  const absNodeTop = absTop + nodeTop;

  // 上游 YGRoundValueToPixelGrid：文本节点（有 measureFunc）对其
  // 位置，使换行文本绝不会从超出其分配列的位置开始。宽度
  // 对小数使用 ceil 以避免裁剪最后一个字形。非文本节点
  // 使用标准 round。与 yoga 的 PixelGrid.cpp 一致——没有这一点，justify
  // center/space-evenly 位置与 WASM 相比差一，且 flex-shrink
  // 溢出会把兄弟节点放到错误的列。
  const isText = node.measureFunc !== null;
  l.left = roundValue(nodeLeft, scale, false, isText);
  l.top = roundValue(nodeTop, scale, false, isText);

  // 通过绝对边缘取整宽度/高度以避免累积漂移
  const absRight = absNodeLeft + nodeWidth;
  const absBottom = absNodeTop + nodeHeight;
  const hasFracW = !isWholeNumber(nodeWidth * scale);
  const hasFracH = !isWholeNumber(nodeHeight * scale);
  l.width =
    roundValue(absRight, scale, isText && hasFracW, isText && !hasFracW) -
    roundValue(absNodeLeft, scale, false, isText);
  l.height =
    roundValue(absBottom, scale, isText && hasFracH, isText && !hasFracH) -
    roundValue(absNodeTop, scale, false, isText);

  for (const c of node.children) {
    roundLayout(c, scale, absNodeLeft, absNodeTop);
  }
}

function isWholeNumber(v: number): boolean {
  const frac = v - Math.floor(v);
  return frac < 0.0001 || frac > 0.9999;
}

function roundValue(v: number, scale: number, forceCeil: boolean, forceFloor: boolean): number {
  let scaled = v * scale;
  let frac = scaled - Math.floor(scaled);
  if (frac < 0) frac += 1;
  // 浮点 epsilon 容差与上游 YGDoubleEqual (1e-4) 一致
  if (frac < 0.0001) {
    scaled = Math.floor(scaled);
  } else if (frac > 0.9999) {
    scaled = Math.ceil(scaled);
  } else if (forceCeil) {
    scaled = Math.ceil(scaled);
  } else if (forceFloor) {
    scaled = Math.floor(scaled);
  } else {
    // 按上游实现四舍五入（>= 0.5 向上）
    scaled = Math.floor(scaled) + (frac >= 0.4999 ? 1 : 0);
  }
  return scaled / scale;
}

// --
// 辅助函数

function parseDimension(v: number | string | undefined): Value {
  if (v === undefined) return UNDEFINED_VALUE;
  if (v === 'auto') return AUTO_VALUE;
  if (typeof v === 'number') {
    // WASM yoga 的 YGFloatIsUndefined 将 NaN 和 ±Infinity 视为未定义。
    // Ink 传入 height={Infinity}（例如 LogSelector 的 maxHeight 默认值）并且
    // 期望它表示“无约束”——将其存为字面 point 值
    // 使节点高度变为 Infinity 并破坏所有下游布局。
    return Number.isFinite(v) ? pointValue(v) : UNDEFINED_VALUE;
  }
  if (typeof v === 'string' && v.endsWith('%')) {
    return percentValue(parseFloat(v));
  }
  const n = parseFloat(v);
  return isNaN(n) ? UNDEFINED_VALUE : pointValue(n);
}

function physicalEdge(edge: Edge): number {
  switch (edge) {
    case Edge.Left:
    case Edge.Start:
      return EDGE_LEFT;
    case Edge.Top:
      return EDGE_TOP;
    case Edge.Right:
    case Edge.End:
      return EDGE_RIGHT;
    case Edge.Bottom:
      return EDGE_BOTTOM;
    default:
      return EDGE_LEFT;
  }
}

// --
// 匹配 yoga-layout/load 的模块 API

/**
 * yoga-layout/load 模块 API：Config 和 Node 的工厂函数。
 */
type Yoga = {
  Config: {
    create(): Config;
    destroy(config: Config): void;
  };
  Node: {
    create(config?: Config): Node;
    createDefault(): Node;
    createWithConfig(config: Config): Node;
    destroy(node: Node): void;
  };
};

/**
 * 由 loadYoga 和默认导出返回的共享模块实例。
 */
const YOGA_INSTANCE: Yoga = {
  Config: {
    create: createConfig,
    destroy() {},
  },
  Node: {
    create: (config?: Config) => new Node(config),
    createDefault: () => new Node(),
    createWithConfig: (config: Config) => new Node(config),
    destroy() {},
  },
};

export { YOGA_INSTANCE };
