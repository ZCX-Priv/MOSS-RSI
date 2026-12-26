// UI/TUI/src/ink/styles.ts
import {
  LayoutAlign,
  LayoutDisplay,
  LayoutEdge,
  LayoutFlexDirection,
  LayoutGutter,
  LayoutJustify,
  type LayoutNode,
  LayoutOverflow,
  LayoutPositionType,
  LayoutWrap,
} from './layout/node';
import type { BorderStyle, BorderTextOptions } from './render-border';

/** rgb(r,g,b) 颜色字符串的模板字面量类型。 */
type RGBColor = `rgb(${number},${number},${number})`;
/** 十六进制颜色字符串（如 `#ff8800`）的模板字面量类型。 */
type HexColor = `#${string}`;
/** 用于 `ansi256(174)` 这类 256 色字符串的模板字面量类型。 */
type Ansi256Color = `ansi256(${number})`;
/** 命名 ANSI 颜色字符串，可选亮色变体。 */
type AnsiColor =
  | 'ansi:black'
  | 'ansi:red'
  | 'ansi:green'
  | 'ansi:yellow'
  | 'ansi:blue'
  | 'ansi:magenta'
  | 'ansi:cyan'
  | 'ansi:white'
  | 'ansi:blackBright'
  | 'ansi:redBright'
  | 'ansi:greenBright'
  | 'ansi:yellowBright'
  | 'ansi:blueBright'
  | 'ansi:magentaBright'
  | 'ansi:cyanBright'
  | 'ansi:whiteBright';

/** 原始颜色值 —— 不是主题键 */
export type Color = RGBColor | HexColor | Ansi256Color | AnsiColor;

/**
 * 结构化文本样式属性。
 * 用于在不依赖 ANSI 字符串变换的情况下设置文本样式。
 * 颜色为原始值 - 主题解析在组件层完成。
 */
export type TextStyles = {
  readonly color?: Color;
  readonly backgroundColor?: Color;
  readonly dim?: boolean;
  readonly bold?: boolean;
  readonly italic?: boolean;
  readonly underline?: boolean;
  readonly strikethrough?: boolean;
  readonly inverse?: boolean;
};

/**
 * 应用于元素的布局和文本样式：文本换行、定位、
 * 外边距、内边距、flex 属性、尺寸、边框、间距和溢出。
 * 所有属性均可选；未设置的保持默认值。
 */
export type Styles = {
  readonly textWrap?:
    | 'wrap'
    | 'wrap-trim'
    | 'end'
    | 'middle'
    | 'truncate-end'
    | 'truncate'
    | 'truncate-middle'
    | 'truncate-start';

  readonly position?: 'absolute' | 'relative';
  readonly top?: number | `${number}%`;
  readonly bottom?: number | `${number}%`;
  readonly left?: number | `${number}%`;
  readonly right?: number | `${number}%`;

  /**
   * 元素各列之间的间隙大小。
   */
  readonly columnGap?: number;

  /**
   * 元素各行之间的间隙大小。
   */
  readonly rowGap?: number;

  /**
   * 元素列与行之间间隙的大小。`columnGap` 和 `rowGap` 的简写。
   */
  readonly gap?: number;

  /**
   * 四边外边距。等同于设置 `marginTop`、`marginBottom`、`marginLeft` 和 `marginRight`。
   */
  readonly margin?: number;

  /**
   * 水平外边距。等同于设置 `marginLeft` 和 `marginRight`。
   */
  readonly marginX?: number;

  /**
   * 垂直外边距。等同于设置 `marginTop` 和 `marginBottom`。
   */
  readonly marginY?: number;

  /**
   * 顶部外边距。
   */
  readonly marginTop?: number;

  /**
   * 底部外边距。
   */
  readonly marginBottom?: number;

  /**
   * 左侧外边距。
   */
  readonly marginLeft?: number;

  /**
   * 右侧外边距。
   */
  readonly marginRight?: number;

  /**
   * 四边内边距。等同于设置 `paddingTop`、`paddingBottom`、`paddingLeft` 和 `paddingRight`。
   */
  readonly padding?: number;

  /**
   * 水平内边距。等同于设置 `paddingLeft` 和 `paddingRight`。
   */
  readonly paddingX?: number;

  /**
   * 垂直内边距。等同于设置 `paddingTop` 和 `paddingBottom`。
   */
  readonly paddingY?: number;

  /**
   * 顶部内边距。
   */
  readonly paddingTop?: number;

  /**
   * 底部内边距。
   */
  readonly paddingBottom?: number;

  /**
   * 左侧内边距。
   */
  readonly paddingLeft?: number;

  /**
   * 右侧内边距。
   */
  readonly paddingRight?: number;

  /**
   * 此属性定义 flex 项在需要时增长的能力。
   * 参见 [flex-grow](https://css-tricks.com/almanac/properties/f/flex-grow/)。
   */
  readonly flexGrow?: number;

  /**
   * 它指定“flex 收缩因子”，决定当行上空间不足时，flex 项目相对于 flex 容器中其余 flex 项目收缩的程度。
   * 见 [flex-shrink](https://css-tricks.com/almanac/properties/f/flex-shrink/)。
   */
  readonly flexShrink?: number;

  /**
   * 它确立主轴，从而定义 flex 项目在 flex 容器中的放置方向。
   * 参见 [flex-direction](https://css-tricks.com/almanac/properties/f/flex-direction/)。
   */
  readonly flexDirection?: 'row' | 'column' | 'row-reverse' | 'column-reverse';

  /**
   * 指定 flex 项目的初始大小，在根据 flex 因子分配任何可用空间之前。
   * 参见 [flex-basis](https://css-tricks.com/almanac/properties/f/flex-basis/)。
   */
  readonly flexBasis?: number | string;

  /**
   * 定义 flex 项目是强制单行还是可以流式排列到多行。若设为多行，它还定义交叉轴，从而决定新行的堆叠方向。
   * 见 [flex-wrap](https://css-tricks.com/almanac/properties/f/flex-wrap/)。
   */
  readonly flexWrap?: 'nowrap' | 'wrap' | 'wrap-reverse';

  /**
   * align-items 属性定义项目沿交叉轴（垂直于主轴）排列的默认行为。
   * 参见 [align-items](https://css-tricks.com/almanac/properties/a/align-items/)。
   */
  readonly alignItems?: 'flex-start' | 'center' | 'flex-end' | 'stretch';

  /**
   * 可覆盖特定 flex 项的 align-items 值。
   * 参见 [align-self](https://css-tricks.com/almanac/properties/a/align-self/)。
   */
  readonly alignSelf?: 'flex-start' | 'center' | 'flex-end' | 'auto';

  /**
   * 定义沿主轴的对齐方式。
   * 参见 [justify-content](https://css-tricks.com/almanac/properties/j/justify-content/)。
   */
  readonly justifyContent?:
    'flex-start' | 'flex-end' | 'space-between' | 'space-around' | 'space-evenly' | 'center';

  /**
   * 元素的宽度，以空格数计。
   * 也可以设置为百分比，将基于父元素的宽度计算宽度。
   */
  readonly width?: number | string;

  /**
   * 元素的高度，以行数计。
   * 也可以设置为百分比，将基于父元素的高度计算高度。
   */
  readonly height?: number | string;

  /**
   * 设置元素的最小宽度。
   */
  readonly minWidth?: number | string;

  /**
   * 设置元素的最小高度。
   */
  readonly minHeight?: number | string;

  /**
   * 设置元素的最大宽度。
   */
  readonly maxWidth?: number | string;

  /**
   * 设置元素的最大高度。
   */
  readonly maxHeight?: number | string;

  /**
   * 将此属性设为 `none` 以隐藏该元素。
   */
  readonly display?: 'flex' | 'none';

  /**
   * 添加指定样式的边框。
   * 如果 `borderStyle` 为 `undefined`（默认如此），则不会添加边框。
   */
  readonly borderStyle?: BorderStyle;

  /**
   * 决定顶部边框是否可见。
   *
   * @default true
   */
  readonly borderTop?: boolean;

  /**
   * 确定底部边框是否可见。
   *
   * @default true
   */
  readonly borderBottom?: boolean;

  /**
   * 确定左侧边框是否可见。
   *
   * @default true
   */
  readonly borderLeft?: boolean;

  /**
   * 确定右侧边框是否可见。
   *
   * @default true
   */
  readonly borderRight?: boolean;

  /**
   * 更改边框颜色。
   * 设置 `borderTopColor`、`borderRightColor`、`borderBottomColor` 和 `borderLeftColor` 的简写。
   */
  readonly borderColor?: Color;

  /**
   * 更改顶部边框颜色。
   * 接受原始颜色值（rgb、hex、ansi）。
   */
  readonly borderTopColor?: Color;

  /**
   * 更改底部边框颜色。
   * 接受原始颜色值（rgb、hex、ansi）。
   */
  readonly borderBottomColor?: Color;

  /**
   * 更改左侧边框颜色。
   * 接受原始颜色值（rgb、hex、ansi）。
   */
  readonly borderLeftColor?: Color;

  /**
   * 更改右侧边框颜色。
   * 接受原始颜色值（rgb、hex、ansi）。
   */
  readonly borderRightColor?: Color;

  /**
   * 调暗边框颜色。
   * 用于设置 `borderTopDimColor`、`borderBottomDimColor`、`borderLeftDimColor` 和 `borderRightDimColor` 的简写。
   *
   * @default false
   */
  readonly borderDimColor?: boolean;

  /**
   * 调暗顶部边框颜色。
   *
   * @default false
   */
  readonly borderTopDimColor?: boolean;

  /**
   * 使底部边框颜色变暗。
   *
   * @default false
   */
  readonly borderBottomDimColor?: boolean;

  /**
   * 调暗左边框颜色。
   *
   * @default false
   */
  readonly borderLeftDimColor?: boolean;

  /**
   * 调暗右边框颜色。
   *
   * @default false
   */
  readonly borderRightDimColor?: boolean;

  /**
   * 在边框内添加文本。仅适用于顶部或底部边框。
   */
  readonly borderText?: BorderTextOptions;

  /**
   * 盒子的背景色。用背景色的空格填充内部，
   * 并由子文本节点继承为其默认背景。
   */
  readonly backgroundColor?: Color;

  /**
   * 在渲染子元素之前，用空格填充盒子的内部（包括内边距），
   * 使背后的内容不会透出。类似
   * `backgroundColor`，但不输出任何 SGR —— 使用终端的
   * 默认背景色。适用于绝对定位的覆盖层，
   * 否则 Box 的内边距/间隙会是透明的。
   */
  readonly opaque?: boolean;

  /**
   * 仅当有终端图片放置位于此盒子矩形之后时才绘制的背景：
   * 负 z 的 Kitty graphics 会透过终端默认单元格显示出来，
   * 真实表面是在不产生图形协议抖动的情况下覆盖它们的唯一方式。
   * 当后面没有图片时，盒子保持终端透明——不像永久的
   * backgroundColor，会把每个浮层变成可见的整宽块。当遮挡
   * 触发时，该颜色的行为与 backgroundColor 完全一致
   * （内部填充 + 子文本继承 + 背景变化时拒绝 blit）。
   * 设置了 backgroundColor 时忽略。
   */
  readonly occlusionColor?: Color;

  /**
   * 在此盒子绘制前，对已绘制在其下的单元加阴影：模态层的背景。
   * `'dim'` 给矩形下每个字形添加终端的 faint 属性，使对话保持可读
   * 但在稍后绘制的卡片之后后退。用于覆盖模态悬浮区域的绝对定位透明点击捕获器；
   * 模态本身是更晚的兄弟节点，不加阴影。跨帧和干净子树 blit 均幂等。
   */
  readonly backdrop?: 'dim';

  /**
   * 元素两个方向上溢出的行为。
   * 'scroll' 约束容器尺寸（子元素不会撑大它），并在渲染时启用基于
   * scrollTop 的虚拟滚动。
   *
   * @default 'visible'
   */
  readonly overflow?: 'visible' | 'hidden' | 'scroll';

  /**
   * 元素水平方向溢出的行为。
   *
   * @default 'visible'
   */
  readonly overflowX?: 'visible' | 'hidden' | 'scroll';

  /**
   * 元素垂直方向溢出的行为。
   *
   * @default 'visible'
   */
  readonly overflowY?: 'visible' | 'hidden' | 'scroll';

  /**
   * 在全屏模式下将此盒子的单元格排除在文本选择之外。
   * 该区域内的单元格会被选区高亮和复制文本同时跳过——
   * 适合围起 gutter（行号、diff 符号），使
   * 在 diff 上点击拖拽得到干净的可复制代码。
   * 仅影响备用屏幕的文本选择；其他情况下无操作。
   *
   * `'from-left-edge'` 将排除范围从第 0 列扩展到盒子所占
   * 每一行的右边缘——这覆盖了任何上游缩进
   * （工具消息前缀、树形线），使多行拖拽
   * 不会夹带中间行的前导空白。
   */
  readonly noSelect?: boolean | 'from-left-edge';
  /** 窗格的稳定复制归属；元数据为每个可见行一个 span。 */
  readonly selectionPane?: string;
  /** 包裹滚动视口的窗格在内容移动时保持其几何参数。 */
  readonly selectionPaneViewport?: boolean;

  /**
   * 这个单行盒子延续上一行的行：它们之间的换行是折行，不是换行符，
   * 因此全屏复制会连接两行（与换行的 <Text> 一样）。值是从此盒子左边缘起算的
   * 上一行宽度（列数）——即上一行内容结束的位置。用于在 <Text> 之外布局的行
   * （带内联图像的段落）；仅用于选择，不影响绘制。负宽度标记省略的分隔空格，
   * 复制时必须恢复。
   */
  readonly softWrapContinuation?: number;

  /**
   * 文本叶子的绘制时装饰：标题行、逐行前缀，或换行延续上的悬挂缩进，
   * 作为文本的一部分绘制而非作为额外 Yoga 节点。装饰列进入 Screen.noSelect，
   * 带前缀的行保留其 softWrap 标志，因此选择和复制无需新东西。
   * 纯文本为 undefined，走通常的绘制路径。仅支持换行模式：
   * 在截断模式下装饰文本不会被截断。
   */
  readonly decoration?: TextDecoration;
};

/**
 * 单个文本叶子的绘制期装饰。见 Styles.decoration。
 * 生产者在其未变化时必须复用一个对象：测量与
 * 绘制缓存按引用比较它。
 */
export type TextDecoration = {
  /**
   * 绘制在第一行上方的一行（代码框的顶边）。
   * 整行不参与选择。比节点更宽的 header 会被
   * 裁剪到节点宽度。
   */
  readonly header?: string;

  /**
   * 在 `header` 之后重复填充到节点绘制宽度的单单元格单元
   * （宽代码框的分隔符）。由绘制阶段补齐，因为只有
   * 布局知道最终宽度。
   */
  readonly headerFill?: string;

  /**
   * 每行之前绘制的前缀（代码框架的竖栏与内边距）。
   * `width` 是其显示宽度；换行预算会相应缩减。前
   * `noSelect` 列排除在选区之外。软换行
   * 行可通过 `continuationNoSelect` 排除不同的宽度。
   */
  readonly prefix?: {
    readonly text: string;
    readonly width: number;
    readonly noSelect?: number;
    /** 默认为 noSelect；排除续行上注入的填充。 */
    readonly continuationNoSelect?: number;
  };

  /**
   * 将源行的折行续行悬挂在该行的前导结构之下：
   * 引用竖线重复，列表标记、复选框和缩进
   * 变为空格。硬行不受影响。注入的列
   * 排除在选区之外，因此复制结果与未折行时一致。
   */
  readonly hang?: boolean;
};

const applyPositionStyles = (node: LayoutNode, style: Styles): void => {
  if ('position' in style) {
    node.setPositionType(
      style.position === 'absolute' ? LayoutPositionType.Absolute : LayoutPositionType.Relative,
    );
  }
  if ('top' in style) applyPositionEdge(node, 'top', style.top);
  if ('bottom' in style) applyPositionEdge(node, 'bottom', style.bottom);
  if ('left' in style) applyPositionEdge(node, 'left', style.left);
  if ('right' in style) applyPositionEdge(node, 'right', style.right);
};

function applyPositionEdge(
  node: LayoutNode,
  edge: 'top' | 'bottom' | 'left' | 'right',
  v: number | `${number}%` | undefined,
): void {
  if (typeof v === 'string') {
    node.setPositionPercent(edge, Number.parseInt(v, 10));
  } else if (typeof v === 'number') {
    node.setPosition(edge, v);
  } else {
    node.setPosition(edge, Number.NaN);
  }
}

const applyOverflowStyles = (node: LayoutNode, style: Styles): void => {
  // Yoga 的 Overflow 控制子节点是否扩展容器。
  // 'hidden' 和 'scroll' 都会阻止扩展；'scroll' 额外
  // 表明渲染器应应用 scrollTop 平移。
  // overflowX/Y 是渲染期关注点；布局时我们使用并集。
  const y = style.overflowY ?? style.overflow;
  const x = style.overflowX ?? style.overflow;
  if (y === 'scroll' || x === 'scroll') {
    node.setOverflow(LayoutOverflow.Scroll);
  } else if (y === 'hidden' || x === 'hidden') {
    node.setOverflow(LayoutOverflow.Hidden);
  } else if ('overflow' in style || 'overflowX' in style || 'overflowY' in style) {
    node.setOverflow(LayoutOverflow.Visible);
  }
};

const applyMarginStyles = (node: LayoutNode, style: Styles): void => {
  if ('margin' in style) {
    node.setMargin(LayoutEdge.All, style.margin ?? 0);
  }

  if ('marginX' in style) {
    node.setMargin(LayoutEdge.Horizontal, style.marginX ?? 0);
  }

  if ('marginY' in style) {
    node.setMargin(LayoutEdge.Vertical, style.marginY ?? 0);
  }

  if ('marginLeft' in style) {
    node.setMargin(LayoutEdge.Start, style.marginLeft || 0);
  }

  if ('marginRight' in style) {
    node.setMargin(LayoutEdge.End, style.marginRight || 0);
  }

  if ('marginTop' in style) {
    node.setMargin(LayoutEdge.Top, style.marginTop || 0);
  }

  if ('marginBottom' in style) {
    node.setMargin(LayoutEdge.Bottom, style.marginBottom || 0);
  }
};

const applyPaddingStyles = (node: LayoutNode, style: Styles): void => {
  if ('padding' in style) {
    node.setPadding(LayoutEdge.All, style.padding ?? 0);
  }

  if ('paddingX' in style) {
    node.setPadding(LayoutEdge.Horizontal, style.paddingX ?? 0);
  }

  if ('paddingY' in style) {
    node.setPadding(LayoutEdge.Vertical, style.paddingY ?? 0);
  }

  if ('paddingLeft' in style) {
    node.setPadding(LayoutEdge.Left, style.paddingLeft || 0);
  }

  if ('paddingRight' in style) {
    node.setPadding(LayoutEdge.Right, style.paddingRight || 0);
  }

  if ('paddingTop' in style) {
    node.setPadding(LayoutEdge.Top, style.paddingTop || 0);
  }

  if ('paddingBottom' in style) {
    node.setPadding(LayoutEdge.Bottom, style.paddingBottom || 0);
  }
};

const applyFlexStyles = (node: LayoutNode, style: Styles): void => {
  if ('flexGrow' in style) {
    node.setFlexGrow(style.flexGrow ?? 0);
  }

  if ('flexShrink' in style) {
    node.setFlexShrink(typeof style.flexShrink === 'number' ? style.flexShrink : 1);
  }

  if ('flexWrap' in style) {
    if (style.flexWrap === 'nowrap') {
      node.setFlexWrap(LayoutWrap.NoWrap);
    }

    if (style.flexWrap === 'wrap') {
      node.setFlexWrap(LayoutWrap.Wrap);
    }

    if (style.flexWrap === 'wrap-reverse') {
      node.setFlexWrap(LayoutWrap.WrapReverse);
    }
  }

  if ('flexDirection' in style) {
    if (style.flexDirection === 'row') {
      node.setFlexDirection(LayoutFlexDirection.Row);
    }

    if (style.flexDirection === 'row-reverse') {
      node.setFlexDirection(LayoutFlexDirection.RowReverse);
    }

    if (style.flexDirection === 'column') {
      node.setFlexDirection(LayoutFlexDirection.Column);
    }

    if (style.flexDirection === 'column-reverse') {
      node.setFlexDirection(LayoutFlexDirection.ColumnReverse);
    }
  }

  if ('flexBasis' in style) {
    if (typeof style.flexBasis === 'number') {
      node.setFlexBasis(style.flexBasis);
    } else if (typeof style.flexBasis === 'string') {
      node.setFlexBasisPercent(Number.parseInt(style.flexBasis, 10));
    } else {
      node.setFlexBasis(Number.NaN);
    }
  }

  if ('alignItems' in style) {
    if (style.alignItems === 'stretch' || !style.alignItems) {
      node.setAlignItems(LayoutAlign.Stretch);
    }

    if (style.alignItems === 'flex-start') {
      node.setAlignItems(LayoutAlign.FlexStart);
    }

    if (style.alignItems === 'center') {
      node.setAlignItems(LayoutAlign.Center);
    }

    if (style.alignItems === 'flex-end') {
      node.setAlignItems(LayoutAlign.FlexEnd);
    }
  }

  if ('alignSelf' in style) {
    if (style.alignSelf === 'auto' || !style.alignSelf) {
      node.setAlignSelf(LayoutAlign.Auto);
    }

    if (style.alignSelf === 'flex-start') {
      node.setAlignSelf(LayoutAlign.FlexStart);
    }

    if (style.alignSelf === 'center') {
      node.setAlignSelf(LayoutAlign.Center);
    }

    if (style.alignSelf === 'flex-end') {
      node.setAlignSelf(LayoutAlign.FlexEnd);
    }
  }

  if ('justifyContent' in style) {
    if (style.justifyContent === 'flex-start' || !style.justifyContent) {
      node.setJustifyContent(LayoutJustify.FlexStart);
    }

    if (style.justifyContent === 'center') {
      node.setJustifyContent(LayoutJustify.Center);
    }

    if (style.justifyContent === 'flex-end') {
      node.setJustifyContent(LayoutJustify.FlexEnd);
    }

    if (style.justifyContent === 'space-between') {
      node.setJustifyContent(LayoutJustify.SpaceBetween);
    }

    if (style.justifyContent === 'space-around') {
      node.setJustifyContent(LayoutJustify.SpaceAround);
    }

    if (style.justifyContent === 'space-evenly') {
      node.setJustifyContent(LayoutJustify.SpaceEvenly);
    }
  }
};

const applyDimensionStyles = (node: LayoutNode, style: Styles): void => {
  if ('width' in style) {
    if (typeof style.width === 'number') {
      node.setWidth(style.width);
    } else if (typeof style.width === 'string') {
      node.setWidthPercent(Number.parseInt(style.width, 10));
    } else {
      node.setWidthAuto();
    }
  }

  if ('height' in style) {
    if (typeof style.height === 'number') {
      node.setHeight(style.height);
    } else if (typeof style.height === 'string') {
      node.setHeightPercent(Number.parseInt(style.height, 10));
    } else {
      node.setHeightAuto();
    }
  }

  if ('minWidth' in style) {
    if (typeof style.minWidth === 'string') {
      node.setMinWidthPercent(Number.parseInt(style.minWidth, 10));
    } else {
      node.setMinWidth(style.minWidth ?? 0);
    }
  }

  if ('minHeight' in style) {
    if (typeof style.minHeight === 'string') {
      node.setMinHeightPercent(Number.parseInt(style.minHeight, 10));
    } else {
      node.setMinHeight(style.minHeight ?? 0);
    }
  }

  if ('maxWidth' in style) {
    if (typeof style.maxWidth === 'string') {
      node.setMaxWidthPercent(Number.parseInt(style.maxWidth, 10));
    } else {
      node.setMaxWidth(style.maxWidth ?? 0);
    }
  }

  if ('maxHeight' in style) {
    if (typeof style.maxHeight === 'string') {
      node.setMaxHeightPercent(Number.parseInt(style.maxHeight, 10));
    } else {
      node.setMaxHeight(style.maxHeight ?? 0);
    }
  }
};

const applyDisplayStyles = (node: LayoutNode, style: Styles): void => {
  if ('display' in style) {
    node.setDisplay(style.display === 'flex' ? LayoutDisplay.Flex : LayoutDisplay.None);
  }
};

const applyBorderStyles = (node: LayoutNode, style: Styles, resolvedStyle?: Styles): void => {
  // resolvedStyle 是完整的当前样式（已设置在 DOM 节点上）。
  // style 可能是仅含变化属性的差异。对于边框侧属性，
  // 我们需要解析后的值，因为 diff 中的 `borderStyle` 可能不包含
  // 未变化的边框边值（例如 borderTop 保持 false 但不在 diff 中）。
  const resolved = resolvedStyle ?? style;

  if ('borderStyle' in style) {
    const borderWidth = style.borderStyle ? 1 : 0;

    node.setBorder(LayoutEdge.Top, resolved.borderTop !== false ? borderWidth : 0);
    node.setBorder(LayoutEdge.Bottom, resolved.borderBottom !== false ? borderWidth : 0);
    node.setBorder(LayoutEdge.Left, resolved.borderLeft !== false ? borderWidth : 0);
    node.setBorder(LayoutEdge.Right, resolved.borderRight !== false ? borderWidth : 0);
  } else {
    // 处理单个边框属性的变化（当只有 borderX 变化而没有 borderStyle 时）。
    // 跳过 undefined 值——它们表示该 prop 被移除或从未设置，
    // 而不是说应启用边框。
    if ('borderTop' in style && style.borderTop !== undefined) {
      node.setBorder(LayoutEdge.Top, style.borderTop === false ? 0 : 1);
    }
    if ('borderBottom' in style && style.borderBottom !== undefined) {
      node.setBorder(LayoutEdge.Bottom, style.borderBottom === false ? 0 : 1);
    }
    if ('borderLeft' in style && style.borderLeft !== undefined) {
      node.setBorder(LayoutEdge.Left, style.borderLeft === false ? 0 : 1);
    }
    if ('borderRight' in style && style.borderRight !== undefined) {
      node.setBorder(LayoutEdge.Right, style.borderRight === false ? 0 : 1);
    }
  }
};

const applyGapStyles = (node: LayoutNode, style: Styles): void => {
  if ('gap' in style) {
    node.setGap(LayoutGutter.All, style.gap ?? 0);
  }

  if ('columnGap' in style) {
    node.setGap(LayoutGutter.Column, style.columnGap ?? 0);
  }

  if ('rowGap' in style) {
    node.setGap(LayoutGutter.Row, style.rowGap ?? 0);
  }
};

/**
 * 将样式差异应用到布局节点，将每个属性组委托给其
 * Yoga 设置器。节点的样式必须已在其他地方应用；`style`
 * 可以是一个仅包含已更改属性的差异。
 * @param node - 要设置样式的布局节点。
 * @param style - 要应用的样式；默认为空对象。
 * @param resolvedStyle - 节点当前的完整样式，用于解析边框各边的值。
 */
const styles = (node: LayoutNode, style: Styles = {}, resolvedStyle?: Styles): void => {
  applyPositionStyles(node, style);
  applyOverflowStyles(node, style);
  applyMarginStyles(node, style);
  applyPaddingStyles(node, style);
  applyFlexStyles(node, style);
  applyDimensionStyles(node, style);
  applyDisplayStyles(node, style);
  applyBorderStyles(node, style, resolvedStyle);
  applyGapStyles(node, style);
};

export { styles };
