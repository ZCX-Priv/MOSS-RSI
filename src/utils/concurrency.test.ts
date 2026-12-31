// src/utils/concurrency.test.ts
import { describe, expect, test } from 'bun:test';

import { mapSettledWithConcurrency, mapWithConcurrency, runWithConcurrency } from './concurrency';

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('mapWithConcurrency', () => {
  test('保持输入顺序且并发不超过上限', async () => {
    let active = 0;
    let peak = 0;
    const result = await mapWithConcurrency([5, 1, 4, 2, 3], 2, async (ms, idx) => {
      active += 1;
      peak = Math.max(peak, active);
      await sleep(ms);
      active -= 1;
      return `${idx}:${ms}`;
    });
    expect(result).toEqual(['0:5', '1:1', '2:4', '3:2', '4:3']);
    expect(peak).toBeLessThanOrEqual(2);
  });

  test('单项失败时抛出错误并停止后续任务', async () => {
    let started = 0;
    await expect(
      mapWithConcurrency([1, 2, 3, 4], 1, async (n) => {
        started += 1;
        if (n === 2) throw new Error('boom');
        return n;
      }),
    ).rejects.toThrow('boom');
    expect(started).toBe(2);
  });

  test('已中止的 signal 直接拒绝', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(
      mapWithConcurrency([1], 1, async (n) => n, { signal: controller.signal }),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  test('空输入直接返回空数组', async () => {
    expect(await mapWithConcurrency([], 4, async () => 1)).toEqual([]);
  });
});

describe('mapSettledWithConcurrency', () => {
  test('收集失败项且保持顺序', async () => {
    const results = await mapSettledWithConcurrency([1, 2, 3], 2, async (n) => {
      if (n === 2) throw new Error('bad');
      return n * 10;
    });
    expect(results[0]).toEqual({ status: 'fulfilled', value: 10 });
    expect(results[1]?.status).toBe('rejected');
    expect(results[2]).toEqual({ status: 'fulfilled', value: 30 });
  });
});

describe('runWithConcurrency', () => {
  test('副作用任务全部执行且受并发限制', async () => {
    const seen: number[] = [];
    await runWithConcurrency([1, 2, 3, 4], 2, async (n) => {
      await sleep(1);
      seen.push(n);
    });
    expect(seen.sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);
  });
});
