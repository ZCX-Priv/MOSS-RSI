// UI/TUI/src/channel/job-format.ts
/** 与后端无关的后台任务格式化，供任务存储、
 *  转录卡片、`/jobs` 面板和状态行 chip 共享。 */
import type { BackgroundJobState } from '../view/contracts/channel-view';

/** 不足一分钟用 `3s`，不足一小时用 `3m12s`，更长用 `1h02m`——记录卡片紧凑格式。 */
export function formatJobDuration(
  job: Pick<BackgroundJobState, 'startedAt' | 'finishedAt'>,
  now = Date.now(),
): string {
  const end = job.finishedAt ?? now;
  const seconds = Math.max(0, Math.floor((end - job.startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h${String(minutes % 60).padStart(2, '0')}m`;
}
