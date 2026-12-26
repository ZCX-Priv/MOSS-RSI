// UI/TUI/src/ink/events/wheel-event.ts
import { PointerEvent, type PointerEventInit } from './pointer-event';

/**
 * 分发给指针下 ScrollBox 的鼠标滚轮事件。
 *
 * `deltaY`/`deltaX` 以每个滚轮刻度的终端行/列为单位（正值 =
 * 内容上移/右移，即向下/向右滚动），与
 * ScrollBox.scrollBy 的符号约定一致。坐标标识滚轮
 * 事件发生的位置，以便路由能命中测试最深的滚动容器。
 */
export class WheelEvent extends PointerEvent {
  /** 要滚动的行数（正数 = 向下滚动）。 */
  readonly deltaY: number;
  /** 要滚动的列数（正数 = 向右滚动；目前仅作信息）。 */
  readonly deltaX: number;

  constructor(col: number, row: number, deltaY: number, deltaX = 0, init?: PointerEventInit) {
    super('wheel', col, row, { ...init, action: 'move' });
    this.deltaY = deltaY;
    this.deltaX = deltaX;
  }
}
