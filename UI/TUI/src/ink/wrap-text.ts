// UI/TUI/src/ink/wrap-text.ts
import stripAnsi from 'strip-ansi';

import { sliceAnsi } from '../lib/slice-ansi';
import { noteWrapCompute } from './render-stats';
import { stringWidth } from './string-width';
import type { Styles } from './styles';
import { wrapAnsi } from './wrap-ansi';

const ELLIPSIS = '...';

/** 预换行的显示行；保留源换行并省略复制分隔符。 */
export function wrapTextLines(
  text: string,
  maxWidth: number,
  wrapLine: (line: string) => string = (line) => wrapText(line, maxWidth, 'wrap'),
): { text: string; continuation: boolean; gap: boolean }[] {
  return text.split('\n').flatMap((sourceLine) => {
    const pieces = wrapLine(sourceLine).split('\n');
    return pieces.map((line, index) => {
      // 空白行保留其宽度，用于复制拼接和尾部裁剪。
      const gap =
        index > 0 &&
        stringWidth(pieces[index - 1]!) === maxWidth &&
        stripAnsi(line).startsWith(' ') &&
        stringWidth(stripAnsi(line).trim()) > 0;
      return {
        text: gap ? sliceAnsi(line, 1, stringWidth(line)) : line,
        continuation: index > 0,
        gap,
      };
    });
  });
}

// --- 跨挂载换行缓存 ------------------------------------------------
// wrapText 是纯函数：(text, maxWidth, wrapType) 确定性地映射到一个
// 输出字符串。但在此缓存之前，每个消费者都会从……重新换行
// 暂存：
//
//  - dom.ts measureTextNode 按节点缓存尺寸；虚拟化
//    卸载滚走的行，因此滚回
//    重新挂载该行的 Text 节点并重新执行完整换行（wrap-ansi
//    对每个词分词 + 测量 string-width——单帧 100-300ms
//    当一行大块已定型文本滚入时 yoga 飙升，是主要的
//    长会话滚动卡顿）；
//  - render-node-to-output.ts 在每次全量渲染时对每个 VISIBLE 文本节点换行
//    绘制遍历（那里完全没有每节点缓存）。
//
// 这里的两级内容寻址 LRU 使两条路径对不可变
// 已定型文本（Markdown memo 在整个期间保持内容引用稳定
// 会话）。外层映射以 `${maxWidth}\0${wrapType}` 为键（带一个 1 槽
// 当前宽度/wrapType 的热缓存），内部映射直接以
// `text` 为键，避免分配 8KB+ 的 `${maxWidth}\0${wrapType}\0${text}` 键
// 在每次缓存探测时。插入时键通过 UTF-16LE 往返转换被分离，因此
// SlicedString 切片永不钉住大型流式缓冲区，同时保留孤立
// 代理对逐位一致。淘汰会丢弃最近最少使用的条目
// 而不是在溢出时清空整个缓存。
const WRAP_CACHE_MAX_ENTRIES = 2048;
const WRAP_CACHE_MAX_CHARS = 2_000_000;

type WrapCacheEntry = {
  readonly key: string;
  readonly value: string;
};

const wrapCacheBuckets = new Map<string, Map<string, WrapCacheEntry>>();
let wrapCacheEntries = 0;
let wrapCacheChars = 0;

// 单槽热桶缓存：一帧中几乎每次探测都共享 (maxWidth, wrapType)。
let lastBucketWidth = NaN;
let lastBucketType: Styles['textWrap'] | undefined;
let lastBucketKey = '';
let lastBucket: Map<string, WrapCacheEntry> | undefined;

/** 低于此值不值得缓存（对于简单的单词字符串，
 *  键查找成本与换行本身差不多）。 */
const WRAP_CACHE_MIN_LENGTH = 24;

function detachString(s: string): string {
  return Buffer.from(s, 'utf16le').toString('utf16le');
}

function getBucket(
  maxWidth: number,
  wrapType: Styles['textWrap'],
  create: boolean,
): { key: string; bucket: Map<string, WrapCacheEntry> } | undefined {
  if (lastBucket !== undefined && maxWidth === lastBucketWidth && wrapType === lastBucketType) {
    return { key: lastBucketKey, bucket: lastBucket };
  }
  const key = `${maxWidth}\u0000${wrapType}`;
  let bucket = wrapCacheBuckets.get(key);
  if (bucket === undefined) {
    if (!create) return undefined;
    bucket = new Map<string, WrapCacheEntry>();
    wrapCacheBuckets.set(key, bucket);
  }
  lastBucketWidth = maxWidth;
  lastBucketType = wrapType;
  lastBucketKey = key;
  lastBucket = bucket;
  return { key, bucket };
}

function promoteBucket(key: string, bucket: Map<string, WrapCacheEntry>): void {
  if (wrapCacheBuckets.size > 1) {
    wrapCacheBuckets.delete(key);
    wrapCacheBuckets.set(key, bucket);
  }
}

function evictWrapCacheFor(incomingChars: number): void {
  while (
    wrapCacheEntries >= WRAP_CACHE_MAX_ENTRIES ||
    wrapCacheChars + incomingChars > WRAP_CACHE_MAX_CHARS
  ) {
    const oldestBucketPair = wrapCacheBuckets.entries().next().value;
    if (oldestBucketPair === undefined) {
      wrapCacheEntries = 0;
      wrapCacheChars = 0;
      break;
    }
    const [oldestBucketKey, oldestBucket] = oldestBucketPair;
    const oldestEntryKey = oldestBucket.keys().next().value;
    if (oldestEntryKey === undefined) {
      wrapCacheBuckets.delete(oldestBucketKey);
      if (lastBucket === oldestBucket) lastBucket = undefined;
      continue;
    }
    oldestBucket.delete(oldestEntryKey);
    wrapCacheEntries -= 1;
    wrapCacheChars -= oldestEntryKey.length;
    if (oldestBucket.size === 0) {
      wrapCacheBuckets.delete(oldestBucketKey);
      if (lastBucket === oldestBucket) lastBucket = undefined;
    }
  }
}

function cachedWrap(
  text: string,
  maxWidth: number,
  wrapType: Styles['textWrap'],
  compute: () => string,
): string {
  if (text.length < WRAP_CACHE_MIN_LENGTH) {
    noteWrapCompute();
    return compute();
  }
  const found = getBucket(maxWidth, wrapType, false);
  if (found !== undefined) {
    const hit = found.bucket.get(text);
    if (hit !== undefined) {
      if (found.bucket.size > 1) {
        found.bucket.delete(hit.key);
        found.bucket.set(hit.key, hit);
      }
      promoteBucket(found.key, found.bucket);
      return hit.value;
    }
  }
  noteWrapCompute();
  const result = compute();
  if (text.length > WRAP_CACHE_MAX_CHARS) {
    return result;
  }
  evictWrapCacheFor(text.length);
  const target = getBucket(maxWidth, wrapType, true)!;
  const detachedKey = detachString(text);
  target.bucket.set(detachedKey, { key: detachedKey, value: result });
  promoteBucket(target.key, target.bucket);
  wrapCacheEntries += 1;
  wrapCacheChars += detachedKey.length;
  return result;
}

// sliceAnsi 可能包含跨越边界的宽字符（例如位于位置
// end-1 宽度为 2 时超出 1）。用更紧的边界重试一次。
function sliceFit(text: string, start: number, end: number): string {
  const s = sliceAnsi(text, start, end);
  return stringWidth(s) > end - start ? sliceAnsi(text, start, end - 1) : s;
}

function truncate(text: string, columns: number, position: 'start' | 'middle' | 'end'): string {
  if (columns < 1) return '';
  if (columns === 1) return ELLIPSIS;

  const length = stringWidth(text);
  if (length <= columns) return text;

  if (position === 'start') {
    return ELLIPSIS + sliceFit(text, length - columns + 1, length);
  }
  if (position === 'middle') {
    const half = Math.floor(columns / 2);
    return (
      sliceFit(text, 0, half) + ELLIPSIS + sliceFit(text, length - (columns - half) + 1, length)
    );
  }
  return sliceFit(text, 0, columns - 1) + ELLIPSIS;
}

/**
 * 根据 textWrap 样式将文本换行或截断到最大宽度。
 * @param text - 要适配的文本。
 * @param maxWidth - 以列为单位的最大显示宽度。
 * @param wrapType - textWrap 样式：wrap、wrap-trim、truncate、truncate-start 或 truncate-middle。
 * @returns 换行或截断后的文本；没有适用换行时返回未改动的 `text`。
 */
export function wrapText(text: string, maxWidth: number, wrapType: Styles['textWrap']): string {
  if (wrapType === 'wrap') {
    return cachedWrap(text, maxWidth, wrapType, () =>
      wrapAnsi(text, maxWidth, {
        trim: false,
        hard: true,
      }),
    );
  }

  if (wrapType === 'wrap-trim') {
    return cachedWrap(text, maxWidth, wrapType, () =>
      wrapAnsi(text, maxWidth, {
        trim: true,
        hard: true,
      }),
    );
  }

  if (wrapType!.startsWith('truncate')) {
    let position: 'end' | 'middle' | 'start' = 'end';

    if (wrapType === 'truncate-middle') {
      position = 'middle';
    }

    if (wrapType === 'truncate-start') {
      position = 'start';
    }

    return cachedWrap(text, maxWidth, wrapType, () => truncate(text, maxWidth, position));
  }

  return text;
}
