// UI/TUI/src/ink/components/Spacer.tsx
import { Box } from './Box';

/** 消耗父节点 flex 轴上的未用空间。 */
export function Spacer() {
  return <Box flexGrow={1} />;
}
