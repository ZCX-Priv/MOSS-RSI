// UI/TUI/src/ink/components/stdin-context.ts
import { createContext } from 'react';

import { EventEmitter } from '../events/emitter';
import type { TerminalQuerier } from '../terminal-querier';

/**
 * `StdinContext` 值：stdin 流加上 Ink 围绕它提供的原始模式
 * 和 Ctrl+C 处理辅助函数。
 */
export type Props = {
  /**
   * 通过 `options.stdin` 传给 `render()` 的 stdin 流，默认为 `process.stdin`。当你的应用需要处理用户输入时很有用。
   */
  readonly stdin: NodeJS.ReadStream;

  /**
   * Ink 通过自身的 `<StdinContext>` 暴露此函数以便处理 Ctrl+C，因此应使用 Ink 的 `setRawMode` 而不是 `process.stdin.setRawMode`。
   * 如果传给 Ink 的 `stdin` 流不支持 setRawMode，此函数不执行任何操作。
   */
  readonly setRawMode: (value: boolean) => void;

  /**
   * 一个布尔标志，决定当前 `stdin` 是否支持 `setRawMode`。使用 `setRawMode` 的组件可能想利用 `isRawModeSupported`，在不支持 raw 模式的环境中优雅回退。
   */
  readonly isRawModeSupported: boolean;

  readonly internal_exitOnCtrlC: boolean;

  readonly internal_eventEmitter: EventEmitter;

  /** 查询终端并等待响应（DECRQM、OSC 11 等）。
   *  仅在永不触达的默认上下文值中为 null。 */
  readonly internal_querier: TerminalQuerier | null;
};

/**
 * `StdinContext` 是一个 React context，用于暴露输入流。
 */

const StdinContext = createContext<Props>({
  stdin: process.stdin,

  internal_eventEmitter: new EventEmitter(),
  setRawMode() {},
  isRawModeSupported: false,

  internal_exitOnCtrlC: true,
  internal_querier: null,
});

StdinContext.displayName = 'InternalStdinContext';

export { StdinContext };
