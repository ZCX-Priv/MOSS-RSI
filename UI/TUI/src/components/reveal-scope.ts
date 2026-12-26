// UI/TUI/src/components/reveal-scope.ts
import { createContext, useContext } from 'react';

/**
 * 哪个 Chat 根拥有一个 reveal key。`smoothReveal.ts` 中的 reveal 表是模块级的
 * （transcript 的 memo/height 管线在渲染期间读取它们），因此同一进程中的第二个
 * Chat 根——插件重组或重新挂载会构建带有自身行 id 的新树——否则会共享它们：
 * 一个根中的重新绑定会清除另一个根中已完成的 key，并重新打字机式输出其历史。
 *
 * `undefined` 是共享作用域：未挂载 Chat provider 而挂载 transcript 的脚本和测试
 * 保持单根行为和裸 key。
 */
export const RevealScopeContext = createContext<string | undefined>(undefined);

/** 调用组件的 Chat 根作用域（在 provider 之外为 `undefined`）。 */
export function useRevealScope(): string | undefined {
  return useContext(RevealScopeContext);
}
