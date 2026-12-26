// UI/TUI/src/components/PromptEditor.tsx
import React from 'react';

import type { Color } from '../ink/styles';
import type { Theme } from '../theme';
import { Box, Text, useTerminalSize } from '../ui';
import { usePageInset } from './PageMargin';

/**
 * 全屏草稿编辑的挂载层。编辑状态（value/caret/选区/折叠）全部住在
 * PromptInput 内部，展开视图却必须盖住整棵 Chat 树的每个后绘兄弟
 * （StatusLine、OverlayAbove、TooltipLayer）——渲染器按树序绘制，
 * absolute 浮层只有作为根 Box 的最后一个孩子才天然压过一切
 * （TooltipLayer 的同款契约）。PromptInput 因此把展开视图的 React
 * 节点发布到这个 module 级 store，`PromptEditorLayer`（挂在 Chat 根
 * Box 末尾）订阅并渲染；节点是 PromptInput 每次渲染的新鲜闭包，
 * 命中/拖拽/按钮 handler 无需任何额外的状态同步管道。
 *
 * 节点写入用 useInsertionEffect；sink 经 store 独立提交。光标在
 * PromptInput 的 layout effect 与编辑区 ref 挂载时声明，编辑层
 * 稍后挂载也能在首帧接管光标。
 */

type EditorNode = React.ReactNode | null;

let editorNode: EditorNode = null;
const listeners = new Set<() => void>();

/** 发布（或用 null 撤回）全屏编辑器子树。 */
export function setPromptEditorNode(node: EditorNode): void {
  if (node === editorNode) return;
  editorNode = node;
  for (const listener of listeners) listener();
}

function subscribe(callback: () => void): () => void {
  listeners.add(callback);
  return () => {
    listeners.delete(callback);
  };
}

function snapshot(): EditorNode {
  return editorNode;
}

function openSnapshot(): boolean {
  return editorNode !== null;
}

/** 全屏草稿编辑器当前是否已发布（打开）。 */
export function usePromptEditorOpen(): boolean {
  return React.useSyncExternalStore(subscribe, openSnapshot);
}

/**
 * 全屏汇，挂载一次，位于 Chat 根 Box 的最末尾。
 * 绝对覆盖层是 `opaque` 的，因此其内边距/空白单元格绝不会
 * 透出被覆盖的转录本；它还会吞掉误点，使
 * 下方的对话不会对原本发给编辑器的点击作出反应。
 */
export function PromptEditorLayer(): React.ReactNode {
  const node = React.useSyncExternalStore(subscribe, snapshot);
  // 全出血覆盖：在 PageMargin 下 Chat 根框起始于
  // 内容原点，因此编辑器必须延伸到页面边距，直到
  // 终端边缘——编辑器是全屏表面，而
  // 边距条必须被覆盖，而不是让转录区
  // 透出。
  const inset = usePageInset();
  const size = useTerminalSize();
  if (node === null) return null;
  return (
    <Box
      position="absolute"
      top={-inset.y}
      left={-inset.x}
      width={size.columns + 2 * inset.x}
      height={size.rows + 2 * inset.y}
      flexDirection="column"
      flexShrink={0}
      overflow="hidden"
      backgroundColor="inputBackground"
      opaque
      onClick={(event) => {
        event.stopImmediatePropagation();
      }}
    >
      {node}
    </Box>
  );
}

/**
 * 编辑器界面（chrome）中的鼠标友好胶囊按钮（发送 / 折叠 / ⤢ 关闭入口）。
 * 悬停时切换底色，使入口一目了然——与 transcript 的可点击行及
 * 会话浏览器的菜单项相同的交互语言。
 */
export function EditorButton({
  label,
  hint,
  onClick,
  primary,
  accent,
}: {
  /** Button text, e.g. `⏎ 发送`. */
  label: string;
  /** 胶囊内的暗色尾部提示，例如 `Ctrl+Enter`。 */
  hint?: string;
  onClick: () => void;
  /** 填充变体（主操作）；默认为描边外观。 */
  primary?: boolean;
  /** 填充变体的强调主题 token / 原始颜色。 */
  accent?: keyof Theme | Color;
}): React.ReactNode {
  const [hovered, setHovered] = React.useState(false);
  const text = hint === undefined ? ` ${label} ` : ` ${label} ${hint} `;
  return (
    <Box
      flexShrink={0}
      backgroundColor={
        primary
          ? hovered
            ? 'userMessageBackgroundHover'
            : (accent ?? 'accent')
          : hovered
            ? 'userMessageBackgroundHover'
            : undefined
      }
      onClick={(event) => {
        event.stopImmediatePropagation();
        onClick();
      }}
      onMouseEnter={() => {
        setHovered(true);
      }}
      onMouseLeave={() => {
        setHovered(false);
      }}
    >
      <Text
        bold={primary || hovered}
        color={primary && !hovered ? 'inverseText' : undefined}
        dimColor={!primary && !hovered}
      >
        {text}
      </Text>
    </Box>
  );
}
