// UI/TUI/src/ink/frame.ts
import type { Cursor } from './cursor';
import type { Size } from './layout/geometry';
import type { ScrollHint } from './render-node-to-output';
import {
  type CharPool,
  createScreen,
  type HyperlinkPool,
  type Screen,
  type StylePool,
} from './screen';
import type { TerminalImagePlacement } from './terminal-image';

/**
 * 完整的已渲染帧：已绘制的屏幕缓冲区加上此次渲染的
 * 视口尺寸和光标位置。
 */
export type Frame = {
  readonly screen: Screen;
  readonly viewport: Size;
  readonly cursor: Cursor;
  /** 本帧中已布局的图片节点请求的终端图形。 */
  readonly images?: readonly TerminalImagePlacement[];
  /** DECSTBM 滚动优化提示（仅备用屏幕，否则为 null）。 */
  readonly scrollHint?: ScrollHint | null;
  /** ScrollBox 还有剩余的 pendingScrollDelta——调度下一帧。 */
  readonly scrollDrainPending?: boolean;
  /**
   * 本帧某个绝对定位浮层缩小/移动，腾出的单元格被从 prevScreen
   * 过时地 blit：下一帧必须在没有 prevScreen 的情况下渲染
   * （完整重新推导），并显式调度。
   */
  readonly poisonNextFrame?: boolean;
};

/**
 * 创建一个空帧，带零尺寸屏幕、给定视口和位于原点的可见光标。
 * @param rows - 视口高度（行）。
 * @param columns - 视口宽度（列）。
 * @param stylePool - 支撑新屏幕的样式池。
 * @param charPool - 支撑新屏幕的字符池。
 * @param hyperlinkPool - 支撑新屏幕的超链接池。
 * @returns 带空屏幕和给定视口的帧。
 */
export function emptyFrame(
  rows: number,
  columns: number,
  stylePool: StylePool,
  charPool: CharPool,
  hyperlinkPool: HyperlinkPool,
): Frame {
  return {
    screen: createScreen(0, 0, stylePool, charPool, hyperlinkPool),
    viewport: { width: columns, height: rows },
    cursor: { x: 0, y: 0, visible: true },
  };
}

/** 触发全屏清屏的原因：视口调整大小、内容溢出终端，或显式清屏。 */
export type FlickerReason = 'resize' | 'offscreen' | 'clear';

/**
 * 单个已渲染帧的计时与闪烁遥测，在启用帧计时插桩时
 * 通过 onFrame 选项报告。
 */
export type FrameEvent = {
  durationMs: number;
  /** 各阶段耗时（ms）+ 补丁数。当 ink 实例启用帧计时
   *  插桩时填充（经由 onFrame 接线）。 */
  phases?: {
    /** createRenderer 输出：DOM → yoga 布局 → 屏幕缓冲区 */
    renderer: number;
    /** LogUpdate.render()：屏幕 diff → Patch[]（此 PR 优化的热路径） */
    diff: number;
    /** optimize()：补丁合并/去重 */
    optimize: number;
    /** writeDiffToTerminal()：序列化补丁 → ANSI → stdout */
    write: number;
    /** 预优化补丁数量（本帧变化量的代理指标） */
    patches: number;
    /** yoga calculateLayout() 耗时（在 resetAfterCommit 中运行，早于 onRender） */
    yoga: number;
    /** React reconcile 耗时：scrollMutated → resetAfterCommit。无提交时为 0。 */
    commit: number;
    /** 本帧中 layoutNode() 的调用次数（递归，包含缓存命中返回） */
    yogaVisited: number;
    /** measureFunc（文本换行/宽度）调用 — 昂贵的部分 */
    yogaMeasured: number;
    /** 通过 _hasL 单槽缓存提前返回 */
    yogaCacheHits: number;
    /** 存活的 yoga Node 实例总数（创建 - 释放）。增长 = 泄漏。 */
    yogaLive: number;
  };
  flickers: Array<{
    desiredHeight: number;
    availableHeight: number;
    reason: FlickerReason;
  }>;
};

/** 为一帧发出的单个终端写入操作。 */
type Patch =
  | { type: 'stdout'; content: string }
  | { type: 'clear'; count: number }
  | {
      type: 'clearTerminal';
      reason: FlickerReason;
      // 当回滚 diff 触发重置时由 log-update 填充。
      // ink.tsx 使用 triggerY 与 findOwnerChainAtRow 来归属
      // 闪烁追溯到其源 React 组件。
      debug?: { triggerY: number; prevLine: string; nextLine: string };
    }
  | { type: 'cursorHide' }
  | { type: 'cursorShow' }
  | { type: 'cursorMove'; x: number; y: number }
  | { type: 'cursorTo'; col: number }
  | { type: 'carriageReturn' }
  | { type: 'hyperlink'; uri: string }
  // 来自 StylePool.transition() 的预序列化样式转换字符串——
  // 按 (fromId, toId) 缓存，预热后零分配。
  | { type: 'styleStr'; str: string };

/** 更新一帧终端的有序补丁列表。 */
export type Diff = Patch[];
