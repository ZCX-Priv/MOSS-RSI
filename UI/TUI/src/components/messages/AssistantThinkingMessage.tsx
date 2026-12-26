// UI/TUI/src/components/messages/AssistantThinkingMessage.tsx
import chalk from 'chalk';
import React from 'react';

import { t } from '../../i18n';
import type { ClickEvent } from '../../ink/events/click-event';
import { primaryComboString } from '../../lib/keymap';
import { isMinimalUiMode } from '../../minimal-ui-mode';
import {
  THINKING_SETTLED_MARKER,
  THINKING_SPINNER_FRAMES,
  THINKING_SPINNER_INTERVAL_MS,
} from '../../terminal-utils/figures';
import { formatDuration, formatTokens } from '../../terminal-utils/format';
import { Box, Text } from '../../ui';
import { BRAND, ICE } from '../shimmer';
import { interpolateColor } from '../spinner/spinner-utils';
import { StreamingMarkdown } from '../StreamingMarkdown';

/** 预览正文行数——固定行数（恒定高度
 *  滚动区）。Ink 的 truncate 会将跨换行符的整个字符串当作一条
 *  逻辑行切片，因此当合并宽度超过终端宽度时，单个拼接的 Text 会塌缩为 1-2 行，
 *  随后又随着行变化弹回。每行一个 Text，各自按宽度截断并
 *  补齐到恰好这么多行，
 *  可让该块高度与流式传输无关。 */
const PREVIEW_ROWS = 3;

type Props = {
  thinking: string;
  /** 完整的未显现文本（平滑流式传输下的推理行）：`thinking` 携带展开正文
   *  所绘制的已显现片段，而实时预览走马灯必须跟随最新到达的内容——
   *  绝不能跟随滞后的显现进度。缺失时回退到 `thinking`。 */
  textFull?: string;
  /** 添加消息之间的顶部外边距。 */
  marginTopOnTurn: boolean;
  /** 显示全文（Ctrl+O、逐行展开或实时点击切换）。 */
  verbose: boolean;
  /** 推理块仍在流式输出时为 true——前导锚点
   *  变为旋转的盲文点阵指示器，步骤结束后
   *  恢复为锚点。 */
  streaming?: boolean;
  /** 流式紧凑模式（thinkingFold=preview）：以 3 行实时滚动条显示
   *  模型最新推理行，而非完整块——
   *  固定高度；该块在流式传输中途绝不改变尺寸。 */
  preview?: boolean;
  /** 推理块定型后的思考挂钟时长（ms）。 */
  durationMs?: number;
  /** 当后端仅以计数（无文本）报告 thinking 时的估算 thinking token 数。
   *  流式传输时渲染单行 `Thinking · ~N tokens` 头部，结束后渲染
   *  `Thought · ~N tokens`；有文本时仍以文本优先。 */
  reasoningTokens?: number;
  /** 消息选择模式高亮。 */
  isSelected?: boolean;
  onClick?(event: ClickEvent): void;
};

/**
 * Thinking 块：已定稿的行折叠为 `⚓ Thinking` 加本地化的 ctrl+o 展开提示
 * （hint-expand-ctrl-o）；流式行在点击时在三行预览与完整推理文本之间切换。
 * 实时前导标记是旋转盲文点 spinner（`⠋⠙⠹…`），
 * 定稿后回到静态锚点（`⚓`）。当通道记录推理时长时，标签携带它
 * （`⚓ Thinking · 12s …`）——MOSS 让思考时间在 transcript 中可见的方式。
 */
export function AssistantThinkingMessage({
  thinking,
  textFull,
  marginTopOnTurn,
  verbose,
  streaming = false,
  preview = false,
  durationMs,
  reasoningTokens,
  isSelected = false,
  onClick,
}: Props): React.ReactNode {
  if (!thinking) {
    if (reasoningTokens === undefined) return null;
    return (
      <ThinkingTokensHeader
        tokens={reasoningTokens}
        streaming={streaming}
        marginTopOnTurn={marginTopOnTurn}
        isSelected={isSelected}
        onClick={onClick}
      />
    );
  }

  // 预览 ticker 跟踪最新的 ARRIVED 行（平滑流式输出必须
  // 不使其落后于揭示动画）；下方展开的主体绘制 `thinking`
  // ——平滑流式输出下为已显示的切片，否则为完整文本。
  const tickerText = textFull ?? thinking;

  // Spinner 帧（80ms 节奏，仅在推理仍
  // 流式 — 与 BtwPanel 的应答 spinner 相同模式）。
  const [frame, setFrame] = React.useState(0);
  React.useEffect(() => {
    if (!streaming) return;
    const interval = setInterval(() => setFrame((f) => f + 1), THINKING_SPINNER_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [streaming]);

  const duration =
    durationMs !== undefined && durationMs >= 1000 ? ` | ${formatDuration(durationMs)}` : '';

  // 蓝色脉冲：流式字形沿……呼吸
  // 头部的品牌→冰色梯度，每 ~7 帧（≈0.56s）一个正弦周期——
  // 生动但不闪烁。极简 UI 会去掉颜色（纯字形）；
  // 已结束时始终保留普通暗淡锚点。
  const label = `${t('thinking-label')}${duration}${streaming ? '...' : ` ${t('hint-expand-ctrl-o', { key: primaryComboString('transcript') })}`}`;
  const minimalUi = isMinimalUiMode();
  const pulse = (Math.sin(frame * 0.9) + 1) / 2;
  const pulseColor = interpolateColor(BRAND, ICE, pulse);
  const frameText = THINKING_SPINNER_FRAMES[frame % THINKING_SPINNER_FRAMES.length]!;
  // Hover 轻指示：可点击折叠时折叠头从 dim 提亮为正常色（不刷整行背景，
  // 转录视觉保持安静）。
  const [hovered, setHovered] = React.useState(false);
  const hoverProps =
    onClick !== undefined
      ? { onMouseEnter: () => setHovered(true), onMouseLeave: () => setHovered(false) }
      : {};
  const header = streaming ? (
    <Box flexDirection="row">
      <Text>
        {minimalUi
          ? frameText
          : chalk.rgb(pulseColor.r, pulseColor.g, pulseColor.b).bold(frameText)}
      </Text>
      {/* 流式行同样可点击折叠（hover 提亮标签给出指示，与落定态一致） */}
      <Text dimColor={!hovered} color={hovered ? 'text' : undefined} italic>{` ${label}`}</Text>
    </Box>
  ) : (
    <Text
      italic
      dimColor={!hovered}
      color={hovered ? 'text' : undefined}
    >{`${minimalUi ? '*' : THINKING_SETTLED_MARKER} ${label}`}</Text>
  );

  if (preview) {
    // 实时滚动条：模型最后几行推理内容，变暗显示，一个 Text
    // 每行，使每个独立截断到宽度，填充到
    // 跟随流的固定 PREVIEW_ROWS 高块。折叠的
    // 步骤结算时摘要接管。最后一行截断
    // 从头开始（前置省略号），以便最新的 token——它们会增长
    // 在该行末尾——当该行长度超过……时保持可见
    // 宽度。
    const lines = tickerText.split('\n');
    const visible = lines.slice(-PREVIEW_ROWS);
    const clipped = lines.length > visible.length;
    // 用单个空格填充——空字符串 Text 渲染时为零
    // ink 中的高度，因此 '' 填充无法撑开该行。
    const rows = Array.from({ length: PREVIEW_ROWS }, (_, i) => visible[i] ?? ' ');
    return (
      <Box
        flexDirection="column"
        marginTop={marginTopOnTurn ? 1 : 0}
        backgroundColor={isSelected ? 'messageActionsBackground' : undefined}
        onClick={onClick}
        {...hoverProps}
      >
        {header}
        <Box
          flexDirection="column"
          paddingLeft={2}
          height={PREVIEW_ROWS}
          flexShrink={0}
          overflow="hidden"
        >
          {rows.map((line, i) => (
            <Box key={i} flexDirection="row" height={1}>
              {/* The bar is a fixed-width column OUTSIDE the truncating text:
               * ink's truncate-start rewrites the text's leading columns, so
               * a bar inside the text would be eaten by the ellipsis. */}
              <Text dimColor italic>
                {'│ '}
              </Text>
              <Box flexDirection="row" flexGrow={1}>
                <Text dimColor italic wrap={i === rows.length - 1 ? 'truncate-start' : 'truncate'}>
                  {i === 0 && clipped ? `...${line}` : line}
                </Text>
              </Box>
            </Box>
          ))}
        </Box>
      </Box>
    );
  }

  if (!verbose) {
    return (
      <Box
        marginTop={marginTopOnTurn ? 1 : 0}
        backgroundColor={isSelected ? 'messageActionsBackground' : undefined}
        onClick={onClick}
        {...hoverProps}
      >
        {header}
      </Box>
    );
  }

  return (
    <Box
      flexDirection="column"
      gap={1}
      marginTop={marginTopOnTurn ? 1 : 0}
      width="100%"
      backgroundColor={isSelected ? 'messageActionsBackground' : undefined}
      onClick={onClick}
      {...hoverProps}
    >
      {header}
      <Box paddingLeft={2}>
        {/* StreamingMarkdown: the live thinking text grows per token — the
          incremental stable-prefix + tail budget keeps the per-frame layout
          cost at O(new content) instead of re-laying out the whole block. */}
        <StreamingMarkdown dimColor>{thinking}</StreamingMarkdown>
      </Box>
    </Box>
  );
}

/**
 * 仅计数的 thinking：后端流式传输估算的 token 数，但没有 thinking 文本。
 * 一行头部，采用与文本块相同的视觉语言——运行时为脉动的盲文旋转指示器，
 * 结束后为稳定的锚点——没有任何可展开内容。
 */
function ThinkingTokensHeader({
  tokens,
  streaming,
  marginTopOnTurn,
  isSelected,
  onClick,
}: {
  tokens: number;
  streaming: boolean;
  marginTopOnTurn: boolean;
  isSelected: boolean;
  onClick?(event: ClickEvent): void;
}): React.ReactNode {
  const [frame, setFrame] = React.useState(0);
  React.useEffect(() => {
    if (!streaming) return;
    const interval = setInterval(() => setFrame((f) => f + 1), THINKING_SPINNER_INTERVAL_MS);
    return () => clearInterval(interval);
  }, [streaming]);
  const minimalUi = isMinimalUiMode();
  const n = formatTokens(tokens);
  const pulse = (Math.sin(frame * 0.9) + 1) / 2;
  const pulseColor = interpolateColor(BRAND, ICE, pulse);
  const frameText = THINKING_SPINNER_FRAMES[frame % THINKING_SPINNER_FRAMES.length]!;
  return (
    <Box
      flexDirection="row"
      marginTop={marginTopOnTurn ? 1 : 0}
      backgroundColor={isSelected ? 'messageActionsBackground' : undefined}
      onClick={onClick}
    >
      {streaming ? (
        <>
          <Text>
            {minimalUi
              ? frameText
              : chalk.rgb(pulseColor.r, pulseColor.g, pulseColor.b).bold(frameText)}
          </Text>
          <Text dimColor italic>{` ${t('thinking-tokens-live', { n })}`}</Text>
        </>
      ) : (
        <Text
          dimColor
          italic
        >{`${minimalUi ? '*' : THINKING_SETTLED_MARKER} ${t('thinking-tokens-done', { n })}`}</Text>
      )}
    </Box>
  );
}
