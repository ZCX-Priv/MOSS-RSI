// UI/TUI/src/components/ActivityPicker.tsx
import React from 'react';

import { t } from '../i18n';
import { Box, Text } from '../ui';
import { FRAME_PRESETS, PRESET_NAMES } from './activity-frames';
import { HintLine } from './design-system/HintLine';
import { Pane } from './design-system/Pane';
import { Select } from './Select';

/**
 * 工作活动指示器选择器（`/activity` 交互式选择）：一个
 * 带权限色的 Pane，列出每个预设（random 在首位）及其
 * 帧预览、`❯` 焦点指针，并在当前激活预设上显示 `✓`。Enter
 * 通过 `channel.setActivityFrames` 应用，Esc 取消。
 */
export function ActivityPicker({
  focusIndex,
  currentPreset,
  onPick,
}: {
  focusIndex: number;
  currentPreset: string | undefined;
  /** 鼠标选择（全屏）：点击行的绝对索引（Chat 使用
   *  与键盘 Enter 相同的代码路径应用）。 */
  onPick?: (index: number) => void;
}): React.ReactNode {
  return (
    <Pane color="permission">
      <Box flexDirection="column">
        <Box marginBottom={1}>
          <Text color="remember" bold>
            {t('picker-title-activity')}
          </Text>
        </Box>
        <Select
          options={PRESET_NAMES.map((name) => ({
            value: name,
            label: name,
            description:
              name === 'random'
                ? t('activity-random-each-preset')
                : FRAME_PRESETS[name].frames.slice(0, 5).join(' '),
          }))}
          focusIndex={focusIndex}
          selectedValue={currentPreset}
          onPick={onPick ? (index) => onPick(index) : undefined}
        />
        <Text dimColor italic>
          <HintLine text={t('hint-confirm-exit')} />
        </Text>
      </Box>
    </Pane>
  );
}
