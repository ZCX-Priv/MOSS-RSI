// UI/TUI/src/ink/components/AlternateScreen.tsx
import { type PropsWithChildren, useContext, useInsertionEffect } from 'react';

import { handoffAckArmed, noteScreenAdopted, ownsAltScreenExit } from '../../handoff-ack';
import { logMouseDebug } from '../../lib/debug';
import { useApp } from '../hooks/useApp';
import { instances } from '../instances';
import { blankScreenSequence } from '../termio/csi';
import {
  DISABLE_MOUSE_TRACKING,
  ENABLE_MOUSE_TRACKING,
  ENTER_ALT_SCREEN,
  EXIT_ALT_SCREEN,
  HIDE_CURSOR,
} from '../termio/dec';
import { TerminalWriteContext } from '../useTerminalNotification';
import { Box } from './Box';
import { TerminalSizeContext } from './TerminalSizeContext';

type Props = PropsWithChildren<{ mouseTracking?: boolean }>;

/**
 * 在此子树的整个生命周期内拥有备用缓冲区及其输入模式。
 *
 * 内核切换交接：当进程作为交接替代者启动时，
 * 终端已经处于备用缓冲区（旧父进程进入了备用缓冲区并交接屏幕，
 * 而不是恢复主缓冲区）。接管时会跳过 ENTER_ALT_SCREEN
 * （第二次进入会压入多余的保存光标，且在某些终端上
 * 可能双重缓冲），并在 ACK 管道上报告
 * "adopted"。在替代者对其首个刷新帧 ACK 之前，
 * 1049 退出仍归旧父进程负责，因此在就绪前死亡的替代者
 * 只会留下一个进程来闭合这对括号。
 */
export function AlternateScreen({ children, mouseTracking = true }: Props) {
  const { stdout } = useApp();
  const size = useContext(TerminalSizeContext);
  const write = useContext(TerminalWriteContext);
  const adopting = handoffAckArmed();
  useInsertionEffect(() => {
    if (!write) return;
    const renderer = instances.get(stdout);
    logMouseDebug('alt-screen enter', { mouseTracking, inkFound: !!renderer, adopting });
    const cols = stdout.columns ?? 80;
    const rows = stdout.rows ?? size?.rows ?? 24;
    write(
      HIDE_CURSOR +
        (adopting ? '' : ENTER_ALT_SCREEN) +
        '\x1b[2J\x1b[H' +
        blankScreenSequence(cols, rows) +
        (mouseTracking ? ENABLE_MOUSE_TRACKING : ''),
    );
    renderer?.setAltScreenActive(true, mouseTracking);
    if (adopting) noteScreenAdopted();
    return () => {
      renderer?.setAltScreenActive(false);
      renderer?.clearTextSelection();
      // 就绪前接管：旧父级仍持有 1049 括号——
      // 本进程不得关闭它未打开的东西（交接退出规则）。
      if (adopting && !ownsAltScreenExit()) {
        logMouseDebug('alt-screen exit skipped (handoff bracket owned by the old parent)', {});
        return;
      }
      write((mouseTracking ? DISABLE_MOUSE_TRACKING : '') + EXIT_ALT_SCREEN);
      logMouseDebug('alt-screen exit', {});
    };
  }, [stdout, write, mouseTracking, adopting]);
  return (
    <Box flexDirection="column" height={size?.rows ?? 24} width="100%" flexShrink={0}>
      {children}
    </Box>
  );
}
