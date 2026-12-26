// UI/TUI/src/components/StreamingMarkdown.tsx
import { marked, type Token } from 'marked';
import React from 'react';

import { t } from '../i18n';
import { Box } from '../ink/components/Box';
import { configureMarked, formatToken, stripPromptXMLTags } from '../terminal-utils/markdown';
import { isMathBlockToken, mayBecomeCodeSpan } from '../terminal-utils/math';
import { isStandaloneToken, Markdown } from './Markdown';

/**
 * 将流式 markdown 渲染为已封存的、由已完成顶层块组成的组。
 * 随着文本到达，只有未封存的组和增长中的最后一个块会变化。
 * marked.lexer() 将未闭合的围栏保留在单个 token 内，而下面的
 * 边界分析保留了整文档格式化器的行间距。
 */
/**
 * 流式期间不稳定后缀的尾部预算。粘性视图只
 * 显示最后一个视口的行，但后缀 Text 每帧都会重新折行——
 * 无界的后缀（一整段巨大且没有块边界来推进前缀的
 * 段落）会使每帧开销变为 O(total)。后缀
 * 被裁剪到这么多字符（优先在段落边界处），
 * 并带有说明丢弃量的前导标记；定稿时通过非流式路径
 * 一次性渲染完整文本。
 *
 * 切点是粘性的（仅当后缀超过预算 +
 * 步长时才推进）：每帧滑动的切点会破坏仅追加增长，
 * 且布局层的增量折行会退化为对
 * 整个尾部每个 token 重新全量折行。
 */
const SUFFIX_TAIL_BUDGET = 3584;
const SUFFIX_BOUNDARY_LOOKBACK = 2048;
const SUFFIX_CUT_STEP = 1024;
const STABLE_BLOCK_BUDGET = 8192;

function clipSuffixTail(suffix: string, cut: { current: number }): string {
  const total = suffix.length;
  // 稳定前缀推进会让 suffix 变短：旧裁剪点失效时必须复位，否则只剩
  // “已折叠 N 字”占位行而把新尾部整段切掉。
  if (total <= SUFFIX_TAIL_BUDGET || cut.current >= total) {
    cut.current = 0;
    return suffix;
  }
  // 仅当后缀超出预算一个……时才推进粘性裁剪点
  // 完整步长，优先选择回看窗口内的段落边界。
  if (total - cut.current > SUFFIX_TAIL_BUDGET + SUFFIX_CUT_STEP) {
    const windowStart = total - SUFFIX_TAIL_BUDGET;
    const boundary = suffix.lastIndexOf('\n\n', windowStart + SUFFIX_BOUNDARY_LOOKBACK);
    cut.current =
      boundary !== -1 && boundary >= windowStart - SUFFIX_BOUNDARY_LOOKBACK
        ? boundary + 2
        : windowStart;
  }
  const dropped = cut.current;
  return `${t('streaming-folded', { count: dropped })}\n\n${suffix.slice(cut.current)}`;
}

type StableBoundary = {
  /** 当两个 Markdown 组件无法复现内联边界时为 false。 */
  safe: boolean;
  /** 后续文本块之前的空显示行。 */
  gap: number;
  /** 独立节点（表格、mermaid 图、数学块）使用 Markdown 的
   *  固定节点间距，而非文本换行间距。 */
  endsWithNode: boolean;
  /** 独立节点之后的空白会变成两个独立节点之间的零高度节点。 */
  trailingEmptyTextNode: boolean;
};

const UNSAFE_BOUNDARY: StableBoundary = {
  safe: false,
  gap: 0,
  endsWithNode: false,
  trailingEmptyTextNode: false,
};

/**
 * 格式化输出可证明为空的 token 类型，取自
 * markdown 分发表：`space`/`br` 发出单个换行，
 * `def`/`html` 不发出任何内容（`del` 渲染可见的删除线文本，
 * 像任何文本 token 一样动态格式化）。与
 * `analyzeSuffixStart` 保持同步，后者将同一集合拆分为 "newline" 和
 * "empty" 两半。
 */
function isBlankTokenType(type: string): boolean {
  return type === 'space' || type === 'br' || type === 'def' || type === 'html';
}

/** 空白 token 贡献的换行数：`space`/`br` 为一个，否则为零。 */
function blankTokenNewlines(type: string): number {
  return type === 'space' || type === 'br' ? 1 : 0;
}

/**
 * 使用与 Markdown 相同的格式化器分析候选稳定 token。
 * 两个拆分半段都会裁掉外侧空白，因此尾部换行数
 * 决定 Yoga 间距：一个换行只是开始下一行；每多一个
 * 换行就是真正的一个空行。独立节点是单独的布局节点，
 * 因此保持 Markdown 固定的一行节点间距。
 *
 * 只有最后一个能产生可见文本的 token 决定结果，因此
 * 反向遍历该区域，逐个 token 格式化，而不是在每个新
 * 边界拼接（并做语法高亮）每个已稳定块。常见情况下
 * `formatToken` 只运行一次。
 */
function analyzeStableBoundary(tokens: readonly Token[], suffixIndex: number): StableBoundary {
  // 独立节点会重置累积文本，因此只保留其后的片段
  // 最后一个才重要；它之前的任何内容已折叠进节点分支。
  let segmentStart = 0;
  let hasNode = false;
  for (let i = suffixIndex - 1; i >= 0; i--) {
    if (isStandaloneToken(tokens[i]!)) {
      segmentStart = i + 1;
      hasNode = true;
      break;
    }
  }

  // 跳过尾部连续的空白 token，将其换行存入：它们位于
  // 位于最后可见文本之后，因此只会延长其换行序列。
  let blankNewlines = 0;
  let cursor = suffixIndex - 1;
  while (cursor >= segmentStart && isBlankTokenType(tokens[cursor]!.type)) {
    blankNewlines += blankTokenNewlines(tokens[cursor]!.type);
    cursor--;
  }

  // 向后格式化，直到某个 token 真正产生可见文本。一个 token
  // 若格式化后为空，则并入换行序列并跳过。
  for (let i = cursor; i >= segmentStart; i--) {
    const token = tokens[i]!;
    const ansiText = formatToken(token);
    if (ansiText.trim() === '') {
      blankNewlines += ansiText.match(/\n+$/)?.[0].length ?? 0;
      continue;
    }
    const trailingNewlines = (ansiText.match(/\n+$/)?.[0].length ?? 0) + blankNewlines;
    // 零换行边界（尤其是 `hr` 后紧跟散文）
    // 应放在单个 Markdown 组件中；分离的列子节点会强制
    // 整文档格式化器不包含的换行符。
    if (trailingNewlines === 0) return UNSAFE_BOUNDARY;
    return {
      safe: true,
      gap: Math.max(0, trailingNewlines - 1),
      endsWithNode: false,
      trailingEmptyTextNode: false,
    };
  }

  if (hasNode) {
    return {
      safe: true,
      gap: 1,
      endsWithNode: true,
      // 节点后的空白仍占据一个零高度的文本节点
      // 在两个独立节点之间。
      trailingEmptyTextNode: blankNewlines > 0,
    };
  }
  // 仅 Definitions/原始 HTML 不会渲染任何内容；推进它们不会带来稳定的
  // 工作，并可能丢失属于下一个可见块的空白。
  return UNSAFE_BOUNDARY;
}

type SuffixStart = {
  kind: 'text' | 'node' | undefined;
  leadingNewlines: number;
};

/** 找到第一个可见的后缀节点，而不格式化正在增长的 token。
 * 不可见的定义/HTML 周围的空白在整体渲染中属于内部内容，但在拆分后缀的
 * 开头会被裁剪，因此要显式地将其计入边界间隙。 */
function analyzeSuffixStart(tokens: readonly Token[], startIndex: number): SuffixStart {
  let leadingNewlines = 0;
  for (let i = startIndex; i < tokens.length; i++) {
    const token = tokens[i];
    if (token === undefined) break;
    if (isStandaloneToken(token)) return { kind: 'node', leadingNewlines };
    if (token.type === 'space' || token.type === 'br') {
      leadingNewlines += 1;
      continue;
    }
    if (token.type === 'def' || token.type === 'html') continue;
    return { kind: 'text', leadingNewlines };
  }
  return { kind: undefined, leadingNewlines };
}

function gapBetween(boundary: StableBoundary, start: SuffixStart): number {
  if (start.kind === undefined) return 0;
  if (boundary.endsWithNode) {
    return start.kind === 'node' && (boundary.trailingEmptyTextNode || start.leadingNewlines > 0)
      ? 2
      : 1;
  }
  return start.kind === 'node' ? 1 : boundary.gap + start.leadingNewlines;
}

type StableBlocks = {
  blocks: Array<{ text: string; gap: number }>;
  end: number;
  tokens: Token[];
  tail: string;
  tailGap: number;
  boundary: StableBoundary | undefined;
  definitions: boolean;
};

export function StreamingMarkdown({
  children,
  dimColor = false,
}: {
  children: string;
  dimColor?: boolean;
}): React.ReactNode {
  // 前缀跟踪源码偏移；其已渲染的块一旦……便封存
  // 使推进的边界永远不必重新解析整个累积的答案。
  const prefixRef = React.useRef('');
  const blocksRef = React.useRef<StableBlocks>({
    blocks: [],
    end: 0,
    tokens: [],
    tail: '',
    tailGap: 0,
    boundary: undefined,
    definitions: false,
  });
  const cutRef = React.useRef(0);
  const boundaryGapRef = React.useRef(0);
  const prefixVisibleRef = React.useRef(false);
  const prefixEndsWithNodeRef = React.useRef(false);
  const prefixTrailingEmptyTextRef = React.useRef(false);

  // 下方的边界词法分析必须看到相同的分词器扩展（数学
  // 块）作为 Markdown 子节点，否则两者会在块边界上不一致。
  configureMarked();
  const stripped = stripPromptXMLTags(children);

  // 若文本被替换则重置（防御性；通常由卸载处理）
  if (!stripped.startsWith(prefixRef.current)) {
    prefixRef.current = '';
    cutRef.current = 0;
    boundaryGapRef.current = 0;
    prefixVisibleRef.current = false;
    prefixEndsWithNodeRef.current = false;
    prefixTrailingEmptyTextRef.current = false;
    blocksRef.current = {
      blocks: [],
      end: 0,
      tokens: [],
      tail: '',
      tailGap: 0,
      boundary: undefined,
      definitions: false,
    };
  }

  // 仅从当前边界开始词法分析——O(不稳定长度)，而不是 O(全文)
  const boundary = prefixRef.current.length;
  const tokens = marked.lexer(stripped.substring(boundary));
  const blocks = blocksRef.current;
  // 引用定义具有文档范围的作用域，包括引用
  // 位于增长的后缀中。这些文档不能使用独立的解析器。
  if (!blocks.definitions && Object.keys(tokens.links).length > 0) {
    blocks.definitions = true;
    blocks.blocks = [];
    blocks.tokens = [];
    blocks.end = 0;
    blocks.boundary = undefined;
  }

  // 最后一个非空白 token 是增长中的块；之前的一切都是最终的
  let lastContentIdx = tokens.length - 1;
  while (lastContentIdx >= 0 && tokens[lastContentIdx].type === 'space') {
    lastContentIdx--;
  }
  // 段落之后带有未闭合反引号运行的块公式是
  // 暂定直到出现空行：该连续段的闭合符可能仍会到来并
  // 将两者变成一个代码跨度，因此段落保持未封存。
  let consumed = 0;
  for (let i = 0; i < lastContentIdx; i++) {
    const token = tokens[i]!;
    if (
      token.type === 'paragraph' &&
      isMathBlockToken(tokens[i + 1]) &&
      mayBecomeCodeSpan(token.raw, stripped.substring(boundary + consumed + token.raw.length))
    ) {
      lastContentIdx = i;
      break;
    }
    consumed += token.raw.length;
  }
  let advance = 0;
  for (let i = 0; i < lastContentIdx; i++) {
    advance += tokens[i].raw.length;
  }
  let suffixTokenIndex = 0;
  if (advance > 0) {
    const stableBoundary = analyzeStableBoundary(tokens, lastContentIdx);
    if (stableBoundary.safe) {
      if (!blocks.definitions) {
        let end = boundary;
        for (let index = 0; index < lastContentIdx; index++) {
          const token = tokens[index]!;
          blocks.tokens.push(token);
          end += token.raw.length;
          if (end - blocks.end < STABLE_BLOCK_BUDGET) continue;
          const blockBoundary = analyzeStableBoundary(blocks.tokens, blocks.tokens.length);
          if (!blockBoundary.safe) continue;
          const gap =
            blocks.boundary === undefined
              ? 0
              : gapBetween(blocks.boundary, analyzeSuffixStart(blocks.tokens, 0));
          // 将封存切片从增长的源缓冲区分离，保留
          // UTF-16 代码单元，而非固定每个历史完整回复。
          const text = Buffer.from(stripped.substring(blocks.end, end), 'utf16le').toString(
            'utf16le',
          );
          blocks.blocks.push({ text, gap });
          blocks.end = end;
          blocks.boundary = blockBoundary;
          blocks.tokens = [];
        }
        blocks.tail = stripped.substring(blocks.end, boundary + advance);
        blocks.tailGap =
          blocks.boundary === undefined
            ? 0
            : gapBetween(blocks.boundary, analyzeSuffixStart(blocks.tokens, 0));
      }
      prefixRef.current = stripped.substring(0, boundary + advance);
      boundaryGapRef.current = stableBoundary.gap;
      prefixVisibleRef.current = true;
      prefixEndsWithNodeRef.current = stableBoundary.endsWithNode;
      prefixTrailingEmptyTextRef.current = stableBoundary.trailingEmptyTextNode;
      suffixTokenIndex = lastContentIdx;
    }
  }

  if (blocks.definitions) {
    return (
      <Markdown dimColor={dimColor} inlineMathImages={false} cacheTokens={false}>
        {stripped}
      </Markdown>
    );
  }

  const stablePrefix = prefixRef.current;
  const prefixTail = blocks.tail;
  const suffixSource = stripped.substring(stablePrefix.length);
  const unstableSuffix = clipSuffixTail(suffixSource, cutRef);
  const suffixStart =
    cutRef.current > 0
      ? { kind: 'text' as const, leadingNewlines: 0 }
      : analyzeSuffixStart(tokens, suffixTokenIndex);
  const boundaryGap =
    prefixVisibleRef.current && suffixStart.kind !== undefined
      ? prefixEndsWithNodeRef.current
        ? suffixStart.kind === 'node' &&
          (prefixTrailingEmptyTextRef.current || suffixStart.leadingNewlines > 0)
          ? 2
          : 1
        : suffixStart.kind === 'node'
          ? 1
          : boundaryGapRef.current + suffixStart.leadingNewlines
      : 0;

  // suffixSource 严格从 stablePrefix 之后切出：二者结构上永不重叠，suffix 只可能
  // 为空（没有新内容）。旧的 startsWith(stablePrefix) 启发式还会误伤“恰好以相同
  // 字符开头”的合法短后缀，导致尾部内容被整段隐藏。
  const hasDistinctSuffix = unstableSuffix !== '' && suffixSource !== '';

  return (
    <Box flexDirection="column">
      {blocks.blocks.map((block, index) => (
        <Box key={index} flexDirection="column" marginTop={block.gap}>
          <Markdown dimColor={dimColor} inlineMathImages={false}>
            {block.text}
          </Markdown>
        </Box>
      ))}
      {prefixTail && (
        <Box key="prefix" flexDirection="column" marginTop={blocks.tailGap}>
          <Markdown dimColor={dimColor} inlineMathImages={false}>
            {prefixTail}
          </Markdown>
        </Box>
      )}
      {hasDistinctSuffix && (
        <Box key="suffix" flexDirection="column" marginTop={boundaryGap}>
          <Markdown dimColor={dimColor} inlineMathImages={false} cacheTokens={false}>
            {unstableSuffix}
          </Markdown>
        </Box>
      )}
    </Box>
  );
}
