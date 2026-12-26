// UI/TUI/src/components/design-system/HintLine.tsx
import React from 'react';

import { ThemedText as Text } from './ThemedText';

/**
 * 本地化的快捷键提示行：渲染 `t('hint-*')` 字符串，其中
 * `**primary shortcut**` 片段（主操作的按键，在字典中用 `**` 包裹）加粗显示。
 * 使用 `<Text dimColor italic>` 包裹以获得常见的暗色样式，与其替代的 Byline 相同。
 */
export function HintLine({ text }: { text: string }): React.ReactNode {
  const parts = text.split('**');
  if (parts.length < 3) return <>{text}</>;
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          <Text key={index} bold>
            {part}
          </Text>
        ) : (
          part
        ),
      )}
    </>
  );
}
