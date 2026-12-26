// UI/TUI/src/ink/ink.tsx
import { closeSync, constants as fsConstants, openSync, readSync, writeSync } from 'node:fs';
import { format } from 'node:util';

import autoBind from 'auto-bind';
import { type ReactNode } from 'react';
import type { FiberRoot } from 'react-reconciler';
import { ConcurrentRoot } from 'react-reconciler/constants.js';
import { onExit } from 'signal-exit';

import { flushInteractionTime } from '../bootstrap/state';
import { appendCrashLog, serializeCrashDetail } from '../lib/crash-detail';
import { logForDebugging } from '../lib/debug';
import { logMouseDebug } from '../lib/debug';
import { isEnvTruthy } from '../lib/env-utils';
import { logError } from '../lib/log';
import { getYogaCounters } from '../native-ts/yoga-layout';
import { colorize } from './colorize';
import { App } from './components/App';
import type {
  CursorDeclaration,
  CursorDeclarationSetter,
} from './components/cursor-declaration-context';
import { FRAME_INTERVAL_MS, PTY_BACKLOG_BYTES } from './constants';
import * as dom from './dom';
import type { DragEvent } from './events/drag-event';
import { KeyboardEvent } from './events/keyboard-event';
import { noteTerminalFlush, takeTerminalFlushWaiters } from './flush-tick';
import { FocusManager } from './focus';
import { emptyFrame, type Frame, type FrameEvent } from './frame';
import {
  beginGeometryFrame,
  endGeometryFrame,
  GEOMETRY_TRACE_ENABLED,
  noteFrameCause,
} from './geometry-trace';
import {
  clearHovered,
  dispatchClick,
  dispatchContextMenu,
  dispatchDragEvent as bubbleDragEvent,
  dispatchHover,
  dispatchWheel,
  findClickTarget,
  findDragTarget,
  invalidateNoInterestRect,
} from './hit-test';
import { TerminalImagesContext } from './hooks/useTerminalImages';
import { suppressInputFor } from './input-suppression';
import { instances } from './instances';
import { KittyGraphicsManager } from './kitty-graphics';
import { LogUpdate } from './log-update';
import { nodeCache } from './node-cache';
import { optimize } from './optimizer';
import { Output } from './output';
import type { ParsedKey, TerminalResponse } from './parse-keypress';
import {
  dispatcher,
  getLastCommitMs,
  getLastYogaMs,
  isDebugRepaintsEnabled,
  reconciler,
  recordYogaMs,
  resetProfileCounters,
} from './reconciler';
import {
  consumeFollowScroll,
  consumeViewportResizes,
  didLayoutShift,
  renderNodeToOutput,
} from './render-node-to-output';
import { applyPositionedHighlight, type MatchPosition, scanPositions } from './render-to-screen';
import { createRenderer, type Renderer } from './renderer';
import {
  cellAt,
  CellWidth,
  CharPool,
  createScreen,
  HyperlinkPool,
  isEmptyCellAt,
  migrateScreenPools,
  StylePool,
} from './screen';
import {
  applySelectionOverlay,
  captureScrolledRows,
  clearSelection,
  createSelectionState,
  extendSelection,
  findPlainTextUrlAt,
  type FocusMove,
  getSelectedText,
  getSelectionCursor,
  hasSelection,
  moveFocus,
  pickFollowForSelection,
  refreshSelectionFingerprint,
  refreshSelectionPane,
  type SelectionState,
  selectLineAt,
  selectWordAt,
  shiftSelection,
  shiftSelectionForViewportResize,
  shiftSelectionForViewportTranslation,
  startSelection,
  updateSelection,
} from './selection';
import { claimShutdownInput, type ShutdownInput } from './shutdown-input';
import { SixelCursorHeal } from './sixel-cursor-heal';
import { SixelGraphicsManager } from './sixel-graphics';
import { detachHandoffStdin } from './stdin-handoff';
import {
  isDecstbmSafe,
  isJetBrainsIdeTerminal,
  serializeDiff,
  supportsCursorStyleReset,
  supportsDecrqmProbe,
  supportsExtendedKeys,
  supportsWin32InputMode,
  SYNC_OUTPUT_SUPPORTED,
  type Terminal,
  writeDiffToTerminal,
} from './terminal';
import {
  DEFAULT_TERMINAL_CELL_SIZE,
  resolveTerminalCellSize,
  type TerminalImagePlacement,
} from './terminal-image';
import { selectTerminalImageProtocol } from './terminal-image-protocol';
import {
  decrqm,
  kittyGraphics,
  terminalCellSizePixels,
  type TerminalQuerier,
  type TerminalQuery,
  terminalWindowSizePixels,
  xtversion,
} from './terminal-querier';
import {
  blankScreenSequence,
  CURSOR_HOME,
  cursorMove,
  cursorPosition,
  cursorStyle,
  DISABLE_KITTY_KEYBOARD,
  DISABLE_MODIFY_OTHER_KEYS,
  DISABLE_WIN32_INPUT_MODE,
  ENABLE_KITTY_KEYBOARD,
  ENABLE_MODIFY_OTHER_KEYS,
  ENABLE_WIN32_INPUT_MODE,
  ERASE_SCREEN,
  ERASE_SCROLLBACK,
  SGR_RESET,
} from './termio/csi';
import {
  DBP,
  DFE,
  DISABLE_MOUSE_TRACKING,
  ENABLE_MOUSE_TRACKING,
  ENTER_ALT_SCREEN,
  ESU,
  EXIT_ALT_SCREEN,
  HIDE_CURSOR,
  SHOW_CURSOR,
} from './termio/dec';
import {
  CLEAR_ITERM2_PROGRESS,
  CLEAR_TAB_STATUS,
  setClipboard,
  supportsTabStatus,
  wrapForMultiplexer,
} from './termio/osc';
import { createLeadingTrailingThrottle } from './throttle';
import { applySearchHighlight } from './transcript-highlight';
import {
  callWithUpdateOverflowGuard,
  installNestedUpdateOverflowProcessGuard,
} from './update-overflow-guard';
import { TerminalWriteProvider } from './useTerminalNotification';

const noop = (): void => {};

// 备用屏幕：renderer.ts 设置 cursor.visible = !isTTY || screen.height===0，
// 在备用屏幕中始终为 false（TTY + 内容填满屏幕）。
// 复用冻结对象每帧节省 1 次分配。
const ALT_SCREEN_ANCHOR_CURSOR = Object.freeze({
  x: 0,
  y: 0,
  visible: false,
});
const CURSOR_HOME_PATCH = Object.freeze({
  type: 'stdout' as const,
  content: CURSOR_HOME,
});
const ERASE_THEN_HOME_PATCH = Object.freeze({
  type: 'stdout' as const,
  content: ERASE_SCREEN + CURSOR_HOME,
});
const TERMINAL_REPLY_QUARANTINE_MS = 120;
const CURSOR_IDLE_HIDE_MS = 500;

// resize 尺寸保护：拖拽/最大化期间终端可能报出 0 或异常巨大的尺寸，按原值
// 重排会把整棵树算到几万列（主线程卡死）。0 视为"最小化/不可用"，直接忽略
// 并暂停本帧绘制；非 0 值只做上限保护，不向上钳制到最小尺寸——按比真实终端
// 更宽的尺寸绘制会触发终端自动换行/滚动，正是最小化/还原后花屏的来源。
const MAX_TERMINAL_COLUMNS = 1000;
const MAX_TERMINAL_ROWS = 400;
// 终端写队列积压阈值：超过时跳过中间帧（只保留最新状态），等 drain 后补画一帧。
// 流式长回复 + 整屏 diff 在慢 ConPTY 上会持续堆队列，表现为延迟/丢帧/花屏。
const FRAME_BACKLOG_MAX_BYTES = 64 * 1024;

/** 将终端尺寸归一化为 ≥1 的有限整数。 */
function normalizeTerminalDimension(raw: number | undefined, fallback: number): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw) || raw <= 0) return fallback;
  return Math.max(1, Math.floor(raw));
}

/** 逐条 best-effort 同步写：单条失败不得跳过后续终端模式清理序列。 */
function safeWriteSync(fd: number, data: string): void {
  if (data === '') return;
  try {
    writeSync(fd, data);
  } catch {
    // Process is exiting; later cleanup sequences must still be attempted.
  }
}

// 只有外部编辑器交接会重置样式，且只在 0 恢复
// 终端的配置。正常的光标移动从不改变其样式。
const DEFAULT_CURSOR_STYLE = cursorStyle(0);

// 按 Ink 实例缓存，resize 时失效。frame.cursor.y 用于
// 备用屏幕始终是 terminalRows - 1（renderer.ts）。
function makeAltScreenParkPatch(terminalRows: number) {
  return Object.freeze({
    type: 'stdout' as const,
    content: cursorPosition(terminalRows, 1),
  });
}

export type Options = {
  stdout: NodeJS.WriteStream;
  stdin: NodeJS.ReadStream;
  stderr: NodeJS.WriteStream;
  exitOnCtrlC: boolean;
  patchConsole: boolean;
  terminalImages?: boolean;
  drainStdin?: () => void;
  waitUntilExit?: () => Promise<void>;
  onFrame?: (event: FrameEvent) => void;
};
export class Ink {
  readonly shutdownInput: ShutdownInput;
  private readonly log: LogUpdate;
  private readonly terminal: Terminal;
  private readonly kittyGraphicsManager = new KittyGraphicsManager();
  private readonly sixelGraphicsManager = new SixelGraphicsManager(() => {
    if (this.isUnmounted || this.isPaused || this.terminalQueriesSuspended || !this.altScreenActive)
      return;
    dom.markTreeDirty(this.rootNode);
    this.scheduleRender();
  });
  private readonly sixelCursorHeal = new SixelCursorHeal(
    () => this.forceRedraw(),
    (message) => logForDebugging(message),
  );
  private sixelCursorCheckSupported = false;
  private sixelGraphicsSupported = false;
  private kittyGraphicsSupported = false;
  private kittyGraphicsProbeStarted = false;
  private terminalImageRequests = 0;
  private measuredImageCellSize: ReturnType<typeof resolveTerminalCellSize>;
  private readonly terminalImageListeners = new Set<() => void>();
  private readonly terminalImages = {
    subscribe: (listener: () => void): (() => void) => {
      this.terminalImageListeners.add(listener);
      return () => {
        this.terminalImageListeners.delete(listener);
      };
    },
    getSnapshot: (): boolean =>
      this.altScreenActive &&
      (this.kittyGraphicsSupported || this.sixelGraphicsSupported) &&
      !this.isPaused &&
      !this.terminalQueriesSuspended &&
      !this.isUnmounted,
    getCellSize: () => this.measuredImageCellSize,
    getProtocol: (): 'kitty' | 'sixel' | undefined =>
      !this.terminalImages.getSnapshot()
        ? undefined
        : this.kittyGraphicsSupported
          ? 'kitty'
          : 'sixel',
    request: (): (() => void) => {
      if (this.isUnmounted) return noop;
      this.terminalImageRequests += 1;
      this.maybeProbeKittyGraphics([]);
      return () => {
        this.terminalImageRequests -= 1;
      };
    },
  };
  private terminalCellMetricsInFlight = false;
  private terminalCellMetricsRefreshPending = false;
  private terminalQueryResumeTimer: ReturnType<typeof setTimeout> | null = null;
  private app: App | null = null;
  private scheduleRender: (() => void) & {
    cancel?: () => void;
  };
  // 卸载树后忽略最后一次渲染，以防退出前输出为空
  private isUnmounted = false;
  private isDetachedForShutdown = false;
  private shutdownCleanup: Promise<void> | undefined;
  private isPaused = false;
  private rawModeRecoveryTimer: ReturnType<typeof setInterval> | undefined;
  private readonly container: FiberRoot;
  private rootNode: dom.DOMElement;
  readonly focusManager: FocusManager;
  private renderer: Renderer;
  private readonly stylePool: StylePool;
  private charPool: CharPool;
  private hyperlinkPool: HyperlinkPool;
  private exitPromise?: Promise<void>;
  private restoreConsole?: () => void;
  private restoreStderr?: () => void;
  private readonly unsubscribeTTYHandlers?: () => void;
  // 渲染错误恢复状态：重试有速率限制，使持续性的
  // 渲染 bug 无法让进程占满 CPU，且 TUI 保持存活。
  private renderErrorRetries = 0;
  private renderErrorWindowStart = 0;
  private renderRetryTimer: ReturnType<typeof setTimeout> | null = null;
  private lastRenderErrorMessage = '';
  private lastRenderErrorAt = 0;
  private lastStreamErrorAt = 0;
  private terminalColumns: number;
  private terminalRows: number;
  private currentNode: ReactNode = null;
  private frontFrame: Frame;
  private backFrame: Frame;
  private lastPoolResetTime = performance.now();
  private drainTimer: ReturnType<typeof setTimeout> | null = null;
  /** 终端写积压超阈值时暂停中间帧，等 drain/定时器再渲染最新状态。 */
  private frameBacklogDeferred = false;
  private backlogDrainTimer: ReturnType<typeof setTimeout> | null = null;
  private backlogDrainHooked = false;
  /** resize 后的 settle 重绘定时器（清理 ConPTY reflow 残留）。 */
  private resizeSettleTimer: ReturnType<typeof setTimeout> | null = null;
  // 每个已调度的微任务都携带创建它的代际。Immediate
  // 渲染会在较旧的尾随工作追加旧帧之前使其失效。
  private renderGeneration = 0;
  private pendingRenderGeneration: number | null = null;
  private lastYogaCounters: {
    ms: number;
    visited: number;
    measured: number;
    cacheHits: number;
    live: number;
  } = {
    ms: 0,
    visited: 0,
    measured: 0,
    cacheHits: 0,
    live: 0,
  };
  private altScreenParkPatch: Readonly<{
    type: 'stdout';
    content: string;
  }>;
  // 文本选区状态（仅备用屏幕）。在此拥有，以便叠加层
  // 在 onRender 中的过程可以读取它，且 App.tsx 可以从鼠标更新它
  // 事件。公开以便 instances.get() 调用方可访问。
  readonly selection: SelectionState = createSelectionState();
  // 搜索高亮查询（仅 alt-screen）。下方的 setter 会触发
  // scheduleRender；onRender 中的 applySearchHighlight 会反转匹配的单元格。
  private searchHighlightQuery = '';
  // 基于位置的高亮。VML 仅扫描一次位置（通过
  // scanElementSubtree，当目标消息已挂载时），存储它们
  // 相对于消息，为此设置逐帧应用。rowOffset =
  // 消息当前的屏幕顶部。currentIdx = 哪个位置是
  // “current”（黄色）。null 清除。位置预先已知——
  // 导航是索引运算，没有扫描反馈循环。
  private searchPositions: {
    positions: MatchPosition[];
    rowOffset: number;
    currentIdx: number;
  } | null = null;
  // React 侧选区状态变化的订阅者（useHasSelection）。
  // 每当选区变化时与终端重绘一同触发
  // 以便 UI（例如页脚提示）能对选区出现/清除做出反应。
  private readonly selectionListeners = new Set<() => void>();
  // 当前位于指针下的 DOM 节点（mode-1003 移动）。保存在这里
  // 因此 App.tsx 的 handleMouseEvent 是无状态的——dispatchHover 会对比
  // 依据此集合检查并原地修改它。
  private readonly hoveredNodes = new Set<dom.DOMElement>();
  // 由 <AlternateScreen> 通过 setAltScreenActive() 设置。控制
  // 渲染器的 cursor.y 钳制（保持光标在视口内以避免
  // 当 screen.height === terminalRows 时由 LF 引发的滚动）并控制
  // 感知备用屏幕的 SIGCONT/调整大小/卸载处理。
  private altScreenActive = false;
  // ConPTY 可能报告不支持 DEC2026 而不把查询转发给
  // Windows Terminal。在
  // 本地 Windows TTY 也如此；这不会提升 DECSTBM 能力门控。
  private readonly syncOutputMarkers: boolean;
  // 与 altScreenActive 一起设置，以便 SIGCONT 恢复时知道是否
  // 重新启用鼠标跟踪（并非所有 <AlternateScreen> 用法都需要它）。
  private altScreenMouseTracking = false;
  // DEC 1049 保留物理主屏幕和光标。保持匹配的
  // 渲染器状态，使内联全屏视图激活期间其退出可以
  // 根据终端实际恢复的内容做差异，而不是打印全量
  // 重复帧进入主屏回滚缓冲区。
  private mainScreenFrameState: {
    frontFrame: Frame;
    displayCursor: { x: number; y: number } | null;
    columns: number;
    rows: number;
  } | null = null;
  // 当上一帧的屏幕缓冲区不可信时返回 true，用于
  // blit——选择 overlay 修改了它，resetFramesForAltScreen()
  // 用空白替换了它，或 forceRedraw() 将其重置为 0×0。强制
  // 一个全量渲染帧；其后的稳态帧会清除它并恢复
  // blit + 窄损坏快速路径。
  private prevFrameContaminated = false;
  // ConPTY 调整大小可能丢弃终端单元格而不改变网格。
  // 在下一次计划的绘制时消费一次，而不是每次 resize 事件消费一次。
  private needsSurfaceRepaint = false;
  // 由 handleResize 设置：在下一个 onRender 的补丁前加上 ERASE_SCREEN
  // 位于 BSU/ESU 块 INSIDE，以便 clear+paint 原子化。写入 ERASE_SCREEN
  // 在 handleResize 中同步执行会让屏幕空白约 80ms
  // render() 接收；推迟到原子块中意味着旧内容保持
  // 在新帧完全就绪前保持可见。
  private needsEraseBeforePaint = false;
  // 原生光标定位：组件（通过 useDeclaredCursor）声明
  // 每帧之后终端光标应停放的位置。终端
  // 模拟器会在物理光标位置渲染 IME 预编辑文本，而
  // 屏幕阅读器 / 屏幕放大镜跟踪它——因此停驻在文本
  // 输入的插入符让 CJK 输入就地显示，并让无障碍工具能够跟随。
  private cursorDeclaration: CursorDeclaration | null = null;
  // 主屏：声明光标移动后的物理光标位置，
  // 与 frame.cursor 分开跟踪（后者必须保持在内容底部
  // 用于 log-update 的相对移动不变量）。备用屏幕使用绝对
  // 移动；跟踪目标还保留了零写入快速路径。
  // null = 上一帧未发出任何声明的移动。
  private displayCursor: {
    x: number;
    y: number;
  } | null = null;
  // 屏幕切换或外部交接后为 null：在
  // 下一帧。光标形状、颜色和闪烁仍归终端所有。
  private nativeCursorVisible: boolean | null = null;
  private cursorIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private cursorIdleNode: dom.DOMElement | null = null;
  private cursorIdleHidden = false;
  private readonly cursorStyleReset = supportsCursorStyleReset() ? DEFAULT_CURSOR_STYLE : '';
  private cursorStyleHandedOff = false;
  private handleStdinError(error: NodeJS.ErrnoException): void {
    if (this.isUnmounted && error.code === 'EIO') {
      return;
    }
    // 被吊销的 TTY / 管道破裂不得杀死 TUI：记录并保持
    // 上一帧；下一次 resize/输入会恢复，或用户干净退出。
    try {
      logError(error);
    } catch {
      /* diagnostics must not escalate */
    }
  }
  private handleStdoutError(error: NodeJS.ErrnoException): void {
    if (this.isUnmounted) return;
    const now = Date.now();
    if (now - this.lastStreamErrorAt < 1000) return;
    this.lastStreamErrorAt = now;
    try {
      logError(error);
    } catch {
      /* diagnostics must not escalate */
    }
  }
  private ignoreStreamError = (): void => {
    // stderr listener placeholder: prevents unhandled 'error' events.
  };
  constructor(private readonly options: Options) {
    this.shutdownInput = claimShutdownInput(
      options.stdin,
      options.stdout,
      () => {
        drainStdin(options.stdin);
        try {
          options.drainStdin?.();
        } catch {
          /* a revoked device must not abort cleanup */
        }
      },
      () => this.unmount(),
    );
    autoBind(this);
    // stdout/stderr 错误监听器在实例生命周期内是永久的：
    // EPIPE 或已关闭的 console 在无监听器时发出 'error' → uncaughtException。
    options.stdout.on('error', this.handleStdoutError);
    if (options.stderr !== options.stdout) {
      options.stderr.on('error', this.ignoreStreamError);
    }
    if (options.stdin.isTTY) {
      // 在拆卸期间保留此监听器：待处理的 libuv TTY 读取可能
      // 仅在原始模式和 React 已释放后才报告 EIO。
      options.stdin.on('error', this.handleStdinError);
    }
    if (this.options.patchConsole) {
      this.restoreConsole = this.patchConsole();
      this.restoreStderr = this.patchStderr();
    }
    this.terminal = {
      stdout: options.stdout,
      stderr: options.stderr,
    };
    this.syncOutputMarkers =
      SYNC_OUTPUT_SUPPORTED ||
      (process.platform === 'win32' &&
        options.stdout.isTTY === true &&
        !process.env.TMUX &&
        !process.env.ZELLIJ &&
        !process.env.SSH_CONNECTION &&
        !process.env.SSH_TTY);
    this.terminalColumns = normalizeTerminalDimension(options.stdout.columns, 80);
    this.terminalRows = normalizeTerminalDimension(options.stdout.rows, 24);
    this.altScreenParkPatch = makeAltScreenParkPatch(this.terminalRows);
    this.stylePool = new StylePool();
    this.charPool = new CharPool();
    this.hyperlinkPool = new HyperlinkPool();
    this.frontFrame = emptyFrame(
      this.terminalRows,
      this.terminalColumns,
      this.stylePool,
      this.charPool,
      this.hyperlinkPool,
    );
    this.backFrame = emptyFrame(
      this.terminalRows,
      this.terminalColumns,
      this.stylePool,
      this.charPool,
      this.hyperlinkPool,
    );
    this.log = new LogUpdate({
      isTTY: (options.stdout.isTTY as boolean | undefined) || false,
      stylePool: this.stylePool,
    });

    // scheduleRender 从 reconciler 的 resetAfterCommit 调用，它
    // 在 React 的布局阶段（ref 附加 + useLayoutEffect）之前运行。任何
    // 在布局 effect 中设置的状态——尤其是来自
    // useDeclaredCursor——如果我们渲染，会落后一次提交
    // 同步执行。延迟到微任务会在布局之后运行 onRender
    // effect 已提交，因此原生光标跟随光标而无
    // 一次按键的延迟。同一事件循环 tick，因此吞吐量不变。
    // 测试环境使用 onImmediateRender（直接 onRender，无节流），因此
    // 现有的同步 lastFrame() 测试不受影响。保留一个
    // 微任务上的 generation：立即渲染可能会取代
    // 在其延迟回调运行前的先行帧。
    const deferredRender = (): void => {
      const generation = ++this.renderGeneration;
      this.pendingRenderGeneration = generation;
      queueMicrotask(() => {
        try {
          if (this.pendingRenderGeneration !== generation || this.renderGeneration !== generation)
            return;
          this.pendingRenderGeneration = null;
          this.onRender();
        } catch (error) {
          // onRender 会自我保护，但也让微任务回调安全：
          // 未捕获的 microtask 错误会到达进程级防护。
          this.handleRenderError(error);
        }
      });
    };
    this.scheduleRender = createLeadingTrailingThrottle(deferredRender, FRAME_INTERVAL_MS);

    // 卸载树后忽略最后一次渲染，以防退出前输出为空
    this.isUnmounted = false;

    // 进程退出时卸载
    this.unsubscribeExit = onExit(this.unmount, {
      alwaysLast: false,
    });
    if (options.stdout.isTTY) {
      options.stdout.on('resize', this.handleResize);
      process.on('SIGCONT', this.handleResume);
      this.startRawModeRecovery();
      this.unsubscribeTTYHandlers = () => {
        options.stdout.off('error', this.handleStdoutError);
        if (options.stderr !== options.stdout) options.stderr.off('error', this.ignoreStreamError);
        options.stdout.off('resize', this.handleResize);
        process.off('SIGCONT', this.handleResume);
        this.stopRawModeRecovery();
      };
    } else {
      this.unsubscribeTTYHandlers = () => {
        options.stdout.off('error', this.handleStdoutError);
        if (options.stderr !== options.stdout) options.stderr.off('error', this.ignoreStreamError);
      };
    }
    this.rootNode = dom.createNode('ink-root');
    this.focusManager = new FocusManager((target, event) =>
      dispatcher.dispatchDiscrete(target, event),
    );
    this.rootNode.focusManager = this.focusManager;
    this.renderer = createRenderer(this.rootNode, this.stylePool);
    this.rootNode.onRender = this.scheduleRender;
    this.rootNode.onImmediateRender = this.renderNow;
    this.rootNode.onComputeLayout = () => {
      // 悬停无兴趣缓存（hit-test.ts）严格按帧划分：每个
      // React 提交可能附加或分离悬停处理函数，因此丢弃缓存
      // 在提交边界。渲染器也会在……顶部失效
      // 每次渲染过程，但那最多晚一帧运行（节流
      // scheduleRender）——在此失效可关闭缺口，使移动
      // 该窗口内的事件会针对新树重新做命中测试。
      invalidateNoInterestRect();
      // 在 React 的 commit 阶段计算布局，使 useLayoutEffect hook
      // 可以访问最新布局数据
      // 防止卸载后访问已释放的 Yoga 节点
      if (this.isUnmounted) {
        return;
      }
      if (this.rootNode.yogaNode) {
        const t0 = performance.now();
        this.rootNode.yogaNode.setWidth(this.terminalColumns);
        this.rootNode.yogaNode.calculateLayout(this.terminalColumns);
        const ms = performance.now() - t0;
        recordYogaMs(ms);
        const c = getYogaCounters();
        this.lastYogaCounters = {
          ms,
          ...c,
        };
      }
    };

    // 但 react-reconciler 0.33.0 源码只接受 10 个参数（没有 transitionCallbacks）
    this.container = reconciler.createContainer(
      this.rootNode,
      ConcurrentRoot,
      null,
      false,
      null,
      'id',
      noop,
      // onUncaughtError
      noop,
      // onCaughtError
      noop,
      // onRecoverableError
      noop, // onDefaultTransitionIndicator
    );
    // #185 进程兜底：嵌套更新溢出可能从任何
    // 定时器派发（不仅是受保护的热点），这会杀死
    // 进程。React 在抛出前重置计数器，因此吸收该
    // 进程范围错误类是安全的——参见 update-overflow-guard.ts。
    installNestedUpdateOverflowProcessGuard();
    if (process.env.NODE_ENV === 'development') {
      reconciler.injectIntoDevTools({
        bundleType: 0,
        // 报告 React DOM 的版本，而非 Ink 的
        // 参见 https://github.com/facebook/react/issues/16666#issuecomment-532639905
        version: '16.13.1',
        rendererPackageName: 'ink',
      });
    }
  }
  private handleResume = () => {
    try {
      this.handleResumeUnsafe();
    } catch (error) {
      this.handleRenderError(error);
    }
  };
  private handleResumeUnsafe = () => {
    if (!this.options.stdout.isTTY) {
      return;
    }

    // 暂停期间外部编辑器拥有 tty（`$VISUAL`/`$EDITOR` 运行
    // 在同一进程组中继承 stdio，其自身的 Ctrl+Z
    // 会挂起整个进程组）。在此重新设置 termios 或重绘会
    // 会破坏编辑器的模式和屏幕，因此在交接期间收到 SIGCONT 是
    // 完全留给子节点。
    if (this.isPaused) {
      return;
    }

    // SIGCONT 可能来自外部停止（kill -STOP、shell `suspend`、
    // SIGTSTP），因为应用不再自行停止：在我们被停止期间
    // shell 占有了 tty 并让它留在其熟模式中。一个任务
    // 预期在继续时恢复自己的 termios——没有这一点，
    // 输入编辑器继续绘制帧，而行规程会回显每个
    // 按键，且在回车前不交付任何内容。
    this.app?.reassertRawMode();

    this.resetCursorIdle();

    // 备用屏幕：SIGCONT 之后内容已陈旧（shell 可能已写入
    // 回到主屏幕、将焦点切走）以及应用使用的 DEC 私有模式
    // 启用状态已被此间拥有 tty 的实体重置。
    if (this.altScreenActive) {
      this.reenterAltScreen();
      return;
    }

    // 主屏幕：从头开始以防覆盖终端内容
    this.frontFrame = emptyFrame(
      this.frontFrame.viewport.height,
      this.frontFrame.viewport.width,
      this.stylePool,
      this.charPool,
      this.hyperlinkPool,
    );
    this.backFrame = emptyFrame(
      this.backFrame.viewport.height,
      this.backFrame.viewport.width,
      this.stylePool,
      this.charPool,
      this.hyperlinkPool,
    );
    this.log.reset();
    // 在外部编辑器期间 shell 接管之后，物理光标位置未知
    // 停止（外部 SIGSTOP / shell `suspend`）。清除 displayCursor，使
    // 下一帧的光标前导不会基于过期的
    // 停放位置。
    this.displayCursor = null;
    this.nativeCursorVisible = null;
  };

  // 不防抖。防抖会打开一个窗口，其中 stdout.columns 是新的
  // 但 this.terminalColumns/Yoga 仍是旧的——在此期间任何 scheduleRender
  // 窗口（spinner、clock）会让 log-update 检测到宽度变化并
  // 清屏，随后防抖触发再次清屏（双重
  // 空白→绘制闪烁）。useVirtualScroll 的高度缩放已经限制了
  // 每次调整大小的开销；同步处理保持尺寸一致。
  /**
   * 待处理的 resize 目标尺寸：同一帧内喷出的多个 resize 事件只保留最后一组。
   * 拖动/最大化会在几十毫秒内连续改变尺寸，逐事件同步重排会把主线程打满
   * （真机表现就是"卡死"）。
   */
  private resizePending: { cols: number; rows: number } | null = null;
  /** 合帧定时器。 */
  private resizeTimer: ReturnType<typeof setTimeout> | null = null;
  /** 重排执行中：onRender 的漂移分支此时不能再走一遍重排。 */
  private resizeInFlight = false;

  /**
   * 读取终端当前真实尺寸。
   *
   * 0 值（或缺失）表示"终端被最小化 / 暂时读不到"——这不是一次尺寸变化，
   * 返回 null 让调用方忽略本次事件；非 0 值只做上限保护，绝不向上抬到比真实
   * 终端更宽的尺寸（否则写入会触发终端自动换行/滚动）。
   * @returns 归一化后的真实尺寸，或 null（本轮忽略）。
   */
  private readLiveSize(): { cols: number; rows: number } | null {
    const rawCols = this.options.stdout.columns ?? 0;
    const rawRows = this.options.stdout.rows ?? 0;
    if (!(rawCols > 0) || !(rawRows > 0)) return null;
    return {
      cols: Math.max(1, Math.min(MAX_TERMINAL_COLUMNS, Math.floor(rawCols))),
      rows: Math.max(1, Math.min(MAX_TERMINAL_ROWS, Math.floor(rawRows))),
    };
  }

  /**
   * resize 事件入口：只记录目标尺寸并安排一次合帧处理，绝不在事件里同步
   * 重排。真正的重排在 {@link applyResize}。
   */
  private handleResize = () => {
    const target = this.readLiveSize();
    if (target === null) {
      // 最小化/驱动报 0：丢弃旧 pending，等恢复后的 resize 事件重新触发。
      this.resizePending = null;
      return;
    }
    this.resizePending = target;
    if (this.resizeTimer !== null) return;
    this.resizeTimer = setTimeout(
      () => {
        this.resizeTimer = null;
        try {
          if (this.isUnmounted || this.isPaused) {
            this.resizePending = null;
            return;
          }
          // 事件到达后终端尺寸可能又被最小化/恢复改写：以触发时刻的真实值为准。
          const live = this.readLiveSize();
          this.resizePending = null;
          if (live === null) return;
          this.applyResize(live.cols, live.rows);
        } catch (error) {
          this.handleRenderError(error);
        }
      },
      Math.max(16, FRAME_INTERVAL_MS),
    );
  };

  /**
   * 按新尺寸重排并重绘。同步执行一次完整的 React 提交，因此全程用
   * `resizeInFlight` 挡住 onRender 的漂移分支，避免
   * "render → commit → onRender → resize → render" 的同步递归（那会把 React
   * 的嵌套更新计数打爆）。
   * @param cols - 归一化后的列数。
   * @param rows - 归一化后的行数。
   */
  private applyResize = (cols: number, rows: number) => {
    if (this.resizeInFlight) {
      // 上一轮重排还没结束：把这次的目标留着，等它的 finally 再排一次。
      this.resizePending = { cols, rows };
      return;
    }
    this.resizeInFlight = true;
    try {
      this.flushResize(cols, rows);
    } catch (error) {
      // 重排期任何异常都不得逃出 setTimeout（那会经 uncaughtException 杀进程）：
      // 记录并安排一次带退避的恢复重绘，保留上一帧。
      this.handleRenderError(error);
    } finally {
      this.resizeInFlight = false;
      const pending = this.resizePending;
      if (pending !== null) {
        this.resizePending = null;
        this.handleResize();
      }
    }
  };

  /** 旧 handleResize 的重排主体（尺寸已钳制、已合帧）。 */
  private flushResize = (cols: number, rows: number) => {
    this.sixelCursorHeal.reset();
    // 重复的 resize 事件通常不会破坏布局和表面。
    // ConPTY 在最大化期间可以用相同网格重建备用缓冲区，
    // 但是：缓存的帧随后会永远隐藏丢失的静态单元格（#891）。
    if (cols === this.terminalColumns && rows === this.terminalRows) {
      // 字体缩放或 DPI 移动可能改变单元格像素而不改变
      // 行/列网格。进行中防护会合并重复事件。
      this.refreshTerminalCellMetrics();
      if (
        (process.platform === 'win32' || !!process.env.WT_SESSION) &&
        this.altScreenActive &&
        this.options.stdout.isTTY &&
        !this.isPaused &&
        !this.isUnmounted &&
        !this.needsSurfaceRepaint
      ) {
        this.needsSurfaceRepaint = true;
        this.scheduleRender();
      }
      return;
    }
    noteFrameCause('resize');
    this.terminalColumns = cols;
    this.terminalRows = rows;
    this.refreshTerminalCellMetrics();
    this.altScreenParkPatch = makeAltScreenParkPatch(this.terminalRows);
    // 重排移动了指针状态跟踪的所有矩形：悬停集合
    // 且多击链引用 resize 前的几何。触发
    // 先处理 leave 处理程序——裸 clear() 会让跨过的行
    // hovered=true React 状态永远卡住（高亮卡死）——然后丢弃
    // 设置，使调整大小后的点击是全新的单击，且悬停重新触发
    // 从头开始。（进行中事件中的坐标被钳制在
    // 针对新尺寸的应用边界。）
    clearHovered(this.hoveredNodes);
    this.app?.resetPointerState();
    // 同样几何整体变化：缓存的悬停无兴趣矩形
    // （hit-test.ts）是针对调整前矩形计算的——丢弃它。
    invalidateNoInterestRect();

    // 使所有按旧尺寸调度的渲染失效：一个
    // 排队的微任务生成或滚动排空定时器否则会
    // 在此次调整大小完成后触发，并绘制为……计算的帧
    // 调整前的布局（混合宽度行、重排偏移写入）。该
    // 下方的重新渲染会在新尺寸下调度新工作。
    this.renderGeneration++;
    this.pendingRenderGeneration = null;
    this.scheduleRender.cancel?.();
    if (this.drainTimer !== null) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }

    // 树中每个缓存的测量值都是基于一个已不
    // 已不存在。这里没有任何东西在 reconciler 意义上是“脏”的——没有
    // props 变化——因此没有显式清扫时，文本节点会继续
    // 用它们为旧终端计算的尺寸应答，而
    // 依赖 flex 仲裁的行会由两次……拼装而成
    // 不同布局。仅设置根节点的宽度无法触达它们：
    // markDirty 从变化的节点向上遍历，而这里的改动是
    // 测量每个节点时依据的约束。
    dom.markTreeDirty(this.rootNode);

    // Alt 屏幕：重置帧缓冲区，使下一次渲染从头重绘
    // 暂存（prevFrameContaminated → 每个单元格都被写入，包裹在
    // BSU/ESU — 旧内容保持可见，直到新帧交换
    // 原子地）。重新断言鼠标跟踪（某些模拟器在……时重置它
    // resize）。不要写入 ENTER_ALT_SCREEN：iTerm2 将 ?1049h 视为
    // 缓冲区清除，即使已在备用屏幕中——那就是空白闪烁。
    // 自愈式重新进入（如果有东西把我们踢出备用屏幕）由
    // handleResume (SIGCONT) 和睡眠唤醒检测器处理；resize 本身
    // 不会退出备用屏幕。不要写入 ERASE_SCREEN：下方的 render()
    // 可能耗时约 80ms；先擦除会让屏幕在整个期间空白。
    if (this.altScreenActive && !this.isPaused && this.options.stdout.isTTY) {
      // 盲目鼠标重新断言 + 1049 探测：conpty 在 resize 时重置模式
      // 也一样，而丢失 1049 意味着后续每一帧都会绘制到
      // 主屏幕（看起来像应用自发退出
      // 全屏）。探测的重入以正向 DECRPM
      // "reset" 应答，因此在健康终端上保持惰性。
      this.probeAltScreenHealth();
      this.resetFramesForAltScreen();
      this.needsEraseBeforePaint = true;
    }

    // 用更新后的 props 重新渲染 React 树，使 context 值发生变化。
    // React 的提交阶段将调用 onComputeLayout() 重新计算 yoga 布局
    // 以新尺寸重新计算，然后调用 onRender() 渲染更新后的帧。
    // 这里不调用 scheduleRender()，因为那会在
    // 布局被更新，导致视口与内容尺寸不匹配。
    if (this.currentNode !== null) {
      // 重排失败（极端尺寸下的测量/布局异常）不该结束进程：记日志、保留上一帧，
      // 下一次 resize 或任何一次提交都会重新走这里。
      try {
        this.render(this.currentNode);
      } catch (error) {
        try {
          logError(error instanceof Error ? error : new Error(String(error)));
        } catch {
          /* 诊断日志失败不得影响恢复 */
        }
        this.needsSurfaceRepaint = true;
        this.scheduleRender();
      }
    }
    // resize/最大化后 ConPTY 可能按旧宽度 reflow 画面：等排版稳定（50ms 内无新
    // resize）再全量重绘一帧，清掉旧宽布局残留（超时由 unmount 清理）。
    if (this.altScreenActive && this.options.stdout.isTTY) {
      if (this.resizeSettleTimer !== null) clearTimeout(this.resizeSettleTimer);
      this.resizeSettleTimer = setTimeout(() => {
        this.resizeSettleTimer = null;
        if (this.isUnmounted || this.isPaused || !this.altScreenActive) return;
        if (this.resizeTimer !== null || this.resizeInFlight || this.resizePending !== null) return;
        // resetFrames 会把 prev 置为空白；diff 跳过空白 prev 下的空单元（未写空格
        // 与空单元编码相同），不先物理擦除就会留下上一帧的旧字符。下一帧在
        // BSU/ESU 内整屏擦除后再重绘（与真实 resize 首次重排同一机制）。
        this.needsEraseBeforePaint = true;
        this.resetFramesForAltScreen();
        this.scheduleRender();
      }, 50);
      this.resizeSettleTimer.unref?.();
    }
  };
  resolveExitPromise: () => void = () => {};
  rejectExitPromise: (reason?: Error) => void = () => {};
  unsubscribeExit: () => void = () => {};

  /**
   * 暂停 Ink 并将终端交给外部 TUI（例如 git 提交编辑器）。
   * 非全屏模式下会进入备用屏幕；全屏模式下我们已在备用屏幕中，因此只做清屏。
   * 完成后调用 `exitAlternateScreen()` 恢复 Ink。
   */
  enterAlternateScreen(): void {
    this.pause();
    this.sixelCursorHeal.reset();
    this.app?.querier.suspend();
    if (this.terminalQueryResumeTimer !== null) {
      clearTimeout(this.terminalQueryResumeTimer);
      this.terminalQueryResumeTimer = null;
    }
    // 子进程占有 stdin 时无法路由回复。释放每个
    // 在 cooked 模式恢复前保持查询；被中断的首次 Kitty
    // 交接后可以再次尝试探测。
    if (!this.kittyGraphicsSupported && !this.sixelGraphicsSupported)
      this.kittyGraphicsProbeStarted = false;
    this.suspendStdin();
    // Kitty 放置独立于终端单元格网格：清除
    // 为外部编辑器清屏不会移除它们。删除每个
    // 渲染器拥有的图像，然后再交出缓冲区，否则
    // 负 z 预览可能透过编辑器的默认……保持可见
    // 背景单元格。deleteAll() 还会忘记 id，使恢复过程
    // 在 resetFramesForAltScreen() 之后上传新数据。
    const deleteImages = this.kittyGraphicsManager.deleteAll() + this.sixelGraphicsManager.clear();
    this.options.stdout.write(
      deleteImages +
        // 先禁用扩展键报告——不理解……的编辑器
        // CSI-u（例如 nano）会为每个 Ctrl-<key> 显示 "Unknown sequence"，如果
        // kitty/modifyOtherKeys 保持活动。exitAlternateScreen 会重新启用。
        // win32-input-mode（原生 Windows）同样不得泄漏到
        // 编辑器 — 它会把每个按键变成 INPUT_RECORD 序列。
        DISABLE_WIN32_INPUT_MODE +
        DISABLE_KITTY_KEYBOARD +
        DISABLE_MODIFY_OTHER_KEYS +
        (this.altScreenMouseTracking ? DISABLE_MOUSE_TRACKING : '') +
        // 禁用鼠标（若已关闭则为空操作）
        (this.altScreenActive ? '' : '\x1b[?1049h') +
        // 进入备用屏（全屏时已在备用屏）
        '\x1b[?1004l' +
        // 禁用焦点报告
        '\x1b[0m' +
        // 重置属性
        '\x1b[?25h' +
        // 显示光标
        this.cursorStyleReset +
        // 归还终端自身的插入符样式（DECSCUSR 0）
        '\x1b[2J' +
        // 清除屏幕
        '\x1b[H', // cursor home
    );
    this.cursorStyleHandedOff = this.cursorStyleReset !== '';
  }

  /**
   * 在外部 TUI 交接之后以完整重绘恢复 Ink。
   * 非全屏模式下这会退出备用屏幕回到主屏幕；
   * 全屏模式下我们重新进入备用屏幕并清屏 + 重绘。
   *
   * 重新进入很重要：终端编辑器（vim、nano、less）会写入
   * smcup/rmcup（?1049h/?1049l），因此即使我们从备用屏幕开始，
   * 编辑器退出时的 rmcup 也会把我们丢回主屏幕。若不
   * 重新进入，下面的 2J 会清掉用户主屏幕的回滚区，
   * 后续渲染落在主屏幕——原生终端滚动
   * 回归，全屏滚动失效。
   */
  exitAlternateScreen(): void {
    // 子进程拥有 tty 且可能自行驱动过 DECSCUSR，因此
    // 我们交给它的样式不再有保证：重新断言终端的
    // 重绘前的默认行为，此处可安全恢复其配置。
    if (this.cursorStyleReset !== '') this.options.stdout.write(this.cursorStyleReset);
    this.cursorStyleHandedOff = false;
    if (this.altScreenActive) {
      // 全屏：首先重新进入备用屏幕——终端编辑器（vim、nano、less）
      // 写入 smcup/rmcup，因此编辑器退出时的 rmcup 将我们切回
      // 主屏幕；不重新进入的话，下方的 2J 会擦掉
      // 用户的主屏幕回滚缓冲区，之后的渲染会落在主屏幕
      // （原生滚动回归，全屏滚动终止）。
      this.options.stdout.write(
        ENTER_ALT_SCREEN +
          '\x1b[2J' +
          // 清除屏幕
          '\x1b[H' +
          // 光标归位
          (this.altScreenMouseTracking ? ENABLE_MOUSE_TRACKING : '') +
          // 当为替代屏幕启用时恢复鼠标跟踪。
          '\x1b[?25l', // hide cursor (Ink manages)
      );
      this.resumeStdin();
      // 吞掉终端恢复后的杂讯（异步 CPR/DECRPM
      // 回复、鼠标片段）：resumeStdin 的排空只覆盖已
      // 缓冲的字节，而游离的 ESC 会清除非空的 prompt
      // （issue #123 现场报告）。
      suppressInputFor(TERMINAL_REPLY_QUARANTINE_MS);
      this.resetFramesForAltScreen();
      this.resume();
    } else {
      // 内联模式：先弹出备用屏幕（若编辑器的 rmcup 已执行则为空操作
      // 它），然后清空+归位主屏幕并从……强制完全重绘
      // 归位 — 与 forceRedraw()/Ctrl+L 相同且经验证的序列。
      // 之前的顺序（2J 在 1049l 之前、普通 repaint()、无污染
      // 标志）擦除了 alt 缓冲区，或让 blit 快速路径复制
      // 从空的 frontFrame 开始：transcript 一直空白，直到
      // 下一条消息，且失步的 log-update 光标重复了
      // 下方帧（issue #123 现场报告）。
      this.options.stdout.write(
        '\x1b[?1049l' +
          // 在操作主屏前退出备用屏
          SGR_RESET +
          ERASE_SCREEN +
          CURSOR_HOME +
          // 从 home 开始的 BCE 安全清除，光标停在左上角以便重绘
          '\x1b[?25l', // hide cursor (Ink manages)
      );
      this.resumeStdin();
      suppressInputFor(TERMINAL_REPLY_QUARANTINE_MS);
      this.repaint();
      if (isJetBrainsIdeTerminal()) this.reanchorViewport();
      // repaint() 的全新空 frontFrame 会让 blit 快速路径
      // 复制空白并 diff 为空——与 forceRedraw() 设置的标志相同。
      this.prevFrameContaminated = true;
      this.resume();
    }
    // 重新启用焦点报告和扩展键报告——终端
    // 编辑器（vim、nano 等）会写入自己的 modifyOtherKeys 级别
    // 条目并在退出时重置它，使我们无法区分
    // 将 ctrl+shift+<letter> 与 ctrl+<letter> 区分开。先弹出后压入保持
    // 保持 Kitty 栈平衡（行为规范的编辑器会恢复我们的条目，因此
    // 没有弹出，我们会在每次编辑器往返时累积深度）。
    this.options.stdout.write(
      '\x1b[?1004h' +
        (supportsWin32InputMode()
          ? ENABLE_WIN32_INPUT_MODE
          : supportsExtendedKeys()
            ? DISABLE_KITTY_KEYBOARD + ENABLE_KITTY_KEYBOARD + ENABLE_MODIFY_OTHER_KEYS
            : ''),
    );
    this.resumeTerminalQueriesAfterHandoff();
  }
  /**
   * 对下一个主屏幕帧执行一次性视口重锚定：原地重绘
   * 可见视口，而不是做 diff。暴露给那些知道
   * 布局翻转刚刚重写了整帧的调用方（Ctrl+O 转录
   * 切换）：普通的基于滚动的 diff 每次展开都会把行推入终端
   * 回滚缓冲区，而折叠时没有任何东西移除它们——快速
   * 切换会使虚拟↔回滚映射漂移，直到写入落错位置。
   * 原地重绘不会向回滚缓冲区添加任何内容。备用屏幕下无操作
   * （每帧已按 CSI H 锚定）。仅设置标志：调用方
   * 自己的状态变更（setExpanded）驱动消费它的渲染——
   * 在此强制额外渲染会再次绘制旧布局，
   * 并在真正的新帧到达前烧掉该标志。
   */
  reanchorViewport() {
    if (this.altScreenActive) return;
    noteFrameCause('reanchor');
    this.log.requestViewportReanchor();
  }
  /** 同步渲染并使较旧的尾部/排空回调失效。 */
  private renderNow(): void {
    noteFrameCause('immediate');
    this.renderGeneration++;
    this.pendingRenderGeneration = null;
    this.scheduleRender.cancel?.();
    if (this.drainTimer !== null) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
    this.onRender();
  }

  /**
   * 以四分之一帧的节奏排空滚动，同时在慢速终端上保持
   * 排队输出有界。React 驱动的更新保留其正常的
   * 节流，因此输入和流式输出不会排在滚动积压之后等待。
   */
  private scheduleDrain(): void {
    if (this.drainTimer !== null) return;
    const stdout = this.options.stdout;
    const backlog =
      typeof (stdout as { writableLength?: number }).writableLength === 'number'
        ? (stdout as { writableLength: number }).writableLength
        : 0;
    if (backlog > PTY_BACKLOG_BYTES) {
      this.drainTimer = setTimeout(() => {
        this.drainTimer = null;
        this.scheduleDrain();
      }, FRAME_INTERVAL_MS >> 2);
      return;
    }
    this.drainTimer = setTimeout(this.renderNow, FRAME_INTERVAL_MS >> 2);
  }

  onRender() {
    if (this.isUnmounted || this.isPaused) {
      return;
    }
    // 最小化/驱动报 0 时无法读取有效尺寸：暂停本帧绘制，保留上一帧画面；
    // 恢复后的 resize 事件会重新触发重排与渲染。columns/rows 为 undefined
    // 表示驱动尚未提供尺寸（沿用缓存尺寸照常绘制，不能误判为最小化）。
    if (this.options.stdout.isTTY) {
      const rawCols = this.options.stdout.columns;
      const rawRows = this.options.stdout.rows;
      if ((rawCols !== undefined && rawCols <= 0) || (rawRows !== undefined && rawRows <= 0))
        return;
    }
    try {
      this.renderFrame();
    } catch (error) {
      this.handleRenderError(error);
    }
  }

  /**
   * 记录渲染/调整大小的失败，保持进程存活，并从干净的帧状态调度一次
   * 限速重试。过去抛出的渲染错误会经由微任务/定时器逃逸并终止进程
   * （关闭终端窗口）。
   */
  private handleRenderError(error: unknown): void {
    const err = error instanceof Error ? error : new Error(String(error));
    const now = Date.now();
    // 对重复的相同失败去重（例如损坏的管道反复发出
    // 每帧相同错误）：最多每秒写入 log/crash.log 一次，以便
    // 失败循环无法刷爆诊断或在文件 I/O 上烧 CPU。
    const signature = `${err.name}: ${err.message}`;
    if (signature !== this.lastRenderErrorMessage || now - this.lastRenderErrorAt >= 1000) {
      this.lastRenderErrorMessage = signature;
      this.lastRenderErrorAt = now;
      try {
        logError(err);
      } catch {
        /* diagnostics must not escalate */
      }
      try {
        appendCrashLog(serializeCrashDetail(err));
      } catch {
        /* diagnostics must not escalate */
      }
    }
    try {
      this.prevFrameContaminated = true;
      this.needsSurfaceRepaint = true;
      if (this.altScreenActive) {
        // resetFramesForAltScreen 会把 needsSurfaceRepaint 清回 false 且把 prev
        // 置为空白：必须同时请求下一帧整屏擦除，否则旧字符会残留在空白格。
        this.needsEraseBeforePaint = true;
        this.resetFramesForAltScreen();
      }
      dom.markTreeDirty(this.rootNode);
    } catch {
      // Recovery is best-effort; the next scheduled frame retries from the
      // last known-good buffers.
    }
    if (this.isUnmounted || this.isPaused) return;
    if (now - this.renderErrorWindowStart > 10_000) {
      this.renderErrorWindowStart = now;
      this.renderErrorRetries = 0;
    }
    if (this.renderErrorRetries >= 5) return; // 在此窗口内停止重试
    this.renderErrorRetries += 1;
    if (this.renderRetryTimer !== null) return;
    const delay = Math.min(5000, 100 * 2 ** (this.renderErrorRetries - 1));
    this.renderRetryTimer = setTimeout(() => {
      this.renderRetryTimer = null;
      if (this.isUnmounted || this.isPaused) return;
      this.scheduleRender();
    }, delay);
    this.renderRetryTimer.unref?.();
  }

  /**
   * 进程级错误接收器的公共恢复入口：记录致命
   * 错误，重置帧状态并安排安全重绘，而不是退出。
   */
  recoverFromError(error: unknown): boolean {
    if (!this.isUnmounted) this.handleRenderError(error);
    return true;
  }

  /** 当前 stdout 尚未写出的字节数（流不支持该属性时按 0 处理）。 */
  private writeBacklog(): number {
    const stdout = this.options.stdout as { writableLength?: number };
    return typeof stdout.writableLength === 'number' ? stdout.writableLength : 0;
  }

  /**
   * 终端写积压超阈值：跳过本帧并等 drain（或 16ms 兜底定时器）后重新调度渲染。
   * 期间的多次 React 提交自动合并为最新一帧，不排队旧树。
   */
  private deferFrameForBacklog(): void {
    this.frameBacklogDeferred = true;
    const wake = (): void => {
      if (this.backlogDrainTimer !== null) {
        clearTimeout(this.backlogDrainTimer);
        this.backlogDrainTimer = null;
      }
      if (this.isUnmounted || this.isPaused) return;
      this.scheduleRender();
    };
    if (!this.backlogDrainHooked) {
      this.backlogDrainHooked = true;
      this.options.stdout.once('drain', () => {
        this.backlogDrainHooked = false;
        wake();
      });
    }
    if (this.backlogDrainTimer === null) {
      this.backlogDrainTimer = setTimeout(wake, FRAME_INTERVAL_MS);
      this.backlogDrainTimer.unref?.();
    }
  }

  private renderFrame(): void {
    if (this.isUnmounted || this.isPaused) {
      return;
    }
    // 慢终端/大帧：写队列积压超过阈值时不渲染新帧（旧帧不排队），等 drain 后
    // 直接渲染最新树；否则流式整屏 diff 会持续堆进 stdout 队列，表现为延迟、
    // 丢帧和撕裂。deferFrameForBacklog 保证最终帧一定会被调度。
    if (this.writeBacklog() > FRAME_BACKLOG_MAX_BYTES) {
      this.deferFrameForBacklog();
      return;
    }
    this.frameBacklogDeferred = false;
    if (this.needsSurfaceRepaint) {
      this.needsSurfaceRepaint = false;
      if (this.altScreenActive) {
        noteFrameCause('resize');
        // 从空差异基线重绘，而不提前擦除或
        // DECSET 1049：两者都不得中断外部编辑器交接。
        // prev 被置空后，diff 会把未写空格与空单元视作相同而跳过；若不先
        // 物理擦除，终端上上一帧的旧字符会残留在新帧的空白格里（同尺寸
        // Windows resize / ConPTY 重建 alt buffer 后表现为整屏旧内容叠加）。
        // needsEraseBeforePaint 让本帧在 BSU/ESU 内先 ERASE_SCREEN 再重绘。
        this.needsEraseBeforePaint = true;
        this.resetFramesForAltScreen();
      }
    }
    if (GEOMETRY_TRACE_ENABLED) beginGeometryFrame(this.renderGeneration);
    // 进入渲染会取消任何待处理的排空 tick——此次渲染将
    // 处理排空（并在需要时于下方重新调度）。防止一个
    // 滚轮事件触发的渲染与 drain 定时器渲染同时触发。
    if (this.drainTimer !== null) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }

    // 在渲染前刷新延迟的交互时间更新，以便调用
    // Date.now() 每帧最多调用一次，而不是每次按键一次。
    // 在渲染前完成，以避免弄脏会触发……的状态
    // 额外的一轮 React 重渲染。
    flushInteractionTime();

    // 尺寸一致性：onComputeLayout 按……布局了树
    // 此.terminalColumns/Rows（handleResize 拥有的缓存值），因此
    // 渲染器和 diff 引擎必须绘制相同尺寸。读取
    // 此处的实时 stdout 尺寸会在 resize 事件尚未
    // 尚未触发（Windows Terminal 在列已……后才发出 'resize'
    // 已变化）：Yoga 按旧宽度布局，而 log-update 换行
    // 并在新宽度下做 diff——行绘制偏移了重排增量。
    // 发生漂移时，走 resize 路径（缓存同步 + markTreeDirty
    // + 重新渲染）并退出：handleResize 调度的渲染会绘制
    // 布局正确的帧。
    // 尺寸漂移：交给合帧入口排队，本帧先放弃。绝不在 onRender 里同步重排——
    // render → commit → onRender → resize → render 会递归，把 React 的嵌套
    // 更新计数打爆（#185），最终由根错误边界重挂甚至结束进程。
    // 读不到尺寸（终端最小化、驱动报 0）时 readLiveSize 返回 null：这不是一次
    // 尺寸变化，照常按缓存尺寸画帧，避免"读不到尺寸就停帧"。
    const live = this.options.stdout.isTTY ? this.readLiveSize() : null;
    if (live !== null && (live.cols !== this.terminalColumns || live.rows !== this.terminalRows)) {
      this.handleResize();
      return;
    }

    const renderStart = performance.now();
    const terminalWidth = this.terminalColumns;
    const terminalRows = this.terminalRows;
    const sixelActive = this.altScreenActive && this.sixelGraphicsSupported;
    this.sixelGraphicsManager.beginFrame(terminalWidth, terminalRows);
    const frame = this.renderer({
      frontFrame: this.frontFrame,
      backFrame: this.backFrame,
      isTTY: this.options.stdout.isTTY,
      terminalWidth,
      terminalRows,
      altScreen: this.altScreenActive,
      terminalImages:
        this.altScreenActive && (this.kittyGraphicsSupported || this.sixelGraphicsSupported),
      imageReady: sixelActive ? this.sixelGraphicsManager.prepare : undefined,
      imageRasterBytes:
        this.altScreenActive && this.kittyGraphicsSupported
          ? this.kittyGraphicsManager.rasterBytes
          : undefined,
      // Sixel 在单元格上绘制栅格：图像自身的单元格随后必须
      // 携带 surface 背景，而不是终端默认空白。
      opaqueImageBacking: sixelActive,
      prevFrameContaminated: this.prevFrameContaminated,
    });
    const rendererMs = performance.now() - renderStart;
    // 本帧是否执行了选区坐标转换（视口
    // resize/follow-shift）。此类帧中被覆盖行的指纹变化
    // 是协调型——内容随高亮一起移动。
    // 未协调的变更意味着静止高亮下的行
    // 被原地替换（流式 transcript 覆盖），并且
    // 选择被标记为过期，因此提交时复制会拒绝（见
    // 覆盖层块下方的 refreshSelectionFingerprint）。
    let selectionCoordinated = false;
    this.maybeProbeKittyGraphics(frame.images ?? []);

    // 视口收缩平移（下方跟随块的配套逻辑）：
    // 围绕 ScrollBox 挂载的装饰（新消息药丸、粘性
    // 提示头部、工作转圈、提示增长）会移动视口
    // 边缘，且没有滚动增量，因此不会触发 followScroll 事件，
    // 下方块永远看不到它。选区端点是屏幕缓冲区
    // 行；若不处理，锚点会搁浅在收缩后的视口下方——
    // pickFollowForSelection 随后拒绝每个跟随事件（锚点
    // 视口之外）且滚轮跟踪会静默失效，使
    // 高亮固定在界面元素行上：选择即复制会抓取界面元素
    // text itself (the "↓ 回到底部" pill leaking into bottom-to-top copies)
    // 而滚动到失效高亮下的行永远不会到达
    // scrolledOff 累加器。从上一……捕获被覆盖的带
    // 帧的屏幕（frontFrame——交换在下方）并重新钳制
    // 端点，先于跟随选择，使被钳制的锚点位于视口内
    // 且本帧的滚轮排空正常转换。
    const viewportResizes = consumeViewportResizes();
    if (viewportResizes.length > 0 && this.selection.anchor) {
      const resize = pickFollowForSelection(
        viewportResizes,
        this.selection.anchor.row,
        this.selection.virtualAnchorCol ?? this.selection.anchor.col,
      );
      // 终端调整大小会以新尺寸重建屏幕；
      // 选择的屏幕缓冲区坐标相对于上一个……已过期
      // 帧的缓冲区，且区域捕获会读到垃圾数据。Chrome 挂载
      // 调整大小（目标场景）从不改变终端尺寸。
      if (
        resize &&
        this.frontFrame.screen.width === terminalWidth &&
        this.frontFrame.screen.height === terminalRows
      ) {
        const hadSelection = hasSelection(this.selection);
        if (resize.kind === 'translate') {
          const cleared = shiftSelectionForViewportTranslation(
            this.selection,
            resize.rowDelta,
            resize.prevTop,
            resize.prevBottom,
            resize.top,
            resize.bottom,
          );
          selectionCoordinated = true;
          if (cleared) for (const cb of this.selectionListeners) cb();
        } else {
          shiftSelectionForViewportResize(
            this.selection,
            this.frontFrame.screen,
            resize.prevTop,
            resize.prevBottom,
            resize.top,
            resize.bottom,
            resize.boxDeltaY ?? 0,
          );
          selectionCoordinated = true;
          // 两端都被覆盖的清除必须通知 React 侧，以便 useHasSelection
          // 重新渲染且页脚复制/退出提示消失——直接
          // 监听器触发（notifySelectionChange 会重入 onRender）。
          if (hadSelection && !hasSelection(this.selection)) {
            for (const cb of this.selectionListeners) cb();
          }
        }
      }
    }

    // 粘性/自动跟随或滚轮 drain 滚动了一个或多个 ScrollBox
    // 本帧。将选区平移相同的增量，使高亮
    // 保持锚定到文本（原生终端行为 —
    // 选择会随内容滚动在屏幕上向上走，最终
    // 顶部裁剪）。frontFrame
    // 仍持有上一帧的屏幕（交换在下方约 500 处），因此
    // captureScrolledRows 读取即将滚出的行
    // 在它们被覆盖之前——文本保持可复制，直到
    // 选区完全滚出。拖拽期间，焦点跟踪鼠标
    // （屏幕局部），因此只有锚点移动——选区向……增长
    // 鼠标，同时锚点向上移动。释放后，两端都是文本
    // 锚定并作为一个块移动。
    const followEvents = consumeFollowScroll();
    const follow = pickFollowForSelection(
      followEvents,
      this.selection.anchor?.row ?? null,
      // 滚动到视口上方的窗格锚点，其列被钳制
      // 归 0；虚拟列是窗格原点列，也是……所
      // 视口归属必须在下一帧使用。
      this.selection.virtualAnchorCol ?? this.selection.anchor?.col,
    );
    // pickFollowForSelection 已检查锚点是否在视口内（那正是
    // "选择位于 scrollbox 内容上" 的保护 — 页脚/提示
    // 静态文本上的选择不匹配任何视口，也不跟随任何内容）。
    // 当多个盒子……时，最内层视口优先能正确归属
    // 本帧滚动（转录区排空，而叠加面板的
    // 框滚动）：面板渲染在上层，因此重叠行的选择
    // 属于面板，而非被覆盖的 transcript。
    if (follow && this.selection.anchor) {
      const { delta, viewportTop, viewportBottom } = follow;
      // 带符号增量：>0 = 内容上移（触底跟随或
      // 滚轮向下 drain）；<0 = 内容下移（滚轮向上 drain，#438）。
      // 捕获窗口是将要滚出视口边缘的行
      // （内容上移时为顶部边缘，下移时为底部边缘），
      // 并且该偏移会在……中将端点重新锚定相同距离
      // 相反方向，以便它们跟踪文本，而不是屏幕。
      const rows = Math.abs(delta);
      const up = delta > 0;
      const firstRow = up ? viewportTop : Math.max(viewportTop, viewportBottom - rows + 1);
      const lastRow = up ? Math.min(viewportBottom, viewportTop + rows - 1) : viewportBottom;
      const side: 'above' | 'below' = up ? 'above' : 'below';
      const shift = up ? -rows : rows;
      // captureScrolledRows 与 shift* 是一对：capture 抓取关于
      // 即将滚出时，shift 会移动选区端点，使相同的行
      // 下一帧不会再次相交。只捕获而不平移会留下
      // 端点原位，因此相同的视口行会在每次
      // 帧，且 scrolledOffAbove 无界增长——getSelectedText
      // 然后每次重新复制都返回不断增长的文本。将捕获保持在
      // 每个偏移分支，使这种配对不会被新增的防护破坏。
      if (this.selection.isDragging) {
        if (hasSelection(this.selection)) {
          captureScrolledRows(
            this.selection,
            this.frontFrame.screen,
            firstRow,
            lastRow,
            side,
            follow.screenRowOffset,
            -shift,
          );
          // 记录视口边界，供 finishSelection 的延迟
          // 提交时检查：进行中的拖动永不结束（滚轮
          // 不得终止手势），因此完全滚动的拖动
          // 离屏端在它结束时才被丢弃，而不是在运行时。
          this.selection.dragBounds = { top: viewportTop, bottom: viewportBottom };
        }
        // 活动拖动将其焦点保持在鼠标处（屏幕局部）；只有
        // 文本锚点跟随滚动，因此选区向……增长
        // 保持指针，而不是向内坍缩。allowClear=false：该
        // 幽灵防护在释放时通过 dragBounds 运行。
        shiftSelection(
          this.selection,
          shift,
          viewportTop,
          viewportBottom,
          this.frontFrame.screen.width,
          false,
          false,
        );
        selectionCoordinated = true;
      } else if (
        // 保留 flag-3 保护：起始于……的选择
        // scrollbox 并结束于静态 chrome（页脚/composer）时不得
        // 会被滚轮传送到 scrollbox 中。文本锚定的
        // 滚出屏幕的端点有虚拟行，并且
        // 不同：它属于此视口并继续跟随。
        !this.selection.focus ||
        (this.selection.focus.row >= viewportTop && this.selection.focus.row <= viewportBottom) ||
        this.selection.virtualFocusRow !== undefined
      ) {
        if (hasSelection(this.selection)) {
          captureScrolledRows(
            this.selection,
            this.frontFrame.screen,
            firstRow,
            lastRow,
            side,
            follow.screenRowOffset,
          );
        }
        // 已释放的选择在两端都是文本锚定的。保持它
        // 穿过屏幕外范围（allowClear=false）：用户可以
        // 滚回并仍复制已捕获的行。
        shiftSelection(
          this.selection,
          shift,
          viewportTop,
          viewportBottom,
          this.frontFrame.screen.width,
          false,
        );
        selectionCoordinated = true;
      }
    }

    // 在滚动/视口平移之后解析面板几何：旧的 row
    // 编号否则可能在本帧指向宽度不同的 diff 行。
    const hadPaneSelection = hasSelection(this.selection);
    selectionCoordinated =
      refreshSelectionPane(this.selection, frame.screen, this.frontFrame.screen) ||
      selectionCoordinated;
    if (hadPaneSelection && !hasSelection(this.selection)) {
      for (const cb of this.selectionListeners) callWithUpdateOverflowGuard('selection.notify', cb);
    }

    // 选区叠加层：直接在屏幕缓冲区中反转单元格样式，
    // 以便差异将选择作为普通单元格变更拾取，并
    // LogUpdate 保持为纯差异引擎。
    //
    // 全屏损坏（PR #20120）是……的正确性最后防线
    // 兄弟 resize 渗漏：当 flexbox 兄弟节点在帧间 resize 时
    // （加载动画出现 → 底部增长 → 滚动框收缩），该
    // cached-clear + clip-and-cull + setCellAt 损坏并集可能漏掉
    // 边界处的过渡单元格。但这只在布局
    // 真正发生位移——didLayoutShift() 正是跟踪这一点（任何节点的
    // 缓存的 yoga 位置/尺寸与当前不同，或某个子节点已
    // 已移除）。稳态帧（spinner 旋转、时钟 tick、文本
    // 流入固定高度盒子）不会移动布局，因此正常的损坏
    // 边界正确，且 diffEach 只比较损坏区域。
    //
    // 选区也需要完整损伤：覆盖层通过 setCellStyleId 写入
    // 不跟踪损坏，而上一帧的覆盖层单元格需要被
    // 在选区移动/清除时比较。prevFrameContaminated 覆盖
    // 选择清除后的帧的情况。
    let selActive = false;
    let hlActive = false;
    if (this.altScreenActive) {
      selActive = hasSelection(this.selection);
      if (selActive) {
        applySelectionOverlay(frame.screen, this.selection, this.stylePool, frame.images);
      }
      // 提交一致性保护：对高亮下的行进行哈希，在
      // 复制实际会读取的帧。自……以来不协调的变化
      // 上一帧会锁存 selection.stale；copySelectionNoClear
      // 随后会拒绝，而不是发送当前占据该……的任意文本
      // 高亮坐标。在 frame.screen 上运行（渲染后、交换前）
      // 使用本帧协调的选择坐标。
      refreshSelectionFingerprint(this.selection, frame.screen, selectionCoordinated);
      // 扫描高亮：对所有可见匹配项使用反显（less/vim 风格）。
      // 位置高亮（下方）会将 CURRENT（黄色）叠加在上层。
      hlActive = applySearchHighlight(frame.screen, this.searchHighlightQuery, this.stylePool);
      // 基于位置的 CURRENT：在 positions[currentIdx] +
      // rowOffset。无需扫描——位置来自之前的扫描，当
      // 消息首次挂载时。消息相对 + rowOffset = 屏幕。
      if (this.searchPositions) {
        const sp = this.searchPositions;
        const posApplied = applyPositionedHighlight(
          frame.screen,
          this.stylePool,
          sp.positions,
          sp.rowOffset,
          sp.currentIdx,
        );
        hlActive = hlActive || posApplied;
      }
    }

    // 全损坏兜底：同时适用于备用屏幕和主屏幕。
    // 布局偏移（spinner 出现、状态行改变大小）可能留下过期的
    // 逐节点损坏跟踪遗漏的兄弟边界单元格。
    // 选区/高亮覆盖层通过 setCellStyleId 写入，它不会
    // 跟踪损坏。prevFrameContaminated 覆盖清理帧。
    if (didLayoutShift() || selActive || hlActive || this.prevFrameContaminated) {
      frame.screen.damage = {
        x: 0,
        y: 0,
        width: frame.screen.width,
        height: frame.screen.height,
      };
    }

    // 备用屏幕：在每次 diff 前将物理光标锚定到 (0,0)。
    // log-update 中所有光标移动都相对于 prev.cursor；如果 tmux
    // （或任何模拟器）带外扰动物理光标（状态
    // 状态栏刷新、窗格重绘、Cmd+K 清屏），相对移动会漂移并
    // 内容每帧向上爬 1 行。CSI H 重置物理光标；
    // 传入 prev.cursor=(0,0) 会让 diff 从同一点开始计算。
    // 针对任何外部光标操作的自愈。主屏幕
    // 无法做到——cursor.y 跟踪 CSI H 无法到达的回滚行。
    // CSI H 写入延迟到 diff 计算完成之后，以便
    // 可对空 diff 跳过它（无写入 → 未使用物理光标）。
    let prevFrame = this.frontFrame;
    const sixelFrame = sixelActive
      ? this.sixelGraphicsManager.reconcile(frame.screen, prevFrame.screen, frame.images)
      : { erase: '', baseline: prevFrame.screen };
    if (sixelFrame.baseline !== prevFrame.screen)
      prevFrame = { ...prevFrame, screen: sixelFrame.baseline };
    if (this.altScreenActive) {
      prevFrame = {
        ...prevFrame,
        cursor: ALT_SCREEN_ANCHOR_CURSOR,
      };
    }
    const tDiff = performance.now();
    const diff = this.log.render(
      prevFrame,
      frame,
      this.altScreenActive,
      // DECSTBM 需要 BSU/ESU 原子性——没有它，外部终端
      // 渲染已滚动但尚未重绘的中间状态。
      // tmux 是主要情况（以其自身时序重新发出 DECSTBM 并
      // 未实现 DEC 2026，因此 SYNC_OUTPUT_SUPPORTED 为 false）。
      // JediTerm 在 isDecstbmSafe() 中被单独排除：它的 DECSTBM
      // 实现偏离 xterm 并搞乱滚动内容。
      isDecstbmSafe() &&
        !(sixelActive && (this.sixelGraphicsManager.hasImage || sixelFrame.erase !== '')),
    );
    const diffMs = performance.now() - tDiff;
    // 交换缓冲区
    this.backFrame = this.frontFrame;
    this.frontFrame = frame;

    // 定期重置字符/超链接池以防止无限增长
    // 在长会话期间。5 分钟足够低频，使 O(cells)
    // 迁移成本可忽略。复用 renderStart 以避免额外时钟调用。
    if (renderStart - this.lastPoolResetTime > 5 * 60 * 1000) {
      this.resetPools();
      this.lastPoolResetTime = renderStart;
    }
    const flickers: FrameEvent['flickers'] = [];
    for (const patch of diff) {
      if (patch.type === 'clearTerminal') {
        flickers.push({
          desiredHeight: frame.screen.height,
          availableHeight: frame.viewport.height,
          reason: patch.reason,
        });
        if (isDebugRepaintsEnabled() && patch.debug) {
          const chain = dom.findOwnerChainAtRow(this.rootNode, patch.debug.triggerY);
          logForDebugging(
            `[REPAINT] full reset | ${patch.reason} | row ${patch.debug.triggerY}\n` +
              `  prev: "${patch.debug.prevLine}"\n` +
              `  next: "${patch.debug.nextLine}"\n` +
              `  culprit: ${chain.length ? chain.join(' < ') : '(no owner chain captured)'}`,
            {
              level: 'warn',
            },
          );
        }
      }
    }
    const tOptimize = performance.now();
    if (flickers.length > 0 || this.needsEraseBeforePaint) {
      this.kittyGraphicsManager.invalidateAll();
      this.sixelGraphicsManager.invalidateAll();
    }
    const optimized = optimize(diff);
    const optimizeMs = performance.now() - tOptimize;
    const graphicsOutput =
      this.altScreenActive && this.kittyGraphicsSupported
        ? this.kittyGraphicsManager.reconcile(frame.images ?? [])
        : sixelActive
          ? this.sixelGraphicsManager.paint(optimized)
          : '';
    const hasDiff = optimized.length > 0 || graphicsOutput !== '' || sixelFrame.erase !== '';
    if (this.altScreenActive && hasDiff) {
      // 前置 CSI H 将物理光标锚定到 (0,0)，以便
      // log-update 的相对移动从已知位置计算（自愈
      // 抵御带外光标漂移，参见 ALT_SCREEN_ANCHOR_CURSOR
      // 见上方注释）。追加 CSI row;1 H 将光标停驻在底部
      // 行（prompt 输入所在处）——没有它，光标最终会
      // 上次 diff 写入落到的任意位置（每帧不同的行），
      // 使 iTerm2 的光标引导线在追赶光标时闪烁。
      // BSU/ESU 保护内容原子性，但 iTerm2 的参考线独立跟踪光标
      // 位置。停驻在底部（而非 0,0）可让参考线保持
      // 用户注意力所在之处。
      //
      // resize 后也前置 ERASE_SCREEN。diff 只写入
      // 已变化；new=blank 且 prev-buffer=blank 的单元格会被跳过
      // ——但物理终端那里仍有陈旧内容（较短的
      // 新宽度下的行会让旧宽度的文本尾部保持可见）。ERASE 在
      // BSU/ESU 是原子的：旧内容保持可见直到整个
      // 擦除+绘制落地，然后一次性交换。写入 ERASE_SCREEN
      // 在 handleResize 中同步执行会让屏幕空白约 80ms
      // render() 接收的。
      if (this.needsEraseBeforePaint) {
        this.needsEraseBeforePaint = false;
        optimized.unshift(ERASE_THEN_HOME_PATCH);
      } else {
        optimized.unshift(CURSOR_HOME_PATCH);
      }
      if (sixelFrame.erase !== '') optimized.unshift({ type: 'stdout', content: sixelFrame.erase });
      if (graphicsOutput !== '') {
        optimized.push({ type: 'stdout', content: graphicsOutput });
        const expected = this.sixelGraphicsManager.cursorAfterPaint;
        if (
          sixelActive &&
          this.sixelCursorCheckSupported &&
          expected !== undefined &&
          this.measuredImageCellSize !== undefined &&
          this.app !== null &&
          !this.terminalQueriesSuspended &&
          process.env.MOSS_TUI_SIXEL_CURSOR_HEAL !== '0'
        ) {
          const request = this.sixelCursorHeal.prepare(this.app.querier, expected);
          if (request !== '') optimized.push({ type: 'stdout', content: request });
        }
      }
      optimized.push(this.altScreenParkPatch);
    }

    // 原生光标定位：将终端光标停驻在声明的
    // 位置，使 IME 预编辑文本内联渲染，并让屏幕阅读器 /
    // 放大镜可以跟随输入。nodeCache 保存绝对的屏幕
    // 矩形由 renderNodeToOutput 本帧填充（包括 scrollTop
    // 平移）——如果声明的节点没有渲染（过期声明
    // 重新挂载后，或滚出视图），它不会在缓存中
    // 且不发出移动。
    const decl = this.cursorDeclaration;
    const rect = decl !== null ? nodeCache.get(decl.node) : undefined;
    // 让声明的目标保持在相同的全帧坐标系中，与
    // frame.cursor 和 displayCursor。主屏光标移动是相对的：
    // 仅从 target 中减去回滚高度会让物理
    // 光标在每个停驻/前导周期爬升该高度，因此后续流式
    // diff 会覆盖思考、工具和助手行。终端会将
    // 整帧相对移动落到其视口/回滚位置本身。
    const declaredTarget =
      decl !== null && rect !== undefined
        ? {
            x: rect.x + decl.relativeX,
            y: rect.y + decl.relativeY,
          }
        : null;
    // 主屏幕坐标包含回滚缓冲区和末尾光标
    // 行。不要暴露被裁剪或滚出视图的光标。
    const viewportTop = this.altScreenActive ? 0 : Math.max(0, frame.cursor.y - terminalRows + 1);
    // 全屏文本拖动临时拥有原生光标。将……留给
    // 保持编辑器声明不变，使释放、取消和恢复都返回
    // 到其最新光标，而无需另一次 React 提交。
    const selectionFocus =
      this.altScreenActive && this.selection.isDragging
        ? getSelectionCursor(frame.screen, this.selection)
        : null;
    const selectionTarget =
      selectionFocus !== null
        ? {
            x: Math.min(Math.max(selectionFocus.col, 0), terminalWidth - 1),
            y: Math.min(Math.max(selectionFocus.row, 0), terminalRows - 1),
          }
        : null;
    const target =
      selectionTarget ??
      (declaredTarget !== null &&
      decl !== null &&
      rect !== undefined &&
      decl.relativeX >= 0 &&
      decl.relativeX < rect.width &&
      decl.relativeY >= 0 &&
      decl.relativeY < rect.height &&
      declaredTarget.x >= 0 &&
      declaredTarget.x < terminalWidth &&
      declaredTarget.y >= viewportTop &&
      declaredTarget.y < viewportTop + terminalRows
        ? declaredTarget
        : null);
    const parked = this.displayCursor;
    // 诊断：每帧解析出的停放目标（仅 MOSS_TUI_DEBUG）。
    // ConPTY 的回读会丢失末尾光标移动，因此 pty 探测无法
    // 观察停驻位置——此追踪是……所在位置的事实依据
    // 原生光标被要求去的位置。
    logForDebugging(
      `park target=${target !== null ? target.x + ',' + target.y : 'null'} decl=${decl !== null} rect=${rect !== undefined} moved=${target !== null && (parked === null || parked.x !== target.x || parked.y !== target.y)}`,
    );

    // 保留空 diff 零写入快速路径：跳过所有光标写入
    // 当没有渲染任何内容且停驻目标未变化时。
    const targetMoved =
      target !== null && (parked === null || parked.x !== target.x || parked.y !== target.y);
    const accessibility = isEnvTruthy(process.env.MOSS_TUI_ACCESSIBILITY);
    const idleCaret =
      this.options.stdout.isTTY &&
      !accessibility &&
      target !== null &&
      selectionTarget === null &&
      decl?.visible === true &&
      decl.hideOnIdle === true;
    if (idleCaret && decl !== null) {
      if (targetMoved || this.cursorIdleNode !== decl.node) {
        this.resetCursorIdle();
        this.cursorIdleNode = decl.node;
        this.cursorIdleTimer = setTimeout(() => {
          this.cursorIdleTimer = null;
          if (this.isUnmounted || this.isPaused) return;
          this.cursorIdleHidden = true;
          this.renderNow();
        }, CURSOR_IDLE_HIDE_MS);
        this.cursorIdleTimer.unref?.();
      }
    } else {
      this.resetCursorIdle();
    }
    if (hasDiff || targetMoved || (target === null && parked !== null)) {
      // 主屏幕前导：log-update 的相对移动假设
      // 物理光标位于 prevFrame.cursor。如果上一帧将其停放
      // 在别处，则在差异运行前移回。替代屏幕的 CSI H
      // 已重置到 (0,0)，因此无需前导。
      if (parked !== null && !this.altScreenActive && hasDiff) {
        const pdx = prevFrame.cursor.x - parked.x;
        const pdy = prevFrame.cursor.y - parked.y;
        if (pdx !== 0 || pdy !== 0) {
          optimized.unshift({
            type: 'stdout',
            content: cursorMove(pdx, pdy),
          });
        }
      }
      if (target !== null) {
        if (this.altScreenActive) {
          // 绝对 CUP（从 1 开始索引）；下一帧的 CSI H 无论如何都会重置。
          // 在 altScreenParkPatch 之后发出，使声明的位置胜出。
          const row = Math.min(Math.max(target.y + 1, 1), terminalRows);
          const col = Math.min(Math.max(target.x + 1, 1), terminalWidth);
          optimized.push({
            type: 'stdout',
            content: cursorPosition(row, col),
          });
        } else {
          // diff（或前导）之后，光标位于 frame.cursor。如果没有
          // diff 且之前停放，它仍在旧的停放位置
          // （log-update 未写入任何内容）。否则它在 frame.cursor。
          const from =
            !hasDiff && parked !== null
              ? parked
              : {
                  x: frame.cursor.x,
                  y: frame.cursor.y,
                };
          const dx = target.x - from.x;
          const dy = target.y - from.y;
          if (dx !== 0 || dy !== 0) {
            optimized.push({
              type: 'stdout',
              content: cursorMove(dx, dy),
            });
          }
        }
        this.displayCursor = target;
      } else {
        // 声明已清除（输入失焦、卸载）。恢复物理光标
        // 到 frame.cursor，然后才忘记停放位置——否则
        // displayCursor=null 会谎报光标位置，而下一
        // 帧的前导部分（或 log-update 的相对移动）从
        // 错误位置。上面的前导处理 hasDiff；这处理
        // !hasDiff（例如模糊不改变……的无障碍模式
        // renderedValue，因为 invert 是恒等操作）。
        if (parked !== null && !this.altScreenActive && !hasDiff) {
          const rdx = frame.cursor.x - parked.x;
          const rdy = frame.cursor.y - parked.y;
          if (rdx !== 0 || rdy !== 0) {
            optimized.push({
              type: 'stdout',
              content: cursorMove(rdx, rdy),
            });
          }
        }
        this.displayCursor = null;
      }
    }
    if (this.options.stdout.isTTY) {
      const visible =
        accessibility ||
        (target !== null &&
          (selectionTarget !== null ||
            (decl?.visible === true && (!idleCaret || !this.cursorIdleHidden))));
      // 在重绘或将焦点交给不可编辑锚点之前隐藏。
      // 纯光标移动保持可见，以便终端光标动画能够运行
      // 持续进行，包括在无同步输出的终端上。
      if (this.nativeCursorVisible !== false && (hasDiff || !visible)) {
        optimized.unshift({ type: 'cursorHide' });
        this.nativeCursorVisible = false;
      }
      if (visible && this.nativeCursorVisible !== true) {
        optimized.push({ type: 'cursorShow' });
        this.nativeCursorVisible = true;
      }
    }
    const tWrite = performance.now();
    const backlogBeforeWrite = this.writeBacklog();
    try {
      writeDiffToTerminal(
        this.terminal,
        optimized,
        this.altScreenActive && !this.syncOutputMarkers,
        takeTerminalFlushWaiters(this.options.stdout),
      );
    } catch (error) {
      // 写入失败（控制台关闭、EPIPE）不得中止该帧的
      // 簿记或终止进程；记录日志并让下一帧重试。
      try {
        logError(error);
      } catch {
        /* diagnostics must not escalate */
      }
    }
    const writeMs = performance.now() - tWrite;
    const writeBacklogAfter = this.writeBacklog();
    // 上一帧尚未写完（或本帧后仍有大量积压）说明终端消费不过来：本帧可能只
    // 渲染了一半/被终端 reflow 打乱，下一帧必须整屏擦除重绘才能把物理屏上
    // 的半帧旧字形清掉（只重算模型不够：模型空白处不会产生 diff）。
    const writeStalled = backlogBeforeWrite > 0 || writeBacklogAfter > FRAME_BACKLOG_MAX_BYTES;
    if (writeStalled) {
      this.prevFrameContaminated = true;
      if (this.altScreenActive) {
        this.needsEraseBeforePaint = true;
        this.resetFramesForAltScreen();
      }
      this.scheduleDrain();
    }
    // 一帧已到达终端。持有加宽挂载的组件
    // 窗口，直到其内容实际刷新（MessageList 的绘制
    // 展开保持）以该 tick 为键——commit 可能在……之前被取代
    // 其帧刷新，因此仅 "mounted" 绝不能解锁收紧。
    noteTerminalFlush();

    // 更新下一帧的 blit 安全性。刚刚渲染的帧
    // 成为 frontFrame（= 下一帧的 prevScreen）。如果我们应用了
    // 选区覆盖层，该缓冲区有反色单元格。selActive/hlActive
    // 仅在备用屏中为 true；在主屏中这是 false→false。
    // poisonNextFrame：一个绝对覆盖层本帧缩小/移动了，其
    // 腾空的单元格被 blit 了过期内容——下一帧必须在不……的情况下渲染
    // prevScreen 以从树中重新推导它们。
    this.prevFrameContaminated =
      selActive ||
      hlActive ||
      frame.poisonNextFrame === true ||
      writeStalled ||
      this.frameBacklogDeferred;

    // 一个 ScrollBox 还有待排空的 pendingScrollDelta——调度下一个
    // 通过 scheduleDrain 处理帧（节奏 + pty 背压门控，见该处）。
    // 绝不能在此调用 this.scheduleRender()：我们正处于尾沿
    // 节流调用时，timerId 为 undefined，lodash 的 debounce 看到
    // timeSinceLastCall >= wait（上次调用在本窗口开始时）
    // → leadingEdge 立即触发 → 两次渲染相隔约 0.1ms → 卡顿。
    // 如果滚轮事件或立即渲染先到达，renderNow 会取消
    // 此定时器 —— 不会重复。
    if (frame.scrollDrainPending || frame.poisonNextFrame === true) {
      noteFrameCause(frame.scrollDrainPending ? 'scroll-drain' : 'overlay-shrink');
      this.scheduleDrain();
    }
    const yogaMs = getLastYogaMs();
    const commitMs = getLastCommitMs();
    const yc = this.lastYogaCounters;
    // 重置，以便仅排空的帧（无 React commit）不会重复陈旧值。
    resetProfileCounters();
    this.lastYogaCounters = {
      ms: 0,
      visited: 0,
      measured: 0,
      cacheHits: 0,
      live: 0,
    };
    endGeometryFrame(performance.now() - renderStart);
    this.options.onFrame?.({
      durationMs: performance.now() - renderStart,
      phases: {
        renderer: rendererMs,
        diff: diffMs,
        optimize: optimizeMs,
        write: writeMs,
        patches: diff.length,
        yoga: yogaMs,
        commit: commitMs,
        yogaVisited: yc.visited,
        yogaMeasured: yc.measured,
        yogaCacheHits: yc.cacheHits,
        yogaLive: yc.live,
      },
      flickers,
    });
  }
  private resetCursorIdle(): void {
    if (this.cursorIdleTimer !== null) clearTimeout(this.cursorIdleTimer);
    this.cursorIdleTimer = null;
    this.cursorIdleNode = null;
    this.cursorIdleHidden = false;
  }
  private reassertOwnedRawMode = (): void => {
    if (!this.options.stdout.isTTY || this.isUnmounted || this.isPaused) return;
    try {
      this.app?.reassertRawMode();
    } catch {
      /* revoked TTY; retry only while owned */
    }
  };
  private startRawModeRecovery(): void {
    if (
      !this.options.stdout.isTTY ||
      this.isUnmounted ||
      this.isPaused ||
      this.rawModeRecoveryTimer !== undefined
    )
      return;
    // 熟模式可以抑制可读性直到 Enter。独立恢复
    // 输入，而不定期重写 DEC 模式或视口。
    this.rawModeRecoveryTimer = setInterval(this.reassertOwnedRawMode, 5000);
    this.rawModeRecoveryTimer.unref();
  }
  private stopRawModeRecovery(): void {
    clearInterval(this.rawModeRecoveryTimer);
    this.rawModeRecoveryTimer = undefined;
  }
  pause(): void {
    // 暂停前刷新挂起的 React 更新并渲染。
    reconciler.flushSyncFromReconciler();
    this.renderNow();
    this.isPaused = true;
    this.stopRawModeRecovery();
    this.resetCursorIdle();
    this.notifyTerminalImagesChange();
  }
  resume(): void {
    this.isPaused = false;
    this.startRawModeRecovery();
    this.nativeCursorVisible = null;
    this.notifyTerminalImagesChange();
    this.renderNow();
    if (
      this.terminalCellMetricsRefreshPending &&
      !this.terminalCellMetricsInFlight &&
      !this.terminalQueriesSuspended
    ) {
      this.terminalCellMetricsRefreshPending = false;
      this.refreshTerminalCellMetrics();
    }
  }

  /**
   * 重置帧缓冲区，使下一次渲染从头写入整个屏幕。
   * 当终端内容被外部进程（例如 tmux、shell、全屏 TUI）破坏时，
   * 在 resume() 之前调用此方法。
   */
  repaint(): void {
    this.frontFrame = emptyFrame(
      this.frontFrame.viewport.height,
      this.frontFrame.viewport.width,
      this.stylePool,
      this.charPool,
      this.hyperlinkPool,
    );
    this.backFrame = emptyFrame(
      this.backFrame.viewport.height,
      this.backFrame.viewport.width,
      this.stylePool,
      this.charPool,
      this.hyperlinkPool,
    );
    this.log.reset();
    // 外部终端损坏后物理光标位置未知。
    // 清除 displayCursor，使光标前导不发出过期的
    // 从上次停放位置开始的相对移动。
    this.displayCursor = null;
    this.nativeCursorVisible = null;
  }

  /**
   * 清空物理终端并强制完整重绘。
   *
   * 传统的 readline ctrl+l——清除可见屏幕并
   * 重绘当前内容。也是终端被外部清空
   * （macOS Cmd+K）且 Ink 的差异引擎认为未变化单元格
   * 无需重绘时的恢复路径。回滚缓冲区保留。
   */
  forceRedraw(): void {
    if (!this.options.stdout.isTTY || this.isUnmounted || this.isPaused) return;
    // 先重置 SGR——ERASE_SCREEN 会以当前背景填充
    // （BCE）；ctrl+l 正是用户在……时会用的恢复手段
    // 屏幕已被破坏（例如撕裂的……后卡住带颜色的 SGR
    // 帧），因此清除操作不得重绘残骸颜色。
    this.options.stdout.write(HIDE_CURSOR + SGR_RESET + ERASE_SCREEN + CURSOR_HOME);
    if (this.altScreenActive) {
      this.resetFramesForAltScreen();
    } else {
      this.repaint();
      // 清屏掌管视口；普通的 JediTerm 追加重绘
      // 只拥有帧，绝不能从空状态推断此恢复。
      if (isJetBrainsIdeTerminal()) this.reanchorViewport();
      // repaint() 会将 frontFrame 重置为 0×0。没有此标志，下一个
      // 帧的 blit 优化会从该空屏幕复制，而
      // 差异看不到内容。onRender 在帧结束时重置该标志。
      this.prevFrameContaminated = true;
    }
    dom.clearTextPaintCache(this.rootNode);
    this.renderNow();
  }

  /**
   * 建立一个真正全新的终端页面：清空可见屏幕
   * 和原生回滚缓冲区，重置帧对应关系，然后重绘当前
   * React 树。这有意比 Ctrl+L/forceRedraw() 更强，
   * 后者会保留历史；仅在破坏性 UI 边界使用它，例如
   * `/new`，因为在新会话上方显示之前的对话会
   * 造成误导。
   */
  clearScrollbackAndRedraw(): void {
    if (!this.options.stdout.isTTY || this.isUnmounted || this.isPaused) return;
    // 将 3J 放在同步输出之外。Windows Terminal 可能重新定位
    // 当擦除缓冲区命令在 BSU/ESU 内执行时的视口。
    this.options.stdout.write(
      HIDE_CURSOR + SGR_RESET + ERASE_SCROLLBACK + ERASE_SCREEN + CURSOR_HOME,
    );
    if (this.altScreenActive) {
      this.resetFramesForAltScreen();
    } else {
      this.repaint();
      if (isJetBrainsIdeTerminal()) this.reanchorViewport();
      this.prevFrameContaminated = true;
    }
    this.renderNow();
  }

  /**
   * 将上一帧标记为对 blit *和*物理屏幕均不可信：下一次渲染会从树重新推导
   * 每个单元格，并在 alt-screen 中先擦除终端（位于 BSU/ESU 内，一个原子帧）。
   *
   * 为何物理擦除重要：diff 只比较 prev 模型与 next 模型，因此一旦某帧在
   * 两个模型均为空白的终端位置留下杂散像素（写入偏了一列、终端重排，
   * 或物理网格有模型不拥有的列），之后任何 diff 都不会清除它们，
   * 残影将永久存在。将帧缓冲区重置为空白，使下一帧变成完整重写；
   * ERASE_SCREEN 在重写落地前擦除这些搁浅单元格（以及任何孤立列），
   * 使屏幕始终收敛回模型。在卸载高叠加层或对话记录行/滚动在视口下
   * 变化时，从 useLayoutEffect 清理中调用。
   */
  invalidatePrevFrame(): void {
    this.prevFrameContaminated = true;
    if (this.isUnmounted || this.isPaused) return;
    if (this.altScreenActive) {
      this.needsEraseBeforePaint = true;
      this.resetFramesForAltScreen();
    }
  }

  /**
   * 由 <AlternateScreen> 组件在挂载/卸载时调用。
   * 控制渲染器中的 cursor.y 钳制，并在 SIGCONT/resize/unmount
   * 处理程序中门控感知备用屏幕的行为。第一个备用屏幕帧
   * 从空白重绘；退出时恢复保存的主帧，以进行与物理
   * 屏幕匹配的差异，重绘作为尺寸调整回退。
   */
  setAltScreenActive(active: boolean, mouseTracking = false): void {
    if (this.altScreenActive === active) return;
    if (!active) this.sixelCursorHeal.reset();
    const resetOldPointerContext = (): void => {
      // 在丢弃集合前触发 leave 处理器——仅 clear 会使
      // hovered=true 的旧行。resetPointerState 也会为……发出 dragend
      // 在其几何消失前的已捕获拖动。
      clearHovered(this.hoveredNodes);
      this.app?.resetPointerState();
      invalidateNoInterestRect();
    };
    // 离开时必须在派发门控仍激活时结算 dragend；
    // 先翻转 altScreenActive 会悄悄丢弃清理事件。
    if (!active) {
      resetOldPointerContext();
      const deleteImages =
        this.kittyGraphicsManager.deleteAll() + this.sixelGraphicsManager.clear();
      if (deleteImages !== '' && this.shutdownInput.ownsInput())
        this.options.stdout.write(deleteImages);
    }
    this.altScreenActive = active;
    this.nativeCursorVisible = null;
    this.notifyTerminalImagesChange();
    this.altScreenMouseTracking = active && mouseTracking;
    // 进入时没有旧的备用屏幕拖动可通知，但主屏幕
    // 门控翻转后悬停/点击几何仍需清除。
    if (active) resetOldPointerContext();
    if (active) {
      this.mainScreenFrameState = {
        frontFrame: this.frontFrame,
        displayCursor: this.displayCursor,
        columns: this.terminalColumns,
        rows: this.terminalRows,
      };
      this.resetFramesForAltScreen();
      // Alt-screen 重新激活是安全边界：组件刚刚
      // 已重新挂载，因此不可能有进行中的手势。排空任何延迟的
      // 在备用屏幕未激活期间确认的重入。
      this.drainAltScreenReentry();
    } else {
      const saved = this.mainScreenFrameState;
      this.mainScreenFrameState = null;
      if (saved && saved.columns === this.terminalColumns && saved.rows === this.terminalRows) {
        this.frontFrame = saved.frontFrame;
        this.displayCursor = saved.displayCursor;
        this.log.reset();
        // 主 React 子树可能在备用屏幕挂载期间发生了变化
        // 已挂载。一次性禁用 blitting，但保留恢复的帧作为
        // 与终端物理内容匹配的 diff 基线。
        this.prevFrameContaminated = true;
      } else {
        // 调整大小会重排终端保存的主缓冲区，因此旧帧
        // 不再是可信的物理基线。
        this.repaint();
      }
    }
  }
  get isAltScreenActive(): boolean {
    return this.altScreenActive;
  }
  /**
   * "此宿主可接收 SGR 鼠标报告"的只读事实来源：
   * 仅当 <AlternateScreen mouseTracking> 生效时为 true。App 在每次
   * processInput 时将其注入 KeyParseState.mouseReportingActive
   * （ADR-0007 D2）；解析器只读取它。公开以便
   * instances.get() 调用方访问，与上方的 selection 字段一致。
   */
  get isAltScreenMouseTracking(): boolean {
    return this.altScreenMouseTracking;
  }

  /**
   * 在间隔（stdin 静默 >5s）后重新断言终端模式。
   * 可捕获 tmux detach→attach、ssh 重连以及笔记本
   * 睡眠/唤醒——这些都不会发送 SIGCONT。终端可能在重连时重置 DEC
   * 私有模式；此方法会恢复它们。
   *
   * 始终重新断言扩展按键报告和鼠标追踪。鼠标
   * 追踪是幂等的（DEC 私有模式重复设置是空操作）。Kitty 键盘协议
   * 则不是——CSI >1u 是栈压入，所以我们先弹出以保持深度平衡（按规范，
   * 空栈弹出是空操作，因此终端重置后这仍会恢复深度 0→1）。若不
   * 先弹出，每个 >5s 的空闲间隔都会增加一个栈条目，而退出或挂起时
   * 单次弹出无法清空它们——shell 会停留在 CSI u 模式，
   * Ctrl+C/Ctrl+D 会作为转义序列泄漏。alt-screen
   * 重入（ERASE_SCREEN + 帧重置）不是幂等的——它会清空
   * 屏幕——因此通过 includeAltScreen 选择启用。stdin 间隔调用方在
   * 普通 >5s 空闲 + 按键时触发，不得擦除。独立的
   * raw-mode 定时器只恢复 termios，不重新进入 alt。tmux attach / ssh
   * 重连通常会发送 resize，这已通过 handleResize 覆盖 alt-screen。
   */
  reassertTerminalModes = (includeAltScreen = false): void => {
    if (!this.options.stdout.isTTY) return;
    // 关闭锁存：dispose 窗口期间的 idle-gap 触发必须
    // 不重新声明鼠标
    // 在退出清理将其禁用后重新跟踪（issue #522）。
    if (this.isUnmounted) return;
    // 编辑器交接期间不要触碰终端——重新启用 kitty
    // 在此启用键盘会撤销 enterAlternateScreen 的禁用，nano 就会
    // 重新开始看到 CSI-u 序列。
    if (this.isPaused) return;
    this.reassertOwnedRawMode();
    // 扩展键——如果已启用则重新声明（App.tsx 在……时启用这些
    // 在原始模式入口对白名单终端进行；终端重置会清除它们）。
    // 先弹出再压入可将 Kitty 栈深度保持在 1，而不是累积
    // 每次调用时。win32-input-mode 是普通的 DEC 私有模式（无栈），
    // 因此仅重新设置即可。
    if (supportsWin32InputMode()) {
      this.options.stdout.write(ENABLE_WIN32_INPUT_MODE);
    } else if (supportsExtendedKeys()) {
      this.options.stdout.write(
        DISABLE_KITTY_KEYBOARD + ENABLE_KITTY_KEYBOARD + ENABLE_MODIFY_OTHER_KEYS,
      );
    }
    if (!this.altScreenActive) {
      // 主屏幕自愈：备用屏幕用 CSI H 重新锚定光标
      // 每一帧，但内联 diff 是纯相对的——第三方
      // 空闲间隙期间的 tty 写入（MCP 子进程的 stderr，issue
      // #17）会使后续每次写入偏移 N 行，且没有任何机制检测
      // 事后处理它（参见 requestViewportReanchor）。相同的
      // 间隙后按键信号重新断言 DEC 模式是自然的
      // 时机来盲目重新同步：从物理……重绘视口
      // 光标位置。未发生漂移时是幂等的——用户看到
      // 无变化，在 >5s 空闲间隔后每次 O(viewport) 字节。
      this.log.requestViewportReanchor();
      this.renderNow();
      return;
    }
    // 鼠标跟踪 + alt-screen 健康——探测会重新声明鼠标
    // 盲目地（幂等），并且仅在终端应答……时重新进入备用屏幕
    // 带“1049 reset”的 DECRPM。
    this.probeAltScreenHealth();
    // 排空任何延迟重入：>5s 的 stdin 间隔是安全边界（没有
    // 按钮可能被按住——终端本应已发送移动事件），并且
    // 恢复正是已确认的 1049 丢失应当愈合的时刻。
    this.drainAltScreenReentry();
    // 重新进入备用屏幕——具有破坏性（ERASE_SCREEN）。仅适用于
    // 有强烈信号表明终端确实丢弃了模式 1049。
    if (includeAltScreen) {
      this.reenterAltScreen();
    }
  };

  /**
   * 释放 React effect，同时将终端模式清理留给 finishExit。
   * 抑制 Ink.writeRaw 以及后续的 unmount() 调用，使 AlternateScreen 清理
   * 无法关闭交接缓冲区或覆盖恢复提示。App 的直接
   * SHOW_CURSOR 写入仍会在 React 清理期间执行。旧进程可能
   * 等待更新器或替换进程，因此其 UI 计时器必须在
   * Channel 生命周期结束前停止。
   */
  detachForShutdown(): void | Promise<void> {
    if (this.isUnmounted) return this.shutdownCleanup;
    this.sixelCursorHeal.dispose();
    this.isDetachedForShutdown = true;
    this.isUnmounted = true;
    this.resetCursorIdle();
    this.terminalImageListeners.clear();
    // 取消任何待处理的节流渲染，使其不会在……之间触发
    // cleanupTerminalModes() 和 process.exit() 并写入主屏幕。
    this.scheduleRender.cancel?.();
    if (this.drainTimer !== null) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
    if (this.backlogDrainTimer !== null) {
      clearTimeout(this.backlogDrainTimer);
      this.backlogDrainTimer = null;
    }
    if (this.resizeSettleTimer !== null) {
      clearTimeout(this.resizeSettleTimer);
      this.resizeSettleTimer = null;
    }
    if (this.terminalQueryResumeTimer !== null) {
      clearTimeout(this.terminalQueryResumeTimer);
      this.terminalQueryResumeTimer = null;
    }
    // 在终端模式清理之前删除 Kitty placements。此写入使用
    // 渲染器自身的有序流，与本次关闭的其余部分一致
    // 路径，并使 unmount 的同步清理安全幂等。
    const deleteImages =
      this.kittyGraphicsManager.deleteAll() + this.sixelGraphicsManager.dispose();
    if (deleteImages !== '' && this.options.stdout.isTTY && this.shutdownInput.ownsInput()) {
      this.options.stdout.write(deleteImages);
    }
    this.app?.detachForShutdown();
    // 关闭绕过正常卸载路径，因此也在此释放进程和
    // stdout 监听器。否则到达的 SIGCONT 或 resize
    // 当更新器运行时，可能重新进入备用屏幕或渲染
    // 在终端清理完成后通过此分离实例。
    this.unsubscribeTTYHandlers?.();
    this.unsubscribeExit();
    // unmount() 在上面因 isUnmounted 提前返回，因此其 instances.delete
    // 永不运行——已分离的实例会留在 map 中，后续
    // instances.get(stdout) 查找（Chat 的 reanchorViewport 管道）可能
    // 分发已死亡的渲染器。也在此处移除映射。
    if (instances.get(this.options.stdout) === this) instances.delete(this.options.stdout);
    // `detachForShutdown()` 故意让后续 `unmount()` 调用成为
    // 空操作，因此在此释放进程级输出补丁，而不是依赖
    // 在 unmount() 时执行。关闭延续可能运行更新器
    // （或报告其失败）在此点之后；保持 stderr 被拦截
    // 会静默地将这些消息路由到调试日志而非
    // 终端。
    if (typeof this.restoreConsole === 'function') {
      this.restoreConsole();
    }
    this.restoreStderr?.();
    // 在 React 清理之前恢复 stdin。必须使用 this.options.stdin——而不是
    // process.stdin——因为 getStdinOverride() 可能打开了 /dev/tty
    // 当 stdin 为管道时。
    const stdin = this.options.stdin as NodeJS.ReadStream & {
      isRaw?: boolean;
      setRawMode?: (m: boolean) => void;
    };
    this.drainStdin();
    if (this.shutdownInput.ownsInput() && stdin.isTTY && stdin.isRaw && stdin.setRawMode) {
      try {
        stdin.setRawMode(false);
      } catch {
        // The TTY may have been revoked (for example after an SSH
        // disconnect). Shutdown must continue even if raw-mode restoration
        // is no longer possible.
      }
    }
    // 仅取消渲染器工作会留下组件计时器和异步
    // 在后端切换交接期间保持延续存活。finishExit
    // 会等待此清理完成后才能撤销 Channel 句柄。
    const cleanup = () => {
      reconciler.flushPassiveEffects();
      this.rootNode.yogaNode?.free();
      this.rootNode.yogaNode = undefined;
    };
    reconciler.updateContainerSync(null, this.container, null, noop);
    const insideCommit = reconciler.flushSyncWork();
    if (insideCommit) {
      // 渲染错误退出可能在 React 的 commit 内部到达。只刷新/释放
      // 在该 commit 让出之后；React 禁止在其内部进行 passive flush。
      this.shutdownCleanup = new Promise<void>((resolve) => setImmediate(resolve)).then(() => {
        reconciler.flushSyncWork();
        cleanup();
      });
      return this.shutdownCleanup;
    }
    cleanup();
  }

  /**
   * 在将终端交给继承它的子进程（/update 重启）之前完全分离 stdin。
   * 在 `detachForShutdown()` 释放渲染器的 stdin 所有权后，移除任何剩余的读取器
   * 并暂停流。滞留等待子进程的父进程不得在控制台上保持 libuv 读取挂起并
   * 与子进程争抢每次按键：重启后的 TUI 会看到输入丢失或完全被吞（issues #284/#307）。
   * 移除监听器并暂停泵，使子进程成为唯一读取者。
   */
  detachStdinForHandoff(): void {
    if (!this.shutdownInput.ownsInput()) return;
    const stdin = this.options.stdin as NodeJS.ReadStream;
    try {
      this.drainStdin();
    } catch {
      // A destroyed stream must not block the handoff.
    }
    try {
      detachHandoffStdin(stdin);
    } catch {
      // A revoked or closed stream must not block shutdown.
    }
  }

  /** @see drainStdin */
  drainStdin(): void {
    this.shutdownInput.drain();
  }

  /**
   * 终端侧模式重置后的自愈。Windows conpty 在 DPI 变化、窗口在显示器间
   * 移动以及渲染器重启时会丢弃 DEC 私有模式——用户看到应用“退出全屏”
   * 且鼠标失效，而 altScreenActive 仍声称我们处于 alt。两层机制：
   *
   * 1. 盲目、幂等的鼠标追踪重新断言（覆盖模式重置，无需往返；约 30 字节）。
   * 2. 对模式 1049 的 DECRQM 探测。重入（破坏性：ERASE）仅在得到
   *    肯定的 "reset" 应答时发生，因此 iTerm2 的
   *    “已在 alt 时进入会清屏”怪癖永远不会在健康屏幕上触发，
   *    而忽略 DECRQM 的终端保持无动作。
   *
   * 从每次交互派发（click/hover/wheel/key）以及焦点/resize/stdin 间隔
   * 触发器中调用。250ms 节流使往返在活跃使用期间保持有界——
   * 丢失的 1049 会在丢失后的第一次交互时自愈，而不必等待焦点事件
   * 或 >5s 空闲间隔（鼠标移动会让 lastStdinTime 保持新鲜，因此
   * 间隔路径在活跃使用期间从不触发——这正是让应用一直损坏到
   * 用户放弃的模式）。
   */
  private lastHealthProbeAt = 0;
  /**
   * 鼠标按键按住期间（已见按下，尚未释放/重置）为 true。
   * 由 App 通过 setPointerGestureActive 设置。健康探测在手势进行中时不得写入：
   * 拖动中途盲目重新断言 ENABLE_MOUSE_TRACKING 会在某些模拟器
   * （WezTerm、xterm.js 家族）上重置按键跟踪，静默杀死手势的运动流，
   * 且拖动中途解析的 DECRQM “1049 reset” 回复会擦除用户指针下的屏幕。
   */
  private pointerGestureActive = false;
  /**
   * 协议候选锁存：SGR 鼠标前缀正在传输中（解析器保持
   * 或分词器未完成缓冲区）。App 会在任何完整事件
   * （鼠标或按键）、普通文本、粘贴/响应边界或 1 秒保持
   * 截止时清除它。与 pointerGestureActive 不同：拆分的滚轮报告
   * 会解析为 ParsedKey（没有物理按钮），而过期的候选
   * 不得让探测永久阻塞。
   */
  private protocolCandidateActive = false;
  /**
   * 当 DECRPM 回复确认 "1049 reset" 且手势已锁存时设置。
   * 重入（ENTER_ALT_SCREEN + ERASE_SCREEN + 鼠标
   * 重新声明）在拖拽中途具有破坏性——它会擦除用户
   * 指针下的屏幕并重置按钮跟踪——因此推迟到
   * 手势结束，由 setPointerGestureActive(false) 处理。
   */
  private pendingAltScreenReentry = false;
  /**
   * 当 probeAltScreenHealth 被活动手势阻塞时设置。
   * 探测会在释放尾部（drainAltScreenReentry）以
   * 原调用方的 skipMouseReassert 语义重试。
   */
  private pendingProbeRequest: { skipMouseReassert?: boolean } | undefined = undefined;
  setPointerGestureActive = (active: boolean): void => {
    this.pointerGestureActive = active;
    // 不要在此排空 pendingAltScreenReentry：手势锁存在
    // 释放处理的开始，但破坏性重入必须等到
    // 完整的释放/点击/拖拽尾部完成（dispatchClick 读取
    // frontFrame 以执行 cellIsBlank / getHyperlinkAt——reenterAltScreen 会重置
    // 那些帧同步地）。App 在……后调用 drainAltScreenReentry()
    // 改为释放尾部。
  };
  setProtocolCandidateActive = (active: boolean): void => {
    this.protocolCandidateActive = active;
  };
  /**
   * 执行延迟的备用屏幕重入（若在手势锁存期间已确认）。
   * 由 App 在释放尾部完成后调用。仅当重入实际
   * 运行时才清除待处理标志——手势期间的暂停或
   * 备用屏幕退出会让恢复信号保持存活，留待下一个安全边界
   * （恢复、聚焦或稍后的释放）。
   */
  drainAltScreenReentry = (): void => {
    if (!this.pendingAltScreenReentry) return;
    if (this.isUnmounted || this.isPaused || !this.altScreenActive) return;
    // 双重锁存：物理按钮被按住时绝不重入，或当
    // 协议候选（拆分 SGR 前缀）正在进行中。破坏性的
    // 重入（1049h + 2J + mouse DECSET）会在……下擦除屏幕
    // 用户指针并在拖拽中途重置按钮跟踪，或破坏
    // 半解析的报告。
    if (this.pointerGestureActive || this.protocolCandidateActive) return;
    this.pendingAltScreenReentry = false;
    this.reenterAltScreen();
  };
  /**
   * 重试被活动手势阻塞的健康探测。由
   * App 在释放尾部完成后调用，并保留原始调用方的
   * skipMouseReassert 语义。仅当探测实际写入后
   * 才清除请求——节流命中会使其保持待处理，并在
   * 250ms 窗口过期后安排重试。
   */
  drainPendingProbe = (): void => {
    const req = this.pendingProbeRequest;
    if (!req) return;
    // 双重锁存：物理按钮按住期间或
    // 协议候选进行中时绝不探测——探测的 DECSET/DECRQM 写入
    // 会破坏流。
    if (this.pointerGestureActive || this.protocolCandidateActive) return;
    const now = Date.now();
    const throttleLeft = 250 - (now - this.lastHealthProbeAt);
    if (throttleLeft > 0) {
      // 仍在节流窗口内：保持请求待处理，并
      // 将重试安排在窗口关闭时。定时器是
      // 尽力而为 — 之后的排空（聚焦、释放、恢复）可能触发
      // 先；probeAltScreenHealth 内部的防护会使重复
      // 无害。
      setTimeout(() => this.drainPendingProbe(), throttleLeft);
      return;
    }
    this.pendingProbeRequest = undefined;
    this.probeAltScreenHealth(req);
  };
  /**
   * 释放尾部的合并排空：先重新进入（破坏性），
   * 再重试被阻塞的探测（可能发现新的 1049 丢失并
   * 安排下一次重新进入）。
   */
  drainReleaseTail = (): void => {
    this.drainAltScreenReentry();
    this.drainPendingProbe();
  };
  probeAltScreenHealth = (options?: { skipMouseReassert?: boolean }): void => {
    // 关闭锁存：在 detachForShutdown 之后的 dispose 窗口期间
    // （最多到 5s 回退退出）杂散输入、焦点、resize 或待处理的
    // 否则 DECRPM 回复会在……之后重新写入 ENABLE_MOUSE_TRACKING
    // 退出清理的 DISABLE_MOUSE_TRACKING——鼠标报告残留
    // shell 随后会将其回显为 SGR 垃圾（issue #522）。isUnmounted 被设置
    // 在写入任何清理序列之前由 detachForShutdown() 完成。
    if (this.isUnmounted) return;
    // 双重锁存：物理按钮按住期间或
    // 协议候选（被拆分的 SGR 前缀）正在进行。物理锁存
    // 覆盖按下→释放；候选锁存覆盖……之间的窗口
    // 报告的首字节与其完成之间——DECSET 重新断言
    // 那里会在解析中途破坏流。
    if (this.pointerGestureActive || this.protocolCandidateActive) {
      this.pendingProbeRequest = { ...options };
      return;
    }
    const now = Date.now();
    if (now - this.lastHealthProbeAt < 250) return;
    this.lastHealthProbeAt = now;
    if (!this.options.stdout.isTTY || this.isPaused || !this.altScreenActive) return;
    // 鼠标驱动的调用方传入 skipMouseReassert：触发……的事件
    // 探测已证明跟踪存活，因此盲目的 DECSET
    // 在手势附近重新声明纯属风险——下方只有 1049 查询是
    // 值得发送（conpty 可能丢失 1049 而鼠标跟踪仍保留；
    // 没有鼠标路径探测，纯鼠标用户永远无法恢复，因为
    // 鼠标输入会让 lastStdinTime 保持新鲜，并饿死 >5s 间隙路径）。
    if (this.altScreenMouseTracking && !options?.skipMouseReassert) {
      this.options.stdout.write(ENABLE_MOUSE_TRACKING);
    }
    const querier = this.app?.querier;
    if (querier === undefined) return;
    // macOS Terminal.app 将 `CSI ? 1049 $ p` 末尾的 `p` 打印为
    // 字面文本，而不是忽略不支持的查询，泄漏
    // 每次探测时光标处的可见字符。盲
    // 上面的鼠标跟踪重申仍在那里运行——只是往返
    // 被跳过，这没有代价：Terminal.app 从未响应它。
    if (!supportsDecrqmProbe()) return;
    void Promise.all([querier.send(decrqm(1049)), querier.flush()])
      .then(([reply]) => {
        if (this.isUnmounted || this.isPaused || this.terminalQueriesSuspended) return;
        // DECRPM 状态：1/3 = 已设置，2/4 = 已重置，0/未定义 = 未知。
        // 仅在明确重置时自愈 — 未应答的探测不得
        // 触发破坏性重入。
        if (reply === undefined || (reply.status !== 2 && reply.status !== 4)) return;
        // 回复异步解析：focus/keyboard/resize 发出了
        // 查询，但此后鼠标按下可能已锁存手势（或
        // 协议候选可能进行中）。现在重入会擦除
        // 用户指针下的屏幕并重置按钮跟踪
        // 拖动中途 —— 改为推迟到手势结束。
        if (this.pointerGestureActive || this.protocolCandidateActive) {
          this.pendingAltScreenReentry = true;
          return;
        }
        // 对外部环境也做同样的重新检查：探测在 alt-screen
        // 激活时运行，但期间可能发生了退出或编辑器切换。
        if (this.isUnmounted || this.isPaused || !this.altScreenActive) return;
        this.reenterAltScreen();
      })
      .catch(() => {
        /* probe is best-effort; the next trigger retries */
      });
  };

  /** 重新聚焦 = conpty 侧模式重置后第一个可观察到的时刻。 */
  handleTerminalFocusProbe = (focused: boolean): void => {
    if (focused) {
      this.reassertOwnedRawMode();
      this.probeAltScreenHealth();
      // 重新聚焦是安全边界：操作系统已投递焦点事件，因此没有
      // 按钮可能被按住（按住按钮会产生移动或
      // 先释放）。排空在……期间确认的任何延迟重入
      // 窗口未聚焦。
      this.drainAltScreenReentry();
    }
  };

  private notifyTerminalImagesChange(): void {
    // AlternateScreen 在插入 effect 中更改模式。通知 React
    // 在该提交之后，此时调度订阅者更新是安全的。
    queueMicrotask(() => {
      try {
        for (const listener of this.terminalImageListeners) listener();
      } catch (error) {
        this.handleRenderError(error);
      }
    });
  }

  /** 在图片有需求时探测，早于惰性消费者需要解码来源。 */
  private maybeProbeKittyGraphics(placements: readonly TerminalImagePlacement[]): void {
    if (
      (placements.length === 0 && this.terminalImageRequests === 0) ||
      this.isUnmounted ||
      this.kittyGraphicsProbeStarted ||
      this.options.terminalImages === false ||
      !this.altScreenActive ||
      this.isPaused ||
      this.terminalQueriesSuspended ||
      !this.options.stdout.isTTY ||
      process.env.STY !== undefined ||
      isEnvTruthy(process.env.MOSS_TUI_ACCESSIBILITY) ||
      isEnvTruthy(process.env.MOSS_TUI_DISABLE_TERMINAL_IMAGES)
    ) {
      return;
    }
    const inTmux = process.env.TMUX !== undefined;
    const override = process.env.MOSS_TUI_IMAGE_PROTOCOL;
    if ((inTmux && override !== 'sixel') || override === 'none') return;
    const querier = this.app?.querier;
    if (querier === undefined) return;
    this.kittyGraphicsProbeStarted = true;
    const queryId = 31;
    const columns = this.terminalColumns;
    const rows = this.terminalRows;
    void Promise.all([
      inTmux ? undefined : querier.send(kittyGraphics(queryId)),
      this.sendImageQuery(querier, terminalCellSizePixels()),
      this.sendImageQuery(querier, terminalWindowSizePixels()),
      inTmux ? undefined : querier.send(xtversion()),
      inTmux ? undefined : querier.flush({ attributes: true }),
    ])
      .then(async ([reply, cellPixels, windowPixels, identity, attributes]) => {
        if (this.isUnmounted || this.isPaused || this.terminalQueriesSuspended) {
          return;
        }
        const protocol = selectTerminalImageProtocol(reply?.status, attributes?.params, override);
        if (protocol === 'none') return;
        if (protocol === 'sixel') {
          const [mode] = await Promise.all([
            this.sendImageQuery(querier, decrqm(80)),
            inTmux ? undefined : querier.flush(),
          ]);
          if (this.isUnmounted || this.isPaused || this.terminalQueriesSuspended) return;
          // 永久设置的显示模式无法在 CUP 处放置预览。
          if (mode?.status === 3) return;
          this.sixelGraphicsManager.setDisplayMode(mode?.status === 1);
          // 将预期的光标语义限制为 Windows Terminal/ConPTY，
          // 已确认可控的 sixel 显示模式和测量过的单元格。
          this.sixelCursorCheckSupported =
            !inTmux &&
            (!!process.env.WT_SESSION || /Windows ?Terminal|ConPTY/iu.test(identity?.name ?? '')) &&
            (mode?.status === 1 || mode?.status === 2);
        }
        // Ghostty 1.3.1 在解压有效 RGBA 上传时可能段错误。
        // 在图片上线之前在此批次中解析身份（SSH 下也一样）。
        const terminalName =
          identity?.name ||
          process.env.TERM_PROGRAM ||
          (process.env.TERM === 'xterm-ghostty' ? 'ghostty' : '');
        this.kittyGraphicsManager.setCompression(!/^ghostty\b/iu.test(terminalName));
        this.kittyGraphicsSupported = protocol === 'kitty';
        this.sixelGraphicsSupported = protocol === 'sixel';
        this.notifyTerminalImagesChange();
        if (columns === this.terminalColumns && rows === this.terminalRows) {
          this.measuredImageCellSize = resolveTerminalCellSize(
            cellPixels,
            windowPixels,
            columns,
            rows,
          );
          this.kittyGraphicsManager.setCellSize(
            this.measuredImageCellSize ?? DEFAULT_TERMINAL_CELL_SIZE,
          );
          this.sixelGraphicsManager.setCellSize(
            this.measuredImageCellSize ?? DEFAULT_TERMINAL_CELL_SIZE,
          );
        } else {
          // 能力结果仍然有效，但其几何快照
          // 不是。在此哨兵之后启动一个新的指标批次。
          this.refreshTerminalCellMetrics();
        }
        if (!this.altScreenActive) return;
        // 前一帧绘制了文本回退单元格。强制进行一次完整
        // 绘制，使图像节点在此之前用空白底替换那些单元格
        // 它们的图形放置已上传。
        dom.markTreeDirty(this.rootNode);
        this.prevFrameContaminated = true;
        this.scheduleRender();
      })
      .catch(() => {
        /* Capability detection is best-effort; fallback remains visible. */
      });
  }

  private sendImageQuery<T extends TerminalResponse>(
    querier: TerminalQuerier,
    query: TerminalQuery<T>,
  ): Promise<T | undefined> {
    if (process.env.TMUX === undefined) return querier.send(query);
    // tmux 可能省略通常结束批次的 DA1 回复。收集任何
    // 窗格几何或显示模式回复，而不无限等待。
    const pending = querier.prepare(query, 500);
    this.options.stdout.write(pending.request);
    return pending.response;
  }

  /** 尺寸变化后刷新图片像素几何，合并连续的尺寸变化。 */
  private refreshTerminalCellMetrics(): void {
    if (
      (!this.kittyGraphicsSupported && !this.sixelGraphicsSupported) ||
      this.isUnmounted ||
      !this.options.stdout.isTTY
    ) {
      return;
    }
    if (this.isPaused || this.terminalQueriesSuspended) {
      this.terminalCellMetricsRefreshPending = true;
      return;
    }
    const querier = this.app?.querier;
    if (querier === undefined) return;
    if (this.terminalCellMetricsInFlight) {
      this.terminalCellMetricsRefreshPending = true;
      return;
    }

    this.terminalCellMetricsInFlight = true;
    this.terminalCellMetricsRefreshPending = false;
    const columns = this.terminalColumns;
    const rows = this.terminalRows;
    void Promise.all([
      this.sendImageQuery(querier, terminalCellSizePixels()),
      this.sendImageQuery(querier, terminalWindowSizePixels()),
      process.env.TMUX === undefined ? querier.flush() : undefined,
    ])
      .then(([cellPixels, windowPixels]) => {
        if (this.isUnmounted) return;
        if (this.isPaused || this.terminalQueriesSuspended) {
          this.terminalCellMetricsRefreshPending = true;
          return;
        }
        if (columns !== this.terminalColumns || rows !== this.terminalRows) {
          this.terminalCellMetricsRefreshPending = true;
          return;
        }
        const cellSize = resolveTerminalCellSize(cellPixels, windowPixels, columns, rows);
        if (cellSize === undefined) return;
        if (
          this.measuredImageCellSize?.width !== cellSize.width ||
          this.measuredImageCellSize?.height !== cellSize.height
        ) {
          this.measuredImageCellSize = cellSize;
          this.notifyTerminalImagesChange();
        }
        const changed = this.kittyGraphicsManager.setCellSize(cellSize);
        const sixelChanged = this.sixelGraphicsManager.setCellSize(cellSize);
        if ((changed || sixelChanged) && this.altScreenActive) {
          dom.markTreeDirty(this.rootNode);
          this.scheduleRender();
        }
      })
      .catch(() => {
        /* Pixel geometry is best-effort; retain the last known value. */
      })
      .finally(() => {
        this.terminalCellMetricsInFlight = false;
        if (
          this.terminalCellMetricsRefreshPending &&
          !this.isPaused &&
          !this.terminalQueriesSuspended
        ) {
          this.terminalCellMetricsRefreshPending = false;
          this.refreshTerminalCellMetrics();
        }
      });
  }

  /** 仅在迟到的交接回复被隔离后才重新开放终端查询。 */
  private resumeTerminalQueriesAfterHandoff(): void {
    if (this.terminalQueryResumeTimer !== null) {
      clearTimeout(this.terminalQueryResumeTimer);
    }
    this.terminalQueryResumeTimer = setTimeout(() => {
      this.terminalQueryResumeTimer = null;
      if (this.isUnmounted) return;
      this.app?.querier.resume();
      this.notifyTerminalImagesChange();
      this.app?.scheduleXtversionProbe();
      if (this.terminalCellMetricsRefreshPending && !this.terminalCellMetricsInFlight) {
        this.terminalCellMetricsRefreshPending = false;
        this.refreshTerminalCellMetrics();
      } else if (!this.kittyGraphicsSupported && !this.sixelGraphicsSupported) {
        this.scheduleRender();
      }
    }, TERMINAL_REPLY_QUARANTINE_MS);
  }

  private get terminalQueriesSuspended(): boolean {
    return this.app?.querier.isSuspended ?? false;
  }

  /**
   * 重新进入备用屏幕、清屏、归位、重新启用鼠标跟踪，并重置
   * 帧缓冲区，使下一次渲染从头重绘。用于自愈
   * SIGCONT、尺寸调整和 stdin 间隙/事件循环停滞（休眠/唤醒）——
   * 这些情况都可能让终端停留在主屏幕模式，而 altScreenActive
   * 仍为 true。如果已处于备用屏幕，ENTER_ALT_SCREEN 在终端侧是无操作。
   */
  private reenterAltScreen(): void {
    // 与 probeAltScreenHealth 相同的关闭锁存：解析……的 DECRPM 回复
    // 在 detachForShutdown 之后（或与卸载竞争的 SIGCONT）不得重新进入
    // alt 屏幕或在退出清理之后重新启用鼠标跟踪
    // （issue #522）。
    if (this.isUnmounted) return;
    this.options.stdout.write(
      HIDE_CURSOR +
        ENTER_ALT_SCREEN +
        ERASE_SCREEN +
        CURSOR_HOME +
        blankScreenSequence(this.terminalColumns, this.terminalRows) +
        (this.altScreenMouseTracking ? ENABLE_MOUSE_TRACKING : ''),
    );
    this.resetFramesForAltScreen();
  }

  /**
   * 用全尺寸空白屏幕（rows×cols 的空单元格，而非 0×0）初始化 prev/back 帧。
   * 在备用屏幕模式下，next.screen.height 始终是
   * terminalRows；若 prev.screen.height 为 0（emptyFrame 的默认值），
   * log-update 会看到 heightDelta > 0（'growing'）并调用 renderFrameSlice，
   * 其逐行末尾的 CR+LF 在最后一行会滚动备用屏幕，
   * 使虚拟光标与物理光标永久错位 1 行。
   *
   * 使用 rows×cols 的空白 prev 时，heightDelta === 0 → 标准的 diffEach
   * → moveCursorTo（CSI cursorMove，无 LF、无滚动）。
   *
   * viewport.height = rows + 1 与渲染器的备用屏幕输出一致，
   * 防止第一帧触发虚假的 resize。cursor.y = 0
   * 与 ENTER_ALT_SCREEN + CSI H（home）后的物理光标一致。
   */
  private resetFramesForAltScreen(): void {
    this.needsSurfaceRepaint = false;
    // 强制全量重绘同时丢弃文本绘制缓存：保证下一帧文本完全从当前树重新排版，
    // 不会复用上一帧的 prepared 文本（否则旧文本残影会在重绘后原样画回来）。
    dom.clearTextPaintCache(this.rootNode);
    const rows = this.terminalRows;
    const cols = this.terminalColumns;
    const blank = (): Frame => ({
      screen: createScreen(cols, rows, this.stylePool, this.charPool, this.hyperlinkPool),
      viewport: {
        width: cols,
        height: rows + 1,
      },
      cursor: {
        x: 0,
        y: 0,
        visible: true,
      },
    });
    this.frontFrame = blank();
    this.backFrame = blank();
    this.log.reset();
    this.kittyGraphicsManager.invalidateAll();
    this.sixelGraphicsManager.invalidateAll();
    // 纵深防御：备用屏幕无论如何都会跳过光标前导（CSI H
    // 重置），但过期的 displayCursor 会误导，如果我们之后
    // 退出到主屏幕且中间没有渲染。
    this.displayCursor = null;
    this.nativeCursorVisible = null;
    // 新 frontFrame 是空白的 rows×cols——从中 blit 会复制
    // 空白覆盖内容。下一个替代屏幕帧必须全量渲染。
    this.prevFrameContaminated = true;
  }

  /**
   * 将当前选区复制到剪贴板而不清除高亮。
   * 匹配 iTerm2 的选中即复制行为：自动复制后
   * 选中区域保持可见。
   */
  copySelectionNoClear(): string {
    if (!hasSelection(this.selection)) return '';
    // 提交一致性防护：高亮下方的行已变化
    // 在选择生命周期内没有跟随协调，因此
    // 这些坐标现在持有用户从未高亮的文本。
    // 发布它会复制明显错误的内容（"看起来像乱码的"
    // 粘贴另一行）；拒绝，清除过期高亮，并让
    // 调用方呈现它（React 调用方通过 copySelection / 进入
    // useCopyOnSelect 的 onRefused——直接的不清除入口不得
    // 否则会留下误导性的高亮）。
    if (this.selection.stale) {
      clearSelection(this.selection);
      this.notifySelectionChange();
      return '';
    }
    const text = getSelectedText(this.selection, this.frontFrame.screen);
    if (text) {
      // 原始 OSC 52，或 tmux 内 DCS 透传包裹的 OSC 52（tmux
      // 静默丢弃，除非开启 allow-passthrough——无回归）。
      void setClipboard(text).then((raw) => {
        if (raw) this.writeRaw(raw);
      });
    }
    return text;
  }

  /**
   * 通过 OSC 52 将当前文本选择复制到系统剪贴板
   * 并清除选择。返回复制的文本（无选择时为空）。
   */
  copySelection(): string {
    if (!hasSelection(this.selection)) return '';
    const text = this.copySelectionNoClear();
    clearSelection(this.selection);
    this.notifySelectionChange();
    return text;
  }

  /** 取消活动拖拽或清除当前文本选区而不复制。 */
  clearTextSelection(): void {
    if (!hasSelection(this.selection) && !this.selection.isDragging) return;
    clearSelection(this.selection);
    this.notifySelectionChange();
  }

  /**
   * 设置搜索高亮查询。非空 → 所有可见出现位置
   * 在下一帧反色（SGR 7）；第一个还带下划线。
   * 空 → 清除（prevFrameContaminated 处理之后的一帧）。与选区相同的
   * 损伤跟踪机制——setCellStyleId 不跟踪
   * 损伤，因此覆盖层在活跃时强制全帧损伤。
   */
  setSearchHighlight(query: string): void {
    if (this.searchHighlightQuery === query) return;
    this.searchHighlightQuery = query;
    this.scheduleRender();
  }

  /** 将现有 DOM 子树按自然高度绘制到新的 Screen，并扫描查询。
   *  返回相对于元素边界框的位置（第 0 行 = 元素顶部）。
   *
   *  元素来自主树——由所有真实 provider 构建，yoga 已计算完毕。我们带偏移
   *  将其绘制到新缓冲区，使其落在 (0,0)。与主渲染相同的绘制路径。零漂移。
   *  无第二个 React 根，无上下文桥。
   *
   *  ~1-2ms（仅绘制，无协调——DOM 已构建）。 */
  scanElementSubtree(el: dom.DOMElement): MatchPosition[] {
    if (!this.searchHighlightQuery || !el.yogaNode) return [];
    const width = Math.ceil(el.yogaNode.getComputedWidth());
    const height = Math.ceil(el.yogaNode.getComputedHeight());
    if (width <= 0 || height <= 0) return [];
    // renderNodeToOutput 会把 el 自身的 computedLeft/Top 加到 offsetX/Y。
    // 传入 -elLeft/-elTop 净值为 0 → 在我们的缓冲区中绘制到 (0,0)。
    const elLeft = el.yogaNode.getComputedLeft();
    const elTop = el.yogaNode.getComputedTop();
    const screen = createScreen(width, height, this.stylePool, this.charPool, this.hyperlinkPool);
    const output = new Output({
      width,
      height,
      stylePool: this.stylePool,
      screen,
    });
    renderNodeToOutput(el, output, {
      offsetX: -elLeft,
      offsetY: -elTop,
      prevScreen: undefined,
    });
    const rendered = output.get();
    // renderNodeToOutput 将我们的偏移位置写入了 nodeCache —
    // 会破坏主渲染（它会从错误坐标 blit）。将
    // 子树标记为脏，使下一次主渲染重绘并重新缓存
    // 正确地。此消息多绘制一次，但正确 > 快速。
    dom.markDirty(el);
    const positions = scanPositions(rendered, this.searchHighlightQuery);
    logForDebugging(
      `scanElementSubtree: q='${this.searchHighlightQuery}' ` +
        `el=${width}x${height}@(${elLeft},${elTop}) n=${positions.length} ` +
        `[${positions
          .slice(0, 10)
          .map((p) => `${p.row}:${p.col}`)
          .join(',')}` +
        `${positions.length > 10 ? ',...' : ''}]`,
    );
    return positions;
  }

  /** 设置基于位置的高亮状态。每帧在
   *  positions[currentIdx] + rowOffset 处写入 CURRENT 样式。null 清除。
   *  扫描高亮（对所有匹配项反色）仍会运行——这会在其上叠加黄色。
   *  rowOffset 随用户滚动变化（= 消息当前
   *  屏幕顶部）；positions 保持稳定（相对于消息）。 */
  setSearchPositions(
    state: {
      positions: MatchPosition[];
      rowOffset: number;
      currentIdx: number;
    } | null,
  ): void {
    this.searchPositions = state;
    this.scheduleRender();
  }

  /**
   * 设置选区高亮的背景色。用主题感知的实心背景色替换逐单元格的
   * SGR-7 反显（与原生终端选区一致）。接受与 Text backgroundColor
   * 相同的颜色格式（rgb()、ansi:name、#hex、ansi256()）——colorize() 经由
   * chalk 处理，因此 colorize.ts 中对 tmux/xterm.js 的级别钳制会生效，
   * 发出的 SGR 对当前终端是正确的。
   *
   * 在主题确定后由 React 侧调用一次（ScrollKeybindingHandler 的
   * useEffect 监视 useTheme）。在此之前，withSelectionBg 会回退到
   * withInverse，使选区在首帧仍能渲染；该 effect 在任何鼠标输入之前
   * 触发，因此实践中观察不到这一回退。
   */
  /**
   * 背景遮罩（`<Box backdrop="dim">`）将显式颜色淡化趋近的颜色——
   * 来自 OSC 11 的终端背景色，未知时按主题明度取
   * 黑/白。参见 StylePool.setShadeTarget。
   */
  setShadeTarget(rgb: { r: number; g: number; b: number } | null): void {
    this.stylePool.setShadeTarget(rgb);
  }

  setSelectionBgColor(color: string): void {
    // 包裹一个 NUL 标记，然后按它分割以提取开始/结束 SGR。
    // 如果颜色字符串无效，colorize 原样返回输入——
    // 当时没有 NUL 拆分，因此落到 null（反显回退）。
    const wrapped = colorize('\0', color, 'background');
    const nul = wrapped.indexOf('\0');
    if (nul <= 0 || nul === wrapped.length - 1) {
      this.stylePool.setSelectionBg(null);
      return;
    }
    this.stylePool.setSelectionBg({
      type: 'ansi',
      code: wrapped.slice(0, nul),
      endCode: wrapped.slice(nul + 1), // always \x1b[49m for bg
    });
    // 不调用 scheduleRender：这是从已经……的 React effect 调用的
    // 在渲染周期内运行，而背景只在……后才重要
    // 存在选择（其本身会触发全损坏帧）。
  }

  /**
   * 在拖动滚动期间，捕获即将滚出视口的行的文本。必须在 ScrollBox 滚动
   * 之前调用，以便屏幕缓冲区仍保有将要离开的内容。捕获结果累积到
   * 选择状态中，并由 getSelectedText 重新拼接。
   */
  captureScrolledRows(firstRow: number, lastRow: number, side: 'above' | 'below'): void {
    captureScrolledRows(this.selection, this.frontFrame.screen, firstRow, lastRow, side);
  }

  /**
   * 同时平移锚点和焦点 dRow，钳制到 [minRow, maxRow]。供
   * 键盘滚动处理程序（PgUp/PgDn 等）使用，使高亮跟随
   * 内容而不是消失。不同于 shiftAnchor（拖拽滚动），
   * 这会移动两个端点——用户并非在某个边缘
   * 按住鼠标。提供 screen.width 用于钳制时重置列的边界。
   */
  shiftSelectionForScroll(dRow: number, minRow: number, maxRow: number): void {
    const hadSel = hasSelection(this.selection);
    shiftSelection(this.selection, dRow, minRow, maxRow, this.frontFrame.screen.width);
    // 当两个端点都越过同一边缘时 shiftSelection 会清除
    // （Home/g/End/G 翻页跳过选区）。通知订阅者，以便
    // useHasSelection 更新。此处调用 notifySelectionChange 是安全的——
    // 这从键盘处理程序运行，而不是在 onRender() 内部。
    if (hadSel && !hasSelection(this.selection)) {
      this.notifySelectionChange();
    }
  }

  /**
   * 键盘选区扩展（shift+arrow/home/end）。移动焦点；
   * 锚点保持固定，因此高亮相对它扩大或缩小。
   * 左/右方向键跨行边界环绕——原生 macOS 文本编辑
   * 行为：在第 0 列按 shift+left 会环绕到上一行末尾。
   * 上/下方向键在视口边缘钳制（尚不支持滚动扩展）。降为
   * 字符模式。在备用屏幕外或没有活动选区时为空操作。
   */
  moveSelectionFocus(move: FocusMove): void {
    if (!this.altScreenActive) return;
    const { focus } = this.selection;
    if (!focus) return;
    const { width, height } = this.frontFrame.screen;
    const maxCol = width - 1;
    const maxRow = height - 1;
    let { col, row } = focus;
    switch (move) {
      case 'left':
        if (col > 0) col--;
        else if (row > 0) {
          col = maxCol;
          row--;
        }
        break;
      case 'right':
        if (col < maxCol) col++;
        else if (row < maxRow) {
          col = 0;
          row++;
        }
        break;
      case 'up':
        if (row > 0) row--;
        break;
      case 'down':
        if (row < maxRow) row++;
        break;
      case 'lineStart':
        col = 0;
        break;
      case 'lineEnd':
        col = maxCol;
        break;
    }
    if (col === focus.col && row === focus.row) return;
    moveFocus(this.selection, col, row);
    this.notifySelectionChange();
  }

  /** 是否存在活动的文本选择。 */
  hasTextSelection(): boolean {
    return hasSelection(this.selection);
  }

  /**
   * 订阅选择状态变化。选择被开始、更新、清除或复制时
   * 都会触发。返回一个取消订阅函数。
   */
  subscribeToSelectionChange(cb: () => void): () => void {
    this.selectionListeners.add(cb);
    return () => this.selectionListeners.delete(cb);
  }
  private notifySelectionChange(): void {
    this.renderNow();
    // #185 自愈：选区监听器驱动 React 状态；溢出
    // 抛出会重置 React 的嵌套计数器，因此吸收并保留其余部分。
    for (const cb of this.selectionListeners) {
      callWithUpdateOverflowGuard('selection.notify', cb);
    }
  }

  /**
   * 在 (col, row) 命中测试已渲染的 DOM 树，并从最深命中节点沿带 onClick
   * 处理程序的祖先向上冒泡 ClickEvent。若 DOM 处理程序消费了点击则返回 true。
   * 由 altScreenActive 门控——只有固定视口下（nodeCache 矩形与终端单元 1:1 映射，
   * 无回滚偏移）点击才有意义。button 字节是原始 SGR 释放码；
   * 其修饰位落在 ClickEvent.shift/alt/ctrl 上。
   */
  /** 对通过 deferProbe 延迟的释放路径点击进行批尾探测。 */
  clickProbeAtBatchTail = (): void => {
    this.probeAltScreenHealth({ skipMouseReassert: true });
  };
  dispatchClick(col: number, row: number, button = 0, deferProbe = false): boolean {
    // 安全边界探测：点击从释放尾部派发，
    // 在 App 清除手势锁存之后——这里没有按住按钮。一个
    // 收到的鼠标报告证明跟踪仍存活，但无法说明
    // 模式 1049（conpty 会独立丢弃它们），而鼠标输入持续
    // 保持 lastStdinTime 新鲜，使 >5s 的 stdin 间隙路径绝不会因……触发
    // 仅使用鼠标的用户——没有鼠标路径探测时，被静默丢弃的
    // 备用屏将永远无法恢复。skipMouseReassert：到达的事件
    // 已证明跟踪，因此只发送 DECRQM 1049 查询。
    // deferProbe：释放路径的点击将探测推迟到批次尾部——一个
    // 单个 stdin 块可能携带 `release → next press`，而探测
    // 不得在下一次按压锁存建立之前写入。
    if (!deferProbe) {
      this.probeAltScreenHealth({ skipMouseReassert: true });
    }
    if (!this.altScreenActive) {
      logMouseDebug('dispatchClick skipped - alt screen inactive', { col, row });
      return false;
    }
    const blank = isEmptyCellAt(this.frontFrame.screen, col, row);
    const handled = dispatchClick(this.rootNode, col, row, blank, button);
    logMouseDebug('dispatchClick', { col, row, handled });
    return handled;
  }
  findClickTargetAt(col: number, row: number): dom.DOMElement | null {
    return this.altScreenActive ? findClickTarget(this.rootNode, col, row) : null;
  }
  /**
   * 在 (col, row) 处对已渲染的 DOM 树进行命中测试，并从最深命中节点
   * 向上冒泡 ContextMenuEvent，经过带有 onContextMenu 处理器的
   * 祖先节点。如果 DOM 处理器消费了它则返回 true。
   * 与 dispatchClick 一样受 altScreenActive 门控。按钮字节是
   * 原始 SGR 按下代码；其低位为 2 表示右键，
   * 修饰键位会落到 ContextMenuEvent.shift/alt/ctrl。
   */
  dispatchContextMenu(col: number, row: number, button = 0): boolean {
    // 不探测：这在右键按下时运行，位于手势窗口内
    // （App 在派发前锁存）——探测会被锁存阻塞
    // 反正会到这里。恢复位于安全边界（点击释放、
    // 悬停、滚轮 —— 见 dispatchClick）。
    if (!this.altScreenActive) {
      logMouseDebug('dispatchContextMenu skipped - alt screen inactive', { col, row });
      return false;
    }
    const handled = dispatchContextMenu(this.rootNode, col, row, button);
    logMouseDebug('dispatchContextMenu', { col, row, handled });
    return handled;
  }
  /**
   * 将滚轮事件路由到指针下的 ScrollBox（任何 onWheel
   * 处理程序）。当处理程序消费它时返回 true，使 App 可以跳过
   * 旧式全局滚轮按键路径，并确保恰好一层滚动。像
   * dispatchClick 一样基于 altScreenActive 门控——没有鼠标跟踪时
   * 就没有滚轮坐标可供路由。
   */
  dispatchWheelAt(col: number, row: number, deltaY: number, deltaX = 0, button = 0): boolean {
    // 安全边界探测（skipMouseReassert——见 dispatchClick）。滚轮是
    // 仅 mode-1002 终端上仅用鼠标用户的恢复入口，
    // 无按键悬停移动永远不会到达：SGR 滚轮报告携带
    // 无按住按钮状态，且绝不启用锁存手势。
    this.probeAltScreenHealth({ skipMouseReassert: true });
    if (!this.altScreenActive) return false;
    const handled = dispatchWheel(this.rootNode, col, row, deltaY, deltaX, button);
    if (handled) {
      logMouseDebug('dispatchWheelAt consumed', { col, row, deltaY, deltaX });
    }
    return handled;
  }
  dispatchHover(col: number, row: number): void {
    // 安全边界探测（skipMouseReassert——见 dispatchClick）。悬停是
    // 无按键移动；App 在路由之前已经清除了手势锁存
    // 此处，因此不可能按住任何按钮。
    this.probeAltScreenHealth({ skipMouseReassert: true });
    if (!this.altScreenActive) return;
    dispatchHover(this.rootNode, col, row, this.hoveredNodes);
  }
  /**
   * 拖拽协议入口：在未带修饰键的左键
   * 按下时查找拖拽目标——(col, row) 处最深的、其祖先链带有
   * onDragStart 处理器的节点。与 dispatchClick 一样受 altScreenActive
   * 门控（拖拽需要鼠标跟踪 + 固定视口）。当指针下没有
   * 拖拽目标时返回 null，此时 App 保持
   * 基线选择/点击路径不变。
   */
  findDragTargetAt(col: number, row: number): dom.DOMElement | null {
    // 无探测：这在按下时运行，处于手势窗口内——一个
    // 这里的探针写入盲目的 ENABLE_MOUSE_TRACKING 重新断言 + DECRQM
    // 在用户按住按钮时查询，而一些模拟器
    // （WezTerm、xterm.js 系列）在 DECSET 重申时重置按钮跟踪，
    // 在手势中途杀死拖动的移动流（现场确认：拖动
    // 间歇性产生零移动事件）。恢复位于
    // 安全边界（见 dispatchClick）。
    if (!this.altScreenActive) return null;
    const target = findDragTarget(this.rootNode, col, row);
    logMouseDebug('findDragTargetAt', { col, row, found: Boolean(target) });
    return target;
  }
  /**
   * 将拖拽事件分发给按下时捕获的拖拽会话目标
   * （沿其祖先冒泡）。与 dispatchClick 一样受
   * altScreenActive 门控。
   */
  dispatchDrag(target: dom.DOMElement, event: DragEvent): void {
    // 不探测：dragmove 按定义就是手势进行中（手势已锁存）——
    // 此处重新断言写入会杀死供给它的移动流本身
    // （参见 dispatchClick 了解安全边界探测）。
    if (!this.altScreenActive) return;
    logMouseDebug('dispatchDrag', { type: event.type, col: event.col, row: event.row });
    bubbleDragEvent(target, event);
  }
  dispatchKeyboardEvent(parsedKey: ParsedKey): void {
    this.probeAltScreenHealth();
    const target = this.focusManager.activeElement ?? this.rootNode;
    const event = new KeyboardEvent(parsedKey);
    dispatcher.dispatchDiscrete(target, event);

    // Tab 循环是默认动作 — 仅在没有处理器
    // 调用了 preventDefault()。与浏览器行为一致。
    if (!event.defaultPrevented && parsedKey.name === 'tab' && !parsedKey.ctrl && !parsedKey.meta) {
      if (parsedKey.shift) {
        this.focusManager.focusPrevious(this.rootNode);
      } else {
        this.focusManager.focusNext(this.rootNode);
      }
    }
  }
  /**
   * 在当前前帧中查找 (col, row) 处的 URL。先检查 OSC 8 超链接，
   * 然后回退到扫描该行的纯文本 URL（鼠标跟踪拦截了终端原生的 Cmd+Click URL 检测，
   * 因此我们复制它）。这是无副作用的纯查找——在点击时同步调用，
   * 使结果反映用户实际点击的屏幕，然后通过定时器推迟浏览器打开操作。
   */
  getHyperlinkAt(col: number, row: number): string | undefined {
    if (!this.altScreenActive) return undefined;
    const screen = this.frontFrame.screen;
    const cell = cellAt(screen, col, row);
    let url = cell?.hyperlink;
    // SpacerTail 单元格（宽字符/CJK/emoji 字符的右半部分）存储
    // 在 col-1 的头部单元格上的超链接。
    if (!url && cell?.width === CellWidth.SpacerTail && col > 0) {
      url = cellAt(screen, col - 1, row)?.hyperlink;
    }
    return url ?? findPlainTextUrlAt(screen, col, row);
  }

  /**
   * 全屏模式下点击 OSC 8 超链接时触发的可选回调。
   * 由 FullscreenLayout 通过 useLayoutEffect 设置。
   */
  onHyperlinkClick: ((url: string) => void) | undefined;

  /**
   * onHyperlinkClick 的稳定原型包装。作为 onOpenHyperlink
   * 传给 <App>，使该 prop 是一个绑定方法（autoBind 处理），在调用时读取
   * 可变字段——而不是渲染时为 undefined 的值。
   */
  openHyperlink(url: string): void {
    this.onHyperlinkClick?.(url);
  }

  /**
   * 处理 (col, row) 处的双击或三击：通过读取当前屏幕缓冲区
   * 选择光标下的词或行。在
   * PRESS（而非释放）时调用，使高亮立即出现，拖拽可以
   * 逐词/逐行扩展选区。如果点击落在 noSelect 单元格上，
   * 则回退到字符模式 startSelection。
   */
  handleMultiClick(col: number, row: number, count: 2 | 3): void {
    if (!this.altScreenActive) return;
    const screen = this.frontFrame.screen;
    // selectWordAt/selectLineAt 在 noSelect/越界时为空操作。用……播种
    // 字符模式选区，这样即使……按下仍会开始拖动
    // 词/行扫描找不到任何可选内容。屏幕会播种
    // 方向围栏：锚定在 noSelect 单元格上的多击（该
    // 侧边栏列）选择该区域的文本。
    startSelection(this.selection, col, row, screen);
    if (count === 2) selectWordAt(this.selection, screen, col, row);
    else selectLineAt(this.selection, screen, row);
    // 确保 hasSelection 为 true，使释放不会重新分发 onClickAt。
    // selectWordAt 在 noSelect 上无操作；selectLineAt 越界时无操作。
    if (!this.selection.focus) this.selection.focus = this.selection.anchor;
    this.notifySelectionChange();
  }

  /**
   * 在 (col, row) 开始字符模式选择，从当前帧读取锚点单元的 noSelect 位，
   * 从而为手势的方向围栏播种（SelectionState.includeNoSelectCells）：
   * 从 noSelect 区域（侧面板列）内部开始的拖动会选择该区域自身的文本；
   * 源自聊天区的拖动继续排除面板字形（设计 §4.6）。
   * 绑定为 App 的 onSelectionStart 属性（替代 App 直接调用 startSelection，
   * 后者没有屏幕可读取该位）。
   */
  handleSelectionStart(col: number, row: number): void {
    if (!this.altScreenActive) return;
    startSelection(this.selection, col, row, this.frontFrame.screen);
    this.notifySelectionChange();
  }

  /**
   * 处理 (col, row) 处的拖动移动。在字符模式下将焦点更新到精确单元格。
   * 在单词/行模式下吸附到单词/行边界，使选区像原生 macOS 一样按词/行扩展。
   * 与 dispatchClick 相同，以 altScreenActive 为前置条件。
   */
  handleSelectionDrag(col: number, row: number): void {
    if (!this.altScreenActive) return;
    const sel = this.selection;
    if (sel.anchorSpan) {
      extendSelection(sel, this.frontFrame.screen, col, row);
    } else {
      updateSelection(sel, col, row);
    }
    this.notifySelectionChange();
  }

  // 为外部编辑器使用正确挂起 stdin 的方法
  // 这是为了防止外部编辑器活动时 Ink 吞掉按键
  private stdinListeners: Array<{
    event: string;
    listener: (...args: unknown[]) => void;
  }> = [];
  private wasRawMode = false;
  suspendStdin(): void {
    const stdin = this.options.stdin;
    if (!stdin.isTTY) {
      return;
    }

    // 临时存储并移除所有 'readable' 事件监听器
    // 这防止编辑器活动时 Ink 消费 stdin
    const readableListeners = stdin.listeners('readable');
    logForDebugging(
      `[stdin] suspendStdin: removing ${readableListeners.length} readable listener(s), wasRawMode=${
        (
          stdin as NodeJS.ReadStream & {
            isRaw?: boolean;
          }
        ).isRaw ?? false
      }`,
    );
    readableListeners.forEach((listener) => {
      this.stdinListeners.push({
        event: 'readable',
        listener: listener as (...args: unknown[]) => void,
      });
      stdin.removeListener('readable', listener as (...args: unknown[]) => void);
    });

    // 若原始模式已启用，则临时禁用它
    const stdinWithRaw = stdin as NodeJS.ReadStream & {
      isRaw?: boolean;
      setRawMode?: (mode: boolean) => void;
    };
    if (stdinWithRaw.isRaw && stdinWithRaw.setRawMode) {
      stdinWithRaw.setRawMode(false);
      this.wasRawMode = true;
    }
  }
  resumeStdin(): void {
    const stdin = this.options.stdin;
    if (!stdin.isTTY) {
      return;
    }

    // 重新附加所有已存储的监听器
    if (this.stdinListeners.length === 0 && !this.wasRawMode) {
      logForDebugging(
        '[stdin] resumeStdin: called with no stored listeners and wasRawMode=false (possible desync)',
        {
          level: 'warn',
        },
      );
    }

    // 先进入 raw 模式：编辑器在……时已将 tty 恢复为规范模式
    // 退出，因此交接窗口期间键入的按键正停留在
    // 内核行缓冲；setRawMode(true) 使它们可读。
    if (this.wasRawMode) {
      const stdinWithRaw = stdin as NodeJS.ReadStream & {
        setRawMode?: (mode: boolean) => void;
      };
      if (stdinWithRaw.setRawMode) {
        stdinWithRaw.setRawMode(true);
      }
      this.wasRawMode = false;
    }

    // 在监听器恢复之前排空每个已缓冲字节：
    // 行缓冲残留、编辑器退出序列回复（CPR/DECRPM）、
    // 鼠标事件片段。作为输入解析时它们具有破坏性——一个
    // 游离 ESC 会清除非空提示，其余部分会作为垃圾文本落入
    // （issue #123 现场报告）。迟到到达的字节（异步终端
    // 应答）由抑制窗口覆盖，在
    // exitAlternateScreen.
    let chunk: unknown;
    while ((chunk = stdin.read()) !== null) {
      void chunk;
    }

    logForDebugging(`[stdin] resumeStdin: re-attaching ${this.stdinListeners.length} listener(s)`);
    this.stdinListeners.forEach(({ event, listener }) => {
      stdin.addListener(event, listener);
    });
    this.stdinListeners = [];
  }

  // TerminalWriteContext 的稳定标识。这里的内联箭头函数会
  // 在每次 render() 调用时变化（初始挂载 + 每次 resize），这
  // 通过 useContext → <AlternateScreen> 的 useLayoutEffect 依赖级联
  // 数组 → 每次 SIGWINCH 都会错误地退出并重新进入备用屏幕。
  //
  // detachForShutdown 之后，退出漏斗拥有终端恢复：迟到的
  // 提交（例如 <AlternateScreen> 的清理）不得写入控制序列。
  private writeRaw(data: string): void {
    if (this.isDetachedForShutdown || !this.shutdownInput.ownsInput()) {
      // 仅长度：丢弃的写入可能携带剪贴板（OSC 52）内容。
      logMouseDebug('stdout: raw write after shutdown detach dropped', { len: data.length });
      return;
    }
    if (data.includes('\x1b[?1049')) {
      logMouseDebug('stdout:1049', { len: data.length, head: data.slice(0, 60) });
    }
    try {
      this.options.stdout.write(data);
    } catch (error) {
      try {
        logError(error);
      } catch {
        /* diagnostics must not escalate */
      }
    }
  }
  private setCursorDeclaration: CursorDeclarationSetter = (decl, clearIfNode) => {
    if (
      decl === null &&
      clearIfNode !== undefined &&
      this.cursorDeclaration?.node !== clearIfNode
    ) {
      return;
    }
    this.cursorDeclaration = decl;
  };
  private setAppRef(app: App | null): void {
    this.app = app;
    if (app !== null) app.querier.onUnsolicited = this.handleUnsolicitedResponse;
  }
  /**
   * Kitty 放置会上报失败；ENOENT 表示终端在小于我们保留
   * 预算的配额下驱逐了休眠图片。重绘以便
   * 下一次协调时重新上传它。
   */
  private handleUnsolicitedResponse = (response: TerminalResponse): void => {
    if (response.type !== 'kittyGraphics' || this.isUnmounted) return;
    if (this.kittyGraphicsManager.handleResponse(response.imageId, response.status)) {
      this.scheduleRender();
    }
  };
  render(node: ReactNode): void {
    this.currentNode = node;
    const tree = (
      <App
        ref={this.setAppRef}
        stdin={this.options.stdin}
        ownsStdin={this.shutdownInput.ownsInput}
        stdout={this.options.stdout}
        stderr={this.options.stderr}
        exitOnCtrlC={this.options.exitOnCtrlC}
        onExit={this.unmount}
        terminalColumns={this.terminalColumns}
        terminalRows={this.terminalRows}
        selection={this.selection}
        onSelectionChange={this.notifySelectionChange}
        onClickAt={this.dispatchClick}
        onClickTargetAt={this.findClickTargetAt}
        onContextMenuAt={this.dispatchContextMenu}
        onHoverAt={this.dispatchHover}
        onWheelAt={this.dispatchWheelAt}
        getHyperlinkAt={this.getHyperlinkAt}
        onOpenHyperlink={this.openHyperlink}
        onMultiClick={this.handleMultiClick}
        onSelectionStart={this.handleSelectionStart}
        onSelectionDrag={this.handleSelectionDrag}
        onDragTargetAt={this.findDragTargetAt}
        onDragDispatch={this.dispatchDrag}
        onPointerGestureChange={this.setPointerGestureActive}
        onProtocolCandidateChange={this.setProtocolCandidateActive}
        onReleaseTail={this.drainReleaseTail}
        onClickProbe={this.clickProbeAtBatchTail}
        onStdinResume={this.reassertTerminalModes}
        onTerminalFocus={this.handleTerminalFocusProbe}
        onCursorDeclaration={this.setCursorDeclaration}
        dispatchKeyboardEvent={this.dispatchKeyboardEvent}
      >
        <TerminalWriteProvider value={this.writeRaw}>
          <TerminalImagesContext.Provider value={this.terminalImages}>
            {node}
          </TerminalImagesContext.Provider>
        </TerminalWriteProvider>
      </App>
    );

    reconciler.updateContainerSync(tree, this.container, null, noop);
    reconciler.flushSyncWork();
  }
  unmount(error?: Error | number | null): void {
    if (this.isUnmounted) {
      return;
    }
    if (!this.shutdownInput.ownsInput()) {
      // 释放此树，但不重置现在由他处拥有的终端模式。
      const cleanup = this.detachForShutdown();
      void Promise.resolve(cleanup).then(
        () => {
          if (error instanceof Error) this.rejectExitPromise(error);
          else this.resolveExitPromise();
        },
        (cleanupError) => this.rejectExitPromise(error instanceof Error ? error : cleanupError),
      );
      return;
    }
    // 最终帧渲染是尽力而为：中间状态的 React 提交可能
    // 抛出（代理在退出瞬间仍在工作）。它不得
    // 跳过下方的同步清理代码块 — 被跳过的 DISABLE_*
    // 在进程退出后仍保留鼠标报告，且 shell 会回显
    // 每次点击/拖动/滚轮产生 SGR 垃圾（issue #522）。
    try {
      this.renderNow();
    } catch (renderError) {
      try {
        logError(renderError instanceof Error ? renderError : new Error(String(renderError)));
      } catch {
        /* diagnostics must not skip terminal cleanup */
      }
    }
    this.resetCursorIdle();
    this.unsubscribeExit();
    if (typeof this.restoreConsole === 'function') {
      this.restoreConsole();
    }
    this.restoreStderr?.();
    this.unsubscribeTTYHandlers?.();

    // 非 TTY 环境对擦除 ANSI 转义处理不好，所以最好
    // 仅渲染非静态输出的最后一帧
    let lastFrame = '';
    try {
      const diff = this.log.renderPreviousOutput_DEPRECATED(this.frontFrame);
      lastFrame = serializeDiff(this.terminal, optimize(diff));
    } catch {
      /* a failed final diff must not skip terminal cleanup */
    }
    this.sixelCursorHeal.dispose();
    const sixelCleanup = this.sixelGraphicsManager.dispose();

    // 在进程退出前同步清理终端模式。
    // 调用 process.exit() 时 React 的 componentWillUnmount 不会及时执行，
    // 因此必须在此重置终端模式以防止转义序列泄漏。
    // 使用 writeSync 写入 stdout 流自身的 fd（而非硬编码的 1——
    // 在非 1 TTY 上运行 TUI 的宿主会在……期间丢弃每个序列
    // 启用写入仍到达 TTY，issue #522）以确保写入
    // 在退出前完成。我们无条件发送所有禁用序列
    // 因为终端检测可能无法正常工作（例如在 tmux 中、
    // 屏幕），在不支持它们的终端上这些是空操作。

    if (this.options.stdout.isTTY) {
      // Node 的 TTY WriteStream 暴露 .fd；NodeJS.WriteStream 接口
      // 未声明它，因此使用本地交叉类型转换。
      const stdoutWithFd = this.options.stdout as NodeJS.WriteStream & { fd?: number | null };
      const stdoutFd = typeof stdoutWithFd.fd === 'number' ? stdoutWithFd.fd : 1;
      // 最后一帧必须落在仍然存活的 ALT 屏幕上：
      // 通过异步流写入会与同步路径产生竞态
      // 下方的 EXIT_ALT_SCREEN，而帧字节会在……之后到达
      // 切换到主屏幕，把错位的残留内容绘制覆盖到
      // shell（issue #522）。
      if (lastFrame !== '') {
        safeWriteSync(stdoutFd, lastFrame);
      }
      // 缺失的最终 diff 没有帧尾来关闭同步输出。
      safeWriteSync(stdoutFd, ESU);
      const deleteImages = this.kittyGraphicsManager.deleteAll() + sixelCleanup;
      if (deleteImages !== '') {
        safeWriteSync(stdoutFd, deleteImages);
      }
      if (this.altScreenActive) {
        // <AlternateScreen> 的卸载 effect 在 signal-exit 期间不会运行。
        // 先退出备用屏幕，以便其他清理序列发往主屏幕。
        safeWriteSync(stdoutFd, EXIT_ALT_SCREEN);
      }
      // 禁用鼠标跟踪——无条件执行，因为 altScreenActive 可能
      // 如果 AlternateScreen 的卸载（会翻转标志）与……竞争则过期
      // 阻塞事件循环 + SIGINT。若从未启用跟踪则为空操作。
      safeWriteSync(stdoutFd, DISABLE_MOUSE_TRACKING);
      // 排空 stdin，使进行中的鼠标事件不会泄漏到 shell
      this.drainStdin();
      // 禁用扩展键报告（kitty 和 modifyOtherKeys 两者）
      safeWriteSync(stdoutFd, DISABLE_MODIFY_OTHER_KEYS);
      safeWriteSync(stdoutFd, DISABLE_KITTY_KEYBOARD);
      // 禁用 win32-input-mode（从未启用处为空操作）
      safeWriteSync(stdoutFd, DISABLE_WIN32_INPUT_MODE);
      // 禁用焦点事件（DECSET 1004）
      safeWriteSync(stdoutFd, DFE);
      // 禁用括号粘贴模式
      safeWriteSync(stdoutFd, DBP);
      // 显示光标
      safeWriteSync(stdoutFd, SHOW_CURSOR);
      // 如果关闭中断了交接，恢复子编辑器的样式。
      if (this.cursorStyleHandedOff) safeWriteSync(stdoutFd, this.cursorStyleReset);
      // 清除 iTerm2 进度条
      safeWriteSync(stdoutFd, CLEAR_ITERM2_PROGRESS);
      // 清除标签状态（OSC 21337），使过期的圆点不会滞留
      if (supportsTabStatus()) safeWriteSync(stdoutFd, wrapForMultiplexer(CLEAR_TAB_STATUS));
    }

    this.isUnmounted = true;

    this.terminalImageListeners.clear();

    // 取消任何待处理的节流渲染，防止访问已释放的 Yoga 节点
    this.scheduleRender.cancel?.();
    if (this.drainTimer !== null) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
    if (this.backlogDrainTimer !== null) {
      clearTimeout(this.backlogDrainTimer);
      this.backlogDrainTimer = null;
    }
    if (this.resizeSettleTimer !== null) {
      clearTimeout(this.resizeSettleTimer);
      this.resizeSettleTimer = null;
    }
    if (this.terminalQueryResumeTimer !== null) {
      clearTimeout(this.terminalQueryResumeTimer);
      this.terminalQueryResumeTimer = null;
    }
    if (this.renderRetryTimer !== null) {
      clearTimeout(this.renderRetryTimer);
      this.renderRetryTimer = null;
    }
    if (this.resizeTimer !== null) {
      clearTimeout(this.resizeTimer);
      this.resizeTimer = null;
      this.resizePending = null;
    }

    reconciler.updateContainerSync(null, this.container, null, noop);
    reconciler.flushSyncWork();
    if (instances.get(this.options.stdout) === this) instances.delete(this.options.stdout);

    // 释放根 yoga 节点，然后清除其引用。子节点已经
    // 由 reconciler 的 removeChildFromContainer 释放；使用 .free()（而不是
    // .freeRecursive()) 避免重复释放它们。
    this.rootNode.yogaNode?.free();
    this.rootNode.yogaNode = undefined;
    if (error instanceof Error) {
      this.rejectExitPromise(error);
    } else {
      this.resolveExitPromise();
    }
  }
  async waitUntilExit(): Promise<void> {
    this.exitPromise ||= new Promise((resolve, reject) => {
      this.resolveExitPromise = resolve;
      this.rejectExitPromise = reject;
    });
    return this.exitPromise;
  }
  resetLineCount(): void {
    if (this.options.stdout.isTTY) {
      // 交换使旧前台变为后台（以便复用屏幕），然后重置前台
      this.backFrame = this.frontFrame;
      this.frontFrame = emptyFrame(
        this.frontFrame.viewport.height,
        this.frontFrame.viewport.width,
        this.stylePool,
        this.charPool,
        this.hyperlinkPool,
      );
      this.log.reset();
      // frontFrame 已重置，因此下次渲染的 frame.cursor 为 (0,0)。
      // 清除 displayCursor，以免前导部分计算出过期的增量。
      this.displayCursor = null;
    }
  }

  /**
   * 用新实例替换字符/超链接池，防止长会话期间
   * 无界增长。将前帧的屏幕 ID 迁移到
   * 新池中，使差异比较保持正确。后帧不需要
   * 迁移——resetScreen 在任何读取前将其清零。
   *
   * 在对话回合之间或定期调用。
   */
  resetPools(): void {
    this.charPool = new CharPool();
    this.hyperlinkPool = new HyperlinkPool();
    migrateScreenPools(this.frontFrame.screen, this.charPool, this.hyperlinkPool);
    // 后备帧的数据在读取前由 resetScreen 清零，但其池
    // 引用由渲染器用于驻留新字符。指向
    // 将它们放到新的池中，以便下一帧的 ID 可比较。
    this.backFrame.screen.charPool = this.charPool;
    this.backFrame.screen.hyperlinkPool = this.hyperlinkPool;
    if (this.mainScreenFrameState) {
      migrateScreenPools(
        this.mainScreenFrameState.frontFrame.screen,
        this.charPool,
        this.hyperlinkPool,
      );
    }
  }
  patchConsole(): () => void {
    // 有意修补全局 console
    const con = console;
    const originals: Partial<Record<keyof Console, Console[keyof Console]>> = {};
    const toDebug = (...args: unknown[]) => logForDebugging(`console.log: ${format(...args)}`);
    const toError = (...args: unknown[]) =>
      logError(new Error(`console.error: ${format(...args)}`));
    for (const m of CONSOLE_STDOUT_METHODS) {
      originals[m] = con[m];
      con[m] = toDebug;
    }
    for (const m of CONSOLE_STDERR_METHODS) {
      originals[m] = con[m];
      con[m] = toError;
    }
    originals.assert = con.assert;
    con.assert = (condition: unknown, ...args: unknown[]) => {
      if (!condition) toError(...args);
    };
    return () => Object.assign(con, originals);
  }

  /**
   * 拦截 process.stderr.write，避免零散写入（config.ts、hooks.ts、
   * 第三方依赖）破坏备用屏幕缓冲区。patchConsole 只
   * 挂钩 console.* 方法——直接的 stderr 写入会绕过它，落在
   * 停驻的光标处，滚动备用屏幕，并使 frontFrame 与
   * 物理终端失去同步。下一次 diff 只会在绝对坐标写入
   * React 中变化的单元格 → 交错乱码。
   *
   * 吞掉该写入（将文本路由到调试日志），并在备用屏幕中
   * 强制一次全量 damage 重绘作为防御性恢复。不修改
   * process.stdout——Ink 自己会往那里写。
   */
  private patchStderr(): () => void {
    const stderr = process.stderr;
    const originalWrite = stderr.write;
    let reentered = false;
    const intercept = (
      chunk: Uint8Array | string,
      encodingOrCb?: BufferEncoding | ((err?: Error | null) => void),
      cb?: (err?: Error | null) => void,
    ): boolean => {
      const callback = typeof encodingOrCb === 'function' ? encodingOrCb : cb;
      // 重入保护：logForDebugging → writeToStderr → 此处。传入
      // 透传到原始实现，使 --debug-to-stderr 仍可用，并且我们
      // 不会栈溢出。
      if (reentered) {
        const encoding = typeof encodingOrCb === 'string' ? encodingOrCb : undefined;
        return originalWrite.call(stderr, chunk, encoding, callback);
      }
      reentered = true;
      try {
        const text = typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
        logForDebugging(`[stderr] ${text}`, {
          level: 'warn',
        });
        if (!this.isUnmounted && !this.isPaused) {
          if (this.altScreenActive) {
            this.prevFrameContaminated = true;
            this.scheduleRender();
          } else {
            // 主屏幕（内联）：diff 引擎的移动纯粹是
            // 相对于物理光标，因此任何未被观察到的 tty 写入
            // （一个在此补丁存在之前漏过的，或通过
            // 它无法拦截的路径 — 快照的 ESM writer）会偏移
            // 之后每次写入都偏移 N 行，之后没有任何东西能检测到
            // 这一事实。stdin 间隙重申覆盖缓慢泄漏；此
            // 每次写入的防御网封堵快速泄漏：盲
            // 从物理光标开始的幂等视口重绘。当
            // 没有偏移（通常情况 — 写入被吞掉）
            // 它以 O(viewport) 字节再次绘制相同的像素。
            this.log.requestViewportReanchor();
            this.scheduleRender();
          }
        }
      } finally {
        reentered = false;
        callback?.();
      }
      return true;
    };
    stderr.write = intercept;
    return () => {
      if (stderr.write === intercept) {
        stderr.write = originalWrite;
      }
    };
  }
}

/**
 * 丢弃待处理的 stdin 字节，使在途的转义序列（鼠标追踪报告、括号粘贴标记）
 * 不会在退出后泄漏到 shell。
 *
 * 两层棘手之处：
 *
 * 1. setRawMode 是 termios，不是 fcntl——stdin fd 保持阻塞，
 *    因此对其 readSync 会永远挂起。Node 不暴露 fcntl，所以我们以 O_NONBLOCK
 *    重新打开 /dev/tty（指向控制终端的所有 fd 共享同一条线路规程输入队列）。
 *
 * 2. 当 forceExit 调用此处时，detachForShutdown 已经把 TTY 恢复为
 *    cooked（规范）模式。规范模式会按行缓冲输入直到换行，因此即使鼠标字节
 *    滞留在缓冲区中，O_NONBLOCK 读取也会返回 EAGAIN。我们短暂重新进入
 *    raw 模式使读取返回任何可用字节，然后恢复 cooked 模式。
 *
 * 可安全多次调用。在退出路径中尽可能*晚*调用：
 * DISABLE_MOUSE_TRACKING 有终端往返延迟，因此写入后几毫秒内仍可能到达事件。
 */

function drainStdin(stdin: NodeJS.ReadStream = process.stdin): void {
  if (!stdin.isTTY) return;
  // 排空 Node 的流缓冲区（libuv 已拉入的字节）。read()
  // 为空时返回 null —— 从不阻塞。
  try {
    while (stdin.read() !== null) {
      /* discard */
    }
  } catch {
    /* stream may be destroyed */
  }
  // Windows 上没有 /dev/tty；CONIN$ 不支持 O_NONBLOCK 语义。
  // Windows Terminal 缓冲鼠标报告的方式也不同。
  // 自定义输入可能指定另一个 PTY；只有其显式设备钩子
  // 可能排空超出 Node 缓冲区。绝不回退到无关的 TTY。
  if (process.platform === 'win32' || stdin !== process.stdin) return;
  // termios 是按设备隔离的：将 stdin 切到 raw，以便规范模式行
  // 缓冲不会向非阻塞读取隐藏部分输入。
  // 在 finally 块中恢复。
  const tty = stdin as NodeJS.ReadStream & {
    isRaw?: boolean;
    setRawMode?: (raw: boolean) => void;
  };
  const wasRaw = tty.isRaw === true;
  // 通过新的 O_NONBLOCK fd 排空内核 TTY 缓冲区。上限为 64
  // 读取（64KB）——真实鼠标突发只有几百字节；上限
  // 防止忽略 O_NONBLOCK 的终端。
  let fd = -1;
  let changedRaw = false;
  try {
    // 在 try 中调用 setRawMode：在已撤销的 TTY 上（SIGHUP/SSH 断开）
    // ioctl 抛出 EBADF——与下方 openSync/readSync 相同的恢复路径。
    fd = openSync('/dev/tty', fsConstants.O_RDONLY | fsConstants.O_NONBLOCK);
    if (!wasRaw && tty.setRawMode) {
      tty.setRawMode(true);
      changedRaw = true;
    }
    const buf = Buffer.alloc(1024);
    for (let i = 0; i < 64; i++) {
      if (readSync(fd, buf, 0, buf.length, null) <= 0) break;
    }
  } catch {
    // EAGAIN (buffer empty — expected), ENXIO/ENOENT (no controlling tty),
    // EBADF/EIO (TTY revoked — SIGHUP, SSH disconnect)
  } finally {
    if (fd >= 0) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
    if (changedRaw) {
      try {
        tty.setRawMode?.(false);
      } catch {
        /* TTY may be gone */
      }
    }
  }
}

const CONSOLE_STDOUT_METHODS = [
  'log',
  'info',
  'debug',
  'dir',
  'dirxml',
  'count',
  'countReset',
  'group',
  'groupCollapsed',
  'groupEnd',
  'table',
  'time',
  'timeEnd',
  'timeLog',
] as const;
const CONSOLE_STDERR_METHODS = ['warn', 'error', 'trace'] as const;
