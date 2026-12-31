// UI/WebUI/src/lib/bootstrap.ts
// 首屏合并端点单例加载器：
// - 多个 hook 同时调用只发一次 /api/bootstrap；
// - 记录请求发起时刻 requestedAt，供任务快照防倒灌（保护请求期间到达的更新 WS 事件）；
// - 失败/瞬时错误按 withRetry 重试；最终失败返回 null，由各 hook 回退单端点，不阻塞首屏。

import { api } from '../api/http';
import type { BootstrapResponse } from '../types/api';
import { withRetry } from './retry';

export interface BootstrapSnapshot {
  payload: BootstrapResponse;
  /** 请求发起时刻（客户端 Date.now），用于快照防倒灌 */
  requestedAt: number;
}

export interface BootstrapLoader {
  loadSnapshot: () => Promise<BootstrapSnapshot | null>;
  getSnapshot: () => BootstrapSnapshot | null;
  reset: () => void;
}

/** 可注入 loader 的工厂（单测用；生产用下方默认单例） */
export function createBootstrapLoader(
  fetchBootstrap: () => Promise<BootstrapResponse>,
  opts: { attempts?: number; baseDelayMs?: number } = {},
): BootstrapLoader {
  let snapshot: BootstrapSnapshot | null = null;
  let inflight: Promise<BootstrapSnapshot | null> | null = null;

  const loadSnapshot = (): Promise<BootstrapSnapshot | null> => {
    if (snapshot) return Promise.resolve(snapshot);
    if (inflight) return inflight;
    const requestedAt = Date.now();
    inflight = withRetry(fetchBootstrap, {
      // bootstrap 是首屏加速项而非关键路径：最多 2 次短重试，失败立即让各 hook 回退单端点
      attempts: opts.attempts ?? 2,
      baseDelayMs: opts.baseDelayMs ?? 150,
    })
      .then((payload) => {
        const next: BootstrapSnapshot = { payload, requestedAt };
        snapshot = next;
        return next;
      })
      .catch(() => null)
      .finally(() => {
        inflight = null;
      });
    return inflight;
  };

  return {
    loadSnapshot,
    getSnapshot: () => snapshot,
    reset: () => {
      snapshot = null;
      inflight = null;
    },
  };
}

const defaultLoader = createBootstrapLoader(() => api.getBootstrap());

/** 获取首屏合并数据（单例；失败返回 null，调用方回退单端点） */
export function loadBootstrap(): Promise<BootstrapSnapshot | null> {
  return defaultLoader.loadSnapshot();
}

export function getBootstrapSnapshot(): BootstrapSnapshot | null {
  return defaultLoader.getSnapshot();
}

/** 测试/整页重载清理（生产正常流程不调用） */
export function resetBootstrapForTest(): void {
  defaultLoader.reset();
}
