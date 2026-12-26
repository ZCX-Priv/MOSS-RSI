// UI/TUI/src/ink/events/focus-event.ts
import { type EventTarget, TerminalEvent } from './terminal-event';

/**
 * 用于组件焦点变化的焦点事件。
 *
 * 当焦点在元素之间移动时分发。'focus' 在新获得焦点的
 * 元素上触发，'blur' 在先前拥有焦点的元素上触发。
 * 两者都冒泡，与 react-dom 使用 focusin/focusout 语义一致，
 * 以便父组件能观察到后代的焦点变化。
 */
export class FocusEvent extends TerminalEvent {
  /**
   * 焦点变化涉及的另一元素：'focus' 事件中为之前聚焦的
   * 元素，'blur' 事件中新聚焦的元素，
   * 没有时为 null。
   */
  readonly relatedTarget: EventTarget | null;

  constructor(type: 'focus' | 'blur', relatedTarget: EventTarget | null = null) {
    super(type, { bubbles: true, cancelable: false });
    this.relatedTarget = relatedTarget;
  }
}
