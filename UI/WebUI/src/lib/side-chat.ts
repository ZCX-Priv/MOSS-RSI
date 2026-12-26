// UI/WebUI/src/lib/side-chat.ts
// 侧边对话后端持久化辅助：创建（幂等/在途复用）、状态/标题同步、删除。
// 与 store 解耦（只依赖 api 与类型），避免 store ↔ api 循环依赖。

import { api } from '../api/http';
import { wsClient } from '../api/ws';
import type { SideChat, SideChatMeta, SideChatStatus, TaskMessage } from '../types/api';

/** 由元数据 + store 消息列表构造视图对象（messages 永远为数组；不复制/不持久化） */
export function hydrateSideChat(meta: SideChatMeta, messages: TaskMessage[]): SideChat {
  return { ...meta, messages: Array.isArray(messages) ? messages : [] };
}

/** 已确认后端存在（创建成功 / 从任务列表或广播中恢复）的侧边对话 id */
const persistedIds = new Set<string>();
/** 创建请求在途去重（避免连续点击/发送竞态重复 POST） */
const pendingCreates = new Map<string, Promise<void>>();
/** 创建在途期间已被「不保留」删除的 id：创建成功后立即补删，避免孤儿隐藏任务 */
const canceledIds = new Set<string>();

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** 该侧边对话的后端隐藏任务/会话是否已确认存在 */
export function isSideChatPersisted(sideChatId: string): boolean {
  return typeof sideChatId === 'string' && sideChatId.length > 0 && persistedIds.has(sideChatId);
}

/** 从后端任务载荷恢复时登记（避免后续发送前重复创建检查） */
export function markSideChatPersisted(sideChatId: string): void {
  if (typeof sideChatId === 'string' && sideChatId) {
    canceledIds.delete(sideChatId);
    persistedIds.add(sideChatId);
  }
}

/**
 * 确保侧边对话后端隐藏任务/会话已创建（同 id 幂等）。
 * 失败时抛出，由调用方决定（创建时仅日志；发送前阻止无任务发送）。
 */
export function ensureSideChatCreated(parentId: string, sideChatId: string): Promise<void> {
  if (typeof parentId !== 'string' || !parentId) return Promise.resolve();
  if (typeof sideChatId !== 'string' || !sideChatId) return Promise.resolve();
  if (persistedIds.has(sideChatId)) return Promise.resolve();
  const pending = pendingCreates.get(sideChatId);
  if (pending) return pending;
  const promise = api
    .createSideChat(parentId, sideChatId)
    .then(() => {
      if (canceledIds.has(sideChatId)) {
        // 创建完成前后端任务已被用户选择「不保留」：补删隐藏任务/会话，防止孤儿数据
        void api.deleteSideChat(sideChatId).catch((err: unknown) => {
          console.warn('side chat cleanup delete failed:', errorMessage(err));
        });
        return;
      }
      persistedIds.add(sideChatId);
    })
    .catch((err: unknown) => {
      console.warn('side chat create failed:', errorMessage(err));
      throw err instanceof Error ? err : new Error(errorMessage(err));
    })
    .finally(() => {
      pendingCreates.delete(sideChatId);
    });
  pendingCreates.set(sideChatId, promise);
  return promise;
}

/** 状态同步（open/closed）：失败仅告警，不阻塞本地 UI */
export function syncSideChatStatus(sideChatId: string, status: SideChatStatus): void {
  if (typeof sideChatId !== 'string' || !sideChatId) return;
  void api.updateSideChat(sideChatId, { status }).catch((err: unknown) => {
    console.warn('side chat status sync failed:', errorMessage(err));
  });
}

/** 标题同步：失败仅告警（后端自动标题链路已写入时再次同值 PATCH 幂等） */
export function syncSideChatTitle(sideChatId: string, title: string): void {
  if (typeof sideChatId !== 'string' || !sideChatId) return;
  const trimmed = typeof title === 'string' ? title.trim() : '';
  if (!trimmed) return;
  void api.updateSideChat(sideChatId, { title: trimmed }).catch((err: unknown) => {
    console.warn('side chat title sync failed:', errorMessage(err));
  });
}

/** 删除后端隐藏任务与会话文件（物理删除，无孤儿数据） */
export function deleteSideChatRemote(sideChatId: string): void {
  if (typeof sideChatId !== 'string' || !sideChatId) return;
  // 若该侧边对话仍在生成，先中断后端 run，避免删除会话文件后继续产生流式事件
  wsClient.sendControl({ type: 'task.abort', sessionId: sideChatId });
  if (pendingCreates.has(sideChatId)) canceledIds.add(sideChatId);
  persistedIds.delete(sideChatId);
  pendingCreates.delete(sideChatId);
  void api.deleteSideChat(sideChatId).catch((err: unknown) => {
    console.warn('side chat delete failed:', errorMessage(err));
  });
}
