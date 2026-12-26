// UI/TUI/src/ink/hooks/useInput.ts
import { useEffect, useLayoutEffect, useRef } from 'react';

import type { InputEvent, Key } from '../events/input-event';
import { isInputSuppressed } from '../input-suppression';
import { useStdin } from './useStdin';

type Handler = (input: string, key: Key, event: InputEvent) => void;

type EventCallback<T extends (...args: never[]) => unknown> = T;

function useEventCallback<T extends (...args: never[]) => unknown>(fn: T): EventCallback<T> {
  const callbackRef = useRef(fn);
  useLayoutEffect(() => {
    callbackRef.current = fn;
  }, [fn]);
  return useRef(((...args: Parameters<T>) => callbackRef.current(...args)) as T).current;
}

type Options = {
  /**
   * 启用或禁用用户输入的捕获。
   * 当同时使用多个 useInput 钩子时很有用，可避免多次处理同一输入。
   *
   * @default true
   */
  isActive?: boolean;

  /**
   * 注册在所有已附加的监听器之前，而不是排在它们
   * 后面。否则监听器顺序就是挂载顺序，而 React 会先运行子组件
   * 的 effect 再运行父组件的——因此必须通过 `stopImmediatePropagation()`
   * 遮蔽子组件绑定的父组件，在首次挂载时会排在
   * 该子组件后面，只有子组件重新挂载后才排到它前面。
   * 挂载时读取一次。
   *
   * @default false
   */
  prepend?: boolean;
};

/**
 * 此 hook 用于处理用户输入。
 * 它比使用 `StdinContext` 并监听 `data` 事件更方便。
 * 用户输入时，传给 `useInput` 的回调会针对每个字符调用。
 * 但若用户粘贴的文本多于一个字符，回调只会被调用一次，整个字符串作为 `input` 传入。
 *
 * ```
 * import {useInput} from 'ink';
 *
 * const UserInput = () => {
 *   useInput((input, key) => {
 *     if (input === 'q') {
 *       // 退出程序
 *     }
 *
 *     if (key.leftArrow) {
 *       // 按下左方向键
 *     }
 *   });
 *
 *   return …
 * };
 * ```
 * @param inputHandler - 对每次用户输入调用，参数为输入字符串、
 *   解析后的按键标志以及来源事件。
 * @param options - hook 选项；`isActive: false` 禁用输入捕获。
 */
const useInput = (inputHandler: Handler, options: Options = {}): void => {
  const { setRawMode, internal_exitOnCtrlC, internal_eventEmitter } = useStdin();

  // 使用 useLayoutEffect（而非 useEffect），使 raw 模式在 React 提交阶段
  // 同步启用，早于 render() 返回。若用 useEffect，raw
  // 模式设置会通过 React 调度器推迟到下一个事件循环 tick，
  // 使终端停留在 cooked 模式——按键回显且光标
  // 在 effect 触发前保持可见。
  useLayoutEffect(() => {
    if (options.isActive === false) {
      return;
    }

    setRawMode(true);

    return () => {
      setRawMode(false);
    };
  }, [options.isActive, setRawMode]);

  // 挂载时只注册一次监听器，使其在 EventEmitter 中的槽位
  // 监听器数组是稳定的。如果 isActive 在 effect 的依赖中，
  // 监听器会在 false→true 时重新追加，从而移到其他监听器之后
  // 在未激活期间注册的 —— 破坏
  // stopImmediatePropagation() 顺序。回调 ref 在……中更新
  // 布局阶段，使提交后的按键能看到本次渲染的处理程序。
  const handleData = useEventCallback((event: InputEvent) => {
    if (options.isActive === false) {
      return;
    }
    // 交接后窗口（外部编辑器恢复）：字节突发，
    // stdin 恢复后 tty 立即交付的是终端杂讯，不是
    // 按键——在此丢弃它，使任何监听器都看不到（一个游离的 ESC 会
    // 通过 Chat/PromptInput 转义处理清除提示）。
    if (isInputSuppressed()) {
      return;
    }
    const { input, key } = event;

    // 如果应用不应在 Ctrl+C 时退出，则让输入监听器处理它
    // 注意：发出事件时 discreteUpdates 在 App 层调用，
    // 因此所有监听器已处于高优先级更新上下文中。
    if (!(input === 'c' && key.ctrl) || !internal_exitOnCtrlC) {
      inputHandler(input, key, event);
    }
  });

  // 挂载时的值，按该选项的约定：后续变化不得
  // 重新注册监听器并移动其槽位。
  const prepend = useRef(options.prepend === true).current;
  useEffect(() => {
    if (prepend) internal_eventEmitter?.prependListener('input', handleData);
    else internal_eventEmitter?.on('input', handleData);

    return () => {
      internal_eventEmitter?.removeListener('input', handleData);
    };
  }, [internal_eventEmitter, handleData]);
};

export { useInput };
