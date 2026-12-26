// UI/TUI/src/ink/events/emitter.ts
import { EventEmitter as NodeEventEmitter } from 'node:events';

import { Event } from './event';

/**
 * 感知 `Event` 类的 Node 兼容事件发射器，使
 * `emit` 尊重已分发事件上的 `stopImmediatePropagation()`。
 */
export class EventEmitter extends NodeEventEmitter {
  constructor() {
    super();
    // 禁用默认的 maxListeners 警告。在 React 中，许多组件
    // 可以合法地监听同一事件（例如 useInput 钩子）。
    // 默认限制 10 会产生虚假警告。
    this.setMaxListeners(0);
  }

  /**
   * 向所有已注册监听器发出事件。
   * `error` 事件委托给 Node 的实现；其他事件在首个对 `Event` 首参调用
   * `stopImmediatePropagation()` 的监听器处停止。
   * @param type - 事件名。
   * @param args - 传给每个监听器的参数。
   * @returns 至少一个监听器收到事件时为 true；无监听器注册时为 false，
   *   或对 `error` 事件返回 Node 的结果。
   */
  override emit(type: string | symbol, ...args: unknown[]): boolean {
    // 将 `error` 委托给 node，因为它不被当作普通事件处理
    if (type === 'error') {
      return super.emit(type, ...args);
    }

    const listeners = this.rawListeners(type);

    if (listeners.length === 0) {
      return false;
    }

    const ccEvent = args[0] instanceof Event ? args[0] : null;

    for (const listener of listeners) {
      listener.apply(this, args);

      if (ccEvent?.didStopImmediatePropagation()) {
        break;
      }
    }

    return true;
  }
}
