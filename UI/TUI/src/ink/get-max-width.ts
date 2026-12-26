// UI/TUI/src/ink/get-max-width.ts
import type { LayoutNode } from './layout/node';

/**
 * 返回产生该布局高度的文本约束。像素网格
 * 取整可能会加宽绘制盒；按该取整后的宽度换行会
 * 产生比 Yoga 预留更少的行，并在底部留下空白。
 * 布局引擎会在其缓存命中路径中保留此约束。
 * @param yogaNode - 已布局且带有测量函数的文本节点。
 * @returns 内容宽度，已排除内边距和边框。
 */
const getMaxWidth = (yogaNode: LayoutNode): number => {
  return yogaNode.getComputedMeasureWidth();
};

export { getMaxWidth };
