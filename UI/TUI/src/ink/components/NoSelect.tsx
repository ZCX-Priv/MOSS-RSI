// UI/TUI/src/ink/components/NoSelect.tsx
import { type PropsWithChildren } from 'react';

import { Box, type Props as BoxProps } from './Box';

type Props = PropsWithChildren<Omit<BoxProps, 'noSelect'> & { fromLeftEdge?: boolean }>;

/** 将已渲染单元格排除在全屏复制选择之外，可选包含其左侧边槽。 */
export function NoSelect({ fromLeftEdge, ...props }: Props) {
  return <Box {...props} noSelect={fromLeftEdge ? 'from-left-edge' : true} />;
}
