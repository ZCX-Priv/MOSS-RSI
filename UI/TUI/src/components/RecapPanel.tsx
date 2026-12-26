// UI/TUI/src/components/RecapPanel.tsx
import React from 'react';

import { t } from '../i18n';
import { isPlainReturnInput } from '../lib/modifiers';
import { Box, ScrollBox, type ScrollBoxHandle, Text, useInput, useTerminalSize } from '../ui';
import { Pane } from './design-system/Pane';
import { SpinnerGlyph } from './spinner/SpinnerGlyph';

/**
 * `/recap` panel, in the picker/dialog visual
 * language: a permission-colored Pane with a title bar (会话回顾), a
 * scrollable summary body (error / summary / answering spinner), the
 * proposed session title row (apply via `a` or clicking the chip), and a
 * dim italic hint line (click to copy, same as `c`). Owns the keyboard
 * while open, mirroring BtwPanel.
 */
export function RecapPanel({
  summary,
  title,
  error,
  streaming,
  titleApplied,
  onClose,
  onCopy,
  onApplyTitle,
}: {
  /** 单行回顾摘要（先流式输出原始文本，定型后替换）。 */
  summary: string;
  /** 回顾调用提出的会话标题，前提是模型提供了它。 */
  title?: string;
  /** 人类可读的失败原因。 */
  error?: string;
  /** 回顾调用进行中时为 true。 */
  streaming: boolean;
  /** 提议的标题通过 renameSession 应用后为 true。 */
  titleApplied: boolean;
  onClose: () => void;
  onCopy: () => void;
  onApplyTitle: () => void;
}): React.ReactNode {
  const scrollRef = React.useRef<ScrollBoxHandle | null>(null);
  const { rows } = useTerminalSize();
  // Spinner 帧（80ms 节奏，仅在等待首个文本时）。
  const [frame, setFrame] = React.useState(0);
  React.useEffect(() => {
    if (!streaming || summary !== '') return;
    const interval = setInterval(() => setFrame((f) => f + 1), 80);
    return () => clearInterval(interval);
  }, [streaming, summary]);

  const canApply = title !== undefined && title !== '' && !titleApplied;
  useInput((input, key, event) => {
    if (key.escape || isPlainReturnInput(input, key) || input === ' ') {
      event.stopImmediatePropagation();
      onClose();
      return;
    }
    if (key.upArrow || key.downArrow) {
      scrollRef.current?.scrollBy(key.upArrow ? -3 : 3);
      event.stopImmediatePropagation();
      return;
    }
    if (input === 'c' && !key.ctrl) {
      event.stopImmediatePropagation();
      onCopy();
      return;
    }
    if (input === 'a' && !key.ctrl && canApply) {
      event.stopImmediatePropagation();
      onApplyTitle();
      return;
    }
    // 覆盖层打开时拥有键盘：吞掉其他所有按键以便
    // 不会有任何内容泄漏到其后的提示输入中。
    event.stopImmediatePropagation();
  });

  const settled = summary !== '' || error !== undefined;
  return (
    <Pane color="permission">
      <Box flexDirection="column">
        <Box marginBottom={1}>
          <Text color="remember" bold>
            {t('recap-panel-title')}
          </Text>
          <Text dimColor> | {t('recap-panel-subtitle')}</Text>
        </Box>
        <Box flexDirection="column" maxHeight={Math.max(5, rows - 11)}>
          <ScrollBox ref={scrollRef} flexDirection="column" flexGrow={1}>
            {error !== undefined ? (
              <Text color="error">{error}</Text>
            ) : summary !== '' ? (
              <Text>{summary}</Text>
            ) : (
              <Box>
                <SpinnerGlyph frame={frame} messageColor="warning" />
                <Text color="warning"> {t('recap-answering')}</Text>
              </Box>
            )}
          </ScrollBox>
        </Box>
        {title !== undefined && (
          <Box flexDirection="row" marginTop={1}>
            <Text dimColor>{t('recap-title-label')}: </Text>
            <Text color="suggestion">{title}</Text>
            {titleApplied ? (
              <Text color="success"> + {t('recap-title-applied')}</Text>
            ) : (
              <Box onClick={canApply ? onApplyTitle : undefined}>
                <Text color="success" bold>
                  {' '}
                  [{t('recap-apply-title')}]
                </Text>
              </Box>
            )}
          </Box>
        )}
        {/* 提示行可点击复制（与 c 键同路径） */}
        <Box onClick={settled ? onCopy : undefined}>
          <Text dimColor italic>
            {t('recap-hint', { apply: canApply ? ' | a ' + t('recap-apply-title') : '' })}
          </Text>
        </Box>
      </Box>
    </Pane>
  );
}
