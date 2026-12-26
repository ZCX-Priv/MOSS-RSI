// UI/TUI/src/ink/wrap-ansi.ts
import wrapAnsiNpm from 'wrap-ansi';

type WrapAnsiOptions = {
  hard?: boolean;
  wordWrap?: boolean;
  trim?: boolean;
};

/**
 * 单槽增量换行，用于流式传输期间每帧都在增长的那一个超长输入
 * （工具命令的参数、很长的回答行）。
 * 贪心换行（hard:true, trim:false）是前缀稳定的：上一次换行中
 * 除最后一行外，每一行消费的输入跨度都相同，因此
 * wrap(prefix + suffix) === headRows + wrap(lastRow + suffix)。只重新换行
 * `remainder + suffix`，把每帧成本从 O(total)——
 * 长输出卡顿的主因（通过 wrap-ansi 计算 string-width，在性能剖析中
 * 占 CPU 60% 以上）——降为 O(tail)。仅限纯文本（无 ANSI）输入：
 * 若 remainder 切在转义序列内部，重新换行会使用错误的 SGR 状态。
 */
interface WrapSlot {
  columns: number;
  input: string;
  headRows: string[];
  remainder: string;
}

const SLOT_MIN_LENGTH = 2048;
let slot: WrapSlot | null = null;

function slotOptionsApply(options: WrapAnsiOptions | undefined): boolean {
  return options?.hard === true && (options?.trim ?? false) === false;
}

function wrapAnsiNpmIncremental(
  input: string,
  columns: number,
  options: WrapAnsiOptions | undefined,
): string {
  const slottable = input.length > SLOT_MIN_LENGTH && slotOptionsApply(options);
  if (slottable && slot !== null && slot.columns === columns && input.startsWith(slot.input)) {
    const suffix = input.slice(slot.input.length);
    if (!suffix.includes('\x1b') && !slot.remainder.includes('\x1b')) {
      const tail = wrapAnsiNpm(slot.remainder + suffix, columns, options).split('\n');
      const rows = [...slot.headRows, ...tail];
      slot = {
        columns,
        input,
        headRows: rows.slice(0, -1),
        remainder: rows[rows.length - 1] ?? '',
      };
      return rows.join('\n');
    }
  }
  const result = wrapAnsiNpm(input, columns, options);
  if (slottable && !input.includes('\x1b')) {
    const rows = result.split('\n');
    slot = { columns, input, headRows: rows.slice(0, -1), remainder: rows[rows.length - 1] ?? '' };
  } else {
    slot = null;
  }
  return result;
}

/**
 * 将字符串换行到最大列宽，同时保留 ANSI 转义序列。
 *
 * 使用 wrap-ansi（对不断增长的流式输入采用增量快速路径）。
 * @param input - 要换行的字符串。
 * @param columns - 最大列宽。
 * @param options - 换行选项：hard 会断开长单词，wordWrap 按单词边界拆分，trim 去除尾部空白。
 * @returns 换行后的字符串。
 */
const wrapAnsi: (input: string, columns: number, options?: WrapAnsiOptions) => string =
  wrapAnsiNpmIncremental;

export { wrapAnsi };
