// src/modules/llm/cache-barrier.test.ts
import { describe, expect, test } from 'bun:test';

import { buildCacheKey, CacheBarrier, type CacheBarrierConfig } from './cache-barrier';
import type { UnifiedRequest } from './types';

const cfg: CacheBarrierConfig = {
  enabled: true,
  timeoutMs: 100,
  warmedTtlMs: 1000,
  settleMs: 0,
};

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

describe('CacheBarrier', () => {
  test('同 key 后续请求等待首请求 release', async () => {
    const barrier = new CacheBarrier();
    const release = await barrier.acquire('k', cfg);
    let resolved = false;
    const waiting = barrier.acquire('k', cfg).then(() => {
      resolved = true;
    });

    await sleep(10);
    expect(resolved).toBe(false);

    release();
    await waiting;
    expect(resolved).toBe(true);
  });

  test('不同 key 不互相等待', async () => {
    const barrier = new CacheBarrier();
    await barrier.acquire('a', cfg);
    const start = Date.now();
    await barrier.acquire('b', cfg);
    expect(Date.now() - start).toBeLessThan(50);
  });

  test('超时后继续发送，不永久阻塞', async () => {
    const barrier = new CacheBarrier();
    await barrier.acquire('k', cfg);
    const start = Date.now();
    await barrier.acquire('k', { ...cfg, timeoutMs: 20 });
    expect(Date.now() - start).toBeGreaterThanOrEqual(15);
  });

  test('等待期间 abort 立即退出', async () => {
    const barrier = new CacheBarrier();
    await barrier.acquire('k', cfg);
    const controller = new AbortController();
    const waiting = barrier.acquire('k', cfg, controller.signal);
    setTimeout(() => controller.abort(), 5);
    await expect(waiting).rejects.toThrow('Request aborted');
  });

  test('release 幂等，多次调用不重复唤醒/不抛错', async () => {
    const barrier = new CacheBarrier();
    const release = await barrier.acquire('k', cfg);
    release();
    release();
    await sleep(5);
    const start = Date.now();
    await barrier.acquire('k', cfg);
    expect(Date.now() - start).toBeLessThan(50);
  });

  test('buildCacheKey：system/tools/thinking 变化会产生不同 key', () => {
    const base: UnifiedRequest = {
      model: 'm',
      stream: true,
      messages: [
        { role: 'system', content: 'sys' },
        { role: 'user', content: 'hi' },
      ],
      tools: [
        {
          type: 'function',
          function: { name: 'read', description: 'read', parameters: { type: 'object' } },
        },
      ],
    };
    const same = { ...base, messages: [...base.messages] };
    expect(buildCacheKey(base, 'm', 'e')).toBe(buildCacheKey(same, 'm', 'e'));

    const toolsChanged = {
      ...base,
      tools: [
        {
          type: 'function' as const,
          function: { name: 'write', description: 'write', parameters: {} },
        },
      ],
    };
    expect(buildCacheKey(base, 'm', 'e')).not.toBe(buildCacheKey(toolsChanged, 'm', 'e'));

    const systemChanged = {
      ...base,
      messages: [{ role: 'system' as const, content: 'other' }, base.messages[1]],
    };
    expect(buildCacheKey(base, 'm', 'e')).not.toBe(buildCacheKey(systemChanged, 'm', 'e'));
  });
});
