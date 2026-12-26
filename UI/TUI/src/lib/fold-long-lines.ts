// UI/TUI/src/lib/fold-long-lines.ts
import { t } from '../i18n';
import { primaryComboString } from './keymap';

/**
 * 转录文本的每行字符预算。
 *
 * 单行源代码超过此长度时，会在到达布局引擎之前被裁剪。代价在于折行：
 * 一行压缩后的 JS、一行 30 万字符的粘贴日志，或通过工具调用写入的文件，
 * 都会变成数千个视觉行，而拖慢转录的是对这段文本的
 * 逐帧折行 + 测量（而非行数）。在源头裁剪可让渲染行数
 * ——从而让布局工作量——保持有界，无论模型、用户或工具粘贴了什么。
 *
 * 1000 个字符在常见宽度下大约是十个终端行：长到普通散文、
 * 命令和 URL 永远不会察觉，又短到病态的单个超长行无法主导一帧。
 * 确切阈值是一种显示选择，而非契约——`Ctrl+O`（全局
 * 转录展开）始终绘制原始文本。
 */
const LONG_LINE_MAX_CHARS = 1000;

type LongLineFold = {
  /** 要渲染的文本。未折叠任何内容时与输入引用相等。 */
  readonly text: string;
  /** 每个折叠行中省略的字符数（0 → 未折叠任何内容）。 */
  readonly hiddenChars: number;
  /** 被裁剪的行数。 */
  readonly foldedLines: number;
};

/** 折叠标记的紧凑计数：低于 10k 精确显示，以上为 `12.3k`/`1.2m`
 *  （状态栏自身的 token/字符呈现方式）。 */
function formatCount(value: number): string {
  if (value < 10_000) return String(value);
  if (value < 1_000_000) return `${(value / 1_000).toFixed(value < 100_000 ? 1 : 0)}k`;
  return `${(value / 1_000_000).toFixed(1)}m`;
}

/**
 * 裁剪 `text` 中每个超过 `max` 字符的行，向被裁剪的行追加内联本地化折叠标记
 * （`long-line-folded`）。
 *
 * 保留行边界（从不重排、从不合并），因此结果仍是 markdown 渲染器和
 * diff 风格行配对的合法输入。调用方决定何时折叠（例如全局展开开启时不折叠）；
 * 当没有行超出预算时，此函数是纯的、无分配的快速路径。
 */
export function foldLongLines(text: string, max: number = LONG_LINE_MAX_CHARS): LongLineFold {
  if (text === '' || max <= 0) return { text, hiddenChars: 0, foldedLines: 0 };
  // 常见情况（普通消息）：没有行会超出预算，因此该
  // 整个扫描被跳过。这是每个短行所走的路径。
  if (text.length <= max) return { text, hiddenChars: 0, foldedLines: 0 };

  let out: string[] | undefined;
  let lineStart = 0;
  let hiddenChars = 0;
  let foldedLines = 0;

  for (;;) {
    const newline = text.indexOf('\n', lineStart);
    const lineEnd = newline === -1 ? text.length : newline;
    const folded = lineEnd - lineStart > max;

    if (folded) {
      // 首次折叠：此行之前的所有内容不受影响，因此它
      // 一次切片复制，后续每一行按顺序追加。
      if (out === undefined) {
        out = [];
        if (lineStart > 0) out.push(text.slice(0, lineStart));
      }
    }
    if (out !== undefined) {
      if (folded) {
        let end = lineStart + max;
        // 绝不拆分代理对：星形字符（emoji、罕见 CJK）
        // 是两个 UTF-16 码元，其中一半会渲染为 U+FFFD。
        const lead = text.charCodeAt(end - 1);
        const trail = text.charCodeAt(end);
        if (lead >= 0xd800 && lead <= 0xdbff && trail >= 0xdc00 && trail <= 0xdfff) end--;
        const hidden = lineEnd - end;
        hiddenChars += hidden;
        foldedLines++;
        out.push(text.slice(lineStart, end));
        out.push(
          ` ${t('long-line-folded', { n: formatCount(hidden), key: primaryComboString('transcript') })}`,
        );
      } else {
        out.push(text.slice(lineStart, lineEnd));
      }
      if (newline !== -1) out.push('\n');
    }
    if (newline === -1) break;
    lineStart = newline + 1;
  }

  if (out === undefined) return { text, hiddenChars: 0, foldedLines: 0 };
  return { text: out.join(''), hiddenChars, foldedLines };
}
