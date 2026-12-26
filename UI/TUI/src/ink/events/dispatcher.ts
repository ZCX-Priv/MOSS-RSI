// UI/TUI/src/ink/events/dispatcher.ts
import {
  ContinuousEventPriority,
  DefaultEventPriority,
  DiscreteEventPriority,
  NoEventPriority,
} from 'react-reconciler/constants.js';

import { logError } from '../../lib/log';
import { HANDLER_FOR_EVENT } from './event-handlers';
import type { EventTarget, TerminalEvent } from './terminal-event';

// --

type DispatchListener = {
  node: EventTarget;
  handler: (event: TerminalEvent) => void;
  phase: 'capturing' | 'at_target' | 'bubbling';
};

function getHandler(
  node: EventTarget,
  eventType: string,
  capture: boolean,
): ((event: TerminalEvent) => void) | undefined {
  const handlers = node._eventHandlers;
  if (!handlers) return undefined;

  const mapping = HANDLER_FOR_EVENT[eventType];
  if (!mapping) return undefined;

  const propName = capture ? mapping.capture : mapping.bubble;
  if (!propName) return undefined;

  return handlers[propName] as ((event: TerminalEvent) => void) | undefined;
}

/**
 * 按分发顺序收集事件的所有监听器。
 *
 * 使用 react-dom 的两阶段累积模式：
 * - 从目标走到根
 * - 捕获处理程序前置（unshift）→ 根优先
 * - 冒泡处理程序追加（push）→ 目标优先
 *
 * 结果：[root-cap, ..., parent-cap, target-cap, target-bub, parent-bub, ..., root-bub]
 */
function collectListeners(target: EventTarget, event: TerminalEvent): DispatchListener[] {
  const listeners: DispatchListener[] = [];

  let node: EventTarget | undefined = target;
  while (node) {
    const isTarget = node === target;

    const captureHandler = getHandler(node, event.type, true);
    const bubbleHandler = getHandler(node, event.type, false);

    if (captureHandler) {
      listeners.unshift({
        node,
        handler: captureHandler,
        phase: isTarget ? 'at_target' : 'capturing',
      });
    }

    if (bubbleHandler && (event.bubbles || isTarget)) {
      listeners.push({
        node,
        handler: bubbleHandler,
        phase: isTarget ? 'at_target' : 'bubbling',
      });
    }

    node = node.parentNode;
  }

  return listeners;
}

/**
 * 在传播控制下执行收集到的监听器。
 *
 * 在每个处理函数之前调用 event._prepareForTarget(node)，以便事件
 * 子类执行按节点的设置。
 */
function processDispatchQueue(listeners: DispatchListener[], event: TerminalEvent): void {
  let previousNode: EventTarget | undefined;

  for (const { node, handler, phase } of listeners) {
    if (event._isImmediatePropagationStopped()) {
      break;
    }

    if (event._isPropagationStopped() && node !== previousNode) {
      break;
    }

    event._setEventPhase(phase);
    event._setCurrentTarget(node);
    event._prepareForTarget(node);

    try {
      handler(event);
    } catch (error) {
      logError(error);
    }

    previousNode = node;
  }
}

// --

/**
 * 将终端事件类型映射到 React 调度优先级。
 * 镜像 react-dom 的 getEventPriority() switch。
 */
function getEventPriority(eventType: string): number {
  switch (eventType) {
    case 'keydown':
    case 'keyup':
    case 'click':
    case 'focus':
    case 'blur':
    case 'paste':
      return DiscreteEventPriority as number;
    case 'resize':
    case 'scroll':
    case 'mousemove':
      return ContinuousEventPriority as number;
    default:
      return DefaultEventPriority as number;
  }
}

// --

type DiscreteUpdates = <A, B>(
  fn: (a: A, b: B) => boolean,
  a: A,
  b: B,
  c: undefined,
  d: undefined,
) => boolean;

/**
 * 拥有事件分发状态以及捕获/冒泡分发循环。
 *
 * 协调器宿主配置读取 currentEvent 和 currentUpdatePriority，
 * 以实现 resolveUpdatePriority、resolveEventType 和
 * resolveEventTimeStamp——仿照 react-dom 的宿主配置读取
 * ReactDOMSharedInternals 和 window.event 的方式。
 *
 * discreteUpdates 在构造后注入（由 InkReconciler）
 * 以打破导入循环。
 */
export class Dispatcher {
  /**
   * 当前正在派发的终端事件，派发之间为 null。
   */
  currentEvent: TerminalEvent | null = null;

  /**
   * 当前应用于 dispatch 触发更新的更新优先级，
   * 未设置时为默认优先级。
   */
  currentUpdatePriority: number = DefaultEventPriority as number;

  /**
   * reconciler 的 `discreteUpdates` 辅助函数，在构造后注入以
   * 打破循环导入，注入前为 null。
   */
  discreteUpdates: DiscreteUpdates | null = null;

  /**
   * 从当前正在分发的事件推断事件优先级。
   * 在未设置显式优先级时由协调器宿主配置的
   * resolveUpdatePriority 调用。
   * @returns 当前更新优先级、正在分发事件映射后的
   *   优先级，或默认优先级。
   */
  resolveEventPriority(): number {
    if (this.currentUpdatePriority !== (NoEventPriority as number)) {
      return this.currentUpdatePriority;
    }
    if (this.currentEvent) {
      return getEventPriority(this.currentEvent.type);
    }
    return DefaultEventPriority as number;
  }

  /**
   * 通过捕获与冒泡阶段分发事件。
   * 若未调用 preventDefault() 则返回 true。
   * @param target - 事件分发到的节点。
   * @param event - 要分发的事件。
   * @returns 事件上未调用 `preventDefault()` 时为 true。
   */
  dispatch(target: EventTarget, event: TerminalEvent): boolean {
    const previousEvent = this.currentEvent;
    this.currentEvent = event;
    try {
      event._setTarget(target);

      const listeners = collectListeners(target, event);
      processDispatchQueue(listeners, event);

      event._setEventPhase('none');
      event._setCurrentTarget(null);

      return !event.defaultPrevented;
    } finally {
      this.currentEvent = previousEvent;
    }
  }

  /**
   * 以离散（同步）优先级分发。
   * 用于用户发起的事件：键盘、点击、焦点、粘贴。
   * @param target - 事件分发到的节点。
   * @param event - 要分发的事件。
   * @returns 事件上未调用 `preventDefault()` 时为 true。
   */
  dispatchDiscrete(target: EventTarget, event: TerminalEvent): boolean {
    if (!this.discreteUpdates) {
      return this.dispatch(target, event);
    }
    return this.discreteUpdates((t, e) => this.dispatch(t, e), target, event, undefined, undefined);
  }

  /**
   * 以连续优先级派发。
   * 用于高频事件：resize、scroll、mouse move。
   * @param target - 事件派发到的节点。
   * @param event - 要派发的事件。
   * @returns 当未对事件调用 `preventDefault()` 时返回 true。
   */
  dispatchContinuous(target: EventTarget, event: TerminalEvent): boolean {
    const previousPriority = this.currentUpdatePriority;
    try {
      this.currentUpdatePriority = ContinuousEventPriority as number;
      return this.dispatch(target, event);
    } finally {
      this.currentUpdatePriority = previousPriority;
    }
  }
}
