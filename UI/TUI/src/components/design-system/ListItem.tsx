// UI/TUI/src/components/design-system/ListItem.tsx
import React, { type ReactNode, useState } from 'react';

import type { ClickEvent } from '../../ink/events/click-event';
import { useDeclaredCursor, useNativeCursor } from '../../ink/hooks/useDeclaredCursor';
import { DOWN_ARROW, POINTER, TICK, UP_ARROW } from '../../terminal-utils/figures';
import { Box, Text } from '../../ui';

type ListItemProps = {
  /** 此项当前是否聚焦（键盘选择）。
   *  为 true 时显示指针指示符（❯）。 */
  isFocused: boolean;
  /** 此项是否被选中（已选择/已勾选）。
   *  为 true 时显示勾选指示符（✓）。 */
  isSelected?: boolean;
  /** 此项要显示的内容。 */
  children: ReactNode;
  /** 显示在主内容下方的可选描述文本。 */
  description?: string;
  /** 显示向下箭头指示器而不是指针（滚动提示）。 */
  showScrollDown?: boolean;
  /** 显示上箭头指示器而不是指针（滚动提示）。 */
  showScrollUp?: boolean;
  /** 是否根据焦点/选中状态应用自动样式。 */
  styled?: boolean;
  /** 禁用项显示暗色文本且无指示符。 */
  disabled?: boolean;
  /**
   * 此 ListItem 是否应声明终端光标位置。
   * 当子级（例如 BaseTextInput）声明自己的光标时设为 false ——
   * 或当同一选择器的兄弟区域当前拥有它时，使
   * 光标停留在用户上次交互的位置。
   * @default true
   */
  declareCursor?: boolean;
  /**
   * 在聚焦行上显示终端原生光标（带光标动画或拖尾效果的
   * 终端会在行间滑动），而不是留下不可见的无障碍锚点。
   * 保留终端的光标样式，并在静止 500 ms 后隐藏。
   * 选择性启用：普通列表保留绘制的 ❯ 指针
   * 作为唯一焦点标记。
   * @default false
   */
  nativeCursor?: boolean;
  /**
   * 鼠标点击处理函数（全屏模式）。提供时该行变为
   * 可点击，并获得微妙的悬停背景，使交互提示
   * 可见；缺失时该行渲染与之前完全相同。
   */
  onClick?: (event: ClickEvent) => void;
};

/**
 * 用于选择类 UI 的列表项：`❯` 标记聚焦行，`✓`
 * 勾选标记表示选中行，描述位于缩进的第二行，
 * 并带有颜色状态（聚焦 = 建议蓝色，选中 = 成功
 * 绿色）。
 */
export function ListItem({
  isFocused,
  isSelected = false,
  children,
  description,
  showScrollDown,
  showScrollUp,
  styled = true,
  disabled = false,
  declareCursor,
  nativeCursor = false,
  onClick,
}: ListItemProps): React.ReactNode {
  // 将终端光标停放在指针指示器上，使屏幕阅读器 /
  // 放大镜能跟踪聚焦项。(0,0) 是本 Box 的左上角，
  // 指针渲染的位置。`nativeCursor` 使停驻成为可见光标
  // （光标动画/拖尾），静置 500 ms 后隐藏。其形状和
  // 闪烁仍由终端掌控。没有 `nativeCursor` 时，
  // 声明保持为隐藏锚点。
  const native = useNativeCursor();
  const cursorRef = useDeclaredCursor({
    line: 0,
    column: 0,
    active: isFocused && !disabled && declareCursor !== false,
    visible: nativeCursor && native,
    hideOnIdle: nativeCursor,
  });
  // 仅当行实际可点击时才显示悬停高亮——额外的
  // 背景是鼠标可操作性提示（没有光标形状反馈
  // 在终端中）。
  const [hovered, setHovered] = useState(false);
  const clickable = Boolean(onClick) && !disabled;

  function renderIndicator(): ReactNode {
    if (disabled) {
      return <Text> </Text>;
    }
    if (isFocused) {
      return <Text color="suggestion">{POINTER}</Text>;
    }
    if (showScrollDown) {
      return <Text dimColor>{DOWN_ARROW}</Text>;
    }
    if (showScrollUp) {
      return <Text dimColor>{UP_ARROW}</Text>;
    }
    return <Text> </Text>;
  }

  function getTextColor(): 'success' | 'suggestion' | 'inactive' | undefined {
    if (disabled) return 'inactive';
    if (!styled) return undefined;
    if (isSelected) return 'success';
    if (isFocused) return 'suggestion';
    return undefined;
  }

  // 窗口化列表（ModelPicker/History/Rewind/Select）按固定行高切片：字符串
  // 内容必须恒占一行——压平内嵌换行（历史命令可能带 \n），超宽 truncate
  // 而非换行，否则一项实际占多行会把焦点行裁出浮层（二次审查实证）。
  // 压平必须递归穿透 Fragment/数组：ThemePicker 的 label 就是包着用户
  // displayName 的 Fragment，而 customTheme 允许 displayName 保留内部
  // 换行（三轮审查实证：不递归则 Fragment 里的 'Foo\nBar' 仍渲染两行）。
  // 非 Fragment 的 element（如调用方自己的 <Text>）保留原样——其子树高度
  // 由调用方负责。
  const flatChildren = flattenDeep(children);

  return (
    <Box
      ref={cursorRef}
      flexDirection="column"
      onClick={clickable ? onClick : undefined}
      onMouseEnter={clickable ? () => setHovered(true) : undefined}
      onMouseLeave={clickable ? () => setHovered(false) : undefined}
      backgroundColor={clickable && hovered ? 'userMessageBackgroundHover' : undefined}
    >
      {/* 行高恒 1、不压缩、溢出隐藏：压边换行会把每个列表项膨胀成 2 个
          屏幕行，与 listWindow 按每项申报的高度失配——浮层顶行被裁、真
          终端上换行泄入 scrollback 使行寻址错位、翻页错位累加（#396）。
          选中 ✓ 仍作为独立列保留：行容器溢出隐藏后，长名截断不会因尾部
          ✓ 把整行撑成两行，且 ✓ 不会被 truncate-end 截掉（与 e43021a
          边框行加固同族）。 */}
      <Box flexDirection="row" gap={1} height={1} flexShrink={0} overflow="hidden" width="100%">
        {renderIndicator()}
        {styled ? (
          <Text color={getTextColor()} dimColor={disabled} wrap="truncate-end">
            {flatChildren}
          </Text>
        ) : (
          flatChildren
        )}
        {isSelected && !disabled && <Text color="success">{TICK}</Text>}
      </Box>
      {description && (
        <Box paddingLeft={2}>
          <Text color="inactive" wrap="truncate">
            {flattenLine(description)}
          </Text>
        </Box>
      )}
    </Box>
  );
}

/** 单行化：内嵌换行折叠为空格（行尾/行首换行随之消除）。 */
function flattenLine(s: string): string {
  return s.replace(/[\r\n]+/g, ' ');
}

/**
 * 递归单行化：字符串直接压平；数组逐元素递归；Fragment 是透明结构包装，
 * 递归进其 children（保留 key/props）。其他 element 原样保留。
 * 数组必须走 React.Children.map 而非原生 map：后者把静态 JSX children
 * 变成无 key 的动态数组，/theme（label 含 Fragment）会稳定触发 React
 * key warning（四次审查实证）。
 */
function flattenDeep(node: ReactNode): ReactNode {
  if (typeof node === 'string') return flattenLine(node);
  if (Array.isArray(node)) return React.Children.map(node, flattenDeep);
  if (React.isValidElement(node) && node.type === React.Fragment) {
    const frag = node as React.ReactElement<{ children?: ReactNode }>;
    return React.cloneElement(frag, undefined, flattenDeep(frag.props.children));
  }
  return node;
}
