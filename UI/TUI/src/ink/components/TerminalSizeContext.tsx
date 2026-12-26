// UI/TUI/src/ink/components/TerminalSizeContext.tsx
import { createContext } from 'react';
export type TerminalSize = {
  columns: number;
  rows: number;
  /** 真实屏幕视口的行数。收窄表面（PageMargin、
   *  侧边栏列和宿主）会为布局计算缩小 `rows`，但
   *  会原样转发外层的 `screenRows`，因此视口可见性
   *  逻辑（useTerminalViewport → useAnimationFrame）仍然基于终端
   *  实际显示的屏幕进行测量。根提供者将其保留为
   *  undefined，消费者回退到 `rows`。 */
  screenRows?: number;
};
export const TerminalSizeContext = createContext<TerminalSize | null>(null);
