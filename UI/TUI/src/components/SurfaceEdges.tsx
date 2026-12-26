// UI/TUI/src/components/SurfaceEdges.tsx
import React from 'react';

/**
 * 表面每侧可以“出血”超出自身盒子的列数
 * （见侧面板设计文档 §4.4）。结构性装饰——页面级
 * 分隔线、对话记录 gutter——一直延伸到表面边缘，
 * 而内容保持其内边距，这是标准的印刷布局惯例。
 *
 * PageMargin 提供默认值（其内边距的 { left: x, right: x }）。
 * SidePanelLayout 按列重新提供：聊天列可向左
 * 出血进入页面边距，但在分隔线处停止（{ left: x, right: 0 }），
 * 面板列反之（{ left: 0, right: x }）。
 */
interface SurfaceEdges {
  readonly left: number;
  readonly right: number;
}

const NO_BLEED: SurfaceEdges = Object.freeze({ left: 0, right: 0 });

export const SurfaceEdgesContext = React.createContext<SurfaceEdges>(NO_BLEED);

/** 最近表面的溢出容差（列数，每侧）。 */
export function useSurfaceEdges(): SurfaceEdges {
  return React.useContext(SurfaceEdgesContext);
}
