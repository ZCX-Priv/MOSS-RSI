// UI/TUI/src/terminal-utils/markdown.ts
/**
 * 基于 marked token 流的 Markdown 转 ANSI 渲染器。
 *
 * 将共享的 marked 词法分析器输出转换为带样式的终端文本：引用
 * 竖线、语法高亮的围栏代码块、带基于深度的编号的缩进列表项，
 * 以及按对齐填充的表格。视觉惯例
 * （引用块用 ▎ 竖条、主题着色的行内代码、OSC 8 超链接）是
 * 标准的终端 markdown 惯用法，但这是一个独立
 * 实现：单个分发 switch 将 token 分发到各类型专用的
 * 渲染函数，所有递归调用都贯穿传递同一个不可变的
 * RenderState（父 token、列表深度、列表序号、高亮器），而不是
 * 传递位置参数。
 */

import chalk from 'chalk';
import { marked, type MarkedToken, type Token, type Tokens } from 'marked';
import stripAnsi from 'strip-ansi';

import { colorize } from '../ink/colorize';
import { noteCodeHighlight, noteFormatToken } from '../ink/render-stats';
import { stringWidth } from '../ink/string-width';
import { supportsHyperlinks } from '../ink/supports-hyperlinks';
import { logForDebugging } from '../lib/debug';
import { fileLinkUrl, linkifyFilePaths, looksLikeFilePath } from '../lib/file-target';
import { getActiveTheme } from '../theme';
import { getMathRendering } from '../tui-display-prefs';
import { CJK_EMPHASIS_EXTENSIONS } from './cjk-emphasis';
import type { CliHighlight } from './cli-highlight';
import { createHyperlink } from './hyperlink';
import {
  isMathBlockToken,
  isMathToken,
  MATH_MARKDOWN_EXTENSIONS,
  type MathToken,
  renderInlineMath,
} from './math';
import { buildSyntaxTheme } from './syntax-theme';

// 无条件使用 '\n'——Windows 上 os.EOL 是 '\r\n'，而多余的
// '\r' 会破坏 applyStylesToWrappedText 中的字符到段映射，
// 将样式化文本向右移动。
const EOL = '\n';

/** 左四分之一块（U+258E），引用块边栏标记。 */
const QUOTE_BAR = '\u258e';

/** 左八分之一块（U+258F）：超过第二层的引用层级使用更细的条。 */
const QUOTE_BAR_DEEP = '\u258f';

/** 水平分隔线：三个轻量制表符短横线。 */
const HR_DIVIDER = '\u2500\u2500\u2500';

/** 不携带面向用户内容的工具分析标签块；在词法分析前丢弃。 */
const TOOL_ANALYSIS_TAG_BLOCKS =
  /<(commit_analysis|context|function_analysis|pr_analysis)>.*?<\/\1>\n?/gs;

/**
 * 匹配 `owner/repo#NNN` 风格的 GitHub issue/PR 引用。仅识别限定形式：
 * 裸 `#NNN` 会猜测当前仓库，在 assistant 讨论另一个仓库时就会出错。
 * owner 段排除点（GitHub 用户名是字母数字加连字符），因此像
 * docs.example.io/guide#42 这样的主机名不会误报；repo 段允许点（例如 cc.kurs.web）。
 * 避免使用后行断言——它会破坏 JSC 中的 YARR JIT。
 */
const ISSUE_REFERENCE_PATTERN = /(^|[^\w./-])([A-Za-z0-9][\w-]*\/[A-Za-z0-9][\w.-]*)#(\d+)\b/g;

/**
 * 剥离工具分析 XML 块（`<commit_analysis>`、`<context>`、
 * `<function_analysis>`、`<pr_analysis>`）及其内容，然后去除首尾空白。
 * @param content - 可能包裹工具分析标签块的 Markdown。
 * @returns 移除这些块并裁剪空白后的内容。
 */
export function stripPromptXMLTags(content: string): string {
  // 模式中的每个备选都以字面 '<' 锚定，因此内容
  // 没有则无法匹配。那种情况下完全跳过正则：
  // 反向引用击败引擎的大多数快速路径，且流式
  // 每帧都会在整个累积消息上重新运行此逻辑。
  if (!content.includes('<')) return content.trim();
  return content.replace(TOOL_ANALYSIS_TAG_BLOCKS, '').trim();
}

let markedInitialized = false;

/**
 * Configure the shared `marked` instance once. Strikethrough stays on
 * marked's built-in del tokenizer, which only matches double-tilde pairs —
 * single tildes (`~100`, models' "approximate") never pair up and render
 * literally. LaTeX math becomes `math`/`mathBlock` tokens (see math.ts),
 * and CJK-adjacent strong emphasis (`**标签：**中文`, unclosable under
 * CommonMark's flanking rule) closes via cjk-emphasis.ts.
 * Every lexer caller — Markdown and StreamingMarkdown's boundary
 * lex — must run this first so both agree on block boundaries.
 */
export function configureMarked(): void {
  if (markedInitialized) return;
  markedInitialized = true;

  marked.use({
    // 先处理数学：包含类似强调的 ** 的 $…$ 主体仍保持为公式；
    // CJK 强处理仅看到数学拒绝的内容。
    extensions: [...MATH_MARKDOWN_EXTENSIONS, ...CJK_EMPHASIS_EXTENSIONS],
  });
}

/** 行内代码使用当前主题的权限强调色绘制。 */
function paintInlineCode(text: string): string {
  return colorize(text, getActiveTheme().permission, 'foreground');
}

/**
 * 读起来像文件路径的行内代码会成为可点击目标（OSC 8 包装通过 identity
 * 样式保留代码的 permission 颜色——否则 createHyperlink 的默认蓝色会覆盖它）。
 * 不支持 OSC 8 的终端仍保留普通着色的代码跨度。
 */
function renderCodeSpan(token: Tokens.Codespan): string {
  // 通过样式回调绘制，以便权限颜色在……之后应用
  // createHyperlink 的反夹带内容清理：传递已绘制的
  // 作为内容的字符串会被剥离 ESC 字节，留下
  // 屏幕上的 `[38;2;…m` 参数字面文本。
  const paint = (text: string): string => paintInlineCode(text);
  if (!looksLikeFilePath(token.text)) return paint(token.text);
  if (!supportsHyperlinks()) return paint(token.text);
  return createHyperlink(fileLinkUrl(token.text), token.text, {
    style: paint,
  });
}

/**
 * 将类路径文本链接化为可点击的文件目标，然后处理 issue
 * 引用（owner/repo#123）。文件片段排除 `#`，因此两个
 * 链接化器不会嵌套或重叠。若不支持 OSC 8，文本保持
 * 原样（createHyperlink 的 URL 回退会显示原始编码的
 * `moss-file:` 负载 —— 比纯文本更糟）。
 */
function linkifyText(text: string): string {
  const withFiles = supportsHyperlinks()
    ? linkifyFilePaths(text, (path, display) => createHyperlink(fileLinkUrl(path), display))
    : text;
  return linkifyIssueReferences(withFiles);
}

/**
 * 贯穿 token 树的不可变渲染上下文。
 * `listDepth` 与 `ordinal` 只在列表项内有意义；`parent` 决定是否将 issue
 * 引用链接化（在链接内部必须保持纯文本，以避免嵌套的 OSC 8 序列）。
 */
interface RenderState {
  /** 代码块的语法高亮器；为 null 时按纯文本渲染。 */
  readonly highlight: CliHighlight | null;
  /** 正在渲染其子节点的 token（link / list_item）。 */
  readonly parent: Token | null;
  /** 外层列表的嵌套深度；驱动缩进和编号样式。 */
  readonly listDepth: number;
  /** 当前有序列表项的序号，无序列表为 null。 */
  readonly ordinal: number | null;
  /** 外层 blockquote 的嵌套深度；更深的层级使用更暗淡的条。 */
  readonly quoteDepth: number;
  /**
   * 所在列表项正文块的起始绝对列（缩进 + 标记 + 复选框）。
   * 软换行续行和嵌套块都对齐到该列，嵌套列表的项继承它作为缩进，
   * 从而每深入一层，阶梯就推进一个标记宽度。
   */
  readonly hang: number;
}

/** 块级子项的新上下文：列表状态重置，无父级。 */
function fresh(state: RenderState): RenderState {
  return {
    highlight: state.highlight,
    parent: null,
    listDepth: 0,
    ordinal: null,
    quoteDepth: 0,
    hang: 0,
  };
}

/** 相同上下文，不同父 token。 */
function withParent(state: RenderState, parent: Token | null): RenderState {
  return { ...state, parent };
}

/** 内联样式的子节点保留外层父节点但脱去列表上下文。 */
function inlineChildren(state: RenderState): RenderState {
  return { ...state, listDepth: 0, ordinal: null, quoteDepth: 0, hang: 0 };
}

/**
 * 将一个 marked token 渲染为 ANSI 文本，并递归处理子 token。
 * @param token - 要渲染的 marked token。
 * @param listDepth - 外层列表的嵌套深度；驱动缩进和编号样式。
 * @param orderedListNumber - 外层有序列表项的当前序号；无序列表为 null。
 * @param parent - 父 token；链接内部跳过链接化，列表项内部会添加前缀。
 * @param highlight - 用于代码块的可选 cli-highlight 表面；null 禁用语法高亮。
 * @returns 该 token 渲染后的 ANSI 字符串；未渲染的 token 类型返回 ''。
 */
export function formatToken(
  token: Token,
  listDepth = 0,
  orderedListNumber: number | null = null,
  parent: Token | null = null,
  highlight: CliHighlight | null = null,
): string {
  return dispatch(token, {
    highlight,
    parent,
    listDepth,
    ordinal: orderedListNumber,
    quoteDepth: 0,
    hang: 0,
  });
}

/**
 * 将类型收窄到 `kind` 对应具体 marked token 的类型守卫。
 * 普通的 `switch` 收窄在此失效：Tokens.Generic 声明 `type: string`，
 * 因此每个分支的联合类型中都保留 Generic。针对 MarkedToken
 * （排除 Generic）进行守卫，可为逐类型渲染器得到精确类型。
 */
function isToken<K extends MarkedToken['type']>(
  token: Token,
  kind: K,
): token is Extract<MarkedToken, { type: K }> {
  return token.type === kind;
}

/** 扇出点：收窄 token 联合，然后委托给按类型的渲染函数。 */
function dispatch(token: Token, state: RenderState): string {
  noteFormatToken(token.raw ?? '');
  if (isToken(token, 'blockquote')) return renderBlockquote(token, state);
  if (isToken(token, 'checkbox')) return renderCheckbox(token);
  if (isToken(token, 'code')) return renderCodeBlock(token, state);
  if (isToken(token, 'codespan')) return renderCodeSpan(token);
  if (isToken(token, 'em')) return renderEmphasis(token, state);
  if (isToken(token, 'strong')) return renderStrong(token, state);
  if (isToken(token, 'del')) return renderDel(token, state);
  if (isToken(token, 'heading')) return renderHeading(token, state);
  if (isToken(token, 'hr')) return renderHr();
  if (isToken(token, 'image')) return renderImage(token, state);
  if (isToken(token, 'link')) return renderLink(token, state);
  if (isToken(token, 'list')) return renderList(token, state);
  if (isToken(token, 'list_item')) return renderListItem(token, state);
  if (isToken(token, 'paragraph')) return renderParagraph(token, state);
  if (isToken(token, 'space') || isToken(token, 'br')) return EOL;
  if (isToken(token, 'text')) return renderText(token, state);
  if (isToken(token, 'table')) return renderTable(token, state);
  if (isToken(token, 'escape')) return token.text;
  if (isMathToken(token)) return renderInlineMathToken(token);
  // 顶层数学块是独立的 MathBlock 节点；此路径只
  // 会看到嵌套在列表项/引用块中的块（或 formatToken 调用方）。
  if (isMathBlockToken(token)) return renderNestedMathBlock(token);
  if (isToken(token, 'def') || isToken(token, 'html')) {
    // 链接定义和原始 HTML 没有 ANSI 表示。
    return '';
  }
  // 未知 token 类型（marked 升级或扩展）回显其原始
  // 源，而不是悄悄丢弃它；verify-markdown-token-coverage
  // 直到该类型获得渲染器或显式忽略之前都会失败。
  logForDebugging(`Markdown token without a renderer, echoing raw source: ${token.type}`);
  return (token as { raw?: string }).raw ?? '';
}

/** 内联数学转为单行 Unicode；没有对应形式或
 *  渲染关闭时为精确源码。 */
function renderInlineMathToken(token: MathToken): string {
  return (getMathRendering() !== 'source' ? renderInlineMath(token.text) : undefined) ?? token.raw;
}

/**
 * 列表项或 blockquote 内的数学块没有自己的宽度来
 * 布局二维公式（且会被容器前缀截断），
 * 因此使用单行形式，否则保留其源码。
 */
function renderNestedMathBlock(token: MathToken): string {
  const rendered =
    getMathRendering() !== 'source' && !token.pending ? renderInlineMath(token.text) : undefined;
  return (rendered ?? token.raw.trim()) + EOL;
}

/**
 * 一个 blockquote 层级的边栏：第一层使用主题的
 * 弱化色，第二层更暗，更深的层级使用更细的八分之一
 * 竖条，使嵌套渐隐而不是重复相同的竖轨。
 */
function quoteGutter(depth: number): string {
  if (depth === 0) return colorize(QUOTE_BAR, getActiveTheme().subtle, 'foreground');
  if (depth === 1) return chalk.dim(QUOTE_BAR);
  return chalk.dim(QUOTE_BAR_DEEP);
}

function renderBlockquote(token: Tokens.Blockquote, state: RenderState): string {
  const depth = state.quoteDepth;
  // 子节点保留引用上下文（嵌套 blockquote 会增加
  // 深度），但丢弃列表状态，与 fresh() 完全一样。
  const childState = { ...fresh(state), quoteDepth: depth + 1 };
  const inner = token.tokens.map((child) => dispatch(child, childState)).join('');
  // 每行装订槽条；保持文本斜体但正常亮度——
  // chalk.dim 在深色主题上几乎不可见。内部的空行
  // 引用保留裸装订槽，使引用在段落之间保持可见
  // 间隙；只有 inner 最后一个换行后的空片段保持为空。
  const gutter = quoteGutter(depth);
  const lines = inner.split(EOL);
  // 空引用（单独一行的 `>`）仍显示一条竖线。
  if (lines.every((line) => line === '')) return gutter + EOL;
  return lines
    .map((line, index) => {
      if (line === '' || stripAnsi(line).trim() === '') {
        return index === lines.length - 1 ? line : gutter;
      }
      return `${gutter} ${chalk.italic(line)}`;
    })
    .join(EOL);
}

function renderCodeBlock(token: Tokens.Code, state: RenderState): string {
  // 暗色的 ```lang 起始行（语言标签 + 边界
  // 用于未高亮的块）+ 2 空格缩进；无闭合围栏（语法
  // 颜色或缩进已标记结束，它只会浪费垂直空间）。
  // 这种 ANSI 形式服务于嵌套代码（列表/引用内）和窄
  // CodeBlockFrame 的回退；顶层围栏通过该框架渲染
  // 共享下方 formatCodeBody 的组件。
  const theme = getActiveTheme();
  const openFence = colorize('```' + codeLanguageTag(token), theme.subtle, 'foreground');
  const indent = '  ';
  const body = formatCodeBody(token, state.highlight);
  if (body === '') {
    return `${openFence}${EOL}`;
  }
  return (
    openFence +
    EOL +
    body
      .split(EOL)
      .map((line) => (line === '' ? line : indent + line))
      .join(EOL) +
    EOL
  );
}

/**
 * 围栏信息字符串裁剪到其第一个词：以
 * "js meta" 开头的围栏命名为 js。第一个空白段之后的一切都是
 * 渲染器从不消费的元数据；完整源码保留在 token.text 中。
 */
export function codeLanguageTag(token: Tokens.Code): string {
  return (token.lang ?? '').trim().split(/\s+/)[0] ?? '';
}

/**
 * 围栏代码块的（带高亮或纯）正文，去除尾部空行。由 ANSI 围栏和 CodeBlockFrame 共享，
 * 使两种界面在高亮、语言解析和裁剪上保持一致。
 *
 * 永不抛出：cli-highlight 喂给 highlight.js，后者转换为 HTML 片段并可能在
 * 恶意输入上同步抛出。高亮管线中的任何失败都降级为纯正文——围栏和语言标签保留——
 * 而不是展开调用它的 React 渲染。
 */
export function formatCodeBody(token: Tokens.Code, highlight: CliHighlight | null): string {
  const plain = token.text.replace(/\n+$/, '');
  if (!highlight || plain === '') return plain;
  try {
    let language = 'plaintext';
    const tag = codeLanguageTag(token);
    if (tag) {
      if (highlight.supportsLanguage(tag)) {
        language = tag;
      } else {
        logForDebugging(
          `Language not supported while highlighting code, falling back to plaintext: ${tag}`,
        );
      }
    }
    const theme = getActiveTheme();
    noteCodeHighlight();
    const highlighted = highlight.highlight(token.text, {
      language,
      theme: buildSyntaxTheme(theme),
    });
    // 去掉所有末尾换行符：否则末尾空行会泄漏
    // 块末尾多出的空行。
    return highlighted.replace(/\n+$/, '') || plain;
  } catch (error) {
    logForDebugging(`Code highlighting threw, degrading the block to plaintext: ${String(error)}`);
    return plain;
  }
}

function renderEmphasis(token: Tokens.Em, state: RenderState): string {
  const inner = token.tokens.map((child) => dispatch(child, inlineChildren(state))).join('');
  return chalk.italic(inner);
}

function renderStrong(token: Tokens.Strong, state: RenderState): string {
  const inner = token.tokens.map((child) => dispatch(child, inlineChildren(state))).join('');
  return chalk.bold(inner);
}

/** 双波浪线删除线；marked 的 del 分词器从不配对单个
 *  波浪线，因此像 ~100 这样的近似记法保持字面。 */
function renderDel(token: Tokens.Del, state: RenderState): string {
  const inner = token.tokens.map((child) => dispatch(child, inlineChildren(state))).join('');
  return chalk.strikethrough(inner);
}

/**
 * 水平分隔线：主题弱化色中的三个破折号。
 *
 * 无尾随换行：周围的空格 token 已经分隔了各个块，因此该分隔线只占一行。
 * 当下一块不以换行开始时，appendBlockText 会补上换行。
 */
function renderHr(): string {
  return colorize(HR_DIVIDER, getActiveTheme().subtle, 'foreground');
}

/**
 * 将一个块 token 的渲染文本追加到累积文本中。每个
 * 可见块渲染器都会以换行结束输出，除了 hr
 * 分隔线；当这样一个未终止的块后面直接跟着
 * 不以自身换行开头的内容（例如紧接在标题前的
 * 分隔线，或两个相邻分隔线）时，会在此处插入
 * 行分隔，使分隔线永远不会与下一个块的
 * 第一行合并。
 */
export function appendBlockText(accumulated: string, block: string): string {
  if (accumulated !== '' && !accumulated.endsWith(EOL) && block !== '' && !block.startsWith(EOL)) {
    return accumulated + EOL + block;
  }
  return accumulated + block;
}

function renderHeading(token: Tokens.Heading, state: RenderState): string {
  const text = token.tokens.map((child) => dispatch(child, fresh(state))).join('');
  // 蓝色主色阶梯：H1 使用 mist 品牌蓝 +
  // 下划线，H2 用更浅的边框蓝，然后 H3 粗体、H4 粗斜体、
  // H5 为弱化斜体，H6 为弱化样式，使每一级读起来都更安静一分。
  const theme = getActiveTheme();
  const styled =
    token.depth === 1
      ? chalk.bold.underline(colorize(text, theme.accent, 'foreground'))
      : token.depth === 2
        ? chalk.bold(colorize(text, theme.permission, 'foreground'))
        : token.depth === 3
          ? chalk.bold(text)
          : token.depth === 4
            ? chalk.bold.italic(text)
            : token.depth === 5
              ? chalk.italic(colorize(text, theme.subtle, 'foreground'))
              : colorize(text, theme.subtle, 'foreground');
  // 一个尾部换行：标题下方的空行来自
  // 源自身的空行（后面的空格 token），而非此处。
  return styled + EOL;
}

/**
 * 图片引用：`[img]` 加上替代文本，通过 OSC 8 链接到源 URL。
 * 不获取任何内容；href 只是点击目标。
 * 不支持超链接时，普通形式同时显示替代文本和 URL。
 */
function renderImage(token: Tokens.Image, state: RenderState): string {
  const alt = token.text.replace(/\s+/g, ' ').trim();
  if (state.parent?.type === 'link') {
    // 在链接的 OSC 8 包装内，嵌套序列会覆盖真正的
    // href；将 alt（或 URL）显示为纯文本，像嵌套标签一样。
    return alt || token.href;
  }
  if (!supportsHyperlinks()) {
    return alt ? `[img] ${alt} (${token.href})` : token.href;
  }
  return createHyperlink(token.href, alt ? `[img] ${alt}` : '[img]');
}

function renderLink(token: Tokens.Link, state: RenderState): string {
  // mailto: 链接显示为纯邮箱地址，而不是可点击链接。
  if (token.href.startsWith('mailto:')) {
    return token.href.slice('mailto:'.length);
  }
  const label = token.tokens
    .map((child) => dispatch(child, withParent(fresh(state), token)))
    .join('');
  const plainLabel = stripAnsi(label);
  // 有意义的显示文本（与 URL 不同）会成为可点击的
  // 超链接；否则仅显示 URL。
  if (plainLabel && plainLabel !== token.href) {
    return createHyperlink(token.href, label);
  }
  return createHyperlink(token.href);
}

function renderList(token: Tokens.List, state: RenderState): string {
  // 有序列表总带数字 start（“”只出现在无序列表中），
  // 但类型并非如此，因此做防御性转换。
  const start = typeof token.start === 'number' ? token.start : 1;
  return token.items
    .map((item, index) => {
      const ordinal = token.ordered ? start + index : null;
      return dispatch(item, { ...state, ordinal });
    })
    .join('');
}

function renderListItem(token: Tokens.ListItem, state: RenderState): string {
  // 紧凑任务项将其复选框作为同级 token 放在……之前
  // 文本 token（松散项将其内联在段落中）。将其提升出
  // 在此处，使其落在标记与正文之间。
  const isTightTask = token.task === true && token.tokens[0]?.type === 'checkbox';
  const children = isTightTask ? token.tokens.slice(1) : token.tokens;
  const taskMark = isTightTask ? renderCheckbox(token.tokens[0] as Tokens.Checkbox) : '';
  const indent = ' '.repeat(state.hang);
  const marker =
    state.ordinal === null ? '-' : `${formatListMarker(state.listDepth + 1, state.ordinal)}.`;
  // 正文列：软换行续行、松散项的后续段落
  // 以及嵌套块对齐到超过一个标记宽度（加复选框）
  // 此项的缩进。嵌套列表以此为缩进，因此每个
  // 层级按一个标记宽度缩进。
  const bodyHang = state.hang + marker.length + 1 + stripAnsi(taskMark).length;
  const childState = withParent(
    { ...state, listDepth: state.listDepth + 1, hang: bodyHang },
    token,
  );
  // 文本/段落/引用块子节点渲染无缩进行，而
  // 下面的汇编会将其续行填充到正文列。一个嵌套
  // 列表已携带其绝对缩进（其项目继承
  // bodyHang），因此其行原样透传。
  const segments: Array<{ text: string; preindented: boolean }> = [];
  let raw = '';
  for (const child of children) {
    const part = dispatch(child, childState);
    if (child.type === 'list') {
      if (raw !== '') {
        segments.push({ text: raw, preindented: false });
        raw = '';
      }
      segments.push({ text: part, preindented: true });
    } else {
      // appendBlockText：文本 token 不结束自己的行，而
      // 下一个子节点必须从新行开始（简单拼接会粘在
      // 块拼在一起，join(EOL) 会产生双倍空行）。
      raw = appendBlockText(raw, part);
    }
  }
  if (raw !== '') segments.push({ text: raw, preindented: false });
  const tinted = colorize(marker, getActiveTheme().permission, 'foreground');
  const bodyIndent = ' '.repeat(bodyHang);
  let out = `${indent}${tinted} ${taskMark}`;
  let firstLine = true;
  for (const segment of segments) {
    const lines = segment.text.split(EOL);
    for (const line of lines) {
      if (firstLine) {
        out += line;
        firstLine = false;
        continue;
      }
      out += EOL + (line === '' || segment.preindented ? line : bodyIndent + line);
    }
  }
  if (out === '') return '';
  if (!out.endsWith(EOL)) out += EOL;
  return out;
}

/**
 * 宽度安全的 ASCII 任务复选框：字面 [x] / [ ] 在显示、复制以及去除 ANSI
 * 的测量中都能保持一致状态；带样式的字形对无法在所有终端字体中存活。
 * 尾随空格是到条目文本的分隔符。
 */
function renderCheckbox(token: Tokens.Checkbox): string {
  const mark = token.checked ? '[x]' : '[ ]';
  const color = token.checked ? getActiveTheme().success : getActiveTheme().subtle;
  return colorize(mark, color, 'foreground') + ' ';
}

function renderParagraph(token: Tokens.Paragraph, state: RenderState): string {
  return token.tokens.map((child) => dispatch(child, fresh(state))).join('') + EOL;
}

function renderText(token: Tokens.Text, state: RenderState): string {
  if (state.parent?.type === 'link') {
    // 已在链接内部：链接处理器将所有内容包在一个 OSC 8 中
    // 序列，而嵌套的会覆盖真正的 href。保持纯文本。
    return token.text;
  }

  // 列表标记、复选框和缩进属于 renderListItem：
  // 松散项的段落以全新状态到达这里，且行内
  // em/strong 子节点以 list_item 父节点经由这里递归。
  if (token.tokens) {
    return token.tokens.map((child) => dispatch(child, withParent(state, token))).join('');
  }
  return linkifyText(token.text);
}

type RenderedTableCell = {
  readonly content: string;
  readonly width: number;
};

function renderTableCell(
  cell: Tokens.TableCell | undefined,
  state: RenderState,
): RenderedTableCell {
  if (cell === undefined) return { content: '', width: 0 };
  const content = cell.tokens.map((child) => dispatch(child, fresh(state))).join('');
  return { content, width: stringWidth(stripAnsi(content)) };
}

function renderTable(token: Tokens.Table, state: RenderState): string {
  // 对每个单元格只分发和测量一次，而不是按宽度重复分发
  // pass、内容 pass 与对齐 pass（3x -> 1x 分派，2x -> 1x strip/width）。
  const renderedHeader = token.header.map((cell) => renderTableCell(cell, state));
  const renderedRows = token.rows.map((row) => row.map((cell) => renderTableCell(cell, state)));
  const allRows = [renderedHeader, ...renderedRows];

  // 列宽源自可见（已剥离 ANSI）的单元格文本；3 是
  // 最小值，使分隔行始终读起来像表格分隔线。
  const columnWidths = renderedHeader.map((_, colIndex) => {
    let widest = 3;
    for (const row of allRows) {
      const cell = row[colIndex];
      if (cell !== undefined && cell.width > widest) widest = cell.width;
    }
    return widest;
  });

  const headerLine = renderTableRow(renderedHeader, columnWidths, token.align);
  // 仅破折号 — 对齐冒号不会回显到输出中。
  const divider = `|${columnWidths.map((width) => `${'-'.repeat(width + 2)}|`).join('')}${EOL}`;
  const bodyLines = renderedRows
    .map((row) => renderTableRow(row, columnWidths, token.align))
    .join('');
  return headerLine + divider + bodyLines + EOL;
}

function renderTableRow(
  cells: readonly RenderedTableCell[],
  columnWidths: number[],
  aligns: Tokens.Table['align'],
): string {
  let line = '| ';
  cells.forEach((cell, index) => {
    line += padAligned(cell.content, cell.width, columnWidths[index], aligns[index]) + ' | ';
  });
  return line.trimEnd() + EOL;
}

/**
 * 将 `owner/repo#123` 引用替换为可点击的 GitHub 链接。
 * 终端不支持 OSC 8 超链接时为空操作。
 */
function linkifyIssueReferences(text: string): string {
  if (!supportsHyperlinks()) {
    return text;
  }
  return text.replace(
    ISSUE_REFERENCE_PATTERN,
    (_match, prefix, repo, issueNumber) =>
      prefix +
      createHyperlink(`https://github.com/${repo}/issues/${issueNumber}`, `${repo}#${issueNumber}`),
  );
}

/**
 * 给定嵌套深度的有序列表标记：深度 1 用数字，
 * 深度 2 用字母，深度 3 用罗马数字，更深用数字。
 */
function formatListMarker(listDepth: number, ordinal: number): string {
  switch (listDepth) {
    case 2:
      return toAlphaIndex(ordinal);
    case 3:
      return toRomanNumeral(ordinal);
    default:
      return ordinal.toString();
  }
}

/** 双射 26 进制转换：1 → a，26 → z，27 → aa。 */
function toAlphaIndex(n: number): string {
  if (n <= 0) return '';
  const digit = String.fromCharCode(97 + ((n - 1) % 26));
  return toAlphaIndex(Math.floor((n - 1) / 26)) + digit;
}

/** 标准贪心罗马数字符号表（小写）。 */
const ROMAN_SYMBOLS: ReadonlyArray<readonly [number, string]> = [
  [1000, 'm'],
  [900, 'cm'],
  [500, 'd'],
  [400, 'cd'],
  [100, 'c'],
  [90, 'xc'],
  [50, 'l'],
  [40, 'xl'],
  [10, 'x'],
  [9, 'ix'],
  [5, 'v'],
  [4, 'iv'],
  [1, 'i'],
];

function toRomanNumeral(n: number): string {
  let out = '';
  for (const [value, glyph] of ROMAN_SYMBOLS) {
    while (n >= value) {
      out += glyph;
      n -= value;
    }
  }
  return out;
}

/**
 * 根据对齐方式将 `content` 填充到 `targetWidth`。`displayWidth` 是
 * `content` 的可见宽度（调用方通过 stringWidth 对去除 ANSI 后的文本计算，
 * 因此内嵌的转义码不影响填充）。
 * @param content - 要填充的文本，可能携带 ANSI 码。
 * @param displayWidth - 去除 ANSI 码后 `content` 的可见宽度。
 * @param targetWidth - 将 `content` 填充到的列宽。
 * @param align - 对齐方式：'left'、'center'、'right'，或 null/undefined 表示左对齐。
 * @returns 用空格填充到 `targetWidth` 的 `content`。
 */
export function padAligned(
  content: string,
  displayWidth: number,
  targetWidth: number,
  align: 'left' | 'center' | 'right' | null | undefined,
): string {
  const extra = Math.max(0, targetWidth - displayWidth);
  if (align === 'center') {
    const left = Math.floor(extra / 2);
    return ' '.repeat(left) + content + ' '.repeat(extra - left);
  }
  if (align === 'right') {
    return ' '.repeat(extra) + content;
  }
  return content + ' '.repeat(extra);
}
