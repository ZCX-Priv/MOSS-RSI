// UI/TUI/src/components/MathBlock.tsx
import React from 'react';

import { useTerminalSize } from '../ink/hooks/useTerminalSize';
import { stringWidth } from '../ink/string-width';
import { LARGE_DISPLAY_EX_TO_CELL_HEIGHT, XLARGE_DISPLAY_EX_TO_CELL_HEIGHT } from '../math/layout';
import {
  type MathRaster,
  type MathRenderRequest,
  peekMathRaster,
  renderMathRaster,
} from '../math/renderer';
import { type MathToken, renderDisplayMath, renderInlineMath } from '../terminal-utils/math';
import { getTheme } from '../theme';
import {
  getMathImageBacking,
  getMathImageScale,
  getMathRendering,
  subscribeMathImageBacking,
  subscribeMathImageScale,
  subscribeMathRendering,
} from '../tui-display-prefs';
import { Box, Image, Text, useTerminalImageCellSize, useTerminalImages } from '../ui';
import { useTerminalBackground, useTheme } from './design-system/ThemeProvider';
import { useMathPreviewOpener } from './math-preview';

/**
 * 将 `$$…$$` / `\[…\]` 块渲染为显示模式 Unicode：分数和运算符上下限
 * 跨多行堆叠，像代码块主体一样缩进。
 * 缩进是布局内边距而非前导空格，因此换行的单行回退在每一行都保持缩进。
 *
 * 堆叠布局无法换行，因此当它宽于视口时，块回退到单行形式
 * （像散文一样换行）；若连单行也没有，则回退到精确源码。
 * 块仍在流式传输时（尚无结束符）、公式不受支持时以及设置关闭时，
 * 显示的也是源码。
 *
 * 当 `mathRendering: image` 时，完整的块由 MathJax 排版，并在终端支持图形
 * 且报告其单元格尺寸时，以主题文本色作为终端图像显示。Unicode 渲染会一直
 * 显示到图像就绪，且任何步骤失败时都保留，因此图像路径只能升级块，
 * 绝不会丢失它。
 */

/** MarkdownTable 和 MermaidDiagram 保留的相同视口余量。 */
const SAFETY_MARGIN = 4;
/** 左侧填充列数，与代码块正文缩进一致。 */
const INDENT_WIDTH = 2;
/** 块可占用的最高图像；更高的公式会缩小以适应。 */
const IMAGE_MAX_ROWS = 16;

type Props = {
  token: MathToken;
  dimColor: boolean;
  /** 覆盖终端宽度（便于测试）。 */
  forceWidth?: number;
};

export function MathBlock({ token, dimColor, forceWidth }: Props): React.ReactNode {
  const mode = React.useSyncExternalStore(subscribeMathRendering, getMathRendering);
  // 显示尺寸现在是用户的选择（设置项 `mathImageScale`）：更大
  // 图像也是终端获得每笔画更多像素的唯一方式。
  const imageScale = React.useSyncExternalStore(subscribeMathImageScale, getMathImageScale);
  const exToCellHeight =
    imageScale === 'xlarge'
      ? XLARGE_DISPLAY_EX_TO_CELL_HEIGHT
      : imageScale === 'large'
        ? LARGE_DISPLAY_EX_TO_CELL_HEIGHT
        : undefined;
  // 公式背后放置的内容：透明（仅自身的像素）或
  // 终端自身的背景色，先进行合成。
  const backdrop = React.useSyncExternalStore(subscribeMathImageBacking, getMathImageBacking);
  const composited = backdrop === 'terminal';
  const terminalBackground = useTerminalBackground();
  const enabled = mode !== 'source';
  const { columns } = useTerminalSize();
  const width = Math.max(0, forceWidth ?? columns);
  const renderable = enabled && token.pending !== true;
  const budget = width - INDENT_WIDTH - SAFETY_MARGIN;

  // 弱化块（例如在思考内容中）保留文本：图像无法弱化。
  const wantImage = mode === 'image' && renderable && !dimColor && budget > 0;
  const graphics = useTerminalImages(wantImage);
  const cellSize = useTerminalImageCellSize();
  const [themeName] = useTheme();
  const color = themeInkHex(getTheme(themeName).text);
  const request: MathRenderRequest | undefined =
    wantImage && graphics && cellSize !== undefined && color !== undefined
      ? {
          tex: token.text,
          display: true,
          color,
          cellSize,
          maxColumns: budget,
          maxRows: IMAGE_MAX_ROWS,
          ...(exToCellHeight === undefined ? {} : { baseExToCellHeight: exToCellHeight }),
        }
      : undefined;
  const raster = useMathRaster(request);
  const previewMath = useMathPreviewOpener();

  // 布局与宽度无关；调整大小只会重新检查适配。
  const lines = React.useMemo(
    () => (renderable ? renderDisplayMath(token.text) : undefined),
    [renderable, token.text],
  );
  if (raster !== undefined && request !== undefined) {
    // 渲染器未放置图片时框内显示的内容（例如
    // Kitty 图像在裁剪可用前已部分滚出）：该
    // 能放进框内时采用堆叠 Unicode 布局，否则采用单行形式
    // 跨越它换行，因此框的每个可见行都承载该公式。
    const stackedFits =
      lines !== undefined &&
      lines.length <= raster.rows &&
      lines.every((line) => stringWidth(line) <= raster.columns);
    // 公式是线稿：透明的 Sixel 掩码保持实心，而不是
    // 抖动处理，因此分数线与细线笔画能保持其墨色。
    const painted = (
      <Image
        {...(composited ? {} : { transparent: true })}
        lineArt
        presentation="transcript"
        source={raster.source}
        width={raster.columns}
        height={raster.rows}
        alt={token.text}
        copyText={token.raw.trim()}
      >
        <Box width={raster.columns} height={raster.rows} overflow="hidden">
          <Text dimColor wrap={stackedFits ? 'truncate' : 'wrap'}>
            {stackedFits ? lines.join('\n') : (renderInlineMath(token.text) ?? token.text)}
          </Text>
        </Box>
      </Image>
    );
    // 合成公式需要真实表面：该槽位携带终端
    // 背景，因此放置和其单元格都使用该颜色。
    const image = composited ? (
      <Box
        width={raster.columns}
        height={raster.rows}
        flexShrink={0}
        backgroundColor={terminalBackground}
      >
        {painted}
      </Box>
    ) : (
      painted
    );
    return (
      <Box paddingLeft={INDENT_WIDTH}>
        {previewMath === undefined ? (
          image
        ) : (
          // 点击会打开预览卡片，而不是切换行或
          // 在下方开始选择（与缩略图相同的约定）。
          <Box
            onClick={(event) => {
              event.stopImmediatePropagation();
              previewMath({ tex: token.text, request, source: raster.source });
            }}
          >
            {image}
          </Box>
        )}
      </Box>
    );
  }
  if (lines !== undefined && lines.every((line) => stringWidth(line) <= budget)) {
    return (
      <Box paddingLeft={INDENT_WIDTH}>
        <Text dimColor={dimColor}>{lines.join('\n')}</Text>
      </Box>
    );
  }

  const linear = renderable && lines !== undefined ? renderInlineMath(token.text) : undefined;
  if (linear !== undefined) {
    return (
      <Box paddingLeft={INDENT_WIDTH}>
        <Text dimColor={dimColor}>{linear}</Text>
      </Box>
    );
  }
  return <Text dimColor={dimColor}>{token.raw.trim()}</Text>;
}

/**
 * `request` 的排版图片；在渲染中、渲染失败或没有请求时为 undefined。
 * 首次渲染时使用缓存结果，因此滚回视野的块
 * 不会闪现其回退内容。
 */
function useMathRaster(request: MathRenderRequest | undefined): MathRaster | undefined {
  const cached = request === undefined ? undefined : peekMathRaster(request);
  const [settled, setSettled] = React.useState<{
    readonly request: MathRenderRequest;
    readonly raster?: MathRaster;
  }>();
  const pending = request !== undefined && cached === undefined ? request : undefined;
  const key = pending === undefined ? undefined : requestKey(pending);
  React.useEffect(() => {
    if (pending === undefined) return;
    let live = true;
    void renderMathRaster(pending).then((result) => {
      if (live) setSettled({ request: pending, raster: result.ok ? result.raster : undefined });
    });
    return () => {
      live = false;
    };
    // `key` 捕获请求的所有字段。
  }, [key]);
  if (cached !== undefined) return cached.ok ? cached.raster : undefined;
  return settled !== undefined &&
    request !== undefined &&
    requestKey(settled.request) === requestKey(request)
    ? settled.raster
    : undefined;
}

function requestKey(request: MathRenderRequest): string {
  return [
    request.tex,
    request.color,
    request.cellSize.width,
    request.cellSize.height,
    request.maxColumns,
    request.maxRows,
    request.baseExToCellHeight ?? '',
  ].join('\u0000');
}

/** 主题颜色为 `#rrggbb`，对于图像无法匹配的 ANSI 名称则为 undefined。 */
export function themeInkHex(color: string): string | undefined {
  if (/^#[0-9a-f]{6}$/i.test(color)) return color;
  const match = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/.exec(color);
  if (match === null) return undefined;
  return `#${match
    .slice(1, 4)
    .map((channel) => Math.min(255, Number(channel)).toString(16).padStart(2, '0'))
    .join('')}`;
}
