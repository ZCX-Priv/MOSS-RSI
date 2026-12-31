// src/utils/worker-pool.test.ts
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import { WorkerPool } from './worker-pool';

const dirs: string[] = [];

function makeWorkerScript(): string {
  const dir = mkdtempSync(join(tmpdir(), 'moss-worker-pool-'));
  dirs.push(dir);
  const file = join(dir, 'worker.mjs');
  writeFileSync(
    file,
    `import { parentPort } from 'node:worker_threads';
parentPort.on('message', ({ id, payload }) => {
  const { value, delayMs, fail } = payload;
  setTimeout(() => {
    if (fail) parentPort.postMessage({ id, ok: false, error: 'expected-fail' });
    else parentPort.postMessage({ id, ok: true, result: value * 2 });
  }, delayMs ?? 0);
});
`,
    'utf8',
  );
  return file;
}

afterEach(() => {
  for (const dir of dirs.splice(0, dirs.length)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

describe('WorkerPool', () => {
  test('按上限并发执行并返回结果', async () => {
    const pool = new WorkerPool(makeWorkerScript(), { maxWorkers: 2, idleMs: 1000 });
    try {
      const results = await Promise.all([
        pool.run<{ value: number; delayMs: number }, number>({ value: 1, delayMs: 20 }),
        pool.run<{ value: number; delayMs: number }, number>({ value: 2, delayMs: 10 }),
        pool.run<{ value: number; delayMs: number }, number>({ value: 3, delayMs: 5 }),
      ]);
      expect(results).toEqual([2, 4, 6]);
      expect(pool.stats().workers).toBeLessThanOrEqual(2);
    } finally {
      await pool.destroy();
    }
  });

  test('worker 返回错误时拒绝对应任务，后续任务仍可用', async () => {
    const pool = new WorkerPool(makeWorkerScript(), { maxWorkers: 1, idleMs: 1000 });
    try {
      await expect(
        pool.run<{ value: number; fail: boolean }, number>({ value: 1, fail: true }),
      ).rejects.toThrow('expected-fail');
      await expect(
        pool.run<{ value: number; fail: boolean }, number>({ value: 4, fail: false }),
      ).resolves.toBe(8);
    } finally {
      await pool.destroy();
    }
  });

  test('任务超时拒绝并回收 worker', async () => {
    const pool = new WorkerPool(makeWorkerScript(), {
      maxWorkers: 1,
      idleMs: 1000,
      taskTimeoutMs: 150,
    });
    try {
      await expect(
        pool.run<{ value: number; delayMs: number }, number>({ value: 1, delayMs: 500 }),
      ).rejects.toThrow('timeout');
      await expect(
        pool.run<{ value: number; delayMs: number }, number>({ value: 5, delayMs: 1 }),
      ).resolves.toBe(10);
    } finally {
      await pool.destroy();
    }
  });

  test('destroy 后拒绝新任务', async () => {
    const pool = new WorkerPool(makeWorkerScript(), { maxWorkers: 1 });
    await pool.destroy();
    await expect(pool.run({ value: 1 }, {})).rejects.toThrow('destroyed');
  });
});
