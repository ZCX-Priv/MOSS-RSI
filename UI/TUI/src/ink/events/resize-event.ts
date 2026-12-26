// UI/TUI/src/ink/events/resize-event.ts
import { Event } from './event';

/**
 * 终端调整大小事件。渲染器尚未派发；仅为
 * 事件处理器 props 接口而声明。
 */
export class ResizeEvent extends Event {
  /** 新的终端宽度（列）。 */
  readonly columns: number;
  /** 新的终端高度（行）。 */
  readonly rows: number;
  constructor(columns: number, rows: number) {
    super();
    this.columns = columns;
    this.rows = rows;
  }
}
