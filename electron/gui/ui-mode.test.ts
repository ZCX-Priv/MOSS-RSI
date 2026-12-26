// electron/gui/ui-mode.test.ts
import { describe, expect, test } from 'bun:test';

import { UI_UNSUPPORTED_ERROR, type UiCapabilities } from '../../src/core/ui-environment';
import { parseGuiLaunchIntent, routeGuiLaunch } from './ui-mode';

describe('ui-mode 启动意图', () => {
  test('解析内部 --ui 参数；缺失或非法视为图标入口', () => {
    expect(parseGuiLaunchIntent(['electron', 'main.cjs', '--ui=gui'])).toEqual({
      source: 'explicit',
      ui: 'gui',
    });
    expect(parseGuiLaunchIntent(['electron', 'main.cjs', '--ui=webui'])).toEqual({
      source: 'explicit',
      ui: 'webui',
    });
    expect(parseGuiLaunchIntent(['electron', 'main.cjs'])).toEqual({ source: 'icon' });
    expect(parseGuiLaunchIntent(['electron', 'main.cjs', '--open'])).toEqual({ source: 'icon' });
    expect(parseGuiLaunchIntent(['electron', 'main.cjs', '--ui=unknown'])).toEqual({
      source: 'icon',
    });
  });

  test('图标入口按默认值与回退优先级路由', () => {
    const caps: UiCapabilities = { cli: true, gui: false, supported: ['tui', 'webui'] };
    expect(routeGuiLaunch({ source: 'icon' }, 'gui', caps)).toEqual({ kind: 'run', ui: 'tui' });
    expect(routeGuiLaunch({ source: 'icon' }, undefined, caps)).toEqual({
      kind: 'run',
      ui: 'tui',
    });
  });

  test('显式不支持目标只返回锁定错误字面量', () => {
    const caps: UiCapabilities = { cli: true, gui: false, supported: ['tui', 'webui'] };
    expect(routeGuiLaunch({ source: 'explicit', ui: 'gui' }, 'tui', caps)).toEqual({
      kind: 'unsupported',
      ui: 'gui',
      error: UI_UNSUPPORTED_ERROR,
    });
  });
});
