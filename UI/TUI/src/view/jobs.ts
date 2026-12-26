// UI/TUI/src/view/jobs.ts
// 后台任务视图：MOSS 首版没有独立的后台 job 注册表，保留类型与格式化工具，
// 让状态栏/任务卡片在无数据时自然隐藏。
export type {
  BackgroundJobState,
  BackgroundJobStatus,
  JobTimelineEvent,
} from './contracts/channel-view';

export { formatJobDuration } from '../channel/job-format';

/** 输出尾部最多保留的行数（与 MOSS 一致，卡片滚动上限）。 */
export const JOBS_MAX_OUTPUT_LINES = 30;
