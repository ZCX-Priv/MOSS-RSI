// UI/TUI/src/view/terminal-store.ts
// 右侧栏「终端」面板的数据层：用 @xterm/headless 解析后端 PTY 的快照 / 实时输出，
// 再把可视缓冲转成面板可渲染的纯数据帧（PanelTerminalFrame）。
//
// 为什么独立于 channel.version：终端输出可能每秒几十次，不能每次都让 Chat 整棵树
// 重渲染；这里用独立的订阅 + 50ms 节流通知，只有终端面板自己重绘。
import { type IBufferCell, Terminal } from '@xterm/headless';

import type {
  PanelTerminalFrame,
  PanelTerminalInfo,
  PanelTerminalRun,
} from './contracts/channel-panels';

/** 默认网格（尚未收到面板尺寸时）。 */
const DEFAULT_COLS = 80;
const DEFAULT_ROWS = 24;
/** 输出通知节流间隔（ms）。 */
const NOTIFY_THROTTLE_MS = 50;

/** 8 色 + 亮色 ANSI 名称表（与 ink/colorize.ts 的 ansi: 名称对齐）。 */
const ANSI_NAMES: readonly string[] = [
  'black',
  'red',
  'green',
  'yellow',
  'blue',
  'magenta',
  'cyan',
  'white',
  'blackBright',
  'redBright',
  'greenBright',
  'yellowBright',
  'blueBright',
  'magentaBright',
  'cyanBright',
  'whiteBright',
];

/** 一个终端的运行时条目。 */
interface TerminalEntry {
  info: PanelTerminalInfo;
  term: Terminal | undefined;
  cols: number;
  rows: number;
  /** 已请求订阅（terminal.subscribe）的网格尺寸，用于去重。 */
  subscribedCols: number;
  subscribedRows: number;
}

/** 把 xterm 调色板 / RGB 颜色转成 TUI 的 Color 字符串。 */
function colorOf(cell: IBufferCell, foreground: boolean): string | undefined {
  if (foreground) {
    if (cell.isFgDefault()) return undefined;
    const value = cell.getFgColor();
    if (cell.isFgRGB()) {
      return `rgb(${(value >> 16) & 0xff},${(value >> 8) & 0xff},${value & 0xff})`;
    }
    if (value < ANSI_NAMES.length) return `ansi:${ANSI_NAMES[value]}`;
    return `ansi256(${Math.max(0, Math.min(255, value))})`;
  }
  if (cell.isBgDefault()) return undefined;
  const value = cell.getBgColor();
  if (cell.isBgRGB()) {
    return `rgb(${(value >> 16) & 0xff},${(value >> 8) & 0xff},${value & 0xff})`;
  }
  if (value < ANSI_NAMES.length) return `ansi:${ANSI_NAMES[value]}`;
  return `ansi256(${Math.max(0, Math.min(255, value))})`;
}

/** 终端会话存储。 */
export class MossTerminalStore {
  private entries = new Map<string, TerminalEntry>();
  private listeners = new Set<() => void>();
  private version = 0;
  private notifyTimer: ReturnType<typeof setTimeout> | undefined;

  /** 终端列表（保持后端返回顺序）。 */
  list(): readonly PanelTerminalInfo[] {
    return [...this.entries.values()].map((entry) => entry.info);
  }

  /** 当前版本号（useSyncExternalStore 快照）。 */
  getVersion(): number {
    return this.version;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 整体替换终端列表（terminal.list 回包）：移除已不存在的条目并释放解析器。 */
  setList(infos: readonly PanelTerminalInfo[]): void {
    const keep = new Set<string>();
    for (const info of infos) {
      keep.add(info.id);
      this.upsert(info);
    }
    for (const id of [...this.entries.keys()]) {
      if (!keep.has(id)) this.remove(id);
    }
    this.notifyNow();
  }

  /** 新增或更新单个终端信息（terminal.created / closed / exit）。 */
  upsert(info: PanelTerminalInfo): void {
    const existing = this.entries.get(info.id);
    if (existing !== undefined) {
      existing.info = info;
    } else {
      this.entries.set(info.id, {
        info,
        term: undefined,
        cols: DEFAULT_COLS,
        rows: DEFAULT_ROWS,
        subscribedCols: 0,
        subscribedRows: 0,
      });
    }
    this.scheduleNotify();
  }

  /** 移除单个终端并释放解析器。 */
  remove(id: string): void {
    const entry = this.entries.get(id);
    if (entry === undefined) return;
    this.disposeEntry(entry);
    this.entries.delete(id);
    this.notifyNow();
  }

  /** 清空全部终端（会话切换 / 退出时）。 */
  clear(): void {
    for (const entry of this.entries.values()) this.disposeEntry(entry);
    this.entries.clear();
    this.notifyNow();
  }

  /** 该终端是否已按给定网格订阅过（避免重复发送 terminal.subscribe）。 */
  needsSubscribe(id: string, cols: number, rows: number): boolean {
    const entry = this.entries.get(id);
    if (entry === undefined) return false;
    return entry.subscribedCols !== cols || entry.subscribedRows !== rows;
  }

  /** 记录已发送订阅的网格。 */
  markSubscribed(id: string, cols: number, rows: number): void {
    const entry = this.entries.get(id);
    if (entry === undefined) return;
    entry.subscribedCols = cols;
    entry.subscribedRows = rows;
  }

  /** 应用完整快照（terminal.snapshot）：reset 后写入。 */
  applySnapshot(id: string, data: string): void {
    const entry = this.entries.get(id);
    if (entry === undefined) return;
    const term = this.ensureTerm(entry, entry.cols, entry.rows);
    term.reset();
    term.write(data, () => this.scheduleNotify());
  }

  /** 追加实时输出（terminal.data）。 */
  append(id: string, data: string): void {
    const entry = this.entries.get(id);
    if (entry === undefined) return;
    const term = this.ensureTerm(entry, entry.cols, entry.rows);
    term.write(data, () => this.scheduleNotify());
  }

  /** 调整解析网格（面板宽度 / 高度变化时调用）；网格确有变化时返回 true。 */
  resize(id: string, cols: number, rows: number): boolean {
    const entry = this.entries.get(id);
    if (entry === undefined) return false;
    const width = Math.max(1, Math.floor(cols));
    const height = Math.max(1, Math.floor(rows));
    if (entry.cols === width && entry.rows === height) return false;
    entry.cols = width;
    entry.rows = height;
    if (entry.term !== undefined) {
      entry.term.resize(width, height);
      this.scheduleNotify();
    }
    return true;
  }

  /** 读取一帧画面；终端或解析器不存在时返回 undefined。 */
  frame(id: string): PanelTerminalFrame | undefined {
    const entry = this.entries.get(id);
    if (entry === undefined) return undefined;
    const term = this.ensureTerm(entry, entry.cols, entry.rows);
    const buffer = term.buffer.active;
    const cols = term.cols;
    const rows = term.rows;
    const lines: PanelTerminalRun[][] = [];
    for (let y = 0; y < rows; y++) {
      const line = buffer.getLine(buffer.viewportY + y);
      const runs: PanelTerminalRun[] = [];
      let current:
        | {
            text: string;
            fg?: string;
            bg?: string;
            bold: boolean;
            dim: boolean;
            underline: boolean;
            inverse: boolean;
          }
        | undefined;
      for (let x = 0; x < cols; x++) {
        const cell = line?.getCell(x);
        // 宽字符（CJK）后跟的 SpacerTail 单元格宽度为 0：跳过，不能再补空格，
        // 否则「赵晨旭」会被渲染成「赵 晨 旭」把整行撑宽。
        if (cell !== undefined && cell.getWidth() === 0) continue;
        const chars = cell?.getChars() ?? '';
        const text = chars === '' ? ' ' : chars;
        const fg = cell === undefined ? undefined : colorOf(cell, true);
        const bg = cell === undefined ? undefined : colorOf(cell, false);
        const bold = cell !== undefined && cell.isBold() !== 0;
        const dim = cell !== undefined && cell.isDim() !== 0;
        const underline = cell !== undefined && cell.isUnderline() !== 0;
        const inverse = cell !== undefined && cell.isInverse() !== 0;
        if (
          current !== undefined &&
          current.fg === fg &&
          current.bg === bg &&
          current.bold === bold &&
          current.dim === dim &&
          current.underline === underline &&
          current.inverse === inverse
        ) {
          current.text += text;
          continue;
        }
        if (current !== undefined) {
          runs.push({
            text: current.text,
            ...(current.fg === undefined ? {} : { fg: current.fg }),
            ...(current.bg === undefined ? {} : { bg: current.bg }),
            ...(current.bold ? { bold: true } : {}),
            ...(current.dim ? { dim: true } : {}),
            ...(current.underline ? { underline: true } : {}),
            ...(current.inverse ? { inverse: true } : {}),
          });
        }
        current = { text, fg, bg, bold, dim, underline, inverse };
      }
      if (current !== undefined) {
        runs.push({
          text: current.text,
          ...(current.fg === undefined ? {} : { fg: current.fg }),
          ...(current.bg === undefined ? {} : { bg: current.bg }),
          ...(current.bold ? { bold: true } : {}),
          ...(current.dim ? { dim: true } : {}),
          ...(current.underline ? { underline: true } : {}),
          ...(current.inverse ? { inverse: true } : {}),
        });
      }
      lines.push(runs);
    }
    return {
      cols,
      rows,
      lines,
      cursor: {
        x: Math.max(0, Math.min(cols - 1, buffer.cursorX)),
        y: Math.max(0, Math.min(rows - 1, buffer.cursorY)),
        visible: true,
      },
    };
  }

  /** 释放所有解析器。 */
  dispose(): void {
    if (this.notifyTimer !== undefined) {
      clearTimeout(this.notifyTimer);
      this.notifyTimer = undefined;
    }
    for (const entry of this.entries.values()) this.disposeEntry(entry);
    this.entries.clear();
    this.listeners.clear();
  }

  private ensureTerm(entry: TerminalEntry, cols: number, rows: number): Terminal {
    if (entry.term !== undefined) return entry.term;
    entry.cols = Math.max(1, Math.floor(cols));
    entry.rows = Math.max(1, Math.floor(rows));
    entry.term = new Terminal({
      cols: entry.cols,
      rows: entry.rows,
      scrollback: 0,
      allowProposedApi: true,
    });
    return entry.term;
  }

  private disposeEntry(entry: TerminalEntry): void {
    try {
      entry.term?.dispose();
    } catch {
      // 已释放
    }
    entry.term = undefined;
  }

  private scheduleNotify(): void {
    if (this.notifyTimer !== undefined) return;
    this.notifyTimer = setTimeout(() => {
      this.notifyTimer = undefined;
      this.notifyNow();
    }, NOTIFY_THROTTLE_MS);
    this.notifyTimer.unref?.();
  }

  private notifyNow(): void {
    this.version++;
    for (const listener of [...this.listeners]) listener();
  }
}
