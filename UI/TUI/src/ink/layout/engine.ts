// UI/TUI/src/ink/layout/engine.ts
import type { LayoutNode } from './node';
import { createYogaLayoutNode } from './yoga';

/**
 * 创建一个由 Yoga 适配器支持的新布局节点。
 * @returns 一个空的布局节点，没有子节点、样式或测量函数。
 */
export function createLayoutNode(): LayoutNode {
  return createYogaLayoutNode();
}
