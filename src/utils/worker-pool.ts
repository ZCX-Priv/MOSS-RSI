// src/utils/worker-pool.ts
// 受控 Worker 池（node:worker_threads）：
// - 仅对 CPU 密集重任务按需启用；懒创建、上限 min(4, cores-1)、空闲回收并 unref；
// - 任务队列 FIFO；任务超时/worker 崩溃时拒绝当前任务并重建，调用方回退主线程；
// - 不新增 npm 依赖、不新增常驻进程；进程退出前可 destroy() 释放。
//
// Worker 协议（worker 脚本需实现）：
//   parentPort.on('message', ({ id, payload }) => ...)
//   parentPort.postMessage({ id, ok: true, result }) / { id, ok: false, error }

import { existsSync } from 'node:fs';
import { availableParallelism, cpus } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker, type WorkerOptions } from 'node:worker_threads';

export interface WorkerPoolOptions {
  /** 最大 worker 数；缺省 min(4, max(1, cores-1)) */
  maxWorkers?: number;
  /** 空闲回收时间（ms）；缺省 30s */
  idleMs?: number;
  /** 单任务超时（ms）；<=0 表示不限制；缺省 30s */
  taskTimeoutMs?: number;
  workerOptions?: WorkerOptions;
}

interface WorkerResponse {
  id?: unknown;
  ok?: unknown;
  result?: unknown;
  error?: unknown;
}

interface PendingTask {
  id: number;
  payload: unknown;
  resolve: (value: unknown) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout> | null;
  signal?: AbortSignal;
  onAbort?: () => void;
  worker: PooledWorker | null;
}

interface PooledWorker {
  worker: Worker;
  busy: PendingTask | null;
  idleTimer: ReturnType<typeof setTimeout> | null;
  terminated: boolean;
}

export interface WorkerPoolStats {
  workers: number;
  idle: number;
  busy: number;
  queued: number;
  completed: number;
  failed: number;
}

function defaultMaxWorkers(): number {
  let cores = 1;
  try {
    cores = typeof availableParallelism === 'function' ? availableParallelism() : cpus().length;
  } catch {
    cores = cpus().length;
  }
  return Math.min(4, Math.max(1, cores - 1));
}

function abortError(): Error {
  const err = new Error('Worker task aborted');
  err.name = 'AbortError';
  return err;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * 解析 worker 入口：生产优先当前产物目录的 `<bundledName>`；开发态回退 `devEntry`。
 * 说明：后端构建产物 chunk 都在 dist 根目录，import.meta.url 指向 dist chunk。
 */
export function resolveWorkerEntry(bundledName: string, devEntry?: string): string {
  try {
    const bundled = join(dirname(fileURLToPath(import.meta.url)), bundledName);
    if (existsSync(bundled)) return bundled;
  } catch {
    // ignore
  }
  if (devEntry && existsSync(devEntry)) return devEntry;
  return bundledName;
}

export class WorkerPool {
  private readonly entry: string;
  private readonly maxWorkers: number;
  private readonly idleMs: number;
  private readonly taskTimeoutMs: number;
  private readonly workerOptions: WorkerOptions;
  private readonly workers = new Set<PooledWorker>();
  private readonly idle: PooledWorker[] = [];
  private readonly queue: PendingTask[] = [];
  private nextId = 1;
  private destroyed = false;
  private completed = 0;
  private failed = 0;

  constructor(entry: string, opts: WorkerPoolOptions = {}) {
    this.entry = entry;
    this.maxWorkers = Math.max(1, Math.floor(opts.maxWorkers ?? defaultMaxWorkers()));
    this.idleMs = Math.max(1000, Math.floor(opts.idleMs ?? 30_000));
    this.taskTimeoutMs = opts.taskTimeoutMs ?? 30_000;
    this.workerOptions = {
      type: 'module',
      ...(opts.workerOptions ?? {}),
    } as unknown as WorkerOptions;
  }

  stats(): WorkerPoolStats {
    let busy = 0;
    for (const w of this.workers) if (w.busy) busy += 1;
    return {
      workers: this.workers.size,
      idle: this.idle.length,
      busy,
      queued: this.queue.length,
      completed: this.completed,
      failed: this.failed,
    };
  }

  run<TReq, TRes>(payload: TReq, opts: { signal?: AbortSignal } = {}): Promise<TRes> {
    if (this.destroyed) return Promise.reject(new Error('worker pool destroyed'));
    if (opts.signal?.aborted) return Promise.reject(abortError());
    return new Promise<TRes>((resolve, reject) => {
      const task: PendingTask = {
        id: this.nextId++,
        payload,
        resolve: resolve as (value: unknown) => void,
        reject,
        timer: null,
        ...(opts.signal ? { signal: opts.signal } : {}),
        worker: null,
      };
      if (opts.signal) {
        task.onAbort = () => {
          this.cancelTask(task, abortError());
        };
        opts.signal.addEventListener('abort', task.onAbort, { once: true });
      }
      this.queue.push(task);
      this.drain();
    });
  }

  async destroy(): Promise<void> {
    if (this.destroyed) return;
    this.destroyed = true;
    const queued = this.queue.splice(0, this.queue.length);
    for (const task of queued) {
      this.cleanupTask(task);
      task.reject(new Error('worker pool destroyed'));
    }
    const waits: Promise<unknown>[] = [];
    for (const pw of [...this.workers]) {
      if (pw.busy) {
        const task = pw.busy;
        pw.busy = null;
        this.cleanupTask(task);
        task.reject(new Error('worker pool destroyed'));
      }
      waits.push(this.terminateWorker(pw));
    }
    await Promise.allSettled(waits);
  }

  private drain(): void {
    if (this.destroyed) return;
    while (this.queue.length > 0) {
      const task = this.queue[0];
      if (task.signal?.aborted) {
        this.queue.shift();
        this.cleanupTask(task);
        task.reject(abortError());
        continue;
      }
      const idleWorker = this.idle.pop();
      if (idleWorker) {
        this.queue.shift();
        this.dispatch(idleWorker, task);
        continue;
      }
      if (this.workers.size < this.maxWorkers) {
        this.queue.shift();
        const pw = this.spawn();
        if (!pw) {
          this.cleanupTask(task);
          task.reject(new Error(`worker spawn failed: ${this.entry}`));
          continue;
        }
        this.dispatch(pw, task);
        continue;
      }
      break;
    }
  }

  private spawn(): PooledWorker | null {
    let worker: Worker;
    try {
      worker = new Worker(this.entry, this.workerOptions);
    } catch {
      return null;
    }
    // 空闲 worker 不阻止进程退出；有任务时仍由事件循环/消息驱动
    worker.unref();
    const pw: PooledWorker = { worker, busy: null, idleTimer: null, terminated: false };
    this.workers.add(pw);
    worker.on('message', (msg: unknown) => {
      this.handleMessage(pw, msg);
    });
    worker.on('error', (err: Error) => {
      this.handleWorkerFailure(pw, err);
    });
    worker.on('exit', (code: number) => {
      if (!pw.terminated && (pw.busy !== null || this.workers.has(pw))) {
        this.handleWorkerFailure(pw, new Error(`worker exited unexpectedly (code=${code})`));
      }
    });
    return pw;
  }

  private dispatch(pw: PooledWorker, task: PendingTask): void {
    if (pw.idleTimer !== null) {
      clearTimeout(pw.idleTimer);
      pw.idleTimer = null;
    }
    pw.busy = task;
    task.worker = pw;
    // 有任务时 ref（保持事件循环直到结果返回），空闲后立即 unref
    try {
      pw.worker.ref();
    } catch {
      // ignore
    }
    if (this.taskTimeoutMs > 0) {
      task.timer = setTimeout(() => {
        if (pw.busy !== task) return;
        this.failed += 1;
        pw.busy = null;
        this.cleanupTask(task);
        task.reject(new Error(`worker task timeout after ${this.taskTimeoutMs}ms`));
        // 超时任务可能卡死 CPU：终止该 worker，后续排队任务交给新 worker
        this.removeWorker(pw);
        void this.terminateWorker(pw);
        this.drain();
      }, this.taskTimeoutMs);
      task.timer.unref?.();
    }
    try {
      pw.worker.postMessage({ id: task.id, payload: task.payload });
    } catch (err) {
      this.failed += 1;
      pw.busy = null;
      this.cleanupTask(task);
      task.reject(err instanceof Error ? err : new Error(String(err)));
      this.removeWorker(pw);
      void this.terminateWorker(pw);
      this.drain();
    }
  }

  private handleMessage(pw: PooledWorker, raw: unknown): void {
    if (!raw || typeof raw !== 'object') return;
    const msg = raw as WorkerResponse;
    const task = pw.busy;
    if (!task || msg.id !== task.id) return;
    pw.busy = null;
    this.cleanupTask(task);
    try {
      pw.worker.unref();
    } catch {
      // ignore
    }
    if (msg.ok === true) {
      this.completed += 1;
      task.resolve(msg.result);
    } else {
      this.failed += 1;
      task.reject(new Error(typeof msg.error === 'string' ? msg.error : 'worker task failed'));
    }
    // 优先继续处理排队任务，否则进入空闲回收
    if (this.queue.length > 0 && !this.destroyed) {
      this.idle.push(pw);
      this.drain();
    } else {
      this.scheduleIdle(pw);
    }
  }

  private handleWorkerFailure(pw: PooledWorker, err: Error): void {
    const task = pw.busy;
    pw.busy = null;
    if (task) {
      this.failed += 1;
      this.cleanupTask(task);
      task.reject(err);
    }
    this.removeWorker(pw);
    void this.terminateWorker(pw);
    this.drain();
  }

  private scheduleIdle(pw: PooledWorker): void {
    if (this.destroyed) return;
    if (pw.idleTimer !== null) clearTimeout(pw.idleTimer);
    pw.idleTimer = setTimeout(() => {
      pw.idleTimer = null;
      const idx = this.idle.indexOf(pw);
      if (idx >= 0) this.idle.splice(idx, 1);
      if (pw.busy === null) {
        this.removeWorker(pw);
        void this.terminateWorker(pw);
      }
    }, this.idleMs);
    pw.idleTimer.unref?.();
    this.idle.push(pw);
  }

  private removeWorker(pw: PooledWorker): void {
    this.workers.delete(pw);
    if (pw.idleTimer !== null) {
      clearTimeout(pw.idleTimer);
      pw.idleTimer = null;
    }
    const idx = this.idle.indexOf(pw);
    if (idx >= 0) this.idle.splice(idx, 1);
  }

  private async terminateWorker(pw: PooledWorker): Promise<void> {
    pw.terminated = true;
    try {
      await pw.worker.terminate();
    } catch {
      // ignore
    }
  }

  private cleanupTask(task: PendingTask): void {
    if (task.timer !== null) {
      clearTimeout(task.timer);
      task.timer = null;
    }
    if (task.signal && task.onAbort) {
      task.signal.removeEventListener('abort', task.onAbort);
      task.onAbort = undefined;
    }
    task.worker = null;
  }

  private cancelTask(task: PendingTask, err: Error): void {
    const queuedIdx = this.queue.indexOf(task);
    if (queuedIdx >= 0) {
      this.queue.splice(queuedIdx, 1);
      this.cleanupTask(task);
      task.reject(err);
      return;
    }
    const pw = task.worker;
    if (pw && pw.busy === task) {
      pw.busy = null;
      this.cleanupTask(task);
      task.reject(err);
      this.removeWorker(pw);
      void this.terminateWorker(pw);
      this.drain();
    }
  }
}

/** 便于错误日志统一格式 */
export function workerErrorMessage(err: unknown): string {
  return errorMessage(err);
}
