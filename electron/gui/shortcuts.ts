// electron/gui/shortcuts.ts
// GUI 快捷键匹配（纯函数，供主进程 before-input-event 与单测使用）。
// 编辑类快捷键（撤销/恢复/剪切/复制/粘贴）不拦截，交给 Chromium 默认行为。

import type { GuiAction } from './gui-actions';

interface GuiShortcutInput {
  type?: string;
  key?: string;
  code?: string;
  control?: boolean;
  meta?: boolean;
  shift?: boolean;
  alt?: boolean;
  isAutoRepeat?: boolean;
}

export function matchGuiShortcut(
  input: GuiShortcutInput,
  platform: NodeJS.Platform = process.platform,
): GuiAction | null {
  if (input.type !== 'keyDown' || input.isAutoRepeat === true) return null;

  const isMac = platform === 'darwin';
  const mod = isMac ? input.meta === true : input.control === true;
  const shift = input.shift === true;
  const alt = input.alt === true;
  const code = input.code ?? '';

  if (code === 'F11' && !mod && !shift && !alt) return 'view-fullscreen';

  if (!mod) return null;

  // macOS 的切换开发人员工具使用 Cmd+Option+I；其余平台使用 Ctrl+Shift+I
  if (isMac) {
    if (code === 'KeyI' && alt && !shift) return 'toggle-devtools';
  } else if (code === 'KeyI' && shift && !alt) {
    return 'toggle-devtools';
  }

  if (alt) return null;

  if (code === 'KeyN') return shift ? 'new-window' : 'new-task';
  if (code === 'KeyO' && !shift) return 'open-folder';
  if (code === 'Comma' && !shift) return 'settings';
  if (code === 'KeyW' && !shift) return 'close-window';
  if (code === 'KeyQ' && !shift) return 'quit';
  if (code === 'Equal' || code === 'NumpadAdd') return 'view-zoom-in';
  if ((code === 'Minus' || code === 'NumpadSubtract') && !shift) return 'view-zoom-out';
  if ((code === 'Digit0' || code === 'Numpad0') && !shift) return 'view-zoom-reset';

  return null;
}
