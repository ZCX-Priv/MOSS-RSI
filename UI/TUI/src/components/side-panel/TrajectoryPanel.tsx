// UI/TUI/src/components/side-panel/TrajectoryPanel.tsx
import React from 'react';

import { t } from '../../i18n';
import type { ClickEvent } from '../../ink/events/click-event';
import type { WheelEvent } from '../../ink/events/wheel-event';
import { useAnimationFrame } from '../../ink/hooks/useAnimationFrame';
import { stringWidth } from '../../ink/string-width';
import {
  aggregate,
  columnOfIndex,
  emptyTrajectory,
  HOTSPOT_SORTS,
  inspectNode,
  projectWave,
  WAVE_PROJECTIONS,
} from '../../view/trajectory';
import type { HotspotRow, HotspotSort, WaveProjection } from '../../view/types';
import { truncateWidth } from '../../trajectory/format';
import { MOTION_TICK_MS } from '../../trajectory/motion';
import { ledgerWindow } from '../../trajectory/window';
import { Box, Text } from '../../ui';
import { Divider } from '../design-system/Divider';
import { hotspotRows, HotspotView } from '../trajectory/HotspotView';
import { Inspector } from '../trajectory/Inspector';
import { Ledger } from '../trajectory/Ledger';
import { scopeChipParts } from '../trajectory/scope';
import { useTrajectoryScope } from '../trajectory/useTrajectoryScope';
import { WaveBand } from '../trajectory/WaveBand';
import { SidePanelRuntimeContext, useSidePanelTrajectory } from './SidePanelRuntimeContext';
import type { PanelKeyHandler, PanelProps } from './types';
import { usePanelInput } from './usePanelInput';

/**
 * 作为全屏 TrajectoryScene 侧边栏形态的轨迹视图。
 *
 * 这刻意是一个薄适配器，而非场景的变体：该场景端到端地针对
 * 独占整个备用屏幕做了调优（自带查询编辑器、退出装饰、按终端尺寸计算的
 * 整页装饰），若重新参数化其中每一项决策，可能会使全屏行为漂移。
 * 相反，该面板组合完全相同的叶子区域
 * ——WaveBand / Ledger / Inspector / HotspotView——以及相同的投影
 * 工具（aggregate / projectWave / inspectNode / columnOfIndex），
 * 因此两种形态对同一会话的样子绝不会产生分歧。
 *
 * 窄列下的变化：没有查询行，没有退出装饰（由宿主
 * PanelBar 负责 ⤢ / Esc），Enter 在原位展开检查器，且每一行
 * 都通过 truncateWidth 裁剪到面板宽度——绝不用裸 slice。
 */

/** 折叠布局中的检查器行（标题 + 3 行正文）。 */
const INSPECTOR_ROWS = 4;
/** 标签行、wake 的两行、账本/检查器分隔线、提示。 */
const CHROME_ROWS = 5;
/** 在任何折叠存在之前挂载的面板所使用的共享只读标识。 */
const EMPTY_BUILD = emptyTrajectory();

type TrajectoryView = 'timeline' | 'hotspot';

export function TrajectoryPanel({ width, height, focused, visible }: PanelProps): React.ReactNode {
  // 通道来自轨迹构建所用的同一运行时上下文
  // 如此。宽容地读取它（而不是通过 useSidePanelChannel，它
  // 抛出）使组件可在无头回退探测中挂载。
  const channel = React.useContext(SidePanelRuntimeContext)?.channel;
  const mainBuild = useSidePanelTrajectory();
  const build = mainBuild ?? EMPTY_BUILD;
  // 跨 Agent 下钻：面板与全屏场景共用同一个 scope 数据面，波形/账本/检视器
  // 随 scope 一起切换。面板不消费 Esc，范围循环走 a 键与 chip 点击。
  const { scope, lanes, scoped, drill } = useTrajectoryScope(channel, build);
  const nodes = scoped.build.nodes;
  // 空状态文案承诺“有轮次后就有数据”——这仅在
  // 对 SESSION 作用域是诚实的；无事件泳道的限定视图会回退
  // 穿透到普通界面元素（标签页 + chip + 账本自身的 '—'）。
  const empty =
    mainBuild === undefined || (scope.kind === 'session' && scoped.build.nodes.length === 0);

  // visible=false（非活动标签 / 折叠侧栏）会停止动画时钟：
  // 零动画帧订阅，store 仍在下方继续折叠。
  const [ref, time] = useAnimationFrame(visible && !empty ? MOTION_TICK_MS : null);
  const tick = Math.floor(time / MOTION_TICK_MS);

  const [view, setView] = React.useState<TrajectoryView>('timeline');
  const [cursor, setCursor] = React.useState(0);
  const [hotCursor, setHotCursor] = React.useState(0);
  const [projection, setProjection] = React.useState<WaveProjection>('compressed');
  const [sort, setSort] = React.useState<HotspotSort>('duration');
  const [expanded, setExpanded] = React.useState(false);
  const [inspectScroll, setInspectScroll] = React.useState(0);
  const [switchTick, setSwitchTick] = React.useState(0);
  const [alertTick, setAlertTick] = React.useState(0);
  const [arrivalTick, setArrivalTick] = React.useState(0);
  const [arrivalFrom, setArrivalFrom] = React.useState(Number.MAX_SAFE_INTEGER);
  /** 光标固定在尾部，直到用户从其滚开。 */
  const [follow, setFollow] = React.useState(true);
  const [hoverTab, setHoverTab] = React.useState<'timeline' | 'hotspot' | null>(null);
  const [hoverAxis, setHoverAxis] = React.useState(false);

  // ── 投影（面板形式中无查询：过滤后的列表是
  //    账本本身，列索引映射即标识） ─────────────
  const filtered = nodes;
  const indexes = React.useMemo(() => filtered.map((_, index) => index), [filtered.length]);

  // EMPTY_BUILD（共享只读身份）让 memo 主体保持完整：hooks 在
  // 空状态提前返回，因此聚合器必须容忍缺失的
  // 构建，而不是在首次绘制时抛出异常。
  const agg = React.useMemo(
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    () => aggregate(scoped.build, sort),
    [scoped.build, filtered.length, sort],
  );

  // 作用域切换会替换行列表：在限定范围的头部重新布防到达。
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

  // ── 到达 + 警报检测（与场景相同的契约） ───────────────
  const seenRef = React.useRef(0);
  const errorsRef = React.useRef(0);
  React.useEffect(() => {
    if (empty) return;
    if (filtered.length > seenRef.current) {
      setArrivalFrom(seenRef.current);
      setArrivalTick(tick);
      seenRef.current = filtered.length;
      if (follow) setCursor(Math.max(0, filtered.length - 1));
    }
    if (agg.totals.errors > errorsRef.current) {
      errorsRef.current = agg.totals.errors;
      setAlertTick(tick);
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps
  }, [filtered.length, agg.totals.errors, tick, follow]);

  // ── 几何（全部基于面板自身的宽/高，绝不用屏幕）
  const contentWidth = Math.max(1, width - 2);
  const bandWidth = contentWidth;
  const inspectorRows = expanded
    ? Math.max(4, height - CHROME_ROWS - 1)
    : Math.max(3, Math.min(INSPECTOR_ROWS, height - CHROME_ROWS - 2));
  const ledgerRows = Math.max(1, height - CHROME_ROWS - inspectorRows);

  const clampedCursor = filtered.length === 0 ? 0 : Math.min(cursor, filtered.length - 1);
  // 与场景相同的窗口化：任何时候都只有一屏的行
  // 会话长度。
  const windowStart = ledgerWindow(filtered.length, clampedCursor, ledgerRows).start;

  const band = React.useMemo(
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    () => projectWave(scoped.build.nodes, bandWidth, projection),
    [scoped.build, filtered.length, bandWidth, projection],
  );

  const focusedNode = filtered[clampedCursor];
  const detail = React.useMemo(
    () =>
      focusedNode === undefined || channel === undefined
        ? undefined
        : inspectNode(focusedNode, scoped.events),
    [focusedNode, scoped.events],
  );

  // ── 导航辅助函数（镜像场景的语义） ─────────────────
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

  const switchView = React.useCallback(
    (next: TrajectoryView) => {
      setView(next);
      setSwitchTick(tick);
      setExpanded(false);
      setInspectScroll(0);
      // oxlint-disable-next-line react-hooks/exhaustive-deps
    },
    [tick],
  );

  /** 跳回时间线，定位到某个热点组的第一个成员。 */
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

  const jumpTo = React.useCallback(
    (index: number) => {
      setInspectScroll(0);
      setCursor(index);
      setFollow(index >= filtered.length - 1);
    },
    [filtered.length],
  );

  const handleWheel = React.useCallback(
    (event: WheelEvent): void => {
      if (view === 'hotspot') {
        const total = hotspotRows(agg).length;
        const direction = event.deltaY >= 0 ? 1 : -1;
        setHotCursor((previous) => Math.max(0, Math.min(total - 1, previous + direction)));
        return;
      }
      if (expanded) {
        const direction = event.deltaY >= 0 ? 1 : -1;
        setInspectScroll((previous) =>
          Math.max(0, previous + direction * Math.max(1, inspectorRows - 2)),
        );
        return;
      }
      move(event.deltaY);
    },
    [view, agg, expanded, inspectorRows, move],
  );

  // ── 按键（v2.1 面板约定：true = 已消费；Esc 永不消费——
  //    宿主拥有返回聊天键） ────────────────────────────────
  const onKey = React.useCallback<PanelKeyHandler>(
    (input, key) => {
      if (key.escape) return false;
      // Tab 切换两个视图。←/→ 故意不被消费：
      // host 拥有它们，用于循环切换 ACTIVE PANEL（v2.1 约定——该
      // 用户期望 ←/→ 在列中各处都能切换面板，而
      // 上面的标签页已是鼠标路径）。ink 将 Tab 作为
      // input='' + key.tab（无 '\t' 字符）以及宿主的
      // SidePanelKeyFlags 不携带 tab 字段，因此两种形态都算数。
      const tabKey = (key as { readonly tab?: boolean }).tab === true || input === '\t';
      if (tabKey) {
        switchView(view === 'timeline' ? 'hotspot' : 'timeline');
        return true;
      }
      if (view === 'hotspot') {
        const total = hotspotRows(agg).length;
        if (key.upArrow) {
          setHotCursor((previous) => Math.max(0, previous - 1));
          return true;
        }
        if (key.downArrow) {
          setHotCursor((previous) => Math.min(total - 1, previous + 1));
          return true;
        }
        if (input === 't' && !key.ctrl && !key.meta) {
          setSort(
            (previous) =>
              HOTSPOT_SORTS[(HOTSPOT_SORTS.indexOf(previous) + 1) % HOTSPOT_SORTS.length]!,
          );
          setSwitchTick(tick);
          return true;
        }
        if (key.return_) {
          jumpFromHotspot(hotspotRows(agg)[hotCursor]);
          return true;
        }
        return false;
      }
      if (key.upArrow) {
        move(-1);
        return true;
      }
      if (key.downArrow) {
        move(1);
        return true;
      }
      if (key.pageUp) {
        move(-ledgerRows);
        return true;
      }
      if (key.pageDown) {
        move(ledgerRows);
        return true;
      }
      if (input === 'm' && !key.ctrl && !key.meta) {
        setProjection(
          (previous) =>
            WAVE_PROJECTIONS[(WAVE_PROJECTIONS.indexOf(previous) + 1) % WAVE_PROJECTIONS.length]!,
        );
        setSwitchTick(tick);
        return true;
      }
      // 会话范围内 a 下钻到焦点行所指的 lane；已在范围内则循环
      // 当前 Agent → 父回合 → 全部后代 → 会话。面板不消费 Esc，循环也可以
      // 点 scope chip。
      if (input === 'a' && !key.ctrl && !key.meta && lanes.length > 0) {
        drill(filtered[clampedCursor]);
        return true;
      }
      if (key.return_) {
        setExpanded((previous) => !previous);
        setInspectScroll(0);
        return true;
      }
      if (expanded && (input === 'j' || input === 'k')) {
        setInspectScroll((previous) =>
          Math.max(0, previous + (input === 'j' ? inspectorRows - 2 : -(inspectorRows - 2))),
        );
        return true;
      }
      return false;
      // oxlint-disable-next-line react-hooks/exhaustive-deps
    },
    [
      view,
      agg,
      hotCursor,
      expanded,
      inspectorRows,
      ledgerRows,
      move,
      switchView,
      jumpFromHotspot,
      tick,
      lanes,
      drill,
      filtered,
      clampedCursor,
    ],
  );
  usePanelInput(onKey, { active: focused && visible });

  // ── 不支持状态 ──────────────────────────────────────────────────────
  // 由通道的 trajectorySource() 决定，而非节点数：一个会话
  // 没有 trajectory 来源时，不能读作“暂无回合”。每个
  // 树内组合会挂载一个（MOSS：原始历史；其他后端：
  // AgentEvent 折叠），因此目前只有夹具到达此分支。⤢
  // 为此隐藏出口（SidePanelColumn），第二行说明
  // 原因。没有报告的通道（部分夹具）保留旧的
  // 行为。
  const source = channel?.trajectorySource?.();
  if (source === 'unsupported') {
    // 仅复制选区：不支持的源共享相同的说明。
    const unsupportedLine = t('trajectory-unsupported');
    return (
      <Box ref={ref} flexDirection="column" width="100%" paddingX={1}>
        <Box marginTop={1}>
          <Text color="subtle" wrap="truncate">
            {truncateWidth(unsupportedLine, contentWidth)}
          </Text>
        </Box>
        <Box marginTop={1}>
          <Text dimColor italic wrap="truncate">
            {truncateWidth(t('trajectory-unsupported-fullscreen'), contentWidth)}
          </Text>
        </Box>
      </Box>
    );
  }

  // ── 空状态（受支持且尚无事件——唯一允许
  //    回合发生后的 promise 数据） ────────────────────────────────────────
  if (empty) {
    return (
      <Box ref={ref} flexDirection="column" width="100%" paddingX={1}>
        <Box marginTop={1}>
          <Text color="subtle" wrap="truncate">
            {t('panel-trajectory-empty')}
          </Text>
        </Box>
        <Box marginTop={1}>
          <Text dimColor italic wrap="truncate">
            {truncateWidth(t('panel-trajectory-hint'), contentWidth)}
          </Text>
        </Box>
      </Box>
    );
  }

  // ── 标签行：两个可点击段 + 轴标签（点击时循环） ───
  const tabTimelineText = `${view === 'timeline' ? '*' : 'o'} ${t('traj-tab-timeline')}`;
  const tabHotspotText = `${view === 'hotspot' ? '*' : 'o'} ${t('traj-tab-hotspot')}`;
  // 作用域 chip：恰好在此为非会话作用域时显示
  // 处于活动状态；其宽度计入轴标签的预算，因此窄
  // 面板先丢弃轴，再丢弃作用域标识。
  const scopeChip = scopeChipParts(scope);
  const scopeChipText = scopeChip === undefined ? '' : '# ' + t(scopeChip.key, scopeChip.params);
  const axisText = view === 'hotspot' ? t(`traj-sort-${sort}`) : t(`traj-proj-${projection}`);
  const axisRoom =
    contentWidth -
    stringWidth(tabTimelineText) -
    stringWidth(tabHotspotText) -
    stringWidth(scopeChipText) -
    3;
  const axisShown = axisRoom >= stringWidth(axisText) ? axisText : '';
  const tabs = (
    <Box width="100%" height={1} flexShrink={0}>
      <Box
        flexShrink={0}
        width={stringWidth(tabTimelineText)}
        onClick={(event: ClickEvent) => {
          event.stopImmediatePropagation();
          switchView('timeline');
        }}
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
        width={stringWidth(tabHotspotText)}
        onClick={(event: ClickEvent) => {
          event.stopImmediatePropagation();
          switchView('hotspot');
        }}
        onMouseEnter={(): void => setHoverTab('hotspot')}
        onMouseLeave={(): void =>
          setHoverTab((previous) => (previous === 'hotspot' ? null : previous))
        }
      >
        <Text
          color={view === 'hotspot' ? 'permission' : hoverTab === 'hotspot' ? 'text' : 'subtle'}
          bold={view === 'hotspot'}
        >
          {tabHotspotText}
        </Text>
      </Box>
      {scopeChipText !== '' && (
        <Box
          flexShrink={0}
          width={stringWidth(scopeChipText)}
          // 点击 scope chip = a 键的鼠标等价（循环 当前 Agent → 父回合 →
          // 全部后代 → 会话）。
          onClick={(event: ClickEvent) => {
            event.stopImmediatePropagation();
            drill(undefined);
          }}
        >
          <Text color="accent" bold>
            {scopeChipText}
          </Text>
        </Box>
      )}
      <Box flexGrow={1} flexShrink={1}>
        <Text> </Text>
      </Box>
      {axisShown !== '' && (
        <Box
          flexShrink={0}
          width={stringWidth(axisShown) + 1}
          onClick={(event: ClickEvent) => {
            event.stopImmediatePropagation();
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
          <Text color={hoverAxis ? 'text' : 'subtle'}>{axisShown}</Text>
        </Box>
      )}
    </Box>
  );

  return (
    <Box
      ref={ref}
      flexDirection="column"
      width="100%"
      height={height}
      paddingX={1}
      overflow="hidden"
    >
      {tabs}
      <WaveBand
        band={band}
        width={bandWidth}
        cursorColumn={columnOfIndex(band, clampedCursor)}
        viewportStart={columnOfIndex(band, windowStart)}
        viewportEnd={columnOfIndex(
          band,
          Math.min(filtered.length - 1, windowStart + ledgerRows - 1),
        )}
        tick={tick}
        alertTick={alertTick}
        onColumnClick={(column, event) => {
          event.stopImmediatePropagation();
          const nodeIndex = band.buckets[column]?.firstIndex ?? -1;
          if (nodeIndex < 0) return;
          const target = indexes.indexOf(nodeIndex);
          if (target >= 0) jumpTo(target);
        }}
      />
      {/* The wheel host: every Box flavor drops onWheel into the style rest,
          so the literal ink-box element is written directly (same wall the
          scene hit). */}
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
              width={contentWidth}
              tick={tick}
              arrivalTick={arrivalTick}
              arrivalFrom={arrivalFrom}
              onRowClick={(index, event) => {
                event.stopImmediatePropagation();
                jumpTo(index);
              }}
            />
            <Divider color="permission" width={bandWidth} />
            <Inspector
              node={focusedNode}
              detail={detail}
              height={inspectorRows}
              width={contentWidth}
              expanded={expanded}
              scroll={inspectScroll}
            />
          </>
        ) : (
          <HotspotView
            agg={agg}
            sort={sort}
            width={contentWidth}
            height={ledgerRows + inspectorRows + 1}
            cursor={hotCursor}
            tick={tick}
            switchTick={switchTick}
            onRowClick={(index) => jumpFromHotspot(hotspotRows(agg)[index])}
          />
        )}
      </ink-box>
      <Box width="100%" height={1} flexShrink={0}>
        <Text dimColor italic wrap="truncate">
          {truncateWidth(
            // 有 lane 可下钻时教一次 a 键；进入范围后改说怎么出来（面板
            // 不消费 Esc，循环回会话也是出口）。
            lanes.length === 0
              ? t('panel-trajectory-hint')
              : scope.kind === 'session'
                ? t('panel-trajectory-hint') + ' | ' + t('trajectory-drill-hint')
                : t('trajectory-scope-hint-panel'),
            contentWidth,
          )}
        </Text>
      </Box>
    </Box>
  );
}
