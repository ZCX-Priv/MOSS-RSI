// UI/TUI/src/components/PlanPicker.tsx
import React from 'react';

import { t } from '../i18n';
import { Box, Text } from '../ui';
import { HintLine } from './design-system/HintLine';
import { Pane } from './design-system/Pane';
import { Select } from './Select';

/**
 * `/plan` 开关选择器。命令本身由 MOSS 侧注册；
 * 单独输入 `/plan` 会打开此选择器（并标记当前状态），按 Enter 会通过
 * 与手动输入参数相同的外部命令路径派发 `/plan` 或 `/plan off`。
 */
export function PlanPicker({
  focusIndex,
  currentOn,
  onPick,
}: {
  focusIndex: number;
  currentOn: boolean;
  /** 鼠标选择（全屏）：点击行的绝对索引（Chat 使用
   *  与键盘 Enter 相同的代码路径应用）。 */
  onPick?: (index: number) => void;
}): React.ReactNode {
  return (
    <Pane color="permission">
      <Box flexDirection="column">
        <Box marginBottom={1}>
          <Text color="remember" bold>
            {t('plan-picker-title')}
          </Text>
        </Box>
        <Select
          options={[
            { value: 'on', label: t('plan-mode-on'), description: t('plan-mode-on-desc') },
            { value: 'off', label: t('plan-mode-off'), description: t('plan-mode-off-desc') },
          ]}
          focusIndex={focusIndex}
          selectedValue={currentOn ? 'on' : 'off'}
          onPick={onPick ? (index) => onPick(index) : undefined}
        />
        <Text dimColor italic>
          <HintLine text={t('hint-confirm-exit')} />
        </Text>
      </Box>
    </Pane>
  );
}
