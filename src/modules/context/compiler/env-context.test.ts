// src/modules/context/compiler/env-context.test.ts
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import { detectEnvironment } from '../../../core/env';
import type { Environment } from '../../../core/types';
import type { LocationConfig } from '../types';
import { formatNowLine } from './env-context';
import {
  ensureLocationProbed,
  getLocationResult,
  resetLocationCacheForTests,
  utcOffsetText,
} from './location';

const cfg: LocationConfig = {
  enabled: true,
  endpoints: ['https://location.invalid/json'],
  timeoutMs: 50,
  cacheTtlHours: 24,
};

function makeEnv(): { env: Environment; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), 'moss-location-'));
  return {
    env: {
      ...detectEnvironment(),
      dataDir: dir,
      configDir: join(dir, 'config'),
      logsDir: join(dir, 'logs'),
      pidFile: join(dir, 'moss.pid'),
    },
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  };
}

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  resetLocationCacheForTests();
});

describe('utcOffsetText', () => {
  test('正偏移 / 负偏移 / 半小时时区', () => {
    expect(utcOffsetText({ getTimezoneOffset: () => -480 } as unknown as Date)).toBe('UTC+08:00');
    expect(utcOffsetText({ getTimezoneOffset: () => 300 } as unknown as Date)).toBe('UTC-05:00');
    expect(utcOffsetText({ getTimezoneOffset: () => -330 } as unknown as Date)).toBe('UTC+05:30');
  });
});

describe('formatNowLine', () => {
  test('时间行包含时区、UTC 偏移和位置回退', () => {
    resetLocationCacheForTests();
    const line = formatNowLine(new Date(2026, 10, 29, 13, 0, 0));
    expect(line).toContain('当前时间: 2026-11-29 13:00:00');
    expect(line).toMatch(/UTC[+-]\d{2}:\d{2}/);
    expect(line).toContain('· 位置: 时区');
    expect(line).toContain('IP 定位不可用');
  });
});

describe('ensureLocationProbed', () => {
  test('IP 成功：解析国家/地区/城市并缓存', async () => {
    const { env, cleanup } = makeEnv();
    try {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ country_name: '中国', region: '上海', city: '上海' }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })) as unknown as typeof fetch;

      await ensureLocationProbed(env, cfg);
      const result = getLocationResult(cfg);
      expect(result?.source).toBe('ip');
      expect(result?.text).toBe('中国·上海');
    } finally {
      cleanup();
    }
  });

  test('请求失败：回退时区且不抛错', async () => {
    const { env, cleanup } = makeEnv();
    try {
      globalThis.fetch = (async () => {
        throw new Error('network down');
      }) as unknown as typeof fetch;

      await ensureLocationProbed(env, cfg);
      const result = getLocationResult(cfg);
      expect(result?.source).toBe('timezone');
      expect(result?.text).toContain('时区');
    } finally {
      cleanup();
    }
  });

  test('请求超时/中断：快速回退，不长时间阻塞', async () => {
    const { env, cleanup } = makeEnv();
    try {
      globalThis.fetch = (async () => {
        await new Promise((r) => setTimeout(r, 20));
        throw new DOMException('Aborted', 'AbortError');
      }) as unknown as typeof fetch;

      const start = Date.now();
      await ensureLocationProbed(env, { ...cfg, timeoutMs: 40 });
      expect(Date.now() - start).toBeLessThan(1000);
      expect(getLocationResult(cfg)?.source).toBe('timezone');
    } finally {
      cleanup();
    }
  });

  test('关闭配置：不发请求、不写入结果', async () => {
    const { env, cleanup } = makeEnv();
    try {
      let called = 0;
      globalThis.fetch = (async () => {
        called += 1;
        return new Response('{}', { status: 200 });
      }) as unknown as typeof fetch;

      await ensureLocationProbed(env, { ...cfg, enabled: false });
      expect(called).toBe(0);
      expect(getLocationResult(cfg)).toBeNull();
    } finally {
      cleanup();
    }
  });
});
