// UI/TUI/src/components/AutoRecapRow.tsx
import React from 'react';

import { t } from '../i18n';
import { Box, Text } from '../ui';
import { Divider } from './design-system/Divider';

/**
 * Auto-recap row (`moss-tui.recapOnOpen` setting): a quiet, dim recap shown
 * at the bottom of the transcript after an automatic summary on session
 * open/resume — a thin divider, then a `回顾：` line showing the session
 * tail in FULL (wraps over lines rather than truncating, like a colleague
 * catching the user up). Hover reveals the affordances on their own row;
 * click expands into the full RecapPanel; the dismiss chip hides the row
 * until the next session switch. It bows out on its own once the user
 * starts a new message (see Chat.tsx). Keyboard users keep `/recap` for
 * the full panel.
 */
export function AutoRecapRow({
  summary,
  streaming,
  onExpand,
  onDismiss,
}: {
  /** 单行摘要（流式原始输出，结算时替换）。 */
  summary: string;
  /** 回顾调用进行中时为 true。 */
  streaming: boolean;
  /** 展开为完整的 RecapPanel（点击该行）。 */
  onExpand: () => void;
  /** 关闭该行直到下次会话切换。 */
  onDismiss: () => void;
}): React.ReactNode {
  const [hovered, setHovered] = React.useState(false);
  const line = t('recap-auto-line', {
    summary: streaming ? t('recap-answering') : summary,
  });
  return (
    <Box flexDirection="column" marginTop={1}>
      <Divider />
      <Box
        flexDirection="column"
        marginTop={1}
        marginLeft={1}
        onClick={onExpand}
        onMouseEnter={(): void => setHovered(true)}
        onMouseLeave={(): void => setHovered(false)}
      >
        {/* 默认 wrap：完整换行显示，不截断。 */}
        <Text dimColor={!hovered}>{line}</Text>
        {hovered && (
          <Box flexDirection="row" marginTop={1}>
            <Text dimColor> [{t('recap-auto-hint')}]</Text>
            <Box onClick={onDismiss}>
              <Text color="warning"> [x {t('recap-auto-close')}]</Text>
            </Box>
          </Box>
        )}
      </Box>
    </Box>
  );
}
