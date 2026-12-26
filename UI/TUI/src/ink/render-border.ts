// UI/TUI/src/ink/render-border.ts
import chalk from 'chalk';
import cliBoxes, { type Boxes, type BoxStyle } from 'cli-boxes';

import { sliceAnsiFit } from '../lib/slice-ansi';
import { applyColor, applyTextStyles } from './colorize';
import type { DOMNode } from './dom';
import type { Output } from './output';
import { stringWidth } from './string-width';
import type { Color } from './styles';

/** 将文本标签嵌入边框行的选项。 */
export type BorderTextOptions = {
  content: string; // 带有 ANSI 颜色码的预渲染字符串
  position: 'top' | 'bottom';
  align: 'start' | 'end' | 'center';
  offset?: number; // 仅与 'start' 或 'end' 对齐一起使用。距边缘的字符数。
};

/** cli-boxes 所提供之外的内置边框样式。 */
const CUSTOM_BORDER_STYLES = {
  dashed: {
    top: '╌',
    left: '╎',
    right: '╎',
    bottom: '╌',
    // 遗憾的是没有用于破折号的画线字符
    topLeft: ' ',
    topRight: ' ',
    bottomLeft: ' ',
    bottomRight: ' ',
  },
} as const;

/** 边框样式：cli-boxes 键、自定义样式键，或显式盒样式。 */
export type BorderStyle = keyof Boxes | keyof typeof CUSTOM_BORDER_STYLES | BoxStyle;

function embedTextInBorder(
  borderLine: string,
  text: string,
  align: 'start' | 'end' | 'center',
  offset: number = 0,
  borderChar: string,
): [before: string, text: string, after: string] {
  const textLength = stringWidth(text);
  const borderLength = stringWidth(borderLine);

  if (textLength > borderLength - 2) {
    // `text` 可能带有 ANSI 颜色码：按可见单元格切分，绝不按 UTF-16
    // 码元（会切到转义字节并错误计算 CJK 标签）。填充
    // 用边框填充，使该行仍跨越整个盒子宽度。
    const fitted = sliceAnsiFit(text, Math.max(0, borderLength));
    const pad = Math.max(0, borderLength - stringWidth(fitted));
    return ['', fitted + borderChar.repeat(pad), ''];
  }

  let position: number;
  if (align === 'center') {
    position = Math.floor((borderLength - textLength) / 2);
  } else if (align === 'start') {
    position = offset + 1; // +1 以计入角字符
  } else {
    // align === 'end'
    position = borderLength - textLength - offset - 1; // 角字符为 -1
  }

  // 确保位置有效
  position = Math.max(1, Math.min(position, borderLength - textLength - 1));

  const before = borderLine.substring(0, 1) + borderChar.repeat(Math.max(0, position - 1));
  const after =
    borderChar.repeat(Math.max(0, borderLength - position - textLength - 1)) +
    borderLine.substring(borderLength - 1);

  return [before, text, after];
}

function styleBorderLine(
  line: string,
  color: Color | undefined,
  dim: boolean | undefined,
  background: Color | undefined,
): string {
  let styled = applyColor(line, color);
  if (dim) {
    styled = chalk.dim(styled);
  }
  // 边框占据的单元格属于它框住的表面。如果没有
  // 显式背景，它们会差异回终端默认值，看起来
  // 作为任何位于有色表面上的带边框表面的黑色边框（一个
  // 提示层在预览卡片之上，该卡片又在工具卡片之上）并作为黑色
  // 边框行或列暴露 Sixel 光栅处留下空洞。
  if (background !== undefined) {
    styled = applyTextStyles(styled, { backgroundColor: background });
  }
  return styled;
}

/**
 * 当设置了边框样式时，将节点边框（包括任何内嵌边框文本）
 * 渲染到输出缓冲区。
 * @param x - 边框的左列。
 * @param y - 边框的顶行。
 * @param node - 要渲染其边框样式的节点。
 * @param output - 接收边框写入的输出缓冲区。
 * @param background - 边框单元格所属的表面颜色（当节点
 *   绘制自身矩形时：自有背景、`opaque`，或终端图片位于其后时的
 *   遮挡色）。透明的带边框浮层传入 undefined，
 *   保持边框单元格终端透明。
 */
const renderBorder = (
  x: number,
  y: number,
  node: DOMNode,
  output: Output,
  background?: Color,
): void => {
  if (node.style.borderStyle) {
    const width = Math.floor(node.yogaNode!.getComputedWidth());
    const height = Math.floor(node.yogaNode!.getComputedHeight());
    const box =
      typeof node.style.borderStyle === 'string'
        ? (CUSTOM_BORDER_STYLES[node.style.borderStyle as keyof typeof CUSTOM_BORDER_STYLES] ??
          cliBoxes[node.style.borderStyle as keyof Boxes])
        : node.style.borderStyle;

    const topBorderColor = node.style.borderTopColor ?? node.style.borderColor;
    const bottomBorderColor = node.style.borderBottomColor ?? node.style.borderColor;
    const leftBorderColor = node.style.borderLeftColor ?? node.style.borderColor;
    const rightBorderColor = node.style.borderRightColor ?? node.style.borderColor;

    const dimTopBorderColor = node.style.borderTopDimColor ?? node.style.borderDimColor;

    const dimBottomBorderColor = node.style.borderBottomDimColor ?? node.style.borderDimColor;

    const dimLeftBorderColor = node.style.borderLeftDimColor ?? node.style.borderDimColor;

    const dimRightBorderColor = node.style.borderRightDimColor ?? node.style.borderDimColor;

    const showTopBorder = node.style.borderTop !== false;
    const showBottomBorder = node.style.borderBottom !== false;
    const showLeftBorder = node.style.borderLeft !== false;
    const showRightBorder = node.style.borderRight !== false;

    const contentWidth = Math.max(0, width - (showLeftBorder ? 1 : 0) - (showRightBorder ? 1 : 0));

    const topBorderLine = showTopBorder
      ? (showLeftBorder ? box.topLeft : '') +
        box.top.repeat(contentWidth) +
        (showRightBorder ? box.topRight : '')
      : '';

    // 处理顶部边框中的文本
    let topBorder: string | undefined;
    if (showTopBorder && node.style.borderText?.position === 'top') {
      const [before, text, after] = embedTextInBorder(
        topBorderLine,
        node.style.borderText.content,
        node.style.borderText.align,
        node.style.borderText.offset,
        box.top,
      );
      topBorder =
        styleBorderLine(before, topBorderColor, dimTopBorderColor, background) +
        text +
        styleBorderLine(after, topBorderColor, dimTopBorderColor, background);
    } else if (showTopBorder) {
      topBorder = styleBorderLine(topBorderLine, topBorderColor, dimTopBorderColor, background);
    }

    let verticalBorderHeight = height;

    if (showTopBorder) {
      verticalBorderHeight -= 1;
    }

    if (showBottomBorder) {
      verticalBorderHeight -= 1;
    }

    verticalBorderHeight = Math.max(0, verticalBorderHeight);

    let leftBorder = (applyColor(box.left, leftBorderColor) + '\n').repeat(verticalBorderHeight);

    if (dimLeftBorderColor) {
      leftBorder = chalk.dim(leftBorder);
    }

    let rightBorder = (applyColor(box.right, rightBorderColor) + '\n').repeat(verticalBorderHeight);

    if (dimRightBorderColor) {
      rightBorder = chalk.dim(rightBorder);
    }

    if (background !== undefined) {
      leftBorder = applyTextStyles(leftBorder, { backgroundColor: background });
      rightBorder = applyTextStyles(rightBorder, { backgroundColor: background });
    }

    const bottomBorderLine = showBottomBorder
      ? (showLeftBorder ? box.bottomLeft : '') +
        box.bottom.repeat(contentWidth) +
        (showRightBorder ? box.bottomRight : '')
      : '';

    // 处理底部边框中的文本
    let bottomBorder: string | undefined;
    if (showBottomBorder && node.style.borderText?.position === 'bottom') {
      const [before, text, after] = embedTextInBorder(
        bottomBorderLine,
        node.style.borderText.content,
        node.style.borderText.align,
        node.style.borderText.offset,
        box.bottom,
      );
      bottomBorder =
        styleBorderLine(before, bottomBorderColor, dimBottomBorderColor, background) +
        text +
        styleBorderLine(after, bottomBorderColor, dimBottomBorderColor, background);
    } else if (showBottomBorder) {
      bottomBorder = styleBorderLine(
        bottomBorderLine,
        bottomBorderColor,
        dimBottomBorderColor,
        background,
      );
    }

    const offsetY = showTopBorder ? 1 : 0;

    if (topBorder) {
      output.write(x, y, topBorder);
    }

    if (showLeftBorder) {
      output.write(x, y + offsetY, leftBorder);
    }

    if (showRightBorder) {
      output.write(x + width - 1, y + offsetY, rightBorder);
    }

    if (bottomBorder) {
      output.write(x, y + height - 1, bottomBorder);
    }
  }
};

export { renderBorder };
