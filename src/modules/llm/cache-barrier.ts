// src/modules/llm/cache-barrier.ts
// 同前缀首请求缓存预热屏障。
// 背景：DeepSeek 等 provider 的前缀缓存写入是异步的（秒级）。同批并行子代理
// 在同一秒发出相同 system+tools 前缀时，缓存尚未写好，全部按 miss 计费。
// 本屏障让同一前缀的“首请求”先发，其余请求等首请求产出首个 delta（再留 settleMs
// 给服务端写缓存）后再发；已预热的 key 在 TTL 内不再等待。
// 不同前缀（不同模板/工具集/模型）互不阻塞。

import { createHash } from 'node:crypto';

import type { UnifiedRequest } from './types';
import { LLMError } from './types';

export interface CacheBarrierConfig {
  enabled: boolean;
  /** 等待首个同前缀请求完成预热的超时（ms）；超时后继续发送并记录 warn */
  timeoutMs: number;
  /** 预热成功的 key 保留时长（ms），期间后续请求不再等待 */
  warmedTtlMs: number;
  /** 首 chunk 后额外等待（ms），给服务端异步写缓存留时间 */
  settleMs: number;
}

interface Waiter {
  resolve: () => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
  onAbort?: () => void;
}

interface Entry {
  state: 'warming' | 'warmed';
  startedAt: number;
  /** 首请求 release 后，等待 settleMs 再唤醒的定时器 */
  settleTimer?: ReturnType<typeof setTimeout>;
  waiters: Waiter[];
}

/** 构建前缀缓存 key：同一模型的 endpoint + system + tools + thinking 完全一致才共享 */
export function buildCacheKey(req: UnifiedRequest, model: string, endpoint: string): string {
  const system = req.messages.find((m) => m.role === 'system')?.content ?? '';
  const tools = JSON.stringify(req.tools ?? []);
  const thinking = JSON.stringify(req.thinking ?? null);
  return createHash('sha1')
    .update(`${endpoint}\n${model}\n${system}\n${tools}\n${thinking}`)
    .digest('hex');
}

export class CacheBarrier {
  private readonly entries = new Map<string, Entry>();

  /**
   * 获取发送许可。
   * - 返回 release 函数；首个请求必须在其首个 delta 后调用 release。
   * - 同 key 后续请求会等待 release（或超时/abort），返回 no-op release。
   */
  async acquire(key: string, cfg: CacheBarrierConfig, signal?: AbortSignal): Promise<() => void> {
    if (!cfg.enabled) return () => {};

    this.prune(cfg);
    const existing = this.entries.get(key);

    if (!existing) {
      this.entries.set(key, { state: 'warming', startedAt: Date.now(), waiters: [] });
      let released = false;
      return () => {
        if (released) return;
        released = true;
        this.release(key, cfg);
      };
    }

    if (existing.state === 'warmed') return () => {};

    // warming：等待首请求 release + settle
    await new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        reject(new LLMError('Request aborted', undefined, false));
        return;
      }
      const waiter: Waiter = {
        resolve: () => {
          clearTimeout(waiter.timer);
          if (waiter.onAbort) signal?.removeEventListener('abort', waiter.onAbort);
          resolve();
        },
        reject,
        timer: setTimeout(
          () => {
            // 超时：不阻塞业务，继续发送；记录在调用方
            this.removeWaiter(key, waiter);
            resolve();
          },
          Math.max(1, cfg.timeoutMs),
        ),
        onAbort: undefined,
      };
      waiter.onAbort = () => {
        this.removeWaiter(key, waiter);
        clearTimeout(waiter.timer);
        reject(new LLMError('Request aborted', undefined, false));
      };
      signal?.addEventListener('abort', waiter.onAbort, { once: true });
      existing.waiters.push(waiter);
    });

    return () => {};
  }

  /** 释放 key（幂等）：进入 warmed，settleMs 后唤醒全部等待者 */
  release(key: string, cfg: CacheBarrierConfig): void {
    const entry = this.entries.get(key);
    if (!entry || entry.state === 'warmed' || entry.settleTimer) return;

    entry.settleTimer = setTimeout(
      () => {
        const current = this.entries.get(key);
        if (!current) return;
        current.settleTimer = undefined;
        current.state = 'warmed';
        current.startedAt = Date.now();
        const waiters = current.waiters.splice(0);
        for (const waiter of waiters) waiter.resolve();
      },
      Math.max(0, cfg.settleMs),
    );
  }

  /** 清理过期条目（惰性，每次 acquire 调用） */
  private prune(cfg: CacheBarrierConfig): void {
    const now = Date.now();
    for (const [key, entry] of this.entries) {
      if (entry.settleTimer) continue;
      if (entry.state === 'warmed') {
        if (now - entry.startedAt > cfg.warmedTtlMs) this.entries.delete(key);
        continue;
      }
      // 首请求长期未 release（异常）：丢弃，避免后续请求永久等待
      if (now - entry.startedAt > cfg.timeoutMs + cfg.settleMs) this.entries.delete(key);
    }
  }

  private removeWaiter(key: string, waiter: Waiter): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    const index = entry.waiters.indexOf(waiter);
    if (index >= 0) entry.waiters.splice(index, 1);
  }
}
