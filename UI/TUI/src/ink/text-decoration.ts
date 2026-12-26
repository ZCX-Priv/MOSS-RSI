// UI/TUI/src/ink/text-decoration.ts
/**
 * 文本测量路径（dom.ts）与文本绘制路径（render-node-to-output.ts）共用的
 * 类型化装饰辅助函数。参见 Styles.decoration。
 *
 * 两条路径都必须以相同输入经由 wrapDecoratedLine 换行，否则测量高度
 * 会与绘制的行数产生偏差。
 */
import { lineWidth } from './line-width-cache';
import type { TextDecoration } from './styles';

/** markdown 格式化器按层级固化的引用块边栏字形。 */
const BAR_CHARS = new Set(['▎', '▏']);

/** 已解析的前导结构段：其宽度以及哪些列是条。 */
export type HangInfo = {
  readonly width: number;
  readonly bars: readonly boolean[];
};

/** 从 i 开始的转义序列的结束索引（不含）。 */
function escapeEnd(s: string, i: number): number {
  const c = s[i + 1];
  if (c === '[') {
    // CSI：参数/中间字节，然后是终止字母。
    let j = i + 2;
    while (j < s.length && !isAsciiLetter(s.charCodeAt(j))) j++;
    return Math.min(s.length, j + 1);
  }
  if (c === ']') {
    // OSC，以 BEL 终止（createHyperlink 发出的形式）。
    let j = i + 2;
    while (j < s.length && s[j] !== '\u0007') j++;
    return Math.min(s.length, j + 1);
  }
  return i + 2;
}

function isAsciiLetter(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function isAsciiAlnum(c: string): boolean {
  const code = c.charCodeAt(0);
  return isAsciiLetter(code) || (code >= 48 && code <= 57);
}

/**
 * 一行的普通（无转义）字符，按需读取。解析
 * 只查看前导结构及其后的一个字符，因此
 * 长段落行的代价是 O(structure) 而非 O(line)。
 */
class PlainChars {
  private readonly chars: string[] = [];
  private i = 0;
  constructor(private readonly line: string) {}

  at(k: number): string | undefined {
    while (this.chars.length <= k && this.i < this.line.length) {
      const c = this.line[this.i]!;
      if (c === '\u001b') {
        this.i = escapeEnd(this.line, this.i);
        continue;
      }
      this.chars.push(c);
      this.i++;
    }
    return this.chars[k];
  }
}

/**
 * 从第 k 列开始的列表标记长度，没有则为 0：
 * `- ` / `* ` 项目符号，以及 `N. ` / `a. ` / `iv. ` 有序标记。
 * 点号只有在后面跟空格时才计入，因此 `3.5 GHz` 或 `e.g. foo`
 * 不会匹配。`vs. something` 会匹配，并让其折行悬挂缩进
 * 几个列；无伤大雅。
 */
function markerLengthAt(chars: PlainChars, k: number): number {
  const c = chars.at(k);
  if (c === undefined) return 0;
  if (c === '-' || c === '*') {
    return chars.at(k + 1) === ' ' ? 2 : 0;
  }
  if (!isAsciiAlnum(c)) return 0;
  let j = k;
  for (let d = chars.at(j); d !== undefined && isAsciiAlnum(d); d = chars.at(j)) j++;
  if (chars.at(j) === '.' && chars.at(j + 1) === ' ') return j + 2 - k;
  return 0;
}

/** 列 k 处任务复选框的长度（`[x] ` / `[ ] `），否则为 0。 */
function checkboxLengthAt(chars: PlainChars, k: number): number {
  if (chars.at(k) !== '[' || chars.at(k + 2) !== ']' || chars.at(k + 3) !== ' ') return 0;
  const mark = chars.at(k + 1);
  return mark === 'x' || mark === ' ' ? 4 : 0;
}

/**
 * 解析行的前导结构：markdown 格式化器烘焙进每个硬行的
 * 引用竖线、缩进、列表标记和复选框。
 * 跳过 ANSI 转义序列。当该行没有结构或其后面没有内容时
 * 返回 undefined（裸竖线行没有可挂载的内容）。
 * `bars[n]` 表示第 n 列是否为竖线字形；其他每个结构
 * 列都会重建为空格。
 */
export function deriveHang(line: string): HangInfo | undefined {
  if (line.length === 0) return undefined;
  const chars = new PlainChars(line);
  const bars: boolean[] = [];
  let k = 0;
  let sawStructure = false;
  // 空格和竖线，按格式化器组合它们的任意顺序
  // （`▎ ▎ `、`  ▎ `、`    `）；内容在整段之后开始。
  for (let c = chars.at(k); c !== undefined && (c === ' ' || BAR_CHARS.has(c)); c = chars.at(k)) {
    bars.push(c !== ' ');
    sawStructure = true;
    k++;
  }
  const marker = markerLengthAt(chars, k);
  if (marker > 0) {
    for (let n = 0; n < marker; n++) bars.push(false);
    k += marker;
    sawStructure = true;
  }
  const checkbox = checkboxLengthAt(chars, k);
  if (checkbox > 0) {
    for (let n = 0; n < checkbox; n++) bars.push(false);
    k += checkbox;
  }
  if (!sawStructure || bars.length === 0 || chars.at(k) === undefined) return undefined;
  return { width: bars.length, bars };
}

/**
 * 源行在 `maxWidth` 下的悬挂宽度：其前导结构宽度；若没有前导结构，
 * 或该前缀会使内容不足两列（宽字形需要两列），则为 0。
 * 为 0 时该行换行并像无装饰文本一样绘制。
 */
export function hangWidthAt(rawLine: string, maxWidth: number): number {
  const width = deriveHang(rawLine)?.width ?? 0;
  return width > 0 && maxWidth - width >= 2 ? width : 0;
}

/**
 * 将尾随普通空格（保留在片段的尾随 SGR
 * 尾部内）从已换行片段中拆出：`rest` 是不含它们的片段（其 SGR
 * 代码重新附加），`moved` 是要带到别处的空白。
 */
function stripTrailingSpaces(piece: string): { rest: string; moved: string } {
  const m = piece.match(/ +(?=(?:\u001b\[[0-9;]*m)*$)/);
  if (m === null || m.index === undefined) return { rest: piece, moved: '' };
  const head = piece.slice(0, m.index);
  const tail = piece.slice(m.index + m[0].length);
  return { rest: head + tail, moved: m[0] };
}

/**
 * 为悬挂装饰对单个源行换行。第一行保留未装饰的断点，放得下 `maxWidth` 的行
 * 保持一行。只有前置 `hangWidth` 前缀后会溢出的延续片段才以更窄预算重新换行。
 * 当溢出的只是尾部分隔空格时，它移到下一片段开头（或在最后一段丢弃），
 * 而不是强制产生一个仅空白的行；复制会将其原样连接回去。
 */
function wrapHangLine(
  line: string,
  maxWidth: number,
  hangWidth: number,
  wrap: (text: string, width: number) => string,
): string[] {
  const pieces = wrap(line, maxWidth).split('\n');
  if (pieces.length === 1) return pieces;
  const out: string[] = [pieces[0]!];
  const budget = Math.max(1, maxWidth - hangWidth);
  for (let i = 1; i < pieces.length; i++) {
    const piece = pieces[i]!;
    if (lineWidth(piece) <= budget || budget < 2) {
      // 放得下的片段保持字节一致：将空白移出它们
      // 可能将下一片段推过预算并增加一行。
      out.push(piece);
      continue;
    }
    const trimmed = stripTrailingSpaces(piece);
    if (trimmed.moved !== '' && lineWidth(trimmed.rest) <= budget) {
      if (i + 1 < pieces.length) pieces[i + 1] = trimmed.moved + pieces[i + 1]!;
      out.push(trimmed.rest);
      continue;
    }
    out.push(...wrap(piece, budget).split('\n'));
  }
  return out;
}

/** 装饰行的换行预算：前缀会占用每一行的空间。 */
export function decoratedWrapBudget(decoration: TextDecoration, maxWidth: number): number {
  const prefixWidth = decoration.prefix?.width ?? 0;
  return prefixWidth > 0 ? Math.max(1, maxWidth - prefixWidth) : maxWidth;
}

/**
 * 装饰文本的一行源文本换行后的各行。测量与绘制都会调用它，
 * 使两者的行数一致。`line` 是实际被换行的内容；`rawLine` 是制表符展开前的
 * 同一行，双方都从它解析悬挂缩进。
 */
export function wrapDecoratedLine(
  line: string,
  rawLine: string,
  maxWidth: number,
  decoration: TextDecoration,
  wrap: (text: string, width: number) => string,
): string[] {
  if ((decoration.prefix?.width ?? 0) <= 0 && decoration.hang === true) {
    const hangWidth = hangWidthAt(rawLine, maxWidth);
    if (hangWidth > 0) return wrapHangLine(line, maxWidth, hangWidth, wrap);
  }
  return wrap(line, decoratedWrapBudget(decoration, maxWidth)).split('\n');
}

/** 视觉重置，使前缀中未闭合的 SGR 不会渗入行主体。 */
const ANSI_RESET = '\u001b[0m';

/**
 * 从源行的首行构建续行的悬挂前缀：转义序列
 * 透传（竖线保留其颜色），竖线列保留其字形，
 * 其他结构列变为空格，并用一个
 * 重置来关闭任何已打开的 SGR。无转义序列的前缀不加重置。
 */
export function rebuildHangPrefix(styledFirstRow: string, hang: HangInfo): string {
  let out = '';
  let col = 0;
  let i = 0;
  let sawEscape = false;
  while (i < styledFirstRow.length && col < hang.width) {
    const c = styledFirstRow[i]!;
    if (c === '\u001b') {
      const end = escapeEnd(styledFirstRow, i);
      out += styledFirstRow.slice(i, end);
      sawEscape = true;
      i = end;
      continue;
    }
    // 结构字形是单单元格的，因此一个字符即一列。
    out += hang.bars[col] === true ? c : ' ';
    col++;
    i++;
  }
  return sawEscape ? out + ANSI_RESET : out;
}
