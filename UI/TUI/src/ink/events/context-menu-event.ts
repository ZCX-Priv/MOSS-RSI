// UI/TUI/src/ink/events/context-menu-event.ts
import { PointerEvent, type PointerEventInit } from './pointer-event';

/**
 * 鼠标上下文菜单事件。在右键按下时触发（SGR 按钮 2，
 * 即原始按钮字节的低位），对应 DOM 的 `contextmenu` 事件
 * （在 mousedown 时显示）。仅在启用鼠标跟踪的 `<AlternateScreen>`
 * 内有效——其他位置的右键按下会被忽略。
 *
 * 从最深的命中节点沿 parentNode 向上冒泡。调用
 * stopImmediatePropagation() 可阻止祖先的 onContextMenu
 * 触发。
 *
 * 携带原始 SGR 按钮字节（`button`：低位 2 = 右键，
 * 另含 0x04 shift / 0x08 alt / 0x10 ctrl 修饰位）以及绝对
 * `col`/`row`，使处理器能在指针处锚定弹出菜单。
 */
export class ContextMenuEvent extends PointerEvent {
  constructor(col: number, row: number, init?: PointerEventInit) {
    super('contextmenu', col, row, { ...init, action: 'press' });
  }
}
