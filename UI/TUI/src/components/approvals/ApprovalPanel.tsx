// UI/TUI/src/components/approvals/ApprovalPanel.tsx
/**
 * 审批面板——每个后端都经由它渲染的权限提示。每个面板一次询问：一条权限
 * 色分隔头，指明工具、受限命令、询问者的理由、“允许此操作？”，以及编号
 * 选项列表。
 *
 * 选项来自请求（`approval.options`）；没有选项的请求——每个 MOSS 询问——
 * 恰好提供 MOSS 协议的两行（允许一次 / 拒绝），其结果集是封闭的，没有
 * 始终允许或反馈通道。后端提示可以增加始终允许行（其标签说明会记住什么）、
 * 隐藏它（`suppressAlwaysAllow`，强制询问规则）、把拒绝放在首位且没有单键
 * 批准（`defaultToNo`），并接受随拒绝输入的原因（`feedback`）。Esc 和
 * Ctrl+C 拒绝（故障关闭；Esc 取消请求）。
 *
 * 在接受原因的提示上，原因在拒绝行获得焦点后（↓ / Tab）键入该行：那里
 * 数字是文本，因此以 "2" 开头的原因绝不会选中始终允许，而始终允许也绝不
 * 是数字快捷键——它需要焦点加 Enter。原因最多显示两行（其尾部，即键入
 * 发生处）；完整文本会被发送。MOSS 提示（两行、无原因）保持其数字快捷键
 * 不变。每个决策都携带面板 key，使本面板在其提示被撤回后处理的按键无法
 * 回答下一个提示。
 */

import React from 'react';

import {
  panelOutcomeOf,
  type PermissionPanelDecision,
  type PermissionPanelOutcome,
  type PermissionPanelSnapshot,
  visiblePermissionOptions,
} from '../../channel/permissions';
import { flattenPasteInline, sanitizeToolLine, sanitizeToolText } from '../../channel/sanitize';
import { t } from '../../i18n';
import { stringWidth } from '../../ink/string-width';
import { wrapText } from '../../ink/wrap-text';
import { actionMatches, effectiveComboDisplay } from '../../lib/keymap';
import { isPlainReturnInput } from '../../lib/modifiers';
import { POINTER } from '../../terminal-utils/figures';
import { Box, ScrollBox, type ScrollBoxHandle, Text, useInput, useTerminalSize } from '../../ui';
import type { PermissionOptionView } from '../../view/contracts/events';
import { Divider } from '../design-system/Divider';
import { clipPreviewRows, pagePreview, type PreviewRowView } from '../preview-rows';

type ApprovalPanelProps = {
  /** 要渲染的审批（权限存储快照）。 */
  readonly approval: PermissionPanelSnapshot;
  /** 发起询问的 agent 不是所附加会话时为 true——即后台
   *  （agent 视图）会话的询问，由同一个面板作答。 */
  readonly background?: boolean;
  /**
   * 用户的选择：结果（MOSS 两行提示中的 `allowed-once` / `rejected`，
   * 外加 `allowed-always`）以及所选选项和
   * 输入的拒绝原因（如有）。
   */
  readonly onDecide: (outcome: PermissionPanelOutcome, decision: PermissionPanelDecision) => void;
};

/** 反馈原因是短句，而非文档。 */
const FEEDBACK_MAX_POINTS = 2000;

/** 面板在选项文本之外占用的水平单元格：
 *  内边距（2 + 2）和焦点指针列。 */
const ROW_CHROME_CELLS = 5;
/** 原因占用的行数绝不超过选项列表的这么多行。 */
const FEEDBACK_MAX_LINES = 2;

/**
 * 预览上限。面板在底部界面中处于流内，因此其高度
 * 就是内容高度：无界命令会把问题、选项
 * 行和提示推出屏幕，让用户无从回答（#1664）。
 * 这些上限是最坏情况；下方的终端行预算会在矮终端上
 * 进一步缩小它们。
 */
const COMMAND_MAX_LINES = 8;
const TITLE_MAX_LINES = 3;
const REASON_MAX_LINES = 3;

/**
 * 此面板显示期间，底部其余界面保留的行数：
 * 状态行加上最少保留的对话记录行。输入区不计入——
 * Chat 会用此面板替换它（`PromptInput` 保持挂载但被挂起，
 * 不渲染任何内容）。该值有意与选择器浮层的
 * 提示词槽位预留一致，使两个界面留下相同的页脚预算；二者
 * 仍是独立的字面量，因为浮层中的输入区确实显示在屏幕上。
 */
const CHROME_RESERVED_ROWS = 8;
/** 紧凑提示占用记录预留区但保留三行页脚。 */
const COMPACT_FOOTER_ROWS = 3;

/** `text` 中能放进 `cells` 个显示单元格的最长尾部。 */
function tailWithin(text: string, cells: number): string {
  const points = [...text];
  let width = 0;
  let start = points.length;
  while (start > 0) {
    const next = stringWidth(points[start - 1]!);
    if (width + next > cells) break;
    width += next;
    start -= 1;
  }
  return points.slice(start).join('');
}

/** 将 `text` 硬换行为每行最多 `cells` 个显示单元格。 */
function hardWrap(text: string, cells: number): string[] {
  const rows: string[] = [];
  let row = '';
  let width = 0;
  for (const point of text) {
    const next = stringWidth(point);
    if (width + next > cells && row !== '') {
      rows.push(row);
      row = '';
      width = 0;
    }
    row += point;
    width += next;
  }
  if (row !== '' || rows.length === 0) rows.push(row);
  return rows;
}

/**
 * 带原因的拒绝行，最多两行硬换行：当
 * 原因放不下时，在省略号后显示其尾部
 * （即输入位置）。
 */
function feedbackRowLines(
  prefix: string,
  label: string,
  reason: string,
  columns: number,
  maxLines: 1 | 2 = FEEDBACK_MAX_LINES,
): string[] {
  const cells = Math.max(8, columns - ROW_CHROME_CELLS);
  const head = `${prefix}${t('approval-feedback-row', { label, reason: '' })}`;
  const budget = maxLines * cells - stringWidth(head);
  const shown =
    stringWidth(reason) <= budget ? reason : `...${tailWithin(reason, Math.max(0, budget - 1))}`;
  return hardWrap(`${prefix}${t('approval-feedback-row', { label, reason: shown })}`, cells).slice(
    0,
    maxLines,
  );
}

/** 选项的本地化标签，不含后端措辞。 */
function optionLabel(option: PermissionOptionView): string {
  if (option.label !== undefined && option.label !== '') return sanitizeToolLine(option.label);
  return option.kind === 'allow-once'
    ? t('approval-yes')
    : option.kind === 'allow-always'
      ? t('approval-always')
      : t('approval-no');
}

export function ApprovalPanel({
  approval,
  background = false,
  onDecide,
}: ApprovalPanelProps): React.ReactNode {
  const options = visiblePermissionOptions(approval);
  // 审批文案来自后端/工具，可能含乱码、ANSI 或零宽组合符：渲染前统一清洗，
  // 否则含组合符的行在 ConPTY 中会少可写列并触发末列换行错位。
  const titleText = approval.title === undefined ? undefined : sanitizeToolLine(approval.title);
  const commandText =
    approval.command === undefined ? undefined : sanitizeToolText(approval.command);
  const reasonText = approval.reason === undefined ? undefined : sanitizeToolText(approval.reason);
  const blockedPathText =
    approval.blockedPath === undefined ? undefined : sanitizeToolLine(approval.blockedPath);
  const toolNameText = sanitizeToolLine(approval.toolName);
  const { columns, rows } = useTerminalSize();
  // `defaultToNo` 时初始聚焦拒绝项（排在最前）；否则聚焦
  // 第一个选项，与 MOSS 面板一贯行为一致。该 ref 是同步
  // 事实来源：一个 stdin 块可以同时携带焦点移动与输入
  // 在其后的单个 React 批次内。
  const [focusIndex, setFocusIndexState] = React.useState(0);
  const focusRef = React.useRef(0);
  const setFocusIndex = (next: number | ((index: number) => number)): void => {
    focusRef.current = typeof next === 'function' ? next(focusRef.current) : next;
    setFocusIndexState(focusRef.current);
  };
  // 每个决策行的悬停高亮（鼠标可操作性；点击处理器
  // 下方镜像聚焦行上的键盘 Enter）。
  const [hoverIndex, setHoverIndex] = React.useState(-1);
  const acceptsFeedback = approval.feedback === true;
  const [feedback, setFeedback] = React.useState('');
  // 一个 stdin 块可以在单个 React 中携带多个按键事件
  // 批处理：ref 是处理函数的同步事实来源。
  const feedbackRef = React.useRef('');
  const previewScrollRef = React.useRef<ScrollBoxHandle | null>(null);
  const applyFeedback = (next: string): void => {
    feedbackRef.current = next;
    setFeedback(next);
  };
  const rejectIndex = options.findIndex((option) => option.kind === 'reject');

  const decide = (index: number, withFeedback: boolean): void => {
    const option = options[index];
    if (option === undefined) return;
    const text = withFeedback && option.kind === 'reject' ? feedbackRef.current.trim() : '';
    onDecide(panelOutcomeOf(option.kind), {
      optionId: option.id,
      kind: option.kind,
      key: approval.key,
      ...(text === '' ? {} : { feedback: text }),
    });
  };
  /** Esc / Ctrl+C：直接拒绝（不会发送已输入的原因）。 */
  const reject = (): void => {
    if (rejectIndex >= 0) decide(rejectIndex, false);
    else onDecide('rejected', { optionId: 'reject', kind: 'reject', key: approval.key });
  };
  /** reason 字段是接受该字段的提示中聚焦的拒绝行。 */
  const reasonFocused = (): boolean =>
    acceptsFeedback && rejectIndex >= 0 && focusRef.current === rejectIndex;
  const appendFeedback = (text: string): void => {
    const points = [...feedbackRef.current, ...text];
    applyFeedback(points.slice(0, FEEDBACK_MAX_POINTS).join(''));
  };

  useInput(
    (input, key, event) => {
      if (compact && hasPreview) {
        const up = actionMatches('questionDetailUp', input, key);
        const down = actionMatches('questionDetailDown', input, key);
        if (up || down) {
          pagePreview(previewScrollRef.current, up ? -1 : 1);
          event.stopImmediatePropagation();
          return;
        }
      }
      if (key.escape || (key.ctrl && input === 'c')) {
        reject();
        return;
      }
      if (key.upArrow || (acceptsFeedback && key.tab && key.shift)) {
        setFocusIndex((index) => (index + options.length - 1) % options.length);
        return;
      }
      if (key.downArrow || (acceptsFeedback && key.tab)) {
        setFocusIndex((index) => (index + 1) % options.length);
        return;
      }
      if (isPlainReturnInput(input, key)) {
        decide(focusRef.current, true);
        return;
      }
      if (reasonFocused()) {
        // 原因字段：所有可打印内容都是文本，包括数字。
        if (key.isPasted === true) {
          const text = flattenPasteInline(input);
          if (text.trim() !== '') appendFeedback(text);
          return;
        }
        if (key.backspace) {
          applyFeedback([...feedbackRef.current].slice(0, -1).join(''));
          return;
        }
        if (!key.ctrl && !key.meta && input !== '' && !/[\u0000-\u001f\u007f]/u.test(input))
          appendFeedback(input);
        return;
      }
      // 数字选择选项。启用 `defaultToNo` 时没有任何单键可批准（只有
      // 可以选择拒绝）；在接收原因的 prompt 上
      // 持久化的 allow-always 也绝不是单个按键。
      if (/^[1-9]$/u.test(input)) {
        const index = Number(input) - 1;
        const option = options[index];
        if (option === undefined) return;
        if (approval.defaultToNo === true && option.kind !== 'reject') return;
        if (acceptsFeedback && option.kind === 'allow-always') return;
        decide(index, false);
      }
    },
    { isActive: true },
  );

  // ── 预览预算 ─────────────────────────────────────────────────────
  // 分隔线、继续询问、选项行和按键提示都是
  // 总是绘制；它们之间的预览文本必须折叠而不是
  // 使面板增长超出视口（#1664）。
  const contentCells = Math.max(8, columns - 4);
  // 该命令位于一个 paddingX={2} 的 Box 中，处于面板的 2+2 内。
  const commandCells = Math.max(8, columns - 8);
  const warningRows =
    (background ? 1 : 0) +
    (approval.subagentId === undefined ? 0 : 1) +
    (approval.external === true ? 1 : 0) +
    (approval.blockedPath === undefined ? 0 : 1);
  // 根边距 + 分隔线 + 内容边距 + 警告 + "proceed" + 选项
  // 边距 + 选项行 + 聚焦行的间隔 + 提示边距 + 提示。
  const fixedRows = 8 + warningRows + options.length;
  const previewBlockCount =
    (titleText === undefined ? 0 : 1) +
    (commandText === undefined ? 0 : 1) +
    (reasonText === undefined ? 0 : 1);
  const hasPreview = previewBlockCount + warningRows > 0;
  // 低于此下限时，即使每块只占一个标记也会遮住决策行。
  // 移除装饰性间隙，将所有请求文本放入一个有限视口。
  const compact = rows < fixedRows + previewBlockCount + COMPACT_FOOTER_ROWS;
  const hint =
    compact && hasPreview
      ? t('approval-hint-preview', {
          up: effectiveComboDisplay('questionDetailUp'),
          down: effectiveComboDisplay('questionDetailDown'),
        })
      : acceptsFeedback
        ? t('approval-hint-feedback')
        : t('approval-hint');
  const hintRows = wrapText(hint, contentCells, 'wrap').split('\n').length;
  // 分隔线和选择已标识决策。在极小的
  // 三选提示，在任何请求文本之前丢弃重复的问题。
  const showProceed =
    !compact || rows >= COMPACT_FOOTER_ROWS + 2 + options.length + hintRows + (hasPreview ? 1 : 0);
  const compactPreviewRows = Math.max(
    1,
    rows - COMPACT_FOOTER_ROWS - 1 - (showProceed ? 1 : 0) - options.length - hintRows,
  );
  let previewRowsLeft = Math.max(1, rows - fixedRows - CHROME_RESERVED_ROWS);
  // 存在的文本绝不被丢弃：预算用完后它仍保留
  // 其省略标记，最多每
  // 块。静默隐藏提问者的原因会被读作"没有原因"。
  const takePreview = (
    text: string | undefined,
    cells: number,
    cap: number,
  ): PreviewRowView | undefined => {
    if (text === undefined) return undefined;
    const view = clipPreviewRows(text, cells, Math.max(1, Math.min(cap, previewRowsLeft)));
    previewRowsLeft = Math.max(0, previewRowsLeft - view.rows.length - (view.omitted > 0 ? 1 : 0));
    return view;
  };
  // 受门控的命令才是决策所针对的：它占据预算
  // 首先，然后是后端的理由，再是提示句。
  const commandView = takePreview(commandText, commandCells, COMMAND_MAX_LINES);
  const reasonView = takePreview(reasonText, contentCells, REASON_MAX_LINES);
  const titleView = takePreview(titleText, contentCells, TITLE_MAX_LINES);
  /** 预览行（每行已换行到单行）及省略标记。 */
  const preview = (view: PreviewRowView | undefined, dim = false): React.ReactNode =>
    view === undefined ? null : (
      <>
        {view.rows.length > 0 && (
          <Text dimColor={dim} wrap="wrap">
            {view.rows.join('\n')}
          </Text>
        )}
        {view.omitted > 0 && (
          <Text dimColor wrap="truncate-end">
            {t('panel-preview-omitted', { count: view.omitted })}
          </Text>
        )}
      </>
    );

  const previewContent = (
    <>
      {background && (
        <Text color="warning">
          {t('approval-background-agent', { id: approval.agentId.slice(0, 8) })}
        </Text>
      )}
      {approval.subagentId !== undefined && (
        <Text color="warning">
          {t('approval-subagent', { id: approval.subagentId.slice(0, 8) })}
        </Text>
      )}
      {approval.external === true && (
        <Text color="warning" wrap="wrap">
          [external] {t('approval-external-hint')}
        </Text>
      )}
      {compact && titleText !== undefined ? (
        <Text wrap="wrap">{titleText}</Text>
      ) : (
        preview(titleView)
      )}
      {commandText !== undefined && (
        <Box flexDirection="column" paddingX={2}>
          {compact ? (
            <Text dimColor wrap="wrap">
              {commandText}
            </Text>
          ) : (
            preview(commandView, true)
          )}
        </Box>
      )}
      {compact && reasonText !== undefined ? (
        <Text dimColor wrap="wrap">
          {reasonText}
        </Text>
      ) : (
        preview(reasonView, true)
      )}
      {blockedPathText !== undefined && (
        <Text color="warning" wrap="wrap">
          {t('approval-blocked-path', { path: blockedPathText })}
        </Text>
      )}
    </>
  );

  return (
    <Box
      flexDirection="column"
      marginTop={compact ? 0 : 1}
      paddingLeft={2}
      paddingRight={2}
      width="100%"
    >
      <Divider color="permission" title={t('approval-waiting', { tool: toolNameText })} />
      <Box flexDirection="column" marginTop={compact ? 0 : 1}>
        {compact && hasPreview ? (
          <ScrollBox
            ref={previewScrollRef}
            flexDirection="column"
            height={compactPreviewRows}
            flexShrink={0}
          >
            {previewContent}
          </ScrollBox>
        ) : (
          previewContent
        )}
        {showProceed && (
          <Text dimColor wrap={compact ? 'truncate-end' : 'wrap'}>
            {t('approval-proceed')}
          </Text>
        )}
      </Box>
      <Box flexDirection="column" marginTop={compact ? 0 : 1}>
        {options.map((option, index) => {
          const focused = index === focusIndex;
          const hovered = index === hoverIndex;
          const label = optionLabel(option);
          const reasonLines =
            acceptsFeedback && option.kind === 'reject' && feedback !== ''
              ? feedbackRowLines(
                  `${index + 1}. `,
                  label,
                  feedback,
                  columns,
                  compact ? 1 : FEEDBACK_MAX_LINES,
                )
              : undefined;
          return (
            <Box
              key={option.id}
              flexDirection="row"
              marginTop={!compact && focused ? 1 : 0}
              onClick={() => decide(index, true)}
              onMouseEnter={() => setHoverIndex(index)}
              onMouseLeave={() => setHoverIndex((current) => (current === index ? -1 : current))}
              backgroundColor={hovered && !focused ? 'userMessageBackgroundHover' : undefined}
            >
              <Box width={1} flexShrink={0}>
                <Text color={focused ? 'accent' : undefined} bold={focused}>
                  {focused ? POINTER : ' '}
                </Text>
              </Box>
              {reasonLines === undefined ? (
                <Text
                  bold={focused}
                  color={focused ? 'accent' : undefined}
                  wrap={compact ? 'truncate-end' : 'wrap'}
                >
                  {index + 1}. {label}
                </Text>
              ) : (
                <Box flexDirection="column">
                  {reasonLines.map((line, row) => (
                    <Text
                      key={row}
                      bold={focused}
                      color={focused ? 'accent' : undefined}
                      wrap="truncate-end"
                    >
                      {line}
                    </Text>
                  ))}
                </Box>
              )}
            </Box>
          );
        })}
      </Box>
      <Box marginTop={compact ? 0 : 1}>
        <Text dimColor>{hint}</Text>
      </Box>
    </Box>
  );
}
