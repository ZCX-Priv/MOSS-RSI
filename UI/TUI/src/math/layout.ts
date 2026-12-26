// UI/TUI/src/math/layout.ts
/**
 * 排版公式的终端单元几何计算。纯函数：不做光栅化。
 *
 * MathJax 以 ex 为单位报告公式尺寸。公式从一个基础缩放开始，
 * 与终端的物理单元高度绑定（因此每个公式都像文本一样
 * 以相同大小阅读），仅当超出可占用的宽度或高度时才会均匀缩小，
 * 绝不会放大。画布会填充（而非拉伸）到
 * 整数个单元。
 */
import type { TerminalCellSize } from '../ink/terminal-image';

/** 基准缩放下每个 ex 的像素数，以单元格高度的比例表示。 */
const BASE_EX_TO_CELL_HEIGHT = 0.5;
/**
 * 展示公式比正文设置得更大，类似 LaTeX（设置项
 * `mathImageScale`）：在每 0.72 单元格高度为一个 ex 时，字形笔画获得
 * 大约多 45% 的设备像素，这正是终端绘制的墨水掩码
 * 读起来清晰而不纤薄所需要的。内联公式保持基础
 * 缩放——它们的单行单元格无论如何都会限制分辨率。
 */
export const LARGE_DISPLAY_EX_TO_CELL_HEIGHT = 0.72;
/** 再上一档：比基础比例多约 80% 的像素。 */
export const XLARGE_DISPLAY_EX_TO_CELL_HEIGHT = 0.9;
/**
 * 低于基础缩放的这个比例时，公式作为图像已不可读；
 * 调用方保留 Unicode 渲染，而不是继续缩小。
 */
const MIN_SCALE_FRACTION = 0.5;

interface FormulaSize {
  readonly widthEx: number;
  readonly heightEx: number;
}

interface FormulaConstraints {
  readonly cellSize: TerminalCellSize;
  /** 每 ex 的像素占单元格高度的比例；默认为基础比例。 */
  readonly baseExToCellHeight?: number;
  readonly maxColumns: number;
  readonly maxRows: number;
  /** 墨迹周围的透明边距，单位为设备无关像素。 */
  readonly bleed: number;
  /** 光栅可使用的最大画布边长和 RGBA 字节大小。 */
  readonly maxEdge: number;
  readonly maxBytes: number;
}

export interface FormulaLayoutPlan {
  readonly columns: number;
  readonly rows: number;
  /** 以设备像素计的画布尺寸（cells × cell size × deviceScale）。 */
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  /** Ink 盒尺寸（设备像素），在画布中居中。 */
  readonly contentWidth: number;
  readonly contentHeight: number;
  readonly pixelsPerEx: number;
  readonly deviceScale: 1 | 2;
}

type FormulaLayoutFailure = 'invalid-dimensions' | 'too-small' | 'raster-limit';

export function planFormulaLayout(
  size: FormulaSize,
  constraints: FormulaConstraints,
): FormulaLayoutPlan | FormulaLayoutFailure {
  const { cellSize, maxColumns, maxRows, bleed } = constraints;
  if (
    !(size.widthEx > 0) ||
    !(size.heightEx > 0) ||
    !Number.isFinite(size.widthEx) ||
    !Number.isFinite(size.heightEx) ||
    maxColumns < 1 ||
    maxRows < 1
  ) {
    return 'invalid-dimensions';
  }
  const basePixelsPerEx =
    cellSize.height * (constraints.baseExToCellHeight ?? BASE_EX_TO_CELL_HEIGHT);
  const availableWidth = maxColumns * cellSize.width - bleed * 2;
  const availableHeight = maxRows * cellSize.height - bleed * 2;
  if (availableWidth <= 0 || availableHeight <= 0) return 'too-small';
  const pixelsPerEx = Math.min(
    basePixelsPerEx,
    availableWidth / size.widthEx,
    availableHeight / size.heightEx,
  );
  // 可读性是绝对的，而不是相对于调用方请求的值：
  // 下限保持在基础比例，使更大的显示请求缩回
  // 可读的字号，而不是把公式切换到 Unicode 回退方案。
  if (pixelsPerEx < cellSize.height * BASE_EX_TO_CELL_HEIGHT * MIN_SCALE_FRACTION)
    return 'too-small';

  const contentWidth = size.widthEx * pixelsPerEx;
  const contentHeight = size.heightEx * pixelsPerEx;
  const columns = Math.min(maxColumns, Math.ceil((contentWidth + bleed * 2) / cellSize.width));
  const rows = Math.min(maxRows, Math.ceil((contentHeight + bleed * 2) / cellSize.height));
  const fits = (scale: number): boolean => {
    const width = columns * cellSize.width * scale;
    const height = rows * cellSize.height * scale;
    return (
      width <= constraints.maxEdge &&
      height <= constraints.maxEdge &&
      width * height * 4 <= constraints.maxBytes
    );
  };
  const deviceScale = fits(2) ? 2 : fits(1) ? 1 : undefined;
  if (deviceScale === undefined) return 'raster-limit';
  return {
    columns,
    rows,
    canvasWidth: columns * cellSize.width * deviceScale,
    canvasHeight: rows * cellSize.height * deviceScale,
    contentWidth: contentWidth * deviceScale,
    contentHeight: contentHeight * deviceScale,
    pixelsPerEx: pixelsPerEx * deviceScale,
    deviceScale,
  };
}
