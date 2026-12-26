// UI/TUI/src/view/migrate/recent-agents.ts
// 最近活动 Agent：MOSS 的会话来源是自身任务表，启动器不展示外部 Agent。
export interface ActivitySample {
  readonly agentId: string;
  readonly label: string;
  readonly newestMtimeMs?: number;
}

interface RecentAgent {
  readonly agentId: string;
  readonly label: string;
  readonly lastAt: number;
}

/** 采集目录内最新的文件 mtime（无文件返回 undefined）。 */
export function collectNewestMtime(..._args: unknown[]): number | undefined {
  return undefined;
}

/** 从活动样本推导最近使用的 Agent（窗口外忽略）。 */
export function recentAgentsFrom(
  samples: readonly ActivitySample[],
  nowMs: number = Date.now(),
  windowMs: number = 20 * 60 * 1000,
): RecentAgent[] {
  return samples
    .filter(
      (sample) => sample.newestMtimeMs !== undefined && nowMs - sample.newestMtimeMs <= windowMs,
    )
    .map((sample) => ({
      agentId: sample.agentId,
      label: sample.label,
      lastAt: sample.newestMtimeMs ?? 0,
    }))
    .sort((a, b) => b.lastAt - a.lastAt);
}
