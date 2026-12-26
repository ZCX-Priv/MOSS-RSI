// UI/TUI/src/components/WorkspaceFlowPicker.tsx
import React from 'react';

import { t } from '../i18n';
import { Box, InputCaret, Text } from '../ui';
import type { TuiWorkspaceChoice } from '../workspaces';
import { HintLine } from './design-system/HintLine';
import { ListItem } from './design-system/ListItem';
import { Pane } from './design-system/Pane';

const WINDOW = 8;

/** 工作区提供方命令返回的通用嵌套选择界面。 */
export function WorkspaceFlowPicker({
  title,
  choices,
  focusIndex,
  busy = false,
  input = null,
  onPick,
}: {
  title: string;
  choices: readonly TuiWorkspaceChoice[];
  focusIndex: number;
  busy?: boolean;
  input?: { value: string; cursor: number; placeholder?: string } | null;
  /** 鼠标选择（全屏）：报告被点击行的绝对索引——Chat 使用与键盘 Enter
   *  相同的代码路径应用它。忙碌时（键盘也会被吞掉）以及内联文本输入
   *  掌控交互时，各行无响应。 */
  onPick?: (index: number) => void;
}): React.ReactNode {
  const start = Math.max(0, Math.min(focusIndex - Math.floor(WINDOW / 2), choices.length - WINDOW));
  const visible = choices.slice(start, start + WINDOW);
  const caretChar = input === null ? ' ' : ([...input.value.slice(input.cursor)][0] ?? ' ');
  return (
    <Pane color="permission">
      <Box flexDirection="column">
        <Box marginBottom={1}>
          <Text color="remember" bold>
            {title}
          </Text>
        </Box>
        {visible.map((choice, index) => (
          <ListItem
            key={choice.id}
            isFocused={start + index === focusIndex}
            isSelected={false}
            description={choice.description}
            disabled={busy}
            declareCursor={input === null}
            showScrollUp={index === 0 && start > 0}
            showScrollDown={index === visible.length - 1 && start + visible.length < choices.length}
            onClick={
              onPick !== undefined && !busy && input === null
                ? () => onPick(start + index)
                : undefined
            }
          >
            {choice.badge ? `${choice.badge} | ` : ''}
            {choice.label}
          </ListItem>
        ))}
        {input !== null && (
          <Box marginTop={1}>
            <Text color="remember">* </Text>
            {input.value.length === 0 ? (
              <>
                <InputCaret> </InputCaret>
                <Text dimColor>{input.placeholder ?? ''}</Text>
              </>
            ) : (
              <>
                <Text>{input.value.slice(0, input.cursor)}</Text>
                <InputCaret>{caretChar}</InputCaret>
                <Text>{input.value.slice(input.cursor + caretChar.length)}</Text>
              </>
            )}
          </Box>
        )}
      </Box>
      <Text dimColor italic>
        <HintLine
          text={
            busy
              ? t('workspace-flow-loading')
              : input !== null
                ? t('workspace-flow-input-hint')
                : choices[focusIndex]?.input !== undefined
                  ? t('workspace-flow-edit-hint')
                  : t('workspace-flow-hint')
          }
        />
      </Text>
    </Pane>
  );
}
