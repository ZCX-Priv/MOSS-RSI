// UI/TUI/src/ink/events/terminal-event.ts
import { Event } from './event';

type EventPhase = 'none' | 'capturing' | 'at_target' | 'bubbling';

type TerminalEventInit = {
  bubbles?: boolean;
  cancelable?: boolean;
};

/**
 * 所有带 DOM 风格传播的终端事件的基类。
 *
 * 继承 Event，使现有事件类型（ClickEvent、InputEvent、
 * TerminalFocusEvent）共享同一祖先并可稍后迁移。
 *
 * 镜像浏览器的 Event API：target、currentTarget、eventPhase、
 * stopPropagation()、preventDefault()、timeStamp。
 */
export class TerminalEvent extends Event {
  /**
   * 事件类型名称，例如 'keydown'、'focus' 或 'resize'。
   */
  readonly type: string;

  /**
   * 事件创建的时间，通过 `performance.now()` 获得的毫秒数。
   */
  readonly timeStamp: number;

  /**
   * 事件是否从目标向上冒泡经过其祖先。
   */
  readonly bubbles: boolean;

  /**
   * `preventDefault()` 能否取消事件的默认行为。
   */
  readonly cancelable: boolean;

  private _target: EventTarget | null = null;
  private _currentTarget: EventTarget | null = null;
  private _eventPhase: EventPhase = 'none';
  private _propagationStopped = false;
  private _defaultPrevented = false;

  constructor(type: string, init?: TerminalEventInit) {
    super();
    this.type = type;
    this.timeStamp = performance.now();
    this.bubbles = init?.bubbles ?? true;
    this.cancelable = init?.cancelable ?? true;
  }

  /**
   * 事件派发到的节点，派发前后为 null。
   */
  get target(): EventTarget | null {
    return this._target;
  }

  /**
   * 当前正在运行监听器的节点，派发之外为 null。
   */
  get currentTarget(): EventTarget | null {
    return this._currentTarget;
  }

  /**
   * 当前传播阶段：'none'、'capturing'、'at_target' 或 'bubbling'。
   */
  get eventPhase(): EventPhase {
    return this._eventPhase;
  }

  /**
   * 此事件上是否调用了 `preventDefault()`。
   */
  get defaultPrevented(): boolean {
    return this._defaultPrevented;
  }

  /**
   * 阻止事件到达任何后续节点上的监听器；当前节点上的
   * 监听器仍会运行。
   */
  stopPropagation(): void {
    this._propagationStopped = true;
  }

  override stopImmediatePropagation(): void {
    super.stopImmediatePropagation();
    this._propagationStopped = true;
  }

  /**
   * 当事件可取消时，取消该事件的默认行为。
   */
  preventDefault(): void {
    if (this.cancelable) {
      this._defaultPrevented = true;
    }
  }

  // -- Dispatcher 使用的内部 setter

  /**
   * 设置事件派发到的节点。由调度器使用。
   * @internal
   * @param target - 派发目标节点。
   */
  _setTarget(target: EventTarget): void {
    this._target = target;
  }

  /**
   * 设置当前正在运行监听器的节点。供分发器使用。
   * @internal
   * @param target - 当前目标节点，分发之外为 null。
   */
  _setCurrentTarget(target: EventTarget | null): void {
    this._currentTarget = target;
  }

  /**
   * 设置当前传播阶段。由调度器使用。
   * @internal
   * @param phase - 要记录的阶段。
   */
  _setEventPhase(phase: EventPhase): void {
    this._eventPhase = phase;
  }

  /**
   * 此事件上是否调用过 `stopPropagation()`。供分发器使用。
   * @internal
   * @returns 传播已被停止时为 true。
   */
  _isPropagationStopped(): boolean {
    return this._propagationStopped;
  }

  /**
   * 此事件上是否调用过 `stopImmediatePropagation()`。供
   * 分发器使用。
   * @internal
   * @returns 立即传播已被停止时为 true。
   */
  _isImmediatePropagationStopped(): boolean {
    return this.didStopImmediatePropagation();
  }

  /**
   * 供子类在每个处理函数触发前执行按节点设置的钩子。
   * 默认是空操作。
   * @param _target - 下一个监听器所属的节点。
   */
  _prepareForTarget(_target: EventTarget): void {}
}

/**
 * 组件树中可接收事件的节点：其父节点以及
 * 按事件类型划分的处理器映射。
 */
export type EventTarget = {
  parentNode: EventTarget | undefined;
  _eventHandlers?: Record<string, unknown>;
};
