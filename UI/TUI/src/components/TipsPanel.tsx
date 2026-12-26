// UI/TUI/src/components/TipsPanel.tsx
import React from 'react';

import { getLang, t } from '../i18n';
import { isPlainReturnInput } from '../lib/modifiers';
import { TIP_GROUP_LABELS, type TipGroup, TIPS } from '../tips';
import { Box, ScrollBox, type ScrollBoxHandle, Text, useInput, useTerminalSize } from '../ui';

const GROUP_ORDER: readonly TipGroup[] = ['keys', 'commands', 'workflow', 'display', 'pitfalls'];

/**
 * `/tips` 使用技巧面板（与本地选择器和 /btw 面板一样的
 * 内联窗格形式）：按快捷键、命令、工作流、
 * 显示和陷阱分组的单行技巧。打开时拥有键盘——它看到的每个按键都会
 * 在此被消费。
 *
 * 该面板是静态列表（不分页）：ScrollBox 使其保持有界，
 * 技巧有意保持单行，使整个池保持易于浏览。
 */
export function TipsPanel({ onClose }: { onClose: () => void }): React.ReactNode {
  const scrollRef = React.useRef<ScrollBoxHandle | null>(null);
  const { rows } = useTerminalSize();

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
    // 面板打开时拥有键盘：吞掉其他所有内容，以便
    // 不会有任何内容泄漏到其后的提示输入中。
    event.stopImmediatePropagation();
  });

  const lang = getLang();

  return (
    <Box flexDirection="column">
      <Text>
        <Text color="warning" bold>
          /tips{' '}
        </Text>
        <Text dimColor>{t('tips-title')}</Text>
      </Text>
      <Box flexDirection="column" maxHeight={Math.max(5, rows - 8)}>
        <Box marginLeft={2} flexDirection="column" flexGrow={1}>
          <ScrollBox ref={scrollRef} flexDirection="column" flexGrow={1}>
            {GROUP_ORDER.map((group) => (
              <Box key={group} flexDirection="column" marginBottom={1}>
                <Text bold color="accent">
                  {lang === 'zh' ? TIP_GROUP_LABELS[group].zh : TIP_GROUP_LABELS[group].en}
                </Text>
                {TIPS.filter((tip) => tip.group === group).map((tip) => (
                  <Text key={tip.id} dimColor>
                    {'  | '}
                    {lang === 'zh' ? tip.zh : tip.en}
                  </Text>
                ))}
              </Box>
            ))}
          </ScrollBox>
        </Box>
      </Box>
      <Text dimColor>{t('tips-hint')}</Text>
    </Box>
  );
}
