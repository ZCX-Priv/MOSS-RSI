// UI/TUI/src/components/ColorPicker.tsx
import React from 'react';

import { t } from '../i18n';
import { SESSION_COLOR_NAMES, SESSION_COLORS } from '../terminal-utils/session-colors';
import { Box, Text } from '../ui';
import { HintLine } from './design-system/HintLine';
import { Pane } from './design-system/Pane';
import { Select } from './Select';

/**
 * 会话强调色选择器（裸 `/color`）：一个带权限色的 Pane，
 * 列出整个调色板，每行带有颜色色块、`❯` 焦点
 * 指针，并在会话当前颜色上显示 `✓`。Enter 通过
 * `channel.setSessionColor` 应用，Esc 取消。调色板是静态的，因此
 * 选择器永远不需要异步列表。
 */
export function ColorPicker({
  focusIndex,
  currentColor,
  onPick,
}: {
  focusIndex: number;
  /** 会话当前强调色名称（'' = 主题默认）。 */
  currentColor: string;
  /** 鼠标选择（全屏）：点击行的绝对索引（Chat 使用
   *  与键盘 Enter 相同的代码路径应用）。 */
  onPick?: (index: number) => void;
}): React.ReactNode {
  return (
    <Pane color="permission">
      <Box flexDirection="column">
        <Box marginBottom={1}>
          <Text color="remember" bold>
            {t('picker-title-color')}
          </Text>
        </Box>
        <Select
          options={SESSION_COLOR_NAMES.map((name) => ({
            value: name,
            label: (
              <Text>
                <Text color={SESSION_COLORS[name]}>* </Text>
                {name}
              </Text>
            ),
          }))}
          focusIndex={focusIndex}
          selectedValue={currentColor === '' ? undefined : currentColor}
          onPick={onPick ? (index) => onPick(index) : undefined}
        />
        <Text dimColor italic>
          <HintLine text={t('hint-confirm-exit')} />
        </Text>
      </Box>
    </Pane>
  );
}
