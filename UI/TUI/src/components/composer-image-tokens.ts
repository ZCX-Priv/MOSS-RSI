// UI/TUI/src/components/composer-image-tokens.ts
/** 由能力支持的输入组件图像 token 的共享原子几何。 */
export const COMPOSER_IMAGE_TOKEN = /\[Image #\d+\]/gu;

/** 一处 `[Image #N]` 出现位置：草稿中的 [start, end) 偏移。 */
export interface ImageTokenSpan {
  readonly start: number;
  readonly end: number;
  readonly token: string;
}

/** `text` 中的所有 `[Image #N]`，按顺序。 */
export function imageTokenSpans(text: string): ImageTokenSpan[] {
  const spans: ImageTokenSpan[] = [];
  for (const match of text.matchAll(COMPOSER_IMAGE_TOKEN)) {
    const start = match.index ?? 0;
    spans.push({ start, end: start + match[0].length, token: match[0] });
  }
  return spans;
}

/** 其内部（不含两端边缘）包含 `offset` 的 span。 */
export function imageTokenAround(
  spans: readonly ImageTokenSpan[],
  offset: number,
): ImageTokenSpan | undefined {
  return spans.find((span) => span.start < offset && offset < span.end);
}

/**
 * 光标绝不位于已暂存 token 的内部：span 内部的偏移
 * 会移到 `prefer` 指定的边缘——`'start'`（该 token 成为光标
 * 簇）、`'end'`，或更近的那一侧。
 */
export function snapOffImageToken(
  spans: readonly ImageTokenSpan[],
  offset: number,
  prefer: 'start' | 'end' | 'nearest',
): number {
  const span = imageTokenAround(spans, offset);
  if (span === undefined) return offset;
  if (prefer === 'start') return span.start;
  if (prefer === 'end') return span.end;
  return offset - span.start < span.end - offset ? span.start : span.end;
}

/** 扩展删除或选区，使其包含所触及的每个暂存 token。 */
export function expandImageTokenRange(
  spans: readonly ImageTokenSpan[],
  start: number,
  end: number,
) {
  return {
    start: snapOffImageToken(spans, start, 'start'),
    end: snapOffImageToken(spans, end, 'end'),
  };
}
