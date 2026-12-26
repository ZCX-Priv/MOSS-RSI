// UI/TUI/src/lib/shell-quote.ts
/**
 * cmd.exe 元字符转义，摘自 cross-spawn@7
 * （lib/util/escape.js，MIT * Andr* Cruz et al.）——生态标准方案，
 * 用于“通过 cmd.exe 运行 .cmd/.bat 而不让 shell 破坏包含空格、引号或
 * 元字符的路径”。参见
 * http://www.robvanderwoude.com/escapechars.php 和 https://qntm.org/cmd。
 *
 * 反斜杠/引号模式使用 cross-spawn 的 CVE-2024-21538 之后形式
 * （前瞻 + 反向引用而非贪婪星号），使病态的反斜杠序列不会让正则引擎卡死。
 */
const CMD_META_CHARS = /([()\][%!^"`<>&|;, *?])/g;

/** 为 cmd.exe 命令行转义命令路径：用脱字符转义元字符。 */
export function cmdEscapeCommand(command: string): string {
  return command.replace(CMD_META_CHARS, '^$1');
}

/**
 * 为 cmd.exe 命令行转义一个参数。引号前的反斜杠（或
 * 末尾，我们自己的结束引号会落在那里）会加倍，引号
 * 则用反斜杠转义，使目标的 argv 解析将它们保留为字面量；整个
 * 参数随后会被引号包裹，每个 cmd 元字符都用脱字符转义——
 * 当命令是 node_modules/.bin shim 时要转义两次（它们会重新调用 node
 * 并第二次解析该行）。
 */
export function cmdEscapeArgument(arg: string, doubleEscapeMetaChars = false): string {
  let out = `${arg}`;
  out = out.replace(/(?=(\\+?)?)\1"/g, '$1$1\\"');
  out = out.replace(/(?=(\\+?)?)\1$/, '$1$1');
  out = `"${out}"`;
  out = out.replace(CMD_META_CHARS, '^$1');
  if (doubleEscapeMetaChars) {
    out = out.replace(CMD_META_CHARS, '^$1');
  }
  return out;
}
