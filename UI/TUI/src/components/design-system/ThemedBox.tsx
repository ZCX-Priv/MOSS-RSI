// UI/TUI/src/components/design-system/ThemedBox.tsx
import React, { type PropsWithChildren, type Ref } from 'react';

import { Box } from '../../ink/components/Box';
import type { DOMElement } from '../../ink/dom';
import type { ClickEvent } from '../../ink/events/click-event';
import type { ContextMenuEvent } from '../../ink/events/context-menu-event';
import type { DragEvent } from '../../ink/events/drag-event';
import type { FocusEvent } from '../../ink/events/focus-event';
import type { KeyboardEvent } from '../../ink/events/keyboard-event';
import type { PointerEvent } from '../../ink/events/pointer-event';
import type { WheelEvent } from '../../ink/events/wheel-event';
import type { Color, Styles } from '../../ink/styles';
import { getTheme, type Theme } from '../../theme';
import { useTheme } from './ThemeProvider';

// 接受主题键的颜色 props
type ThemedColorProps = {
  readonly borderColor?: keyof Theme | Color;
  readonly borderTopColor?: keyof Theme | Color;
  readonly borderBottomColor?: keyof Theme | Color;
  readonly borderLeftColor?: keyof Theme | Color;
  readonly borderRightColor?: keyof Theme | Color;
  readonly backgroundColor?: keyof Theme | Color;
  /** 条件表面色：仅当终端图像落在本 Box 后方时才涂底（见 ink Styles）。 */
  readonly occlusionColor?: keyof Theme | Color;
};

// 不含颜色属性的基础样式（它们将被覆盖）
type BaseStylesWithoutColors = Omit<
  Styles,
  | 'textWrap'
  | 'borderColor'
  | 'borderTopColor'
  | 'borderBottomColor'
  | 'borderLeftColor'
  | 'borderRightColor'
  | 'backgroundColor'
  | 'occlusionColor'
>;

type Props = BaseStylesWithoutColors &
  ThemedColorProps & {
    ref?: Ref<DOMElement>;
    tabIndex?: number;
    autoFocus?: boolean;
    onClick?: (event: ClickEvent) => void;
    /** 让普通超链接点击优先于此 Box 的 onClick。 */
    preferHyperlinks?: boolean;
    onContextMenu?: (event: ContextMenuEvent) => void;
    /**
     * 拖拽协议处理函数，透明转发给内部的 Box。
     * 仅在 `<AlternateScreen>` 内、左键、按下时无修饰键；
     * `dragstart` 在首次移动时触发（而非按下时）；按下+释放
     * 但无移动仍会触发 `onClick`。见 Box 的 JSDoc。
     */
    onDragStart?: (event: DragEvent) => void;
    /** 在 dragstart 后的每次指针移动时触发。见 onDragStart。 */
    onDragMove?: (event: DragEvent) => void;
    /** 在 dragstart 后释放时触发。参见 onDragStart。 */
    onDragEnd?: (event: DragEvent) => void;
    onFocus?: (event: FocusEvent) => void;
    onFocusCapture?: (event: FocusEvent) => void;
    onBlur?: (event: FocusEvent) => void;
    onBlurCapture?: (event: FocusEvent) => void;
    onKeyDown?: (event: KeyboardEvent) => void;
    onKeyDownCapture?: (event: KeyboardEvent) => void;
    onMouseEnter?: (event: PointerEvent) => void;
    onMouseLeave?: (event: PointerEvent) => void;
    /**
     * 此 Box 渲染矩形上的滚轮事件（按位置路由；见
     * ink Box 的 onWheel JSDoc）。透明转发。
     */
    onWheel?: (event: WheelEvent) => void;
  };

/** 将可能是主题键的颜色值解析为原始 Color。 */
function resolveColor(color: keyof Theme | Color | undefined, theme: Theme): Color | undefined {
  if (!color) return undefined;
  if (
    color.startsWith('rgb(') ||
    color.startsWith('#') ||
    color.startsWith('ansi256(') ||
    color.startsWith('ansi:')
  ) {
    return color as Color;
  }
  // 主题键可能为 ''（该主题中表示“无颜色”）——折叠为 undefined
  // 使空 token 渲染为无背景/前景，而不是喂入
  // 向 Ink 传入空颜色字符串。
  return (theme[color as keyof Theme] as Color) || undefined;
}

/**
 * 主题感知的 Box 组件，在 MOSS 视觉语言中将主题颜色键
 * 解析为原始颜色。
 */
function ThemedBox({
  borderColor,
  borderTopColor,
  borderBottomColor,
  borderLeftColor,
  borderRightColor,
  backgroundColor,
  occlusionColor,
  ...rest
}: PropsWithChildren<Props>): React.ReactNode {
  const [themeName] = useTheme();
  const theme = getTheme(themeName);
  return (
    <Box
      {...rest}
      borderColor={resolveColor(borderColor, theme)}
      borderTopColor={resolveColor(borderTopColor, theme)}
      borderBottomColor={resolveColor(borderBottomColor, theme)}
      borderLeftColor={resolveColor(borderLeftColor, theme)}
      borderRightColor={resolveColor(borderRightColor, theme)}
      backgroundColor={resolveColor(backgroundColor, theme)}
      occlusionColor={resolveColor(occlusionColor, theme)}
    />
  );
}
export { ThemedBox };
