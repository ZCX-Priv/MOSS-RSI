// UI/TUI/src/components/side-panel/WorkspacePanel.tsx
import React from 'react';

import type { TuiWorkspaceEntry } from '../../view/contracts/channel-workspace';
import { t } from '../../i18n';
import type { ClickEvent } from '../../ink/events/click-event';
import type { WheelEvent } from '../../ink/events/wheel-event';
import { stringWidth } from '../../ink/string-width';
import { spreadRow, truncateWidth } from '../../sessions/format';
import { normalizeWorkspaceCwd } from '../../sessions/view';
import { visibleWorkspaceSessions, workspaceSessionCounts } from '../../sessions/workspace-counts';
import { Box, Text } from '../../ui';
import { useSidePanelChannel, useSidePanelFullscreen } from './SidePanelRuntimeContext';
import type { PanelProps } from './types';
import { usePanelInput } from './usePanelInput';

/**
 * 工作目录（工作区）面板：侧栏里的当前 cwd 概览 + 持久工作区账本
 * （channel.listWorkspaceRegistry()——整屏工作区主页左栏用的同一份数据，
 * 见 SessionSupervisor），同时是进入整屏「工作区主页」的入口
 * （Enter → openFullscreen('workspace')；⬢ 按钮由宿主 PanelBar 画）。
 *
 * 行契约：每行恒定 2 行（标题+会话数 / 路径+缺失标记），所有文本经
 * truncateWidth / spreadRow / elideMiddle 按列宽裁剪——28 列也不折行、
 * 不裸 slice。当前工作区行用 normalizeWorkspaceCwd 归一化后比较（与
 * /resume 的工作区分组同一口径，不自己写路径比较）。
 */

/** 每个账本行恰好是两行终端行（选择计算依赖于此）。 */
const ROW_LINES = 2;

/** 对一条不可断行的路径做中间省略：保留两端，丢弃中间。比两行悬挂缩进
 * 更易于扫读，且同时保持盘符前缀与末端目录可见。通过 stringWidth
 * 感知 CJK；绝不做裸切片。 */
function elideMiddle(text: string, maxWidth: number): string {
  if (maxWidth <= 1) return maxWidth <= 0 ? '' : '...';
  if (stringWidth(text) <= maxWidth) return text;
  const chars = [...text];
  // 保持大约 40% 头部 / 60% 尾部（叶子比根更重要）。
  const headRoom = Math.max(1, Math.floor((maxWidth - 1) * 0.4));
  let head = '';
  let headWidth = 0;
  for (const char of chars) {
    const w = stringWidth(char);
    if (headWidth + w > headRoom) break;
    head += char;
    headWidth += w;
  }
  let tail = '';
  let tailWidth = 0;
  const tailRoom = maxWidth - 1 - headWidth;
  for (let at = chars.length - 1; at >= 0; at -= 1) {
    const char = chars[at]!;
    const w = stringWidth(char);
    if (tailWidth + w > tailRoom) break;
    tail = char + tail;
    tailWidth += w;
  }
  return head + '...' + tail;
}

export function WorkspacePanel({ width, height, focused, visible }: PanelProps): React.ReactNode {
  const channel = useSidePanelChannel();
  const openFullscreen = useSidePanelFullscreen();

  // ── 数据：只在首次 visible 时起第一次拉取（visible=false 不发请求）；
  //    'r' 手动重拉；nonce 过期或卸载后不落 state。 ───────────────────────
  const [entries, setEntries] = React.useState<readonly TuiWorkspaceEntry[] | null>(null);
  const [loadError, setLoadError] = React.useState<string | null>(null);
  const [fetchTick, setFetchTick] = React.useState(0);
  const startedRef = React.useRef(false);
  const nonceRef = React.useRef(0);
  React.useEffect(() => {
    if (visible === false || startedRef.current) return;
    startedRef.current = true;
    setFetchTick((tick) => tick + 1);
  }, [visible]);
  React.useEffect(() => {
    if (fetchTick === 0 || visible === false) return;
    const nonce = nonceRef.current + 1;
    nonceRef.current = nonce;
    let live = true;
    const bindingGeneration = channel.agentBindingGeneration;
    const agentId = channel.agentId;
    const sessionId = channel.sessionId;
    const cwd = channel.cwd;
    const backendId = channel.backendCapabilities?.backendId;
    const current = (): boolean =>
      live &&
      nonce === nonceRef.current &&
      channel.agentBindingGeneration === bindingGeneration &&
      channel.agentId === agentId &&
      channel.sessionId === sessionId &&
      channel.cwd === cwd &&
      channel.backendCapabilities?.backendId === backendId;
    setLoadError(null);
    setEntries(null);
    Promise.all([channel.listWorkspaceRegistry(), channel.listSessions()])
      .then(([list, sessions]) => {
        if (!current()) return;
        const counts = workspaceSessionCounts(visibleWorkspaceSessions(sessions, agentId));
        setEntries(
          list.map((entry) => ({
            ...entry,
            sessionCount: counts.get(normalizeWorkspaceCwd(entry.path)) ?? 0,
          })),
        );
      })
      .catch((error: unknown) => {
        if (!current()) return;
        setLoadError(error instanceof Error ? error.message : String(error));
      });
    return () => {
      live = false;
    };
  }, [
    channel,
    fetchTick,
    visible,
    channel.agentBindingGeneration,
    channel.agentId,
    channel.sessionId,
    channel.cwd,
    channel.backendCapabilities?.backendId,
    channel.ready,
  ]);

  // ── 选中 / hover / 自管窗口滚动 ──────────────────────────────────────────
  // 不用 ScrollBox：它的内容平移/裁剪会让滚动后的指针事件错位
  // （TrajectoryPanel 的 ledger 同样自己管窗口）。行恒定 2 行，
  // 窗口按面板高度算出，滚轮/↑↓/点击都在同一个 scrollTop 上收口。
  const [selected, setSelected] = React.useState(0);
  const [hovered, setHovered] = React.useState<number | null>(null);
  const [scrollTop, setScrollTop] = React.useState(0);
  const list = entries ?? [];
  const listEmpty = entries !== null && entries.length === 0;
  const currentKey = normalizeWorkspaceCwd(channel.cwd);
  const focus = list.length === 0 ? 0 : Math.min(selected, list.length - 1);

  const contentWidth = Math.max(4, width - 2);
  const branch = channel.gitBranch;
  // header(1) + cwd(1) + branch(0/1) + margin(1) + 列表标题(1) + 提示(1)
  const chromeRows = 5 + (branch !== undefined && branch !== '' ? 1 : 0);
  const visibleRows = Math.max(1, Math.floor(Math.max(4, height - chromeRows) / ROW_LINES));
  const maxScroll = Math.max(0, list.length - visibleRows);
  const top = Math.min(scrollTop, maxScroll);
  const clampScroll = (next: number): number => Math.max(0, Math.min(maxScroll, next));
  // 选中跟随：↑/↓ 把窗口带过去。
  const bringIntoView = (index: number): void => {
    setScrollTop((current) => {
      const base = Math.min(current, maxScroll);
      if (index < base) return index;
      if (index >= base + visibleRows) return index - visibleRows + 1;
      return current;
    });
  };
  React.useEffect(() => {
    bringIntoView(focus);
  }, [focus]);

  // ── 键盘（v2.1 分发器）：↑/↓ 移动选中、Enter 开整屏主页、r 重拉；
  //    Esc 返回 false 让宿主把焦点还回聊天。 ─────────────────────────────────────
  usePanelInput(
    (input, key) => {
      if (key.escape === true) return false;
      if (key.upArrow === true) {
        setSelected((i) => Math.max(0, (list.length === 0 ? 0 : Math.min(i, list.length - 1)) - 1));
        return true;
      }
      if (key.downArrow === true) {
        setSelected((i) =>
          list.length === 0 ? 0 : Math.min(list.length - 1, Math.min(i, list.length - 1) + 1),
        );
        return true;
      }
      if (key.return_ === true) {
        openFullscreen?.('workspace');
        return true;
      }
      // ctrl/meta 修饰时不认（Ctrl+R 是输入历史搜索，落到面板会变成误重拉）。
      if (input === 'r' && !key.ctrl && !key.meta) {
        setFetchTick((tick) => tick + 1);
        return true;
      }
      return false;
    },
    { active: focused && visible },
  );

  // ── 几何：只按面板自身的 width/height，不读终端尺寸 ─────────────────────────────
  const cwd = channel.displayCwd !== '' ? channel.displayCwd : channel.cwd;
  const branchLabel = t('info-row-branch');

  return (
    <Box flexDirection="column" paddingX={1} width={width} height={height} overflow="hidden">
      {/* ── 当前工作区 ── */}
      <Box flexDirection="column" flexShrink={0} marginBottom={1}>
        <Text color="accent" bold>
          {t('panel-workspace-current')}
        </Text>
        <Box paddingLeft={1}>
          <Text color="inactive" wrap="truncate">
            {elideMiddle(cwd, contentWidth - 1)}
          </Text>
        </Box>
        {branch !== undefined && branch !== '' && (
          <Box paddingLeft={1} flexDirection="row" gap={1}>
            <Text color="inactive">{branchLabel}</Text>
            <Text wrap="truncate">
              {truncateWidth(branch, Math.max(1, contentWidth - stringWidth(branchLabel) - 3))}
            </Text>
          </Box>
        )}
      </Box>

      {/* ── 已登记工作区账本 ── */}
      <Box flexShrink={0}>
        <Text dimColor>
          {truncateWidth(t('panel-workspace-list', { n: list.length }), contentWidth)}
        </Text>
      </Box>
      {loadError !== null ? (
        <Box paddingLeft={1} marginTop={1}>
          <Text color="error" wrap="truncate">
            {truncateWidth(t('panel-workspace-failed', { err: loadError }), contentWidth - 1)}
          </Text>
        </Box>
      ) : entries === null ? (
        <Box paddingLeft={1} marginTop={1}>
          <Text dimColor>{truncateWidth(t('panel-workspace-loading'), contentWidth - 1)}</Text>
        </Box>
      ) : listEmpty ? (
        <Box paddingLeft={1} marginTop={1}>
          <Text dimColor wrap="truncate">
            {truncateWidth(t('panel-workspace-empty'), contentWidth - 1)}
          </Text>
        </Box>
      ) : (
        <Box
          flexDirection="column"
          flexGrow={1}
          flexShrink={1}
          overflow="hidden"
          onWheel={(event: WheelEvent) => {
            setScrollTop((current) =>
              clampScroll(
                Math.min(current, maxScroll) + (event.deltaY > 0 ? 1 : event.deltaY < 0 ? -1 : 0),
              ),
            );
          }}
        >
          {list.slice(top, top + visibleRows).map((entry, offset) => {
            const index = top + offset;
            return (
              <WorkspaceRow
                key={entry.id}
                index={index}
                entry={entry}
                current={normalizeWorkspaceCwd(entry.path) === currentKey}
                selected={index === focus}
                hovered={hovered === index}
                width={contentWidth}
                onSelect={() => {
                  setSelected(index);
                  setScrollTop(clampScroll(Math.min(top, maxScroll)));
                  setHovered(index);
                }}
                onHoverChange={setHovered}
              />
            );
          })}
        </Box>
      )}

      <Box flexShrink={0}>
        <Text dimColor italic wrap="truncate">
          {truncateWidth(t('panel-workspace-hint'), contentWidth)}
        </Text>
      </Box>
    </Box>
  );
}

/** 一行已注册工作区账本：第 1 行为标题 + 会话数，
 * 第 2 行为目录（暗色）+ 缺失标记。始终恰好两行——
 * 处处使用 spreadRow/truncateWidth，绝不裸切片，绝不折叠。 */
function WorkspaceRow({
  entry,
  index,
  current,
  selected,
  hovered,
  width,
  onSelect,
  onHoverChange,
}: {
  entry: TuiWorkspaceEntry;
  index: number;
  current: boolean;
  selected: boolean;
  hovered: boolean;
  width: number;
  onSelect: () => void;
  onHoverChange: React.Dispatch<React.SetStateAction<number | null>>;
}): React.ReactNode {
  const body = Math.max(4, width - 2);
  const countLabel = t('panel-workspace-sessions', { n: entry.sessionCount });
  const head = spreadRow(entry.title, countLabel, body);
  const missingLabel = entry.present === false ? t('panel-workspace-missing') : '';
  const tail = spreadRow(entry.path, missingLabel, body);
  return (
    <Box
      flexDirection="column"
      flexShrink={0}
      onClick={(event: ClickEvent) => {
        event.stopImmediatePropagation();
        onSelect();
      }}
      onMouseEnter={(): void => onHoverChange(index)}
      onMouseLeave={(): void => onHoverChange((prev) => (prev === index ? null : prev))}
    >
      <Box height={1} flexShrink={0} overflow="hidden">
        <Box width={2} flexShrink={0}>
          <Text color={selected || hovered ? 'accent' : undefined}>
            {selected || hovered ? '*' : ' '}
            {current ? '*' : ' '}
          </Text>
        </Box>
        <Text
          bold={selected}
          color={selected || hovered ? 'accent' : undefined}
          wrap="truncate-end"
        >
          {head.left + ' '.repeat(head.gap) + head.right}
        </Text>
      </Box>
      <Box height={1} paddingLeft={2} flexShrink={0} overflow="hidden">
        <Text dimColor wrap="truncate-end">
          {tail.left + ' '.repeat(tail.gap)}
        </Text>
        {tail.right !== '' && <Text color="warning">{tail.right}</Text>}
      </Box>
    </Box>
  );
}
