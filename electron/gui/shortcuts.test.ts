// electron/gui/shortcuts.test.ts
import { describe, expect, test } from 'bun:test';

import { matchGuiShortcut } from './shortcuts';

describe('gui shortcuts 快捷键匹配', () => {
  test('Windows/Linux 使用 Ctrl 作为 Mod', () => {
    expect(matchGuiShortcut({ type: 'keyDown', code: 'KeyN', control: true }, 'win32')).toBe(
      'new-task',
    );
    expect(
      matchGuiShortcut({ type: 'keyDown', code: 'KeyN', control: true, shift: true }, 'win32'),
    ).toBe('new-window');
    expect(matchGuiShortcut({ type: 'keyDown', code: 'KeyO', control: true }, 'linux')).toBe(
      'open-folder',
    );
    expect(matchGuiShortcut({ type: 'keyDown', code: 'Comma', control: true }, 'win32')).toBe(
      'settings',
    );
    expect(matchGuiShortcut({ type: 'keyDown', code: 'KeyW', control: true }, 'win32')).toBe(
      'close-window',
    );
    expect(matchGuiShortcut({ type: 'keyDown', code: 'KeyQ', control: true }, 'win32')).toBe(
      'quit',
    );
  });

  test('查看类快捷键', () => {
    expect(matchGuiShortcut({ type: 'keyDown', code: 'F11' }, 'win32')).toBe('view-fullscreen');
    expect(matchGuiShortcut({ type: 'keyDown', code: 'Equal', control: true }, 'win32')).toBe(
      'view-zoom-in',
    );
    expect(matchGuiShortcut({ type: 'keyDown', code: 'Minus', control: true }, 'win32')).toBe(
      'view-zoom-out',
    );
    expect(matchGuiShortcut({ type: 'keyDown', code: 'Digit0', control: true }, 'win32')).toBe(
      'view-zoom-reset',
    );
    expect(matchGuiShortcut({ type: 'keyDown', code: 'Numpad0', control: true }, 'win32')).toBe(
      'view-zoom-reset',
    );
    expect(
      matchGuiShortcut({ type: 'keyDown', code: 'KeyI', control: true, shift: true }, 'win32'),
    ).toBe('toggle-devtools');
  });

  test('macOS 使用 Command 作为 Mod', () => {
    expect(matchGuiShortcut({ type: 'keyDown', code: 'KeyN', meta: true }, 'darwin')).toBe(
      'new-task',
    );
    expect(
      matchGuiShortcut({ type: 'keyDown', code: 'KeyI', meta: true, alt: true }, 'darwin'),
    ).toBe('toggle-devtools');
    // Windows 的 Ctrl+I（无 Shift）不触发开发人员工具
    expect(matchGuiShortcut({ type: 'keyDown', code: 'KeyI', control: true }, 'win32')).toBeNull();
  });

  test('编辑类快捷键不拦截、keyUp/自动重复返回 null', () => {
    expect(matchGuiShortcut({ type: 'keyDown', code: 'KeyZ', control: true }, 'win32')).toBeNull();
    expect(matchGuiShortcut({ type: 'keyDown', code: 'KeyC', control: true }, 'win32')).toBeNull();
    expect(matchGuiShortcut({ type: 'keyUp', code: 'KeyN', control: true }, 'win32')).toBeNull();
    expect(
      matchGuiShortcut(
        { type: 'keyDown', code: 'KeyN', control: true, isAutoRepeat: true },
        'win32',
      ),
    ).toBeNull();
  });
});
