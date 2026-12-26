// UI/TUI/src/components/messages/TranscriptLeaves.tsx
import React from 'react';

import { t } from '../../i18n';
import type { ClickEvent } from '../../ink/events/click-event';
import type { ToolRow } from '../../view/runtime';
import type { TranscriptImage } from '../../view/transcript-images';
import type { Theme } from '../../theme';
import type { ToolBackground } from '../../tui-display-prefs';
import { Box, Text } from '../../ui';
import type { AgentMessageState, AgentMessageVia, AgentMessageView } from './agent-team';
import { AssistantTextMessage } from './AssistantTextMessage';
import { AssistantThinkingMessage } from './AssistantThinkingMessage';
import { AssistantToolUseMessage } from './AssistantToolUseMessage';
import { TranscriptImages } from './TranscriptImages';

// ── agent↔agent 消息流叶子 ─────────────────────────────────────────

/** 交付状态徽章颜色：仅依据通道报告的内容——绿色
 *  专用于明确的 `delivered` 事实，`unknown`/`expired` 用暗色。 */
export function agentMessageStateColor(state: AgentMessageState): keyof Theme {
  if (state === 'delivered') return 'success';
  if (state === 'refused') return 'error';
  if (state === 'issued' || state === 'queued' || state === 'held') return 'warning';
  return 'subtle';
}

/** 本地化的状态词（issued/queued/delivered/held/refused/expired/
 *  unknown）——输入框状态行与流程行共用的一套词汇。 */
export function agentMessageStateText(state: AgentMessageState): string {
  return t(`agent-message-delivery-${state}`);
}

/** 某个端点的短标签：视图自身可证明的关系（自身 id、parentSessionId）用
 *  `user`/`parent`/`child`，其他代理用稳定的短 id。缺失的 id 保持无名——
 *  由调用方决定它是否为未知关系行（不画箭头）。 */
export function agentMessagePartyLabel(
  id: string | undefined,
  selfAgentId: string,
  parentSessionId?: string,
): string | undefined {
  if (id === undefined) return undefined;
  if (id === 'user') return t('agent-message-source-user');
  if (id === selfAgentId) return t('agent-message-source-child');
  if (parentSessionId !== undefined && id === parentSessionId)
    return t('agent-message-source-parent');
  return id.length > 8 ? id.slice(0, 8) : id;
}

/** 本地化的传输词。 */
export function agentMessageViaText(via: AgentMessageVia): string {
  return t(`agent-message-via-${via}`);
}

/**
 * 作为 transcript 叶子的单条代理↔代理消息：`⇄ from → to · state` 头部
 * 加缩进预览，与 thinking/文本/工具叶子一起分页。缺少任一端点时，
 * 显示未知关系行且不画箭头。
 */
export function AgentMessageLeafRow({
  message,
  selfAgentId,
  marginTopOnTurn,
}: {
  message: AgentMessageView;
  /** 此子节点的代理 id——在参与方标签中解析 `child`。 */
  selfAgentId: string;
  marginTopOnTurn: boolean;
}): React.ReactNode {
  const from = agentMessagePartyLabel(message.from, selfAgentId, message.parentSessionId);
  const to = agentMessagePartyLabel(message.to, selfAgentId, message.parentSessionId);
  const known = from !== undefined && to !== undefined;
  const stateColor = agentMessageStateColor(message.state);
  return (
    <Box flexDirection="column" marginTop={marginTopOnTurn ? 1 : 0} paddingLeft={2}>
      <Box flexDirection="row" gap={1}>
        <Text color="accent">{'<>'}</Text>
        {known ? (
          <Text dimColor wrap="truncate-end">
            {t('agent-message-from-to', { from, to })}
          </Text>
        ) : (
          <Text dimColor italic wrap="truncate-end">
            {t('agent-message-unknown-target')}
          </Text>
        )}
        <Text dimColor>|</Text>
        <Box flexShrink={0}>
          <Text color={stateColor}>{agentMessageStateText(message.state)}</Text>
        </Box>
        <Text dimColor>|</Text>
        <Text dimColor wrap="truncate-end">
          {agentMessageViaText(message.via)}
        </Text>
      </Box>
      <Box paddingLeft={2}>
        <Text dimColor wrap="wrap">
          {message.text}
        </Text>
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
 * 转录本叶子行：主 MessageList 与 subagent 转录
 * 页面通过这些薄适配器渲染思考/工具/文本行，使
 * 子转录本读起来与主转录本一致。仅负责呈现：折叠
 * 状态、显现游标和行锚定仍由调用方负责。
 */

/** 已定型/进行中的思考行（`⚓ Thinking` 预览或展开主体）。 */
export function ThinkingLeafRow({
  thinking,
  textFull,
  marginTopOnTurn,
  streaming = false,
  preview = false,
  verbose,
  durationMs,
  reasoningTokens,
  isSelected = false,
  onClick,
}: {
  thinking: string;
  /** 实时预览滚动条所跟随的完整未揭示文本。 */
  textFull?: string;
  marginTopOnTurn: boolean;
  streaming?: boolean;
  preview?: boolean;
  verbose: boolean;
  durationMs?: number;
  /** 仅以计数形式报告的思考（无正文）——单行标题。 */
  reasoningTokens?: number;
  isSelected?: boolean;
  onClick?(event: ClickEvent): void;
}): React.ReactNode {
  return (
    <AssistantThinkingMessage
      thinking={thinking}
      textFull={textFull}
      marginTopOnTurn={marginTopOnTurn}
      streaming={streaming}
      preview={preview}
      verbose={verbose}
      durationMs={durationMs}
      reasoningTokens={reasoningTokens}
      isSelected={isSelected}
      onClick={onClick}
    />
  );
}

/** 工具调用卡片（参数 / 结果 / 错误 / diff），可选带图片。 */
export function ToolLeafRow({
  tool,
  marginTopOnTurn,
  verbose,
  isSelected = false,
  isExpanded = false,
  footnote,
  diffLayout,
  toolBackground,
  smoothReveal,
  fresh,
  revealVersion,
  revealOwner,
  foldTerminalCommand,
  onClick,
  onOpenFile,
  onPreviewFile,
  images,
  onPreviewImage,
  suppressImageGraphics,
  sourceFolded,
  fullscreen,
}: {
  tool: ToolRow;
  marginTopOnTurn: boolean;
  verbose: boolean;
  isSelected?: boolean;
  isExpanded?: boolean;
  footnote?: string;
  diffLayout?: 'auto' | 'split' | 'unified';
  toolBackground?: ToolBackground;
  smoothReveal?: boolean;
  fresh?: boolean;
  revealVersion?: number;
  revealOwner?: object;
  foldTerminalCommand?: boolean;
  onClick?(event: ClickEvent): void;
  onOpenFile?: (path: string) => void;
  /** 交付卡图片行：点击打开共享大图预览（缺省时回落 onOpenFile）。 */
  onPreviewFile?: (path: string) => void;
  images?: readonly TranscriptImage[];
  onPreviewImage?(image: TranscriptImage): void;
  suppressImageGraphics?: boolean;
  /** 转录窗口折叠了该行的源（仅预览）。 */
  sourceFolded?: boolean;
  /** 全屏布局（运行中卡片上更多实时输出行）。 */
  fullscreen?: boolean;
}): React.ReactNode {
  return (
    <>
      <AssistantToolUseMessage
        tool={tool}
        marginTopOnTurn={marginTopOnTurn}
        verbose={verbose}
        isSelected={isSelected}
        isExpanded={isExpanded}
        footnote={footnote}
        diffLayout={diffLayout}
        toolBackground={toolBackground}
        smoothReveal={smoothReveal}
        fresh={fresh}
        revealVersion={revealVersion}
        revealOwner={revealOwner}
        foldTerminalCommand={foldTerminalCommand}
        onClick={onClick}
        onOpenFile={onOpenFile}
        onPreviewFile={onPreviewFile}
        suppressImageGraphics={suppressImageGraphics}
        sourceFolded={sourceFolded}
        fullscreen={fullscreen}
      />
      {images !== undefined && (
        <TranscriptImages
          images={images}
          indent={4}
          onPreview={onPreviewImage}
          suppressGraphics={suppressImageGraphics}
        />
      )}
    </>
  );
}

/** 助手文本行（`●` 项目符号 + markdown 正文）。 */
export function AssistantTextLeafRow({
  text,
  marginTopOnTurn,
  isSelected = false,
  isExpanded = false,
}: {
  text: string;
  marginTopOnTurn: boolean;
  isSelected?: boolean;
  isExpanded?: boolean;
}): React.ReactNode {
  return (
    <AssistantTextMessage
      text={text}
      marginTopOnTurn={marginTopOnTurn}
      isSelected={isSelected}
      isExpanded={isExpanded}
    />
  );
}
