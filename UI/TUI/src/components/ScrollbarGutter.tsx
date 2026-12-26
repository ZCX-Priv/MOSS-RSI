// UI/TUI/src/components/ScrollbarGutter.tsx
import React from 'react';

import { FRAME_INTERVAL_MS } from '../ink/constants';
import type { DragEvent } from '../ink/events/drag-event';
import { RAIL_MIN_TERMINAL_WIDTH, RAIL_WIDTH } from '../ink/timeline-rail';
import { Box, NoSelect, type ScrollBoxHandle, Text } from '../ui';

/** 跨 2 列边槽的滑块字形：实心、位置明确——
 *  有意区别于时间线的 ━━ 活动刻度。 */
const THUMB = '██';

/** 悬停位置标签弹出前的静置时间（防闪烁扫描门控）。 */
const CHIP_DWELL_MS = 250;

/**
 * 落位后的稳定读取（见 subscribe 副作用）：在放弃之前，
 * 一次落位之后最多进行多少次延迟重读。重新固定的 Ink 过程会在
 * 提交后一两帧才落位，因此单次读取仍可能捕获到
 * 落位前的几何信息 —— 这个上限只是为了防止一个永不
 * 稳定的帧无限串联渲染。
 */
const PIN_SETTLE_CHECKS = 3;

/**
 * 全屏转录边栏的比例滚动条——`moss-tui.scrollGutter` 设置的 `scrollbar`
 * 选项（时间轴导轨的兄弟；同样 2 列槽位，同样外观规则）：
 *
 *  - 滑块（██）显示可见窗口在全部内容中的位置和大小（viewport²/content
 *    高，按 scrollTop 定位）；
 *  - 点击轨道会把点击位置滚动到视口顶部（经典滚动条语义——滑块在后续
 *    渲染中居中于点击位置下方）；
 *  - 拖动轨道可擦洗转录：拖动协议按目标的 localRow 通过与点击相同的
 *    trackScrollTop 映射（绝对映射——拖到哪点到哪，无抓取滑块偏移），
 *    因此拖动是一连串连续的点击定位跳转。该映射只读取渲染时的
 *    maxScroll/trackH，绝不在手势中途重读 scrollTop，使节流/钳制过的
 *    scrollTo 无法反馈进指针映射（无抖动）。因此拖动滑块会把指针所在行
 *    落到视口顶部，与点击该行完全一样；
 *  - 一次落位（拖动或回到底部的便捷操作）会打断并重新钉住 sticky，从而
 *    卸载曾使转录行变矮的外观部件；重新钉住的 Ink 通道在提交之后运行且
 *    不触发订阅者通知，因此边栏在该帧落地后重新读取句柄（见订阅 effect）。
 *    没有它，滑块会继续按变矮的视口绘制，悬浮在底部上方几行处，直到一次
 *    无关渲染（悬停）重读句柄；
 *  - 边栏在可滚动时永久显示（自动隐藏的边栏会改变内容宽度，
 *    导致一切重新换行）；终端列数低于 60 或内容可容纳时隐藏（内联模式
 *    保留终端原生回滚）；
 *  - NoSelect 将这些字形隔离在点击拖动文本选择之外；在边栏上滚轮可滚动
 *    转录。因为轨道是拖动目标，无修饰键的左键拖动会擦洗而非选择，轨道上
 *    的多击也不再进入选行链；Shift/Alt/Ctrl 拖动从不开启拖动会话，保留
 *    选择路径。
 */
export function ScrollbarGutter({
  handle,
  terminalWidth,
}: {
  handle: ScrollBoxHandle | null;
  terminalWidth: number;
}): React.ReactNode {
  const [, setTick] = React.useState(0);
  // 上一次渲染绘制所用的几何。Ink 渲染流程运行在
  // React 的 commit 之后，因此落地固定视图的 commit 可能基于……绘制
  // 该过程即将改变的几何信息（参见订阅 effect）。
  const geomRef = React.useRef('');
  // 悬停读数：指针所在行会在滑块可及时将其增亮
  // 悬停的那个，并在槽位左侧浮动一个 `62% · 340/540` chip
  // 指明点击那里会跳转到的位置。该胶囊是
  // 停留门控（TimelineRail 的预览卡片规则）：扫过
  // 轨道会提亮行但从不弹出 chip——只有约 250ms 静止才会。
  // 一旦显示，它会立即跟随行变化；离开时则隐藏。
  const [hoverRow, setHoverRow] = React.useState<number | null>(null);
  const [chipRow, setChipRow] = React.useState<number | null>(null);
  const dwellTimer = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearDwell = (): void => {
    if (dwellTimer.current !== null) {
      clearTimeout(dwellTimer.current);
      dwellTimer.current = null;
    }
  };
  const clearChip = (): void => {
    clearDwell();
    setChipRow(null);
  };
  React.useEffect(() => clearDwell, []);
  React.useEffect(() => {
    if (!handle) return;
    const readGeom = (): string =>
      `${handle.getScrollTop()}:${handle.getScrollHeight()}:${handle.getViewportHeight()}`;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let checksLeft = 0;
    // 落定后重新读取。到达底部会中断然后重新固定
    // 粘性；消费通知的提交会绘制，而
    // 使转录行缩小的界面（`PinnedTurnHeader` +
    // "返回底部"胶囊，两者都 `!isSticky`）仍已挂载，而
    // 下一次 Ink 渲染会增长视口并重新将 scrollTop 固定到
    // 更高的 maxScroll——且不通知订阅者，因为 sticky
    // 再也不会翻转（ScrollBox 的订阅约定）。没有什么会
    // 重新读取 handle，因此滑块仍按缩小后的
    // 视口，并悬浮在底部之上直到一次无关渲染
    // （悬停）会挽救它。在该次渲染落地后重新读取并重新渲染
    // 如果几何位置移动；只有固定的通知会触发这个（一个落地
    // 是提交后唯一可以重新固定的形态），因此
    // 代价是每次落地几个计时器，绝不按滚动帧计。
    const settle = (): void => {
      timer = null;
      if (readGeom() !== geomRef.current) setTick((t) => t + 1);
      if (--checksLeft > 0) timer = setTimeout(settle, FRAME_INTERVAL_MS);
    };
    const unsubscribe = handle.subscribe(() => {
      setTick((t) => t + 1);
      if (!handle.isSticky()) return;
      checksLeft = PIN_SETTLE_CHECKS;
      if (timer === null) timer = setTimeout(settle, FRAME_INTERVAL_MS);
    });
    return () => {
      unsubscribe();
      if (timer !== null) clearTimeout(timer);
    };
  }, [handle]);

  // 上一次 COMMITTED 渲染绘制所用的几何信息：在渲染期间捕获，
  // 但 ref 写入发生在下面的布局 effect 中——此根节点是
  // ConcurrentRoot，因此渲染流程可能被丢弃，而在渲染阶段
  // 写入会将从未绘制的帧泄漏进 settle() 的 diff。
  const viewport = handle === null ? 0 : handle.getViewportHeight();
  const content = handle === null ? 0 : handle.getScrollHeight();
  const scrollTop = handle === null ? 0 : handle.getScrollTop();
  const geom = handle === null ? null : `${scrollTop}:${content}:${viewport}`;
  React.useLayoutEffect(() => {
    if (geom !== null) geomRef.current = geom;
  }, [geom]);

  if (!handle) return null;
  const maxScroll = Math.max(0, content - viewport);
  if (viewport < 2 || content <= viewport || terminalWidth < RAIL_MIN_TERMINAL_WIDTH) return null;

  // 滑块：映射到槽位上的可见窗口。高度正比于
  // 缩放到可见比例（≥2 行，使其看起来始终可抓取）；
  // 顶部在滚动范围内跟随 scrollTop。
  const thumbH = Math.max(2, Math.round((viewport * viewport) / content));
  const trackH = Math.max(1, viewport - thumbH);
  const thumbTop = Math.round((scrollTop / Math.max(1, maxScroll)) * trackH);
  const thumbBottom = Math.min(viewport, thumbTop + thumbH);

  // 点击轨道会把所点行在轨道上的位置映射回
  // 一个 scrollTop，并把该内容位置滚动到视口顶部。
  // 拖动通过拖动协议的每次移动复用同一映射
  // 相对目标的 localRow（外层轨道是唯一的拖拽目标）。
  const trackScrollTop = (y: number): number => {
    if (y <= 0) return 0;
    if (y >= trackH) return maxScroll;
    return Math.round((y / trackH) * maxScroll);
  };
  const applyDragRow = (event: DragEvent): void => {
    handle.scrollTo(trackScrollTop(event.localRow));
  };

  const rows: React.ReactNode[] = [];
  for (let y = 0; y < viewport; y++) {
    const inThumb = y >= thumbTop && y < thumbBottom;
    rows.push(
      <Box
        key={y}
        height={1}
        flexShrink={0}
        onClick={() => handle.scrollTo(trackScrollTop(y))}
        onMouseEnter={() => {
          setHoverRow(y);
          // 指针静止：停留时间达到后 chip 立即跟随
          // 打开它；扫描会重新启用停留计时而不是闪烁。
          clearDwell();
          if (chipRow !== null) {
            setChipRow(y);
          } else {
            dwellTimer.current = setTimeout(() => setChipRow(y), CHIP_DWELL_MS);
          }
        }}
        onMouseLeave={() => {
          setHoverRow((current) => (current === y ? null : current));
          clearChip();
        }}
      >
        <Text
          color={
            inThumb
              ? hoverRow !== null && hoverRow >= thumbTop && hoverRow < thumbBottom
                ? 'professionalBlue'
                : 'inactive'
              : undefined
          }
        >
          {inThumb ? THUMB : '  '}
        </Text>
      </Box>,
    );
  }

  // 浮动位置 chip，锚定在边槽左侧的
  // 悬停计时中的行（TimelineRail 的预览卡片几何，一行高）。
  // 绝对定位 + 零布局贡献：弹出它永远不会移动任何东西。
  // 用 noSelect 围栏隔离：它悬浮在可选择的 transcript 文本之上。
  let hoverChip: React.ReactNode = null;
  if (chipRow !== null && maxScroll > 0) {
    const jumpTop = trackScrollTop(chipRow);
    const pct = Math.round((jumpTop / maxScroll) * 100);
    const line = Math.min(content, jumpTop + 1);
    hoverChip = (
      <Box
        position="absolute"
        top={chipRow}
        right={RAIL_WIDTH + 1}
        flexShrink={0}
        backgroundColor="toolCardBackgroundDim"
        paddingX={1}
        noSelect
      >
        <Text color="text">{`${pct}% | ${line}/${content}`}</Text>
      </Box>
    );
  }

  return (
    // 普通 NoSelect（仅盒子区域）：滚动条是右侧
    // 边槽，因此 fromLeftEdge 的 [col 0 → box 右边缘] 区域会
    // 将整个 transcript 行围栏在选择即复制之外。
    <NoSelect>
      {/* Raw ink-box (not the themed Box): onWheel is a host-level prop
          (same as ScrollBox's viewport) — wheel over the gutter scrolls
          the transcript, the gutter has no scroll of its own. The row
          above extends past the page margin (Chat), so this track
          naturally lands at the terminal's right edge. The whole track is
          the single drag target: its localRow is the hovered row, so drag
          start/move/end all scrub through trackScrollTop. */}
      <ink-box
        onWheel={(e: { deltaY: number }) => {
          if (e.deltaY !== 0) handle.scrollBy(e.deltaY);
        }}
        onDragStart={applyDragRow}
        onDragMove={applyDragRow}
        onDragEnd={applyDragRow}
        style={{ flexDirection: 'column', flexShrink: 0, width: RAIL_WIDTH }}
      >
        {rows}
        {hoverChip}
      </ink-box>
    </NoSelect>
  );
}
