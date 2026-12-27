// src/modules/server/routes/side-chat-meta.ts
// 侧边对话任务 → API DTO 的统一映射（列表载荷与 /api/side-chats 路由共用）。

export type SideChatStatus = 'open' | 'closed';

export interface SideChatMeta {
  id: string;
  parentConversationId: string;
  title: string;
  status: SideChatStatus;
  /** 是否已选择过「保留」（每个侧边对话仅首次关闭询问；重开后仍保持） */
  keepConfirmed: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface SideChatTaskLike {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  sideChatParentId?: string;
  sideChatStatus?: SideChatStatus;
  sideChatKeepConfirmed?: boolean;
}

/** 默认标题：仅用于历史脏数据标题为空时兜底（正常创建时为「侧边对话」） */
const DEFAULT_SIDE_CHAT_TITLE = '侧边对话';

function toMs(iso: string): number {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export function toSideChatMeta(task: SideChatTaskLike, fallbackParentId = ''): SideChatMeta {
  const title =
    typeof task.title === 'string' && task.title.trim() ? task.title : DEFAULT_SIDE_CHAT_TITLE;
  return {
    id: task.id,
    parentConversationId: task.sideChatParentId || fallbackParentId,
    title,
    status: task.sideChatStatus === 'closed' ? 'closed' : 'open',
    keepConfirmed: task.sideChatKeepConfirmed === true || task.sideChatStatus === 'closed',
    createdAt: toMs(task.createdAt),
    updatedAt: toMs(task.updatedAt),
  };
}
