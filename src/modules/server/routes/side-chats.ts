// src/modules/server/routes/side-chats.ts
// 侧边对话 API：每个侧边对话映射为隐藏 sidechat 分组下的后端任务/会话。
// POST   /api/side-chats       —— 创建（同 id 幂等）侧边对话
// PATCH  /api/side-chats/:id   —— 更新标题 / open-closed 状态
// DELETE /api/side-chats/:id   —— 物理删除（会话文件 + 隐藏任务，无孤儿数据）

import { ErrorCode } from '../../../core/error-codes';
import type { ServiceRegistry } from '../../../core/types';
import { ServiceNames } from '../../../core/types';
import type { AgentEngine } from '../../contracts';
import type { FilesysService } from '../../filesys/types';
import type { HttpRequest, HttpResponse, RouteHandler } from '../types';
import { type SideChatTaskLike, toSideChatMeta } from './side-chat-meta';

type AgentEngineWithSideChats = AgentEngine & {
  getTask?: (id: string) => SideChatTaskLike | null;
  createSideChat?: (parentId: string, id?: string) => SideChatTaskLike | null;
  updateSideChat?: (
    id: string,
    patch: { title?: string; status?: 'open' | 'closed' },
  ) => SideChatTaskLike | null;
  deleteTask?: (id: string) => boolean;
  deleteSession?: (id: string) => void;
};

function resolveEngine(services: ServiceRegistry): AgentEngineWithSideChats | null {
  return services.tryResolve<AgentEngineWithSideChats>('agent.engine');
}

function broadcastWS(services: ServiceRegistry, message: unknown): void {
  try {
    services
      .tryResolve<{ broadcastWS?: (m: unknown) => void }>(ServiceNames.SERVER_INSTANCE)
      ?.broadcastWS?.(message);
  } catch {
    // 广播通道不可用：静默（请求方仍拿到 HTTP 响应，后续刷新可恢复）
  }
}

export function createCreateSideChatHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const engine = resolveEngine(services);
    if (!engine?.createSideChat) {
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    const body = (req.body ?? {}) as { parentConversationId?: unknown; id?: unknown };
    const parentId =
      typeof body.parentConversationId === 'string' ? body.parentConversationId.trim() : '';
    if (!parentId) {
      return { status: 400, body: { error: ErrorCode.TASK_ID_REQUIRED } };
    }
    const id = typeof body.id === 'string' && body.id.trim() ? body.id.trim() : undefined;
    const existing = id ? (engine.getTask?.(id) ?? null) : null;
    const task = engine.createSideChat(parentId, id);
    if (!task) {
      return { status: 404, body: { error: ErrorCode.TASK_NOT_FOUND } };
    }
    if (!existing) {
      // 仅新建时广播（task.updated 携带 sideChatParentId，前端据此同步父任务侧边对话列表；
      // 不广播 task.created，避免隐藏任务进入侧边栏任务列表）。
      broadcastWS(services, { type: 'task.updated', payload: { taskId: task.id, task } });
    }
    return {
      status: existing ? 200 : 201,
      body: { sideChat: toSideChatMeta(task, parentId) },
    };
  };
}

export function createUpdateSideChatHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const id = params?.id;
    if (!id) {
      return { status: 400, body: { error: ErrorCode.TASK_ID_REQUIRED } };
    }
    const engine = resolveEngine(services);
    if (!engine?.updateSideChat) {
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    const body = (req.body ?? {}) as { title?: unknown; status?: unknown };
    const patch: { title?: string; status?: 'open' | 'closed' } = {};
    if ('title' in body) {
      if (typeof body.title !== 'string' || !body.title.trim()) {
        return { status: 400, body: { error: ErrorCode.TASK_TITLE_REQUIRED } };
      }
      patch.title = body.title;
    }
    if ('status' in body) {
      if (body.status !== 'open' && body.status !== 'closed') {
        return { status: 400, body: { error: 'SIDE_CHAT_STATUS_INVALID' } };
      }
      patch.status = body.status;
    }
    if (patch.title === undefined && patch.status === undefined) {
      return { status: 400, body: { error: 'SIDE_CHAT_PATCH_REQUIRED' } };
    }
    const task = engine.updateSideChat(id, patch);
    if (!task) {
      return { status: 404, body: { error: ErrorCode.TASK_NOT_FOUND } };
    }
    broadcastWS(services, { type: 'task.updated', payload: { taskId: task.id, task } });
    return { status: 200, body: { sideChat: toSideChatMeta(task) } };
  };
}

export function createDeleteSideChatHandler(services: ServiceRegistry): RouteHandler {
  return async (_req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const id = params?.id;
    if (!id) {
      return { status: 400, body: { error: ErrorCode.TASK_ID_REQUIRED } };
    }
    const engine = resolveEngine(services);
    if (!engine?.deleteTask || !engine.deleteSession) {
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    const task = engine.getTask?.(id);
    if (!task || !task.sideChatParentId) {
      return { status: 404, body: { error: ErrorCode.TASK_NOT_FOUND } };
    }
    // 先删会话文件再删任务（会话路径解析依赖任务索引，与任务删除路由同序）
    engine.deleteSession(id);
    try {
      services.tryResolve<FilesysService>(ServiceNames.FILESYS)?.unwatchSession(id);
    } catch {
      // filesys 未注册/异常不影响删除
    }
    try {
      services
        .tryResolve<{ disposeSession?: (sid: string) => void }>(ServiceNames.TERMINAL)
        ?.disposeSession?.(id);
    } catch {
      // 终端服务未注册：忽略
    }
    if (!engine.deleteTask(id)) {
      return { status: 404, body: { error: ErrorCode.TASK_NOT_FOUND } };
    }
    broadcastWS(services, { type: 'task.deleted', payload: { taskId: id } });
    return { status: 200, body: { deleted: true } };
  };
}
