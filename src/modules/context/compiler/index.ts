// src/modules/context/compiler/index.ts
// 拼接器统一出口：静态系统提示 + 环境上下文锚定 + 发送视图构建。

export {
  buildStaticSystemPrompt,
  loadSystemPromptSegments,
  getSystemSections,
  invalidateSystemPromptCache,
} from './system-prompt';
export type { PromptExtraSection, RulesSectionInput } from './system-prompt';
export {
  buildEnvContextMessage,
  ensureEnvContext,
  todayDate,
  formatNowLine,
  ENV_CONTEXT_MSG_NAME,
  DAY_ROLLOVER_MSG_NAME,
} from './env-context';
export {
  buildRequestView,
  collectSessionImagePaths,
  COMPACTION_SUMMARY_MSG_NAME,
  MAX_TURNS_NOTICE_MSG_NAME,
  SYSTEM_ERROR_MSG_NAME,
  ACTIVE_RULES_MSG_NAME,
  MEMORY_L1_MSG_NAME,
  MEMORY_RECALL_MSG_NAME,
  MEMORY_CONTEXT_MSG_NAME,
} from './view-builder';
export { CONTEXT_BLOCK_MSG_NAME } from '../blocks/store';
export type { BuildViewOptions, BuiltView } from './view-builder';
export { ImageOptimizer } from './image-optimizer';
export type { OptimizedImage } from './image-optimizer';
