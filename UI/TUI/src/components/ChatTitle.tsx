// UI/TUI/src/components/ChatTitle.tsx
import React from 'react';

import { useTerminalTitle } from '../ink/hooks/useTerminalTitle';

const FRAMES = ['|', '/'];

/** 将终端标题节拍排除在转录的渲染所有者之外。 */
export function ChatTitle({
  title,
  working,
  focused,
}: {
  title: string;
  working: boolean;
  focused: boolean;
}): null {
  const [frame, setFrame] = React.useState(0);
  React.useEffect(() => {
    if (!working || !focused) return;
    const interval = setInterval(() => setFrame((value) => (value + 1) % FRAMES.length), 960);
    return () => clearInterval(interval);
  }, [working, focused]);
  useTerminalTitle(`${working ? FRAMES[frame] : '*'} ${title}`);
  return null;
}
