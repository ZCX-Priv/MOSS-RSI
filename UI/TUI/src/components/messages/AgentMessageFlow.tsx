// UI/TUI/src/components/messages/AgentMessageFlow.tsx
import React from 'react';

import { t } from '../../i18n';
import { Box, Text } from '../../ui';
import type { AgentMessageView } from './agent-team';
import {
  agentMessagePartyLabel,
  agentMessageStateColor,
  agentMessageStateText,
  agentMessageViaText,
} from './TranscriptLeaves';

function partyLabels(
  message: AgentMessageView,
  selfAgentId: string,
): { from?: string; to?: string } {
  return {
    from: agentMessagePartyLabel(message.from, selfAgentId, message.parentSessionId),
    to: agentMessagePartyLabel(message.to, selfAgentId, message.parentSessionId),
  };
}

/**
 * Detail Messages 页面的一行：发送方、目标、正文、传输方式、
 * 状态和 sourceRef，最新的在最后。缺少任一端点时显示
 * 未知关系行且不显示箭头。
 */
export function AgentMessageFlowRow({
  message,
  selfAgentId,
}: {
  message: AgentMessageView;
  selfAgentId: string;
}): React.ReactNode {
  const { from, to } = partyLabels(message, selfAgentId);
  const known = from !== undefined && to !== undefined;
  const stateColor = agentMessageStateColor(message.state);
  return (
    <Box flexDirection="column">
      <Box flexDirection="row" gap={1}>
        <Text color="accent">{'<>'}</Text>
        {known ? (
          <Text bold wrap="truncate-end">
            {t('agent-message-from-to', { from: from!, to: to! })}
          </Text>
        ) : (
          <Text bold italic dimColor>
            {t('agent-message-unknown-target')}
          </Text>
        )}
        <Text dimColor>|</Text>
        <Text color={stateColor}>{agentMessageStateText(message.state)}</Text>
      </Box>
      <Box paddingLeft={2}>
        <Text wrap="wrap">{message.text}</Text>
      </Box>
      <Box paddingLeft={2} flexDirection="row" gap={1}>
        <Text dimColor>{agentMessageViaText(message.via)}</Text>
        {message.intentId !== undefined && (
          <>
            <Text dimColor>|</Text>
            <Text dimColor wrap="truncate-end">
              {message.intentId}
            </Text>
          </>
        )}
        {message.sourceRef !== undefined && (
          <>
            <Text dimColor>|</Text>
            <Text dimColor wrap="truncate-end">
              {message.sourceRef}
            </Text>
          </>
        )}
      </Box>
      {message.state === 'unknown' && (
        <Box paddingLeft={2}>
          <Text dimColor italic>
            {t('agent-message-no-delivery-fact')}
          </Text>
        </Box>
      )}
    </Box>
  );
}

/**
 * 在 agent 的仪表板卡片下方，将最新消息显示为一行暗色的
 * `⇄ from → to · state`（不显示未读数：那是面板徽章的职责）。
 */
export function AgentMessagesSummary({
  messages,
  selfAgentId,
}: {
  messages: readonly AgentMessageView[];
  selfAgentId: string;
}): React.ReactNode {
  const last = messages[messages.length - 1];
  if (last === undefined) return null;
  const { from, to } = partyLabels(last, selfAgentId);
  const known = from !== undefined && to !== undefined;
  return (
    <Box flexDirection="row" gap={1} paddingLeft={2}>
      <Text color="accent">{'<>'}</Text>
      {known ? (
        <Text dimColor wrap="truncate-end">
          {t('agent-message-from-to', { from: from!, to: to! })}
        </Text>
      ) : (
        <Text dimColor italic wrap="truncate-end">
          {t('agent-message-unknown-target')}
        </Text>
      )}
      <Text dimColor>|</Text>
      <Text color={agentMessageStateColor(last.state)}>{agentMessageStateText(last.state)}</Text>
    </Box>
  );
}
