// UI/TUI/src/components/messages/AssistantTextMessage.tsx
import React from 'react';

import { BLACK_CIRCLE } from '../../terminal-utils/figures';
import { Box, NoSelect, Text } from '../../ui';
import { Markdown } from '../Markdown';

type Props = {
  text: string;
  /** 添加消息之间的顶部外边距。 */
  marginTopOnTurn: boolean;
  /** 消息选择模式高亮。 */
  isSelected?: boolean;
  /** 该行独立展开（持久的悬停灰色背景）。 */
  isExpanded?: boolean;
};

/**
 * 助手文本消息：项目符号 + markdown 正文。
 *
 * 有意不可点击：transcript 是阅读材料，鼠标在其中的职责是选择文本
 * （用户反馈——行悬停着色和折叠切换是噪音，而非可用的交互）。
 */
export function AssistantTextMessage({
  text,
  marginTopOnTurn,
  isSelected = false,
  isExpanded = false,
}: Props): React.ReactNode {
  return (
    <Box
      alignItems="flex-start"
      flexDirection="row"
      justifyContent="space-between"
      marginTop={marginTopOnTurn ? 1 : 0}
      width="100%"
      backgroundColor={
        isSelected
          ? 'messageActionsBackground'
          : isExpanded
            ? 'userMessageBackgroundHover'
            : undefined
      }
    >
      <Box flexDirection="row">
        <NoSelect fromLeftEdge minWidth={2}>
          <Text color={isSelected ? 'suggestion' : 'text'}>{BLACK_CIRCLE}</Text>
        </NoSelect>
        <Box flexDirection="column">
          <Markdown>{text}</Markdown>
        </Box>
      </Box>
    </Box>
  );
}
