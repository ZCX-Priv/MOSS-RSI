// UI/TUI/src/lib/command-line.ts
/**
 * 将 shell 风格的命令行拆分为 argv，遵循单/双引号规则。
 * 由外部编辑器（`$VISUAL`/`$EDITOR`）与终端启动（`$TERMINAL`）路径共用，
 * 因此像 `code --wait`、`"C:\Program Files\
 * nvim.exe" -f` 或 `kitty -1` 这样的值会以相同方式拆分。
 */
export function splitCommandLine(commandLine: string): string[] {
  const args: string[] = [];
  let current = '';
  let quote: string | null = null;
  let hasToken = false;
  for (const ch of commandLine) {
    if (quote !== null) {
      if (ch === quote) quote = null;
      else current += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (current !== '' || hasToken) args.push(current);
      current = '';
      hasToken = false;
      continue;
    }
    current += ch;
  }
  if (current !== '' || hasToken) args.push(current);
  return args;
}
