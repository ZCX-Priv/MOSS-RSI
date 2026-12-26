// UI/TUI/src/math/mathjax-shim.ts
// MathJax TeX→SVG 的本地占位：MOSS 首版不捆绑 mathjax-tex-svg，
// LaTeX 渲染返回 undefined（渲染层回落为纯文本公式）。
interface MathJaxSvgResult {
  readonly svg: string;
  readonly widthEx: number;
  readonly heightEx: number;
  readonly verticalAlignEx: number;
}

/** Tex→SVG 转换器（与上游 `TexToSvg` 同形）。 */
export interface TexToSvg {
  convert(tex: string, display?: boolean): MathJaxSvgResult | undefined;
}

/** 创建一个转换器；MOSS 首版恒返回不支持（undefined 结果）。 */
export function createTexToSvg(): TexToSvg {
  return { convert: () => undefined };
}
