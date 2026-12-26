// UI/TUI/src/terminal-utils/math.ts
/**
 * 回复中的 LaTeX 数学：共享 `marked` 实例的分隔符识别，以及围绕
 * 内置 Unicode 渲染器（./latex.ts）的渲染策略。
 *
 * 数学在词法分析时被识别为独立 token，早于 marked 的转义处理吃掉
 * `\{`、`\,` 或 `\\`，也早于公式内的 `*`/`_` 变成强调。这为每种回退保留了
 * 精确源码：不受支持、过长、过宽、仍在流式传输或在设置中关闭的公式
 * 显示其原始文本，绝不会显示半渲染或反斜杠被剥离的文本。
 *
 * 词法分析不依赖设置开关——token 按内容缓存，因此只有渲染读取该开关。
 *
 * 分隔符：`$…$`、`\(…\)` 为内联；`$$…$$`、`\[…\]` 在开头符位于行首且
 * 结尾符位于行尾时作为块，否则内联；以显示环境开头的行（`\begin{align}` …）
 * 也是块。`$` 规则遵循 MOSS 的 TUI 数学扫描器，
 * 使价格、shell 变量和 PID 保持为普通文本。
 */

import type { TokenizerExtension, Tokens } from 'marked';

import { renderLatex } from './latex';

/** 引入公式的分隔符。 */
type MathDelimiter = 'dollar' | 'double-dollar' | 'paren' | 'bracket' | 'environment';

/** 一个已识别的公式。`text` 是分隔符之间的 TeX（对于
 *  环境，是整个 `\begin…\end`），`raw` 是完整源跨度。 */
export interface MathToken extends Tokens.Generic {
  type: 'math' | 'mathBlock';
  raw: string;
  text: string;
  /** TeX 展示样式（`$$`、`\[…\]`、环境）——决定排版方式。 */
  display: boolean;
  /** 拥有其 Markdown 行（一个 `mathBlock`）——决定其布局方式。`foo $$x$$
   *  bar` 是显示数学但不是独立的。 */
  standalone: boolean;
  delimiter: MathDelimiter;
  /** 仅块：结束标记尚未到达（流式传输中，或回复末尾
   *  未闭合的块）。始终作为源码显示。 */
  pending?: boolean;
}

/**
 * 超过此长度的公式保留其源码。真实公式要短得多；
 * 这么长的内容是粘贴，且解析器会递归遍历它。
 * 与 MOSS 的 4096 字节预算处于同一量级。
 */
const MATH_SOURCE_LIMIT = 4096;

/** 通过内置解析器渲染 TeX；任何失败都意味着“保留源码”。 */
function renderTex(text: string, display: boolean): string | undefined {
  if (text.length > MATH_SOURCE_LIMIT) return undefined;
  try {
    const rendered = renderLatex(text, { display });
    return rendered === undefined || rendered.trim() === '' ? undefined : rendered;
  } catch {
    return undefined;
  }
}

/**
 * 公式的单行 Unicode 表示，没有时返回 undefined。行内
 * 数学位于换行的正文中，因此多行结果（cases、矩阵、
 * 对齐行）会被换行拆散——这些保留其源码。
 */
export function renderInlineMath(text: string): string | undefined {
  const rendered = renderTex(text, false);
  return rendered === undefined || rendered.includes('\n') ? undefined : rendered;
}

/** 展示模式布局（堆叠分数、运算符上下限）按行输出。 */
export function renderDisplayMath(text: string): string[] | undefined {
  return renderTex(text, true)?.split('\n');
}

export function isMathToken(token: { type: string }): token is MathToken {
  return token.type === 'math';
}

export function isMathBlockToken(token: { type: string }): token is MathToken {
  return token.type === 'mathBlock';
}

function isEscaped(source: string, index: number): boolean {
  let backslashes = 0;
  for (let position = index - 1; position >= 0 && source[position] === '\\'; position--) {
    backslashes++;
  }
  return backslashes % 2 === 1;
}

function findClosingDelimiter(source: string, closing: string, start: number): number {
  let index = source.indexOf(closing, start);
  while (index >= 0 && isEscaped(source, index)) {
    // 字面 \$ 可以直接位于 $$ 之前，因此候选配对可能重叠。
    index = source.indexOf(closing, index + 1);
  }
  return index;
}

/** TeX 命令或运算符：未闭合的 `$$` 块需要包含这些
 *  才会被视为进行中的公式，而非散文。 */
function looksLikeMath(source: string): boolean {
  return /\\[A-Za-z]+|[_^=+*/<>()[\]|±≤≥≠≈∈→⇒∞∫∑√-]/.test(source);
}

/**
 * `$`/`$$` 对属于散文而非数学的原因：
 * - 正文以空白开头或结尾（`$5 and $10`、`echo $$ … $$`）；
 * - `${…}` shell 展开；
 * - 闭合符紧贴 ASCII 字母或数字（`$x$y`、`$1$2`）——CJK 文本可以接触闭合符，
 *   因为中文散文在数学式周围不加空格；
 * - 内部有反引号（该对跨过代码片段）；
 * - 裸数字或全大写词（`$5,$`、`$HOME$`）；
 * - 类似环境变量的正文后跟另一个标识符（`$HOME/$USER`）。
 */
function isDollarProse(body: string, after: string): boolean {
  if (/^\s|\s$/.test(body) || body.startsWith('{')) return true;
  if (/^[A-Za-z0-9]/.test(after)) return true;
  if (body.includes('`')) return true;
  if (/^\d/.test(body) && !/[\\^_=+\-*/<>]/.test(body)) return true;
  if (body.length > 1 && /^[A-Z]+$/.test(body)) return true;
  return /^[A-Z_][A-Z0-9_]*[^A-Za-z0-9_\s]?$/.test(body) && /^[A-Za-z_]/.test(after);
}

const INLINE_DELIMITERS: ReadonlyArray<readonly [string, string, MathDelimiter]> = [
  ['$$', '$$', 'double-dollar'],
  ['\\(', '\\)', 'paren'],
  ['\\[', '\\]', 'bracket'],
  ['$', '$', 'dollar'],
];

/**
 * 内联数学。未闭合的内联开头符不会保持为待定：
 * 那样会把段落剩余部分吞为源码，而在已完成的
 * 回复（`costs $5 + tax, **note**`）中会静默丢弃真实格式。
 * 唯一代价是公式内部在闭合 `$` 流式到达之前
 * 可能短暂显示为 markdown。
 */
function tokenizeInlineMath(source: string): MathToken | undefined {
  const delimiter = INLINE_DELIMITERS.find(([opening]) => source.startsWith(opening));
  if (delimiter === undefined) return undefined;
  const [opening, closing, kind] = delimiter;
  const closingIndex = findClosingDelimiter(source, closing, opening.length);
  if (closingIndex < 0) return undefined;
  const text = source.slice(opening.length, closingIndex);
  if (text.trim() === '' || text.includes('\n')) return undefined;
  if (opening.startsWith('$') && isDollarProse(text, source.slice(closingIndex + closing.length))) {
    return undefined;
  }
  return {
    type: 'math',
    raw: source.slice(0, closingIndex + closing.length),
    text,
    display: kind === 'double-dollar' || kind === 'bracket',
    standalone: false,
    delimiter: kind,
  };
}

/**
 * 块级数学公式：起始符必须位于行首（最多三个空格缩进，与任何 CommonMark
 * 块相同），结束符位于行尾。若起始符的结束符出现在之后某行且该行还有
 * 尾随文本，则交由行内规则处理；仅当完全不存在结束符时，块才处于待定状态。
 */
const BLOCK_OPENER = /^ {0,3}(\$\$|\\\[)/;

/**
 * 模型书写时未用 `$$` 包裹的显示环境。其主体
 * 带有 `\\` 换行和 `&` 对齐，否则 Markdown 会把它们
 * 误当作正文处理，因此以之开头的行会像 `$$` 一样开启一个块。
 */
const ENVIRONMENT_OPENER =
  /^ {0,3}\\begin\{((?:equation|align|alignat|gather|multline|flalign|eqnarray|displaymath|aligned|gathered)\*?)\}/;

function tokenizeEnvironmentBlock(source: string, opener: RegExpExecArray): MathToken | undefined {
  const name = opener[1]!;
  const begin = `\\begin{${name}}`;
  const end = `\\end{${name}}`;
  let depth = 0;
  let index = opener[0].length - begin.length;
  while (index < source.length) {
    const nextBegin = source.indexOf(begin, index);
    const nextEnd = source.indexOf(end, index);
    if (nextEnd < 0) break;
    if (nextBegin >= 0 && nextBegin < nextEnd) {
      depth += 1;
      index = nextBegin + begin.length;
      continue;
    }
    depth -= 1;
    index = nextEnd + end.length;
    if (depth > 0) continue;
    const trailing = /^[ \t]*(?:\n|$)/.exec(source.slice(index));
    // 与闭合 \end 在同一行的后续文本：不属于独立的块。
    if (trailing === null) return undefined;
    const raw = source.slice(0, index + trailing[0].length);
    return {
      type: 'mathBlock',
      raw,
      text: raw.trim(),
      display: true,
      standalone: true,
      delimiter: 'environment',
    };
  }
  // 尚无闭合的 \end：进行中（或从未闭合）的公式保持为源码。
  return {
    type: 'mathBlock',
    raw: source,
    text: source.trim(),
    display: true,
    standalone: true,
    delimiter: 'environment',
    pending: true,
  };
}

/**
 * 块级分词器最后看到的源文本。marked 在切分段落之前会在每个块位置尝试
 * 块级扩展，然后以去掉首字符的同一源文本调用 `start`；`start` 需要
 * 整个段落（其首字符可能开启一个代码跨度）。
 */
let lastBlockSource = '';

function tokenizeBlockMath(source: string): MathToken | undefined {
  lastBlockSource = source;
  const environment = ENVIRONMENT_OPENER.exec(source);
  if (environment !== null) return tokenizeEnvironmentBlock(source, environment);
  const opener = BLOCK_OPENER.exec(source);
  if (opener === null) return undefined;
  const dollar = opener[1] === '$$';
  const closing = dollar ? '$$' : '\\]';
  const closingIndex = findClosingDelimiter(source, closing, opener[0].length);
  if (closingIndex >= 0) {
    const end = closingIndex + closing.length;
    const trailing = /^[ \t]*(?:\n|$)/.exec(source.slice(end));
    const text = source.slice(opener[0].length, closingIndex).trim();
    // 第一个闭合符决定边界。寻找更靠后的行尾
    // 闭合符会吞掉中间的散文和下一个公式。
    if (trailing === null || text === '') return undefined;
    return {
      type: 'mathBlock',
      raw: source.slice(0, end + trailing[0].length),
      text,
      display: true,
      standalone: true,
      delimiter: dollar ? 'double-dollar' : 'bracket',
    };
  }
  const body = source.slice(opener[0].length).replace(/^[ \t]*\n?/, '');
  // 后面还没有内容的开头也会被保持，这样流式块
  // 在其首个命令到达时不会从散文切换为块节点。
  if (dollar && body.trim() !== '' && !looksLikeMath(body)) return undefined;
  return {
    type: 'mathBlock',
    raw: source,
    text: body,
    display: true,
    standalone: true,
    delimiter: dollar ? 'double-dollar' : 'bracket',
    pending: true,
  };
}

/**
 * 可充当 CommonMark 代码片段定界符的反引号串，按顺序排列。
 * 前面有奇数个反斜杠的串已被转义并保持为字面
 * 文本，因此既不开启也不关闭片段。
 */
function backtickRuns(text: string): string[] {
  const runs: string[] = [];
  for (const match of text.matchAll(/`+/g)) {
    const start = match.index;
    let backslashes = 0;
    while (start - backslashes - 1 >= 0 && text[start - backslashes - 1] === '\\') backslashes++;
    if (backslashes % 2 === 0) runs.push(match[0]);
  }
  return runs;
}

/**
 * `text` 中没有任何后续同长度反引号段闭合的反引号段
 * 长度（CommonMark：此类段暂时视为字面文本）。
 */
function unmatchedBacktickRuns(text: string): number[] {
  const runs = backtickRuns(text);
  const unmatched: number[] = [];
  for (let open = 0; open < runs.length; open++) {
    let close = open + 1;
    while (close < runs.length && runs[close]!.length !== runs[open]!.length) close++;
    if (close < runs.length) open = close;
    else unmatched.push(runs[open]!.length);
  }
  return unmatched;
}

/**
 * `text` 的位置 `at`（候选块起始符）是否位于代码跨度内：反引号串仅当
 * 同一段落后面存在长度完全相同的反引号串将其闭合时才开启跨度（CommonMark）；
 * 没有闭合串的反引号只是字面文本，不会开启任何东西。
 */
function insideOpenCodeSpan(text: string, at: number): boolean {
  const paragraphStart = text.lastIndexOf('\n\n', at);
  const before = text.slice(paragraphStart < 0 ? 0 : paragraphStart + 2, at);
  const open = unmatchedBacktickRuns(before);
  if (open.length === 0) return false;
  const rest = text.slice(at);
  const paragraphEnd = rest.search(/\n[ \t]*\n/);
  const after = paragraphEnd < 0 ? rest : rest.slice(0, paragraphEnd);
  const closers = new Set(backtickRuns(after).map((run) => run.length));
  return open.some((length) => closers.has(length));
}

/**
 * 紧接在 `paragraph` 之后词法分析出的块公式在流式回复中是否
 * 仍属临时状态：该段落留下了一个未闭合的反引号序列，并且
 * `following`（段落之后的源文本）中尚无空行将其结束，
 * 因此闭合符仍可能到达，并将该段落、公式以及
 * 直到闭合符的文本变成一个代码跨度。流式渲染器必须
 * 在它变为 false 之前不要封存该段落。
 */
export function mayBecomeCodeSpan(paragraph: string, following: string): boolean {
  if (/\n[ \t]*\n\s*$/.test(paragraph)) return false;
  const paragraphStart = paragraph.lastIndexOf('\n\n');
  if (
    unmatchedBacktickRuns(paragraphStart < 0 ? paragraph : paragraph.slice(paragraphStart + 2))
      .length === 0
  )
    return false;
  return !/\n[ \t]*\n/.test(following);
}

/** 用于 `marked.use({ extensions })` 的分词器扩展。 */
export const MATH_MARKDOWN_EXTENSIONS: readonly TokenizerExtension[] = [
  {
    name: 'mathBlock',
    level: 'block',
    start(source) {
      // 相同的块位置：恰好长一个字符（完整字符串
      // 此处的比较每段会花费 O(剩余文本)）。
      const paragraph = lastBlockSource.length === source.length + 1 ? lastBlockSource : source;
      const offset = paragraph.length - source.length;
      const opener = /(?:^|\n) {0,3}(?:\$\$|\\\[|\\begin\{)/g;
      for (let match = opener.exec(source); match !== null; match = opener.exec(source)) {
        const index = match.index + (match[0].startsWith('\n') ? 1 : 0);
        // 代码 span 可能跨行；其中的块起始符是
        // 代码，在那里切分段落会拆散 span。
        if (!insideOpenCodeSpan(paragraph, index + offset)) return index;
      }
      return undefined;
    },
    tokenizer: tokenizeBlockMath,
  },
  {
    name: 'math',
    level: 'inline',
    start(source) {
      let first = -1;
      for (const marker of ['$', '\\(', '\\[']) {
        const index = source.indexOf(marker);
        if (index >= 0 && (first < 0 || index < first)) first = index;
      }
      return first >= 0 ? first : undefined;
    },
    tokenizer: tokenizeInlineMath,
  },
];
