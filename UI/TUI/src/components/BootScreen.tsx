// UI/TUI/src/components/BootScreen.tsx
// TUI 启动内核画面：等待后端与实时通道就绪期间展示，对齐 GUI 的「正在启动内核…」步骤。
import React, { useEffect, useState } from 'react';

import { t } from '../i18n';
import { Box, Text } from '../ui';

const SPINNER_FRAMES = ['|', '/', '-', '\\'] as const;
const SPINNER_INTERVAL_MS = 120;

interface BootScreenProps {
  /** 当前阶段文案（缺省为「正在启动内核…」）。 */
  readonly status?: string;
}

/** 启动内核画面。 */
export function BootScreen({
  status = t('boot-starting-kernel'),
}: BootScreenProps): React.ReactElement {
  const [frame, setFrame] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => {
      setFrame((value) => (value + 1) % SPINNER_FRAMES.length);
    }, SPINNER_INTERVAL_MS);
    return () => clearInterval(timer);
  }, []);
  return (
    <Box flexDirection="column" flexGrow={1} alignItems="center" justifyContent="center">
      <Text bold color="accent">
        MOSS
      </Text>
      <Box marginTop={1}>
        <Text color="subtle">
          {SPINNER_FRAMES[frame]} {status}
        </Text>
      </Box>
    </Box>
  );
}
