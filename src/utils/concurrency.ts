// src/utils/concurrency.ts
// 有界并发工具：独立 IO/CPU 任务按上限并行执行，结果顺序与输入一致。
// 设计约束：
// - 不改变调用方语义：mapWithConcurrency 失败即抛（同 Promise.all）；mapSettledWithConcurrency 收集每项结果；
// - 支持 AbortSignal：已中止时不再启动新任务，正在执行的任务由调用方自行响应 signal；
// - 不无限展开 Promise.all，避免大量文件/分组同时打开句柄。

/** 默认 IO 并发（文件读/写/扫描） */
export const DEFAULT_IO_CONCURRENCY = 8;
/** 默认 stat 并发（轻量元数据探测） */
export const DEFAULT_STAT_CONCURRENCY = 32;

export interface ConcurrencyOptions {
  signal?: AbortSignal;
}

function normalizeLimit(limit: number): number {
  if (!Number.isFinite(limit)) return 1;
  return Math.max(1, Math.floor(limit));
}

function abortError(): Error {
  const err = new Error('Operation aborted');
  err.name = 'AbortError';
  return err;
}

/**
 * 有界并发 map：保持结果顺序；任意一项抛错时停止启动新任务并抛出该错误。
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  opts: ConcurrencyOptions = {},
): Promise<R[]> {
  if (items.length === 0) return [];
  const signal = opts.signal;
  if (signal?.aborted) throw abortError();
  const concurrency = Math.min(normalizeLimit(limit), items.length);
  const results = new Array<R>(items.length);
  let cursor = 0;
  let firstError: unknown = null;
  let hasError = false;

  const worker = async (): Promise<void> => {
    while (true) {
      if (hasError) return;
      if (signal?.aborted) {
        if (!hasError) {
          hasError = true;
          firstError = abortError();
        }
        return;
      }
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      try {
        results[index] = await fn(items[index], index);
      } catch (err) {
        if (!hasError) {
          hasError = true;
          firstError = err;
        }
        return;
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  if (hasError) throw firstError;
  return results;
}

/**
 * 有界并发 map（收集每项结果，不因单项失败中断）：返回顺序与输入一致。
 */
export async function mapSettledWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
  opts: ConcurrencyOptions = {},
): Promise<PromiseSettledResult<R>[]> {
  if (items.length === 0) return [];
  const signal = opts.signal;
  const concurrency = Math.min(normalizeLimit(limit), items.length);
  const results = new Array<PromiseSettledResult<R>>(items.length);
  let cursor = 0;

  const worker = async (): Promise<void> => {
    while (true) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      if (signal?.aborted) {
        results[index] = { status: 'rejected', reason: abortError() };
        continue;
      }
      try {
        results[index] = { status: 'fulfilled', value: await fn(items[index], index) };
      } catch (reason) {
        results[index] = { status: 'rejected', reason };
      }
    }
  };

  await Promise.all(Array.from({ length: concurrency }, () => worker()));
  return results;
}

/**
 * 有界并发副作用执行（不收集返回值）：失败即抛，语义同 Promise.all。
 */
export async function runWithConcurrency<T>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<void>,
  opts: ConcurrencyOptions = {},
): Promise<void> {
  await mapWithConcurrency(items, limit, fn, opts);
}
