// UI/TUI/src/terminal-utils/mermaid.ts
// Mermaid 渲染门面：MOSS 首版不捆绑 lovely-mermaid，引擎恒不可用，
// 代码块回落为纯文本（与「引擎加载失败」的既有降级路径一致）。
import type { Theme } from '../theme';

/** 渲染产物（行数组 + 画布宽度）。 */
interface MermaidArt {
  readonly lines: readonly string[];
  readonly width: number;
}

/** 引擎门面（只用到 render）。 */
export interface MermaidEngine {
  render(source: string): MermaidArt | null;
}

/** 引擎加载：MOSS 首版恒无引擎。 */
export function getMermaidEnginePromise(): Promise<MermaidEngine | null> {
  return Promise.resolve(null);
}

/** 已加载的引擎（无）。 */
export function peekMermaidEngine(): MermaidEngine | null | undefined {
  return undefined;
}

/** 是否为 mermaid 代码块。 */
export function isMermaidLang(lang: string | undefined): boolean {
  return lang === 'mermaid';
}

/** 渲染 mermaid（无引擎 → null，调用方回落代码块）。 */
export function renderMermaid(_engine: MermaidEngine, _source: string): MermaidArt | null {
  return null;
}

/** 上色（无产物 → 空行）。 */
export function paintMermaidArt(_art: MermaidArt, _theme: Theme): string[] {
  return [];
}
