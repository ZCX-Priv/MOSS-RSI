// UI/TUI/src/native-ts/yoga-layout/enums.ts
/**
 * Yoga 枚举——移植自 yoga-layout/src/generated/YGEnums.ts
 * 按仓库约定保留为 `const` 对象（而非 TS enum）。
 * 值与上游完全一致，调用方无需改动。
 */

/**
 * align-items、align-self 和 align-content 的对齐值。
 */
export const Align = {
  Auto: 0,
  FlexStart: 1,
  Center: 2,
  FlexEnd: 3,
  Stretch: 4,
  Baseline: 5,
  SpaceBetween: 6,
  SpaceAround: 7,
  SpaceEvenly: 8,
} as const;
/** Align 值的联合类型。 */
export type Align = (typeof Align)[keyof typeof Align];

/**
 * 盒模型尺寸模式：border-box 或 content-box。
 */
export const BoxSizing = {
  BorderBox: 0,
  ContentBox: 1,
} as const;
/** BoxSizing 值的联合类型。 */
export type BoxSizing = (typeof BoxSizing)[keyof typeof BoxSizing];

/**
 * 尺寸轴：宽度或高度。
 */
export const Dimension = {
  Width: 0,
  Height: 1,
} as const;
/** Dimension 值的联合类型。 */
export type Dimension = (typeof Dimension)[keyof typeof Dimension];

/**
 * 文本方向：inherit、LTR 或 RTL。
 */
export const Direction = {
  Inherit: 0,
  LTR: 1,
  RTL: 2,
} as const;
/** Direction 值的联合类型。 */
export type Direction = (typeof Direction)[keyof typeof Direction];

/**
 * 显示模式：flex、none 或 contents。
 */
export const Display = {
  Flex: 0,
  None: 1,
  Contents: 2,
} as const;
/** Display 值的联合类型。 */
export type Display = (typeof Display)[keyof typeof Display];

/**
 * 用于逐边样式属性的边和边组。
 */
export const Edge = {
  Left: 0,
  Top: 1,
  Right: 2,
  Bottom: 3,
  Start: 4,
  End: 5,
  Horizontal: 6,
  Vertical: 7,
  All: 8,
} as const;
/** Edge 值的联合类型。 */
export type Edge = (typeof Edge)[keyof typeof Edge];

/**
 * 已知 yoga 规范偏差的勘误标志位掩码。
 */
export const Errata = {
  None: 0,
  StretchFlexBasis: 1,
  AbsolutePositionWithoutInsetsExcludesPadding: 2,
  AbsolutePercentAgainstInnerSize: 4,
  All: 2147483647,
  Classic: 2147483646,
} as const;
/** Errata 值的联合类型。 */
export type Errata = (typeof Errata)[keyof typeof Errata];

/**
 * 实验性功能标志。
 */
export const ExperimentalFeature = {
  WebFlexBasis: 0,
} as const;
/** ExperimentalFeature 值的联合类型。 */
export type ExperimentalFeature = (typeof ExperimentalFeature)[keyof typeof ExperimentalFeature];

/**
 * Flex 容器主轴方向。
 */
export const FlexDirection = {
  Column: 0,
  ColumnReverse: 1,
  Row: 2,
  RowReverse: 3,
} as const;
/** FlexDirection 值的联合类型。 */
export type FlexDirection = (typeof FlexDirection)[keyof typeof FlexDirection];

/**
 * gap 属性的沟槽轴：column、row 或 all。
 */
export const Gutter = {
  Column: 0,
  Row: 1,
  All: 2,
} as const;
/** Gutter 值的联合类型。 */
export type Gutter = (typeof Gutter)[keyof typeof Gutter];

/**
 * 沿主轴分配空闲空间的 justify-content 值。
 */
export const Justify = {
  FlexStart: 0,
  Center: 1,
  FlexEnd: 2,
  SpaceBetween: 3,
  SpaceAround: 4,
  SpaceEvenly: 5,
} as const;
/** Justify 值的联合类型。 */
export type Justify = (typeof Justify)[keyof typeof Justify];

/**
 * 传入布局的可用尺寸的测量模式：undefined、精确、
 * 或至多。
 */
export const MeasureMode = {
  Undefined: 0,
  Exactly: 1,
  AtMost: 2,
} as const;
/** MeasureMode 值的联合类型。 */
export type MeasureMode = (typeof MeasureMode)[keyof typeof MeasureMode];

/**
 * 溢出行为：visible、hidden 或 scroll。
 */
export const Overflow = {
  Visible: 0,
  Hidden: 1,
  Scroll: 2,
} as const;
/** Overflow 值的联合类型。 */
export type Overflow = (typeof Overflow)[keyof typeof Overflow];

/**
 * 定位模式：static、relative 或 absolute。
 */
export const PositionType = {
  Static: 0,
  Relative: 1,
  Absolute: 2,
} as const;
/** PositionType 值的联合类型。 */
export type PositionType = (typeof PositionType)[keyof typeof PositionType];

/**
 * 尺寸值单位：undefined、point、percent 或 auto。
 */
export const Unit = {
  Undefined: 0,
  Point: 1,
  Percent: 2,
  Auto: 3,
} as const;
/** Unit 值的联合类型。 */
export type Unit = (typeof Unit)[keyof typeof Unit];

/**
 * Flex 换行行为：no-wrap、wrap 或 wrap-reverse。
 */
export const Wrap = {
  NoWrap: 0,
  Wrap: 1,
  WrapReverse: 2,
} as const;
/** Wrap 值的联合类型。 */
export type Wrap = (typeof Wrap)[keyof typeof Wrap];
