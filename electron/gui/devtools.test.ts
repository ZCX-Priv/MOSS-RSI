// electron/gui/devtools.test.ts
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import {
  DEVTOOLS_TITLES,
  devToolsLanguagePreference,
  devToolsTitle,
  prepareDevToolsPreferences,
  readDevToolsLanguagePreference,
  resolveEffectiveDockSide,
  toUtf16Hex,
} from './devtools';

describe('devtools 实际停靠方式判定（基于主窗口几何）', () => {
  test('主页面视口未被压缩时一律判定为独立窗口（忽略前端错乱提示）', () => {
    expect(resolveEffectiveDockSide(1281, 802, { iw: 1282, ih: 802 }, 'right')).toBe('undocked');
    expect(resolveEffectiveDockSide(1281, 802, { iw: 1282, ih: 802 }, 'left')).toBe('undocked');
    expect(resolveEffectiveDockSide(1281, 802, { iw: 1281, ih: 801 }, null)).toBe('undocked');
  });

  test('宽度变窄判定为左侧/右侧停靠', () => {
    expect(resolveEffectiveDockSide(1281, 802, { iw: 727, ih: 802 }, 'right')).toBe('right');
    expect(resolveEffectiveDockSide(1281, 802, { iw: 727, ih: 770 }, 'left')).toBe('left');
    // 提示缺失时：左侧停靠会使主页面高度同时变矮（顶部让出 32px），右侧不会
    expect(resolveEffectiveDockSide(1281, 802, { iw: 727, ih: 770 }, null)).toBe('left');
    expect(resolveEffectiveDockSide(1281, 802, { iw: 727, ih: 802 }, null)).toBe('right');
  });

  test('仅高度变矮判定为底部停靠', () => {
    expect(resolveEffectiveDockSide(1281, 802, { iw: 1282, ih: 502 }, 'bottom')).toBe('bottom');
    expect(resolveEffectiveDockSide(1281, 802, { iw: 1282, ih: 502 }, null)).toBe('bottom');
  });
});

describe('devtools 标题口径', () => {
  test('中文为「开发人员工具」，英文为「DevTools」', () => {
    expect(DEVTOOLS_TITLES.zh).toBe('开发人员工具');
    expect(DEVTOOLS_TITLES.en).toBe('DevTools');
    expect(devToolsTitle('zh')).toBe('开发人员工具');
    expect(devToolsTitle('en')).toBe('DevTools');
  });

  test('标题 UTF-16 码点十六进制（供 Win32 脚本匹配窗口标题）', () => {
    expect(toUtf16Hex('DevTools')).toBe('0044006500760054006f006f006c0073');
    expect(toUtf16Hex('开发人员工具')).toBe('5f0053d14eba54585de55177');
  });
});

describe('devtools 偏好预置与读取', () => {
  test('语言偏好序列化为带引号的 JSON 字符串', () => {
    expect(devToolsLanguagePreference('zh')).toBe('"zh"');
    expect(devToolsLanguagePreference('en')).toBe('"en-US"');
  });

  test('预置偏好保留 Preferences 其他字段，并写入语言/关闭语言横条/默认停靠状态', () => {
    const dir = mkdtempSync(join(tmpdir(), 'moss-devtools-test-'));
    try {
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'Preferences'),
        JSON.stringify({
          spellcheck: { dictionaries: ['en-US'] },
          electron: { devtools: { bounds: { width: 900 } } },
        }),
        'utf8',
      );
      prepareDevToolsPreferences(dir, 'zh');
      expect(readDevToolsLanguagePreference(dir)).toBe('"zh"');
      const parsed = JSON.parse(readFileSync(join(dir, 'Preferences'), 'utf8'));
      expect(parsed.spellcheck).toEqual({ dictionaries: ['en-US'] });
      expect(parsed.electron.devtools.bounds).toEqual({ width: 900 });
      expect(parsed.electron.devtools.preferences.language).toBe('"zh"');
      expect(parsed.electron.devtools.preferences['disable-locale-info-bar']).toBe('true');
      expect(parsed.electron.devtools.preferences['last-dock-state']).toBe('"undocked"');

      prepareDevToolsPreferences(dir, 'en');
      expect(readDevToolsLanguagePreference(dir)).toBe('"en-US"');
      const updated = JSON.parse(readFileSync(join(dir, 'Preferences'), 'utf8'));
      expect(updated.electron.devtools.preferences['disable-locale-info-bar']).toBe('true');
      expect(updated.electron.devtools.preferences['last-dock-state']).toBe('"undocked"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('Preferences 缺失时读取返回 null，预置会创建文件', () => {
    const dir = mkdtempSync(join(tmpdir(), 'moss-devtools-test-'));
    try {
      expect(readDevToolsLanguagePreference(dir)).toBeNull();
      prepareDevToolsPreferences(dir, 'zh');
      expect(readDevToolsLanguagePreference(dir)).toBe('"zh"');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
