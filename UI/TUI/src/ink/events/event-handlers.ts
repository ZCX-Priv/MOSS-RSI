// UI/TUI/src/ink/events/event-handlers.ts
import type { ClickEvent } from './click-event';
import type { ContextMenuEvent } from './context-menu-event';
import type { DragEvent } from './drag-event';
import type { FocusEvent } from './focus-event';
import type { KeyboardEvent } from './keyboard-event';
import type { PasteEvent } from './paste-event';
import type { PointerEvent } from './pointer-event';
import type { ResizeEvent } from './resize-event';
import type { WheelEvent } from './wheel-event';

type KeyboardEventHandler = (event: KeyboardEvent) => void;
type FocusEventHandler = (event: FocusEvent) => void;
type PasteEventHandler = (event: PasteEvent) => void;
type ResizeEventHandler = (event: ResizeEvent) => void;
type ClickEventHandler = (event: ClickEvent) => void;
type ContextMenuEventHandler = (event: ContextMenuEvent) => void;
type DragEventHandler = (event: DragEvent) => void;
/**
 * 悬停处理函数接收指针位置。现有的 `() => void`
 * 处理函数仍然可赋值（参数更少的函数
 * 可赋值给参数更多的函数），因此此放宽完全向后
 * 兼容。
 */
type HoverEventHandler = (event: PointerEvent) => void;
type WheelEventHandler = (event: WheelEvent) => void;

/**
 * Box 及其他宿主组件上事件处理函数的 props。
 *
 * 遵循 React/DOM 命名约定：
 * - onEventName：冒泡阶段处理函数
 * - onEventNameCapture：捕获阶段处理函数
 */
export type EventHandlerProps = {
  onKeyDown?: KeyboardEventHandler;
  onKeyDownCapture?: KeyboardEventHandler;

  onFocus?: FocusEventHandler;
  onFocusCapture?: FocusEventHandler;
  onBlur?: FocusEventHandler;
  onBlurCapture?: FocusEventHandler;

  onPaste?: PasteEventHandler;
  onPasteCapture?: PasteEventHandler;

  onResize?: ResizeEventHandler;

  onClick?: ClickEventHandler;
  onContextMenu?: ContextMenuEventHandler;
  onDragStart?: DragEventHandler;
  onDragMove?: DragEventHandler;
  onDragEnd?: DragEventHandler;
  onMouseEnter?: HoverEventHandler;
  onMouseLeave?: HoverEventHandler;
  onWheel?: WheelEventHandler;
};

/**
 * 反向查找：事件类型字符串 → 处理器 prop 名称。
 * 调度器用它实现每节点 O(1) 的处理器查找。
 */
export const HANDLER_FOR_EVENT: Record<
  string,
  { bubble?: keyof EventHandlerProps; capture?: keyof EventHandlerProps }
> = {
  keydown: { bubble: 'onKeyDown', capture: 'onKeyDownCapture' },
  focus: { bubble: 'onFocus', capture: 'onFocusCapture' },
  blur: { bubble: 'onBlur', capture: 'onBlurCapture' },
  paste: { bubble: 'onPaste', capture: 'onPasteCapture' },
  resize: { bubble: 'onResize' },
  click: { bubble: 'onClick' },
  contextmenu: { bubble: 'onContextMenu' },
  dragstart: { bubble: 'onDragStart' },
  dragmove: { bubble: 'onDragMove' },
  dragend: { bubble: 'onDragEnd' },
  wheel: { bubble: 'onWheel' },
};

/**
 * 所有事件处理 prop 名称的集合，供协调器识别
 * 事件 props 并将其存入 _eventHandlers 而不是属性。
 */
export const EVENT_HANDLER_PROPS = new Set<string>([
  'onKeyDown',
  'onKeyDownCapture',
  'onFocus',
  'onFocusCapture',
  'onBlur',
  'onBlurCapture',
  'onPaste',
  'onPasteCapture',
  'onResize',
  'onClick',
  'onContextMenu',
  'onDragStart',
  'onDragMove',
  'onDragEnd',
  'onMouseEnter',
  'onMouseLeave',
  'onWheel',
]);
