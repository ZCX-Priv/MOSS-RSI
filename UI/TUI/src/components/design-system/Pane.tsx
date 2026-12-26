// UI/TUI/src/components/design-system/Pane.tsx
import React from 'react';

import { Box } from '../../ink/components/Box';
import type { Theme } from '../../theme';
import { Divider } from './Divider';

/**
 * 面板（pane）——提示下方的区域，以彩色顶线为界，上方留一行间隙，
 * 并带水平内边距。用于斜杠命令对话框（/thinking、
 * /model、/resume）。
 *
 * @example
 * <Pane color="permission">...</Pane>
 */
export function Pane({
  children,
  color,
}: {
  children: React.ReactNode;
  /** 顶部边框线的主题颜色。 */
  color?: keyof Theme;
}): React.ReactNode {
  return (
    <Box flexDirection="column" paddingTop={1}>
      <Divider color={color} />
      <Box flexDirection="column" paddingX={2}>
        {children}
      </Box>
    </Box>
  );
}
