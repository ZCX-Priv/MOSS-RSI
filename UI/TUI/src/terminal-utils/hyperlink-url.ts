// UI/TUI/src/terminal-utils/hyperlink-url.ts
/** 链接构建与原始 OSC 8 渲染都接受的 scheme。 */
const HYPERLINK_SCHEMES = new Set(['http:', 'https:', 'moss-file:', 'file:', 'mailto:']);

// 保留构造函数现有的规范化：移除控制字节
// 在检查 scheme 之前，然后编码空格而不改变路径目标。
const URL_CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f]/g;

/** 规范化渲染后的超链接目标，或拒绝不支持的协议。
 * 纯策略模块：单元格渲染器不得导入主题/样式状态。 */
export function sanitizeHyperlinkUrl(raw: string): string | null {
  const stripped = raw.replace(URL_CONTROL_CHARS, '');
  const scheme = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(stripped);
  if (scheme === null) return null;
  if (!HYPERLINK_SCHEMES.has(`${scheme[1].toLowerCase()}:`)) return null;
  return stripped.replaceAll(' ', '%20');
}
