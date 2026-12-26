// UI/TUI/src/ink/layout/yoga.ts
import {
  Align,
  Direction,
  Display,
  Edge,
  FlexDirection,
  Gutter,
  Justify,
  MeasureMode,
  type Node as YogaNode,
  Overflow,
  PositionType,
  Wrap,
  YOGA_INSTANCE as Yoga,
} from '../../native-ts/yoga-layout';
import {
  type LayoutAlign,
  LayoutDisplay,
  type LayoutEdge,
  type LayoutFlexDirection,
  type LayoutGutter,
  type LayoutJustify,
  type LayoutMeasureFunc,
  LayoutMeasureMode,
  type LayoutNode,
  type LayoutOverflow,
  type LayoutPositionType,
  type LayoutWrap,
} from './node';

// --
// Edge/Gutter 映射

const EDGE_MAP: Record<LayoutEdge, Edge> = {
  all: Edge.All,
  horizontal: Edge.Horizontal,
  vertical: Edge.Vertical,
  left: Edge.Left,
  right: Edge.Right,
  top: Edge.Top,
  bottom: Edge.Bottom,
  start: Edge.Start,
  end: Edge.End,
};

const GUTTER_MAP: Record<LayoutGutter, Gutter> = {
  all: Gutter.All,
  column: Gutter.Column,
  row: Gutter.Row,
};

// --
// Yoga 适配器

/**
 * `LayoutNode` 的 Yoga 支撑实现。
 *
 * 包装一个 yoga-layout 节点，将布局枚举映射到对应的 Yoga 枚举，
 * 并跨适配器边界转换测量模式值。底层 Yoga 实例是同步的，
 * 在导入时即可用。
 */
class YogaLayoutNode implements LayoutNode {
  /** 此适配器包装的底层 Yoga 节点。 */
  readonly yoga: YogaNode;

  constructor(yoga: YogaNode) {
    this.yoga = yoga;
  }

  // 树

  insertChild(child: LayoutNode, index: number): void {
    this.yoga.insertChild((child as YogaLayoutNode).yoga, index);
  }

  removeChild(child: LayoutNode): void {
    this.yoga.removeChild((child as YogaLayoutNode).yoga);
  }

  getChildCount(): number {
    return this.yoga.getChildCount();
  }

  getParent(): LayoutNode | null {
    const p = this.yoga.getParent();
    return p ? new YogaLayoutNode(p) : null;
  }

  // 布局

  calculateLayout(width?: number, _height?: number): void {
    this.yoga.calculateLayout(width, undefined, Direction.LTR);
  }

  setMeasureFunc(fn: LayoutMeasureFunc): void {
    this.yoga.setMeasureFunc((w, wMode) => {
      const mode =
        wMode === MeasureMode.Exactly
          ? LayoutMeasureMode.Exactly
          : wMode === MeasureMode.AtMost
            ? LayoutMeasureMode.AtMost
            : LayoutMeasureMode.Undefined;
      return fn(w, mode);
    });
  }

  unsetMeasureFunc(): void {
    this.yoga.unsetMeasureFunc();
  }

  markDirty(): void {
    this.yoga.markDirty();
  }

  // 计算的布局

  getComputedLeft(): number {
    return this.yoga.getComputedLeft();
  }

  getComputedTop(): number {
    return this.yoga.getComputedTop();
  }

  getComputedWidth(): number {
    return this.yoga.getComputedWidth();
  }

  getComputedMeasureWidth(): number {
    return this.yoga.getComputedMeasureWidth();
  }

  getComputedHeight(): number {
    return this.yoga.getComputedHeight();
  }

  getComputedBorder(edge: LayoutEdge): number {
    return this.yoga.getComputedBorder(EDGE_MAP[edge]!);
  }

  getComputedPadding(edge: LayoutEdge): number {
    return this.yoga.getComputedPadding(EDGE_MAP[edge]!);
  }

  // 样式设置器

  setWidth(value: number): void {
    this.yoga.setWidth(value);
  }
  setWidthPercent(value: number): void {
    this.yoga.setWidthPercent(value);
  }
  setWidthAuto(): void {
    this.yoga.setWidthAuto();
  }
  setHeight(value: number): void {
    this.yoga.setHeight(value);
  }
  setHeightPercent(value: number): void {
    this.yoga.setHeightPercent(value);
  }
  setHeightAuto(): void {
    this.yoga.setHeightAuto();
  }
  setMinWidth(value: number): void {
    this.yoga.setMinWidth(value);
  }
  setMinWidthPercent(value: number): void {
    this.yoga.setMinWidthPercent(value);
  }
  setMinHeight(value: number): void {
    this.yoga.setMinHeight(value);
  }
  setMinHeightPercent(value: number): void {
    this.yoga.setMinHeightPercent(value);
  }
  setMaxWidth(value: number): void {
    this.yoga.setMaxWidth(value);
  }
  setMaxWidthPercent(value: number): void {
    this.yoga.setMaxWidthPercent(value);
  }
  setMaxHeight(value: number): void {
    this.yoga.setMaxHeight(value);
  }
  setMaxHeightPercent(value: number): void {
    this.yoga.setMaxHeightPercent(value);
  }

  setFlexDirection(dir: LayoutFlexDirection): void {
    const map: Record<LayoutFlexDirection, FlexDirection> = {
      row: FlexDirection.Row,
      'row-reverse': FlexDirection.RowReverse,
      column: FlexDirection.Column,
      'column-reverse': FlexDirection.ColumnReverse,
    };
    this.yoga.setFlexDirection(map[dir]!);
  }

  setFlexGrow(value: number): void {
    this.yoga.setFlexGrow(value);
  }
  setFlexShrink(value: number): void {
    this.yoga.setFlexShrink(value);
  }
  setFlexBasis(value: number): void {
    this.yoga.setFlexBasis(value);
  }
  setFlexBasisPercent(value: number): void {
    this.yoga.setFlexBasisPercent(value);
  }

  setFlexWrap(wrap: LayoutWrap): void {
    const map: Record<LayoutWrap, Wrap> = {
      nowrap: Wrap.NoWrap,
      wrap: Wrap.Wrap,
      'wrap-reverse': Wrap.WrapReverse,
    };
    this.yoga.setFlexWrap(map[wrap]!);
  }

  setAlignItems(align: LayoutAlign): void {
    const map: Record<LayoutAlign, Align> = {
      auto: Align.Auto,
      stretch: Align.Stretch,
      'flex-start': Align.FlexStart,
      center: Align.Center,
      'flex-end': Align.FlexEnd,
    };
    this.yoga.setAlignItems(map[align]!);
  }

  setAlignSelf(align: LayoutAlign): void {
    const map: Record<LayoutAlign, Align> = {
      auto: Align.Auto,
      stretch: Align.Stretch,
      'flex-start': Align.FlexStart,
      center: Align.Center,
      'flex-end': Align.FlexEnd,
    };
    this.yoga.setAlignSelf(map[align]!);
  }

  setJustifyContent(justify: LayoutJustify): void {
    const map: Record<LayoutJustify, Justify> = {
      'flex-start': Justify.FlexStart,
      center: Justify.Center,
      'flex-end': Justify.FlexEnd,
      'space-between': Justify.SpaceBetween,
      'space-around': Justify.SpaceAround,
      'space-evenly': Justify.SpaceEvenly,
    };
    this.yoga.setJustifyContent(map[justify]!);
  }

  setDisplay(display: LayoutDisplay): void {
    this.yoga.setDisplay(display === 'flex' ? Display.Flex : Display.None);
  }

  getDisplay(): LayoutDisplay {
    return this.yoga.getDisplay() === Display.None ? LayoutDisplay.None : LayoutDisplay.Flex;
  }

  setPositionType(type: LayoutPositionType): void {
    this.yoga.setPositionType(type === 'absolute' ? PositionType.Absolute : PositionType.Relative);
  }

  setPosition(edge: LayoutEdge, value: number): void {
    this.yoga.setPosition(EDGE_MAP[edge]!, value);
  }

  setPositionPercent(edge: LayoutEdge, value: number): void {
    this.yoga.setPositionPercent(EDGE_MAP[edge]!, value);
  }

  setOverflow(overflow: LayoutOverflow): void {
    const map: Record<LayoutOverflow, Overflow> = {
      visible: Overflow.Visible,
      hidden: Overflow.Hidden,
      scroll: Overflow.Scroll,
    };
    this.yoga.setOverflow(map[overflow]!);
  }

  setMargin(edge: LayoutEdge, value: number): void {
    this.yoga.setMargin(EDGE_MAP[edge]!, value);
  }
  setPadding(edge: LayoutEdge, value: number): void {
    this.yoga.setPadding(EDGE_MAP[edge]!, value);
  }
  setBorder(edge: LayoutEdge, value: number): void {
    this.yoga.setBorder(EDGE_MAP[edge]!, value);
  }
  setGap(gutter: LayoutGutter, value: number): void {
    this.yoga.setGap(GUTTER_MAP[gutter]!, value);
  }

  // 生命周期

  free(): void {
    this.yoga.free();
  }
  freeRecursive(): void {
    this.yoga.freeRecursive();
  }
}

// --
// 实例管理
//
// TS yoga-layout 移植是同步的——无 WASM 加载，无线性内存
// 增长，因此无需预加载/切换/重置机制。Yoga 实例是
// 只是导入时可用的普通 JS 对象。

/**
 * 创建一个由全新 Yoga 节点支持的新布局节点。
 * @returns 一个没有子节点、样式或测量函数的 `YogaLayoutNode`。
 */
export function createYogaLayoutNode(): LayoutNode {
  return new YogaLayoutNode(Yoga.Node.create());
}
