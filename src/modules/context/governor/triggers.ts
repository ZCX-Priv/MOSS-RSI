// src/modules/context/governor/triggers.ts
// 触发决策与降级判定：压缩阈值判断（复用 planner.shouldCompact）、
// 溢出兜底启用条件、手动压缩可用性检查。

import { shouldCompact } from '../compressor/planner';
import type { CompactionConfig } from '../types';

export { shouldCompact };

/** 压缩是否启用（开关 + 窗口有效） */
export function compactionActive(config: CompactionConfig, windowTokens: number): boolean {
  return config.enabled && windowTokens > 0;
}
