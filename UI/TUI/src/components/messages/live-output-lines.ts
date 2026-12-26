// UI/TUI/src/components/messages/live-output-lines.ts
/**
 * 运行中卡片对工具实时输出的视图（`ToolRow.liveOutput`，
 * N4）：有界尾部中最新几行，经清洗并按终端单元格
 * 裁剪到卡片宽度，外加未显示的更早行数。
 *
 * 只触及显示的行：尾部从后向前扫描其
 * 最后几个换行，绝不整体切分，因此每次渲染的开销不会
 * 随尾部增长。每个显示的行都针对渲染路径做了清洗：
 *
 *  - 回车会重写其所在行（进度条）：该行显示
 *    其最终状态，即最后一个 `\r` 之后的文本；
 *  - ANSI 转义序列（颜色、光标移动、OSC 链接）及其他所有
 *    控制字符都会被移除；制表符变为空格；
 *  - 该行按显示单元格的宽度预算裁剪（CJK 与 emoji
 *    计双宽），并加尾随 `…`，因此一行永不折行。
 */
import { LIVE_OUTPUT_MAX_LINES } from '../../channel/live-output';
import { sanitizeToolText } from '../../channel/sanitize';
import { truncateToWidth } from '../../ink/truncate-to-width';

/** 运行中的卡片内联显示的实时行。 */
const LIVE_OUTPUT_LINES_INLINE = 5;
/** 运行中的卡片在全屏时显示的实时行。 */
const LIVE_OUTPUT_LINES_FULLSCREEN = 8;

/** 卡片显示多少实时行：verbose（Ctrl+O / 展开）时为
 *  整个保留尾部，否则内联 5 行、全屏 8 行。 */
export function liveOutputMaxLines(verbose: boolean, fullscreen: boolean): number {
  if (verbose) return LIVE_OUTPUT_MAX_LINES;
  return fullscreen ? LIVE_OUTPUT_LINES_FULLSCREEN : LIVE_OUTPUT_LINES_INLINE;
}

/** 卡片对实时尾部的渲染内容。 */
interface LiveOutputView {
  /** 未显示的更早行（被尾部上限丢弃，或保留但
   *  位于已显示窗口之上）。 */
  readonly omitted: number;
  /** 最新的行，最旧在前，每行一个终端行。 */
  readonly lines: readonly string[];
}

/** 卡片可绘制的一行原始输出（未截断）。 */
function cleanOutputLine(raw: string): string {
  let line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
  const carriage = line.lastIndexOf('\r');
  if (carriage !== -1) line = line.slice(carriage + 1);
  // 与工具卡正文同一套清洗：ANSI/控制字符/tab/零宽格式符/替换符后的乱码组合符
  // 全部清掉；含组合符的行在 ConPTY 中会少可写列并触发末列换行错位。
  return sanitizeToolText(line);
}

/** 将干净行裁剪到 `width` 个单元格，用 `…` 标记裁剪。 */
function fitOutputLine(line: string, width: number): string {
  const budget = Math.max(1, width);
  // truncateToWidth 只在超出预算之前遍历码点，
  // 因此 16 KiB 的行成本不高于短行。
  const head = truncateToWidth(line, budget);
  if (head.length === line.length) return line;
  return `${truncateToWidth(head, budget - 3)}...`;
}

/** 尾部中的行（尾部换行闭合最后一行）。 */
function lineCount(text: string): number {
  if (text === '') return 0;
  let breaks = 0;
  for (let at = text.indexOf('\n'); at !== -1; at = text.indexOf('\n', at + 1)) breaks += 1;
  return breaks + (text.endsWith('\n') ? 0 : 1);
}

/**
 * 卡片实时块绘制的行数（省略的头部加上显示的行）：transcript 布局签名的
 * 卡片高度输入。最多回扫 `maxLines + 1` 个换行，因此无论尾部多长，每帧都很廉价。
 */
export function liveOutputRows(
  text: string | undefined,
  dropped: number,
  maxLines: number,
): number {
  if (text === undefined || text === '' || maxLines <= 0) return 0;
  let shown = 0;
  let more = false;
  let end = text.endsWith('\n') ? text.length - 1 : text.length;
  while (end >= 0) {
    if (shown === maxLines) {
      more = true;
      break;
    }
    shown += 1;
    end = end === 0 ? -1 : text.lastIndexOf('\n', end - 1);
  }
  return shown + (more || dropped > 0 ? 1 : 0);
}

/**
 * 尾部最新的 `maxLines` 行，经清理并适配到 `width`
 * 个单元格，附带更早行数（`dropped` = 尾部上限
 * 已丢弃的行数）。
 */
export function liveOutputView(
  text: string,
  dropped: number,
  maxLines: number,
  width: number,
): LiveOutputView {
  if (text === '' || maxLines <= 0) return { omitted: dropped + lineCount(text), lines: [] };
  const newest: string[] = [];
  let end = text.endsWith('\n') ? text.length - 1 : text.length;
  while (end >= 0 && newest.length < maxLines) {
    const brk = end === 0 ? -1 : text.lastIndexOf('\n', end - 1);
    newest.push(text.slice(brk + 1, end));
    end = brk;
  }
  newest.reverse();
  const lines = newest.map((line) => fitOutputLine(cleanOutputLine(line), width));
  return { omitted: dropped + lineCount(text) - newest.length, lines };
}
