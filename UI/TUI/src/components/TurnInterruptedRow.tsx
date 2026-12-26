// UI/TUI/src/components/TurnInterruptedRow.tsx
import React from 'react';

import { getLang, subscribeLang, t } from '../i18n';
import { Text } from '../ui';

/**
 * 用户停止轮次时显示的变暗 "interrupted" 行。
 */
export function TurnInterruptedRow({
  backendLabel,
}: { backendLabel?: string } = {}): React.ReactNode {
  React.useSyncExternalStore(subscribeLang, getLang);
  const askNext = backendLabel
    ? t('interrupted-ask-backend', { name: backendLabel })
    : t('interrupted-ask-next');
  return (
    <>
      <Text dimColor>{t('interrupted-by-user')}</Text>
      <Text dimColor>{askNext}</Text>
    </>
  );
}
