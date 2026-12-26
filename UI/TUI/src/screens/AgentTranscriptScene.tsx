// UI/TUI/src/screens/AgentTranscriptScene.tsx
import React from 'react';

import { AgentMessageComposer } from '../components/AgentMessageComposer';
import type {
  AgentComposeTarget,
  AgentMessageControl,
  AgentMessageView,
  AgentViewSource,
} from '../components/messages/agent-team';
import { agentNeighbourhood, type AgentParentFact } from '../components/messages/agent-team';
import {
  mergeLiveWindow,
  OUTPUT_WINDOW_CAP,
  TRANSCRIPT_OLDER_CHUNK,
  type TranscriptLoader,
  useSubagentTranscript,
} from '../components/messages/subagent-transcript';
import {
  AgentMessageLeafRow,
  AssistantTextLeafRow,
  ThinkingLeafRow,
  ToolLeafRow,
} from '../components/messages/TranscriptLeaves';
import { ExitButton } from '../components/SubagentDashboard';
import { t } from '../i18n';
import type { SubagentState } from '../view/subagents';
import { Box, ScrollBox, type ScrollBoxHandle, Text, useInput, useTerminalSize } from '../ui';

/** 工作台轨道仅在宽终端上出现；低于此宽度时视图
 *  为单记录列。 */
const WORKBENCH_MIN_COLUMNS = 96;
const WORKBENCH_PANEL_COLUMNS = 30;
const WORKBENCH_TOOL_ROWS = 5;
const WORKBENCH_SIBLING_ROWS = 5;

const panelStatusGlyph = (
  status: SubagentState['status'],
): { glyph: string; color?: 'warning' | 'success' | 'error' | 'subtle' } =>
  status === 'running' || status === 'starting'
    ? { glyph: '*', color: 'warning' }
    : status === 'failed' || status === 'cancelled'
      ? { glyph: 'x', color: 'error' }
      : status === 'unknown'
        ? { glyph: 'o', color: 'subtle' }
        : { glyph: '+', color: 'success' };

const panelFormatDuration = (ms: number): string => {
  const seconds = Math.floor(ms / 1000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${seconds % 60}s`;
};

/** 一条可切换的邻近行（兄弟代理，或仍在名册中的父代理）：点击或在面板中
 *  按 Enter 会就地切换所查看的代理——不会压入来源栈（按 Esc 仍退回到
 *  最初的入口，绝不会退回到上一个查看过的代理）。 */
function AgentSwitchRow({
  agent,
  selected,
  onSelect,
}: {
  readonly agent: SubagentState;
  readonly selected: boolean;
  onSelect(): void;
}): React.ReactNode {
  const [hovered, setHovered] = React.useState(false);
  const { glyph, color } = panelStatusGlyph(agent.status);
  return (
    <Box
      onClick={onSelect}
      onMouseEnter={(): void => setHovered(true)}
      onMouseLeave={(): void => setHovered(false)}
      backgroundColor={hovered && !selected ? 'userMessageBackgroundHover' : undefined}
    >
      <Text
        color={selected ? 'accent' : undefined}
        wrap="truncate-end"
      >{` ${selected ? '>' : ' '} ${glyph} `}</Text>
      <Text color={selected ? 'accent' : color} wrap="truncate-end">
        {agent.description}
      </Text>
    </Box>
  );
}

/** 父级行：具名父级、主循环（深度 1）或未知——
 *  绝不猜测。名册中丢失的父级仍显示名称但不可切换。 */
function AgentParentRow({
  fact,
  rosterIds,
}: {
  readonly fact: AgentParentFact;
  readonly rosterIds: ReadonlySet<string>;
}): React.ReactNode {
  if (fact.kind === 'main') return <Text dimColor>{'  ' + t('agent-view-parent-main')}</Text>;
  if (fact.kind === 'unknown') return <Text dimColor>{'  ' + t('agent-view-parent-unknown')}</Text>;
  if (!rosterIds.has(fact.agentId))
    return (
      <Text dimColor wrap="truncate-end">
        {'  ' + t('agent-view-parent-not-in-roster', { id: fact.agentId.slice(0, 8) })}
      </Text>
    );
  return (
    <Text dimColor wrap="truncate-end">
      {'  ' + t('agent-view-parent-agent', { id: fact.agentId.slice(0, 8) })}
    </Text>
  );
}

const sourceLabel = (source: AgentViewSource): string =>
  source.kind === 'chat'
    ? t('agent-view-source-chat')
    : source.kind === 'agents-dashboard'
      ? t('agent-view-source-dashboard')
      : source.kind === 'agent-detail'
        ? t('agent-view-source-detail')
        : t('agent-view-source-card');

interface AgentTranscriptSceneProps {
  /** 此视图读取的子级。按约定为只读——场景从不
   *  修改名单、Channel 或父级的队列。 */
  readonly subagent: SubagentState;
  /** 当此失败子项显示时调用，绝不会为其同级项调用。 */
  onFailureRead?: (subagent: SubagentState) => void;
  /** Esc 返回的位置。 */
  readonly source: AgentViewSource;
  onExit(): void;
  /** 子代理的完整转录（`subagentControl.history`）。缺失 = 没有
   *  转录来源：显示带保留范围说明的有界实时尾部，
   *  而不是空历史。 */
  loadTranscript?: TranscriptLoader;
  /** 该子节点的持久化 agent↔agent 信息流（最新在最后），若有。 */
  readonly messages?: readonly AgentMessageView[];
  /** channel 的消息控制 + 已解析目标
   *  （`subagentControl.message`）；缺失 = 无 composer。 */
  readonly compose?: { readonly control: AgentMessageControl; readonly target: AgentComposeTarget };
  /** 会话名册：驱动工作台侧栏（元数据、工具、
   *  父级、兄弟切换器）。缺失或终端较窄时 = 单列
   *  转录。 */
  readonly roster?: readonly SubagentState[];
  /** 就地切换查看的代理（兄弟/父级导航）：
   *  保留来源栈——Esc 仍返回原始入口点。
   *  缺失 = 面板渲染只读行，不进行切换。 */
  onSwitchAgent?: (agentId: string) => void;
}

/**
 * 单个 subagent 的主屏幕只读视图：覆盖在已挂载父级 Chat 上的场景，
 * 而不是第二个 Channel。父级的行、草稿、待处理
 * 队列和用量继续在其下方存活；Esc 会返回打开该视图的
 * 位置（聊天、agents 仪表板、agent 详情、对话记录卡片）。
 * 主体使用与详情页相同的对话记录分页器，并合并了
 * 实时的 SubagentState 尾部。
 */
export function AgentTranscriptScene({
  subagent,
  onFailureRead,
  source,
  onExit,
  loadTranscript,
  messages = [],
  compose,
  roster,
  onSwitchAgent,
}: AgentTranscriptSceneProps): React.ReactNode {
  React.useEffect(() => {
    if (subagent.status === 'failed') onFailureRead?.(subagent);
  }, [subagent, onFailureRead]);
  const scrollRef = React.useRef<ScrollBoxHandle | null>(null);
  const followRef = React.useRef(true);
  React.useEffect(() => {
    const handle = scrollRef.current;
    if (handle === null) return undefined;
    return handle.subscribe(() => {
      followRef.current = handle.isSticky();
    });
  }, []);
  const { rows, columns } = useTerminalSize();
  const isRunning = subagent.status === 'running' || subagent.status === 'starting';

  // ── workbench 侧栏：仅在宽终端且存在花名册时 ──────
  const panelEnabled = roster !== undefined && columns >= WORKBENCH_MIN_COLUMNS;
  const [panelFocused, setPanelFocused] = React.useState(false);
  const [siblingCursor, setSiblingCursor] = React.useState(0);

  // ── 历史页（Detail 记录内容页使用的同一分页器） ───────────────────────────────────────
  const [expandedLeaf, setExpandedLeaf] = React.useState<string | null>(null);
  const agentId = subagent.agentId;
  // 结算使磁盘副本成为最终版：isRunning 翻转时重新加载一次。
  const { transcript, loadOlder } = useSubagentTranscript(
    loadTranscript,
    agentId,
    true,
    isRunning,
    messages,
  );
  React.useEffect(() => {
    setExpandedLeaf(null);
  }, [agentId, isRunning]);

  // ── 工作台邻域：已加载记录内容的父级事实优先
  // （磁盘副本）；在它加载完成前由花名册的字段说明。 ────────────
  const transcriptParent = transcript.status === 'ready' ? transcript.parentAgentId : undefined;
  const neighbourhood = React.useMemo(
    () =>
      roster === undefined
        ? { parent: { kind: 'unknown' } as const, siblings: [] as readonly SubagentState[] }
        : agentNeighbourhood(subagent, roster, transcriptParent),
    [roster, subagent, transcriptParent],
  );
  const rosterIds = React.useMemo(
    () => new Set((roster ?? []).map((row) => row.agentId)),
    [roster],
  );
  const parentFact = neighbourhood.parent;
  const parentRow =
    parentFact.kind === 'agent'
      ? (roster ?? []).find((row) => row.agentId === parentFact.agentId)
      : undefined;
  // 按面板顺序切换目标：父级（仍在名册中时）、
  // 然后是同级项——键盘光标和点击共享此列表。
  const switchTargets = React.useMemo(() => {
    const targets: SubagentState[] = [];
    if (parentRow !== undefined) targets.push(parentRow);
    targets.push(...neighbourhood.siblings.slice(0, WORKBENCH_SIBLING_ROWS));
    return targets;
  }, [neighbourhood, parentRow]);
  const switchTo = (agentId: string): void => {
    onSwitchAgent?.(agentId);
  };
  // 切换会重新定位视图：transcript effect 会按……重新加载
  // agentId，以及同级游标 + 滚动原点重置，以免来自……的任何东西
  // 先前查看的 agent 停留在折叠线上方。
  React.useEffect(() => {
    setSiblingCursor(0);
    followRef.current = true;
    scrollRef.current?.scrollTo(0);
  }, [agentId]);

  // ── 键盘：场景打开期间拥有整个屏幕 ────────────────
  const [composerFocused, setComposerFocused] = React.useState(true);
  useInput(
    (input, key, event) => {
      // 获得焦点的工作台栏拥有所有按键：方向键遍历切换
      // 目标，Enter 原地切换，Esc/Tab 交还焦点。此处的 Esc
      // 不会退出场景——仅当没有内层……时才会发生
      // 保持焦点。
      if (panelFocused && panelEnabled) {
        event.stopImmediatePropagation();
        if (key.escape || key.tab) {
          setPanelFocused(false);
          setComposerFocused(compose !== undefined);
          return;
        }
        if (key.upArrow || key.downArrow) {
          setSiblingCursor((cursor) =>
            Math.max(0, Math.min(switchTargets.length - 1, cursor + (key.downArrow ? 1 : -1))),
          );
          return;
        }
        if (input === '' && key.return) {
          const target = switchTargets[siblingCursor];
          if (target !== undefined) switchTo(target.agentId);
          return;
        }
        return;
      }
      // Tab 在存在工作台栏时进入它（输入编辑器有
      // 无制表位）。
      if (key.tab && panelEnabled) {
        event.stopImmediatePropagation();
        setPanelFocused(true);
        setComposerFocused(false);
        return;
      }
      // 聚焦的 composer 掌管普通输入；场景仍接收
      // 垂直箭头，使 transcript 继续滚动。
      if (composerFocused && compose !== undefined) {
        if (key.pageUp || key.pageDown) {
          event.stopImmediatePropagation();
          scrollRef.current?.scrollBy(key.pageUp ? -8 : 8);
          return;
        }
        if (key.upArrow || key.downArrow) {
          event.stopImmediatePropagation();
          scrollRef.current?.scrollBy(key.upArrow ? -3 : 3);
        }
        return;
      }
      if (key.escape || (key.ctrl && input === 'c')) {
        event.stopImmediatePropagation();
        onExit();
        return;
      }
      if (key.upArrow) {
        event.stopImmediatePropagation();
        scrollRef.current?.scrollBy(-3);
        return;
      }
      if (key.downArrow) {
        event.stopImmediatePropagation();
        scrollRef.current?.scrollBy(3);
        return;
      }
      if (key.pageUp || key.pageDown) {
        event.stopImmediatePropagation();
        scrollRef.current?.scrollBy(key.pageUp ? -8 : 8);
        return;
      }
      if (input.toLowerCase() === 'o') {
        event.stopImmediatePropagation();
        loadOlder();
        return;
      }
      if (input === '' && key.return && compose !== undefined) {
        event.stopImmediatePropagation();
        setComposerFocused(true);
        return;
      }
      event.stopImmediatePropagation();
    },
    { isActive: true },
  );

  // 子节点运行期间跟随尾部，直到用户滚动离开
  // 底部（滚轮、方向键、翻页键）；再次位于底部时它跟随
  // 再次。订阅会在滚动稳定时读取粘滞位，
  // 因此视图自身的 scrollTo/scrollToBottom 调用也能正确落地。
  const tailLength = subagent.outputEvents.length;
  React.useEffect(() => {
    const handle = scrollRef.current;
    if (!isRunning || handle === null) return;
    if (followRef.current || handle.isSticky()) handle.scrollToBottom();
  }, [isRunning, tailLength]);

  const headerWidth = Math.max(20, columns - 8);
  const headerLabel = `${t('subagent-card-prefix')}${subagent.description}`;
  // 没有 history 来源时不标 history（只剩有界 tail，由范围说明解释）。
  const liveBadge = isRunning
    ? t('agent-view-live')
    : loadTranscript === undefined
      ? ''
      : t('agent-view-history');
  const hasHistory = loadTranscript !== undefined && transcript.status === 'ready';
  // 窄终端保留代理名称：只读和短 id 是
  // 在标题下方重复，因此它们最先被移除。
  const headerBadges =
    headerWidth < 64
      ? liveBadge === ''
        ? ''
        : ` | ${liveBadge}`
      : `${liveBadge === '' ? '' : ` | ${liveBadge}`} | ${t('agent-view-readonly')} | id ${agentId.slice(0, 8)}`;
  const fallbackTail = subagent.outputEvents;
  const retained = fallbackTail.length >= OUTPUT_WINDOW_CAP;

  return (
    <Box flexDirection="column" paddingX={2} paddingY={1}>
      {/* Header: identity + live/history + read-only, one truncating line. */}
      <Box flexDirection="row" gap={1}>
        <Box flexShrink={0}>
          <Text color="accent" bold>
            []
          </Text>
        </Box>
        <Box flexShrink={1} minWidth={0}>
          <Text bold wrap="truncate-end">
            {headerLabel}
          </Text>
        </Box>
        {/* rc.2 catalog v3 name: the addressable path (`reviewer/checker`,
            root = `lead`); historical rows have none. */}
        {subagent.name !== undefined && subagent.name !== '' && (
          <Box flexShrink={1} minWidth={0} overflow="hidden">
            <Text color="accent" wrap="truncate-end">
              {subagent.name}
            </Text>
          </Box>
        )}
        <Box flexShrink={0}>
          <Text dimColor>{headerBadges}</Text>
        </Box>
        <Box flexGrow={1} />
        <Box flexShrink={0}>
          <ExitButton onClick={onExit} />
        </Box>
      </Box>
      <Text
        dimColor
        wrap="truncate-end"
      >{`${t('agent-view-title')} | ${sourceLabel(source)} | ${t('agent-view-back')}: Esc${headerWidth < 44 ? '' : ` | ^/v ${t('subagent-hint-scroll')} | o ${t('subagent-transcript-load-older', { count: TRANSCRIPT_OLDER_CHUNK })}`}`}</Text>

      {/* Body: the transcript column, plus the workbench rail on wide
       * terminals. */}
      <Box
        flexDirection="row"
        paddingX={1}
        maxHeight={Math.max(10, rows - (compose !== undefined ? 12 : 6))}
      >
        <Box flexDirection="column" flexGrow={1} minWidth={panelEnabled ? 44 : 0}>
          <ScrollBox ref={scrollRef} flexDirection="column" flexGrow={1}>
            {loadTranscript === undefined ? (
              <Box flexDirection="column">
                {/* No transcript source: the bounded tail and its retained
                 *  range note. */}
                <Text dimColor>{t('agent-view-no-transcript')}</Text>
                {retained && (
                  <Text dimColor>
                    {t('agent-view-retained-tail', { count: fallbackTail.length })}
                  </Text>
                )}
                {fallbackTail.length === 0 && messages.length === 0 && (
                  <Text dimColor>{t('subagent-no-output')}</Text>
                )}
                {fallbackTail.map((line, index) => (
                  <Text
                    key={`tail-${index}`}
                    wrap="wrap"
                    dimColor={line.kind === 'thinking' || line.kind === 'system'}
                    italic={line.kind === 'thinking'}
                    color={line.kind === 'error' ? 'error' : undefined}
                  >
                    {line.text}
                    {!line.settled && isRunning ? ' ▍' : ''}
                  </Text>
                ))}
                {messages.map((message) => (
                  <AgentMessageLeafRow
                    key={`am-${message.messageId}`}
                    message={message}
                    selfAgentId={agentId}
                    marginTopOnTurn
                  />
                ))}
              </Box>
            ) : (
              <Box flexDirection="column">
                <Text
                  dimColor
                >{`${hasHistory ? t('agent-view-history') : t('agent-view-live')} | ${t('agent-view-readonly')}`}</Text>
                {transcript.status === 'ready' && transcript.parentAgentId !== null && (
                  <Text dimColor>
                    {t('subagent-transcript-parent', { id: transcript.parentAgentId.slice(0, 8) })}
                  </Text>
                )}
                {transcript.status === 'ready' &&
                  transcript.parentAgentId === null &&
                  (subagent.depth ?? 1) >= 2 && (
                    <Text dimColor>
                      {t('subagent-transcript-old-format', { depth: subagent.depth ?? 2 })}
                    </Text>
                  )}
                {transcript.status === 'loading' && (
                  <Text dimColor>{`... ${t('subagent-transcript-loading')}`}</Text>
                )}
                {transcript.status === 'unavailable' && (
                  <Text color="error">{t('subagent-transcript-unavailable')}</Text>
                )}
                {transcript.status === 'ready' &&
                  (() => {
                    const merged = mergeLiveWindow(transcript.leaves, subagent, true);
                    const liveStart = merged.findIndex((row) => row.kind === 'live');
                    if (merged.length === 0)
                      return <Text dimColor>{t('subagent-transcript-empty')}</Text>;
                    return (
                      <>
                        {transcript.hasOlder && (
                          <Box onClick={loadOlder} marginTop={1}>
                            <Text color="accent">
                              {transcript.loadingOlder
                                ? `... ${t('subagent-transcript-loading')}`
                                : `> ${t('subagent-transcript-load-older', { count: Math.min(TRANSCRIPT_OLDER_CHUNK, transcript.skippedFromStart) })}`}
                            </Text>
                          </Box>
                        )}
                        {merged.map((row, index) => {
                          const margin = index > 0;
                          if (row.kind === 'live') {
                            const line = row.line;
                            const unsettled = !line.settled && isRunning ? ' ▍' : '';
                            return (
                              <React.Fragment key={`live-${index}`}>
                                {index === liveStart && (
                                  <Text dimColor>{`── ${t('subagent-transcript-live')} ──`}</Text>
                                )}
                                <Text
                                  wrap="wrap"
                                  dimColor={line.kind === 'thinking' || line.kind === 'system'}
                                  italic={line.kind === 'thinking'}
                                  color={line.kind === 'error' ? 'error' : undefined}
                                >
                                  {line.text}
                                  {unsettled}
                                </Text>
                              </React.Fragment>
                            );
                          }
                          if (row.kind === 'thinking') {
                            return (
                              <ThinkingLeafRow
                                key={`think-${row.key}`}
                                thinking={row.text}
                                marginTopOnTurn={margin}
                                verbose={false}
                              />
                            );
                          }
                          if (row.kind === 'thinking-unavailable') {
                            return (
                              <Box key={`ua-${row.key}`} marginTop={margin ? 1 : 0}>
                                <Text dimColor italic>
                                  {row.tokens !== undefined
                                    ? t('subagent-thinking-count-only', { tokens: row.tokens })
                                    : t('subagent-thinking-unavailable')}
                                </Text>
                              </Box>
                            );
                          }
                          if (row.kind === 'text') {
                            return (
                              <AssistantTextLeafRow
                                key={`text-${row.key}`}
                                text={row.text}
                                marginTopOnTurn={margin}
                              />
                            );
                          }
                          if (row.kind === 'agent-message') {
                            return (
                              <AgentMessageLeafRow
                                key={`am-${row.key}`}
                                message={row.message}
                                selfAgentId={agentId}
                                marginTopOnTurn={margin}
                              />
                            );
                          }
                          return (
                            <ToolLeafRow
                              key={`tool-${row.key}`}
                              tool={row.tool}
                              marginTopOnTurn={margin}
                              verbose={expandedLeaf === row.key}
                              isExpanded={expandedLeaf === row.key}
                              onClick={() =>
                                setExpandedLeaf((prev) => (prev === row.key ? null : row.key))
                              }
                            />
                          );
                        })}
                      </>
                    );
                  })()}
              </Box>
            )}
          </ScrollBox>
        </Box>
        {panelEnabled && roster !== undefined && (
          <WorkbenchPanel
            subagent={subagent}
            parent={neighbourhood.parent}
            parentRow={parentRow}
            rosterIds={rosterIds}
            siblings={neighbourhood.siblings}
            switchTargets={switchTargets}
            cursor={siblingCursor}
            focused={panelFocused}
            onSwitch={switchTo}
          />
        )}
      </Box>

      {/* Composer, when there is a send path. Keyed by the target agent: a
       *  sibling switch remounts the editor, so a draft never moves to
       *  another agent. */}
      {compose !== undefined && (
        <Box flexDirection="column" marginTop={1}>
          <AgentMessageComposer
            key={compose.target.agentId}
            target={compose.target}
            control={compose.control}
            messages={messages}
            focused={composerFocused}
            onFocusChange={setComposerFocused}
          />
        </Box>
      )}
    </Box>
  );
}

/** 工作台面板的一行标签/值元数据。 */
function PanelMetaRow({
  label,
  value,
}: {
  readonly label: string;
  readonly value: string | undefined;
}): React.ReactNode {
  if (value === undefined || value === '') return null;
  return (
    <Box>
      <Box flexShrink={0} width={9}>
        <Text dimColor>{label}</Text>
      </Box>
      <Text wrap="truncate-end">{value}</Text>
    </Box>
  );
}

/**
 * 工作台侧栏：元数据、名册保留的工具记录（若后端
 * 报告了计数则使用后端自身的计数），以及父级/兄弟
 * 邻域。切换通过调用方的 onSwitch 进行；该侧栏
 * 从不触碰名册、Channel 或来源栈，未知的
 * 父级保持未知。
 */
function WorkbenchPanel({
  subagent,
  parent,
  parentRow,
  rosterIds,
  siblings,
  switchTargets,
  cursor,
  focused,
  onSwitch,
}: {
  readonly subagent: SubagentState;
  readonly parent: AgentParentFact;
  readonly parentRow: SubagentState | undefined;
  readonly rosterIds: ReadonlySet<string>;
  readonly siblings: readonly SubagentState[];
  readonly switchTargets: readonly SubagentState[];
  readonly cursor: number;
  readonly focused: boolean;
  onSwitch(agentId: string): void;
}): React.ReactNode {
  const running = subagent.status === 'running' || subagent.status === 'starting';
  const elapsed = running
    ? Date.now() - subagent.startedAt
    : subagent.completedAt !== undefined
      ? subagent.completedAt - subagent.startedAt
      : undefined;
  const shownDuration = subagent.reportedDurationMs ?? elapsed;
  const toolsCount = subagent.reportedToolUses ?? subagent.toolCalls.length;
  const keptTools = subagent.toolCalls.slice(-WORKBENCH_TOOL_ROWS);
  const hiddenTools = Math.max(0, subagent.toolCalls.length - keptTools.length);
  const shownSiblings = siblings.slice(0, WORKBENCH_SIBLING_ROWS);
  const hiddenSiblings = Math.max(0, siblings.length - shownSiblings.length);
  // 光标索引 switchTargets（当父节点仍在……时排在最前
  // 名单，然后是兄弟节点）；下方各行按相同
  // 顺序，使标记落在 Enter 将切换到的位置。
  const cursorOf = (agentId: string): boolean =>
    focused && switchTargets[cursor]?.agentId === agentId;
  return (
    <Box
      flexDirection="column"
      width={WORKBENCH_PANEL_COLUMNS}
      paddingLeft={1}
      borderStyle="single"
      borderLeft
      borderRight={false}
      borderTop={false}
      borderBottom={false}
      borderColor="inactive"
    >
      <Text bold color={focused ? 'accent' : undefined}>
        {t('agent-view-panel-title')}
      </Text>
      <Text dimColor>{' ' + t('agent-view-panel-metadata') + ' ─────'}</Text>
      <PanelMetaRow label={t('agent-view-field-status')} value={subagent.status} />
      <PanelMetaRow label={t('agent-view-field-mode')} value={subagent.mode} />
      <PanelMetaRow
        label={t('agent-view-field-model')}
        value={subagent.model ?? subagent.provider}
      />
      <PanelMetaRow
        label={t('agent-view-field-tokens')}
        value={
          subagent.tokens === undefined
            ? undefined
            : String(
                subagent.tokens.total ??
                  (subagent.tokens.input ?? 0) + (subagent.tokens.output ?? 0),
              )
        }
      />
      <PanelMetaRow
        label={t('agent-view-field-duration')}
        value={shownDuration === undefined ? undefined : panelFormatDuration(shownDuration)}
      />
      <PanelMetaRow
        label={t('agent-view-field-run')}
        value={subagent.runId === undefined ? undefined : subagent.runId.slice(0, 8)}
      />
      <PanelMetaRow
        label={t('agent-view-field-session')}
        value={subagent.sessionId === undefined ? undefined : subagent.sessionId.slice(0, 8)}
      />
      <PanelMetaRow
        label={t('agent-view-field-depth')}
        value={subagent.depth === undefined ? undefined : String(subagent.depth)}
      />
      <Text dimColor>{' ' + t('agent-view-panel-tools') + ' ────────'}</Text>
      {subagent.toolCalls.length === 0 && subagent.reportedToolUses === undefined && (
        <Text dimColor>{'  ' + t('agent-view-tools-none')}</Text>
      )}
      {subagent.reportedToolUses !== undefined &&
        subagent.reportedToolUses !== subagent.toolCalls.length && (
          <Text dimColor>
            {'  ' +
              t('agent-view-tools-reported', {
                reported: toolsCount,
                kept: subagent.toolCalls.length,
              })}
          </Text>
        )}
      {keptTools.map((tool) => (
        <Box key={tool.id ?? tool.name + tool.startedAt}>
          <Box flexShrink={0}>
            <Text
              color={
                tool.status === 'failed'
                  ? 'error'
                  : tool.status === 'running'
                    ? 'warning'
                    : 'success'
              }
            >
              {tool.status === 'failed' ? 'x ' : tool.status === 'running' ? '* ' : '+ '}
            </Text>
          </Box>
          <Text wrap="truncate-end" dimColor={tool.status === 'completed'}>
            {tool.name}
          </Text>
        </Box>
      ))}
      {hiddenTools > 0 && (
        <Text dimColor>{'  ' + t('agent-view-tools-more', { count: hiddenTools })}</Text>
      )}
      <Text dimColor>{' ' + t('agent-view-parent-context') + ' ──────'}</Text>
      {parentRow !== undefined ? (
        <AgentSwitchRow
          agent={parentRow}
          selected={cursorOf(parentRow.agentId)}
          onSelect={(): void => onSwitch(parentRow.agentId)}
        />
      ) : (
        <AgentParentRow fact={parent} rosterIds={rosterIds} />
      )}
      {shownSiblings.map((agent) => (
        <AgentSwitchRow
          key={agent.agentId}
          agent={agent}
          selected={cursorOf(agent.agentId)}
          onSelect={(): void => onSwitch(agent.agentId)}
        />
      ))}
      {hiddenSiblings > 0 && (
        <Text dimColor>{'  ' + t('agent-view-siblings-more', { count: hiddenSiblings })}</Text>
      )}
      {siblings.length === 0 && <Text dimColor>{'  ' + t('agent-view-siblings-none')}</Text>}
      <Box marginTop={1}>
        <Text dimColor>
          {focused ? t('agent-view-select-sibling-focused') : t('agent-view-select-sibling')}
        </Text>
      </Box>
    </Box>
  );
}
