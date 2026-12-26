// UI/TUI/src/components/InlineMathParagraph.tsx
import type { Token, Tokens } from 'marked';
import React from 'react';

import type { DOMElement } from '../ink/dom';
import { useTerminalSize } from '../ink/hooks/useTerminalSize';
import { measureElement } from '../ink/measure-element';
import {
  INLINE_MEDIA_MAX,
  inlineMediaPlaceholder,
  type InlineRow,
  layoutInlineMedia,
} from '../math/inline-layout';
import {
  type MathRaster,
  type MathRenderRequest,
  type MathRenderResult,
  peekMathRaster,
  renderMathRaster,
} from '../math/renderer';
import type { CliHighlight } from '../terminal-utils/cli-highlight';
import { formatToken } from '../terminal-utils/markdown';
import { isMathToken, type MathToken, renderInlineMath } from '../terminal-utils/math';
import { getTheme } from '../theme';
import { getMathImageBacking, subscribeMathImageBacking } from '../tui-display-prefs';
import {
  Box,
  Image,
  Text,
  useTerminalImageCellSize,
  useTerminalImageProtocol,
  useTerminalImages,
} from '../ui';
import { useTerminalBackground, useTheme } from './design-system/ThemeProvider';
import { useMathPreviewOpener } from './math-preview';
import { themeInkHex } from './MathBlock';

/**
 * 行内公式以终端图片显示的顶层段落
 * （`mathRendering: image`、Kitty 或 Sixel 图形、已测量的单元格尺寸）。
 *
 * 在能整体切换之前，它的渲染与普通 <Text> 段落完全一样：
 * 段落宽度已测量，且每个公式都已稳定（排版为单行图片，
 * 或已失败）。随后切换只发生一次，因此逐个到达的公式
 * 绝不会移动换行点。失败的公式或在单行上会缩小到
 * 不可辨认的公式保留其 Unicode 形式。每一行由
 * `layoutInlineMedia` 布局，绘制为文本片段，中间夹着单行
 * <Image> 槽位。
 */

type Props = {
  token: Tokens.Paragraph;
  highlight: CliHighlight | null;
};

const WIDTH_PROBE = ' '.repeat(1024);

/** 测量冻结前应用的不同宽度（见 Divider）。 */
const MAX_APPLIED_MEASUREMENTS = 4;

export function InlineMathParagraph({ token, highlight }: Props): React.ReactNode {
  const plain = React.useMemo(
    () => formatToken(token, 0, null, null, highlight).trim(),
    [token, highlight],
  );
  const formulas = React.useMemo(
    () => collectInlineMath(token).slice(0, INLINE_MEDIA_MAX),
    [token],
  );
  const graphics = useTerminalImages(formulas.length > 0);
  const protocol = useTerminalImageProtocol();
  const cellSize = useTerminalImageCellSize();
  const [themeName] = useTheme();
  const color = themeInkHex(getTheme(themeName).text);
  const previewMath = useMathPreviewOpener();
  const backdrop = React.useSyncExternalStore(subscribeMathImageBacking, getMathImageBacking);
  const composited = backdrop === 'terminal';
  const terminalBackground = useTerminalBackground();
  const width = useMeasuredWidth();

  const requests = React.useMemo((): MathRenderRequest[] | undefined => {
    if (
      !graphics ||
      (protocol !== 'kitty' && protocol !== 'sixel') ||
      cellSize === undefined ||
      color === undefined
    )
      return undefined;
    if (width.value === undefined || formulas.length === 0) return undefined;
    return formulas.map((formula) => ({
      tex: formula.text,
      display: false,
      color,
      cellSize,
      maxColumns: width.value!,
      maxRows: 1,
    }));
  }, [graphics, protocol, cellSize, color, width.value, formulas]);
  const results = useSettledRasters(requests);

  const layout = React.useMemo((): { rows: InlineRow[]; media: MediaSlot[] } | undefined => {
    if (results === undefined || width.value === undefined) return undefined;
    const media: MediaSlot[] = [];
    const slot = new Map<MathToken, string>();
    formulas.forEach((formula, index) => {
      const result = results[index]!;
      // 失败以及未能放入一行的公式保留其 Unicode。
      if (!result.ok || result.raster.rows !== 1) return;
      slot.set(formula, inlineMediaPlaceholder(media.length, result.raster.columns));
      media.push({ formula, raster: result.raster });
    });
    if (media.length === 0) return undefined;
    const formatted = formatToken(withPlaceholders(token, slot), 0, null, null, highlight).trim();
    const rows = layoutInlineMedia(
      formatted,
      width.value,
      media.map((entry) => entry.raster.columns),
    );
    return rows === undefined ? undefined : { rows, media };
  }, [results, width.value, formulas, token, highlight]);

  return (
    <Box ref={width.ref} flexDirection="column">
      {/* Width probe: the message column shrinks to its widest line, and
          images are wider than the Unicode they replace. A zero-height line
          of spaces stretches this box to the width the parent can grant, so
          the measurement is the available width, not the plain text's. */}
      <Box height={0} overflow="hidden">
        <Text wrap="truncate">{WIDTH_PROBE}</Text>
      </Box>
      {layout === undefined ? (
        <Text>{plain}</Text>
      ) : (
        layout.rows.map((row, rowIndex) => (
          <Box
            key={rowIndex}
            flexDirection="row"
            height={1}
            softWrapContinuation={
              row.continuation ? (row.gap ? -1 : 1) * layout.rows[rowIndex - 1]!.width : undefined
            }
          >
            {row.pieces.map((piece, pieceIndex) => {
              if (piece.kind === 'text') {
                return (
                  <Box key={`t${pieceIndex}`} width={piece.width} flexShrink={0}>
                    <Text wrap="truncate">{piece.text}</Text>
                  </Box>
                );
              }
              const { formula, raster } = layout.media[piece.index]!;
              // 以公式槽位为键，因此未变化的布局会保留
              // 同一图像节点（放置跟随节点标识）。该
              // 转录呈现是让 Sixel 绘制单行
              // 根本不会放槽位，并在视口处裁剪而不是丢弃它
              // 边缘 —— 与块级公式使用相同的约定。
              const formulaRequest = requests?.[piece.index];
              const painted = (
                <Image
                  {...(composited ? {} : { transparent: true })}
                  lineArt
                  presentation="transcript"
                  source={raster.source}
                  width={piece.columns}
                  height={1}
                  alt={formula.text}
                  copyText={formula.raw}
                >
                  <Text dimColor wrap="truncate">
                    {renderInlineMath(formula.text) ?? formula.raw}
                  </Text>
                </Image>
              );
              const image = composited ? (
                <Box
                  width={piece.columns}
                  height={1}
                  flexShrink={0}
                  backgroundColor={terminalBackground}
                >
                  {painted}
                </Box>
              ) : (
                painted
              );
              return previewMath === undefined || formulaRequest === undefined ? (
                <React.Fragment key={`m${piece.index}:${raster.key}`}>{image}</React.Fragment>
              ) : (
                <Box
                  key={`m${piece.index}:${raster.key}`}
                  onClick={(event) => {
                    event.stopImmediatePropagation();
                    previewMath({
                      tex: formula.text,
                      request: formulaRequest,
                      source: raster.source,
                    });
                  }}
                >
                  {image}
                </Box>
              );
            })}
          </Box>
        ))
      )}
    </Box>
  );
}

type MediaSlot = { readonly formula: MathToken; readonly raster: MathRaster };

/** 段落的行内数学 token，按阅读顺序排列。 */
function collectInlineMath(token: Token): MathToken[] {
  const found: MathToken[] = [];
  const walk = (tokens: readonly Token[] | undefined): void => {
    for (const child of tokens ?? []) {
      if (isMathToken(child)) found.push(child);
      else walk((child as { tokens?: Token[] }).tokens);
    }
  };
  walk((token as { tokens?: Token[] }).tokens);
  return found;
}

/** `token` 的副本，其中列出的数学 token 格式化为占位符片段。 */
function withPlaceholders<T extends Token>(token: T, slot: ReadonlyMap<MathToken, string>): T {
  const children = (token as { tokens?: Token[] }).tokens;
  if (children === undefined) return token;
  return {
    ...token,
    tokens: children.map((child) => {
      const placeholder = isMathToken(child) ? slot.get(child) : undefined;
      return placeholder !== undefined
        ? ({ type: 'escape', raw: child.raw, text: placeholder } as Tokens.Escape)
        : withPlaceholders(child, slot);
    }),
  };
}

/**
 * 所有请求都落定后每个请求的结果；首次渲染时使用缓存集
 * （滚回视野的段落会立即切换）。
   */
function useSettledRasters(
  requests: readonly MathRenderRequest[] | undefined,
): readonly MathRenderResult[] | undefined {
  const key = requests === undefined ? undefined : requests.map(requestKey).join('\u0001');
  const cached = React.useMemo(() => {
    if (requests === undefined) return undefined;
    const peeked = requests.map(peekMathRaster);
    return peeked.every((result) => result !== undefined)
      ? (peeked as MathRenderResult[])
      : undefined;
    // `key` 捕获每个请求的所有字段。
  }, [key]);
  const [settled, setSettled] = React.useState<{
    readonly key: string;
    readonly results: readonly MathRenderResult[];
  }>();
  React.useEffect(() => {
    if (requests === undefined || cached !== undefined || key === undefined) return;
    let live = true;
    void Promise.all(requests.map(renderMathRaster)).then((results) => {
      if (live) setSettled({ key, results });
    });
    return () => {
      live = false;
    };
  }, [key]);
  if (cached !== undefined) return cached;
  return settled !== undefined && settled.key === key ? settled.results : undefined;
}

function requestKey(request: MathRenderRequest): string {
  return [
    request.tex,
    request.color,
    request.cellSize.width,
    request.cellSize.height,
    request.maxColumns,
    request.maxRows,
  ].join('\u0000');
}

/**
 * 段落盒子的布局宽度。其宽度来自父级而非自身内容，但来自 Divider 的防护
 * 仍会限制每种终端宽度下可应用的不同宽度数量，以防布局出现反馈循环。
 */
function useMeasuredWidth(): {
  ref: React.RefObject<DOMElement | null>;
  value: number | undefined;
} {
  const { columns } = useTerminalSize();
  const ref = React.useRef<DOMElement | null>(null);
  const [value, setValue] = React.useState<number>();
  const negotiation = React.useRef({ columns, applied: [] as number[], frozen: false });
  React.useLayoutEffect(() => {
    const node = ref.current;
    if (node === null) return;
    const state = negotiation.current;
    if (state.columns !== columns) {
      state.columns = columns;
      state.applied = [];
      state.frozen = false;
    }
    if (state.frozen) return;
    const measured = Math.floor(measureElement(node).width);
    if (measured <= 0 || measured === value) return;
    if (state.applied.includes(measured) || state.applied.length >= MAX_APPLIED_MEASUREMENTS) {
      state.frozen = true;
      return;
    }
    state.applied.push(measured);
    setValue(measured);
  });
  return { ref, value };
}
