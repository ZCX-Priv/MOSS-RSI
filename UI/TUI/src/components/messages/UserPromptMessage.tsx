// UI/TUI/src/components/messages/UserPromptMessage.tsx
import React from 'react';

import type { ClickEvent } from '../../ink/events/click-event';
import { stringWidth } from '../../ink/string-width';
import { wrapWidth } from '../../sessions/format';
import { POINTER } from '../../terminal-utils/figures';
import { Box, Text, useTerminalSize } from '../../ui';

type Props = {
  text: string;
  /** 添加轮次之间的顶部外边距。 */
  marginTopOnTurn: boolean;
  /** 消息选择模式高亮。 */
  isSelected?: boolean;
  onClick?(event: ClickEvent): void;
};

/**
 * 用户提示气泡：`❯ text` 以粗体 userPromptLabel 色调显示，无背景
 * 填充（用户回合获得独特的粗体色调 ——
 * 当前主题经 kernel 轮换的品牌色 —— 使其与
 * assistant 文本区分开；仅选区模式绘制高亮）。
 */
export function UserPromptMessage({
  text,
  marginTopOnTurn,
  isSelected = false,
  onClick,
}: Props): React.ReactNode {
  const { columns } = useTerminalSize();
  const promptPrefix = `${POINTER} `;
  const prefixWidth = stringWidth(promptPrefix);
  // 在这里换行，而不是让 Ink 对整个 Text 节点换行。Ink 会启动一个
  // 列零处的自动续行，而提示需要悬挂
  // 为显式换行和基于宽度的可视行都缩进。
  // 为 ScrollBox 边缘/滚动条留出少量安全边距。Text
  // 下方节点已显式换行，因此它们绝不能再被换行
  // Ink；再次换行会把续行移回第零列。
  const lines = wrapWidth(text, Math.max(1, columns - prefixWidth - 3));
  const continuationIndent = ' '.repeat(prefixWidth);
  // 此处故意不设悬停 tooltip：消息已预先换行，因此每一
  // 视觉行已在屏幕上——浮层只会重复可见的
  // 文本，更糟的是卡片会替换它覆盖的单元格，因此拖拽复制
  // 越过它会产出 tooltip 片段而不是消息。

  return (
    <Box
      flexDirection="column"
      marginTop={marginTopOnTurn ? 1 : 0}
      backgroundColor={isSelected ? 'messageActionsBackground' : undefined}
      paddingRight={1}
      onClick={onClick}
    >
      {lines.map((line, index) => (
        <Text key={index} color="userPromptLabel" bold wrap="truncate-end">
          {index === 0 ? `${POINTER} ` : continuationIndent}
          {line}
        </Text>
      ))}
    </Box>
  );
}
