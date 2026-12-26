// UI/TUI/src/channel/live-output.ts
/**
 * 运行中工具的有界实时输出尾部（`tool.output`，N4）：共享投影器
 * 将每个块追加到这里，并在工具行上发布保留的
 * 文本；卡片渲染其中最新的几行。
 *
 * 双重设限，因此话多的命令永远无法撑大该行：最多
 * {@link LIVE_OUTPUT_MAX_LINES} 行且最多 {@link LIVE_OUTPUT_MAX_CHARS}
 * 个字符（16 KiB，按 UTF-16 码元计）。整行优先从头部
 * 移除并计入 `dropped`；单行超过整个预算时保留其
 * 最新的字符（按码点边界切割）。文本保持原始状态（ANSI、回车）：
 * 清洗是渲染器的职责，且只针对它实际显示的几行。
 *
 * 纯函数且分配开销低：追加只扫描新块中的换行
 * （累计计数随尾部维护），仅在跨越上限时做一次切片。
 */

/** 尾部保留的行数。 */
export const LIVE_OUTPUT_MAX_LINES = 200;
/** 尾部保留的字符数（16 KiB 的 UTF-16 码元）。 */
const LIVE_OUTPUT_MAX_CHARS = 16 * 1024;

/** 一次运行中调用保留的输出。 */
export interface LiveOutputTail {
  /** 保留的文本，最旧的在前；最后一行可能仍未闭合。 */
  readonly text: string;
  /** `text` 中的换行位置（保留它们，使追加时无需重新扫描尾部）。 */
  readonly breaks: number;
  /** 迄今从头部丢弃的整行数。 */
  readonly dropped: number;
}

/** `text[from, to)` 中的换行符位置。 */
function countBreaks(text: string, from = 0, to = text.length): number {
  let count = 0;
  for (let at = text.indexOf('\n', from); at !== -1 && at < to; at = text.indexOf('\n', at + 1))
    count += 1;
  return count;
}

/** 尾部文本的行数（末尾换行会结束最后一行）。 */
function liveOutputLineCount(tail: Pick<LiveOutputTail, 'text' | 'breaks'>): number {
  if (tail.text === '') return 0;
  return tail.breaks + (tail.text.endsWith('\n') ? 0 : 1);
}

/** 追加一个块，使尾部保持在两个界限内。 */
export function appendLiveOutput(tail: LiveOutputTail | undefined, chunk: string): LiveOutputTail {
  let text = (tail?.text ?? '') + chunk;
  let breaks = (tail?.breaks ?? 0) + countBreaks(chunk);
  let dropped = tail?.dropped ?? 0;
  const lines = liveOutputLineCount({ text, breaks });
  if (lines > LIVE_OUTPUT_MAX_LINES) {
    const excess = lines - LIVE_OUTPUT_MAX_LINES;
    let cut = 0;
    for (let index = 0; index < excess; index += 1) cut = text.indexOf('\n', cut) + 1;
    text = text.slice(cut);
    breaks -= excess;
    dropped += excess;
  }
  if (text.length > LIVE_OUTPUT_MAX_CHARS) {
    const from = text.length - LIVE_OUTPUT_MAX_CHARS;
    // 第一条从预算内开始的行：在 from - 1 或
    // 更晚处换行。当该换行是文本的最后一个字符时（一个巨大的闭合
    // 行）或不存在（一个巨大的未闭合行），则最新行本身
    // 改为被裁剪。
    const at = text.indexOf('\n', Math.max(0, from - 1));
    let start: number;
    if (at !== -1 && at + 1 < text.length) {
      start = at + 1;
    } else {
      start = from;
      const code = text.charCodeAt(start);
      // 绝不要从代理对的低位开始。
      if (code >= 0xdc00 && code <= 0xdfff) start += 1;
    }
    const removed = countBreaks(text, 0, start);
    text = text.slice(start);
    breaks -= removed;
    dropped += removed;
  }
  return { text, breaks, dropped };
}
