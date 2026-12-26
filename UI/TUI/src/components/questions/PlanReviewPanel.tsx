// UI/TUI/src/components/questions/PlanReviewPanel.tsx
/**
 * 计划审查面板——面向 MOSS 用户交互接缝的退出计划模式决策卡片。plan-mode
 * 的 `exit_plan_mode` 工具通过 `ctx.userQuestions` 询问，携带
 * `intent: { kind: 'plan-review', approve }`：计划 markdown 在 `detail` 中
 * 到达，批准/拒绝选项在 `options` 中（标签原样——协议用询问者自己的标签
 * 作答）。
 *
 * 与协议精确对应的答案映射（moss-plan-mode）：
 * - 批准：`{ selected: [intent.approve] }`——custom 必须缺省，否则 plan-mode
 *   会将其视为带反馈继续规划。询问者可以命名更多批准选项
 *   （`intent.approveAlso`，例如 MOSS 的“批准，但继续询问编辑”）：它们
 *   遵循同样的干净答案规则。
 * - 继续规划 / 反馈：`{ selected: [declineLabel], custom? }`，其中
 *   declineLabel 在询问者命名时为 `intent.decline`，否则为第一个不批准的
 *   选项（moss-plan-mode 不命名任何选项）。
 * - Esc / Ctrl+C：存储以 ASK_CANCELLED 拒绝，plan-mode 将其解读为“用户
 *   关闭了审查以便改为发言”。
 *
 * 粘贴在反馈行上像编辑器一样工作：Ctrl+V/Alt+V（键位映射 `paste` 绑定）
 * 读取系统剪贴板，括号粘贴插入其分块——换行/控制字符展平为空格，且粘贴
 * 内容绝不会选中选项或批准（粘贴的数字或一串换行是文本，不是快速选择或
 * 回车）。编辑状态（值 + 光标）放在按事件同步变更的 ref 中——一个 stdin
 * 分块就是一个 React 批次，而剪贴板读取是异步解析的——光标按码点计数，
 * 使 emoji 绝不会被 ←/→/⌫/Del 拆分（与插件 InputDialog 相同的契约）。
 */

import React from 'react';

import type { QuestionIntentView, QuestionSelection } from '../../channel/questions';
import { t } from '../../i18n';
import type { DOMElement } from '../../ink/dom';
import { useDeclaredCursor, useNativeCursor } from '../../ink/hooks/useDeclaredCursor';
import { measureElement } from '../../ink/measure-element';
import { graphemeGridWidth, stringWidth } from '../../ink/string-width';
import { wrapText } from '../../ink/wrap-text';
import { type ClipboardRead, readClipboard } from '../../lib/clipboard';
import { getGraphemeSegmenter } from '../../lib/intl';
import { actionMatches, comboDisplay, primaryComboString } from '../../lib/keymap';
import { isPlainReturnInput } from '../../lib/modifiers';
import { flattenPasteInline } from '../../view/sanitize';
import { wrapPathWidth } from '../../sessions/format';
import { POINTER } from '../../terminal-utils/figures';
import { Box, ScrollBox, type ScrollBoxHandle, Text, useInput, useTerminalSize } from '../../ui';
import { Divider } from '../design-system/Divider';
import { Markdown } from '../Markdown';

const PENCIL = '*';

/** 网格绘制和原生光标移动各自遵循自己的单元格模型。 */
function feedbackCells(text: string, native = false): number {
  let cells = 0;
  for (const { segment } of getGraphemeSegmenter().segment(text)) {
    cells += native ? stringWidth(segment) : graphemeGridWidth(segment);
  }
  return cells;
}

/** 在光标单元格绘制一个完整字形，编辑多点字形内部时
 * 不拆分簇，也不消耗后续文本。 */
function feedbackGlyphAt(text: string, column: number): { start: number; end: number } {
  let cells = 0;
  for (const { segment, index } of getGraphemeSegmenter().segment(text)) {
    cells += feedbackCells(segment);
    if (cells > column) return { start: index, end: index + segment.length };
  }
  return { start: text.length, end: text.length };
}

function layoutFeedback(display: string, width: number, focused: boolean) {
  const rows: { text: string; start: number; continuationWidth?: number }[] = [];
  let start = 0;
  for (const paragraph of display.split('\n')) {
    const measure = (text: string) => ({ text, cells: feedbackCells(text) });
    let pieces = wrapText(paragraph, width, 'wrap').split('\n').map(measure);
    // 连写在 wrap-ansi、单元格绘制和 Text 截断之间可能不同。
    if (pieces.some((piece) => piece.cells > width || stringWidth(piece.text) > width)) {
      pieces = wrapPathWidth(paragraph.normalize(), width).map(measure);
    }
    let continuationWidth: number | undefined;
    for (const { text, cells } of pieces) {
      rows.push({ text, start, continuationWidth });
      start += text.length;
      continuationWidth = cells;
    }
    if (focused) {
      // 在硬换行结尾（或输入末尾）保留光标单元格。
      if (continuationWidth === width || stringWidth(rows[rows.length - 1]!.text) === width) {
        rows.push({ text: ' ', start, continuationWidth });
      } else rows[rows.length - 1]!.text += ' ';
    }
    start++; // 源中的 LF，在绘制的行中缺失
  }
  return rows;
}

/**
 * 反馈字段的粘贴上限，以码点计 —— 与
 * AskUserQuestionPanel 的 ANSWER_PASTE_MAX_POINTS 成对的常量（相同的输入契约）：
 * 键入天然有界，但误按 Ctrl+V 粘贴文件/日志不得
 * 撑大反馈行或发送兆字节级的 `custom`。故意设置得
 * 宽松；行内错误会指明该上限。
 */
const ANSWER_PASTE_MAX_POINTS = 8000;

type PlanReviewPanelProps = {
  /** 计划评审问题（intent.kind === 'plan-review'）。 */
  readonly question: {
    readonly question: string;
    readonly header?: string;
    readonly detail?: string;
    readonly options?: ReadonlyArray<{ readonly label: string; readonly description?: string }>;
    readonly intent?: Extract<QuestionIntentView, { readonly kind: 'plan-review' }>;
  };
  readonly onAnswer: (selection: QuestionSelection) => void;
  /** Esc / Ctrl+C——关闭以改为直接发言（ASK_CANCELLED）。 */
  readonly onCancel: () => void;
  /**
   * 测试接缝：用于 Ctrl+V 粘贴分支的剪贴板读取器。默认为
   * 真实的跨平台读取器；无头验证注入一个伪造实现。
   */
  readonly readClipboardOverride?: () => Promise<ClipboardRead>;
};

export function PlanReviewPanel({
  question,
  onAnswer,
  onCancel,
  readClipboardOverride,
}: PlanReviewPanelProps): React.ReactNode {
  const options = question.options ?? [];
  const approveLabel = question.intent?.approve ?? options[0]?.label;
  const approveAlso = question.intent?.approveAlso ?? [];
  const approves = (label: string | undefined): boolean =>
    label !== undefined && (label === approveLabel || approveAlso.includes(label));
  const declineLabel =
    question.intent?.decline ?? options.find((option) => !approves(option.label))?.label;
  /** 行：提问者的选项加上末尾的反馈输入行。 */
  const rowCount = options.length + 1;
  const [focusIndex, setFocusIndex] = React.useState(0);
  const [feedback, setFeedback] = React.useState('');
  const [cursor, setCursor] = React.useState(0);
  const [error, setError] = React.useState<string | null>(null);
  // 处理器的同步真值源（见模块头部）：
  // 一个 stdin 块就是一个 React 批次，且剪贴板读取会在……解析
  // 异步地 — 状态镜像仅用于重新渲染。
  const textRef = React.useRef('');
  const cursorRef = React.useRef(0);
  /** 每次文本/插入符变更的唯一入口：先更新 refs，再更新
   *  状态镜像，让渲染看到已提交的值。 */
  const applyFeedback = (nextText: string, nextCursor: number): void => {
    textRef.current = nextText;
    cursorRef.current = nextCursor;
    setFeedback(nextText);
    setCursor(nextCursor);
  };
  /** 组件挂载期间为 true（异步剪贴板续体
   *  守卫：用户先回答时面板可能已卸载）。 */
  const mountedRef = React.useRef(true);
  React.useEffect(
    () => () => {
      mountedRef.current = false;
    },
    [],
  );
  /** 剪贴板读取进行中时为 true（忽略重复的 Ctrl+V）。 */
  const pasteBusyRef = React.useRef(false);
  const clipboardReader = readClipboardOverride ?? readClipboard;
  const { rows: terminalRows, columns } = useTerminalSize();
  const field = React.useRef<DOMElement | null>(null);
  const [feedbackWidth, setFeedbackWidth] = React.useState(Math.max(1, columns - 7));
  React.useLayoutEffect(() => {
    if (!field.current) return;
    const measured = measureElement(field.current).width;
    if (measured > 0 && measured !== feedbackWidth) setFeedbackWidth(measured);
  });
  const inputFocused = focusIndex === options.length;
  const offset = [...feedback].slice(0, cursor).join('').length;
  // 编辑按码点计数，包括字素内部的位置。保留
  // 该源前缀用于光标；只有绘制的字形会被聚类。
  const beforeCaret = feedback.slice(0, offset);
  const display = inputFocused ? feedback : beforeCaret + '▏' + feedback.slice(offset);
  // 显式绘制这些相同的行。在编辑器中，软换行处的空格
  // 需要独立的单元格：其两侧是不同的插入位置。
  const lines = React.useMemo(
    () => layoutFeedback(display, feedbackWidth, inputFocused),
    [display, feedbackWidth, inputFocused],
  );
  const displayOffset = beforeCaret.normalize().length;
  let caretLine = lines.findLastIndex((row) => row.start <= displayOffset);
  const inLine = displayOffset - lines[caretLine]!.start;
  const native = useNativeCursor();
  let caretColumn = feedbackCells(lines[caretLine]!.text.slice(0, inLine), native);
  // 一个不完整的 ZWJ 簇可能已经占据完整的单元格宽度，而其
  // UTF-16 偏移仍位于上一行的文本内。
  if (caretColumn >= feedbackWidth && caretLine + 1 < lines.length) {
    caretLine++;
    caretColumn = 0;
  }
  const caretRef = useDeclaredCursor({
    line: 0,
    column: caretColumn,
    active: true,
    visible: native && inputFocused,
  });
  // Chat 外壳（状态行）+ 面板脚手架（分隔线、问题、
  // 间距、提示）在计划正文之前占用十二行——同样
  // 常量与 AskUserQuestionPanel 相同。选项/反馈/错误行
  // 额外计入，使很长的 markdown 详情无法将它们挤出屏幕。
  // 需要确定的 `height`（而不仅是 maxHeight）：否则
  // ScrollBox 随 markdown 增长，scrollBy 是空操作。
  const optionRows =
    React.useMemo(() => {
      // 选项文本比反馈早一个单元格开始。长标签
      // 和描述在分屏变窄时会占据多行。
      const width = feedbackWidth + 1;
      const height = (text: string): number => wrapText(text, width, 'wrap').split('\n').length;
      return options.reduce(
        (sum, option, i) =>
          sum +
          height(`${i + 1}. ${option.label}`) +
          (option.description === undefined ? 0 : height(option.description)),
        0,
      );
    }, [options, feedbackWidth]) +
    1 /* 焦点行间隙 */ +
    1; /* 反馈行 */
  const reservedRows = 12 + optionRows + (error === null ? 0 : 2);
  // 下限为零而非四：在较矮的终端上，决策行会占满
  // 预算且没有剩余的计划主体行。在此强制四行会重新撑大
  // 面板超出视口并再次把控件挤出屏幕——这
  // 正是该面板旨在防止的回归。当没有剩余内容时，
  // 主体视口被完全省略（零高度的 ScrollBox 既不
  // 可读，也不是有用的滚轮目标）。
  const bodyReserve = question.detail === undefined ? 0 : 1;
  const feedbackRows = Math.min(
    lines.length,
    Math.max(1, terminalRows - reservedRows + 1 - bodyReserve),
  );
  const firstLine = Math.max(0, caretLine - feedbackRows + 1);
  const detailMax = Math.max(0, terminalRows - reservedRows - (feedbackRows - 1));
  const detailScrollRef = React.useRef<ScrollBoxHandle | null>(null);

  const moveFocus = (delta: 1 | -1): void => {
    setFocusIndex((index) => (index + delta + rowCount) % rowCount);
    setError(null);
  };

  /** 在任意位置输入都会追加到反馈缓冲区并聚焦输入
   *  行——plan 审查没有“附加”语义：批准必须是干净的。 */
  const appendFeedback = (text: string): void => {
    applyFeedback(textRef.current + text, cursorRef.current + [...text].length);
    setFocusIndex(options.length);
    setError(null);
  };

  const backspaceFeedback = (): void => {
    const points = [...textRef.current];
    const at = cursorRef.current;
    if (at <= 0) return;
    points.splice(at - 1, 1);
    applyFeedback(points.join(''), at - 1);
  };

  /**
   * 两种传输方式（括号粘贴块和异步剪贴板读取）共用的粘贴路径入口。
   * 换行/控制字符扁平化为空格；没有可见内容的块不插入任何内容，
   * 超过上限的块会被拒绝（绝不截断）。文本落点与普通输入一致：
   * 反馈行获得焦点时插入光标处，否则在输入行获得焦点时
   * 追加到尾部（在选项行上输入的行为正是如此）。
   * 绝不会快速选择或提交。
   * @returns 'ok' | 'empty'（没有可插入的可见内容）| 'too-long'
   */
  const insertPastedFeedback = (raw: string, atCaret: boolean): 'ok' | 'empty' | 'too-long' => {
    const text = flattenPasteInline(raw);
    if (text.trim() === '') return 'empty';
    if ([...text].length > ANSWER_PASTE_MAX_POINTS) return 'too-long';
    const points = [...textRef.current];
    const at = atCaret ? cursorRef.current : points.length;
    points.splice(at, 0, ...text);
    applyFeedback(points.join(''), at + [...text].length);
    if (!atCaret) setFocusIndex(options.length);
    return 'ok';
  };

  /** 超限粘贴的内联错误（两种传输方式共用）。 */
  const pasteTooLongError = (): string =>
    t('question-paste-too-long', { n: ANSWER_PASTE_MAX_POINTS });

  /** Ctrl+V/Alt+V 触发：读取系统剪贴板并插入其文本。 */
  const pasteFromClipboard = (): void => {
    if (pasteBusyRef.current) return;
    pasteBusyRef.current = true;
    // 捕获按键请求的落点（在选项上输入
    // 行追加 + 聚焦）；读取稍后解析，在用户可能
    // 已移动焦点或已输入（ref 使两者都安全）。
    const atCaret = inputFocused;
    void clipboardReader()
      .then((content) => {
        if (!mountedRef.current) return;
        if (content === null || content.kind === 'unavailable') {
          setError(t(content === null ? 'input-clipboard-empty' : 'input-clipboard-unavailable'));
          return;
        }
        if (content.kind !== 'text') {
          // 文件/图像提供项在反馈字段中没有文本形式。
          setError(t('question-paste-not-text'));
          return;
        }
        if (content.text === '') {
          setError(t('input-clipboard-empty'));
          return;
        }
        const result = insertPastedFeedback(content.text, atCaret);
        setError(result === 'too-long' ? pasteTooLongError() : null);
      })
      .catch(() => {
        if (mountedRef.current) setError(t('input-clipboard-read-failed'));
      })
      .finally(() => {
        pasteBusyRef.current = false;
      });
  };

  /** 拒绝答案：询问方指定了另一选项时取其标签，
   *  否则为空选择（plan 模式将任何非批准视为拒绝）。 */
  const declineSelected = (): string[] => (declineLabel !== undefined ? [declineLabel] : []);

  /** 在选项行按 Enter。缓冲区中有反馈时批准是
   *  错误的——协议会静默将其读作 keep-planning。 */
  const submitOption = (index: number): void => {
    const label = options[index]?.label;
    if (label === undefined) return;
    const text = textRef.current.trim();
    if (approves(label) && text !== '') {
      setError(t('plan-review-approve-needs-empty'));
      return;
    }
    if (approves(label)) {
      onAnswer({ selected: [label] });
      return;
    }
    onAnswer({ selected: [label], ...(text !== '' ? { custom: text } : {}) });
  };

  /** 在反馈行按 Enter：有文本则路由到 keep-planning-with-feedback；
   *  为空则是普通 keep-planning。 */
  const submitFeedback = (): void => {
    const text = textRef.current.trim();
    onAnswer({ selected: declineSelected(), ...(text !== '' ? { custom: text } : {}) });
  };

  useInput(
    (input, key, event) => {
      // 在此面板挂载期间抢占滚轮，使 Chat 的回退逻辑无法
      // 滚动会话记录。Position-first 在……时已经命中 ScrollBox
      // 指针悬停其上；这涵盖选项/提示行以及任何
      // dispatchWheelAt 未命中。Up/Down 保留在决策行上。
      if (key.wheelUp || key.wheelDown) {
        detailScrollRef.current?.scrollBy(key.wheelUp ? -3 : 3);
        event.stopImmediatePropagation();
        return;
      }
      if (key.escape || (key.ctrl && input === 'c')) {
        onCancel();
        return;
      }

      // ── 粘贴 ─────────────────────────────────────────────────────────
      // 括号粘贴作为标记 isPasted 的单个块到达。它……的位置
      // 落点镜像普通输入：在反馈行的光标处，否则
      // 追加到尾部，并聚焦反馈行。它从不选择
      // 一个选项——粘贴的数字或全换行块是文本，而不是
      // 快速选择或 Enter 按键（isPlainReturnInput 拒绝粘贴）。
      if (key.isPasted === true) {
        if (input !== '') {
          const result = insertPastedFeedback(input, inputFocused);
          setError(result === 'too-long' ? pasteTooLongError() : null);
        }
        return;
      }
      // 剪贴板粘贴（默认 Ctrl+V / Alt+V — 键位映射 `paste`
      // 绑定，可在 /settings 中重新映射）：raw 模式把按键交给
      // 应用，因此在此读取剪贴板（与 composer 的 arm 逻辑一致）。
      if (actionMatches('paste', input, key)) {
        pasteFromClipboard();
        return;
      }

      if (inputFocused) {
        if (key.upArrow) {
          moveFocus(-1);
          return;
        }
        if (key.downArrow) {
          moveFocus(1);
          return;
        }
        if (isPlainReturnInput(input, key)) {
          submitFeedback();
          return;
        }
        if (key.backspace) {
          backspaceFeedback();
          return;
        }
        if (key.delete) {
          const points = [...textRef.current];
          const at = cursorRef.current;
          if (at < points.length) {
            points.splice(at, 1);
            applyFeedback(points.join(''), at);
          }
          return;
        }
        if (key.leftArrow) {
          applyFeedback(textRef.current, Math.max(0, cursorRef.current - 1));
          return;
        }
        if (key.rightArrow) {
          applyFeedback(
            textRef.current,
            Math.min([...textRef.current].length, cursorRef.current + 1),
          );
          return;
        }
        if (key.home) {
          applyFeedback(textRef.current, 0);
          return;
        }
        if (key.end) {
          applyFeedback(textRef.current, [...textRef.current].length);
          return;
        }
        if (!key.ctrl && !key.meta && input) {
          // 在活动光标处的普通输入（一段文本可能携带多个
          // 一个事件中的多个字符——例如未加括号的终端粘贴）。
          const points = [...textRef.current];
          const at = cursorRef.current;
          points.splice(at, 0, ...input);
          applyFeedback(points.join(''), at + [...input].length);
          setError(null);
        }
        return;
      }

      // 一个选项行。
      if (key.upArrow) {
        moveFocus(-1);
        return;
      }
      if (key.downArrow) {
        moveFocus(1);
        return;
      }
      if (isPlainReturnInput(input, key)) {
        submitOption(focusIndex);
        return;
      }
      if (key.backspace) {
        if (textRef.current !== '') backspaceFeedback();
        return;
      }
      if (!key.ctrl && !key.meta && input) {
        // 数字快速选择会直接提交选项——但仅当有
        // 空缓冲区；有待处理反馈时，数字是反馈字符。
        const digit = /^[1-9]$/.test(input) ? Number(input) : 0;
        if (textRef.current === '' && digit >= 1 && digit <= options.length) {
          submitOption(digit - 1);
          return;
        }
        appendFeedback(input);
      }
    },
    { isActive: true },
  );

  /** 鼠标：点击决策行 = 聚焦它 + 提交（与 Enter 相同）。 */
  const [hoverIndex, setHoverIndex] = React.useState(-1);
  const clickOption = (index: number): void => {
    setFocusIndex(index);
    submitOption(index);
  };
  /** 鼠标：点击反馈行使其获得焦点。 */
  const focusFeedbackRow = (): void => {
    setFocusIndex(options.length);
    setError(null);
  };

  return (
    <Box flexDirection="column" marginTop={1} paddingLeft={2} paddingRight={2} width="100%">
      <Divider
        color="permission"
        title={` ${question.header ?? t('plan-review-fallback-header')} `}
      />
      <Box flexDirection="column" marginTop={1}>
        <Text bold wrap="wrap">
          {question.question}
        </Text>
        {question.detail !== undefined && detailMax > 0 && (
          <Box flexDirection="column" marginTop={1} height={detailMax} flexShrink={0}>
            <ScrollBox ref={detailScrollRef} flexDirection="column" flexGrow={1} height={detailMax}>
              <Markdown>{question.detail}</Markdown>
            </ScrollBox>
          </Box>
        )}
      </Box>
      <Box flexDirection="column" marginTop={1}>
        {options.map((option, index) => {
          const focused = index === focusIndex;
          const isApprove = approves(option.label);
          return (
            <Box
              key={option.label}
              flexDirection="row"
              marginTop={focused ? 1 : 0}
              onClick={() => clickOption(index)}
              onMouseEnter={() => setHoverIndex(index)}
              onMouseLeave={() => setHoverIndex((current) => (current === index ? -1 : current))}
              backgroundColor={
                hoverIndex === index && !focused ? 'userMessageBackgroundHover' : undefined
              }
            >
              <Box width={1} flexShrink={0}>
                <Text color={focused ? 'accent' : undefined} bold={focused}>
                  {focused ? POINTER : ' '}
                </Text>
              </Box>
              <Box flexDirection="column" marginLeft={1}>
                <Text
                  bold={focused}
                  color={focused || isApprove ? 'accent' : undefined}
                  wrap="wrap"
                >
                  {index + 1}. {option.label}
                </Text>
                {option.description !== undefined && (
                  <Text dimColor wrap="wrap">
                    {option.description}
                  </Text>
                )}
              </Box>
            </Box>
          );
        })}
        <Box
          flexDirection="row"
          marginTop={inputFocused ? 1 : 0}
          onClick={focusFeedbackRow}
          onMouseEnter={() => setHoverIndex(options.length)}
          onMouseLeave={() =>
            setHoverIndex((current) => (current === options.length ? -1 : current))
          }
          backgroundColor={
            hoverIndex === options.length && !inputFocused
              ? 'userMessageBackgroundHover'
              : undefined
          }
        >
          <Box width={1} flexShrink={0}>
            <Text color={inputFocused ? 'accent' : undefined} bold={inputFocused}>
              {inputFocused ? POINTER : ' '}
            </Text>
          </Box>
          <Box width={1} flexShrink={0}>
            <Text color={inputFocused ? 'accent' : 'suggestion'}>{PENCIL}</Text>
          </Box>
          <Box ref={field} flexDirection="column" flexGrow={1} flexBasis={0} marginLeft={1}>
            {feedback === '' && !inputFocused ? (
              <Text ref={caretRef}>
                {' '}
                <Text dimColor>{t('plan-review-feedback-placeholder')}</Text>
              </Text>
            ) : (
              lines
                .slice(firstLine, firstLine + feedbackRows)
                .map(({ text: line, continuationWidth }, index) => {
                  const active = firstLine + index === caretLine;
                  const glyph =
                    active && inputFocused && !native
                      ? feedbackGlyphAt(line, caretColumn)
                      : undefined;
                  return (
                    <Box
                      key={firstLine + index}
                      width={feedbackWidth}
                      flexShrink={0}
                      softWrapContinuation={index === 0 ? undefined : continuationWidth}
                    >
                      <Text ref={active ? caretRef : undefined} wrap="truncate-end">
                        {glyph !== undefined ? (
                          <>
                            {line.slice(0, glyph.start)}
                            <Text inverse>{line.slice(glyph.start, glyph.end) || ' '}</Text>
                            {line.slice(glyph.end)}
                          </>
                        ) : (
                          line
                        )}
                      </Text>
                    </Box>
                  );
                })
            )}
          </Box>
        </Box>
      </Box>
      {error !== null && (
        <Box marginTop={1}>
          <Text color="error">{error}</Text>
        </Box>
      )}
      <Box marginTop={1}>
        <Text dimColor>
          {t('plan-review-hint', { paste: comboDisplay(primaryComboString('paste')) })}
        </Text>
      </Box>
    </Box>
  );
}
