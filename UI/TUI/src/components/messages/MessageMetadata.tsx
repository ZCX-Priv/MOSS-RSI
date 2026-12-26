// UI/TUI/src/components/messages/MessageMetadata.tsx
import React from 'react';

import { Box } from '../../ink/components/Box';
import { stringWidth } from '../../ink/string-width';
import { ThemedText as Text } from '../design-system/ThemedText';

type Props = {
  /** 助手消息事件的挂钟毫秒时间。 */
  timestamp?: number;
  /** 显示在时间旁的模型 id（会话模型）。 */
  model: string;
};

/**
 * 记录模式元数据行：`HH:MM · model`，在助手文本上方右对齐，
 * 折叠为一行。
 */
export function MessageMetadata({ timestamp, model }: Props): React.ReactNode {
  if (timestamp === undefined) return null;

  const formatted = new Date(timestamp).toLocaleTimeString('en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  const text = `${formatted} | ${model}`;
  return (
    <Box minWidth={stringWidth(text)}>
      <Text dimColor>{text}</Text>
    </Box>
  );
}
