// UI/GUI/src/titlebar/shortcuts.ts
// 顶栏菜单快捷键标签解析（键帽渲染用）。

/** 把 'Ctrl+Shift+N' 拆成键帽 token；macOS 显示时替换修饰键为符号。 */
export function parseShortcutLabel(label: string, isMac: boolean): string[] {
  return label
    .split('+')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((token) => {
      if (!isMac) return token;
      if (token === 'Ctrl' || token === 'Control') return '⌘';
      if (token === 'Shift') return '⇧';
      if (token === 'Alt') return '⌥';
      return token;
    });
}
