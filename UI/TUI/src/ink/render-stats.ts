// UI/TUI/src/ink/render-stats.ts
/**
 * 渲染工作计数器：在 markdown 和文本热路径上的普通整数递增，足够廉价可常开。
 * verify-markdown-codebox-performance 读取它们以断言封闭块在流式帧中不产生工作。
 *
 * - formatToken：markdown token 分发（词法 token 到 ANSI）。
 * - codeHighlight：来自 formatCodeBody 的 cli-highlight 调用。
 * - wrapCompute：未被换行缓存服务的文本换行。
 * - measureCompute：未被 dom.ts 节点缓存服务的文本测量。
 */

type RenderWorkCounters = {
  formatToken: number;
  codeHighlight: number;
  wrapCompute: number;
  measureCompute: number;
};

const renderWork: RenderWorkCounters = {
  formatToken: 0,
  codeHighlight: 0,
  wrapCompute: 0,
  measureCompute: 0,
};

/**
 * 按来源的格式化归因。仅在启用时填充：该映射
 * 将每个已格式化的源字符串固定在内存中，这对测试
 * 夹具可以接受，但作为常开开销不可接受。
 */
const formatSourceCounts = new Map<string, number>();

let trackSources = false;

/** 统计一次 markdown 分发，可选地归属到其来源。 */
export function noteFormatToken(raw: string): void {
  renderWork.formatToken++;
  if (trackSources) formatSourceCounts.set(raw, (formatSourceCounts.get(raw) ?? 0) + 1);
}

/** 计入一次真实的语法高亮调用。 */
export function noteCodeHighlight(): void {
  renderWork.codeHighlight++;
}

/** 计数一次真实文本换行计算（非缓存提供）。 */
export function noteWrapCompute(): void {
  renderWork.wrapCompute++;
}

/** 计入一次超出每节点缓存的文本测量。 */
export function noteMeasureCompute(): void {
  renderWork.measureCompute++;
}
