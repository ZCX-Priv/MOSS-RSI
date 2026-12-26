// UI/TUI/src/screens/TrajectoryScene.tsx
import React from 'react';

import type { TuiRuntime as Channel } from '../view/contracts/ui-policy';
import { Divider } from '../components/design-system/Divider';
import { HintLine } from '../components/design-system/HintLine';
import { hotspotRows, HotspotView } from '../components/trajectory/HotspotView';
import { Inspector, inspectorLineCount } from '../components/trajectory/Inspector';
import { Ledger } from '../components/trajectory/Ledger';
import { scopeChipParts } from '../components/trajectory/scope';
import { useTrajectoryScope } from '../components/trajectory/useTrajectoryScope';
import { WaveBand } from '../components/trajectory/WaveBand';
import { t } from '../i18n';
import type { WheelEvent } from '../ink/events/wheel-event';
import { useAnimationFrame } from '../ink/hooks/useAnimationFrame';
import { stringWidth } from '../ink/string-width';
import {
  aggregate,
  burstErrors,
  columnOfIndex,
  inspectNode,
  projectWave,
  type TrajBuild,
} from '../view/trajectory';
import { HOTSPOT_SORTS, WAVE_PROJECTIONS } from '../view/trajectory';
import type { HotspotRow, HotspotSort, WaveProjection } from '../view/types';
import { formatDuration, formatTokens, truncateWidth } from '../trajectory/format';
import { MOTION_TICK_MS } from '../trajectory/motion';
import { applyQuery, parseQuery } from '../trajectory/query';
import { ledgerWindow } from '../trajectory/window';
import { Box, Text, useInput, useTerminalSize } from '../ui';

/**
 * 轨迹场景——会话自己的屏幕。
 *
 * 轨迹不是从对话中划出一块面板，而是像 `less`、`fzf` 和 `lazygit`
 * 那样占据整个终端，并在退出时原封不动地归还。
 * 这不仅是布局选择：备用屏幕没有回滚缓冲区，因此该视图
 * 产生的任何帧变动都无法到达转录——曾把 UI 副本
 * 沉积到回滚缓冲区的内联缩小帧路径（issues #38/#39/#19/#10）
 * 在这里从结构上就无法触达。
 *
 * 四个区域，自上而下：标题栏、唤醒带（整个会话作为一条
 * 带）、账本和检查器。除账本外每个区域都有
 * 固定高度，因此移动光标绝不会改变帧尺寸。
 */

/** 默认（未展开）布局中检查器的高度。 */
const INSPECTOR_ROWS = 6;
/**
 * 账本不占用的行：页眉、标签页、wake 的两行、
 * wake 下方一行空白、提示行，以及提示行上方一行空白。
 *
 * 这两行空白是有意为之。一个逐行填满边缘的视图
 * 无论单行多好，都会读起来充满压迫感；在
 * 界面框架与内容之间留一行空白，只花掉三十行中的
 * 两行，却换来整个屏幕的呼吸空间。
 */
const CHROME_ROWS = 2 + 2 + 1 + 1 + 1;

type TrajectoryView = 'timeline' | 'hotspot';

export function TrajectoryScene({
  channel,
  build,
  onClose,
}: {
  channel: Channel;
  /**
   * 会话投影，由宿主折叠。传入它而不是
   * 在此折叠，意味着聊天外框和场景共享一次构建，因此
   * 打开场景完全不产生额外工作。
   */
  build: TrajBuild;
  /** 离开场景并返回对话。 */
  onClose: () => void;
}): React.ReactNode {
  const { columns, rows } = useTerminalSize();
  const [ref, time] = useAnimationFrame(MOTION_TICK_MS);
  const tick = Math.floor(time / MOTION_TICK_MS);

  const [view, setView] = React.useState<TrajectoryView>('timeline');
  const [cursor, setCursor] = React.useState(0);
  const [hotCursor, setHotCursor] = React.useState(0);
  const [queryOpen, setQueryOpen] = React.useState(false);
  const [queryText, setQueryText] = React.useState('');
  // 压缩实际耗时是默认值：它读起来像会话概况——忙碌
  // 段又宽又高，空闲间隙压缩成细长的平段——而
  // 纯序列轴是用于扫描所发生事件的专用视图。
  const [projection, setProjection] = React.useState<WaveProjection>('compressed');
  const [sort, setSort] = React.useState<HotspotSort>('duration');
  const [expanded, setExpanded] = React.useState(false);
  const [inspectScroll, setInspectScroll] = React.useState(0);
  /** 触发一次性运动动作的 tick。 */
  const [switchTick, setSwitchTick] = React.useState(0);
  const [alertTick, setAlertTick] = React.useState(0);
  const [arrivalTick, setArrivalTick] = React.useState(0);
  const [arrivalFrom, setArrivalFrom] = React.useState(Number.MAX_SAFE_INTEGER);
  /** 光标固定在尾部，直到用户从其滚开。 */
  const [follow, setFollow] = React.useState(true);
  /** 标签段及排序/投影标签的鼠标悬停状态。 */
  const [hoverTab, setHoverTab] = React.useState<'timeline' | 'hotspot' | null>(null);
  const [hoverAxis, setHoverAxis] = React.useState(false);
  /** 标题栏 ✕ 退出按钮的悬停状态。 */
  const [closeHovered, setCloseHovered] = React.useState(false);

  // ── 投影 + 作用域 ────────────────────────────────────────────────────
  // 下面的每个区域都从同一个作用域数据平面渲染：会话的
  // 默认显示各行，或某个代理的泳道 / 委派的轮次 / 整个
  // 子树，一旦用户下钻。标题、波浪、热点和
  // 检查器都跟随该作用域。
  const { scope, lanes, scoped, drill, popScope } = useTrajectoryScope(channel, build);
  const nodes = scoped.build.nodes;

  const query = React.useMemo(() => parseQuery(queryText), [queryText]);
  const { rows: filtered, indexes } = React.useMemo(
    () => applyQuery(nodes, query),
    // `nodes` 会被增量折叠就地修改，因此它的长度是
    // 真实的依赖 —— 数组标识从不改变。
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    [nodes, nodes.length, query],
  );

  const agg = React.useMemo(
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    () => aggregate(scoped.build, sort),
    [scoped.build, nodes.length, sort],
  );

  // 作用域切换会替换光标下的行列表：重新布防到达和
  // 重新锚定到作用域列表的头部（声明在到达 effect 之前
  // 下方，使首个作用域帧不会读取上一个列表的 ref）。
  const scopeKey =
    scope.kind === 'session'
      ? 's'
      : scope.kind === 'parent-turn'
        ? 'p:' + scope.agentId + ':' + scope.turn
        : (scope.kind === 'agent' ? 'a:' : 'd:') + scope.agentId;
  React.useEffect(() => {
    seenRef.current = 0;
    errorsRef.current = agg.totals.errors;
    setCursor(0);
    setFollow(true);
    setInspectScroll(0);
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [scopeKey]);

  // ── 到达 + 警报检测 ────────────────────────────────────────────
  const seenRef = React.useRef(0);
  const errorsRef = React.useRef(0);
  React.useEffect(() => {
    if (nodes.length > seenRef.current) {
      setArrivalFrom(seenRef.current);
      setArrivalTick(tick);
      seenRef.current = nodes.length;
      if (follow) setCursor(Math.max(0, filtered.length - 1));
    }
    if (agg.totals.errors > errorsRef.current) {
      errorsRef.current = agg.totals.errors;
      setAlertTick(tick);
    }
  }, [nodes.length, agg.totals.errors, tick, follow, filtered.length]);

  // ── 几何 ─────────────────────────────────────────────────────────────
  const inspectorRows = expanded ? Math.max(4, rows - CHROME_ROWS - 3) : INSPECTOR_ROWS;
  const ledgerRows = Math.max(1, rows - CHROME_ROWS - inspectorRows - 1);
  const bandWidth = Math.max(1, columns - 4);

  const clampedCursor = filtered.length === 0 ? 0 : Math.min(cursor, filtered.length - 1);
  // 账本在任何会话中都恰好绘制一屏的行
  // 长度。
  const windowStart = ledgerWindow(filtered.length, clampedCursor, ledgerRows).start;

  const band = React.useMemo(
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    () => projectWave(nodes, bandWidth, projection),
    [nodes, nodes.length, bandWidth, projection],
  );
  const matchColumns = React.useMemo(() => {
    if (query.empty) return undefined;
    const set = new Set<number>();
    for (const index of indexes) set.add(columnOfIndex(band, index));
    return set;
  }, [band, indexes, query.empty]);

  const focused = filtered[clampedCursor];
  const detail = React.useMemo(
    () => (focused === undefined ? undefined : inspectNode(focused, scoped.events)),
    [focused, scoped.events],
  );
  const inspectLimit = React.useMemo(
    () =>
      expanded
        ? Math.max(0, inspectorLineCount(focused, detail) - Math.max(1, inspectorRows - 1))
        : 0,
    [expanded, detail, focused?.kind, focused?.status, inspectorRows],
  );
  // 在 resize/内容替换时立即钳制渲染偏移，
  // 然后退役旧状态，这样再次增长也无法复活滚动债务。
  const visibleInspectScroll = Math.min(inspectScroll, inspectLimit);
  React.useEffect(() => {
    setInspectScroll((previous) => Math.min(previous, inspectLimit));
  }, [inspectLimit]);
  const pageInspector = React.useCallback(
    (delta: number): void => {
      setInspectScroll((previous) =>
        Math.max(0, Math.min(inspectLimit, Math.min(previous, inspectLimit) + delta)),
      );
    },
    [inspectLimit],
  );

  // ── 导航辅助函数 ───────────────────────────────────────────────────
  const move = React.useCallback(
    (delta: number) => {
      setExpanded(false);
      setInspectScroll(0);
      setCursor((previous) => {
        const next = Math.max(0, Math.min(filtered.length - 1, previous + delta));
        setFollow(next >= filtered.length - 1);
        return next;
      });
    },
    [filtered.length],
  );

  const seek = React.useCallback(
    (predicate: (index: number) => boolean, forward: boolean) => {
      const from = clampedCursor;
      const limit = filtered.length;
      for (let step = 1; step <= limit; step++) {
        const index = forward ? from + step : from - step;
        if (index < 0 || index >= limit) continue;
        if (predicate(index)) {
          setExpanded(false);
          setInspectScroll(0);
          setCursor(index);
          setFollow(index >= limit - 1);
          return;
        }
      }
    },
    [clampedCursor, filtered.length],
  );

  const isFailure = React.useCallback(
    (index: number): boolean => {
      const node = filtered[index];
      return (
        node !== undefined &&
        (node.status === 'error' ||
          node.kind === 'retry' ||
          (node.burst !== undefined && burstErrors(node.burst) > 0))
      );
    },
    [filtered],
  );

  const switchView = React.useCallback(
    (next: TrajectoryView) => {
      setView(next);
      setSwitchTick(tick);
      setExpanded(false);
      setInspectScroll(0);
    },
    [tick],
  );

  /**
   * 跳回时间线，定位在某个热点组的第一个成员——
   * 键盘 Enter 路径，与鼠标点击行共享。
   */
  const jumpFromHotspot = React.useCallback(
    (row: HotspotRow | undefined) => {
      switchView('timeline');
      if (row !== undefined) {
        const target = indexes.indexOf(row.firstIndex);
        setCursor(target >= 0 ? target : 0);
        setFollow(false);
      }
    },
    [indexes, switchView],
  );

  /** 内容区上的鼠标滚轮：移动选中项，而不是视口。 */
  const handleWheel = React.useCallback(
    (event: WheelEvent): void => {
      if (view === 'hotspot') {
        const total = hotspotRows(agg).length;
        const direction = event.deltaY >= 0 ? 1 : -1;
        setHotCursor((previous) => Math.max(0, Math.min(total - 1, previous + direction)));
        return;
      }
      if (expanded) {
        // 展开的检查器接管滚轮：与 j/k 相同的分页步长。
        const direction = event.deltaY >= 0 ? 1 : -1;
        pageInspector(direction * Math.max(1, inspectorRows - 2));
        return;
      }
      move(event.deltaY);
    },
    [view, agg, expanded, inspectorRows, move, pageInspector],
  );

  /** 将时间线光标跳转到过滤后的索引（键盘跳转语义）。 */
  const jumpTo = React.useCallback(
    (index: number) => {
      setInspectScroll(0);
      setCursor(index);
      setFollow(index >= filtered.length - 1);
    },
    [filtered.length],
  );

  // ── 按键 ─────────────────────────────────────────────────────────────────
  useInput((input, key) => {
    // 查询行打开时独占键盘，因此在……键入的 `q`
    // 搜索不会关闭该场景。
    if (queryOpen) {
      if (key.escape) {
        setQueryOpen(false);
        setQueryText('');
        return;
      }
      if (key.return) {
        setQueryOpen(false);
        return;
      }
      if (key.backspace || key.delete) {
        setQueryText((previous) => previous.slice(0, -1));
        setCursor(0);
        return;
      }
      if (input && !key.ctrl && !key.meta) {
        setQueryText((previous) => previous + input);
        setCursor(0);
      }
      return;
    }

    if (key.escape || input === 'q') {
      if (expanded) {
        setExpanded(false);
        setInspectScroll(0);
        return;
      }
      if (!query.empty) {
        setQueryText('');
        return;
      }
      // Esc 先退出下钻范围回到会话，再退出场景；q 任何时候都直接离开。
      if (key.escape && popScope()) return;
      onClose();
      return;
    }

    if (key.leftArrow) return switchView('timeline');
    if (key.rightArrow) return switchView('hotspot');
    if (input === 'h') return switchView(view === 'hotspot' ? 'timeline' : 'hotspot');
    if (input === '/') {
      setQueryOpen(true);
      return;
    }

    if (view === 'hotspot') {
      const total = hotspotRows(agg).length;
      if (key.upArrow) return setHotCursor((previous) => Math.max(0, previous - 1));
      if (key.downArrow) return setHotCursor((previous) => Math.min(total - 1, previous + 1));
      if (input === 't') {
        setSort(
          (previous) =>
            HOTSPOT_SORTS[(HOTSPOT_SORTS.indexOf(previous) + 1) % HOTSPOT_SORTS.length]!,
        );
        setSwitchTick(tick);
        return;
      }
      if (key.return) {
        // 跳回时间线，定位在该组的第一个成员上。
        return jumpFromHotspot(hotspotRows(agg)[hotCursor]);
      }
      return;
    }

    if (key.upArrow) return move(-1);
    if (key.downArrow) return move(1);
    if (key.pageUp) return move(-ledgerRows);
    if (key.pageDown) return move(ledgerRows);
    // 裸字母跳转不得在 Ctrl+G 上触发（提示符的外部编辑器
    // 键）或其他共享该字母的修饰组合键。
    if (input === 'g' && !key.ctrl && !key.meta && !key.super) {
      setCursor(0);
      setFollow(false);
      return;
    }
    if (input === 'G' && !key.ctrl && !key.meta && !key.super) {
      setCursor(Math.max(0, filtered.length - 1));
      setFollow(true);
      return;
    }
    if (input === '[') return seek(isFailure, false);
    if (input === ']') return seek(isFailure, true);
    if (input === '{') return seek((index) => filtered[index]?.kind === 'turn', false);
    if (input === '}') return seek((index) => filtered[index]?.kind === 'turn', true);
    if (input === 'm') {
      setProjection(
        (previous) =>
          WAVE_PROJECTIONS[(WAVE_PROJECTIONS.indexOf(previous) + 1) % WAVE_PROJECTIONS.length]!,
      );
      setSwitchTick(tick);
      return;
    }
    // 会话范围内 `a` 下钻到焦点行所指的 lane（子代理描述行或委托工具
    // 调用）；已在范围内则循环 当前 Agent → 父回合 → 全部后代 → 会话。
    // 数据源没有 lane 就没有这个键。
    if (input === 'a' && !key.ctrl && !key.meta && lanes.length > 0) {
      drill(filtered[clampedCursor]);
      return;
    }
    if (key.return) {
      setExpanded((previous) => !previous);
      setInspectScroll(0);
      return;
    }
    if (expanded && (input === 'j' || input === 'k')) {
      pageInspector(input === 'j' ? inspectorRows - 2 : -(inspectorRows - 2));
    }
  });

  // ── 不支持状态 ──────────────────────────────────────────────────────
  // 与侧面板相同的规则：没有轨迹源的会话会说明
  // 因此不显示承诺唤醒的空会话界面元素
  // 第一轮之后的带。每个树内组合都会挂载一个源
  // （MOSS：原始历史，其他：AgentEvent 折叠），因此只有 fixture 会到达
  // 此分支。Esc/q 和 ✕ 仍会离开。没有该……的通道
  // 报告（部分夹具）保持旧行为。
  if (channel.trajectorySource?.() === 'unsupported') {
    const unsupportedLine = t('trajectory-unsupported');
    return (
      <Box ref={ref} flexDirection="column" width="100%" paddingX={1}>
        <Box width="100%" height={1} flexShrink={0}>
          <Box flexShrink={0} flexGrow={1} overflow="hidden">
            <Text wrap="truncate">
              <Text color="accent" bold>{`\u2726 ${t('traj-title')}`}</Text>
              <Text color="subtle">{`  ${channel.sessionTitle ?? channel.cwd}`}</Text>
            </Text>
          </Box>
          <Box
            flexShrink={0}
            width={2}
            onClick={() => onClose()}
            onMouseEnter={(): void => setCloseHovered(true)}
            onMouseLeave={(): void => setCloseHovered(false)}
          >
            <Text color={closeHovered ? 'text' : 'subtle'}>{' x'}</Text>
          </Box>
        </Box>
        <Box marginTop={2}>
          <Text color="subtle" wrap="truncate">
            {truncateWidth(unsupportedLine, bandWidth)}
          </Text>
        </Box>
        <Box marginTop={1}>
          <Text dimColor italic wrap="truncate">
            {truncateWidth(t('trajectory-unsupported-exit'), bandWidth)}
          </Text>
        </Box>
      </Box>
    );
  }

  // ── 标题 ───────────────────────────────────────────────────────────────
  //
  // 两行界面元素都各自合成为一条预先测量的行，而不是
  // 分组的 flex 行。Flex 加 `wrap="truncate"` 在这里被证明不可靠：
  // 以自然宽度布局的右侧分组丢失了最后一个字符，
  // 而在其他拆分下，溢出会重排到下一行——这
  // 将它下方每个区域向下推，并破坏固定的几何结构，即
  // 整个场景所依赖的。填充到精确列数是确定性的，
  // 感知 CJK，且开销低（每帧两个字符串）。
  const { totals } = agg;
  // 已挂载来源的标签；部分 fixture 在没有标签时也能渲染。
  const backendLabel = channel.trajectoryBackendLabel?.() ?? '';

  /** 左侧文本、计算的间隙、右侧文本——裁剪到 `width` 列。 */
  const spread = (
    left: string,
    right: string,
    width: number,
  ): { left: string; gap: string; right: string } => {
    const rightText = truncateWidth(right, Math.max(0, width - 4));
    const room = width - stringWidth(rightText);
    const leftText = truncateWidth(left, Math.max(0, room - 1));
    return {
      left: leftText,
      gap: ' '.repeat(Math.max(1, room - stringWidth(leftText))),
      right: rightText,
    };
  };

  const totalsText =
    t('traj-totals', { turns: totals.turns, steps: totals.rows }) +
    (totals.errors > 0 ? ` \u00b7 ${t('traj-errors', { n: totals.errors })}` : '') +
    (totals.retries > 0 ? ` \u00b7 ${t('traj-retries', { n: totals.retries })}` : '') +
    ` \u00b7 ${formatDuration(totals.spanMs)}` +
    // 在数字旁标出所读取的来源名称。
    (backendLabel === '' ? '' : ` \u00b7 ${t('trajectory-backend-label', { name: backendLabel })}`);

  // ✕ 退出按钮占 2 格（` ✕`）：预量测行给右端留出预算，按钮钉在末列
  const CLOSE_WIDTH = 2;
  const headerLine = spread(
    `\u2726 ${t('traj-title')}  ${channel.sessionTitle ?? channel.cwd}`,
    totalsText,
    bandWidth - CLOSE_WIDTH,
  );
  const header = (
    <Box width="100%" height={1} flexShrink={0}>
      {/* 显式分段宽度（页签行同法）：Text 自然宽度的布局测量在 CJK/混合
          内容下有歧义，会把末段 ✕ 挤出 100% 行宽被裁——显式 width 钉死。 */}
      <Box flexShrink={0} width={bandWidth - CLOSE_WIDTH}>
        <Text>
          <Text color="accent" bold>{`\u2726 ${t('traj-title')}`}</Text>
          <Text color="subtle">{headerLine.left.slice(`\u2726 ${t('traj-title')}`.length)}</Text>
          <Text>{headerLine.gap}</Text>
          <Text color={totals.errors > 0 ? 'error' : 'subtle'}>{headerLine.right}</Text>
        </Text>
      </Box>
      <Box
        flexShrink={0}
        width={CLOSE_WIDTH}
        // 可点击退出（q/Esc 的鼠标等价）——hover 提亮给出可点指示
        onClick={() => onClose()}
        onMouseEnter={(): void => setCloseHovered(true)}
        onMouseLeave={(): void => setCloseHovered(false)}
      >
        <Text color={closeHovered ? 'text' : 'subtle'}>{' x'}</Text>
      </Box>
    </Box>
  );

  const axisLabel = view === 'hotspot' ? t(`traj-sort-${sort}`) : t(`traj-proj-${projection}`);
  const tabTimelineText = `${view === 'timeline' ? '\u25cf' : '\u25cb'} ${t('traj-tab-timeline')}  `;
  const tabHotspotText = `${view === 'hotspot' ? '\u25cf' : '\u25cb'} ${t('traj-tab-hotspot')}`;
  // 作用域 chip：恰好在此为非会话时显示
  // 作用域处于活动状态；点击会循环切换它（a 键的鼠标等价物）。
  const scopeChip = scopeChipParts(scope);
  const scopeChipText =
    scopeChip === undefined ? '' : '# ' + t(scopeChip.key, scopeChip.params) + '  ';
  const queryText_ =
    queryOpen || !query.empty
      ? `   / ${queryText}${queryOpen ? '\u258c' : ''}  ${t('traj-matches', { n: filtered.length, total: nodes.length })}`
      : '';
  const tabsLeft = tabTimelineText + tabHotspotText + scopeChipText + queryText_;
  const tabsLine = spread(tabsLeft, axisLabel, bandWidth);
  // 段截断镜像 spread 的左侧裁剪：查询尾部让出
  // 先，然后是远端标签——该行始终恰好一行。
  const leftRoom = stringWidth(tabsLine.left);
  const hotspotShown = truncateWidth(
    tabHotspotText,
    Math.max(0, leftRoom - stringWidth(tabTimelineText)),
  );
  const scopeShown =
    scopeChipText === ''
      ? ''
      : truncateWidth(
          scopeChipText,
          Math.max(0, leftRoom - stringWidth(tabTimelineText) - stringWidth(hotspotShown)),
        );
  const queryShown =
    queryText_ === ''
      ? ''
      : truncateWidth(
          queryText_,
          Math.max(
            0,
            leftRoom -
              stringWidth(tabTimelineText) -
              stringWidth(hotspotShown) -
              stringWidth(scopeShown),
          ),
        );
  const tabs = (
    <Box width="100%" height={1} flexShrink={0}>
      {/* Clickable segments over the same pre-measured line: each tab click
          switches the view (←/→ equivalent), the query segment and the blank
          gap open the search editor (`/` equivalent — the gap IS where the
          query line sits), and the right label cycles sort (hotspot, `t`) or
          projection (timeline, `m`). Non-active tabs brighten on hover. */}
      <Box
        flexShrink={0}
        width={stringWidth(tabTimelineText)}
        onClick={() => switchView('timeline')}
        onMouseEnter={(): void => setHoverTab('timeline')}
        onMouseLeave={(): void =>
          setHoverTab((previous) => (previous === 'timeline' ? null : previous))
        }
      >
        <Text
          color={view === 'timeline' ? 'permission' : hoverTab === 'timeline' ? 'text' : 'subtle'}
          bold={view === 'timeline'}
        >
          {tabTimelineText}
        </Text>
      </Box>
      <Box
        flexShrink={0}
        width={stringWidth(hotspotShown)}
        onClick={() => switchView('hotspot')}
        onMouseEnter={(): void => setHoverTab('hotspot')}
        onMouseLeave={(): void =>
          setHoverTab((previous) => (previous === 'hotspot' ? null : previous))
        }
      >
        <Text
          color={view === 'hotspot' ? 'permission' : hoverTab === 'hotspot' ? 'text' : 'subtle'}
          bold={view === 'hotspot'}
        >
          {hotspotShown}
        </Text>
      </Box>
      {scopeShown !== '' && (
        <Box
          flexShrink={0}
          width={stringWidth(scopeShown)}
          // 点击 scope chip = a 键的鼠标等价（循环 当前 Agent → 父回合 →
          // 全部后代 → 会话）。
          onClick={() => {
            drill(undefined);
          }}
        >
          <Text color="accent" bold>
            {scopeShown}
          </Text>
        </Box>
      )}
      {queryShown !== '' && (
        <Box flexShrink={0} width={stringWidth(queryShown)} onClick={() => setQueryOpen(true)}>
          <Text color="suggestion">{queryShown}</Text>
        </Box>
      )}
      <Box
        flexGrow={1}
        flexShrink={1}
        onClick={() => {
          if (!queryOpen) setQueryOpen(true);
        }}
      >
        <Text>{tabsLine.gap}</Text>
      </Box>
      <Box
        flexShrink={0}
        // +1 余量：ink 会在恰好等于盒子宽度处断行，因此
        // wide-char-ending label (按耗时) at an exact fit loses its last
        // 字形到被裁剪的第二行（truncateWidth 文档中的陷阱）。
        // flexGrow 间隙吸收多余的单元格。
        width={stringWidth(tabsLine.right) + 1}
        onClick={() => {
          if (view === 'hotspot') {
            setSort(
              (previous) =>
                HOTSPOT_SORTS[(HOTSPOT_SORTS.indexOf(previous) + 1) % HOTSPOT_SORTS.length]!,
            );
          } else {
            setProjection(
              (previous) =>
                WAVE_PROJECTIONS[
                  (WAVE_PROJECTIONS.indexOf(previous) + 1) % WAVE_PROJECTIONS.length
                ]!,
            );
          }
          setSwitchTick(tick);
        }}
        onMouseEnter={(): void => setHoverAxis(true)}
        onMouseLeave={(): void => setHoverAxis(false)}
      >
        <Text color={hoverAxis ? 'text' : 'subtle'}>{tabsLine.right}</Text>
      </Box>
    </Box>
  );

  const hints =
    (view === 'hotspot'
      ? t('traj-hint-hotspot')
      : queryOpen
        ? t('traj-hint-query')
        : expanded
          ? t('traj-hint-expanded')
          : t('traj-hint-timeline')) +
    // 下钻提示：仅在 lane 存在时教授 a 键，并
    // 进入某个范围后如何离开（chip 会标明该范围）。
    (lanes.length === 0
      ? ''
      : scope.kind === 'session'
        ? `  |  ${t('trajectory-drill-hint')}`
        : `  |  ${t('trajectory-scope-hint')}`);

  return (
    // `flexGrow`，而非显式 `height={rows}`：在 inline 模式下该场景是
    // 嵌套在 `<AlternateScreen>` 内，其自身的 Box 已经固定为
    // 终端高度。在此重复声明该高度会使两个声明相加为
    // 比视口多一行，这会把标题滚出顶部。
    <Box ref={ref} flexDirection="column" width="100%" paddingX={1}>
      {header}
      {tabs}
      <WaveBand
        band={band}
        width={bandWidth}
        cursorColumn={columnOfIndex(band, indexes[clampedCursor] ?? 0)}
        viewportStart={columnOfIndex(band, indexes[windowStart] ?? 0)}
        viewportEnd={columnOfIndex(
          band,
          indexes[Math.min(filtered.length - 1, windowStart + ledgerRows - 1)] ?? 0,
        )}
        matches={matchColumns}
        tick={tick}
        alertTick={alertTick}
        onColumnClick={(column) => {
          // 点击波形列（或标尺行）= 跳到该列最近事件；空列继承前驱的
          // firstIndex，空档区点击落在空档开始处。查询过滤掉的行不跳。
          const nodeIndex = band.buckets[column]?.firstIndex ?? -1;
          if (nodeIndex < 0) return;
          const target = indexes.indexOf(nodeIndex);
          if (target >= 0) jumpTo(target);
        }}
      />
      <Box height={1} flexShrink={0}>
        <Text> </Text>
      </Box>
      {/* Content region with the wheel: the literal ink-box host — every Box
          flavor (ThemedBox AND raw ink Box) is a compiled component whose
          prop list drops onWheel into the style rest (SuggestionCard/ScrollBox
          hit the same wall and write the host element directly). Layout stays
          a flexGrow column, so the extra nesting changes nothing. */}
      <ink-box
        style={{
          flexDirection: 'column',
          flexGrow: 1,
          flexShrink: 1,
          overflow: 'hidden',
          width: '100%',
        }}
        onWheel={handleWheel}
      >
        {view === 'timeline' ? (
          <>
            <Ledger
              rows={filtered}
              start={windowStart}
              height={ledgerRows}
              cursor={clampedCursor}
              width={columns - 4}
              tick={tick}
              arrivalTick={arrivalTick}
              arrivalFrom={arrivalFrom}
              onRowClick={(index) => jumpTo(index)}
            />
            {/* `Divider` defaults to the FULL terminal width; inside this
                padded scene that overflows by two cells and wraps onto a
                second row, which pushed the header off the top of the
                viewport. Size it to the scene's own content width. */}
            <Divider color="permission" width={bandWidth} />
            <Inspector
              node={focused}
              detail={detail}
              height={inspectorRows}
              width={columns - 4}
              expanded={expanded}
              scroll={visibleInspectScroll}
            />
          </>
        ) : (
          <HotspotView
            agg={agg}
            sort={sort}
            width={columns - 4}
            height={ledgerRows + inspectorRows + 1}
            cursor={hotCursor}
            tick={tick}
            switchTick={switchTick}
            onRowClick={(index) => jumpFromHotspot(hotspotRows(agg)[index])}
          />
        )}
      </ink-box>
      <Box height={1} flexShrink={0}>
        <Text> </Text>
      </Box>
      <Box width="100%" height={1} flexShrink={0}>
        <Text dimColor italic wrap="truncate">
          <HintLine text={hints} />
          {totals.tokens.input > 0 ? (
            <Text color="subtle">{`   ${formatTokens(totals.tokens.input)}>${formatTokens(totals.tokens.output)}`}</Text>
          ) : (
            ''
          )}
        </Text>
      </Box>
    </Box>
  );
}
