// UI/TUI/src/view/context-occupancy.ts
// 上下文占用口径：MOSS 的 /api/context/:sessionId/context-status 与 usage 字段
// 是权威值；没有后端读数时退回按最近一次请求用量估算。
import type { ContextOccupancy } from './contracts/channel-view';

/** 后端上下文压力视图（MOSS context-status 的子集）。 */
interface ContextPressureView {
  readonly contextWindow?: number;
  readonly projectedTokens?: number;
  readonly pressureTokens?: number;
}

function usedOf(projected: ContextPressureView): number | undefined {
  if (typeof projected.projectedTokens === 'number') return projected.projectedTokens;
  if (typeof projected.pressureTokens === 'number') return projected.pressureTokens;
  return undefined;
}

/** 解析一次上下文占用读数；无法确定时返回 undefined（UI 不显示 ctx 字段）。 */
export function resolveContextOccupancy(
  projected: ContextPressureView | undefined,
  sample: { input: number; cacheRead: number; cacheWrite: number } | undefined,
  requestWindow: number | undefined,
  backendUsage?: { readonly used: number; readonly max?: number },
): ContextOccupancy | undefined {
  const contextWindow = projected?.contextWindow ?? requestWindow;
  if (projected !== undefined) {
    const used = usedOf(projected);
    if (used !== undefined) return { usedTokens: used, contextWindow, source: 'projection' };
  }
  if (backendUsage !== undefined) {
    return {
      usedTokens: backendUsage.used,
      contextWindow: backendUsage.max ?? contextWindow,
      source: 'backend',
    };
  }
  if (sample === undefined) return undefined;
  return {
    usedTokens: sample.input + sample.cacheRead + sample.cacheWrite,
    contextWindow,
    source: 'sample',
  };
}
