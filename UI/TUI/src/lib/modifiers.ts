// UI/TUI/src/lib/modifiers.ts
/**
 * 跨平台修饰键辅助函数。Windows/Linux 的肌肉记忆使用
 * Ctrl+<key>；在 macOS 上同一动作映射到 Cmd+<key>。终端将
 * Cmd 传递为 `super` 标志（kitty CSI-u / xterm modifyOtherKeys）；Ctrl 在各平台
 * 都继续可用，因此 `isMod`
 * 在 mac 上接受二者，在其他平台保持仅 Ctrl。
 */

export const isMac = process.platform === 'darwin';

/** 当按键事件携带平台的“primary”修饰键时为 true。 */
export function isMod(key: { ctrl?: boolean; super?: boolean }): boolean {
  return !!key.ctrl || (isMac && !!key.super);
}

/**
 * 快捷键标签的显示前缀：各处均为 "ctrl+"，例如
 * `${modLabel}o`。Cmd 只是 macOS 的匹配别名（参见 isMod）；大多数
 * 终端从不发送它，因此 ⌘ 提示会是无效的（#640）。
 */
export const modLabel = 'ctrl+';

/**
 * 模态确认守卫。自 #110 起输入管线可传递带修饰键的 Enter：Option+Enter
 * 以 meta+return（ESC CR）到达，在扩展键终端（kitty CSI-u / modifyOtherKeys）上
 * Shift/Ctrl+Enter 以 return+修饰键到达。决策对话框中的裸 `key.return`
 * 会让这些按键意外提交——在用户只想要换行时批准权限升级或确认不可逆的会话删除。
 * 只有无修饰键的 Enter 才能提交模态。
 */
export function isPlainReturn(key: {
  return?: boolean;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
  super?: boolean;
}): boolean {
  return !!key.return && !key.ctrl && !key.meta && !key.shift && !key.super;
}

/**
 * 跨已解析按键事件和 Windows ConPTY 原始 CR/LF 回退的模态 Enter 识别。
 * PromptInput 已处理这两种形式；共享的模态选择器
 * 必须同样处理，否则其 UI 可能渲染出来但 Enter 看起来毫无反应。
 */
export function isPlainReturnInput(
  input: string,
  key: Parameters<typeof isPlainReturn>[0] & { isPasted?: boolean },
): boolean {
  // 括号粘贴可能送来一整块全是换行符的内容——那是
  // 粘贴内容，而非 Enter 按键，且绝不能确认模态框。
  // 首先检查：粘贴块甚至可能携带回车标志。
  if (key.isPasted === true) return false;
  if (isPlainReturn(key)) return true;
  return /^[\r\n]+$/u.test(input) && !key.ctrl && !key.meta && !key.shift && !key.super;
}
