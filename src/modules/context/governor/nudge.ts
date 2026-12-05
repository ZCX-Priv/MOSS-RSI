// src/modules/context/governor/nudge.ts
// 上下文 nudge 决策（纯函数）：三档升级
//   soft      —— 可折叠内容增长（foldable ≥ growthNudgeTokens）且占用 ≥ 40% 可用预算
//   force     —— 占用 ≥ 可用预算 × compactRatio（旧字段；默认 80%）
//   emergency —— 占用 ≥ 可用预算 × emergencyRatio（默认 95%）
// 全部基于 usableInput（window - max_tokens - margin），不是窗口比例。
// 增长/档位驱动避免每轮重复注入；emergency 永远优先。

import type { CompactionConfig, ContextNudgeState } from '../types';

export type NudgeKind = 'none' | 'soft' | 'force' | 'emergency';

export interface NudgeDecision {
  kind: NudgeKind;
  /** 占用档位（floor(ratio / 0.1)） */
  band: number;
  /** 占用比例（used / usableInput） */
  ratio: number;
}

export interface NudgeInput {
  /** 上次 nudge 水位（无则 undefined） */
  state?: ContextNudgeState;
  /** 当前有效占用 token */
  used: number;
  /** 可用输入预算 token（window - max_tokens - margin） */
  usableInput: number;
  /** 当前可折叠内容 token（planner 候选区合计） */
  foldableTokens: number;
  /** 压缩配置（阈值来源） */
  config: Pick<
    CompactionConfig,
    'nudgeEnabled' | 'growthNudgeTokens' | 'compactRatio' | 'maxContextRatio' | 'emergencyRatio'
  >;
}

/** 计算占用档位（0.1 一档；加 epsilon 避免浮点少一档） */
export function usageBand(used: number, usableInput: number): number {
  if (usableInput <= 0) return 0;
  return Math.floor(used / usableInput / 0.1 + 1e-9);
}

/**
 * 决定本轮是否注入 nudge 以及级别。
 * - emergency：永远返回（调用方据此引擎兜底压缩/截断）；
 * - force：同档位只提醒一次，跨档或增长足够再提醒；
 * - soft：可折叠量达到增长阈值才提醒，同档位不重复。
 */
export function decideNudge(input: NudgeInput): NudgeDecision {
  const { state, used, usableInput, foldableTokens, config } = input;
  if (usableInput <= 0 || used <= 0) {
    return { kind: 'none', band: 0, ratio: 0 };
  }
  const ratio = used / usableInput;
  const band = usageBand(used, usableInput);

  // 应急：无条件（每轮都允许引擎兜底）
  if (ratio >= config.emergencyRatio) {
    return { kind: 'emergency', band, ratio };
  }

  // 强制阈值：maxContextRatio（可用输入预算比例）；compactRatio 仅保留旧配置兼容，不再参与判定
  const forceRatio = config.maxContextRatio;
  if (ratio >= forceRatio) {
    const shouldInject =
      !state ||
      state.lastKind !== 'force' ||
      band > (state.lastBand ?? 0) ||
      used - state.lastTokens >= config.growthNudgeTokens;
    return { kind: shouldInject ? 'force' : 'none', band, ratio };
  }

  if (!config.nudgeEnabled) return { kind: 'none', band, ratio };

  // 软提醒：增长门控（可折叠量足够）且占用 ≥ 40%
  if (ratio >= 0.4 && foldableTokens >= config.growthNudgeTokens) {
    const shouldInject =
      !state ||
      state.lastKind !== 'soft' ||
      band > (state.lastBand ?? 0) ||
      used - state.lastTokens >= config.growthNudgeTokens;
    return { kind: shouldInject ? 'soft' : 'none', band, ratio };
  }

  return { kind: 'none', band, ratio };
}

/** 构建 nudge 水位（调用方注入后写回 session 并持久化） */
export function nextNudgeState(
  decision: NudgeDecision,
  used: number,
  latestRef: string | null,
): ContextNudgeState {
  return {
    lastAt: Date.now(),
    lastGrowthRef: latestRef ?? '',
    lastBand: decision.band,
    lastTokens: used,
    lastKind: decision.kind === 'none' ? 'none' : decision.kind,
  };
}
