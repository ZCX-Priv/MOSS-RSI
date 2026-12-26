// UI/TUI/src/components/ChatErrorBoundary.tsx
import React from 'react';

import { t } from '../i18n';
import {
  isNestedUpdateOverflow,
  noteBoundaryRecoveryRemount,
  shouldRecoverBoundaryOverflow,
} from '../ink/update-overflow-guard';
import { appendCrashLog, serializeCrashDetail } from '../lib/crash-detail';
import { logError } from '../lib/log';
import { Box, Text } from '../ui';

type Props = {
  readonly children?: React.ReactNode;
  /** 仅在 MOSS_TUI_FAIL_FAST=1（显式大声失败模式）下调用。 */
  readonly onFatal?: (error: Error) => void;
};

type State = {
  error: Error | null;
  ErrorOverviewComponent?: React.ComponentType<{ error: Error }>;
};

/**
 * 挂载在 <AlternateScreen> 内部的聊天级错误边界。
 *
 * App.tsx 中的根边界会替换其整个 `children`，其中包含
 * <AlternateScreen>——卸载它会写入 `?1049l`，让用户退出
 * 全屏缓冲区（屏幕闪烁 / 看似退出）。此边界则保持
 * 备用屏幕挂载，并原地显示错误。React
 * #185 恢复仍采用其限速重挂载策略。
 */
export class ChatErrorBoundary extends React.Component<Props, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return { error };
  }

  override componentDidCatch(error: Error, info: React.ErrorInfo): void {
    const componentStack =
      typeof info?.componentStack === 'string' ? info.componentStack : undefined;
    if (
      componentStack !== undefined &&
      (error as Error & { componentStack?: string }).componentStack === undefined
    ) {
      try {
        (error as Error & { componentStack?: string }).componentStack = componentStack;
      } catch {
        // Frozen error object — the boundary stack is best-effort.
      }
    }
    if (isNestedUpdateOverflow(error) && shouldRecoverBoundaryOverflow()) {
      try {
        logError(
          new Error(
            'Recovered from React nested-update overflow (#185) in chat boundary — the UI remounts (widget state resets; session data is intact). Full detail in crash.log.',
          ),
        );
      } catch {
        // Diagnostics must never break the recovery itself.
      }
      try {
        appendCrashLog(serializeCrashDetail(error));
      } catch {
        // Diagnostics must never break the recovery itself.
      }
      noteBoundaryRecoveryRemount();
      this.setState({ error: null });
      return;
    }
    try {
      appendCrashLog(serializeCrashDetail(error));
    } catch {
      // Diagnostics must never break the boundary.
    }
    try {
      logError(
        new Error(
          'Render error captured in chat boundary — the TUI stays alive with the error on screen (press ctrl+c to exit). Full detail in crash.log.',
          { cause: error },
        ),
      );
    } catch {
      // Diagnostics must never break the boundary.
    }
    if (!this.state.ErrorOverviewComponent) {
      void import('../ink/components/ErrorOverview')
        .then((mod) => {
          if (this.state.error) this.setState({ ErrorOverviewComponent: mod.ErrorOverview });
        })
        .catch(() => {
          // Plain-text stack fallback stays in place.
        });
    }
    if (process.env.MOSS_TUI_FAIL_FAST === '1') {
      this.props.onFatal?.(error);
    }
  }

  override render(): React.ReactNode {
    const { error, ErrorOverviewComponent } = this.state;
    if (error === null) return this.props.children;
    return (
      <Box
        flexDirection="column"
        flexGrow={1}
        flexShrink={1}
        minHeight={0}
        overflow="hidden"
        paddingX={1}
      >
        <Text color="error" bold>
          {t('chat-error-title')}
        </Text>
        <Box marginTop={1} flexGrow={1} flexShrink={1} minHeight={0} overflow="hidden">
          {ErrorOverviewComponent !== undefined ? (
            <ErrorOverviewComponent error={error} />
          ) : (
            <Text wrap="wrap">{error.stack ?? error.message}</Text>
          )}
        </Box>
        <Text dimColor wrap="truncate">
          {t('chat-error-hint')}
        </Text>
      </Box>
    );
  }
}
