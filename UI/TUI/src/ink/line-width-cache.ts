// UI/TUI/src/ink/line-width-cache.ts
import { stringWidth } from './string-width';

// 流式传输期间，文本会增长，但已完成的行不可变。
// 按行缓存 stringWidth 可避免重复测量数百个
// 每个 token 上未变化的行（stringWidth 调用减少约 50 倍）。
const cache = new Map<string, number>();

const MAX_CACHE_SIZE = 4096;
const MAX_CACHE_CHARS = 100_000;
// 超过此长度的行从不缓存：缓存键会保留
// 整行，而在流式输出期间增长的最后一行每……都会变化
// 帧（零复用，代价是每帧一次完整复制）。
const MAX_CACHEABLE_LINE = 500;

let cacheChars = 0;

/**
 * 将字符串复制成一个没有父引用依赖的全新扁平字符串。
 * 从大型流式缓冲区中 substring 出来的行是 V8 SlicedString，
 * 它会钉住整个父字符串（完整消息文本）；直接将其
 * 用作缓存键会在条目生命周期内保留父字符串。
 */
function detachString(s: string): string {
  return Buffer.from(s, 'utf8').toString('utf8');
}

/**
 * 测量一行的显示宽度，跨调用按行缓存。
 * 已完成的在流式传输期间不可变，因此缓存避免了
 * 每个 token 都重新测量数百个未变化的行。
 * @param line - 要测量的行。
 * @returns 以终端单元格计的显示宽度。
 */
export function lineWidth(line: string): number {
  const cached = cache.get(line);
  if (cached !== undefined) return cached;

  const width = stringWidth(line);

  if (line.length > MAX_CACHEABLE_LINE) return width;

  // 当缓存增长过大时淘汰（例如经过许多不同的响应后）。
  // 简单全清即可——缓存会在一帧内重新填充。
  if (cache.size >= MAX_CACHE_SIZE || cacheChars + line.length > MAX_CACHE_CHARS) {
    cache.clear();
    cacheChars = 0;
  }

  cache.set(detachString(line), width);
  cacheChars += line.length;
  return width;
}
