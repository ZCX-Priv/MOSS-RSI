// UI/TUI/src/components/LangPicker.tsx
import React from 'react';

import { type Lang, LANGS, t } from '../i18n';
import { Box, Text } from '../ui';
import { HintLine } from './design-system/HintLine';
import { Pane } from './design-system/Pane';
import { Select } from './Select';

/**
 * `/lang` 中/英选择器：单独输入 `/lang` 打开此选择器（标记
 * 当前语言），按 Enter 通过与 `/lang <id>` 相同的路径应用选择。
 */
export function LangPicker({
  focusIndex,
  currentLang,
  onPick,
}: {
  focusIndex: number;
  currentLang: Lang;
  /** 鼠标选择（全屏）：点击行的绝对索引（Chat 使用
   *  与键盘 Enter 相同的代码路径应用）。 */
  onPick?: (index: number) => void;
}): React.ReactNode {
  return (
    <Pane color="permission">
      <Box flexDirection="column">
        <Box marginBottom={1}>
          <Text color="remember" bold>
            {t('lang-picker-title')}
          </Text>
        </Box>
        <Select
          options={LANGS.map((lang) => ({
            value: lang,
            label: lang === 'zh' ? '中文' : 'English',
            description: t(lang === 'zh' ? 'lang-zh-desc' : 'lang-en-desc'),
          }))}
          focusIndex={focusIndex}
          selectedValue={currentLang}
          onPick={onPick ? (index) => onPick(index) : undefined}
        />
        <Text dimColor italic>
          <HintLine text={t('hint-confirm-exit')} />
        </Text>
      </Box>
    </Pane>
  );
}
