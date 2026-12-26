// UI/TUI/src/ink/components/app-context.ts
import { createContext } from 'react';

/**
 * Ink 应用的退出处理程序与输出流。
 */
export type Props = {
  /** 提供给此应用渲染调用的输出流。 */
  readonly stdout: NodeJS.WriteStream;
  /**
   * 退出（卸载）整个 Ink 应用。
   */
  readonly exit: (error?: Error) => void;
};

/**
 * 渲染器及其后代共享的 App 级服务。
 */
const AppContext = createContext<Props>({
  stdout: process.stdout,
  exit() {},
});

AppContext.displayName = 'InternalAppContext';

export { AppContext };
