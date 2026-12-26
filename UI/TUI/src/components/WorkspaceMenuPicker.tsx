// UI/TUI/src/components/WorkspaceMenuPicker.tsx
import React from 'react';

import { t } from '../i18n';
import { Box, Text } from '../ui';
import { HintLine } from './design-system/HintLine';
import { Pane } from './design-system/Pane';
import { Select } from './Select';

/**
 * 裸 `/workspace` 操作菜单：内置子命令（resume / rename /
 * open）加上任何动态注册的工作区扩展。Enter 通过与手动键入子命令
 * 相同的路径运行聚焦的动作；
 * 需要自由文本的动作（rename/open）回退到其用法提示。
 */
export function WorkspaceMenuPicker({
  options,
  focusIndex,
  onPick,
}: {
  options: readonly { id: string; label: string; description: string }[];
  focusIndex: number;
  /** 鼠标选择（全屏）：报告点击行的索引——Chat
   *  使用与键盘 Enter 相同的代码路径应用它。 */
  onPick?: (index: number) => void;
}): React.ReactNode {
  return (
    <Pane color="permission">
      <Box flexDirection="column">
        <Box marginBottom={1}>
          <Text color="remember" bold>
            {t('workspace-menu-title')}
          </Text>
        </Box>
        <Select
          options={options.map((option) => ({
            value: option.id,
            label: option.label,
            description: option.description,
          }))}
          focusIndex={focusIndex}
          selectedValue={undefined}
          onPick={onPick === undefined ? undefined : (index) => onPick(index)}
        />
        <Text dimColor italic>
          <HintLine text={t('hint-confirm-exit')} />
        </Text>
      </Box>
    </Pane>
  );
}
