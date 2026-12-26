// UI/TUI/src/ink/input-suppression.ts
/**
 * 终端交接时的输入抑制窗口（issue #123）：当 stdin 交给
 * 外部 TUI（全屏编辑器）再交回时，tty 可能
 * 送出并非用户按键的字节突发——编辑器的
 * rmcup/模式恢复回复、CPR/DECRPM 查询响应、鼠标事件
 * 片段，或原始模式关闭期间键入规范行缓冲区的按键。
 * 把它们当作输入解析具有破坏性：一个游离的 ESC 会被读作
 * 转义键（会清空非空的提示词），其余则变成
 * 文本垃圾。
 *
 * resumeStdin() 排空已缓冲的内容；本模块覆盖稍后
 * 到达的部分（终端回复是异步的）。use-input 在每个组件
 * 输入流经的唯一咽喉点检查该窗口，因此任何
 * 监听器（包括 Chat 的 ctrl+c/esc 处理）都看不到这阵突发。
 */

let suppressedUntil = 0;

/** 从现在起抑制所有已解析输入 `ms` 毫秒（单调延长）。 */
export function suppressInputFor(ms: number): void {
  const until = Date.now() + ms;
  if (until > suppressedUntil) suppressedUntil = until;
}

/** 当交接后抑制窗口打开时为 true。 */
export function isInputSuppressed(): boolean {
  return Date.now() < suppressedUntil;
}
