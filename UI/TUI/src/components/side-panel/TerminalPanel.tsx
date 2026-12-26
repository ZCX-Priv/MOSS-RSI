// UI/TUI/src/components/side-panel/TerminalPanel.tsx
// 侧栏「终端」面板（对齐 WebUI 右侧栏 terminal 标签）：
// 用 @xterm/headless 解析后端 PTY 的快照/实时输出，渲染成真实终端画面；
// 键盘输入（含 Ctrl 组合键、粘贴）转发给 PTY。
import React from 'react';

import type { PanelTerminalFrame, PanelTerminalRun } from '../../view/contracts/channel-panels';
import { t } from '../../i18n';
import { stringWidth } from '../../ink/string-width';
import type { Color } from '../../ink/styles';
import { readClipboard } from '../../lib/clipboard';
import { actionMatches } from '../../lib/keymap';
import { truncateWidth } from '../../sessions/format';
import { Box, Text } from '../../ui';
import { useSidePanelChannel } from './SidePanelRuntimeContext';
import type { PanelProps, SidePanelKeyFlags } from './types';
import { usePanelInput } from './usePanelInput';

/** 终端网格最小尺寸。 */
const MIN_COLS = 20;
const MIN_ROWS = 2;

/** 把终端颜色字符串收窄成 Ink Color（格式不合法则丢弃，避免非法颜色串进渲染器）。 */
function terminalColor(value: string | undefined): Color | undefined {
  if (value === undefined) return undefined;
  if (/^rgb\(\d{1,3},\d{1,3},\d{1,3}\)$/u.test(value)) return value as Color;
  if (/^ansi256\(\d{1,3}\)$/u.test(value)) return value as Color;
  if (/^ansi:[a-zA-Z]+$/u.test(value)) return value as Color;
  return undefined;
}

/** 键盘事件 → 发给 PTY 的字节序列（无法映射时返回 undefined）。 */
function keyToBytes(input: string, key: SidePanelKeyFlags): string | undefined {
  if (key.return_ === true) return '\r';
  if (key.backspace === true) return '\x7f';
  if (key.delete === true) return '\x1b[3~';
  if (key.tab === true) return key.shift === true ? '\x1b[Z' : '\t';
  if (key.upArrow === true) return '\x1b[A';
  if (key.downArrow === true) return '\x1b[B';
  if (key.rightArrow === true) return '\x1b[C';
  if (key.leftArrow === true) return '\x1b[D';
  if (key.pageUp === true) return '\x1b[5~';
  if (key.pageDown === true) return '\x1b[6~';
  if (key.home === true) return '\x1b[H';
  if (key.end === true) return '\x1b[F';
  if (key.ctrl === true) {
    if (input.length !== 1) return undefined;
    if (input === '[') return '\x1b';
    if (input === ' ') return '\x00';
    const code = input.toUpperCase().charCodeAt(0);
    if (code >= 64 && code <= 95) return String.fromCharCode(code - 64);
    return undefined;
  }
  if (key.meta === true && input !== '') return `\x1b${input}`;
  if (input !== '') return input;
  return undefined;
}

/** 把一行 runs 渲染为 Text 子节点；聚焦时在光标格叠加反显光标。 */
function renderRow(
  runs: readonly PanelTerminalRun[],
  width: number,
  cursorX: number | null,
): React.ReactNode {
  const nodes: React.ReactNode[] = [];
  let column = 0;
  let key = 0;
  for (const run of runs) {
    if (column >= width) break;
    if (cursorX === null || cursorX < column || cursorX >= column + stringWidth(run.text)) {
      // 按显示宽度截断（CJK 占 2 格），避免把宽字符切到一半或撑出面板。
      let visible = '';
      let budget = width - column;
      for (const char of run.text) {
        const charWidth = stringWidth(char);
        if (charWidth > budget) break;
        visible += char;
        budget -= charWidth;
      }
      if (visible === '') break;
      nodes.push(
        <Text
          key={key++}
          color={terminalColor(run.fg)}
          backgroundColor={terminalColor(run.bg)}
          bold={run.bold}
          dimColor={run.dim}
          underline={run.underline}
          inverse={run.inverse}
        >
          {visible}
        </Text>,
      );
      column += stringWidth(visible);
      continue;
    }
    // 光标落在这一段文本内：逐字符渲染，在光标格叠加反显。
    for (const char of run.text) {
      const charWidth = stringWidth(char);
      if (column >= width) break;
      nodes.push(
        <Text
          key={key++}
          color={terminalColor(run.fg)}
          backgroundColor={terminalColor(run.bg)}
          bold={run.bold}
          dimColor={run.dim}
          underline={run.underline}
          inverse={run.inverse === true ? false : true}
        >
          {char}
        </Text>,
      );
      column += charWidth;
    }
  }
  if (column === 0) {
    nodes.push(<Text key={key++}> </Text>);
  }
  return nodes;
}

export function TerminalPanel({ width, height, focused, visible }: PanelProps): React.ReactNode {
  const channel = useSidePanelChannel();
  const panelData = channel.panelData;
  const [activeId, setActiveId] = React.useState<string | null>(null);
  const subscribe = React.useCallback(
    (listener: () => void) =>
      panelData === undefined ? () => undefined : panelData.subscribeTerminal(listener),
    [panelData],
  );
  const getVersion = React.useCallback(
    () => (panelData === undefined ? 0 : panelData.terminalVersion()),
    [panelData],
  );
  React.useSyncExternalStore(subscribe, getVersion);

  const contentWidth = Math.max(10, width - 2);
  const cols = Math.max(MIN_COLS, width - 2);
  const rows = Math.max(MIN_ROWS, height - 2); // 顶部状态行 + 底部提示行

  const terminals = panelData?.terminals ?? [];
  const active = terminals.find((item) => item.id === activeId) ?? terminals[0];

  React.useEffect(() => {
    if (!visible || panelData === undefined) return;
    panelData.refreshTerminals();
  }, [visible, panelData, channel.sessionId]);

  // 终端切换 / 面板尺寸变化：同步解析网格并向后端订阅（防抖 100ms）。
  React.useEffect(() => {
    if (!visible || panelData === undefined || active === undefined) return;
    const timer = setTimeout(() => {
      panelData.subscribeTerminalOutput(active.id, cols, rows);
    }, 100);
    return () => clearTimeout(timer);
  }, [visible, panelData, active?.id, cols, rows]);

  usePanelInput(
    (input, key) => {
      if (panelData === undefined) return false;
      // Esc 交宿主：离开终端面板焦点（Ctrl+[ 会把 ESC 发给 PTY）。
      if (key.escape === true) return false;
      const lower = input.toLowerCase();
      // 新建终端：Ctrl+Shift+T（Win32/kitty 键盘协议）或传统终端下的 Ctrl+T。
      if (key.ctrl === true && lower === 't' && key.meta !== true) {
        panelData.createTerminal({ cols, rows, cwd: channel.cwd });
        return true;
      }
      // 关闭当前终端：Ctrl+Shift+W（Win32/kitty）或 Ctrl+Q（传统终端回退）。
      if (
        key.ctrl === true &&
        ((key.shift === true && lower === 'w') || (key.shift !== true && lower === 'q'))
      ) {
        if (active !== undefined) {
          panelData.closeTerminal(active.id);
          setActiveId(null);
        }
        return true;
      }
      // 切换终端：Ctrl+Shift+Left/Right 或 Ctrl+PageUp/PageDown。
      if (key.ctrl === true && terminals.length > 1 && active !== undefined) {
        const backward = (key.shift === true && key.leftArrow === true) || key.pageUp === true;
        const forward = (key.shift === true && key.rightArrow === true) || key.pageDown === true;
        if (backward || forward) {
          const index = terminals.findIndex((item) => item.id === active.id);
          const delta = backward ? -1 : 1;
          const next = terminals[(index + delta + terminals.length) % terminals.length];
          if (next !== undefined) setActiveId(next.id);
          return true;
        }
      }
      if (active === undefined) {
        // 空态下没有可输入的 PTY：Enter / n 直接新建第一个终端。
        if (key.return_ === true || (lower === 'n' && key.ctrl !== true && key.meta !== true)) {
          panelData.createTerminal({ cols, rows, cwd: channel.cwd });
          return true;
        }
        return false;
      }
      if (active.offline === true) return true;
      // 粘贴：读剪贴板文本写入 PTY。
      if (actionMatches('paste', input, key)) {
        void readClipboard().then((result) => {
          if (result === null || result.kind === 'unavailable') return;
          const text =
            result.kind === 'text'
              ? result.text
              : result.kind === 'files'
                ? result.paths.join(' ')
                : result.path;
          if (text !== '') panelData.writeTerminal(active.id, text);
        });
        return true;
      }
      const bytes = keyToBytes(input, key);
      if (bytes !== undefined) {
        panelData.writeTerminal(active.id, bytes);
        return true;
      }
      return true;
    },
    { active: focused && visible, editsText: true },
  );

  if (panelData === undefined) {
    return (
      <Box paddingX={1} width={width} height={height}>
        <Text dimColor wrap="truncate-end">
          {t('panel-unsupported')}
        </Text>
      </Box>
    );
  }

  // ── 空态 ──────────────────────────────────────────────────────────────
  if (active === undefined) {
    return (
      <Box flexDirection="column" paddingX={1} width={width} height={height} overflow="hidden">
        <Box
          flexGrow={1}
          flexShrink={1}
          alignItems="center"
          justifyContent="center"
          overflow="hidden"
        >
          <Text dimColor wrap="truncate-end">
            {truncateWidth(t('terminal-empty'), contentWidth)}
          </Text>
        </Box>
        <Box height={1} flexShrink={0} overflow="hidden">
          <Text dimColor italic wrap="truncate-end">
            {truncateWidth(t('terminal-hint'), contentWidth)}
          </Text>
        </Box>
      </Box>
    );
  }

  const frame: PanelTerminalFrame | undefined = panelData.terminalFrame(active.id);
  const index = terminals.findIndex((item) => item.id === active.id);
  const titleText = `${active.title}${terminals.length > 1 ? ` [${index + 1}/${terminals.length}]` : ''}${active.offline === true ? ` ${t('terminal-offline')}` : ''}${active.running ? '' : active.exitCode === null ? '' : ` (exit ${active.exitCode})`}`;
  const bodyLines = frame?.lines ?? [];

  return (
    <Box flexDirection="column" paddingX={1} width={width} height={height} overflow="hidden">
      <Box height={1} flexShrink={0} overflow="hidden">
        <Text wrap="truncate-end">
          <Text color="accent" bold>
            {truncateWidth(titleText, contentWidth)}
          </Text>
        </Text>
      </Box>
      <Box flexDirection="column" flexGrow={1} flexShrink={1} overflow="hidden">
        {Array.from({ length: rows }, (_, row) => {
          const runs = bodyLines[row] ?? [];
          const showCursor = focused && frame !== undefined && frame.cursor.y === row;
          return (
            <Box key={row} height={1} flexShrink={0} overflow="hidden" width={cols}>
              <Text wrap="truncate-end">
                {frame === undefined ? (
                  row === 0 ? (
                    <Text dimColor>{t('files-loading')}</Text>
                  ) : (
                    <Text> </Text>
                  )
                ) : (
                  renderRow(runs, cols, showCursor ? frame.cursor.x : null)
                )}
              </Text>
            </Box>
          );
        })}
      </Box>
      <Box height={1} flexShrink={0} overflow="hidden">
        <Text dimColor italic wrap="truncate-end">
          {truncateWidth(t('terminal-hint'), contentWidth)}
        </Text>
      </Box>
    </Box>
  );
}
