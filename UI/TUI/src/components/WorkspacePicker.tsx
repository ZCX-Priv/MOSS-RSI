// UI/TUI/src/components/WorkspacePicker.tsx
import React from 'react';

import { t } from '../i18n';
import { Box, Text } from '../ui';
import type { TuiWorkspaceTarget } from '../workspaces';
import { HintLine } from './design-system/HintLine';
import { ListItem } from './design-system/ListItem';
import { Pane } from './design-system/Pane';

const WINDOW = 8;

/** 由本地及可选提供方贡献的 `/workspace` 目标选择器。 */
export function WorkspacePicker({
  targets,
  focusIndex,
  currentCwd,
  onPick,
}: {
  targets: readonly TuiWorkspaceTarget[];
  focusIndex: number;
  currentCwd: string;
  /** 鼠标选择（全屏）：报告所点击行的绝对索引——
   *  Chat 用与键盘 Enter 相同的代码路径应用它。 */
  onPick?: (index: number) => void;
}): React.ReactNode {
  const start = Math.max(0, Math.min(focusIndex - Math.floor(WINDOW / 2), targets.length - WINDOW));
  const visible = targets.slice(start, start + WINDOW);
  return (
    <Pane color="permission">
      <Box flexDirection="column">
        <Box marginBottom={1}>
          <Text color="remember" bold>
            {t('workspace-picker-title')}
          </Text>
        </Box>
        {visible.map((target, index) => (
          <ListItem
            key={target.uri}
            isFocused={start + index === focusIndex}
            isSelected={target.cwd === currentCwd}
            description={target.description ?? target.uri}
            showScrollUp={index === 0 && start > 0}
            showScrollDown={index === visible.length - 1 && start + visible.length < targets.length}
            onClick={onPick === undefined ? undefined : () => onPick(start + index)}
          >
            {target.badge} | {target.label}
          </ListItem>
        ))}
      </Box>
      <Text dimColor italic>
        <HintLine text={t('workspace-picker-hint')} />
      </Text>
    </Pane>
  );
}
