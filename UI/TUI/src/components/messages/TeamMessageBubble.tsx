// UI/TUI/src/components/messages/TeamMessageBubble.tsx
import React from 'react';

import { t } from '../../i18n';
import { stringWidth } from '../../ink/string-width';
import { Box, Text } from '../../ui';

type Props = {
  /** 发送方团队成员的名称。 */
  sender: string;
  text: string;
  /** 添加轮次之间的顶部外边距。 */
  marginTopOnTurn: boolean;
  /** 消息选择模式高亮。 */
  isSelected?: boolean;
};

const MARK = '* ';

/**
 * 投递到本会话的 Agent Teams 对等消息：一行代理色调的 `✉ <sender>`，
 * 随后是带悬挂缩进的纯文本正文——它
 * 与人类加粗的 `❯` 提示在日志中角色相同，但读起来有所区分。
 * 正文在自身的 flex 列中换行，因此能适配任何承载它的列
 * （主列表、子场景的带内边距页面、与工作台的拆分视图）。
 */
export function TeamMessageBubble({
  sender,
  text,
  marginTopOnTurn,
  isSelected = false,
}: Props): React.ReactNode {
  return (
    <Box
      flexDirection="column"
      marginTop={marginTopOnTurn ? 1 : 0}
      backgroundColor={isSelected ? 'messageActionsBackground' : undefined}
      paddingRight={1}
    >
      <Text color="toolDotTask" wrap="truncate-end">
        {MARK}
        <Text bold>{sender}</Text>
        <Text dimColor>{` | ${t('team-message-label')}`}</Text>
      </Text>
      <Box flexDirection="row">
        <Box width={stringWidth(MARK)} flexShrink={0} />
        <Box flexGrow={1} flexShrink={1}>
          <Text wrap="wrap">{text}</Text>
        </Box>
      </Box>
    </Box>
  );
}
