// UI/TUI/src/components/design-system/InputCaret.tsx
import React from 'react';

import { useDeclaredCursor, useNativeCursor } from '../../ink/hooks/useDeclaredCursor';
import { ThemedText as Text } from './ThemedText';

/** 用于行 Box 的光标单元；放在 Text 叶子旁使用，布局由 Text 叶子负责。 */
export function InputCaret({
  children,
  active = true,
}: {
  readonly children: string;
  readonly active?: boolean;
}): React.ReactNode {
  const native = useNativeCursor();
  const ref = useDeclaredCursor({ line: 0, column: 0, active, visible: native });
  return (
    <Text ref={ref} inverse={active && !native}>
      {children}
    </Text>
  );
}
