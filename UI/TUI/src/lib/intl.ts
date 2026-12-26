// UI/TUI/src/lib/intl.ts
let graphemeSegmenter: Intl.Segmenter | undefined;

/**
 * 记忆化的 `Intl.Segmenter`（字素粒度），用于渲染器和终端解析器中
 * 宽度感知的字符串处理。
 * @returns 共享的字素分割器，首次使用时创建一次。
 */
export function getGraphemeSegmenter(): Intl.Segmenter {
  return (graphemeSegmenter ??= new Intl.Segmenter('en', { granularity: 'grapheme' }));
}

let wordSegmenter: Intl.Segmenter | undefined;

/**
 * 记忆化的词粒度 `Intl.Segmenter`（UAX #29 + ICU 词典），
 * 用于提示草稿的词边界。区域设置固定为 `'en'`：它
 * 与 `getGraphemeSegmenter` 匹配，且实测的汉字/假名结果与
 * `'zh'`/`'ja'` 对于草稿需要的分词完全相同。
 * @returns 共享词分段器，首次使用时创建一次。
 */
export function getWordSegmenter(): Intl.Segmenter {
  return (wordSegmenter ??= new Intl.Segmenter('en', { granularity: 'word' }));
}
