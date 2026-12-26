// UI/TUI/src/components/FileActionsPanel.tsx
import React from 'react';

import { t } from '../i18n';
import { truncateToWidth } from '../ink/truncate-to-width';
import { Box, Text } from '../ui';
import { HintLine } from './design-system/HintLine';
import { Pane } from './design-system/Pane';
import { Select, type SelectOption } from './Select';

/**
 * 点击即操作的文件菜单（全屏）：通过点击 transcript 中的文件路径打开
 * （工具卡片、markdown 代码片段 / 纯文本、file:// 链接）。行：打开目标、
 * 在文件管理器中显示它、复制其绝对路径。显示的路径已由调用方解析为绝对路径
 * （Chat.tsx 在点击时相对通道 cwd 解析）。当目标是目录时，第一行读作“打开文件夹”——
 * 同一操作（默认处理程序），只是如实说明它打开的是什么。
 */
const FILE_ACTION_COUNT = 3;

/** 标题旁能容纳多少个路径的终端单元格。 */
const PATH_DISPLAY_BUDGET = 48;

export function FileActionsPanel({
  path,
  isDir,
  focusIndex,
  onPick,
}: {
  /** 动作所操作的绝对路径（由调用方解析）。 */
  path: string;
  /** 目标在磁盘上是否存在且为目录。 */
  isDir: boolean;
  /** 键盘焦点所在行的索引。 */
  focusIndex: number;
  /** 鼠标选择（全屏）：被点击行的绝对索引。 */
  onPick?: (index: number) => void;
}): React.ReactNode {
  const options = React.useMemo<SelectOption[]>(
    () => [
      { value: 'open', label: t(isDir ? 'file-actions-open-dir' : 'file-actions-open') },
      { value: 'reveal', label: t('file-actions-reveal') },
      { value: 'copy', label: t('file-actions-copy') },
    ],
    [isDir],
  );
  return (
    <Pane color="permission">
      <Box flexDirection="column">
        <Box flexDirection="row" marginBottom={1}>
          <Text color="remember" bold>
            {t('file-actions-title')}
          </Text>
          <Text dimColor wrap="truncate-end">
            {' '}
            {truncateToWidth(path, PATH_DISPLAY_BUDGET)}
          </Text>
        </Box>
        <Select
          options={options}
          focusIndex={focusIndex}
          selectedValue={undefined}
          visibleOptionCount={FILE_ACTION_COUNT}
          onPick={onPick ? (index) => onPick(index) : undefined}
        />
        <Text dimColor italic>
          <HintLine text={t('hint-confirm-exit')} />
        </Text>
      </Box>
    </Pane>
  );
}
