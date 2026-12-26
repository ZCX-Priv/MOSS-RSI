// UI/TUI/src/components/TimelineRail.tsx
import React from 'react';

import { stringWidth } from '../ink/string-width';
import {
  computeRailGeometry,
  RAIL_WIDTH,
  railEligible,
  type TimelineTurn,
  wrapPreviewLines,
} from '../ink/timeline-rail';
import { Box, NoSelect, type ScrollBoxHandle, Text } from '../ui';

/** ▴ / ▾（U+25B4 / U+25BE——小三角；在 ConHost 上也是 CP437 安全的）。 */
const CHEVRON_UP = ' ^';
const CHEVRON_DOWN = ' v';
/** 刻度字形，在 2 列轨道内右对齐：
 *  active = 粗笔画，hover = 宽细笔画，idle = 最右单元格中的
 *  短暗笔画。 */
const TICK_ACTIVE = '━━';
const TICK_HOVER = '──';
const TICK_IDLE = ' ─';

/** 悬停预览卡片弹出前指针的停留时间（ms）。扫过
 *  永不挂载卡片；只有有意停留才会。 */
const HOVER_DWELL_MS = 120;

/** 指针所在的对象。单一状态，使刻度/尖角悬停绝不会
 *  重叠（轨道宽 2 列——一行只能是其中一个目标）。 */
type Hover = { kind: 'up' } | { kind: 'down' } | { kind: 'tick'; index: number } | null;

/**
 * 时间轴导轨：全屏转录的回合导航器——一个取代经典滚动条的 2 列边栏。
 *
 *  - 每个用户回合一个刻度；刻度位置编码对话顺序，而非滚动比例（长答案
 *    不得歪曲时间轴）；
 *  - 拥有视口顶行的回合（正在被阅读的回合——与粘性提示词头钉住的锚点
 *    相同）的刻度渲染为 `━━`；悬停刻度会将其加宽为 `──` 并在导轨左侧弹出
 *    预览卡片；空闲刻度是短而暗的 ` ─`；
 *  - ▲ / ▾ 按严格几何在回合间步进（视口顶部上方/下方最近的提示词——绝不
 *    用 `active ± 1`，它可能指向滚动无法到达的回合），因此暗淡的箭头始终
 *    保证是空操作；
 *  - 点击刻度（或箭头）按内容坐标跳转——提示词实测的顶部——无需元素查找，
 *    无强制挂载竞态；
 *  - 回合数多于行数时：窗口围绕活动刻度滑动，位于底部时钉向尾部（绝不
 *    排除活动刻度）；
 *  - 终端列数低于 60、回合少于 2、视口行少于 3，或内容可容纳时隐藏（内联
 *    模式保留终端原生回滚）。
 *
 * 整个 2 列宽度都是命中目标；导轨用 NoSelect 围栏，使点击拖动文本选择绝不
 * 拾取它的字形，滚轮则滚动转录（导轨自身不滚动）。
 */
export function TimelineRail({
  handle,
  turns,
  activeId,
  upId,
  downId,
  terminalWidth,
  hoverEnabled,
  onRevealTurn,
}: {
  handle: ScrollBoxHandle | null;
  /** 按对话顺序排列的轮次（MessageList 的实测快照）。 */
  turns: ReadonlyArray<TimelineTurn>;
  /** 拥有视口顶行的轮次（轨道高亮目标）。 */
  activeId: number | null;
  /** ▲ 目标：严格位于视口顶部之上的最近轮次。 */
  upId: number | null;
  /** ▼ 目标：视口顶部之下、滚动仍能
   *  带到顶行的最近回合。 */
  downId: number | null;
  terminalWidth: number;
  /** 模态浮层占据屏幕时为 false——抑制悬停
   *  卡片（轨道本身保留，但停止叙述）。 */
  hoverEnabled: boolean;
  /**
   * 针对已折叠轮次（早于最近行窗口）的显示并定位：Chat 展开折叠（showAll）
   * 并通过强制挂载路径定位——该行的顶部在挂载前未知，
   * 因此下面的坐标跳转不适用于它。
   */
  onRevealTurn: (rowId: number) => void;
}): React.ReactNode {
  const [, setTick] = React.useState(0);
  const [hover, setHover] = React.useState<Hover>(null);
  // 停留门控预览卡片：卡片只在指针静止后才弹出
  // 在刻度上停留 HOVER_DWELL_MS。扫过轨道会为每个……触发进入/离开
  // 单元格——没有闸门时，每次跨越都会挂载一个绝对定位的
  // 卡片到新位置（预览抖动、绝对矩形频繁变动，以及
  // 用户报告的快速扫过残留）。字形高亮保持即时
  // （廉价，无覆盖层）；只有卡片等待意图。
  const [cardIndex, setCardIndex] = React.useState<number | null>(null);
  const dwellTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearDwell = React.useCallback(() => {
    if (dwellTimerRef.current !== null) {
      clearTimeout(dwellTimerRef.current);
      dwellTimerRef.current = null;
    }
    setCardIndex(null);
  }, []);
  const armDwell = React.useCallback((index: number) => {
    if (dwellTimerRef.current !== null) clearTimeout(dwellTimerRef.current);
    dwellTimerRef.current = setTimeout(() => {
      dwellTimerRef.current = null;
      setCardIndex(index);
    }, HOVER_DWELL_MS);
  }, []);
  React.useEffect(
    () => () => {
      if (dwellTimerRef.current !== null) clearTimeout(dwellTimerRef.current);
    },
    [],
  );
  React.useEffect(() => {
    if (!handle) return;
    return handle.subscribe(() => {
      setTick((t) => t + 1);
      // 一次滚动（轨道上的滚轮、刻度/箭头跳转、点击标题）
      // 在静止指针下滑动刻度窗口——没有这个，
      // 悬停卡片会不断重述当前位于……下的轮次
      // 指针单元格，每帧在轮次间翻转预览（读作
      // 残影）。只有真实鼠标移动才能
      // 重新进入悬停；点击刻度时也会清除悬停弹窗。
      // 对已为 null 的 hover 调用 setHover(null) 是 React 空操作。
      setHover(null);
      clearDwell();
    });
  }, [handle, clearDwell]);

  if (!handle) return null;
  const viewport = handle.getViewportHeight();
  const content = handle.getScrollHeight();
  const maxScroll = Math.max(0, content - viewport);
  if (
    !railEligible({
      turnCount: turns.length,
      terminalWidth,
      viewportRows: viewport,
      scrollable: content > viewport,
    })
  )
    return null;

  const activeIndex = turns.findIndex((t) => t.id === activeId);
  // 当视口位于底部时，将刻度窗口尾部固定
  // （粘性标志或位置）— 最新的刻度留在屏幕上。
  const atBottom = handle.isSticky() || handle.getScrollTop() >= maxScroll;
  const geo = computeRailGeometry(
    turns.length,
    viewport,
    activeIndex === -1 ? null : activeIndex,
    atBottom,
  );
  if (!geo) return null;

  // 按内容坐标（CONTENT COORDINATE）跳转，而不是按元素：目标行通常
  // 已卸载（虚拟化），而基于元素的定位的强制挂载
  // 路径与 React 的同步重新渲染竞争（渲染器的延迟
  // Yoga 读取可能看到已分离的锚点并静默无操作）。该轮次的
  // 报告的顶部是测量的文本位置——scrollTo() 将
  // 提示恰好位于视口顶部；渲染器会钳制不可达的
  // 尾部顶部设为 maxScroll（它们的轮次留在屏幕上，只是差一点
  // 拥有顶部行——且 ▼ 从不指向它们，见 timeline-rail.ts）。
  // 折叠的轮次没有实测顶部（-1）：它们的点击（以及 ▲ 命名
  // 一个）改为经由 onRevealTurn 路由——展开折叠，然后
  // 现有的强制挂载定位会在行测量后落到该行。
  const jumpToIndex = (index: number) => {
    const turn = turns[index];
    if (!turn) return;
    if (turn.folded) onRevealTurn(turn.id);
    else handle.scrollTo(turn.top);
  };
  const jumpToId = (id: number | null) => {
    if (id === null) return;
    const index = turns.findIndex((t) => t.id === id);
    if (index !== -1) jumpToIndex(index);
  };

  const shown = geo.windowEnd - geo.windowStart;
  const chevron = (kind: 'up' | 'down') => {
    const enabled = (kind === 'up' ? upId : downId) !== null;
    const hovered = hover?.kind === kind;
    const glyph = kind === 'up' ? CHEVRON_UP : CHEVRON_DOWN;
    const color = !enabled ? 'subtle' : hovered ? 'text' : 'inactive';
    return (
      <Box
        key={kind}
        height={1}
        flexShrink={0}
        onClick={() => jumpToId(kind === 'up' ? upId : downId)}
        onMouseEnter={() => setHover({ kind })}
        onMouseLeave={() => setHover(null)}
      >
        <Text color={color}>{glyph}</Text>
      </Box>
    );
  };

  const tickRows: React.ReactNode[] = [];
  for (let k = 0; k < shown; k++) {
    const index = geo.windowStart + k;
    const turn = turns[index]!;
    const isActive = index === activeIndex;
    const isHovered = hover?.kind === 'tick' && hover.index === index;
    const glyph = isActive ? TICK_ACTIVE : isHovered ? TICK_HOVER : TICK_IDLE;
    const color = isActive || isHovered ? 'text' : 'subtle';
    tickRows.push(
      <Box
        key={turn.id}
        height={1}
        flexShrink={0}
        onClick={() => jumpToIndex(index)}
        onMouseEnter={() => {
          setHover({ kind: 'tick', index });
          armDwell(index);
        }}
        onMouseLeave={() => {
          setHover(null);
          clearDwell();
        }}
      >
        <Text color={color}>{glyph}</Text>
      </Box>,
    );
  }

  // 悬停预览卡片，锚定在轨道左侧并垂直居中
  // 在悬停的刻度上（自适应收缩、圆角外观）。有停留门控：只有
  // cardIndex（静止 HOVER_DWELL_MS 后武装）绘制——扫过会保持
  // 悬停在字形上闪烁但从不挂载叠加层。已抑制
  // 当覆盖层占用屏幕时——轨道不再在其上叙述
  // 对话框。
  let card: React.ReactNode = null;
  if (hoverEnabled && cardIndex !== null) {
    const turn = turns[cardIndex];
    if (turn && turn.preview.length > 0) {
      const tickRow = geo.tickTop + cardIndex - geo.windowStart;
      if (tickRow >= geo.tickTop && tickRow < geo.downRow) {
        const budget = Math.min(32, Math.max(16, Math.floor((terminalWidth - RAIL_WIDTH) / 2)));
        const lines = wrapPreviewLines(turn.preview, budget);
        if (lines.length > 0 && lines.some((l) => l.length > 0)) {
          const widest = Math.max(...lines.map((l) => stringWidth(l)));
          const cardW = widest + 4; // 圆角边框 ×2 + 内边距 ×2
          const cardH = lines.length + 2;
          if (cardH <= viewport) {
            const top = Math.max(0, Math.min(tickRow - Math.floor(cardH / 2), viewport - cardH));
            card = (
              <Box
                position="absolute"
                top={top}
                right={RAIL_WIDTH + 1}
                width={cardW}
                height={cardH}
                flexDirection="column"
                flexShrink={0}
                borderStyle="round"
                borderColor="inactive"
                // 不透明表面，就像悬浮在……上的其他每张卡片一样
                // 转录（Tooltip 的卡片使用相同的 token）。没有它
                // 卡片是半透明的：下方的行会透出
                // 填充/边框列，因此 transcript 自身的填充
                // 从每个预览行旁泄漏出去（由真实
                // 会话：一行泄漏了消息背景，下一行是
                // 终端默认间隙）。
                backgroundColor="toolCardBackground"
                paddingX={1}
                // 卡片浮在轨道左侧，覆盖在可选择的
                // transcript 文本；围栏其自身矩形，使拖动
                // 发生在停留弹出预览之下，绝不复制
                // 卡片的预览字形。在盒自身上（不是 NoSelect
                // 包装器）：绝对定位子节点不贡献于流
                // 包装器的布局，因此包装器的区域会是 0×0。
                noSelect
              >
                {lines.map((line, i) => (
                  <Text key={i} color="text" wrap="truncate-end">
                    {line}
                  </Text>
                ))}
              </Box>
            );
          }
        }
      }
    }
  }

  return (
    // 普通 NoSelect（仅盒区域）：轨道是右侧槽，
    // 因此 fromLeftEdge 的 [col 0 → box right edge] 区域会围住
    // 整个转录行——即选中复制回归，其中每次
    // 拖拽几乎什么都没复制（下方的悬停卡片自带 noSelect
    // 出于同样的原因：它悬浮在可选择的 transcript 文本之上）。
    <NoSelect>
      {/* Raw ink-box (not the themed Box): onWheel is a host-level prop
          (same as ScrollBox's viewport) — wheel over the rail scrolls the
          transcript, the rail has no scroll of its own. The row above
          extends past the page margin (Chat), so this gutter naturally
          lands at the terminal's right edge. */}
      <ink-box
        onWheel={(e: { deltaY: number }) => {
          if (e.deltaY !== 0) handle.scrollBy(e.deltaY);
        }}
        style={{ flexDirection: 'column', flexShrink: 0, width: RAIL_WIDTH }}
      >
        <Box height={geo.upRow} flexShrink={0} />
        {chevron('up')}
        {tickRows}
        {chevron('down')}
        {card}
      </ink-box>
    </NoSelect>
  );
}
