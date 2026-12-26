// UI/TUI/src/ink/sixel-codec.ts
import { FINALIZER, fromRGBA8888, introducer, PALETTE_ANSI_256, sixelEncode } from 'sixel';

import { loadSharp } from '../lib/sharp';
import type { TerminalImageSource } from './terminal-image';
import {
  isTerminalImageSource,
  SIXEL_CACHE_BYTES,
  SIXEL_CACHE_ENTRIES,
  SIXEL_MAX_ENCODED_BYTES,
  TERMINAL_IMAGE_MAX_BYTES,
  TERMINAL_IMAGE_MAX_EDGE,
  TERMINAL_IMAGE_PREVIEW_MAX_BYTES,
  TERMINAL_IMAGE_PREVIEW_MAX_EDGE,
} from './terminal-image';

/**
 * 透明栅格在绘制像素前所需的覆盖率。Sixel alpha 是二元的，因此此编码器将覆盖率
 * 提升为硬掩码——中间带使用有序抖动：覆盖率低于 25% 永不绘制，62.5%+ 始终绘制，
 * 两者之间的带在 2×2 Bayer 矩阵上做棋盘格，使眼睛将其平均为表观半透明
 * （柔和抗锯齿边缘而非 25% 硬截断）。纯 1 位源（alpha 仅 0/255）得到与旧版
 * 单阈值掩码完全一致的结果：255 始终绘制，0 永不绘制。
 */
const TRANSPARENT_COVERAGE_THRESHOLD = 64;

/** 用于覆盖带有序抖动的 2×2 Bayer 矩阵（值 0..3）。 */
const BAYER_2X2: readonly (readonly [number, number])[] = [
  [0, 2],
  [3, 1],
];
/** 抖动带：四个矩阵单元格的阈值 25% / 37.5% / 50% / 62.5%。 */
const DITHER_BASE = 0.25;
const DITHER_STEP = 0.125;

/**
 * 单个透明栅格像素的绘制决策：0.25·255 = 63.75 保留
 * 历史“低于 25% 从不绘制”的偏向；160（= 62.5%·255 + 1）使
 * 该区间以上的所有像素为实心（按约定 ≥75% 总是绘制）；两者之间
 * 的区间按位置解析，使恒定的中等覆盖率交替形成
 * 棋盘格。为掩码回归测试（渐变/常量填充）导出。
 */
function sixelCoveragePaints(alpha: number, x: number, y: number): boolean {
  if (alpha >= 160) return true;
  if (alpha < TRANSPARENT_COVERAGE_THRESHOLD) return false;
  const bayer = BAYER_2X2[y & 1]![x & 1]!;
  return alpha > (DITHER_BASE + bayer * DITHER_STEP) * 255;
}

interface SixelCrop {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

export interface SixelEncodeRequest {
  readonly source: TerminalImageSource;
  readonly width: number;
  readonly height: number;
  /**
   * 透明像素合成到的颜色。除非设置了 {@link ink}，否则必填：
   * Sixel 本身没有 alpha，因此任何不是
   * 单色 ink 掩码的内容都必须先混合到真实颜色上。
   */
  readonly background?: string;
  /**
   * 发出光栅透明（DCS 背景选择已经表示“无操作”），并将覆盖率提升为硬掩码，
   * 这样只有被覆盖的像素会被绘制，终端在其后显示的内容保持可见。
   */
  readonly transparent?: boolean;
  /**
   * 线稿（排版公式、图表）：使用 {@link transparent} 时，掩码采用普通的 25% 覆盖率阈值——
   * 不做有序抖动——使细线笔画保持实心。照片和精灵图仍使用抖动掩码。
   */
  readonly lineArt?: boolean;
  readonly presentation?: 'preview' | 'transcript';
  readonly crop?: SixelCrop;
}

export interface SixelWorkerRequest {
  readonly assetKey: string;
  readonly request: Omit<SixelEncodeRequest, 'source'> & { readonly source?: TerminalImageSource };
}

export interface SixelWorkerResponse {
  readonly raster?: SixelRaster;
  readonly missing?: boolean;
  readonly preparedKeys?: string[];
  readonly quantized?: boolean;
}

interface PreparedSixel {
  readonly width: number;
  readonly height: number;
  readonly data: Uint8Array;
  readonly colors: [number, number, number][];
}

export interface SixelRaster {
  readonly width: number;
  readonly height: number;
  readonly data: string;
}

function validateRasterBounds(request: Omit<SixelEncodeRequest, 'source'>): void {
  const { width, height, background } = request;
  const maxEdge =
    request.presentation === 'preview' ? TERMINAL_IMAGE_PREVIEW_MAX_EDGE : TERMINAL_IMAGE_MAX_EDGE;
  const maxBytes =
    request.presentation === 'preview'
      ? TERMINAL_IMAGE_PREVIEW_MAX_BYTES
      : TERMINAL_IMAGE_MAX_BYTES;
  if (
    !Number.isSafeInteger(width) ||
    !Number.isSafeInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > maxEdge ||
    height > maxEdge ||
    width * height * 4 > maxBytes ||
    (background !== undefined && background.length > 64)
  ) {
    throw new Error('Invalid Sixel raster bounds');
  }
}

async function prepareSixel(request: SixelEncodeRequest): Promise<PreparedSixel> {
  const { source, width, height, background } = request;
  validateRasterBounds(request);
  if (!isTerminalImageSource(source, request.presentation)) throw new Error('Invalid Sixel source');
  const sharp = await loadSharp();
  if (sharp === undefined) throw new Error('Image decoder unavailable');
  // ink 掩码会以透明方式发出；其他每个栅格都会合成到
  // 颜色之上，因为 Sixel 无法表达部分透明度，而混合是
  // 使柔和边缘（阴影、半透明面板）保持平滑的原因。
  const transparent = request.transparent === true;
  const fill = transparent ? undefined : resolveBackground(background ?? '#000000');
  // 管理器已为大预览适配源宽高比，因此 'fill'
  // 避免那里出现一像素的黑边条纹。
  const highResolution = width > TERMINAL_IMAGE_MAX_EDGE || height > TERMINAL_IMAGE_MAX_EDGE;
  // 所有尺寸都用原生 libimagequant。JS Wu 量化器要付固定的 33³
  // 直方图矩计算开销（即使 384 px 缩略图也约 250 ms），并构建
  // 大预览会产生数百万个点对象；libvips 做同样的工作
  // 在 11–133 ms。索引 PNG 往返是 sharp 暴露其调色板的方式。
  // effort 1 让每种颜色与源相差不超过一级，而 effort
  // 在噪点图像上 10 会耗费数秒。
  const sized = sharp(source.data, {
    raw: { width: source.width, height: source.height, channels: 4 },
  });
  const indexed = await (fill === undefined ? sized : sized.flatten({ background: fill }))
    .resize({
      width,
      height,
      fit: highResolution ? 'fill' : 'contain',
      background: fill ?? { r: 0, g: 0, b: 0, alpha: 0 },
    })
    .toColourspace('srgb')
    .ensureAlpha()
    .png({ palette: true, colours: 256, dither: 0, effort: 1, compressionLevel: 1 })
    .toBuffer();
  const data = await sharp(indexed).ensureAlpha().raw().toBuffer();
  if (data.byteLength !== width * height * 4) throw new Error('Invalid quantized raster size');
  if (transparent) {
    // 带有序抖动覆盖率带的二值墨迹（参见
    // sixelCoveragePaints）：<25% 透明，≥62.5% 实心，介于两者之间按
    // 2×2 Bayer 位置。只有实际携带中间
    // alpha 会改变其掩码；纯 0/255 光栅与……字节完全相同
    // 旧的单阈值提升。线稿退出抖动：其
    // 细笔画位于带内，因此普通的 25% 阈值能保留它们
    // 连续（参见 sixelCoveragePaintsThreshold）。
    let index = 3;
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        const alpha = data[index]!;
        data[index] = (
          request.lineArt === true
            ? alpha >= TRANSPARENT_COVERAGE_THRESHOLD
            : sixelCoveragePaints(alpha, x, y)
        )
          ? 255
          : 0;
        index += 4;
      }
    }
  }
  const palette = new Set<number>();
  for (let index = 0; index < data.length; index += 4) {
    palette.add((data[index]! << 16) | (data[index + 1]! << 8) | data[index + 2]!);
  }
  if (palette.size > 256) throw new Error('Native palette budget exceeded');
  const colors = [...palette].map(
    (color) => [color >>> 16, (color >>> 8) & 255, color & 255] as [number, number, number],
  );
  return { width, height, data, colors };
}

function encodeRegion(image: PreparedSixel, crop?: SixelCrop): SixelRaster {
  const { left, top, width, height } = crop ?? {
    left: 0,
    top: 0,
    width: image.width,
    height: image.height,
  };
  if (
    ![left, top, width, height].every(Number.isSafeInteger) ||
    left < 0 ||
    top < 0 ||
    width < 1 ||
    height < 1 ||
    left + width > image.width ||
    top + height > image.height
  ) {
    throw new Error('Invalid Sixel crop');
  }
  let pixels: Uint8Array;
  if (left === 0 && width === image.width) {
    const view = image.data.subarray(top * width * 4, (top + height) * width * 4);
    // sixel 0.16 读取 new Uint32Array(data.buffer)，忽略 byteOffset。
    // 裁剪视图必须从缓冲区偏移零开始，否则会编码旧行。
    pixels = view.byteOffset === 0 ? view : new Uint8Array(view);
  } else {
    pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) {
      const start = ((top + y) * image.width + left) * 4;
      pixels.set(image.data.subarray(start, start + width * 4), y * width * 4);
    }
  }
  // 使用相同调色板重新编码裁剪后的行。裁剪不得改变
  // 量化或拉伸源图，包括非六像素对齐的偏移。
  const data = introducer(1) + sixelEncode(pixels, width, height, image.colors) + FINALIZER;
  if (data.length > SIXEL_MAX_ENCODED_BYTES) throw new Error('Sixel output budget exceeded');
  return { width, height, data };
}

/** Worker 本地 LRU：滚动复用已调整大小/量化的像素，而不仅是源。 */
export class SixelEncoderCache {
  private readonly images = new Map<string, PreparedSixel>();
  private bytes = 0;

  async render({ assetKey, request }: SixelWorkerRequest): Promise<SixelWorkerResponse> {
    validateRasterBounds(request);
    let image = this.images.get(assetKey);
    const quantized = image === undefined;
    if (!image) {
      if (!request.source) return { missing: true };
      image = await prepareSixel({ ...request, source: request.source });
      this.bytes += image.data.byteLength;
    } else {
      this.images.delete(assetKey);
    }
    this.images.set(assetKey, image);
    while (this.bytes > SIXEL_CACHE_BYTES || this.images.size > SIXEL_CACHE_ENTRIES) {
      const oldest = this.images.keys().next().value!;
      this.bytes -= this.images.get(oldest)!.data.byteLength;
      this.images.delete(oldest);
    }
    if (image.width !== request.width || image.height !== request.height)
      throw new Error('Sixel cache geometry mismatch');
    return {
      raster: encodeRegion(image, request.crop),
      preparedKeys: [...this.images.keys()],
      quantized,
    };
  }
}

/** ANSI 主题使用 sharp 无法理解的终端颜色名。 */
function resolveBackground(color: string): string | { r: number; g: number; b: number } {
  const ansi = /^ansi256\((\d+)\)$/u.exec(color);
  let index = ansi ? Number(ansi[1]) : -1;
  if (color.startsWith('ansi:')) {
    const name = color.slice(5);
    const base = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white'].indexOf(
      name.replace(/Bright$/u, ''),
    );
    if (base >= 0) index = base + (name.endsWith('Bright') ? 8 : 0);
    else if (name === 'gray' || name === 'grey') index = 8;
  }
  if (index < 0 || index > 255) return color;
  const [r, g, b] = fromRGBA8888(PALETTE_ANSI_256[index]);
  return { r, g, b };
}
