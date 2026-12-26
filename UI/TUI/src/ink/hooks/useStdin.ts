// UI/TUI/src/ink/hooks/useStdin.ts
import { useContext } from 'react';

import { type Props, StdinContext } from '../components/stdin-context';

/**
 * 暴露来自 `StdinContext` 的 stdin 流和原始模式辅助函数的 React hook。
 * @returns `StdinContext` 值。
 */
const useStdin = (): Props => useContext(StdinContext);
export { useStdin };
