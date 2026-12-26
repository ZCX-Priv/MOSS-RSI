// UI/TUI/src/ink/termio.ts
/**
 * ANSI 解析器模块
 *
 * 一个语义化 ANSI 转义序列解析器，灵感来自 ghostty、tmux 和 iTerm2。
 *
 * 主要特性：
 * - 语义化输出：产生结构化动作，而非字符串 token
 * - 流式：可通过 Parser 类增量解析输入
 * - 样式跟踪：在多次解析调用之间维持文本样式状态
 * - 全面：支持 SGR、CSI、OSC、ESC 序列
 *
 * 用法：
 *
 * ```typescript
 * import { Parser } from './termio.js'
 *
 * const parser = new Parser()
 * const actions = parser.feed('\x1b[31mred\x1b[0m')
 * // => [{ type: 'text', graphemes: [...], style: { fg: { type: 'named', name: 'red' }, ... } }]
 * ```
 */

// 解析器
export { Parser } from './termio/parser';
// 类型
export type {
  Action,
  Color,
  CursorAction,
  CursorDirection,
  EraseAction,
  Grapheme,
  LinkAction,
  ModeAction,
  NamedColor,
  ScrollAction,
  TextSegment,
  TextStyle,
  TitleAction,
  UnderlineStyle,
} from './termio/types';
export { colorsEqual, defaultStyle, stylesEqual } from './termio/types';
