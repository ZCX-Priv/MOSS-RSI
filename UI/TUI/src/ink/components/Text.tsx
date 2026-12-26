// UI/TUI/src/ink/components/Text.tsx
import type { ReactNode, Ref } from 'react';
import React from 'react';

import type { DOMElement } from '../dom';
import type { Color, Styles, TextStyles } from '../styles';
type BaseProps = {
  /**
   * 更改文本颜色。接受原始颜色值（rgb、hex、ansi）。
   */
  readonly color?: Color;
  /**
   * 指向底层 ink-text DOMElement 的 ref。MOSS 新增：让
   * useDeclaredCursor 能把原生光标停放在内联光标单元格上，而无需将其
   * 包在 Box 中（包裹 Box 会改变 flex 收缩行为并破坏换行布局）。
   */
  readonly ref?: Ref<DOMElement>;

  /**
   * 与 `color` 相同，但用于背景。
   */
  readonly backgroundColor?: Color;

  /**
   * 使文本倾斜。
   */
  readonly italic?: boolean;

  /**
   * 使文本带下划线。
   */
  readonly underline?: boolean;

  /**
   * 为文本添加删除线。
   */
  readonly strikethrough?: boolean;

  /**
   * 反转背景色与前景色。
   */
  readonly inverse?: boolean;

  /**
   * 该属性告诉 Ink 在文本宽度大于容器时换行还是截断。
   * 若传入 `wrap`（默认），Ink 会换行并将文本拆分为多行。
   * 若传入 `truncate-*`，Ink 改为截断文本，结果是一行文本，其余部分被裁掉。
   */
  readonly wrap?: Styles['textWrap'];
  /**
   * 类型化绘制元数据（Styles.decoration）：头部行、每行前缀以及
   * 换行续行的悬挂缩进，与此叶子自身的文本一同绘制。生产者必须对该对象
   * 做记忆化——样式 diff 按引用比较它。
   */
  readonly decoration?: Styles['decoration'];
  readonly children?: ReactNode;
};

/**
 * 在终端中粗体和暗淡互斥。
 * 此类型确保只能使用其一，不能同时使用。
 */
type WeightProps =
  | {
      bold?: never;
      dim?: never;
    }
  | {
      bold: boolean;
      dim?: never;
    }
  | {
      dim: boolean;
      bold?: never;
    };
type Props = BaseProps & WeightProps;
const wrapStyles = new Map<NonNullable<Styles['textWrap']>, Styles>();

/** 文本叶子。空子节点不产生布局节点。 */
function Text({
  children,
  ref,
  wrap = 'wrap',
  color,
  backgroundColor,
  bold,
  dim,
  italic,
  underline,
  strikethrough,
  inverse,
  decoration,
}: Props) {
  const textStyles = React.useMemo<TextStyles>(() => {
    const values = { color, backgroundColor, bold, dim, italic, underline, strikethrough, inverse };
    return Object.fromEntries(Object.entries(values).filter(([, value]) => Boolean(value)));
  }, [color, backgroundColor, bold, dim, italic, underline, strikethrough, inverse]);
  // 带装饰的叶子节点不能共享 wrapStyles 缓存。此 hook 必须
  // 在每次渲染时：一个实例可能获得或失去其装饰（一个代码
  // 帧收窄为纯回退）且 hook 数量绝不能
  // 变化。
  const decoratedStyle = React.useMemo<Styles | undefined>(
    () =>
      decoration === undefined
        ? undefined
        : { flexDirection: 'row', flexGrow: 0, flexShrink: 1, textWrap: wrap, decoration },
    [wrap, decoration],
  );
  if (children == null) return null;
  if (decoratedStyle !== undefined) {
    return (
      <ink-text ref={ref} style={decoratedStyle} textStyles={textStyles}>
        {children}
      </ink-text>
    );
  }
  let style = wrapStyles.get(wrap);
  if (!style) {
    style = { flexDirection: 'row', flexGrow: 0, flexShrink: 1, textWrap: wrap };
    wrapStyles.set(wrap, style);
  }
  return (
    <ink-text ref={ref} style={style} textStyles={textStyles}>
      {children}
    </ink-text>
  );
}

const TextComponent = React.memo(Text);
export { TextComponent as Text };
