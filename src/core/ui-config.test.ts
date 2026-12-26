// src/core/ui-config.test.ts
import { describe, expect, test } from 'bun:test';

import { appConfigSchema } from './config-schema';
import { defaultAppConfig } from './config-service';

describe('AppConfig ui 配置段', () => {
  test('默认配置缺 ui 时自动补空对象', () => {
    const parsed = appConfigSchema.parse(defaultAppConfig());
    expect(parsed.ui).toEqual({});
  });

  test('接受三个合法默认 UI 值', () => {
    for (const value of ['tui', 'gui', 'webui'] as const) {
      const parsed = appConfigSchema.parse({ ...defaultAppConfig(), ui: { default: value } });
      expect(parsed.ui?.default).toBe(value);
    }
  });

  test('拒绝非法默认 UI 值', () => {
    expect(() =>
      appConfigSchema.parse({ ...defaultAppConfig(), ui: { default: 'fourth' } }),
    ).toThrow();
  });
});
