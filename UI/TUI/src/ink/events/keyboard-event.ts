// UI/TUI/src/ink/events/keyboard-event.ts
import type { ParsedKey } from '../parse-keypress';
import { TerminalEvent } from './terminal-event';

/**
 * 通过捕获/冒泡沿 DOM 树分发的键盘事件。
 *
 * 遵循浏览器 KeyboardEvent 语义：对于可打印按键，`key` 是字面字符
 * （'a'、'3'、' '、'/'），对于特殊按键则是多字符名称
 * （'down'、'return'、'escape'、'f1'）。惯用的
 * 可打印字符判断是 `e.key.length === 1`。
 */
export class KeyboardEvent extends TerminalEvent {
  /**
   * 按下的键：可打印键为字面字符（'a'、'3'、' '），
   * 特殊键为多字符名称（'down'、'return'、'escape'、'f1'）。
   */
  readonly key: string;

  /**
   * 是否按住了 Ctrl 修饰键。
   */
  readonly ctrl: boolean;

  /**
   * 是否按住了 Shift 修饰键。
   */
  readonly shift: boolean;

  /**
   * 是否按住了 Meta（Alt/Option）修饰键。
   */
  readonly meta: boolean;

  /**
   * 是否按住 Super（Cmd/Win）修饰键；仅 kitty
   * 键盘协议报告。
   */
  readonly superKey: boolean;

  /**
   * 是否按住了 Fn 修饰键。
   */
  readonly fn: boolean;

  constructor(parsedKey: ParsedKey) {
    super('keydown', { bubbles: true, cancelable: true });

    this.key = keyFromParsed(parsedKey);
    this.ctrl = parsedKey.ctrl;
    this.shift = parsedKey.shift;
    this.meta = parsedKey.meta || parsedKey.option;
    this.superKey = parsedKey.super;
    this.fn = parsedKey.fn;
  }
}

function keyFromParsed(parsed: ParsedKey): string {
  const seq = parsed.sequence ?? '';
  const name = parsed.name ?? '';

  // Ctrl 组合键：sequence 是控制字节（ctrl+c 为 \x03），name 是
  // 字母。浏览器报告 e.key === 'c' 且 e.ctrlKey === true。
  if (parsed.ctrl) return name;

  // 单个可打印字符（空格到 ~，以及 ASCII 以上的任何字符）：
  // 使用字面字符。浏览器报告 e.key === '3'，而非 'Digit3'。
  if (seq.length === 1) {
    const code = seq.charCodeAt(0);
    if (code >= 0x20 && code !== 0x7f) return seq;
  }

  // 特殊键（方向键、F 键、回车、tab、escape 等）：sequence 是
  // 转义序列（\x1b[B）或控制字节（\r、\t），因此使用
  // 解析后的名称。浏览器报告 e.key === 'ArrowDown'。
  return name || seq;
}
