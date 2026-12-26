// UI/TUI/src/ink/events/pointer-event.ts
import type { DOMElement } from '../dom';
import { nodeCache } from '../node-cache';
import { type EventTarget, TerminalEvent } from './terminal-event';

/**
 * 终端协议报告的指针动作。
 *
 * - `press`：按钮按下（SGR `M` 终止符 / X10 按下）
 * - `release`：按钮抬起（SGR `m` 终止符；X10 无法报告此动作）
 * - `move`：指针移动（SGR 拖动位或 mode-1003 无按键移动）
 */
type PointerAction = 'press' | 'release' | 'move';

/** 构造 {@link PointerEvent} 时的可选状态。 */
export type PointerEventInit = {
  /** 原始协议按钮字节（SGR 位：0x04 shift、0x08 alt、0x10 ctrl）。 */
  button?: number;
  action?: PointerAction;
  bubbles?: boolean;
  cancelable?: boolean;
};

/**
 * 指针类终端事件（点击、滚轮、悬停）的基类。
 *
 * 携带原始 SGR/X10 按钮字节，使处理器无需重新解析转义序列
 * 即可读取修饰键标志（`shift`/`alt`/`ctrl`），另带
 * 按处理器计算的本地坐标：`_prepareForTarget` 在每个处理器触发前
 * 根据 nodeCache 矩形重新计算 `localCol`/`localRow`，
 * 因此容器上的 onClick 看到的是相对于该容器的坐标，
 * 而不是指针实际落到的子节点坐标。
 *
 * `meta` 有意恒为 false：xterm.js 在 SGR 编码前会丢弃 metaKey
 * （我们称为 "meta" 的 SGR 位实际接的是 alt），因此任何指针
 * 协议都无法可靠地区分它。
 */
export class PointerEvent extends TerminalEvent {
  /** 指针在屏幕上的列（从 0 开始索引）。 */
  readonly col: number;
  /** 指针在屏幕上的行（从 0 开始索引）。 */
  readonly row: number;
  /** 原始协议按钮字节（SGR 编码）。 */
  readonly button: number;
  /** 哪种指针操作产生了此事件。 */
  readonly action: PointerAction;
  /** 按住 Shift（SGR 按钮位 0x04）。 */
  readonly shift: boolean;
  /** 按住 Alt/Option（SGR 按钮位 0x08）。 */
  readonly alt: boolean;
  /** 按住 Ctrl（SGR 按钮位 0x10）。 */
  readonly ctrl: boolean;
  /** 始终为 false —— 见类文档。 */
  readonly meta = false;
  /** 相对于当前处理器节点的列（在分发期间设置）。 */
  localCol = 0;
  /** 相对于当前处理器节点的行（在分发期间设置）。 */
  localRow = 0;

  constructor(type: string, col: number, row: number, init?: PointerEventInit) {
    super(type, {
      bubbles: init?.bubbles ?? true,
      cancelable: init?.cancelable ?? true,
    });
    this.col = col;
    this.row = row;
    this.button = init?.button ?? 0;
    this.action = init?.action ?? 'move';
    this.shift = (this.button & 0x04) !== 0;
    this.alt = (this.button & 0x08) !== 0;
    this.ctrl = (this.button & 0x10) !== 0;
  }

  /**
   * 为即将运行处理函数的节点刷新 localCol/localRow。
   * 没有缓存矩形的节点（本帧未渲染）得到 0,0——处理函数
   * 在该区别重要时应优先使用绝对 col/row。
   */
  override _prepareForTarget(target: EventTarget): void {
    const rect = nodeCache.get(target as DOMElement);
    this.localCol = rect ? this.col - rect.x : 0;
    this.localRow = rect ? this.row - rect.y : 0;
  }
}
