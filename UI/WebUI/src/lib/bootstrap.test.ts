// UI/WebUI/src/lib/bootstrap.test.ts
import { describe, expect, test } from 'bun:test';

import type { BootstrapResponse } from '../types/api';
import { createBootstrapLoader } from './bootstrap';

function makePayload(): BootstrapResponse {
  return {
    ok: true,
    generatedAt: 1,
    failures: {},
  };
}

describe('createBootstrapLoader', () => {
  test('并发调用共享同一请求，成功后缓存', async () => {
    let calls = 0;
    const loader = createBootstrapLoader(async () => {
      calls += 1;
      return makePayload();
    });
    const [a, b] = await Promise.all([loader.loadSnapshot(), loader.loadSnapshot()]);
    expect(calls).toBe(1);
    expect(a?.payload.ok).toBe(true);
    expect(b?.payload.generatedAt).toBe(1);
    const c = await loader.loadSnapshot();
    expect(calls).toBe(1);
    expect(c?.requestedAt).toBeGreaterThan(0);
  });

  test('失败返回 null 并清空 in-flight，允许后续重试', async () => {
    let calls = 0;
    const loader = createBootstrapLoader(
      async () => {
        calls += 1;
        if (calls === 1) throw new Error('fatal');
        return makePayload();
      },
      { attempts: 1, baseDelayMs: 1 },
    );
    expect(await loader.loadSnapshot()).toBeNull();
    expect(loader.getSnapshot()).toBeNull();
    const second = await loader.loadSnapshot();
    expect(calls).toBe(2);
    expect(second?.payload.ok).toBe(true);
  });

  test('reset 清空缓存', async () => {
    const loader = createBootstrapLoader(async () => makePayload());
    await loader.loadSnapshot();
    expect(loader.getSnapshot()).not.toBeNull();
    loader.reset();
    expect(loader.getSnapshot()).toBeNull();
  });
});
