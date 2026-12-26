// UI/TUI/src/ink/components/Image.tsx
import React, { type ReactNode } from 'react';

import type { TerminalImageSource } from '../terminal-image';
import { isTerminalImageSource, TERMINAL_IMAGE_MAX_CELLS } from '../terminal-image';
import { Text } from './Text';

export interface ImageProps {
  /**
   * 已解码的不可变 RGBA 快照。像素变化时分配新缓冲区；
   * 无效或过大的源使用回退值。
   */
  readonly source?: TerminalImageSource;
  /** 以终端列预留的宽度。 */
  readonly width: number;
  /** 以终端行预留的高度。 */
  readonly height: number;
  /** 文本替代。装饰性图像使用空字符串。 */
  readonly alt: string;
  /**
   * 全屏复制时此图像产出的内容，例如公式的源码。
   * 没有它时，图像的单元格不会进入复制文本。
   */
  readonly copyText?: string;
  /** 为模态或可滚动记录启用 Sixel。默认仅保留 Kitty。 */
  readonly presentation?: 'preview' | 'transcript';
  /**
   * 浮于终端在图像背后显示的任意内容之上：栅格
   * 发出时不带背景色，其覆盖率成为硬掩码
   * （Sixel 没有部分 alpha）。带透明边距的公式和
   * 图稿使用此项；照片以及位于已绘制表面上的任何内容
   * 不设置它，而是合成到该表面上。
   */
  readonly transparent?: boolean;
  /**
   * 线稿（排版公式、图表）：设置 `transparent` 时，Sixel 掩码将覆盖率
   * 达到或超过 25% 的像素直接涂为实心，而不对 25%–62.5% 区间做有序抖动，
   * 使细线条保持连续。照片和精灵图不设置此项。
   */
  readonly lineArt?: boolean;
  /** 图形不可用时渲染的同尺寸终端单元格回退方案。 */
  readonly children?: ReactNode;
}

/**
 * 由渲染器拥有的终端图像，带有确定性的单元格回退。
 *
 * 该组件自身从不输出协议字节。它贡献一个普通的
 * Yoga 叶子节点；Ink 宿主在布局后决定是绘制其回退
 * 子节点，还是在相同单元格上附加一个终端图形放置。
 */
export function Image({
  source,
  width,
  height,
  alt,
  copyText,
  presentation,
  transparent,
  lineArt,
  children,
}: ImageProps): React.ReactNode {
  const [columns, rows] = normalizeSize(width, height);
  const image = isTerminalImageSource(source, presentation) ? source : undefined;
  const alternative = cleanAlternative(alt);

  return (
    <ink-image
      imageData={image?.data}
      imageWidth={image?.width}
      imageHeight={image?.height}
      imageAlt={alternative}
      imagePresentation={presentation}
      imageCopyText={copyText}
      imageTransparent={transparent === true ? 'transparent' : undefined}
      imageLineArt={lineArt === true ? 'lineArt' : undefined}
      style={{
        width: columns,
        height: rows,
        flexGrow: 0,
        flexShrink: 0,
        overflow: 'hidden',
      }}
    >
      {children ??
        (alternative === '' ? null : (
          <Text dim wrap="truncate">
            {alternative}
          </Text>
        ))}
    </ink-image>
  );
}

function normalizeSize(width: number, height: number): readonly [number, number] {
  let columns = normalizeEdge(width);
  let rows = normalizeEdge(height);
  const cells = columns * rows;
  if (cells > TERMINAL_IMAGE_MAX_CELLS) {
    const scale = Math.sqrt(TERMINAL_IMAGE_MAX_CELLS / cells);
    columns = Math.max(1, Math.floor(columns * scale));
    rows = Math.max(1, Math.floor(rows * scale));
  }
  return [columns, rows];
}

function normalizeEdge(value: number): number {
  if (!Number.isFinite(value)) return 1;
  return Math.max(1, Math.min(TERMINAL_IMAGE_MAX_CELLS, Math.floor(value)));
}

function cleanAlternative(value: string): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f-\u009f]/gu, ' ').slice(0, 200);
}
