// UI/TUI/src/ink/truncate-to-width.ts
import { getGraphemeSegmenter } from '../lib/intl';
import {
  codePointSimpleWidth,
  isGraphemeExtend,
  isSegmentationTrigger,
  stringWidth,
} from './string-width';

function readCodePoint(text: string, index: number): { cp: number; step: number } {
  const cu = text.charCodeAt(index);
  if (cu >= 0xd800 && cu <= 0xdbff && index + 1 < text.length) {
    const next = text.charCodeAt(index + 1);
    if (next >= 0xdc00 && next <= 0xdfff) {
      return { cp: ((cu - 0xd800) << 10) + (next - 0xdc00) + 0x10000, step: 2 };
    }
  }
  return { cp: cu, step: 1 };
}

/**
 * 将字符串切到最多 `maxWidth` 个终端单元格，绝不拆分
 * 字素簇。ASCII/CJK 快速路径避免对纯文本分段；emoji、
 * 变体选择符、ZWJ 序列、旗帜、肤色和组合标记
 * 通过 Intl.Segmenter 按整个簇测量。假设输入中
 * 没有 ANSI（调用方传入纯文本）。
 */
export function truncateToWidth(text: string, maxWidth: number): string {
  const len = text.length;
  if (len === 0 || maxWidth <= 0) return '';
  let width = 0;
  let end = 0;
  let segmenter: Intl.Segmenter | undefined;
  for (let i = 0; i < len;) {
    const cu = text.charCodeAt(i);
    const simpleAscii = cu >= 0x20 && cu < 0x7f;
    const simpleCjk = cu >= 0x4e00 && cu <= 0x9fff;
    let step: number;
    let charWidth: number;
    let useSegmenter = false;
    if (simpleAscii || simpleCjk) {
      step = 1;
      charWidth = simpleAscii ? 1 : 2;
      const next = i + 1 < len ? readCodePoint(text, i + 1) : undefined;
      // 延续码点会将简单基字符变成一个簇
      // （'1' + VS16 + keycap、CJK + 组合标记等）：整体分段。
      if (next !== undefined && isGraphemeExtend(next.cp)) useSegmenter = true;
    } else {
      const decoded = readCodePoint(text, i);
      step = decoded.step;
      charWidth = codePointSimpleWidth(decoded.cp);
      if (isSegmentationTrigger(decoded.cp)) {
        useSegmenter = true;
      } else {
        const next = i + step < len ? readCodePoint(text, i + step) : undefined;
        if (next !== undefined && isGraphemeExtend(next.cp)) useSegmenter = true;
      }
    }
    if (useSegmenter) {
      segmenter ??= getGraphemeSegmenter();
      const first = segmenter.segment(text.slice(i))[Symbol.iterator]().next().value as
        Intl.SegmentData | undefined;
      if (first !== undefined && first.segment.length > 0) {
        step = first.segment.length;
        charWidth = stringWidth(first.segment);
      }
    }
    if (width + charWidth > maxWidth) break;
    width += charWidth;
    i += step;
    end = i;
  }
  return end === len ? text : text.slice(0, end);
}
