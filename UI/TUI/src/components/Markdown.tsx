// UI/TUI/src/components/Markdown.tsx
import { marked, type Token, type Tokens } from 'marked';
import React from 'react';

import type { TextDecoration } from '../ink/styles';
import { type CliHighlight, getCliHighlightPromise } from '../terminal-utils/cli-highlight';
import {
  appendBlockText,
  configureMarked,
  formatToken,
  stripPromptXMLTags,
} from '../terminal-utils/markdown';
import { isMathBlockToken, isMathToken } from '../terminal-utils/math';
import { isMermaidLang } from '../terminal-utils/mermaid';
import { getTheme } from '../theme';
import { getMathRendering, subscribeMathRendering } from '../tui-display-prefs';
import { Box, Text, useTheme } from '../ui';
import { CodeBlockFrame } from './CodeBlockFrame';
import { InlineMathParagraph } from './InlineMathParagraph';
import { MarkdownTable } from './MarkdownTable';
import { MathBlock } from './MathBlock';
import { MermaidDiagram } from './MermaidDiagram';

/**
 * Markdown 渲染组件：marked 分词 + ANSI 格式化。
 *
 * 表格 token 交给 MarkdownTable 渲染为带边框的 flexbox 布局，mermaid
 * 代码块交给 MermaidDiagram 画成 box-drawing 图，`$$` 公式块交给
 * MathBlock 排成多行 Unicode（三者都需要终端宽度，所以是独立节点而不是
 * ANSI 字符串）；行内公式在 formatToken 里转成单行 Unicode；
 * 其余块级内容由 formatToken 转成 ANSI 字符串，按块边界分批放进
 * Text（只去整段首尾空白）。代码块高亮由 cli-highlight 异步提供，
 * 加载完成后自动触发一次重渲染。无 markdown 语法的纯文本走快速
 * 路径，直接合成段落 token，省掉 lexer 调用。
 */

type Props = {
  children: string;
  /** 为 true 时全部文本内容以 dim 样式呈现 */
  dimColor?: boolean;
  /** 为 false 时跳过 token 缓存（流式尾部的内容逐帧变化，缓存必然失效） */
  cacheTokens?: boolean;
  /**
   * 段落是否可以将行内数学显示为图片（`mathRendering:
   * image`）。流式文本传入 false：段落若在流式传输中途
   * 切换为图片，会在读者眼前重新换行；稳定后的消息再切换。
   */
  inlineMathImages?: boolean;
  /**
   * 是否在词法分析前剥离模型内部的提示分析标签块
   * （`<commit_analysis>`、`<context>`、`<function_analysis>`、`<pr_analysis>`）。
   * 聊天正文保持默认；插件面板的
   * `ui.CodeBlock` 传入 false，使其原始代码逐行到达屏幕
   * （该 API 承诺原始代码，而非聊天的预处理）。
   */
  stripPromptTags?: boolean;
};

/**
 * ANSI 文本段的悬挂装饰：终端折行的续行会
 * 对齐到其所在行的引用竖线、列表标记或缩进之下，
 * 而不是回退到第 0 列。共用一个对象，因为
 * 样式 diff 与测量/绘制缓存按引用比较它。
 */
const HANG_DECORATION: TextDecoration = { hang: true };

// ---- token 缓存 ----
//
// marked.lexer 在组件重挂载时是最贵的开销；消息内容不可变，相同文本
// 必然产出相同 token，因此以原文为 key 缓存。
//
// 容量控制不能只看条数：Token 的 raw/text 字段是输入字符串的切片，
// 会钉住整段输入常驻内存；流式渲染时输入逐帧增长，若只按条数限流，
// LRU 会保留大量接近最终形态的快照（1MB 消息 ≈ 500 条 × 1MB ≈
// 500MB）。这里用字符预算限制保留量，超长内容干脆不缓存（重挂载时
// 重跑 lexer，极少发生且远比常驻便宜）。
const TOKEN_CACHE_CAPACITY = 200;
const TOKEN_CACHE_CHAR_BUDGET = 200_000;
const TOKEN_CACHE_MAX_SOURCE_LENGTH = 20_000;
const TEXT_BLOCK_BUDGET = 8192;
const tokenCache = new Map<string, Token[]>();
let tokenCacheChars = 0;

// 语法探针：全文都没有结构标记时才跳过 lexer，不能仅凭纯文本前缀
// 忽略后面的公式或 Markdown。`$` 与 `\` 覆盖 LaTeX 公式定界符。
const MD_SYNTAX_MARKERS = /[#*`|[>\-_~$\\]|\n\n|^\d+\. |\n\d+\. /;

function looksLikePlainText(s: string): boolean {
  return !MD_SYNTAX_MARKERS.test(s);
}

function lexWithCache(content: string, allowCache: boolean): Token[] {
  // 快速路径：纯文本直接合成单个段落 token，不触碰 lexer。
  if (looksLikePlainText(content)) {
    return [
      {
        type: 'paragraph',
        raw: content,
        text: content,
        tokens: [{ type: 'text', raw: content, text: content }],
      },
    ];
  }
  if (!allowCache) return marked.lexer(content);

  // 直接用内容字符串做 key：V8 在字符串头缓存哈希，首次插入后 Map
  // 查找无需再算哈希，也比 sha256 少一次摘要分配与碰撞风险。
  const hit = tokenCache.get(content);
  if (hit) {
    tokenCache.delete(content); // 提升为最近使用
    tokenCache.set(content, hit);
    return hit;
  }

  const tokens = marked.lexer(content);
  if (content.length > TOKEN_CACHE_MAX_SOURCE_LENGTH) return tokens;

  // 淘汰最旧条目（Map 保留插入顺序），直到同时满足
  // 计数和字符预算内。之前的完整 clear() 会炸掉整个
  // 缓存，每当长会话超过 200 个块——之后每个
  // 行重新挂载然后重跑词法分析器（滚过一段长会话
  // 卡顿）；只淘汰新来者挤掉的部分可保持工作
  // 设置预热。
  while (
    tokenCache.size >= TOKEN_CACHE_CAPACITY ||
    tokenCacheChars + content.length > TOKEN_CACHE_CHAR_BUDGET
  ) {
    const oldest = tokenCache.keys().next().value;
    if (oldest === undefined) break;
    tokenCache.delete(oldest);
    tokenCacheChars -= oldest.length;
  }
  tokenCache.set(content, tokens);
  tokenCacheChars += content.length;
  return tokens;
}

/**
 * 渲染为独立布局节点（一个感知宽度的组件）的 token，
 * 而不是并入 ANSI 文本段。StreamingMarkdown 也查询同一个
 * 谓词：独立节点与其相邻节点之间有固定的一行间距，
 * 而不是文本块那种由换行符推导出的间距。顶层
 * 围栏代码块也是如此（CodeBlockFrame）。
 */
export function isStandaloneToken(token: Token): boolean {
  return (
    token.type === 'table' ||
    token.type === 'code' ||
    isMermaidToken(token) ||
    isMathBlockToken(token)
  );
}

/** 段落的内联 token 中是否存在内联数学。 */
function hasInlineMath(token: Token): boolean {
  for (const child of (token as { tokens?: Token[] }).tokens ?? []) {
    if (isMathToken(child) || hasInlineMath(child)) return true;
  }
  return false;
}

function isMermaidToken(token: Token): token is Tokens.Code {
  return token.type === 'code' && isMermaidLang((token as Tokens.Code).lang);
}

/**
 * 把 lexer 产出的 token 列表转成 React 节点序列：table、mermaid 与公式块
 * 独立渲染，其余 token 的 ANSI 文本按完整块分批拼接，只去整段首尾空白。
 */
function renderTokensToNodes(
  tokens: Token[],
  highlight: CliHighlight | null,
  dimColor: boolean,
  inlineMathImages: boolean,
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let ansiText = '';
  let textParts: string[] = [];
  let afterOwnNode = false;

  const flushAnsiText = (): void => {
    if (!ansiText && textParts.length === 0) return;
    if (textParts.length === 0) {
      nodes.push(
        <Text key={nodes.length} dimColor={dimColor} decoration={HANG_DECORATION}>
          {ansiText.trim()}
        </Text>,
      );
    } else {
      textParts.push(ansiText);
      let first = 0;
      let last = textParts.length - 1;
      while (first < last && textParts[first]!.trimStart() === '') first++;
      while (last > first && textParts[last]!.trimEnd() === '') last--;
      textParts[first] = textParts[first]!.trimStart();
      textParts[last] = textParts[last]!.trimEnd();
      // 每个内部边界恰好用一个……替换一个源换行
      // 列子边界。只有整个文本跨度会裁剪外部空格。
      nodes.push(
        <Box key={nodes.length} flexDirection="column">
          {textParts.slice(first, last + 1).map((part, index) => (
            <Text key={index} dimColor={dimColor} decoration={HANG_DECORATION}>
              {index + first < last ? part.slice(0, -1) : part}
            </Text>
          ))}
        </Box>,
      );
    }
    ansiText = '';
    textParts = [];
  };

  for (const token of tokens) {
    const ownNodeBefore = afterOwnNode;
    afterOwnNode = false;
    if (token.type === 'table') {
      flushAnsiText();
      nodes.push(
        <MarkdownTable key={nodes.length} token={token as Tokens.Table} highlight={highlight} />,
      );
    } else if (inlineMathImages && token.type === 'paragraph' && hasInlineMath(token)) {
      flushAnsiText();
      nodes.push(
        <InlineMathParagraph
          key={nodes.length}
          token={token as Tokens.Paragraph}
          highlight={highlight}
        />,
      );
      afterOwnNode = true;
    } else if (ownNodeBefore && token.type === 'space') {
      // The blank line after a paragraph that became its own node is the
      // column gap now; as text it would flush as an empty node (an extra
      // gap row). In a text run the same newline is trimmed at the flush.
    } else if (isMathBlockToken(token)) {
      flushAnsiText();
      nodes.push(<MathBlock key={nodes.length} token={token} dimColor={dimColor} />);
    } else if (isMermaidToken(token)) {
      flushAnsiText();
      nodes.push(
        <MermaidDiagram
          key={nodes.length}
          token={token}
          highlight={highlight}
          dimColor={dimColor}
        />,
      );
    } else if (token.type === 'code') {
      // 顶层围栏获得 CodeBlockFrame（标题/轨道/内边距）；
      // 上方的 mermaid 分支将图表围栏路由到
      // MermaidDiagram（其回退会重新进入该帧），以及代码
      // 嵌套在列表/引用中时保留 formatToken 的 ANSI 路径。
      flushAnsiText();
      nodes.push(
        <CodeBlockFrame
          key={nodes.length}
          token={token as Tokens.Code}
          highlight={highlight}
          dimColor={dimColor}
        />,
      );
    } else {
      // appendBlockText 在（无换行的）hr 之后插入行分隔
      // 当下一块不开启自己的行时分隔符。
      ansiText = appendBlockText(ansiText, formatToken(token, 0, null, null, highlight));
      // 顶层 token 边界保留内联格式和代码围栏
      // 完好，同时让绘制器剔除已完成的屏幕外文本块。
      if (ansiText.length >= TEXT_BLOCK_BUDGET && ansiText.endsWith('\n')) {
        textParts.push(ansiText);
        ansiText = '';
      }
    }
  }

  flushAnsiText();
  return nodes;
}

/**
 * 混合渲染 Markdown 内容：表格用带边框的 flexbox 组件，其余内容由
 * formatToken 生成 ANSI 字符串放入 Text。高亮对象异步就绪后自动刷新。
 *
 * memo by content: finished transcript blocks render with the SAME string
 * identity for the whole session (StreamingMarkdown keeps its stable prefix
 * identity-stable precisely to hit this); without the memo every parent
 * re-render re-ran the full token>ANSI>yoga pipeline for every settled
 * block - the dominant long-output stall (string-width via wrap-ansi, 60%+
 * of CPU in streaming profiles).
 */
function MarkdownImpl({
  children,
  dimColor = false,
  cacheTokens = true,
  inlineMathImages = true,
  stripPromptTags = true,
}: Props): React.ReactNode {
  const [highlight, setHighlight] = React.useState<CliHighlight | null>(null);
  // 行内数学公式已烘焙进 ANSI 文本中，因此该开关必须使
  // 下方的 memo（MathBlock 节点自行订阅）。
  const mathRendering = React.useSyncExternalStore(subscribeMathRendering, getMathRendering);
  // 渲染结果把主题色烤进 ANSI（链接 accent、行内代码 permission、列表点...）。
  // 消费主题上下文让这个 memo 组件在换主题时也重渲染（context 更新绕过
  // React.memo）；memo 依赖取**调色板身份**而非名字--`auto` 明暗翻转时名字
  // 不变但色板换了，只按名字会漏。
  const [themeName] = useTheme();
  const palette = getTheme(themeName);

  React.useEffect(() => {
    let mounted = true;
    void getCliHighlightPromise().then((loaded) => {
      if (mounted) setHighlight(loaded);
    });
    return () => {
      mounted = false;
    };
  }, []);

  configureMarked();

  const renderedNodes = React.useMemo(() => {
    const source = stripPromptTags ? stripPromptXMLTags(children) : children;
    return renderTokensToNodes(
      lexWithCache(source, cacheTokens),
      highlight,
      dimColor,
      // 暗淡文本（思考）无法使图像变暗，因此它保留 Unicode。
      inlineMathImages && mathRendering === 'image' && !dimColor,
    );
  }, [
    children,
    dimColor,
    highlight,
    cacheTokens,
    mathRendering,
    inlineMathImages,
    palette,
    stripPromptTags,
  ]);

  return (
    <Box flexDirection="column" gap={1}>
      {renderedNodes}
    </Box>
  );
}

/**
 * 记忆化的 Markdown：当内容字符串是同一引用时跳过整个
 * token>ANSI>layout 管线（见 MarkdownImpl 的文档注释）。
 */
export const Markdown = React.memo(
  MarkdownImpl,
  (prev, next) =>
    prev.children === next.children &&
    prev.dimColor === next.dimColor &&
    prev.cacheTokens === next.cacheTokens &&
    prev.inlineMathImages === next.inlineMathImages &&
    prev.stripPromptTags === next.stripPromptTags,
);
