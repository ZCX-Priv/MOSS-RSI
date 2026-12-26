// UI/TUI/src/terminal-utils/hyperlink.ts
import chalk from 'chalk';

import { colorize } from '../ink/colorize';
import { supportsHyperlinks } from '../ink/supports-hyperlinks';
import { getActiveTheme } from '../theme';
import { sanitizeHyperlinkUrl } from './hyperlink-url';

// OSC 8 超链接转义序列
// Format: \e]8;;URL\e\\TEXT\e]8;;\e\\
// 使用 \x07 (BEL) 作为终止符，它得到更广泛支持
/** OSC 8 超链接起始序列：`ESC ] 8 ; ;`，后跟 URL。 */
const OSC8_START = '\x1b]8;;';
/** OSC 8 超链接终止符：BEL（`\x07`），比 ST 变体支持更广。 */
const OSC8_END = '\x07';

type HyperlinkOptions = {
  supportsHyperlinks?: boolean;
  /**
   * 覆盖显示文本的默认链接样式。已经绘制了内容的
   * 调用方（代码片段保留其权限颜色）在此传入恒等函数，
   * 使 OSC 8 包裹不会重新着色。
   */
  style?: (text: string) => string;
};

/**
 * 默认链接样式：活动调色板的 `accent`。它曾经是固定的 ANSI 蓝色，
 * 即 transcript 中唯一没有主题能触及的颜色。未解析的 accent（空或畸形）
 * 仍回退到蓝色，使链接永不渲染为纯文本。
 *
 * 换行对该颜色不是问题：`wrap-ansi` 在每个延续行重新发出活动 SGR
 * 并重新配对 OSC 8 运行，因此真彩色标签跨断行保持其 accent。
 */
function defaultLinkStyle(text: string): string {
  const accent = getActiveTheme().accent;
  const painted = accent === '' ? text : colorize(text, accent, 'foreground');
  return painted === text ? chalk.blue(text) : painted;
}

// 显示文本保留空格（在链接标签中合法）但丢弃每个
// 转义序列和残留控制字符：OSC 8 序列
// 夹带进 `content` 会原样在纯文本包装中存活，
// 在 tokenize 后劫持 cell.hyperlink，并在
// 合法 URL。剥离完整的 ANSI 序列（而不只是 ESC 字节）
// 在调用方传入已绘制的……时也保持显示干净
// 字符串——否则 SGR 参数文本会在屏幕上显示为
// 字面 `[38;2;…m` 垃圾。
const DISPLAY_TEXT_CONTROL_CHARS =
  /[\u001b\u009b][[\]()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><~]|\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[\x00-\x1f\x7f-\x9f]/g;

/**
 * 使用 OSC 8 转义序列创建可点击的超链接。
 * 终端不支持超链接时回退为纯文本。
 *
 * @param url - 要链接到的 URL
 * @param content - 可选的、作为链接文本显示的内容（仅在支持超链接时使用）。
 *                  若提供且支持超链接，此文本将显示为可点击链接。
 *                  若不支持超链接，则忽略 content，只显示 URL。
 * @param options - 用于测试的可选覆盖项（supportsHyperlinks、style）
 * @returns 经 OSC 8 包装的链接文本（默认强调色）；终端不支持超链接时为纯 URL。
 */
export function createHyperlink(url: string, content?: string, options?: HyperlinkOptions): string {
  const hasSupport = options?.supportsHyperlinks ?? supportsHyperlinks();
  const safeUrl = sanitizeHyperlinkUrl(url);
  // 预先清理，使两个降级路径也输出干净的文本：非 TTY
  // 和日志目标绕过单元格层的转义剥离，因此原始的
  // 含控制字符的 url/content 会在那里逃逸。
  const safeContent = content?.replace(DISPLAY_TEXT_CONTROL_CHARS, '');
  if (!hasSupport || safeUrl === null) {
    // 降级为纯显示文本——对于被拒绝的 scheme，那正是
    // 仅内容（绝不使用原始 url：`javascript:...` 不得
    // 也无法到达屏幕），对于受支持的终端它是
    // 去除控制字符的 url（safeUrl）。
    return safeUrl === null ? (safeContent ?? '') : safeUrl;
  }

  // 当前主题的强调色（见 defaultLinkStyle），在此应用以便
  // 换行处理接收到的是已带样式、已用 OSC 8 包裹的标签。
  const displayText = safeContent ?? safeUrl;
  const style = options?.style ?? defaultLinkStyle;
  const coloredText = style(displayText);
  return `${OSC8_START}${safeUrl}${OSC8_END}${coloredText}${OSC8_START}${OSC8_END}`;
}
