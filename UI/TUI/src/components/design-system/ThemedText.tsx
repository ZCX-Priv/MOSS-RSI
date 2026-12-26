// UI/TUI/src/components/design-system/ThemedText.tsx
import React from 'react';

import { Text } from '../../ink/components/Text';
import type { DOMElement } from '../../ink/dom';
import type { Color, Styles } from '../../ink/styles';
import { getTheme, type Theme } from '../../theme';
import { useTheme } from './ThemeProvider';

/**
 * 为子树中未着色的 ThemedText 着色。优先级：显式 `color` >
 * 此值 > dimColor。消息行在悬停时将其设为 `text`。
 */
const TextHoverColorContext = React.createContext<keyof Theme | undefined>(undefined);

/** 将可能是主题键的颜色值解析为原始 Color。 */
function resolveColor(color: keyof Theme | Color | undefined, theme: Theme): Color | undefined {
  if (!color) return undefined;
  // 检查是否为原始颜色（以 rgb(、#、ansi256( 或 ansi: 开头）
  if (
    color.startsWith('rgb(') ||
    color.startsWith('#') ||
    color.startsWith('ansi256(') ||
    color.startsWith('ansi:')
  ) {
    return color as Color;
  }
  // 它是主题键——解析它（在该主题中 '' 表示 "无颜色"）
  return (theme[color as keyof Theme] as Color) || undefined;
}

type Props = {
  /**
   * 更改文本颜色。接受主题键或原始颜色值。
   */
  readonly color?: keyof Theme | Color;

  /**
   * 与 `color` 相同，但用于背景。
   */
  readonly backgroundColor?: keyof Theme | Color;

  /**
   * 使用主题的非活动颜色使颜色变暗。
   * 这与粗体兼容（不同于 ANSI dim）。
   */
  readonly dimColor?: boolean;

  /**
   * 使文本加粗。
   */
  readonly bold?: boolean;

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
   * 此属性告诉 Ink 在文本宽度大于容器时换行或截断文本。
   */
  readonly wrap?: Styles['textWrap'];

  /**
   * 指向底层 ink-text DOMElement 的 ref（例如 useDeclaredCursor
   * 将原生光标停放在内联插入符单元格上）。
   */
  readonly ref?: React.Ref<DOMElement>;

  /** 带类型的绘制元数据；参见 ink Text 的 decoration 属性。 */
  readonly decoration?: Styles['decoration'];

  readonly children?: React.ReactNode;
};

/**
 * 主题感知的 Text 组件，将主题颜色键解析为 MOSS 视觉语言中的
 * 原始颜色）。这使组件可以一致地使用
 * `color="subtle"` 风格的主题键。
 */
export function ThemedText({
  color,
  backgroundColor,
  dimColor = false,
  bold = false,
  italic = false,
  underline = false,
  strikethrough = false,
  inverse = false,
  wrap = 'wrap',
  ref,
  decoration,
  children,
}: Props): React.ReactNode {
  const [themeName] = useTheme();
  const theme = getTheme(themeName);
  const hoverColor = React.useContext(TextHoverColorContext);

  // 将主题键解析为原始颜色
  const resolvedColor =
    !color && hoverColor
      ? (theme[hoverColor] as Color)
      : dimColor
        ? (theme.inactive as Color)
        : resolveColor(color, theme);
  const resolvedBackgroundColor = resolveColor(backgroundColor, theme);

  return (
    <Text
      ref={ref}
      color={resolvedColor}
      backgroundColor={resolvedBackgroundColor}
      bold={bold}
      italic={italic}
      underline={underline}
      strikethrough={strikethrough}
      inverse={inverse}
      wrap={wrap}
      decoration={decoration}
    >
      {children}
    </Text>
  );
}
