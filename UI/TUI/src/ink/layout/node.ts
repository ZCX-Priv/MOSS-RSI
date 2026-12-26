// UI/TUI/src/ink/layout/node.ts
// --
// 布局引擎（Yoga）的适配器接口

/** 布局引擎样式 setter 接受的边名称。 */
export const LayoutEdge = {
  All: 'all',
  Horizontal: 'horizontal',
  Vertical: 'vertical',
  Left: 'left',
  Right: 'right',
  Top: 'top',
  Bottom: 'bottom',
  Start: 'start',
  End: 'end',
} as const;
/** `LayoutEdge` 值的联合。 */
export type LayoutEdge = (typeof LayoutEdge)[keyof typeof LayoutEdge];

/** 布局引擎 gap setter 接受的沟槽轴。 */
export const LayoutGutter = {
  All: 'all',
  Column: 'column',
  Row: 'row',
} as const;
/** `LayoutGutter` 值的联合。 */
export type LayoutGutter = (typeof LayoutGutter)[keyof typeof LayoutGutter];

/** 显示模式：flex 布局子节点，none 隐藏节点。 */
export const LayoutDisplay = {
  Flex: 'flex',
  None: 'none',
} as const;
/** `LayoutDisplay` 值的联合。 */
export type LayoutDisplay = (typeof LayoutDisplay)[keyof typeof LayoutDisplay];

/** flex 布局的主轴方向。 */
export const LayoutFlexDirection = {
  Row: 'row',
  RowReverse: 'row-reverse',
  Column: 'column',
  ColumnReverse: 'column-reverse',
} as const;
/** `LayoutFlexDirection` 值的联合。 */
export type LayoutFlexDirection = (typeof LayoutFlexDirection)[keyof typeof LayoutFlexDirection];

/** flex 项的交叉轴对齐值。 */
export const LayoutAlign = {
  Auto: 'auto',
  Stretch: 'stretch',
  FlexStart: 'flex-start',
  Center: 'center',
  FlexEnd: 'flex-end',
} as const;
/** `LayoutAlign` 值的联合。 */
export type LayoutAlign = (typeof LayoutAlign)[keyof typeof LayoutAlign];

/** flex 容器的主轴分布值。 */
export const LayoutJustify = {
  FlexStart: 'flex-start',
  Center: 'center',
  FlexEnd: 'flex-end',
  SpaceBetween: 'space-between',
  SpaceAround: 'space-around',
  SpaceEvenly: 'space-evenly',
} as const;
/** `LayoutJustify` 值的联合。 */
export type LayoutJustify = (typeof LayoutJustify)[keyof typeof LayoutJustify];

/** flex 行的换行模式。 */
export const LayoutWrap = {
  NoWrap: 'nowrap',
  Wrap: 'wrap',
  WrapReverse: 'wrap-reverse',
} as const;
/** `LayoutWrap` 值的联合。 */
export type LayoutWrap = (typeof LayoutWrap)[keyof typeof LayoutWrap];

/** 定位模式：relative 让节点保留在流中，absolute 将其移出。 */
export const LayoutPositionType = {
  Relative: 'relative',
  Absolute: 'absolute',
} as const;
/** `LayoutPositionType` 值的联合。 */
export type LayoutPositionType = (typeof LayoutPositionType)[keyof typeof LayoutPositionType];

/** 溢出模式：visible 允许子级扩展节点，hidden 和 scroll 则约束它。 */
export const LayoutOverflow = {
  Visible: 'visible',
  Hidden: 'hidden',
  Scroll: 'scroll',
} as const;
/** `LayoutOverflow` 值的联合。 */
export type LayoutOverflow = (typeof LayoutOverflow)[keyof typeof LayoutOverflow];

/** 在给定宽度及其测量模式下测量叶节点的内容尺寸。 */
export type LayoutMeasureFunc = (
  width: number,
  widthMode: LayoutMeasureMode,
) => { width: number; height: number };

/** 传递给测量函数的宽度约束。 */
export const LayoutMeasureMode = {
  Undefined: 'undefined',
  Exactly: 'exactly',
  AtMost: 'at-most',
} as const;
/** `LayoutMeasureMode` 值的联合。 */
export type LayoutMeasureMode = (typeof LayoutMeasureMode)[keyof typeof LayoutMeasureMode];

/**
 * 布局引擎（Yoga）的适配器接口：树操作、布局
 * 计算、计算几何读取、样式设置器和生命周期。
 */
export type LayoutNode = {
  // 树
  insertChild(child: LayoutNode, index: number): void;
  removeChild(child: LayoutNode): void;
  getChildCount(): number;
  getParent(): LayoutNode | null;

  // 布局计算
  calculateLayout(width?: number, height?: number): void;
  setMeasureFunc(fn: LayoutMeasureFunc): void;
  unsetMeasureFunc(): void;
  markDirty(): void;

  // 布局读取（布局后）
  getComputedLeft(): number;
  getComputedTop(): number;
  getComputedWidth(): number;
  /** 布局对其绘制框取整前文本的内容约束。 */
  getComputedMeasureWidth(): number;
  getComputedHeight(): number;
  getComputedBorder(edge: LayoutEdge): number;
  getComputedPadding(edge: LayoutEdge): number;

  // 样式设置器
  setWidth(value: number): void;
  setWidthPercent(value: number): void;
  setWidthAuto(): void;
  setHeight(value: number): void;
  setHeightPercent(value: number): void;
  setHeightAuto(): void;
  setMinWidth(value: number): void;
  setMinWidthPercent(value: number): void;
  setMinHeight(value: number): void;
  setMinHeightPercent(value: number): void;
  setMaxWidth(value: number): void;
  setMaxWidthPercent(value: number): void;
  setMaxHeight(value: number): void;
  setMaxHeightPercent(value: number): void;
  setFlexDirection(dir: LayoutFlexDirection): void;
  setFlexGrow(value: number): void;
  setFlexShrink(value: number): void;
  setFlexBasis(value: number): void;
  setFlexBasisPercent(value: number): void;
  setFlexWrap(wrap: LayoutWrap): void;
  setAlignItems(align: LayoutAlign): void;
  setAlignSelf(align: LayoutAlign): void;
  setJustifyContent(justify: LayoutJustify): void;
  setDisplay(display: LayoutDisplay): void;
  getDisplay(): LayoutDisplay;
  setPositionType(type: LayoutPositionType): void;
  setPosition(edge: LayoutEdge, value: number): void;
  setPositionPercent(edge: LayoutEdge, value: number): void;
  setOverflow(overflow: LayoutOverflow): void;
  setMargin(edge: LayoutEdge, value: number): void;
  setPadding(edge: LayoutEdge, value: number): void;
  setBorder(edge: LayoutEdge, value: number): void;
  setGap(gutter: LayoutGutter, value: number): void;

  // 生命周期
  free(): void;
  freeRecursive(): void;
};
