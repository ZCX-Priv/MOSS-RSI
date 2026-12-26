// UI/TUI/src/terminal-utils/cjk-emphasis.ts
/**
 * CJK-adjacent strong emphasis for the shared `marked` instance.
 *
 * CommonMark cannot close `**label：**text` in CJK prose: the closing
 * delimiter run must be right-flanking, and a run preceded by a
 * punctuation mark (the fullwidth colon/period/quote that ends a Chinese
 * label) only qualifies when whitespace or more punctuation follows.
 * Chinese does not space after punctuation, so the exact shape models
 * write for emphasis labels — `**证据与影响：**源码中…` — keeps literal
 * asterisks on GitHub and every strict CommonMark renderer alike.
 *
 * The tokenizer below takes over exactly that shape: a `**` pair whose
 * body ends with a Unicode punctuation mark and whose closer is
 * immediately followed by a CJK ideograph, kana, hangul syllable or
 * fullwidth form. Every other case is declined, so the built-in em
 * tokenizer keeps its behavior — including the ASCII one
 * (`**note:**see`), which stays literal to stay consistent with GitHub.
 *
 * Deliberately left literal (same gap upstream, rarer):
 * - `***` triple runs (em+strong) and single-`*` emphasis — terminal
 *   italics are barely legible for CJK anyway;
 * - bodies containing a backtick, where the pair could straddle a code
 *   span (the math tokenizer guards `$` bodies the same way).
 */
import type { TokenizerExtension, Tokens } from 'marked';

/** 正文在标点后不加空格的文字系统。CJK 标点
 * 本身被排除：按 CommonMark，闭合符后跟标点本就
 * 属于右邻接，因此内置分词器会将其闭合。 */
const AFTER_CLOSER = '[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]';

/** `**body<punct>**` 紧贴在上述脚本之后。body 排除 `*`
 * （三连星号仍交给内置分词器）、换行和
 * 反引号（跨代码段）。 */
const CJK_STRONG = new RegExp('^\\*\\*([^*\\n`]+?\\p{P})\\*\\*(?=' + AFTER_CLOSER + ')', 'u');

/** 用于 `marked.use({ extensions })` 的分词器扩展。 */
export const CJK_EMPHASIS_EXTENSIONS: readonly TokenizerExtension[] = [
  {
    name: 'cjkStrong',
    level: 'inline',
    start: (source: string): number | undefined => {
      const index = source.indexOf('**');
      return index >= 0 ? index : undefined;
    },
    tokenizer(src: string): Tokens.Strong | undefined {
      const match = CJK_STRONG.exec(src);
      if (match === null) return undefined;
      const text = match[1]!;
      return {
        type: 'strong',
        raw: match[0],
        text,
        tokens: this.lexer.inlineTokens(text, []),
      };
    },
  },
];
