// UI/TUI/src/ink/hooks/useDeclaredCursor.ts
import { type RefCallback, useCallback, useContext, useLayoutEffect, useRef } from 'react';

import {
  CursorDeclarationContext,
  NativeCursorContext,
} from '../components/cursor-declaration-context';
import type { DOMElement } from '../dom';

/**
 * 声明每帧之后终端光标应停驻的位置。
 *
 * 终端模拟器在物理光标位置渲染输入法预编辑文本，而屏幕阅读器 / 屏幕放大镜
 * 会跟踪原生光标——因此将其停在文本输入的插入符处，能让 CJK 输入内联显示，
 * 并让无障碍工具跟随输入。
 *
 * 返回一个 ref 回调，挂载到包含输入的 Box 上。声明的 (line, column) 相对于
 * 该 Box 的 nodeCache 矩形（由 renderNodeToOutput 填充）解释。
 *
 * 时序：ref 挂载和 useLayoutEffect 都在 React 的布局阶段声明——在
 * resetAfterCommit 调用 scheduleRender 之后。scheduleRender 通过
 * queueMicrotask 延迟 onRender，因此 onRender 在布局 effect 提交之后运行，
 * 并在第一帧读到新鲜声明（没有一键滞后）。测试环境使用 onImmediateRender
 * （同步、无微任务），因此测试通过在渲染后显式调用 ink.onRender() 来补偿。
 * @param options - 声明的光标目标：`line` 和 `column` 给出相对于节点的位置，
 *   `active` 控制声明是被设置还是清除。`visible` 让文本输入启用原生插入符；
 *   除非启用无障碍模式，焦点锚点保持隐藏。`hideOnIdle` 在移动期间显示结构
 *   焦点锚点，静止 500 ms 后隐藏它们，并保留终端的原始样式。
 * @returns 要挂载到包含输入的 Box 上的 ref 回调。
 */
export function useDeclaredCursor(options: {
  line: number;
  column: number;
  active: boolean;
  visible?: boolean;
  hideOnIdle?: boolean;
}): RefCallback<DOMElement> {
  const { line, column, active, visible = false, hideOnIdle = false } = options;
  const setCursorDeclaration = useContext(CursorDeclarationContext);
  const nodeRef = useRef<DOMElement | null>(null);

  const setNode = useCallback<RefCallback<DOMElement>>(
    (node) => {
      nodeRef.current = node;
      if (node === null) return;
      // store 驱动的编辑器层可以在调用方布局之后附加
      // 副作用，因此节点一挂载就认领其光标。
      if (active) {
        setCursorDeclaration({ relativeX: column, relativeY: line, node, visible, hideOnIdle });
      }
      // React 19 将此清理绑定到附加的节点。被撤回的编辑器
      // 绝不能擦除已经接管此 ref 的行内节点。
      return () => {
        setCursorDeclaration(null, node);
        if (nodeRef.current === node) nodeRef.current = null;
      };
    },
    [active, column, line, setCursorDeclaration, hideOnIdle, visible],
  );

  // 激活时无条件设置。未激活时按条件清除
  // （仅当当前声明的节点属于我们时）。节点身份检查
  // 处理两个风险：
  //   1. 其他地方一个被 memo() 化的活动实例（例如……中的搜索输入
  //      记忆化的 Footer）在此提交中不重新渲染——不活动的
  //      此处实例重新渲染不得覆盖它。
  //   2. 同级交接（菜单焦点在列表项之间移动）——当
  //      焦点移动方向与兄弟顺序相反，新变为非活动的项的
  //      effect 在新激活项的 set 之后运行。没有节点
  //      它会破坏的检查。
  // 无依赖数组：每次提交都必须重新声明，以便活动实例
  // 在另一个实例的卸载清理之后重新声明该声明，或
  // 兄弟交接将其置空。
  useLayoutEffect(() => {
    const node = nodeRef.current;
    if (active && node) {
      setCursorDeclaration({ relativeX: column, relativeY: line, node, visible, hideOnIdle });
    } else {
      setCursorDeclaration(null, node);
    }
  });

  // 在 hook 卸载时也撤回：其 ref 可能存活于一个独立
  // 尚未分离的已提交编辑器层。
  useLayoutEffect(() => {
    return () => {
      setCursorDeclaration(null, nodeRef.current);
    };
  }, [setCursorDeclaration]);

  return setNode;
}

/** 在 TTY 渲染器中使用原生插入符，在快照中保留已绘制的插入符。 */
export function useNativeCursor(): boolean {
  return useContext(NativeCursorContext);
}
