// UI/TUI/src/ink/components/Box.tsx
import React, { type PropsWithChildren, type Ref } from 'react';
import type { Except } from 'type-fest';

import type { DOMElement } from '../dom';
import type { ClickEvent } from '../events/click-event';
import type { ContextMenuEvent } from '../events/context-menu-event';
import type { DragEvent } from '../events/drag-event';
import type { FocusEvent } from '../events/focus-event';
import type { KeyboardEvent } from '../events/keyboard-event';
import type { PointerEvent } from '../events/pointer-event';
import type { WheelEvent } from '../events/wheel-event';
import type { Styles } from '../styles';
import * as warn from '../warn';
export type Props = Except<Styles, 'textWrap'> & {
  ref?: Ref<DOMElement>;
  /**
   * Tab 顺序索引。`tabIndex >= 0` 的节点参与
   * Tab/Shift+Tab 循环；`-1` 表示仅可编程聚焦。
   */
  tabIndex?: number;
  /**
   * 在挂载时聚焦此元素。类似 HTML 的 `autofocus`
   * 属性——FocusManager 在协调器的 `commitMount` 阶段
   * 调用 `focus(node)`。
   */
  autoFocus?: boolean;
  /**
   * 在鼠标左键点击（按下 + 释放且未拖拽）时触发。仅在启用鼠标跟踪的
   * `<AlternateScreen>` 内有效 —— 否则为空操作。
   * 事件从最深的命中 Box 向上冒泡经过
   * 祖先；调用 `event.stopImmediatePropagation()` 可停止冒泡。
   */
  onClick?: (event: ClickEvent) => void;
  /** 让普通超链接点击优先于此 Box 的 onClick。 */
  preferHyperlinks?: boolean;
  /**
   * 在右键按下（SGR 按钮 2）时触发。仅在启用鼠标跟踪的
   * `<AlternateScreen>` 内有效——否则为无操作。
   * 事件从命中的最深 Box 向上冒泡经过祖先；
   * 调用 `event.stopImmediatePropagation()` 可停止冒泡。
   * 携带绝对 `col`/`row`，以便处理程序能在
   * 指针处锚定弹出菜单。
   */
  onContextMenu?: (event: ContextMenuEvent) => void;
  /**
   * 拖拽协议（DOM HTML5 拖拽语义的子集）。在此 Box 内
   * 无修饰键左键按下后指针首次移动时触发
   * （DOM 在首次移动时而非按下时触发 dragstart）——仅在
   * 启用鼠标跟踪的 `<AlternateScreen>` 内，且按下时
   * 未按住任何修饰键（shift/alt/ctrl）。`onDragMove`
   * 在每次后续移动时触发（从此 Box 沿祖先向上冒泡），
   * `onDragEnd` 在释放或会话中断（焦点丢失 / 屏幕切换）
   * 时触发。没有移动的按下+释放不会触发任何拖拽事件，
   * 但仍会触发 `onClick`。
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
  /**
   * 鼠标移入该 Box 的渲染矩形时触发。与 DOM 的 `mouseenter` 一样，
   * 不会冒泡——在子元素之间移动不会在父元素上再次触发。
   * 仅在启用 mode-1003 鼠标跟踪的 `<AlternateScreen>` 内有效。
   */
  onMouseEnter?: (event: PointerEvent) => void;
  /** 鼠标移出此 Box 的渲染矩形时触发。 */
  onMouseLeave?: (event: PointerEvent) => void;
  /**
   * 当滚轮事件发生在此 Box 的渲染矩形上时触发（
   * 位置路由路径：dispatchWheel 命中测试祖先链
   * 携带 onWheel 处理程序的最深节点——ScrollBox 以此方式
   * 接收滚动）。`deltaY`/`deltaX` 是每个滚轮刻度的
   * 终端行/列，正值 = 向下/向右滚动。
   */
  onWheel?: (event: WheelEvent) => void;
};

/** 带渲染器事件转发的 Flex 布局容器。 */
function Box({
  children,
  ref,
  tabIndex,
  autoFocus,
  onClick,
  preferHyperlinks,
  onContextMenu,
  onDragStart,
  onDragMove,
  onDragEnd,
  onWheel,
  onFocus,
  onFocusCapture,
  onBlur,
  onBlurCapture,
  onKeyDown,
  onKeyDownCapture,
  onMouseEnter,
  onMouseLeave,
  flexDirection = 'row',
  flexWrap = 'nowrap',
  flexGrow = 0,
  flexShrink = 1,
  ...layout
}: PropsWithChildren<Props>) {
  for (const key of SPACING_KEYS) warn.ifNotInteger(layout[key], key);
  const style: Styles = {
    ...layout,
    flexDirection,
    flexWrap,
    flexGrow,
    flexShrink,
    overflowX: layout.overflowX ?? layout.overflow ?? 'visible',
    overflowY: layout.overflowY ?? layout.overflow ?? 'visible',
  };
  return (
    <ink-box
      {...{
        ref,
        tabIndex,
        autoFocus,
        style,
        onClick,
        preferHyperlinks,
        onContextMenu,
        onDragStart,
        onDragMove,
        onDragEnd,
        onWheel,
        onFocus,
        onFocusCapture,
        onBlur,
        onBlurCapture,
        onKeyDown,
        onKeyDownCapture,
        onMouseEnter,
        onMouseLeave,
      }}
    >
      {children}
    </ink-box>
  );
}

const SPACING_KEYS = [
  'margin',
  'marginX',
  'marginY',
  'marginTop',
  'marginBottom',
  'marginLeft',
  'marginRight',
  'padding',
  'paddingX',
  'paddingY',
  'paddingTop',
  'paddingBottom',
  'paddingLeft',
  'paddingRight',
  'gap',
  'columnGap',
  'rowGap',
] as const;

const BoxComponent = React.memo(Box);
export { BoxComponent as Box };
