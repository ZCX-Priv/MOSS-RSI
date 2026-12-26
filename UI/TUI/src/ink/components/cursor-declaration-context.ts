// UI/TUI/src/ink/components/cursor-declaration-context.ts
import { createContext } from 'react';

import type { DOMElement } from '../dom';

/**
 * 声明的光标停放位置：一个节点加上其中终端光标
 * 应停留的行和列。
 */
export type CursorDeclaration = {
  /** 声明节点内的显示列（终端单元格宽度） */
  readonly relativeX: number;
  /** 在声明节点内的行号 */
  readonly relativeY: number;
  /** yoga 布局提供绝对原点的 ink-box DOMElement */
  readonly node: DOMElement;
  /** 显示原生光标；仅用于无障碍的焦点锚点则省略。 */
  readonly visible?: boolean;
  /**
   * 此焦点锚点移动时显示原生光标，静止 500 ms 后
   * 隐藏。文本输入省略此项，以使其插入符保持可见。
   */
  readonly hideOnIdle?: boolean;
};

/**
 * 声明光标位置的设置函数。
 *
 * 可选的第二个参数使 `null` 成为条件清除：
 * 仅当当前声明的节点匹配
 * `clearIfNode` 时才清除声明。这使该 hook 对兄弟组件
 * （例如列表项）在彼此之间转移焦点时是安全的——如果没有
 * 节点检查，新失去焦点的项的清除操作可能会覆盖
 * 新获得焦点的兄弟项的设置，具体取决于 layout-effect 顺序。
 */
export type CursorDeclarationSetter = (
  declaration: CursorDeclaration | null,
  clearIfNode?: DOMElement | null,
) => void;

/**
 * 向子孙提供光标声明设置器的 React context。
 */
const CursorDeclarationContext = createContext<CursorDeclarationSetter>(() => {});

export { CursorDeclarationContext };

/** 已挂载的渲染器能否显示原生终端光标。 */
export const NativeCursorContext = createContext(false);
