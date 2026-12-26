// UI/TUI/src/ink/terminal-image.ts
import type { DOMElement } from './dom';
import type { Rectangle } from './layout/geometry';

/** 允许进入终端渲染器的单个已解码图像的硬性边界。 */
export const TERMINAL_IMAGE_MAX_EDGE = 1024;
export const TERMINAL_IMAGE_MAX_BYTES = 4 * 1024 * 1024;
/** 显式大预览可使用更长的边，但不是无界的正方形。 */
export const TERMINAL_IMAGE_PREVIEW_MAX_EDGE = 2048;
export const TERMINAL_IMAGE_PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
/** 单帧中 placements 表示的最大解码 RGBA 字节数。 */
export const TERMINAL_IMAGE_MAX_FRAME_BYTES = 16 * 1024 * 1024;
/**
 * 单个放置位置的单元格框上限（128×128 网格）。像素负载
 * 由 MAX_EDGE / MAX_BYTES / MAX_FRAME_BYTES 单独约束；此处只约束
 * 一张图像可占据的屏幕区域，使模态预览可以填满
 * 大型转录本，而缩略图和状态视图保持各自的小盒子。
 */
export const TERMINAL_IMAGE_MAX_CELLS = 128 * 128;
export const TERMINAL_IMAGE_MAX_PLACEMENTS = 64;
export const SIXEL_MAX_ENCODED_BYTES = 4 * 1024 * 1024;
export const SIXEL_THUMBNAIL_FRAME_BYTES = 1024 * 1024;
export const SIXEL_CACHE_BYTES = 16 * 1024 * 1024;
export const SIXEL_CACHE_ENTRIES = 64;

/** 一个终端单元格的像素尺寸。 */
export interface TerminalCellSize {
  readonly width: number;
  readonly height: number;
}

/** XTWINOPS 像素查询不可用时使用的常规等宽单元格。 */
export const DEFAULT_TERMINAL_CELL_SIZE: TerminalCellSize = Object.freeze({
  width: 8,
  height: 16,
});

/**
 * 宿主图像原语接受不可变的解码图像数据。
 *
 * 渲染器对每个缓冲区只对 `data` 哈希一次，并按缓冲区身份缓存摘要，
 * 因此永远不会检测到对同一缓冲区的原地重写。
 * 调用方在将 `data` 传给 `<Image>` 后不得修改或重新填充它；
 * 像素变化需要新的 `Uint8Array`（因此也需要新的源
 * 快照）。
 */
export interface TerminalImageSource {
  /** 不可变的行主序 sRGB 像素，每像素四字节，按 RGBA 排列。 */
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
}

/** 从当前 Ink 帧收集到的一个已布局图像请求。 */
export interface TerminalImagePlacement {
  readonly node: DOMElement;
  readonly x: number;
  readonly y: number;
  readonly columns: number;
  readonly rows: number;
  readonly source: TerminalImageSource;
  readonly presentation?: 'preview' | 'transcript';
  /** 可见终端单元格，而 x/y/columns/rows 保留完整布局框。 */
  readonly clip?: {
    readonly x: number;
    readonly y: number;
    readonly columns: number;
    readonly rows: number;
  };
  readonly background?: string;
  /**
   * 在终端上浮动：光栅只绘制其覆盖的像素，
   * 其余保持不动，而不是合成到某个底色上。
   * Sixel 无法表达部分透明度，因此在编码时将覆盖度提升为硬
   * 掩码。带透明边距的公式和插图使用
   * 此模式。
   */
  readonly transparent?: boolean;
  /**
   * 光栅是线稿（排版公式、图表）：在透明 Sixel 掩码下，其覆盖率用普通的
   * 25% 阈值提升，而不是有序抖动，使细线条保持实心。照片和精灵图仍使用
   * 抖动掩码。
   */
  readonly lineArt?: boolean;
  /** 当特定协议的光栅待定或不可用时为 false。 */
  readonly graphicsReady?: boolean;
  /** 后续绘制操作覆盖此光栅可见单元格的一部分。 */
  readonly occluded?: boolean;
  /**
   * 后续绘制操作覆盖了该光栅的所有可见单元格，因此它不可见，必须擦除而不是
   * 保留（否则空白的 `opaque` 覆盖层会被其下方的像素穿透）。部分覆盖只会设置
   * {@link occluded}。
   */
  readonly occludedFully?: boolean;
  /**
   * The later paint operations that cover PART of this raster, in absolute
   * screen cells. A protocol whose pixels outlive cell writes must erase these
   * rects itself: with Sixel, a background-only space cell over the raster has
   * the same style as the image's own backing cell, so the frame diff emits no
   * write for it and the old pixels keep showing through the overlay (the white
   * block between "100%" and "原像素" in a preview tooltip).
   */
  readonly coveredRects?: readonly Rectangle[];
}

/**
 * 在终端报告的单元格像素进入分配计算前进行归一化。
 * 上限用于拒绝损坏或注入的 XTWINOPS 回复；真实终端
 * 单元格远低于该值，包括 HiDPI 显示器。
 */
export function normalizeTerminalCellSize(value: TerminalCellSize | undefined): TerminalCellSize {
  return plausibleTerminalCellSize(value) ?? DEFAULT_TERMINAL_CELL_SIZE;
}

/** 优先使用直接的单元格报告，其次从文本区域像素推导。 */
export function resolveTerminalCellSize(
  cell: TerminalCellSize | undefined,
  window: TerminalCellSize | undefined,
  columns: number,
  rows: number,
): TerminalCellSize | undefined {
  const direct = plausibleTerminalCellSize(cell);
  if (direct !== undefined) return direct;
  if (
    window === undefined ||
    !Number.isFinite(window.width) ||
    !Number.isFinite(window.height) ||
    columns <= 0 ||
    rows <= 0
  ) {
    return undefined;
  }
  return plausibleTerminalCellSize({
    width: window.width / columns,
    height: window.height / rows,
  });
}

function plausibleTerminalCellSize(
  value: TerminalCellSize | undefined,
): TerminalCellSize | undefined {
  if (
    value === undefined ||
    !Number.isFinite(value.width) ||
    !Number.isFinite(value.height) ||
    value.width < 1 ||
    value.height < 1 ||
    value.width > 512 ||
    value.height > 512
  ) {
    return undefined;
  }
  return { width: Math.round(value.width), height: Math.round(value.height) };
}

/** 不分配像素地计算适配画布尺寸，用于帧准入。 */
export function terminalImagePixelSize(
  columns: number,
  rows: number,
  cellSize: TerminalCellSize = DEFAULT_TERMINAL_CELL_SIZE,
  presentation?: TerminalImagePlacement['presentation'],
): readonly [number, number] {
  const cell = normalizeTerminalCellSize(cellSize);
  const safeColumns = Math.max(1, Math.floor(columns));
  const safeRows = Math.max(1, Math.floor(rows));
  // 保持可负担的物理盒子精确。超预算时，均匀缩小
  // 且每条边最多取整一个像素；精确比例的整数倍
  // 否则会在边界处丢弃大部分预算（例如 1034x1040）。
  return boundedPixelBox(
    safeColumns * cell.width,
    safeRows * cell.height,
    presentation === 'preview' ? TERMINAL_IMAGE_PREVIEW_MAX_BYTES : TERMINAL_IMAGE_MAX_BYTES,
  );
}

/**
 * 将 RGBA 源适配进单元格矩形的物理像素盒，用透明黑边
 * 保持其宽高比。在此处放大或降采样：
 * 不会放大 Kitty 负载的终端需要该盒自身的像素来
 * 填满预留单元格。超大盒子仍遵守分配预算。
 */
export function fitTerminalImageSource(
  source: TerminalImageSource,
  columns: number,
  rows: number,
  cellSize: TerminalCellSize = DEFAULT_TERMINAL_CELL_SIZE,
  presentation?: TerminalImagePlacement['presentation'],
): TerminalImageSource {
  const [canvasWidth, canvasHeight] = terminalImagePixelSize(columns, rows, cellSize, presentation);

  const canvasScale = Math.min(canvasWidth / source.width, canvasHeight / source.height);
  const fittedWidth = Math.max(1, Math.min(canvasWidth, Math.round(source.width * canvasScale)));
  const fittedHeight = Math.max(1, Math.min(canvasHeight, Math.round(source.height * canvasScale)));

  if (
    fittedWidth === source.width &&
    fittedHeight === source.height &&
    canvasWidth === source.width &&
    canvasHeight === source.height
  ) {
    return source;
  }

  const content =
    fittedWidth === source.width && fittedHeight === source.height
      ? source.data
      : resizeRgba(source, fittedWidth, fittedHeight);
  if (canvasWidth === fittedWidth && canvasHeight === fittedHeight) {
    return { data: content, width: fittedWidth, height: fittedHeight };
  }

  const data = new Uint8Array(canvasWidth * canvasHeight * 4);
  const left = Math.floor((canvasWidth - fittedWidth) / 2);
  const top = Math.floor((canvasHeight - fittedHeight) / 2);
  const sourceStride = fittedWidth * 4;
  for (let row = 0; row < fittedHeight; row++) {
    const sourceStart = row * sourceStride;
    const targetStart = ((top + row) * canvasWidth + left) * 4;
    data.set(content.subarray(sourceStart, sourceStart + sourceStride), targetStart);
  }
  return { data, width: canvasWidth, height: canvasHeight };
}

function boundedPixelBox(
  width: number,
  height: number,
  maxBytes: number,
): readonly [number, number] {
  const maxPixels = maxBytes / 4;
  const scale = Math.min(1, Math.sqrt(maxPixels / (width * height)));
  return [Math.max(1, Math.floor(width * scale)), Math.max(1, Math.floor(height * scale))];
}

/** 预乘 alpha 的双线性缩放可避免透明处的暗边。 */
function resizeRgba(source: TerminalImageSource, width: number, height: number): Uint8Array {
  const output = new Uint8Array(width * height * 4);
  const xScale = source.width / width;
  const yScale = source.height / height;

  for (let y = 0; y < height; y++) {
    const sourceY = (y + 0.5) * yScale - 0.5;
    const rawY0 = Math.floor(sourceY);
    const y0 = Math.max(0, Math.min(source.height - 1, rawY0));
    const y1 = Math.max(0, Math.min(source.height - 1, rawY0 + 1));
    const yWeight = sourceY - rawY0;

    for (let x = 0; x < width; x++) {
      const sourceX = (x + 0.5) * xScale - 0.5;
      const rawX0 = Math.floor(sourceX);
      const x0 = Math.max(0, Math.min(source.width - 1, rawX0));
      const x1 = Math.max(0, Math.min(source.width - 1, rawX0 + 1));
      const xWeight = sourceX - rawX0;
      const weight00 = (1 - xWeight) * (1 - yWeight);
      const weight10 = xWeight * (1 - yWeight);
      const weight01 = (1 - xWeight) * yWeight;
      const weight11 = xWeight * yWeight;
      const offset00 = (y0 * source.width + x0) * 4;
      const offset10 = (y0 * source.width + x1) * 4;
      const offset01 = (y1 * source.width + x0) * 4;
      const offset11 = (y1 * source.width + x1) * 4;
      const alpha00 = source.data[offset00 + 3]!;
      const alpha10 = source.data[offset10 + 3]!;
      const alpha01 = source.data[offset01 + 3]!;
      const alpha11 = source.data[offset11 + 3]!;
      const alpha =
        alpha00 * weight00 + alpha10 * weight10 + alpha01 * weight01 + alpha11 * weight11;
      const red =
        source.data[offset00]! * alpha00 * weight00 +
        source.data[offset10]! * alpha10 * weight10 +
        source.data[offset01]! * alpha01 * weight01 +
        source.data[offset11]! * alpha11 * weight11;
      const green =
        source.data[offset00 + 1]! * alpha00 * weight00 +
        source.data[offset10 + 1]! * alpha10 * weight10 +
        source.data[offset01 + 1]! * alpha01 * weight01 +
        source.data[offset11 + 1]! * alpha11 * weight11;
      const blue =
        source.data[offset00 + 2]! * alpha00 * weight00 +
        source.data[offset10 + 2]! * alpha10 * weight10 +
        source.data[offset01 + 2]! * alpha01 * weight01 +
        source.data[offset11 + 2]! * alpha11 * weight11;

      const target = (y * width + x) * 4;
      if (alpha > 0) {
        output[target] = Math.round(red / alpha);
        output[target + 1] = Math.round(green / alpha);
        output[target + 2] = Math.round(blue / alpha);
      }
      output[target + 3] = Math.round(alpha);
    }
  }

  return output;
}

/** 校验不可信的解码来源，而不复制其像素缓冲区。 */
export function isTerminalImageSource(
  value: unknown,
  presentation?: TerminalImagePlacement['presentation'],
): value is TerminalImageSource {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const source = value as Partial<TerminalImageSource>;
  const maxEdge =
    presentation === 'preview' ? TERMINAL_IMAGE_PREVIEW_MAX_EDGE : TERMINAL_IMAGE_MAX_EDGE;
  const maxBytes =
    presentation === 'preview' ? TERMINAL_IMAGE_PREVIEW_MAX_BYTES : TERMINAL_IMAGE_MAX_BYTES;
  if (
    !(source.data instanceof Uint8Array) ||
    !Number.isSafeInteger(source.width) ||
    !Number.isSafeInteger(source.height) ||
    source.width! <= 0 ||
    source.height! <= 0 ||
    source.width! > maxEdge ||
    source.height! > maxEdge
  ) {
    return false;
  }
  const bytes = source.width! * source.height! * 4;
  return bytes <= maxBytes && source.data.byteLength === bytes;
}

/** 恢复并校验以原始 Ink 宿主属性存储的来源。 */
export function terminalImageSourceFromAttributes(
  attributes: Readonly<Record<string, unknown>>,
): TerminalImageSource | undefined {
  const source = {
    data: attributes['imageData'],
    width: attributes['imageWidth'],
    height: attributes['imageHeight'],
  };
  const presentation = attributes['imagePresentation'] === 'preview' ? 'preview' : undefined;
  return isTerminalImageSource(source, presentation) ? source : undefined;
}
