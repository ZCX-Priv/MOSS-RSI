// UI/TUI/src/math/renderer.ts
/**
 * LaTeX → 终端图片光栅：MathJax 将 TeX 排版为 SVG，sharp 将
 * SVG 渲染为按整数终端单元格设定尺寸的 RGBA。
 *
 * `mathRendering: image`（#1051）背后的排版图片后端。此处
 * 没有任何东西决定是否显示图片——任何失败时调用方都会回退到
 * Unicode 渲染器——也不了解任何终端协议：
 * 结果是一个 TerminalImageSource 加上其单元格盒。每个失败都是
 * 类型化结果；不会向调用方抛出异常。
 *
 * MathJax（约 1.8 MB 的包）在第一个请求图片的公式时加载，
 * 绝不在启动时加载。SVG 与光栅结果分开缓存，因此
 * 主题或宽度变化会重新光栅化而无需重新排版，失败
 * 也会被缓存，以免坏公式每帧都重试。
 */
import {
  TERMINAL_IMAGE_MAX_BYTES,
  TERMINAL_IMAGE_MAX_EDGE,
  type TerminalCellSize,
  type TerminalImageSource,
} from '../ink/terminal-image';
import { loadSharp } from '../lib/sharp';
import { type FormulaLayoutPlan, planFormulaLayout } from './layout';
import type { TexToSvg } from './mathjax-shim';

/** 与 Unicode 渲染器相同的预算：更长的输入是粘贴，不是数学公式。 */
const MATH_SOURCE_LIMIT = 4096;
/**
 * 依次尝试的透明边距，单位为 CSS 像素。字形外伸（斜体尾部、根号、
 * 大定界符）可能超出 MathJax 报告的盒子；在最大边距下墨迹仍触及画布边缘的
 * 光栅会被拒绝，而不是裁剪显示。
 */
const BLEED_STEPS = [1, 2, 4, 8, 16, 32] as const;

type MathFailureCode =
  | 'empty'
  | 'input-too-long'
  | 'tex-error'
  | 'invalid-dimensions'
  | 'too-small'
  | 'raster-limit'
  | 'empty-raster'
  | 'clipped-raster'
  | 'backend-unavailable';

export interface MathRenderRequest {
  /** 不带定界符的 TeX。 */
  readonly tex: string;
  readonly display: boolean;
  /** 作为 `#rrggbb` 的 Ink 颜色（主题的文本颜色）。 */
  readonly color: string;
  readonly cellSize: TerminalCellSize;
  /** 公式可占用的最大单元格框；它只缩小适配，绝不增大。 */
  readonly maxColumns: number;
  readonly maxRows: number;
  /**
   * 每个 ex 的像素数占单元格高度的比例。显示公式传入
   * {@link DISPLAY_EX_TO_CELL_HEIGHT}，使其字号大于正文
   * 文本；行内公式保持基础缩放。
   */
  readonly baseExToCellHeight?: number;
}

export interface MathRaster {
  /** 此光栅的稳定标识（公式、颜色、几何）。 */
  readonly key: string;
  readonly source: TerminalImageSource;
  readonly columns: number;
  readonly rows: number;
  /** 画布内可见墨迹的半开像素框。 */
  readonly inkBounds: {
    readonly left: number;
    readonly top: number;
    readonly right: number;
    readonly bottom: number;
  };
}

export type MathRenderResult =
  | { readonly ok: true; readonly raster: MathRaster }
  | { readonly ok: false; readonly failure: MathFailureCode };

type Vector = {
  readonly svg: string;
  readonly widthEx: number;
  readonly heightEx: number;
  /** MathJax 报告的基线偏移；保留用于内联基线对齐。 */
  readonly verticalAlignEx: number;
};
type VectorResult = Vector | { readonly failure: MathFailureCode };

/** 以条目数及值权重总和为界的 LRU。 */
class WeightedLru<V> {
  private readonly map = new Map<string, V>();
  private weight = 0;

  constructor(
    private readonly maxEntries: number,
    private readonly maxWeight: number,
    private readonly weigh: (value: V) => number,
  ) {}

  get(key: string): V | undefined {
    const value = this.map.get(key);
    if (value === undefined) return undefined;
    this.map.delete(key);
    this.map.set(key, value);
    return value;
  }

  set(key: string, value: V): void {
    const previous = this.map.get(key);
    if (previous !== undefined) {
      this.weight -= this.weigh(previous);
      this.map.delete(key);
    }
    this.map.set(key, value);
    this.weight += this.weigh(value);
    while (this.map.size > this.maxEntries || this.weight > this.maxWeight) {
      const oldest = this.map.keys().next();
      if (oldest.done === true) break;
      this.weight -= this.weigh(this.map.get(oldest.value)!);
      this.map.delete(oldest.value);
    }
  }

  clear(): void {
    this.map.clear();
    this.weight = 0;
  }

  get size(): number {
    return this.map.size;
  }
}

const vectors = new WeightedLru<VectorResult>(256, 8 * 1024 * 1024, (value) =>
  'svg' in value ? value.svg.length * 2 : 64,
);
const rasters = new WeightedLru<MathRenderResult>(128, 64 * 1024 * 1024, (value) =>
  value.ok ? value.raster.source.data.byteLength : 64,
);
const inflight = new Map<string, Promise<MathRenderResult>>();

/** 缓存计数器，用于测试和调试输出。 */
const mathRenderStats = { vectorHits: 0, vectorMisses: 0, rasterHits: 0, rasterMisses: 0 };

let converter: Promise<TexToSvg | undefined> | undefined;

function loadConverter(): Promise<TexToSvg | undefined> {
  converter ??= import('./mathjax-shim')
    .then((module) => module.createTexToSvg())
    .catch(() => undefined);
  return converter;
}

async function typeset(tex: string, display: boolean): Promise<VectorResult> {
  const key = `${display ? 'D' : 'T'}\u0000${tex}`;
  const cached = vectors.get(key);
  if (cached !== undefined) {
    mathRenderStats.vectorHits += 1;
    return cached;
  }
  mathRenderStats.vectorMisses += 1;
  const engine = await loadConverter();
  if (engine === undefined) return { failure: 'backend-unavailable' };
  let result: VectorResult;
  try {
    const converted = engine.convert(tex, display);
    if (converted === undefined) {
      result = { failure: 'tex-error' };
    } else {
      const { svg, widthEx, heightEx, verticalAlignEx } = converted;
      result = { svg, widthEx, heightEx, verticalAlignEx };
    }
  } catch {
    result = { failure: 'tex-error' };
  }
  vectors.set(key, result);
  return result;
}

/** 只有纯十六进制颜色可以进入交给光栅化器的 SVG。 */
function normalizeColor(color: string): string {
  return /^#[0-9a-f]{6}$/i.test(color) ? color.toLowerCase() : '#808080';
}

/** 将根 `<svg>` 尺寸改写为设备像素，并将其墨色改写为 `color`。 */
function sizedSvg(svg: string, plan: FormulaLayoutPlan, color: string): string {
  const headEnd = svg.indexOf('>');
  const head = svg
    .slice(0, headEnd)
    .replace(/\swidth="[^"]*"/, ` width="${plan.contentWidth.toFixed(3)}"`)
    .replace(/\sheight="[^"]*"/, ` height="${plan.contentHeight.toFixed(3)}"`)
    .replace(/\sstyle="[^"]*"/, '');
  return (head + svg.slice(headEnd)).replaceAll('currentColor', color);
}

/** 包含任何非零 alpha 像素的半开框，完全透明时为 undefined。 */
function inkBoundsOf(
  data: Uint8Array,
  width: number,
  height: number,
): MathRaster['inkBounds'] | undefined {
  let left = width;
  let top = height;
  let right = 0;
  let bottom = 0;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (data[(y * width + x) * 4 + 3] === 0) continue;
      if (x < left) left = x;
      if (x >= right) right = x + 1;
      if (y < top) top = y;
      if (y >= bottom) bottom = y + 1;
    }
  }
  return right === 0 ? undefined : { left, top, right, bottom };
}

async function rasterize(
  vector: Vector,
  request: MathRenderRequest,
  color: string,
  key: string,
): Promise<MathRenderResult> {
  const sharp = await loadSharp();
  if (sharp === undefined) return { ok: false, failure: 'backend-unavailable' };
  for (const bleed of BLEED_STEPS) {
    const plan = planFormulaLayout(vector, {
      cellSize: request.cellSize,
      maxColumns: request.maxColumns,
      maxRows: request.maxRows,
      ...(request.baseExToCellHeight === undefined
        ? {}
        : { baseExToCellHeight: request.baseExToCellHeight }),
      bleed,
      maxEdge: TERMINAL_IMAGE_MAX_EDGE,
      maxBytes: TERMINAL_IMAGE_MAX_BYTES,
    });
    if (typeof plan === 'string') return { ok: false, failure: plan };
    let ink: { data: Buffer; info: { width: number; height: number } };
    try {
      ink = await sharp(Buffer.from(sizedSvg(vector.svg, plan, color)))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
    } catch {
      return { ok: false, failure: 'backend-unavailable' };
    }
    const { width, height } = ink.info;
    if (width > plan.canvasWidth || height > plan.canvasHeight) continue;
    // 将墨迹框居中于整格画布中；其余部分保持透明。
    const canvas = new Uint8Array(plan.canvasWidth * plan.canvasHeight * 4);
    const offsetX = Math.floor((plan.canvasWidth - width) / 2);
    const offsetY = Math.floor((plan.canvasHeight - height) / 2);
    for (let y = 0; y < height; y++) {
      canvas.set(
        ink.data.subarray(y * width * 4, (y + 1) * width * 4),
        ((offsetY + y) * plan.canvasWidth + offsetX) * 4,
      );
    }
    const bounds = inkBoundsOf(canvas, plan.canvasWidth, plan.canvasHeight);
    if (bounds === undefined) return { ok: false, failure: 'empty-raster' };
    const touchesEdge =
      bounds.left === 0 ||
      bounds.top === 0 ||
      bounds.right === plan.canvasWidth ||
      bounds.bottom === plan.canvasHeight;
    if (touchesEdge) continue;
    return {
      ok: true,
      raster: {
        key,
        source: { data: canvas, width: plan.canvasWidth, height: plan.canvasHeight },
        columns: plan.columns,
        rows: plan.rows,
        inkBounds: bounds,
      },
    };
  }
  return { ok: false, failure: 'clipped-raster' };
}

type PreparedRequest =
  | { readonly key: string; readonly tex: string; readonly color: string }
  | { readonly failure: MathFailureCode };

/** 规范化请求并推导其缓存键（公式、颜色、几何）。 */
function prepare(request: MathRenderRequest): PreparedRequest {
  const tex = request.tex.trim();
  if (tex === '') return { failure: 'empty' };
  if (tex.length > MATH_SOURCE_LIMIT) return { failure: 'input-too-long' };
  const color = normalizeColor(request.color);
  const key = [
    request.display ? 'D' : 'T',
    color,
    request.cellSize.width,
    request.cellSize.height,
    request.maxColumns,
    request.maxRows,
    request.baseExToCellHeight ?? '',
    tex,
  ].join('\u0000');
  return { key, tex, color };
}

/**
 * 此请求已稳定的结果（若有缓存），不进行渲染。
 * 让重新挂载的视图（滚回视口）在第一帧就绘制其图片，
 * 而不是闪现 Unicode 回退内容。
 */
export function peekMathRaster(request: MathRenderRequest): MathRenderResult | undefined {
  const prepared = prepare(request);
  if ('failure' in prepared) return { ok: false, failure: prepared.failure };
  return rasters.get(prepared.key);
}

/**
 * 排版并光栅化一个公式。结果（包括失败）按公式、颜色
 * 和几何尺寸缓存；同一键的并发请求共享
 * 一次渲染。
 */
export function renderMathRaster(request: MathRenderRequest): Promise<MathRenderResult> {
  const prepared = prepare(request);
  if ('failure' in prepared) return Promise.resolve({ ok: false, failure: prepared.failure });
  const { key, tex, color } = prepared;
  const cached = rasters.get(key);
  if (cached !== undefined) {
    mathRenderStats.rasterHits += 1;
    return Promise.resolve(cached);
  }
  const pending = inflight.get(key);
  if (pending !== undefined) return pending;
  mathRenderStats.rasterMisses += 1;
  const render = (async (): Promise<MathRenderResult> => {
    const vector = await typeset(tex, request.display);
    if ('failure' in vector) return { ok: false, failure: vector.failure };
    return rasterize(vector, request, color, key);
  })()
    .catch((): MathRenderResult => ({ ok: false, failure: 'backend-unavailable' }))
    .then((result) => {
      inflight.delete(key);
      rasters.set(key, result);
      return result;
    });
  inflight.set(key, render);
  return render;
}
