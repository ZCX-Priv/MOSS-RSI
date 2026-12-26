// UI/TUI/src/ink/events/event.ts
/**
 * 带立即传播控制的事件的基类。
 *
 * `stopImmediatePropagation()` 标记该事件，使发射器停止为其调用
 * 任何后续监听器。
 */
export class Event {
  private _didStopImmediatePropagation = false;

  /**
   * 此事件上是否调用了 `stopImmediatePropagation()`。
   * @returns 立即传播已停止时返回 true。
   */
  didStopImmediatePropagation(): boolean {
    return this._didStopImmediatePropagation;
  }

  /**
   * 阻止 emitter 为此事件调用任何后续监听器。
   */
  stopImmediatePropagation(): void {
    this._didStopImmediatePropagation = true;
  }
}
