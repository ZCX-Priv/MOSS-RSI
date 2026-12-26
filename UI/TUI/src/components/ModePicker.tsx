// UI/TUI/src/components/ModePicker.tsx
import React from 'react';

import { t } from '../i18n';
import type { BackendModeOption } from '../view/runtime';
import { Box, Text } from '../ui';
import { HintLine } from './design-system/HintLine';
import { Pane } from './design-system/Pane';
import { Select } from './Select';

/**
 * 基于后端原生权限模式的 `/permission` 选择器（类型化的
 * `modes` 能力）。与 MOSS 预设选择器（PermissionsPicker）
 * 属于同一视觉家族：一个 Pane + Select + 提示行，名单替换
 * 为后端自己的模式列表。列表原样渲染——
 * `modes.list()` 提供的任何内容（包括会话启动时的绕过
 * 选项）都是用户可选择的；TUI 不添加自己的过滤。
 */
export function ModePicker({
  modes,
  focusIndex,
  currentId,
  onPick,
}: {
  modes: readonly BackendModeOption[];
  focusIndex: number;
  /** 实时模式 id，用于选中行的勾选标记。 */
  currentId: string | undefined;
  /** 鼠标选择（全屏）：点击行的绝对索引（Chat 使用
   *  与键盘 Enter 相同的代码路径应用）。 */
  onPick?: (index: number) => void;
}): React.ReactNode {
  return (
    <Pane color="permission">
      <Box flexDirection="column">
        <Box marginBottom={1}>
          <Text color="remember" bold>
            {t('permission-mode-picker-title')}
          </Text>
        </Box>
        <Select
          options={modes.map((mode) => ({
            value: mode.id,
            label: mode.name,
            description: mode.description ?? mode.name,
          }))}
          focusIndex={focusIndex}
          selectedValue={currentId}
          onPick={onPick ? (index) => onPick(index) : undefined}
        />
        <Text dimColor italic>
          <HintLine text={t('hint-confirm-exit')} />
        </Text>
      </Box>
    </Pane>
  );
}
