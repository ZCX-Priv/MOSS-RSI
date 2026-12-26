// UI/WebUI/src/lib/thinking-ui.ts
// 消息级思考正文的 UI 状态 key（MessageBubble 与聚合行动态联动共用）。
// 统一在这里生成，避免两处模板字符串不一致导致联动失效。

import type { StepDisplayLevel } from '../store';

/** 消息级思考正文展开状态 key（与 usePersistentState / setUiState 共用） */
export function thinkingOpenStateKey(
  sessionId: string,
  messageId: string,
  level: StepDisplayLevel,
): string {
  return `${sessionId}:${messageId}:thinking:${level}`;
}

/**
 * 用户是否手动收起过该思考正文（会话内持久）。
 * 聚合行展开时跳过这些行，避免把用户手动收起的思考再次强制展开。
 */
export function thinkingManualClosedStateKey(
  sessionId: string,
  messageId: string,
  level: StepDisplayLevel,
): string {
  return `${sessionId}:${messageId}:thinkingManualClosed:${level}`;
}
