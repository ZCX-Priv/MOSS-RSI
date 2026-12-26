// UI/TUI/src/ink/useTerminalNotification.ts
import { createContext } from 'react';

import { type Progress } from './terminal';

type WriteRaw = (data: string) => void;

/**
 * 提供原始终端写入函数的 React context。在
 * TerminalWriteProvider 挂载之前为 null。
 */
export const TerminalWriteContext = createContext<WriteRaw | null>(null);

/**
 * TerminalWriteContext 的 React provider 组件。
 */
export const TerminalWriteProvider = TerminalWriteContext.Provider;
