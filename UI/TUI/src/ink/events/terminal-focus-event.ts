// UI/TUI/src/ink/events/terminal-focus-event.ts
import { Event } from './event';

/**
 * 焦点变化类型：终端获得焦点时为 'terminalfocus'，
 * 失去焦点时为 'terminalblur'。
 */
type TerminalFocusEventType = 'terminalfocus' | 'terminalblur';

/**
 * 终端窗口获得或失去焦点时触发的事件。
 *
 * 使用 DECSET 1004 焦点报告——终端会发送：
 * - CSI I (\x1b[I) 当终端获得焦点时
 * - CSI O (\x1b[O) 当终端失去焦点时
 */
export class TerminalFocusEvent extends Event {
  /**
   * 焦点变化类型，'terminalfocus' 或 'terminalblur'。
   */
  readonly type: TerminalFocusEventType;

  constructor(type: TerminalFocusEventType) {
    super();
    this.type = type;
  }
}
