// UI/TUI/src/ink/tabstops.ts
// 制表符展开，灵感来自 Ghostty 的 Tabstops.zig
// 使用 8 列间隔（POSIX 默认值，Ghostty 等终端中硬编码）

import { stringWidth } from './string-width';
import { createTokenizer } from './termio/tokenize';

const DEFAULT_TAB_INTERVAL = 8;

/**
 * 以固定列间隔将制表符展开为空格，保留
 * 转义序列，并在换行时重置到起始列。
 * @param text - 要展开的文本。
 * @param interval - 制表位间隔（列）；默认为 8。
 * @param startColumn - 每行的原始屏幕列；默认为 0。
 * @returns `text`，其中每个制表符替换为到达下一个制表位所需空格。
 */
export function expandTabs(text: string, interval = DEFAULT_TAB_INTERVAL, startColumn = 0): string {
  if (!text.includes('\t')) {
    return text;
  }

  const tokenizer = createTokenizer();
  const tokens = tokenizer.feed(text);
  tokens.push(...tokenizer.flush());

  let result = '';
  let column = startColumn;

  for (const token of tokens) {
    if (token.type === 'sequence') {
      result += token.value;
    } else {
      const parts = token.value.split(/(\t|\n)/);
      for (const part of parts) {
        if (part === '\t') {
          const spaces = interval - (column % interval);
          result += ' '.repeat(spaces);
          column += spaces;
        } else if (part === '\n') {
          result += part;
          column = startColumn;
        } else {
          result += part;
          column += stringWidth(part);
        }
      }
    }
  }

  return result;
}
