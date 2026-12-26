// UI/TUI/src/ink/hooks/useTerminalSize.ts
import { useContext } from 'react';

import { type TerminalSize, TerminalSizeContext } from '../components/TerminalSizeContext';

/** 来自 Ink 应用外壳的终端尺寸。
 * @returns 当前终端尺寸。
 */
export function useTerminalSize(): TerminalSize {
  const size = useContext(TerminalSizeContext);

  if (!size) {
    throw new Error('useTerminalSize must be used within an Ink App component');
  }

  return size;
}
