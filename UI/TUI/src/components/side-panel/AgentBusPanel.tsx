// UI/TUI/src/components/side-panel/AgentBusPanel.tsx
// 侧栏「智能体」面板（对齐 WebUI 右侧栏 agents 标签 = AgentBusPanel）：
// 成员树 + 通信消息 + 白板规则；支持按成员过滤消息、终止运行中的子代理。
import React from 'react';

import { t } from '../../i18n';
import type { WheelEvent } from '../../ink/events/wheel-event';
import { stringWidth } from '../../ink/string-width';
import { truncateWidth } from '../../sessions/format';
import { Box, Text } from '../../ui';
import type { PanelAgentBusMember } from '../../view/contracts/channel-panels';
import { Divider } from '../design-system/Divider';
import { useSidePanelChannel } from './SidePanelRuntimeContext';
import type { PanelProps } from './types';
import { usePanelInput } from './usePanelInput';

/** 状态标记：ASCII 单字符（沿用项目字形纪律）。 */
function statusMark(status: string): {
  readonly glyph: string;
  readonly color: 'success' | 'error' | 'warning' | 'inactive';
} {
  if (status === 'running' || status === 'starting') return { glyph: '*', color: 'success' };
  if (status === 'completed') return { glyph: '+', color: 'inactive' };
  if (status === 'failed') return { glyph: 'x', color: 'error' };
  return { glyph: '-', color: 'inactive' };
}

/** 按父子关系展开成员树（父节点不在名册里的当根；防环）。 */
function flattenMembers(
  members: readonly PanelAgentBusMember[],
): readonly { readonly member: PanelAgentBusMember; readonly depth: number }[] {
  const bySession = new Map<string, PanelAgentBusMember>();
  for (const member of members) bySession.set(member.sessionId, member);
  const children = new Map<string, PanelAgentBusMember[]>();
  const roots: PanelAgentBusMember[] = [];
  for (const member of members) {
    const parent =
      member.parentSessionId !== undefined ? bySession.get(member.parentSessionId) : undefined;
    if (parent === undefined || parent.sessionId === member.sessionId) {
      roots.push(member);
      continue;
    }
    const list = children.get(parent.sessionId) ?? [];
    list.push(member);
    children.set(parent.sessionId, list);
  }
  const out: { member: PanelAgentBusMember; depth: number }[] = [];
  const visited = new Set<string>();
  const visit = (member: PanelAgentBusMember, depth: number): void => {
    if (visited.has(member.sessionId)) return;
    visited.add(member.sessionId);
    out.push({ member, depth: Math.min(depth, 6) });
    for (const child of children.get(member.sessionId) ?? []) visit(child, depth + 1);
  };
  for (const root of roots) visit(root, 0);
  for (const member of members) visit(member, 0);
  return out;
}

export function AgentBusPanel({ width, height, focused, visible }: PanelProps): React.ReactNode {
  const channel = useSidePanelChannel();
  const panelData = channel.panelData;
  const [area, setArea] = React.useState<'members' | 'messages'>('members');
  const [selectedMember, setSelectedMember] = React.useState(0);
  const [messageScroll, setMessageScroll] = React.useState(0);
  const [filterAgent, setFilterAgent] = React.useState<string | null>(null);

  React.useEffect(() => {
    if (!visible || panelData === undefined) return;
    void panelData.refreshAgentBus();
  }, [visible, panelData, channel.sessionId]);

  const bus = panelData?.agentBus;
  const members = React.useMemo(() => flattenMembers(bus?.members ?? []), [bus?.members]);
  const running = (bus?.members ?? []).filter(
    (item) => item.status === 'running' || item.status === 'starting',
  ).length;
  const filteredMessages = React.useMemo(() => {
    const list = bus?.messages ?? [];
    const filtered =
      filterAgent === null
        ? list
        : list.filter((item) => item.fromAgentId === filterAgent || item.toAgentId === filterAgent);
    return filtered.slice(-200);
  }, [bus?.messages, filterAgent]);
  const boardRules = bus?.boardRules ?? [];

  const contentWidth = Math.max(10, width - 2);
  const innerHeight = Math.max(1, height - 1);
  const safeSelected = members.length === 0 ? 0 : Math.min(selectedMember, members.length - 1);
  const boardRows = Math.min(boardRules.length, 2);
  const fixedRows = 2 + boardRows + 2; // 顶部摘要 + 白板 + 两个 Divider
  const remaining = Math.max(2, innerHeight - fixedRows);
  const membersBudget = Math.max(
    1,
    Math.min(Math.max(1, members.length), Math.max(1, Math.floor(remaining / 2))),
  );
  const messagesBudget = Math.max(1, remaining - membersBudget - 1);

  const maxMessageScroll = Math.max(0, filteredMessages.length - messagesBudget);
  const clampedScroll = Math.min(messageScroll, maxMessageScroll);

  usePanelInput(
    (input, key) => {
      if (key.escape === true) return false;
      if (key.tab === true) {
        setArea((current) => (current === 'members' ? 'messages' : 'members'));
        return true;
      }
      if (key.upArrow === true) {
        if (area === 'members') {
          setSelectedMember((index) => Math.max(0, Math.min(index, members.length - 1) - 1));
        } else {
          setMessageScroll((current) => Math.max(0, Math.min(maxMessageScroll, current - 1)));
        }
        return true;
      }
      if (key.downArrow === true) {
        if (area === 'members') {
          setSelectedMember((index) =>
            Math.max(0, Math.min(index + 1, Math.max(0, members.length - 1))),
          );
        } else {
          setMessageScroll((current) => Math.min(maxMessageScroll, current + 1));
        }
        return true;
      }
      if (key.pageUp === true) {
        setMessageScroll((current) => Math.max(0, current - Math.max(1, messagesBudget - 1)));
        return true;
      }
      if (key.pageDown === true) {
        setMessageScroll((current) =>
          Math.min(maxMessageScroll, current + Math.max(1, messagesBudget - 1)),
        );
        return true;
      }
      if (key.return_ === true) {
        const item = members[safeSelected]?.member;
        if (area === 'members' && item !== undefined) {
          setFilterAgent((current) => (current === item.agentId ? null : item.agentId));
          setMessageScroll(Number.MAX_SAFE_INTEGER);
          setArea('messages');
        }
        return true;
      }
      if (input === 'k' && !key.ctrl && !key.meta) {
        const item = members[safeSelected]?.member;
        if (
          item !== undefined &&
          item.agentId !== 'main' &&
          (item.status === 'running' || item.status === 'starting')
        ) {
          void panelData?.cancelSubagent(item.sessionId);
        }
        return true;
      }
      if (input === 'c' && !key.ctrl && !key.meta) {
        setFilterAgent(null);
        return true;
      }
      if (input === 'r' && !key.ctrl && !key.meta) {
        void panelData?.refreshAgentBus();
        return true;
      }
      return false;
    },
    { active: focused && visible },
  );

  if (panelData === undefined) {
    return (
      <Box paddingX={1} width={width} height={height}>
        <Text dimColor wrap="truncate-end">
          {t('panel-unsupported')}
        </Text>
      </Box>
    );
  }

  const filterName =
    filterAgent === null
      ? null
      : ((bus?.members ?? []).find((item) => item.agentId === filterAgent)?.name ?? filterAgent);

  const memberWindowStart = Math.max(
    0,
    Math.min(
      safeSelected - Math.floor(membersBudget / 2),
      Math.max(0, members.length - membersBudget),
    ),
  );
  const visibleMembers = members.slice(memberWindowStart, memberWindowStart + membersBudget);
  const visibleMessages = filteredMessages.slice(clampedScroll, clampedScroll + messagesBudget);

  return (
    <Box flexDirection="column" paddingX={1} width={width} height={height} overflow="hidden">
      {/* 摘要行 */}
      <Box height={1} flexShrink={0} overflow="hidden">
        <Text wrap="truncate-end">
          <Text color={running > 0 ? 'success' : 'inactive'}>
            {truncateWidth(
              t('agents-summary', { running, total: bus?.members.length ?? 0 }),
              contentWidth,
            )}
          </Text>
        </Text>
      </Box>

      {/* 白板规则（最多 2 行） */}
      {boardRules.slice(0, boardRows).map((note) => (
        <Box key={note.id} height={1} flexShrink={0} overflow="hidden">
          <Text dimColor wrap="truncate-end">
            {truncateWidth(
              `# ${note.title !== undefined && note.title !== '' ? `${note.title}: ` : ''}${note.content}`,
              contentWidth,
            )}
          </Text>
        </Box>
      ))}

      {/* 成员列表 */}
      <Box flexShrink={0}>
        <Divider title={t('agents-members-title', { n: members.length })} width={contentWidth} />
      </Box>
      {members.length === 0 ? (
        <Box height={1} flexShrink={0} overflow="hidden">
          <Text dimColor wrap="truncate-end">
            {t('agents-empty')}
          </Text>
        </Box>
      ) : (
        visibleMembers.map((item, offset) => {
          const index = memberWindowStart + offset;
          const isSelected = index === safeSelected;
          const mark = statusMark(item.member.status);
          const indent = '  '.repeat(item.depth);
          const name = item.member.name !== '' ? item.member.name : item.member.agentId;
          const filtered = filterAgent === item.member.agentId;
          return (
            <Box
              key={`${item.member.sessionId}-${index}`}
              height={1}
              flexShrink={0}
              overflow="hidden"
              onClick={(): void => {
                setSelectedMember(index);
                setArea('members');
              }}
            >
              <Text wrap="truncate-end">
                <Text color={isSelected && area === 'members' ? 'accent' : 'inactive'}>
                  {isSelected && area === 'members' ? '> ' : '  '}
                </Text>
                <Text color={mark.color}>{mark.glyph} </Text>
                <Text color={filtered ? 'accent' : undefined} bold={filtered || isSelected}>
                  {truncateWidth(`${indent}${name}`, Math.max(4, contentWidth - 6))}
                </Text>
                {item.member.task !== '' ? (
                  <Text
                    dimColor
                  >{` - ${truncateWidth(item.member.task, Math.max(2, contentWidth - stringWidth(name) - 12))}`}</Text>
                ) : null}
              </Text>
            </Box>
          );
        })
      )}

      {/* 消息列表 */}
      <Box flexShrink={0} marginTop={1}>
        <Divider
          title={
            filterName === null
              ? t('agents-messages-title', { n: filteredMessages.length })
              : `${t('agents-filter', { name: filterName })} (${filteredMessages.length})`
          }
          width={contentWidth}
        />
      </Box>
      <Box
        flexDirection="column"
        flexGrow={1}
        flexShrink={1}
        overflow="hidden"
        onWheel={(event: WheelEvent): void => {
          setMessageScroll((current) =>
            Math.max(
              0,
              Math.min(
                maxMessageScroll,
                current + (event.deltaY > 0 ? 1 : event.deltaY < 0 ? -1 : 0),
              ),
            ),
          );
        }}
      >
        {filteredMessages.length === 0 ? (
          <Box height={1} flexShrink={0}>
            <Text dimColor>{t('agents-messages-empty')}</Text>
          </Box>
        ) : (
          visibleMessages.map((message, offset) => {
            const target = message.toAgentId === null ? '*' : (message.toName ?? message.toAgentId);
            const head = `${message.fromName || message.fromAgentId} -> ${target}: `;
            const bodyBudget = Math.max(2, contentWidth - stringWidth(head));
            return (
              <Box
                key={`${message.id}-${clampedScroll + offset}`}
                height={1}
                flexShrink={0}
                overflow="hidden"
              >
                <Text wrap="truncate-end">
                  <Text color="inactive">{truncateWidth(head, contentWidth)}</Text>
                  <Text>{truncateWidth(message.content.replace(/\s+/g, ' '), bodyBudget)}</Text>
                </Text>
              </Box>
            );
          })
        )}
      </Box>

      {/* 提示行 */}
      <Box height={1} flexShrink={0} overflow="hidden">
        <Text dimColor italic wrap="truncate-end">
          {truncateWidth(t('agents-hint'), contentWidth)}
        </Text>
      </Box>
    </Box>
  );
}
