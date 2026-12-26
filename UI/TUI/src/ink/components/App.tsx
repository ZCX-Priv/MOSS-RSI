// UI/TUI/src/ink/components/App.tsx
import React, { PureComponent, type ReactNode } from 'react';

import { updateLastInteractionTime } from '../../bootstrap/state';
import { appendCrashLog, serializeCrashDetail } from '../../lib/crash-detail';
import { logForDebugging } from '../../lib/debug';
import { logMouseDebug } from '../../lib/debug';
import { stopCapturingEarlyInput } from '../../lib/early-input';
import { isEnvTruthy } from '../../lib/env-utils';
import { isMouseClicksDisabled } from '../../lib/fullscreen';
import { logError } from '../../lib/log';
import type { DOMElement } from '../dom';
import { DragEvent } from '../events/drag-event';
import { EventEmitter } from '../events/emitter';
import { InputEvent } from '../events/input-event';
import { TerminalFocusEvent } from '../events/terminal-focus-event';
import { isInputSuppressed } from '../input-suppression';
import { instances } from '../instances';
import {
  INITIAL_STATE,
  type KeyParseState,
  type ParsedInput,
  type ParsedKey,
  type ParsedMouse,
  parseMultipleKeypresses,
} from '../parse-keypress';
import { reconciler } from '../reconciler';
import { finishSelection, hasSelection, type SelectionState } from '../selection';
import {
  isXtermJs,
  setXtversionName,
  supportsExtendedKeys,
  supportsWin32InputMode,
} from '../terminal';
import { getTerminalFocused, setTerminalFocused } from '../terminal-focus-state';
import { TerminalQuerier, xtversion } from '../terminal-querier';
import {
  DISABLE_KITTY_KEYBOARD,
  DISABLE_MODIFY_OTHER_KEYS,
  DISABLE_WIN32_INPUT_MODE,
  ENABLE_KITTY_KEYBOARD,
  ENABLE_MODIFY_OTHER_KEYS,
  ENABLE_WIN32_INPUT_MODE,
  FOCUS_IN,
  FOCUS_OUT,
} from '../termio/csi';
import { DBP, DFE, EBP, EFE, HIDE_CURSOR, SHOW_CURSOR } from '../termio/dec';
import {
  isNestedUpdateOverflow,
  noteBoundaryRecoveryRemount,
  shouldRecoverBoundaryOverflow,
} from '../update-overflow-guard';
import { TerminalWriteProvider } from '../useTerminalNotification';
import { AppContext } from './app-context';
import { ClockProvider } from './ClockContext';
import {
  CursorDeclarationContext,
  type CursorDeclarationSetter,
  NativeCursorContext,
} from './cursor-declaration-context';
import { StdinContext } from './stdin-context';
import { TerminalFocusProvider } from './TerminalFocusContext';
import { TerminalSizeContext } from './TerminalSizeContext';
import { Text } from './Text';

// stdin 静默超过这么多毫秒后，下一个数据块会触发
// 重新断言终端模式（鼠标跟踪）。可捕获 tmux detach→attach、
// ssh 重连、笔记本唤醒——终端会重置 DEC 私有模式
// 但没有任何信号到达我们。5 秒远高于正常的按键间隔
// 但足够短，以便重新附加后的第一次滚动能正常工作。
const STDIN_RESUME_GAP_MS = 5000;

type Props = {
  readonly children: ReactNode;
  readonly stdin: NodeJS.ReadStream;
  readonly ownsStdin?: () => boolean;
  readonly stdout: NodeJS.WriteStream;
  readonly stderr: NodeJS.WriteStream;
  readonly exitOnCtrlC: boolean;
  readonly onExit: (error?: Error) => void;
  readonly terminalColumns: number;
  readonly terminalRows: number;
  // 文本选区状态。App 直接从鼠标事件修改它
  // 并调用 onSelectionChange 触发重绘。鼠标事件仅
  // 当 <AlternateScreen>（或类似）启用鼠标跟踪时到达，
  // 因此处理程序始终接线，但在跟踪开启前保持休眠。
  readonly selection: SelectionState;
  readonly onSelectionChange: () => void;
  // 在 (col, row) 处派发点击——对 DOM 树进行命中测试并冒泡
  // onClick 处理函数。如果 DOM 处理函数消费了该点击则返回 true。
  // 在全屏模式之外为空操作（返回 false）（Ink.dispatchClick
  // 以 altScreenActive 为门控）。按钮字节是原始 SGR 释放
  // 码，携带用于 ClickEvent 的修饰位（shift/alt/ctrl）。
  // deferProbe：释放路径的点击将健康探测推迟到批次
  // 尾部——单个 stdin 数据块可能携带 `release → next press`，而
  // 探测在下一次按下锁存建立之前不得写入。
  readonly onClickAt: (col: number, row: number, button?: number, deferProbe?: boolean) => boolean;
  // 按下时最近可点击祖先的标识，用于多击。
  readonly onClickTargetAt?: (col: number, row: number) => DOMElement | null;
  // 在右键按下时于 (col, row) 处派发上下文菜单事件——
  // 对 DOM 树做命中测试并冒泡 onContextMenu 处理器，镜像
  // 在 mousedown 时显示的 DOM contextmenu 事件。如果有……则返回 true
  // DOM 处理函数消费了它。全屏之外无操作（返回 false）。
  // 按钮字节是原始 SGR 按下码（低两位 2 = 右键，
  // 保留修饰键位），以便处理器读取 shift/alt/ctrl。
  readonly onContextMenuAt: (col: number, row: number, button?: number) => boolean;
  // 当指针移过时派发悬停（onMouseEnter/onMouseLeave）
  // DOM 元素。为未按住任何按钮的 mode-1003 移动事件调用。
  // 全屏之外为空操作（Ink.dispatchHover 以 altScreenActive 为门控）。
  readonly onHoverAt: (col: number, row: number) => void;
  // 按指针位置路由滚轮事件：命中测试 (col, row) 并
  // 在光标下最深的滚动容器上派发 onWheel。
  // 当 onWheel 处理器消费了事件时返回 true——调用方
  // 然后跳过遗留的全局滚轮按键发出，使只有一层
  // 滚动。全屏之外为空操作（Ink 以 altScreenActive 为门控）。
  readonly onWheelAt: (
    col: number,
    row: number,
    deltaY: number,
    deltaX: number,
    button?: number,
  ) => boolean;
  // 点击时同步查找 (col, row) 处的 OSC 8 超链接
  // 时间。返回 URL 或 undefined。打开浏览器会推迟
  // MULTI_CLICK_TIMEOUT_MS，以便双击可以取消它。
  readonly getHyperlinkAt: (col: number, row: number) => string | undefined;
  // 在浏览器中打开超链接 URL。在定时器触发后调用。
  readonly onOpenHyperlink: (url: string) => void;
  // 在 (col, row) 处双击/三击按下时调用。count=2 选择
  // 光标下的单词；count=3 选择该行。Ink 读取
  // 屏幕缓冲区以查找词/行边界并修改选区，
  // 设置 isDragging=true，以便后续拖拽按单词/行扩展。
  readonly onMultiClick: (col: number, row: number, count: 2 | 3) => void;
  // 在开始文本选区的左键按下时调用（新按下、
  // 修饰键按下、休眠拖动重放）。与……一样存在于 Ink 上
  // onSelectionDrag：为手势播种需要读取屏幕缓冲区
  // 锚点单元格的 noSelect 位（方向栅栏——锚定在
  // 在 noSelect 区域内，例如侧面板列，选择该
  // 区域的文本；源自聊天的拖动继续排除它）。
  readonly onSelectionStart: (col: number, row: number) => void;
  // 在拖动移动时调用。模式感知：字符模式将焦点更新到
  // 精确单元格；词/行模式会吸附到词/行边界。需要
  // 屏幕缓冲区访问（词边界），因此位于 Ink 上，而不是这里。
  readonly onSelectionDrag: (col: number, row: number) => void;
  // 拖拽协议（DOM HTML5 拖拽子集）。在……查找拖拽目标
  // 未修改的左键按下：在 (col, row) 处最深的节点，其
  // 祖先链（含自身）携带 onDragStart 处理函数，否则为 null。
  // 非 null 时，App 会开启拖拽会话，而非文本选择 /
  // 多击。可选，以便 testing.tsx 无需为它打桩。
  readonly onDragTargetAt?: (col: number, row: number) => DOMElement | null;
  // 向捕获的拖动……派发 dragstart/dragmove/dragend DragEvent
  // 会话目标（通过其祖先冒泡）。在……之外为空操作
  // 全屏（Ink 以 altScreenActive 为门控）。与上方一样可选。
  readonly onDragDispatch?: (target: DOMElement, event: DragEvent) => void;
  // Ink 备用屏幕健康探测的手势锁存：鼠标
  // 按键被按住时（已见按下，尚未释放/重置）为 true，否则为 false。
  // Ink 不得在手势进行中写入其盲目的模式重申 / DECRQM 查询
  // ——某些模拟器在 DECSET 重新断言时重置按键跟踪，静默
  // 杀死手势的移动流。可选的，以便 testing.tsx 不需要
  // 需要为它打桩。
  readonly onPointerGestureChange?: (active: boolean) => void;
  // 当解析器捕获或释放 SGR 鼠标协议……时调用
  // 候选（不完整前缀正在进行）。这是一个协议候选
  // 锁存，而不是物理按钮锁存：它会在任何完整事件上清除
  // （鼠标或按键）、普通文本、粘贴/响应边界，或 1 秒
  // 保持截止时间。当候选……时 Ink 的健康探测不得写入
  // 进行中（在报告中途重新断言 DECSET 会破坏流）。
  readonly onProtocolCandidateChange?: (active: boolean) => void;
  // 在完整的释放/点击/拖拽尾部完成后调用。Ink 会排空一个
  // 此处延迟的备用屏幕重入——手势锁存在
  // 释放处理开始，但破坏性重入必须等待
  // 直到 dispatchClick 读取完 frontFrame（cellIsBlank、getHyperlinkAt）。
  readonly onReleaseTail?: () => void;
  // 当释放路径的点击推迟了其健康
  // 探测（deferProbe）。Ink 在此发出 skipMouseReassert 探测——在
  // 整个批次处理完毕，因此 `release → next press` 数据块绝不会
  // 看到探测写入在下次按下锁存前落地。
  readonly onClickProbe?: () => void;
  // 当 stdin 数据在超过 STDIN_RESUME_GAP_MS 的间隔后到达时调用。
  // Ink 重新声明终端模式：扩展按键报告，以及（当处于
  // 全屏）重新进入备用屏幕 + 鼠标跟踪。对……幂等
  // 终端侧。可选，因此 testing.tsx 无需打桩。
  readonly onStdinResume?: () => void;
  // 在 DECSET-1004 焦点事件时调用。Ink 探测备用屏幕/鼠标
  // 重新聚焦时的模式状态——正是 conpty 侧模式重置（DPI
  // 变化、渲染器重启）变得可观察——并自我修复。
  readonly onTerminalFocus?: (focused: boolean) => void;
  // 从 useDeclaredCursor 接收声明的原生光标位置
  // 以便 ink.tsx 在每帧后将终端光标停放在那里。
  // 在输入光标处启用 IME 组合，并让屏幕阅读器 /
  // 放大镜跟踪输入。可选的，以便 testing.tsx 不需要打桩它。
  readonly onCursorDeclaration?: CursorDeclarationSetter;
  // 通过 DOM 树派发键盘事件。对每个……调用
  // 解析后的按键，与旧式 EventEmitter 路径并列。
  readonly dispatchKeyboardEvent: (parsedKey: ParsedKey) => void;
};

// 多次点击检测阈值。500ms 是 macOS 默认值；较小的
// 位置容差允许点击之间的触控板抖动。
const MULTI_CLICK_TIMEOUT_MS = 500;
const MULTI_CLICK_DISTANCE = 1;
type ErrorOverviewProps = { readonly error: Error };
type ErrorOverviewComponent = React.ComponentType<ErrorOverviewProps>;

type State = {
  readonly error?: Error;
  readonly ErrorOverviewComponent?: ErrorOverviewComponent;
};

/**
 * App 侧的协议候选锁存输入（传给 Ink 的
 * onProtocolCandidateChange）。受门控的解析器（mouseReportingActive === true）
 * 可能会在 tokenizer 中保留一个裸 `ESC[` 开头，直到 flush 将其移入
 * mouseTailHold；在门控下，该缓冲区也呈现 SGR 报告形态。关闭的
 * 门控无法接收报告，而缺省门控（直接调用方）保留
 * 原本仅限 `ESC[<` 的测试。
 */
function hasMouseProtocolCandidate(state: KeyParseState): boolean {
  if (state.mouseTailHold !== undefined) return true;
  if (state.mouseReportingActive === true) return state.incomplete.startsWith('\x1b[');
  if (state.mouseReportingActive === false) return false;
  return state.incomplete.startsWith('\x1b[<');
}

// 所有 Ink 应用的根组件
// 它渲染 stdin 和 stdout 上下文，以便子级在需要时访问它们
// 它还处理 Ctrl+C 退出与光标可见性
export class App extends PureComponent<Props, State> {
  static displayName = 'InternalApp';
  static getDerivedStateFromError(error: Error) {
    return {
      error,
    };
  }
  override state: State = {
    error: undefined,
    ErrorOverviewComponent: undefined,
  };

  // 统计有多少组件启用了 raw 模式，以避免禁用
  // 原始模式，直到所有组件不再需要它
  rawModeEnabledCount = 0;
  // 由 detachForShutdown 锁存：退出漏斗已写入其清理
  // 因此迟到的 React commit（在漏斗结算时挂载的 useInput）
  // 不得重新进入原始模式并重新启用括号粘贴和焦点
  // 对 shell 终端的报告。
  shutdownDetached = false;
  internal_eventEmitter = new EventEmitter();
  keyParseState: KeyParseState = {
    ...INITIAL_STATE,
    // 仅能力门控——解析器一旦解码出记录就会点亮。
    win32Capable: supportsWin32InputMode(),
  };
  // 用于刷新不完整转义序列的定时器
  incompleteEscapeTimer: NodeJS.Timeout | null = null;
  // 延迟的 XTVERSION 探测（setImmediate）。卸载时清除，以便
  // 它刷新的 DA1 哨兵无法在 raw 模式关闭后落地。
  xtversionProbe: NodeJS.Immediate | null = null;
  xtversionAttempted = false;
  // 不完整序列的超时持续时间（毫秒）
  readonly NORMAL_TIMEOUT = 50; // 常规 esc 序列的短超时
  readonly PASTE_TIMEOUT = 500; // 粘贴操作的较长超时

  // 终端查询/响应派发。响应到达 stdin（由
  // parse-keypress 解析）并路由到待处理的 Promise 解析器。
  querier = new TerminalQuerier(this.props.stdout, (enabled) => this.handleSetRawMode(enabled));

  // 用于双击/三击文本选择的多击跟踪。一次点击
  // 在前一次的 MULTI_CLICK_TIMEOUT_MS 和 MULTI_CLICK_DISTANCE 之内
  // 点击会递增 clickCount；否则重置为 1。
  lastClickTime = 0;
  lastClickCol = -1;
  lastClickRow = -1;
  lastClickTarget: DOMElement | null = null;
  clickCount = 0;
  // 延迟打开超链接的定时器——若第二次点击到达则取消
  // 在 MULTI_CLICK_TIMEOUT_MS 内（因此双击超链接会选择
  // 单词而不同时打开浏览器）。DOM onClick 派发是
  // 不延迟的——它从 onClickAt 返回 true 并跳过此定时器。
  pendingHyperlinkTimer: ReturnType<typeof setTimeout> | null = null;
  /**
   * 当前按住的鼠标按钮位掩码（第 0 位 = 左键，第 1 位 = 中键，
   * 第 2 位 = 右键）。在 handleMouseEvent 的传输层中、于点击禁用门控
   * 之前更新，因此 MOSS_TUI_DISABLE_MOUSE=1 仍能维护
   * 物理按键锁存。X10 的通用释放（低位为 3）无法识别
   * 是哪个按钮结束，因此保守地清除整个集合——无
   * 按钮移动或失焦才是可靠的终止信号。
   */
  heldButtons = 0;
  /**
   * 当收到 X10 通用释放（低比特为 3）而按键仍可能处于
   * 按下状态时设置 —— 该释放不携带按键身份，因此探测
   * 会保持阻塞，直到出现可靠的终止信号（无按键移动、
   * 失焦，或识别出仍按住按键的新按下事件）。
   */
  ambiguousHeld = false;
  /**
   * 当释放、焦点移出或无按键移动在当前批次中清除了手势锁存时设置。
   * processKeysInBatch 在批次末尾而非批次中途处理延迟的
   * 备用屏幕重入/被阻塞探测——单个 stdin 块可能包含
   * `release → next press`，如果在两者之间处理，
   * 会把探测字节写入下一次手势的开启
   * 窗口。
   */
  pendingReleaseTail = false;
  /**
   * 当前批次中收到 FOCUS_IN 时设置。焦点探测（handleTerminalFocusProbe）
   * 被推迟到批次末尾，这样携带 FOCUS_IN + 按键的单个 stdin 块不会在按键
   * 锁存建立之前写出探测字节。
   */
  pendingFocusProbe = false;
  /**
   * 当 release-path 点击推迟其健康探测时设置（deferProbe）。
   * 探测在批次尾部通过 onClickProbe 触发。
   */
  pendingClickProbe = false;
  // 上一次 mode-1003 移动位置。终端已经去重到单元格
  // 粒度，但这也让我们在……时完全跳过 dispatchHover
  // 重复事件（在同一单元格拖动后释放等）。
  lastHoverCol = -1;
  lastHoverRow = -1;
  // 活动拖动会话（DOM HTML5 拖动子集）。在未修饰的
  // 在祖先链携带 onDragStart 的节点上左键按下
  // 处理器；`started` 在首次拖动移动时翻转——DOM dragstart
  // 在首次移动时触发，而不是按下时。lastCol/lastRow 跟踪最近的
  // 最近的指针位置，以便中断的会话（失焦、
  // 屏幕切换）仍可能在指针附近触发 dragend。
  dragSession: {
    target: DOMElement;
    startCol: number;
    startRow: number;
    lastCol: number;
    lastRow: number;
    started: boolean;
  } | null = null;

  /**
   * 在没有释放事件的情况下（失焦、屏幕切换、
   * 指针状态重置）结束进行中的拖拽会话：在最后已知的
   * 指针位置触发 dragend，使消费者不会留下孤立会话。
   * 从未开始的会话（按下但无移动）静默结束。
   */
  finishDragSession(): void {
    const session = this.dragSession;
    if (!session) return;
    this.dragSession = null;
    if (session.started) {
      this.props.onDragDispatch?.(
        session.target,
        new DragEvent(
          'dragend',
          session.lastCol,
          session.lastRow,
          session.startCol,
          session.startRow,
        ),
      );
    }
  }

  /**
   * 重置所有临时指针状态。当进入/退出备用屏幕以及调整大小时
   * 由 Ink 调用：矩形、悬停目标和点击
   * 链不得从上一屏幕的几何/场景泄漏到
   * 新屏幕（过期的悬停集合会抑制下一次真正的 onMouseEnter；
   * 过期的 clickCount 可能会把新屏幕上的第一次点击变成
   * 双击）。
   */
  resetPointerState(): void {
    this.clickCount = 0;
    this.lastClickTime = 0;
    this.lastClickCol = -1;
    this.lastClickRow = -1;
    this.lastClickTarget = null;
    this.lastHoverCol = -1;
    this.lastHoverRow = -1;
    // 不要在此清除指针手势锁存。几何重置
    // （调整大小、屏幕切换）会取消下面的逻辑拖拽/选择，但
    // 并不能说明物理按钮——用户可能仍
    // 按住它，而 Ink 的健康探测会写入（盲目 DECSET 重新声明，
    // DECRQM）必须保持禁止，直到确认终止信号：
    // 释放、无按键移动或失焦。在此解除锁存会让
    // 调整大小处理程序自身在手势中途的探测写入。
    this.finishDragSession();
    if (this.pendingHyperlinkTimer) {
      clearTimeout(this.pendingHyperlinkTimer);
      this.pendingHyperlinkTimer = null;
    }
    // 被屏幕切换中断的拖拽不会有释放到来——结算
    // 选择，以便触发选择即复制而不是孤立
    // 处于拖动状态且其拖动滚动定时器正在运行。
    const sel = this.props.selection;
    if (sel.isDragging) {
      finishSelection(sel);
      this.props.onSelectionChange();
    }
  }

  // 最后一个 stdin 数据块的时间戳。用于检测长间隔（tmux attach、
  // ssh 重连、笔记本唤醒）并触发终端模式重新声明。
  // 初始化为当前时间，使启动不会误触发。
  lastStdinTime = Date.now();

  // TerminalSizeContext 值，仅在尺寸变化时更新。
  // 每次 App 渲染都新建对象会重新渲染每个宽度感知
  // 消费方（MarkdownTable、CodeBlockFrame、面板几何）在每次
  // 流式帧。
  private terminalSizeValue: { columns: number; rows: number } | null = null;
  private terminalSizeFor(columns: number, rows: number): { columns: number; rows: number } {
    if (
      this.terminalSizeValue === null ||
      this.terminalSizeValue.columns !== columns ||
      this.terminalSizeValue.rows !== rows
    ) {
      this.terminalSizeValue = { columns, rows };
    }
    return this.terminalSizeValue;
  }

  // 用于必须绕过帧的控制序列的原始 stdout 写入器
  // 管线（备用屏幕进入/退出、鼠标跟踪开关、通知）。
  // 类属性（而非渲染局部闭包），以便 context 值保持
  // 稳定标识 — 每次渲染都新建函数会重新运行
  // 每帧 <AlternateScreen> 的插入副作用，翻转备用
  // 屏幕开/关。
  writeRaw = (data: string): void => {
    // 与 Ink.writeRaw 相同的锁存：现在退出漏斗拥有终端。
    if (this.shutdownDetached) return;
    if (data.includes('\x1b[?1049')) {
      logMouseDebug('stdout:1049', { len: data.length, head: data.slice(0, 60) });
    }
    this.props.stdout.write(data);
  };

  // 确定所提供的 stdin 是否支持 TTY
  isRawModeSupported(): boolean {
    return this.props.stdin.isTTY;
  }
  override render() {
    return (
      <TerminalWriteProvider value={this.writeRaw}>
        <TerminalSizeContext.Provider
          value={this.terminalSizeFor(this.props.terminalColumns, this.props.terminalRows)}
        >
          <AppContext.Provider
            value={{
              exit: this.handleExit,
              stdout: this.props.stdout,
            }}
          >
            <StdinContext.Provider
              value={{
                stdin: this.props.stdin,
                setRawMode: this.handleSetRawMode,
                isRawModeSupported: this.isRawModeSupported(),
                internal_exitOnCtrlC: this.props.exitOnCtrlC,
                internal_eventEmitter: this.internal_eventEmitter,
                internal_querier: this.querier,
              }}
            >
              <TerminalFocusProvider>
                <ClockProvider>
                  <NativeCursorContext.Provider
                    value={Boolean(this.props.stdout.isTTY && this.props.onCursorDeclaration)}
                  >
                    <CursorDeclarationContext.Provider
                      value={this.props.onCursorDeclaration ?? (() => {})}
                    >
                      {this.state.error ? (
                        this.state.ErrorOverviewComponent ? (
                          <this.state.ErrorOverviewComponent error={this.state.error} />
                        ) : (
                          <Text color="ansi:red">
                            {this.state.error.stack ?? this.state.error.message}
                          </Text>
                        )
                      ) : (
                        this.props.children
                      )}
                    </CursorDeclarationContext.Provider>
                  </NativeCursorContext.Provider>
                </ClockProvider>
              </TerminalFocusProvider>
            </StdinContext.Provider>
          </AppContext.Provider>
        </TerminalSizeContext.Provider>
      </TerminalWriteProvider>
    );
  }
  override componentDidMount() {
    // 在无障碍模式下，保持原生光标可见，供屏幕放大镜和其他工具使用
    if (this.props.stdout.isTTY && !isEnvTruthy(process.env.MOSS_TUI_ACCESSIBILITY)) {
      this.props.stdout.write(HIDE_CURSOR);
    }
  }
  override componentWillUnmount() {
    if (this.props.stdout.isTTY && this.props.ownsStdin?.() !== false) {
      this.props.stdout.write(SHOW_CURSOR);
    }
    this.detachForShutdown();
  }

  /** 释放定时器和 stdin 所有权，无需 React 卸载。 */
  detachForShutdown() {
    // 清除所有待处理的定时器
    if (this.incompleteEscapeTimer) {
      clearTimeout(this.incompleteEscapeTimer);
      this.incompleteEscapeTimer = null;
    }
    if (this.pendingHyperlinkTimer) {
      clearTimeout(this.pendingHyperlinkTimer);
      this.pendingHyperlinkTimer = null;
    }
    if (this.xtversionProbe) {
      clearImmediate(this.xtversionProbe);
      this.xtversionProbe = null;
    }
    this.querier.dispose();
    // 忽略对无法调用 setRawMode 的 stdin 句柄调用它
    if (this.isRawModeSupported()) {
      while (this.rawModeEnabledCount > 0) this.handleSetRawMode(false);
    }
    this.shutdownDetached = true;
  }
  override componentDidCatch(error: Error, errorInfo: { componentStack?: string }) {
    // 到达根边界的 #185 逃过了每个入队点
    // 保护并在 React 自身的提交内抛出（例如更新
    // 通过 effect 链接）；进程级保护永远不会看到它
    // 因为边界会消费该错误。react-reconciler 会重置
    // 在抛出前重置其嵌套更新计数器，因此清除错误
    // 会以干净的计数器重新挂载树，会话得以存活；
    // 详情写入 crash.log。每个窗口内的恢复次数有上限；
    // 超过上限时错误会进入 handleExit，而不是在……中重新挂载
    // 循环。
    if (isNestedUpdateOverflow(error)) {
      if (
        typeof errorInfo?.componentStack === 'string' &&
        (error as Error & { componentStack?: string }).componentStack === undefined
      ) {
        try {
          (error as Error & { componentStack?: string }).componentStack = errorInfo.componentStack;
        } catch {
          // Frozen error object — the boundary stack is best-effort.
        }
      }
      if (shouldRecoverBoundaryOverflow()) {
        logError(
          new Error(
            'Recovered from React nested-update overflow (#185) at the root boundary - the UI remounts (widget state resets; session data is intact). Full detail in crash.log.',
          ),
        );
        try {
          appendCrashLog(serializeCrashDetail(error));
        } catch {
          // Diagnostics must never break the recovery itself.
        }
        // 由此触发的重新挂载是一次恢复，而非启动：屏幕
        // 层读取该标记以保持仅启动时界面（引导）
        // 已关闭，因此用户回到对话中。
        noteBoundaryRecoveryRemount();
        this.setState({ error: undefined });
        return;
      }
    }
    if (!this.state.ErrorOverviewComponent) {
      void import('./ErrorOverview')
        .then((mod) => {
          if (!this.shutdownDetached && this.state.error) {
            this.setState({ ErrorOverviewComponent: mod.ErrorOverview });
          }
        })
        .catch(() => {
          // Fallback plain-text error rendering stays in place.
        });
    }
    // 渲染出错的默认处置：把错误留在屏幕上、进程保活。
    //
    // TUI 是前台全屏应用，"出错就结束进程"等于把用户的终端窗口关掉（用户在
    // 调整窗口大小时就撞到过这条路径：resize 触发 #185 → 恢复额度耗尽 →
    // handleExit → 终端消失）。改成渲染错误页后，屏幕上有栈、有提示，用户
    // 可以自己按 ctrl+c 退出，会话数据也不丢。
    // 需要"fail loud 立即退出"时设 MOSS_TUI_FAIL_FAST=1。
    try {
      appendCrashLog(serializeCrashDetail(error));
    } catch {
      // 诊断写入失败不得改变处置方式。
    }
    logError(
      new Error(
        'Render error captured at the root boundary — the TUI stays alive with the error on screen (press ctrl+c to exit). Full detail in crash.log.',
      ),
    );
    if (process.env.MOSS_TUI_FAIL_FAST === '1') {
      this.handleExit(error);
    }
  }
  scheduleXtversionProbe = (): void => {
    if (this.xtversionAttempted || this.xtversionProbe !== null) return;
    this.xtversionProbe = setImmediate(() => {
      this.xtversionProbe = null;
      if (this.rawModeEnabledCount === 0 || this.querier.isSuspended) return;
      void Promise.all([this.querier.send(xtversion()), this.querier.flush()]).then(([r]) => {
        // 交接可能在其哨兵之前暂停并排空此批次。
        // 应答隔离结束后保持其可重试。
        if (this.querier.isSuspended) return;
        this.xtversionAttempted = true;
        if (r) {
          setXtversionName(r.name);
          logForDebugging(`XTVERSION: terminal identified as "${r.name}"`);
        } else {
          logForDebugging('XTVERSION: no reply (terminal ignored query)');
        }
      });
    });
  };

  handleSetRawMode = (isEnabled: boolean): void => {
    const { stdin } = this.props;
    if (this.props.ownsStdin?.() === false) {
      this.rawModeEnabledCount = 0;
      stdin.removeListener('readable', this.handleReadable);
      return;
    }
    if (!this.isRawModeSupported()) {
      if (stdin === process.stdin) {
        throw new Error(
          'Raw mode is not supported on the current process.stdin, which Ink uses as input stream by default.\nRead about how to prevent this error on https://github.com/vadimdemedes/ink/#israwmodesupported',
        );
      } else {
        throw new Error(
          'Raw mode is not supported on the stdin provided to Ink.\nRead about how to prevent this error on https://github.com/vadimdemedes/ink/#israwmodesupported',
        );
      }
    }
    // 仅一次：每次 setEncoding() 都会换入新的 StringDecoder 并丢弃
    // 从上一个块仍缓冲的半个 CJK 字符（#1227）。
    if (stdin.readableEncoding !== 'utf8') stdin.setEncoding('utf8');
    if (isEnabled) {
      // 借用方稍后禁用时发现计数为 0 并直接返回。
      if (this.shutdownDetached) return;
      // 确保原始模式仅启用一次
      if (this.rawModeEnabledCount === 0) {
        // 在添加我们自己的可读处理器之前，停止早期输入捕获。
        // 两者使用相同的 stdin 'readable' + read() 模式，因此它们不能
        // 共存——我们的处理器会在 Ink 的处理器看到之前排空 stdin。
        // 缓冲的文本通过 consumeEarlyInput() 为 REPL.tsx 保留。
        stopCapturingEarlyInput();
        stdin.ref();
        stdin.setRawMode(true);
        stdin.addListener('readable', this.handleReadable);
        // 启用括号粘贴模式
        this.props.stdout.write(EBP);
        // 启用终端焦点报告（DECSET 1004）
        this.props.stdout.write(EFE);
        // 启用扩展按键报告，使 ctrl+shift+<letter> 能
        // 与 ctrl+<letter> 区分开。在原生 Windows 上使用
        // 改用 win32-input-mode：那里的 kitty/modifyOtherKeys 从不
        // 给 Enter 附加修饰键（microsoft/terminal#530），因此
        // Shift+Enter 仅作为 win32 INPUT_RECORD 可见
        // （issue #147）。在其他地方，同时写入 kitty 栈压入
        // (CSI >1u) 和 xterm modifyOtherKeys 级别 2 (CSI >4;2m) ——
        // 终端会遵循它们所实现的任一方式（tmux 只接受
        // 后者）。
        if (supportsWin32InputMode()) {
          this.props.stdout.write(ENABLE_WIN32_INPUT_MODE);
        } else if (supportsExtendedKeys()) {
          this.props.stdout.write(ENABLE_KITTY_KEYBOARD);
          this.props.stdout.write(ENABLE_MODIFY_OTHER_KEYS);
        }
        // 探测终端身份。XTVERSION 可在 SSH 下存活（查询/回复
        // 经由 pty），与 TERM_PROGRAM 不同。用于滚轮滚动基础
        // 环境变量缺失时的检测。即发即忘：DA1
        // 哨兵限定了往返时间，而如果终端忽略该
        // 查询时，flush() 仍会完成且 name 保持 undefined。
        // 延迟到下一个 tick，以便它在当前同步……之后触发
        // 初始化序列完成——避免与备用屏幕/鼠标交错
        // 同一渲染周期中可能发生的跟踪启用写入。
        this.scheduleXtversionProbe();
      }
      this.rawModeEnabledCount++;
      return;
    }

    // 清理可能与 App 卸载竞争，而卸载已排空每个借用者。
    if (this.rawModeEnabledCount === 0) return;

    // 仅当没有组件仍在使用 raw 模式时才禁用它
    if (--this.rawModeEnabledCount === 0) {
      this.props.stdout.write(DISABLE_MODIFY_OTHER_KEYS);
      this.props.stdout.write(DISABLE_KITTY_KEYBOARD);
      // 对从未进入 win32-input-mode 的终端为空操作
      this.props.stdout.write(DISABLE_WIN32_INPUT_MODE);
      // 禁用终端焦点报告（DECSET 1004）
      this.props.stdout.write(DFE);
      // 禁用括号粘贴模式
      this.props.stdout.write(DBP);
      stdin.setRawMode(false);
      stdin.removeListener('readable', this.handleReadable);
      stdin.unref();
    }
  };

  // 用于刷新不完整转义序列的辅助函数
  flushIncomplete = (): void => {
    // 清除定时器引用
    this.incompleteEscapeTimer = null;

    // 仅当存在不完整序列时才继续
    if (!this.keyParseState.incomplete) return;

    // 全屏：如果 stdin 有数据在等待，那几乎肯定是
    // 缓冲序列的延续（例如在……之后的 `[<64;74;16M`
    // 孤立 ESC）。Node 的事件循环在 poll 阶段之前运行 timers 阶段
    // 阶段，因此当繁重渲染阻塞事件循环超过 50ms 时，该定时器
    // 在排队的 readable 事件之前触发，即使字节已经
    // 已缓冲。重新设置而不是刷新：handleReadable 会
    // 接着排空 stdin 并清除此定时器。防止虚假的
    // Escape 键与丢失的滚动事件。
    if (this.props.stdin.readableLength > 0) {
      this.incompleteEscapeTimer = setTimeout(this.flushIncomplete, this.NORMAL_TIMEOUT);
      return;
    }

    // 将不完整内容作为刷新操作处理（input=null）
    // 这复用了所有现有的解析逻辑
    this.processInput(null);
  };

  // 通过解析器处理输入并处理结果
  processInput = (input: string | Buffer | null): void => {
    // SGR 头部声明来源（ADR-0007 D2）——唯一的注入点。
    // 每个数据块都重新读取 Ink 的实时 altScreenMouseTracking，因为
    // <AlternateScreen> 在挂载/卸载时翻转它；过期的值会
    // 要么吞掉字面输入（过期的 true），要么泄漏报告头
    // （过期的 false）。渲染器查找镜像 <AlternateScreen> 的
    // instances.get() 解析；无渲染器 → false（内联 / 无
    // 鼠标跟踪 → 预检查行为）。
    const renderer =
      instances.get(this.props.stdout) ??
      (instances.size === 1 ? instances.values().next().value : undefined);
    // 宿主注入的查询证据（#1142 模式）：解析器只认领
    // 当匹配预期类型的查询时，终端响应尾部
    // 确实在等待答案。这是实时查询生命周期，
    // 不是近期窗口——已结算的查询立即停止授权。
    // 每次调用注入——newState 替换整个状态对象，因此一个
    // 只存储一次的值会过期。对解析器只读。
    const terminalExpectedResponseTypes = [...this.querier.pendingResponseTypes];
    // 两个宿主证据通道搭载同一个状态快照，因此一次
    // processInput 无法看到一侧证据而没有
    // 彼此。使用我们的状态机解析输入。
    const prevState: KeyParseState = {
      ...this.keyParseState,
      mouseReportingActive: renderer?.isAltScreenMouseTracking === true,
      terminalExpectedResponseTypes,
    };
    const [keys, newState] = parseMultipleKeypresses(prevState, input);
    // 手势锁存：解析器捕获的 SGR 鼠标前缀（mouseTailHold
    // 转换到某个值，或分词器的 `incomplete` 缓冲区
    // 以 SGR 前缀开头）是鼠标事件的字节级证据
    // 进行中——可能是物理按键已按下的按下事件。
    // 当报告仍在传输时，Ink 的健康探测不得写入。
    // 这是协议候选锁存，而非物理按键锁存：
    // 它在任何完整事件（鼠标或按键）、普通文本时清除，
    // 粘贴/响应边界，或 1s 保持截止时间——参见 ink.tsx 的
    // 参见 setProtocolCandidateActive 了解完整约定。
    // 候选状态是两种信号的或：锁存保持活动
    // 当保持或带 SGR 前缀的不完整缓冲区任一仍存在时——
    // 刷新可以将前缀从 `incomplete` 移入 `mouseTailHold`
    // （或返回），并且将任一转换单独视为下降沿
    // 会在报告中途丢弃锁存。
    const hadCandidate = hasMouseProtocolCandidate(prevState);
    const hasCandidate = hasMouseProtocolCandidate(newState);
    if (!hadCandidate && hasCandidate) {
      this.props.onProtocolCandidateChange?.(true);
    } else if (hadCandidate && !hasCandidate) {
      this.props.onProtocolCandidateChange?.(false);
      // 候选下降沿（超时、响应、粘贴边界、
      // 完成）：被候选阻塞的探测/重入可能是
      // 待处理的 — 调度批次末排空。排空会重新检查
      // 锁存状态，因此因按下完成而落选的候选
      // （现在保持物理锁存）保持安全。
      this.pendingReleaseTail = true;
    }
    this.keyParseState = newState;

    // 在单次 discreteUpdates 调用中处理所有按键，以防止
    // 当大量按键同时到达时出现 "Maximum update depth exceeded" 错误
    // （例如来自粘贴操作或快速按住按键）。
    // 这会批量处理来自 handleInput 和所有 useInput 的状态更新
    // 监听器在一个高优先级更新上下文中一起处理。
    if (keys.length > 0) {
      reconciler.discreteUpdates(processKeysInBatch, this, keys, undefined, undefined);
    }

    // 如果有不完整的转义序列，设置定时器刷新它们
    if (this.keyParseState.incomplete) {
      // 先取消任何现有定时器
      if (this.incompleteEscapeTimer) {
        clearTimeout(this.incompleteEscapeTimer);
      }
      // win32Paste.active：经典……上的分解括号粘贴
      // conhost（标记作为 win32 按键记录到达）得到相同的
      // 长宽限期作为 token 级粘贴 —— 粘贴中途刷新会
      // 提前终结，并将剩余主体转为真实按键。
      const inPaste =
        this.keyParseState.mode === 'IN_PASTE' || this.keyParseState.win32Paste?.active === true;
      this.incompleteEscapeTimer = setTimeout(
        this.flushIncomplete,
        inPaste ? this.PASTE_TIMEOUT : this.NORMAL_TIMEOUT,
      );
    }
  };
  handleReadable = (): void => {
    if (this.props.ownsStdin?.() === false) return;
    // 检测长 stdin 间隔（tmux attach、ssh 重连、笔记本唤醒）。
    // 终端可能已重置 DEC 私有模式；重新声明鼠标
    // 跟踪。一个 Date.now() 覆盖此 readable 事件中的所有块。
    const now = Date.now();
    const resumedAfterGap = now - this.lastStdinTime > STDIN_RESUME_GAP_MS;
    this.lastStdinTime = now;
    try {
      let chunk;
      while ((chunk = this.props.stdin.read() as string | null) !== null) {
        // 处理输入块
        this.processInput(chunk);
      }
    } catch (error) {
      // 在 Bun 中，流 'readable' 处理程序内未捕获的抛出可能
      // 永久卡死流：数据留在缓冲区，且 'readable'
      // 永不重新发出。在此捕获确保流保持健康，以便
      // 后续按键仍会被交付。
      logError(error);

      // 重新附加监听器，以防异常将其分离。
      // Bun 可能在出错后移除监听器；没有这一步，
      // 会话会永久冻结（stdin 读取器已死，事件循环仍存活）。
      const { stdin } = this.props;
      if (
        this.rawModeEnabledCount > 0 &&
        !stdin.listeners('readable').includes(this.handleReadable)
      ) {
        logForDebugging(
          'handleReadable: re-attaching stdin readable listener after error recovery',
          {
            level: 'warn',
          },
        );
        stdin.addListener('readable', this.handleReadable);
      }
    }
    // 仅在此批次解析之后触发 resume 钩子。当第一个
    // 间隙后输入是 SGR 鼠标按下时，物理按钮已经
    // 按下——但按下只会到达 handleMouseEvent（它会接合
    // Ink 的手势锁存）位于上方的 processInput 内。在……之前触发
    // 读取循环会让 reassertTerminalModes 写入其盲
    // 在按下中途重新声明 ENABLE_MOUSE_TRACKING，会重置按钮
    // 在 WezTerm/xterm.js 系列模拟器上启用跟踪，并静默终止
    // 手势的运动流。
    if (resumedAfterGap) {
      this.props.onStdinResume?.();
    }
  };
  handleInput = (input: string | undefined): void => {
    // 按 Ctrl+C 退出
    if (input === '\x03' && this.props.exitOnCtrlC) {
      this.handleExit();
    }
  };
  handleExit = (error?: Error): void => {
    if (this.isRawModeSupported()) {
      this.handleSetRawMode(false);
    }
    this.props.onExit(error);
  };
  handleTerminalFocus = (isFocused: boolean): void => {
    // setTerminalFocused 通知订阅者：TerminalFocusProvider（context）
    // 和 Clock（间隔速度）—— 无需 App setState。
    setTerminalFocused(isFocused);
  };
  /**
   * 在外部重置或 SIGCONT 之后重新声明所拥有的 raw 模式。当
   * 作业停止时，shell 拥有该 tty 并将其留在自己的 cooked
   * 模式中；作业恢复时应当恢复其 termios。
   * 可读监听器在停止后仍然存活，因此只需恢复 termios 标志——
   * 有意不通过 handleSetRawMode，否则会重复计算
   * raw 模式请求并重新添加监听器。
   *
   * 不设 `stdin.isRaw` 守卫：Node 将该标志作为普通属性缓存在
   * 流上，因此即使 shell 已在我们背后重置 termios，它仍读出 `true`。
   * `setRawMode(true)` 是幂等的 ioctl。
   */
  reassertRawMode = (): void => {
    if (
      this.props.ownsStdin?.() === false ||
      this.shutdownDetached ||
      this.rawModeEnabledCount === 0 ||
      !this.isRawModeSupported()
    ) {
      return;
    }
    this.props.stdin.setRawMode(true);
  };
}

// 在单个离散更新上下文中处理所有按键的辅助函数。
// discreteUpdates expects (fn, a, b, c, d) -> fn(a, b, c, d)
function processKeysInBatch(
  app: App,
  items: ParsedInput[],
  _unused1: undefined,
  _unused2: undefined,
): void {
  // 鼠标链诊断：每个已解析的鼠标事件和
  // 滚轮事件通过。此处日志为空 = 终端从未发送
  // 这些序列（跟踪模式、ConPTY），而非应用内丢失。
  if (process.env.MOSS_TUI_DEBUG_MOUSE) {
    for (const item of items) {
      if (item.kind === 'mouse') {
        logMouseDebug('mouse arrive', {
          button: item.button,
          action: item.action,
          col: item.col,
          row: item.row,
          clicksDisabled: isMouseClicksDisabled(),
        });
      } else if (item.kind === 'key' && (item.name === 'wheelup' || item.name === 'wheeldown')) {
        logMouseDebug('wheel arrive', { name: item.name });
      } else if (item.kind === 'key') {
        logMouseDebug('key arrive', {
          name: item.name,
          seq: (item.sequence ?? '').slice(0, 10),
        });
      }
    }
  }
  // 更新交互时间，用于通知超时跟踪。
  // 此函数由中央输入处理器调用，以避免存在多个
  // 可能导致竞态条件和输入丢失的 stdin 监听器。
  // 终端响应（kind: 'response'）是自动的，不是用户输入。
  // Mode-1003 无按键移动也被排除——被动的光标漂移
  // 而非参与度（否则会抑制空闲通知并推迟清理工作）。
  if (
    items.some(
      (i) =>
        i.kind === 'key' ||
        (i.kind === 'mouse' && !((i.button & 0x20) !== 0 && (i.button & 0x03) === 3)),
    )
  ) {
    updateLastInteractionTime();
  }
  for (let i = 0; i < items.length; i++) {
    const item = items[i]!;
    // 终端响应（DECRPM、DA1、OSC 回复等）不是用户
    // 输入——将它们路由给查询器以解决待处理 promise。
    if (item.kind === 'response') {
      app.querier.onResponse(item.response);
      continue;
    }

    // 鼠标点击/拖动事件更新选区状态（仅全屏）。
    // 终端发送从 1 开始索引的 col/row；转换为从 0 开始索引以供
    // 屏幕缓冲区。按钮位 0x20 = 拖动（按住按钮时的移动）。
    // 处理每个无按钮移动边界：一个 stdin 中的 A→外部→A
    // 数据块必须发出离开/重新进入，使提示停留重新计时。无动作的移动
    // 通过 dispatchHover 的每根无兴趣矩形保持廉价，而
    // 完全相同的单元格重复会被 handleMouseEvent 的坐标检查丢弃。
    if (item.kind === 'mouse') {
      handleMouseEvent(app, item);
      continue;
    }
    const sequence = item.sequence;

    // 处理终端焦点事件（DECSET 1004）
    if (sequence === FOCUS_IN) {
      app.handleTerminalFocus(true);
      // 重新聚焦是终端侧……之后第一个可观察时刻
      // 模式重置（conpty 在 DPI 移动时丢弃 1049/鼠标，渲染器
      // 重启、窗口吸附）：探测并自愈。推迟到
      // 批次尾部 — 单个 stdin 块可以携带 FOCUS_IN +
      // 按压，且探测不得在按压锁存之前写入
      // 已建立。
      app.pendingFocusProbe = true;
      const event = new TerminalFocusEvent('terminalfocus');
      app.internal_eventEmitter.emit('terminalfocus', event);
      continue;
    }
    if (sequence === FOCUS_OUT) {
      app.handleTerminalFocus(false);
      // 手势锁存：失焦意味着不会有针对……的释放事件到达
      // 按住的按钮（在窗口外释放或被……吞掉
      // 操作系统）— 清除保持的按钮集合，以便健康探测可以写入
      // 再次。
      app.heldButtons = 0;
      app.ambiguousHeld = false;
      app.props.onPointerGestureChange?.(false);
      // 拖动协议：焦点丢失也会使进行中的拖动会话成为孤儿
      // 会话 —— 像……一样用 dragend（若已开始）结算它
      // 下方的选择恢复。
      app.finishDragSession();
      // 防御性处理：如果我们丢失了释放事件（鼠标在外部释放
      // 终端窗口——一些模拟器会丢弃它而不是捕获
      // 指针），focus-out 是拖拽正在……的下一个可观察信号
      // 结束。否则，拖拽滚动的计时器会运行到滚动
      // 触及边界。
      if (app.props.selection.isDragging) {
        finishSelection(app.props.selection);
        app.props.onSelectionChange();
      }
      // 安全边界：将该批次标记为在批次……时延迟排空
      // 尾部（而非批次中途 —— 参见 release 的 finally）。
      app.pendingReleaseTail = true;
      const event = new TerminalFocusEvent('terminalblur');
      app.internal_eventEmitter.emit('terminalblur', event);
      continue;
    }

    // 故障保护：如果我们收到输入，终端必定已聚焦
    if (!getTerminalFocused()) {
      setTerminalFocused(true);
    }

    // 滚轮键携带指针位置（SGR/X10 col/row）。路由
    // 位置优先：如果指针下是滚动容器，其
    // onWheel 消费该事件，而旧版全局按键绑定路径
    // 从不触发——恰好一层滚动。没有坐标的事件
    // （滚轮不应发生）或在非滚动区域上落
    // 传递到正常输入路径（Chat 会滚动 transcript）。
    // 在交接后抑制窗口期间跳过：终端
    // 重放突发可能包含鼠标滚轮片段，而 use-input 的
    // 瓶颈点永远不会看到此处消费的事件。
    if (
      (item.name === 'wheelup' ||
        item.name === 'wheeldown' ||
        item.name === 'wheelleft' ||
        item.name === 'wheelright') &&
      item.mouseCol !== undefined &&
      item.mouseRow !== undefined &&
      !isInputSuppressed()
    ) {
      const step = item.name === 'wheelup' || item.name === 'wheelleft' ? -3 : 3;
      const deltaY = item.name === 'wheelup' || item.name === 'wheeldown' ? step : 0;
      const deltaX = item.name === 'wheelleft' || item.name === 'wheelright' ? step : 0;
      const consumed = app.props.onWheelAt(
        item.mouseCol,
        item.mouseRow,
        deltaY,
        deltaX,
        item.mouseButton,
      );
      if (consumed) {
        logMouseDebug('wheel routed by position', {
          col: item.mouseCol,
          row: item.mouseRow,
          deltaY,
          deltaX,
          name: item.name,
        });
        continue;
      }
    }
    app.handleInput(sequence);
    const event = new InputEvent(item);
    app.internal_eventEmitter.emit('input', event);

    // 也通过 DOM 树派发，以便 onKeyDown 处理程序触发。
    app.props.dispatchKeyboardEvent(item);
  }

  // 批次尾部：若……则排空延迟的备用屏重入 / 阻塞探测
  // 任何释放、失焦或无按键移动清除了手势锁存
  // 在此批次期间。排空被推迟到批次尾部，使单个
  // 携带 `release → next press` 的 stdin 数据块不会写入探测字节
  // 进入下一个手势的开启窗口。
  if (app.pendingReleaseTail) {
    app.pendingReleaseTail = false;
    app.props.onReleaseTail?.();
  }
  // 聚焦探测也推迟到批次尾部：单个 stdin 块
  // 可能携带 FOCUS_IN + 按下，且探测不得在……之前写入
  // 按下锁存已建立。
  if (app.pendingFocusProbe) {
    app.pendingFocusProbe = false;
    app.props.onTerminalFocus?.(true);
  }
  // 通过 deferProbe 延迟的释放点击探针在批次尾部触发。
  if (app.pendingClickProbe) {
    app.pendingClickProbe = false;
    app.props.onClickProbe?.();
  }
}

/** 为测试而导出。会修改 app.props.selection 及 click/hover 状态。 */
function handleMouseEvent(app: App, m: ParsedMouse): void {
  const sel = app.props.selection;
  // 终端坐标从 1 开始；屏幕缓冲区从 0 开始。钳制到
  // 当前帧的尺寸：调整大小（或终端报告
  // 陈旧位置）可能投递屏幕缓冲区之外的坐标，
  // 且选择/超链接读取假定单元格在界内。
  const col = Math.max(0, Math.min(m.col - 1, app.props.terminalColumns - 1));
  const row = Math.max(0, Math.min(m.row - 1, app.props.terminalRows - 1));
  const baseButton = m.button & 0x03;

  // 传输层按钮状态：在……之前跟踪按住的按钮
  // 点击禁用门控，因此 MOSS_TUI_DISABLE_MOUSE=1 仍维护
  // 物理锁存（按住按键时探测不得写入，即使
  // 点击已禁用）。SGR 将按钮身份编码在低 2 位中；
  // X10 的通用释放（低两位为 3）无法确定是哪个按钮结束，
  // 因此它保守地进入歧义按住状态——探测保持
  // 阻塞直到可靠的终止信号（无按钮移动、
  // 失焦，或识别出仍按住按钮的新按下）。
  const wasLatched = app.heldButtons !== 0 || app.ambiguousHeld;
  if (m.action === 'press') {
    if ((m.button & 0x20) !== 0 && baseButton === 3) {
      // Mode-1003 无按键移动：没有按住的按钮。
      app.heldButtons = 0;
      app.ambiguousHeld = false;
    } else {
      // 真实按下：将按钮加入按住集合。
      app.heldButtons |= 1 << baseButton;
      app.ambiguousHeld = false;
    }
  } else {
    // 释放：SGR 编码被释放的按钮；X10 的通用释放
    // （低 3 位）无法识别是哪个按钮结束——保守地
    // 保持探测阻塞（ambiguous-held）直到可靠的
    // 终止信号到达。
    if (baseButton === 3) {
      app.heldButtons = 0;
      app.ambiguousHeld = true;
    } else {
      app.heldButtons &= ~(1 << baseButton);
    }
  }
  const isLatched = app.heldButtons !== 0 || app.ambiguousHeld;
  app.props.onPointerGestureChange?.(isLatched);
  // 下降沿（锁存 → 未锁存）是恢复边界：安排一次
  // 批次末排空，即使下面的点击策略会消费或跳过
  // 该事件——待处理的探针/重新进入恢复不得依赖点击
  // 策略。排空本身会在批次尾部重新检查锁存状态，
  // 使 `release → next press` 块保持安全。
  if (wasLatched && !isLatched) {
    app.pendingReleaseTail = true;
  }

  // 允许禁用点击处理而保留滚轮滚动（它走
  // 通过键位系统作为 'wheelup'/'wheeldown' 处理，而非此处）。
  if (isMouseClicksDisabled()) return;
  if (m.action === 'press') {
    if ((m.button & 0x20) !== 0 && baseButton === 3) {
      // 没有按住按钮的 mode-1003 移动。派发 hover；跳过
      // 此处理器的其余部分（无选区，无点击计数副作用）。
      // 丢失释放恢复：isDragging=true 时无按键移动意味着
      // 释放在终端窗口外发生（iTerm2 不会
      // 在窗口边界外捕获指针，因此 SGR 'm' 永远不会
      // 到达）。在此完成选择，以便触发 copy-on-select。该
      // FOCUS_OUT 处理函数覆盖“切换应用”情况，但不覆盖“释放
      // 越过边缘又回来”——而 tmux 会丢弃焦点事件，除非
      // 设置了 `focus-events on`，因此这是更可靠的信号。
      if (sel.isDragging) {
        finishSelection(sel);
        app.props.onSelectionChange();
      }
      // 上方传输层已清除 heldButtons/ambiguousHeld
      // 并触发了 onPointerGestureChange — 此处不重复解锁。
      // 拖动协议：拖动会话期间的无按钮移动意味着
      // 释放被丢弃（指针离开窗口）— 稳定
      // 在悬停路径接管前的会话。
      app.finishDragSession();
      // 安全边界：将该批次标记为在批次……时延迟排空
      // 尾部（而非批次中途 —— 参见 release 的 finally）。
      app.pendingReleaseTail = true;
      if (col === app.lastHoverCol && row === app.lastHoverRow) return;
      app.lastHoverCol = col;
      app.lastHoverRow = row;
      app.props.onHoverAt(col, row);
      return;
    }
    // X10 无法报告释放。在已捕获的……之后的新按钮按下
    // 拖拽因此是旧手势已……的第一个可靠证据
    // 结束；在此按下能开启替换会话之前结算它。
    // 同样的回退对格式错误/重复的 SGR 流无害。
    if ((m.button & 0x20) === 0 && app.dragSession) {
      app.finishDragSession();
    }
    // 按住按钮状态在上方传输层更新（在
    // 点击禁用的门控）；此处无需单独的锁存调用。
    if (baseButton !== 0) {
      // 非左键按下会打断多击链。
      app.clickCount = 0;
      // 右键按压触发 contextmenu（DOM 语义：
      // 菜单在 mousedown 时显示，而非释放时）。在……之前分发
      // 返回，使命中测试看到指针所在的帧
      // 结束；该行自己的处理器决定焦点是否跟随。
      // 右键拖动（移动位）是选择手势，而非菜单
      // —— 跳过它。
      if (baseButton === 2 && (m.button & 0x20) === 0) {
        app.props.onContextMenuAt(col, row, m.button);
      }
      return;
    }
    if ((m.button & 0x20) !== 0) {
      // 拖动协议移动：活动拖动会话拥有该手势 —
      // 首次移动触发 dragstart（DOM：dragstart 在首次
      // 移动，而非按压），然后是 dragmove。选择拖动被跳过
      // 完全（此次按下从未运行 startSelection）。
      const session = app.dragSession;
      if (session) {
        // 锚点单元格豁免（与 selection.ts 一致）：移动
        // 在拖动开始前位于按下单元格处属于手部抖动 ——
        // 保持会话休眠，使释放解析为普通
        // 点击路径（且输入的双击检测器看到
        // 按下）。没有它，触控板/1002 终端会把
        // 不稳定的点击变成 1 格拖拽选择。
        if (!session.started && col === session.startCol && row === session.startRow) {
          return;
        }
        session.lastCol = col;
        session.lastRow = row;
        if (!session.started) {
          session.started = true;
          app.props.onDragDispatch?.(
            session.target,
            new DragEvent('dragstart', col, row, session.startCol, session.startRow, {
              button: m.button,
            }),
          );
        }
        app.props.onDragDispatch?.(
          session.target,
          new DragEvent('dragmove', col, row, session.startCol, session.startRow, {
            button: m.button,
          }),
        );
        return;
      }
      // 拖拽移动：模式感知扩展（字符/单词/行）。onSelectionDrag
      // 内部调用 notifySelectionChange——不需要额外的 onSelectionChange。
      app.props.onSelectionDrag(col, row);
      return;
    }
    // 仅 mode-1002 终端的丢失释放回退：新的按下
    // 而 isDragging=true 意味着先前的释放被丢弃（光标
    // 离开了窗口）。完成该选择，以便触发 copy-on-select
    // 在 startSelection/onMultiClick 覆盖它之前。Mode-1003 终端
    // 反而会命中上方的无按钮移动恢复，因此这很少见。
    if (sel.isDragging) {
      finishSelection(sel);
      app.props.onSelectionChange();
    }
    // 拖动协议：在节点上未按修饰键的左键按下，该节点
    // 祖先链携带 onDragStart 处理器则开启拖动
    // 会话，而不是文本选择/多击。修饰键位
    // （0x04 shift / 0x08 alt / 0x10 ctrl）保留基线选择
    // 手势——它们绝不劫持。会话保持休眠，直到
    // 首次拖拽移动；没有移动的按下+释放会解析为
    // 释放时作为普通点击（参见释放分支）。
    if (app.props.onDragTargetAt && (m.button & 0x1c) === 0) {
      const dragTarget = app.props.onDragTargetAt(col, row);
      if (dragTarget) {
        app.dragSession = {
          target: dragTarget,
          startCol: col,
          startRow: row,
          lastCol: col,
          lastRow: row,
          started: false,
        };
        // 拖动按下不得进入多击链。
        app.clickCount = 0;
        return;
      }
    }
    // 修饰键按下（shift/alt/ctrl）用于扩展选择
    // 手势——Shift+click 通过点击路径扩展输入选择
    // 路径，绝不是双击选词。中断多击
    // 链：500ms/1 单元格窗口内的两次 Shift+click 必须
    // 不触发 onMultiClick（屏幕词选择会吞掉点击
    // 分发并覆盖剪贴板）。
    if ((m.button & 0x1c) !== 0) {
      app.clickCount = 0;
      app.lastClickTime = 0;
      app.lastClickCol = -1;
      app.lastClickRow = -1;
      // 不要立即重新播种链：Shift+click 后跟随
      // 同一单元格中的普通点击必须仍是两次单击。
      app.props.onSelectionStart(col, row);
      sel.lastPressHadAlt = (m.button & 0x08) !== 0;
      app.props.onSelectionChange();
      return;
    }
    // 新的左键按下。在此处检测多次点击（而不是释放时），以便
    // 词/行高亮立即出现，且后续拖动可以
    // 像原生 macOS 那样按词/行扩展。先前在……上检测
    // 释放，这意味着 (a) 单词高亮前有可见延迟
    // 以及 (b) 双击+拖拽落到字符模式选择。
    const now = Date.now();
    const target = app.props.onClickTargetAt?.(col, row) ?? null;
    const nearLast =
      now - app.lastClickTime < MULTI_CLICK_TIMEOUT_MS &&
      target === app.lastClickTarget &&
      Math.abs(col - app.lastClickCol) <= MULTI_CLICK_DISTANCE &&
      Math.abs(row - app.lastClickRow) <= MULTI_CLICK_DISTANCE;
    app.clickCount = nearLast ? app.clickCount + 1 : 1;
    app.lastClickTime = now;
    app.lastClickCol = col;
    app.lastClickRow = row;
    app.lastClickTarget = target;
    if (app.clickCount >= 2) {
      // 取消第一次点击留下的任何待处理超链接打开——这是
      // 双击，而非对链接的单击。
      if (app.pendingHyperlinkTimer) {
        clearTimeout(app.pendingHyperlinkTimer);
        app.pendingHyperlinkTimer = null;
      }
      // 四击及以上点击的上限为 3（行选择）。
      const count = app.clickCount === 2 ? 2 : 3;
      app.props.onMultiClick(col, row, count);
      return;
    }
    app.props.onSelectionStart(col, row);
    // SGR 位 0x08 = alt（xterm.js 在此接入 altKey，而不是 metaKey——参见
    // 下方超链接打开防护处的注释）。在 macOS 上 xterm.js，
    // 收到 alt 意味着 macOptionClickForcesSelection 为 OFF（否则
    // xterm.js 本会为原生选择消费该事件）。
    sel.lastPressHadAlt = (m.button & 0x08) !== 0;
    app.props.onSelectionChange();
    return;
  }

  // 释放：先结算已捕获的组件拖拽，再按原始……过滤
  // 低位按键位。一些终端将释放编码为 button=3（旧版
  // "无按钮"）或保留移动位。已开始的会话仍需要
  // dragend；休眠的按下仍需要其普通点击重放。
  // 按住按钮状态在上方的传输层更新（在
  // 点击禁用门控之前）；释放分支只处理选区/点击
  // 策略。
  try {
    let replayedDormantDrag = false;
    if (app.dragSession) {
      const session = app.dragSession;
      app.dragSession = null;
      if (session.started) {
        app.props.onDragDispatch?.(
          session.target,
          new DragEvent('dragend', col, row, session.startCol, session.startRow, {
            button: m.button,
          }),
        );
        return;
      }
      app.props.onSelectionStart(col, row);
      replayedDormantDrag = true;
    }
    // 经典 X10 将每次释放编码为低位 3。如果左键选区
    // 活跃时，将该通用释放与之配对，并继续走正常的
    // 点击/选区尾部；无关的中键/右键释放没有活动的
    // 选择并保持惰性。
    if (baseButton !== 0 && !replayedDormantDrag && !sel.isDragging) return;
    finishSelection(sel);
    // 注意：与旧的基于释放的检测不同，我们不会重置 clickCount
    // 在拖拽后释放时。这与 NSEvent.clickCount 语义一致：
    // 中间的拖动不会打断点击链。实际好处：
    // 有意双击期间的触控板抖动（press→wobble→release
    // →press）现在正确解析为按词选择，而不是中断为
    // 全新的单击。nearLast 窗口（500ms、1 单元格）界定
    // 效果——刻意拖过它只会启动新的链。
    // 字符模式下无拖动的按下+释放是点击：锚点已设置、
    // focus null → hasSelection false。在词/行模式下，按压已经
    // 设置 anchor+focus（hasSelection 为 true），因此释放只保留
    // 高亮。锚点检查防止孤立释放（没有
    // 先前的按压——例如启用鼠标跟踪时按钮已按住）。
    if (!hasSelection(sel) && sel.anchor) {
      // 选择性启用的折叠容器会将普通点击让给超链接。
      // 其他点击立即派发（光标重新定位对延迟
      // 敏感的）。只有打开操作会为双击取消而延迟。
      // deferProbe:
      // 健康探测延迟到批次尾部——单个 stdin
      // chunk 可以携带 `release → next press`，而探测不得
      // 在下一次按下锁存建立前写入。
      // 点击在释放坐标处派发；捕获该目标
      // 在其处理程序能同步更改 DOM 树之前。
      app.lastClickTarget = app.props.onClickTargetAt?.(col, row) ?? null;
      app.pendingClickProbe = true;
      // 最近的点击所有者必须选择加入：输入光标和按钮
      // 即使其文本看起来像 URL，也保持其 DOM 动作。
      const preferLink =
        app.lastClickTarget?.attributes['preferHyperlinks'] === true &&
        m.button === 0 &&
        process.env.TERM_PROGRAM !== 'vscode' &&
        !isXtermJs();
      const preferredUrl = preferLink ? app.props.getHyperlinkAt(col, row) : undefined;
      if (preferredUrl || !app.props.onClickAt(col, row, m.button, true)) {
        // 在任何延迟打开之前捕获；已选择加入的所有者已被探测
        // 在分发之前，此时被点击的帧仍然完整。
        const url = preferLink ? preferredUrl : app.props.getHyperlinkAt(col, row);
        // xterm.js（VS Code、Cursor、Windsurf 等）有自己的 OSC 8 链接
        // 在 Cmd+click 时触发的处理函数，*而不消费鼠标事件*
        // （Linkifier._handleMouseUp 调用 link.activate()，但从不
        // preventDefault/stopPropagation）。点击还会转发给
        // pty 作为 SGR，因此 VS Code 的 terminalLinkManager 和我们的处理器
        // 都会打开 URL——两次。我们无法按 Cmd 过滤：xterm.js
        // 在 SGR 编码前丢弃 metaKey（ICoreMouseEvent 没有 meta
        // 字段；我们称为 'meta' 的 SGR 位连接的是 alt）。让 xterm.js
        // 自己的链接打开；Cmd+click 在那里本就是原生体验。
        // TERM_PROGRAM 是同步快速路径；isXtermJs() 是 XTVERSION
        // 探测结果（捕获 SSH + 非 VS Code 嵌入器，如 Hyper）。
        if (url && process.env.TERM_PROGRAM !== 'vscode' && !isXtermJs()) {
          // 清除任何先前挂起的定时器 —— 点击第二个链接
          // 取代第一个（只有最新的点击会打开）。
          if (app.pendingHyperlinkTimer) {
            clearTimeout(app.pendingHyperlinkTimer);
          }
          app.pendingHyperlinkTimer = setTimeout(
            (app, url) => {
              app.pendingHyperlinkTimer = null;
              app.props.onOpenHyperlink(url);
            },
            MULTI_CLICK_TIMEOUT_MS,
            app,
            url,
          );
        }
      }
    }
    app.props.onSelectionChange();
  } finally {
    // 手势锁存已在此次释放的开始时清除。将
    // 批次，以便在批次尾部延迟排空——单个 stdin 块
    // 可能携带 `release → next press`，在它们之间排空会
    // 将探测字节写入下一次手势的起始窗口。
    app.pendingReleaseTail = true;
  }
}
