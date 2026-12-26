// UI/TUI/src/ink/events/drag-event.ts
import { PointerEvent, type PointerEventInit } from './pointer-event';

/**
 * 事件表示拖拽手势的哪个阶段——
 * DOM HTML5 拖拽事件语义的子集：
 *
 * - `dragstart`：在拖拽目标上按下后指针首次移动
 *   （DOM 在首次移动时触发 dragstart，而不是在按下时）
 * - `dragmove`：  按钮保持按下期间的后续移动
 * - `dragend`：    在 dragstart 触发后按钮被释放（或会话
 *   因失去焦点 / 屏幕切换而中断）
 */
type DragEventType = 'dragstart' | 'dragmove' | 'dragend';

/**
 * 组件级拖拽事件（DOM HTML5 拖拽语义子集）。
 *
 * 拖拽会话在节点上以无修饰键的左键按下开启，前提是该节点的祖先链
 * 携带 `onDragStart` 处理器，但会话保持休眠直到首次拖拽移动——
 * 此时触发 `dragstart`，之后每次进一步移动触发 `dragmove`，释放时触发
 * `dragend`。没有任何移动的按下+释放从不触发拖拽事件，仍解析为普通点击
 * （`onClick`）。修饰键按下（shift/alt/ctrl）从不开启拖拽会话——
 * 它们保持基础文本选择手势。仅在启用鼠标追踪的 `<AlternateScreen>` 内有效。
 *
 * 从捕获的拖拽目标沿 parentNode 向上冒泡（目标在按下时被捕获，
 * 因此即使指针离开其矩形，移动事件仍发送给它——类似 DOM 元素捕获）。
 * 调用 `stopImmediatePropagation()` 阻止祖先的处理器触发。
 *
 * `col`/`row` 是当前绝对指针位置（0 起始索引）；
 * `startCol`/`startRow` 是按下原点；`localCol`/`localRow` 由处理器根据
 * nodeCache 矩形重新计算，因此容器看到的是相对于自身的坐标。
 */
export class DragEvent extends PointerEvent {
  /** 发起此次拖拽的按下操作的屏幕列（从 0 开始索引）。 */
  readonly startCol: number;
  /** 开始此拖动的按压的 0 起始屏幕行。 */
  readonly startRow: number;

  constructor(
    type: DragEventType,
    col: number,
    row: number,
    startCol: number,
    startRow: number,
    init?: PointerEventInit,
  ) {
    super(type, col, row, {
      ...init,
      action: type === 'dragend' ? 'release' : 'move',
    });
    this.startCol = startCol;
    this.startRow = startRow;
  }
}
