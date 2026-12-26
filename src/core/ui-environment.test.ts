// src/core/ui-environment.test.ts
import { describe, expect, test } from 'bun:test';

import {
  detectHostUiCapabilities,
  parseUiCommandToken,
  resolveEffectiveDefault,
  resolveSupportedUis,
  routeUiIntent,
  UI_UNSUPPORTED_ERROR,
  type UiCapabilities,
} from './ui-environment';

describe('ui-environment 能力矩阵', () => {
  test('resolveSupportedUis 四种组合', () => {
    expect(resolveSupportedUis(true, true)).toEqual(['tui', 'gui', 'webui']);
    expect(resolveSupportedUis(true, false)).toEqual(['tui', 'webui']);
    expect(resolveSupportedUis(false, true)).toEqual(['gui', 'webui']);
    expect(resolveSupportedUis(false, false)).toEqual([]);
  });

  test('detectHostUiCapabilities 按宿主机探针判定', () => {
    const cliOnly = detectHostUiCapabilities({
      platform: 'win32',
      env: {},
      hasShell: () => true,
      hasGraphicalSession: () => false,
      hasGuiRuntime: () => false,
    });
    expect(cliOnly).toEqual({ cli: true, gui: false, supported: ['tui', 'webui'] });

    const guiOnly = detectHostUiCapabilities({
      platform: 'win32',
      env: {},
      hasShell: () => false,
      hasGraphicalSession: () => true,
      hasGuiRuntime: () => true,
    });
    expect(guiOnly).toEqual({ cli: false, gui: true, supported: ['gui', 'webui'] });

    const both = detectHostUiCapabilities({
      platform: 'win32',
      env: {},
      hasShell: () => true,
      hasGraphicalSession: () => true,
      hasGuiRuntime: () => true,
    });
    expect(both).toEqual({ cli: true, gui: true, supported: ['tui', 'gui', 'webui'] });

    const none = detectHostUiCapabilities({
      platform: 'other',
      env: {},
      hasShell: () => false,
      hasGraphicalSession: () => false,
      hasGuiRuntime: () => false,
    });
    expect(none).toEqual({ cli: false, gui: false, supported: [] });
  });

  test('Linux 无 DISPLAY 时 GUI 为 false', () => {
    const caps = detectHostUiCapabilities({
      platform: 'linux',
      env: { SHELL: '/bin/bash' },
      hasShell: () => true,
      hasGuiRuntime: () => true,
    });
    expect(caps.gui).toBe(false);
    expect(caps.supported).toEqual(['tui', 'webui']);
  });
});

describe('ui-environment 命令与默认值', () => {
  test('parseUiCommandToken 仅识别三个空格子命令字面量', () => {
    expect(parseUiCommandToken('tui')).toBe('tui');
    expect(parseUiCommandToken('gui')).toBe('gui');
    expect(parseUiCommandToken('webui')).toBe('webui');
    expect(parseUiCommandToken('moss:tui')).toBeNull();
    expect(parseUiCommandToken('moss:gui')).toBeNull();
    expect(parseUiCommandToken('moss:webui')).toBeNull();
    expect(parseUiCommandToken('moss tui')).toBeNull();
    expect(parseUiCommandToken('app')).toBeNull();
    expect(parseUiCommandToken('xmoss:tui')).toBeNull();
  });

  test('resolveEffectiveDefault 已保存支持则用，否则按 GUI > TUI > WebUI 回退', () => {
    expect(resolveEffectiveDefault('webui', ['tui', 'gui', 'webui'])).toBe('webui');
    expect(resolveEffectiveDefault('gui', ['tui', 'webui'])).toBe('tui');
    expect(resolveEffectiveDefault('tui', ['gui', 'webui'])).toBe('gui');
    expect(resolveEffectiveDefault('gui', ['webui'])).toBe('webui');
    expect(resolveEffectiveDefault(undefined, ['tui', 'webui'])).toBe('tui');
    expect(resolveEffectiveDefault(undefined, [])).toBeNull();
  });

  test('routeUiIntent 显式不支持输出唯一字面量且不回退', () => {
    const caps: UiCapabilities = { cli: true, gui: false, supported: ['tui', 'webui'] };
    const result = routeUiIntent({ explicit: 'gui', saved: 'tui', capabilities: caps });
    expect(result).toEqual({ kind: 'unsupported', ui: 'gui', error: UI_UNSUPPORTED_ERROR });
    if (result.kind === 'unsupported') {
      expect(result.error).toBe('错误：当前环境不支持该类型的UI');
    }
  });

  test('routeUiIntent 显式支持时优先于默认值', () => {
    const caps: UiCapabilities = { cli: true, gui: true, supported: ['tui', 'gui', 'webui'] };
    expect(routeUiIntent({ explicit: 'webui', saved: 'gui', capabilities: caps })).toEqual({
      kind: 'run',
      ui: 'webui',
    });
    expect(routeUiIntent({ saved: 'gui', capabilities: caps })).toEqual({ kind: 'run', ui: 'gui' });
  });

  test('routeUiIntent 无任何环境时返回 no-environment', () => {
    const caps: UiCapabilities = { cli: false, gui: false, supported: [] };
    const result = routeUiIntent({ saved: 'gui', capabilities: caps });
    expect(result.kind).toBe('no-environment');
  });
});
