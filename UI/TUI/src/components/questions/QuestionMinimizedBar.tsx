// UI/TUI/src/components/questions/QuestionMinimizedBar.tsx
import React from 'react';

import { t } from '../../i18n';
import { effectiveComboDisplay } from '../../lib/keymap';
import { Box, Text } from '../../ui';

/**
 * 提问面板挂起条 — the two-line stand-in for a folded questionnaire
 * (manual collapse; the ask stays parked and the panel stays mounted, so
 * drafts survive).
 *
 * Line 1 mirrors the GoalTodoPanel fold-header language: a dim `▸` (folded
 * state), the same progress title as the expanded header, then the first
 * line of the question truncated to whatever width remains. The whole row
 * is clickable (fullscreen mouse) and hover-highlighted to expand.
 *
 * Line 2 is the permanent "answer pending" affordance — a blinking pause
 * glyph (`⏸` toggled dim/bright on a local interval that lives only while
 * the bar is mounted) plus the waiting text and the fold key hint. The key
 * label follows keymap remaps via effectiveComboString, like the /settings
 * shortcut rows.
 *
 * The component is deliberately dumb: the parent formats the strings, so
 * the bar owns only its local hover/blink state.
 */
const BLINK_MS = 500;

type QuestionMinimizedBarProps = {
  /** Progress title, same text as the expanded panel's Divider header
   *  (e.g. ` 📋 提问 · 第 2/5 题 · 还剩 3 题 `). */
  readonly progress: string;
  /** 问题正文的第一行，由布局截断。 */
  readonly questionText: string;
  /** 展开回完整面板（Ctrl+K / Esc / 点击）。 */
  readonly onExpand: () => void;
};

export function QuestionMinimizedBar({
  progress,
  questionText,
  onExpand,
}: QuestionMinimizedBarProps): React.ReactNode {
  const [blinkOn, setBlinkOn] = React.useState(true);
  const [hovered, setHovered] = React.useState(false);
  // 暂停符号通过出现和消失来闪烁（可见→消失
  // 的节拍读作真正的闪烁；dim↔normal 太微妙）。关闭阶段
  // 必须恰好占据字形的宽度，否则等待中的文本会左移
  // 且每拍右对齐：'⏸ ' 测量为 2 列（⏸ 在此是窄的 1 列
  // 字形），因此替换为两个空格。仅在……时闪烁
  // 该栏存在；卸载时清除定时器。
  React.useEffect(() => {
    const id = setInterval(() => setBlinkOn((previous) => !previous), BLINK_MS);
    return () => clearInterval(id);
  }, []);
  const waiting = `${t('question-fold-waiting')} - ${t('question-fold-expand', {
    combo: effectiveComboDisplay('questionFold'),
  })}`;
  return (
    <Box flexDirection="column" marginTop={1} paddingLeft={2} paddingRight={2} width="100%">
      <Box
        flexDirection="row"
        height={1}
        onClick={onExpand}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        backgroundColor={hovered ? 'userMessageBackgroundHover' : undefined}
      >
        <Text dimColor>{'> '}</Text>
        <Text dimColor>{progress}</Text>
        <Box flexGrow={1} flexShrink={1} marginLeft={1}>
          <Text wrap="truncate">{questionText}</Text>
        </Box>
      </Box>
      <Box flexDirection="row" height={1}>
        <Text>{blinkOn ? '|| ' : '  '}</Text>
        <Text dimColor wrap="truncate">
          {waiting}
        </Text>
      </Box>
    </Box>
  );
}
