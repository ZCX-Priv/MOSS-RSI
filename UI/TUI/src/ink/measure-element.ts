// UI/TUI/src/ink/measure-element.ts
import type { DOMElement } from './dom';

type Output = {
  /**
   * 元素宽度。
   */
  width: number;

  /**
   * 元素高度。
   */
  height: number;
};

/**
 * 测量 Box 元素的渲染尺寸。
 * @param node - 要测量的 DOM 元素。
 * @returns 元素计算出的宽度和高度，布局前为零。
 */
const measureElement = (node: DOMElement): Output => ({
  width: node.yogaNode?.getComputedWidth() ?? 0,
  height: node.yogaNode?.getComputedHeight() ?? 0,
});

export { measureElement };
