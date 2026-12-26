// UI/TUI/src/components/ToolUseLoader.tsx
import React from 'react';

import { useBlink } from '../hooks/useBlink';
import { Box } from '../ink/components/Box';
import { BLACK_CIRCLE, BULLET, MULTIPLICATION_X } from '../terminal-utils/figures';
import type { Theme } from '../theme';
import { Text } from '../ui';

type Props = {
  isError: boolean;
  isUnresolved: boolean;
  shouldAnimate: boolean;
  /** 原始工具 id（bash/read/edit/…）——为稳定圆点选择类别颜色。 */
  toolName?: string;
};

type ToolCategory = 'exec' | 'read' | 'write' | 'web' | 'task' | 'default';

const CATEGORY_BY_TOOL: Record<string, ToolCategory> = {
  bash: 'exec',
  powershell: 'exec',
  pwsh: 'exec',
  read: 'read',
  grep: 'read',
  glob: 'read',
  search: 'read',
  file_search: 'read',
  edit: 'write',
  write: 'write',
  apply_patch: 'write',
  str_replace_editor: 'write',
  multiedit: 'write',
  web_search: 'web',
  web_fetch: 'web',
  browser: 'web',
  subagent: 'task',
  task: 'task',
  job: 'task',
  workflow: 'task',
};

const CATEGORY_TOKEN: Record<ToolCategory, keyof Theme> = {
  exec: 'toolDotExec',
  read: 'toolDotRead',
  write: 'toolDotWrite',
  web: 'toolDotWeb',
  task: 'toolDotTask',
  default: 'success',
};

/**
 * 工具调用行上的状态点。状态决定字形，工具
 * 类别选择已结算颜色：运行时闪烁 `●`（引起注意），
 * 结算后是更小的类别色 `•`（安静），错误时是红色 `✗`
 * ——字形替换，而不仅是色相，使失败一眼可读
 * （MOSS 风格类别颜色；每种颜色都是主题 token）。
 */
export function ToolUseLoader({
  isError,
  isUnresolved,
  shouldAnimate,
  toolName,
}: Props): React.ReactNode {
  const [ref, isBlinking] = useBlink(shouldAnimate);
  if (isError) {
    return (
      <Box ref={ref} minWidth={2}>
        <Text color="error">{MULTIPLICATION_X}</Text>
      </Box>
    );
  }
  const category = CATEGORY_BY_TOOL[toolName ?? ''] ?? 'default';
  const color = isUnresolved ? undefined : CATEGORY_TOKEN[category];
  const char = shouldAnimate ? (isBlinking ? BLACK_CIRCLE : ' ') : BULLET;

  return (
    <Box ref={ref} minWidth={2}>
      <Text color={color} dimColor={isUnresolved}>
        {char}
      </Text>
    </Box>
  );
}
