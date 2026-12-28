// src/modules/server/routes/tasks.ts
// 任务 + 分组 CRUD 路由
// GET    /api/tasks          —— 列出全部任务 + 分组
// POST   /api/tasks          —— 创建任务
// GET    /api/tasks/:id      —— 获取任务详情（含消息、todos、contextFiles）
// PATCH  /api/tasks/:id      —— 更新任务
// DELETE /api/tasks/:id      —— 删除任务
// GET    /api/task-groups    —— 列出分组
// POST   /api/task-groups    —— 创建分组
// PATCH  /api/task-groups/:id —— 更新分组
// DELETE /api/task-groups/:id —— 删除分组

import { ErrorCode } from '../../../core/error-codes';
import type { Environment, ServiceRegistry } from '../../../core/types';
import { ServiceNames } from '../../../core/types';
import type { AgentEngine } from '../../contracts';
import type { FilesysService } from '../../filesys/types';
import { getSessionTodoPath, readSessionTodoStore } from '../../tools/todo/shared/store';
import type { HttpRequest, HttpResponse, RouteHandler } from '../types';
import { type SideChatMeta, type SideChatTaskLike, toSideChatMeta } from './side-chat-meta';

/**
 * 任务列表实时广播（所有客户端侧边栏零刷新同步）。
 * 广播失败绝不影响 CRUD 主流程；隐藏分组（subagent 衍生会话）始终不出现在载荷中。
 */
function broadcastWS(services: ServiceRegistry, message: unknown): void {
  try {
    services
      .tryResolve<{ broadcastWS?: (m: unknown) => void }>(ServiceNames.SERVER_INSTANCE)
      ?.broadcastWS?.(message);
  } catch {
    // 广播通道不可用：静默（前端仍可通过刷新拿到最新列表）
  }
}

/** 可见任务（剔除隐藏分组） */
function visibleTasks(
  engine: AgentEngineWithTasks,
): ReturnType<NonNullable<AgentEngineWithTasks['listTasks']>> {
  const hidden = hiddenGroupIds(engine);
  return (engine.listTasks?.() ?? []).filter((tk) => !hidden.has(tk.groupId));
}

/**
 * 为分组补充权威运行/错误会话 id（折叠分组不加载任务，前端据此显示组级状态）。
 * 只统计可见分组；隐藏分组（subagent）的运行/错误态不进入侧边栏。
 */
function withGroupRuntime<T extends { id: string }>(
  services: ServiceRegistry,
  engine: AgentEngineWithTasks,
  groups: T[],
): Array<T & { runningSessionIds: string[]; errorSessionIds: string[] }> {
  const server = services.tryResolve<{ isSessionRunning?: (sid: string) => boolean }>(
    ServiceNames.SERVER_INSTANCE,
  );
  const hidden = hiddenGroupIds(engine);
  const running = new Map<string, string[]>();
  const errored = new Map<string, string[]>();
  for (const tk of engine.listTasks?.() ?? []) {
    if (hidden.has(tk.groupId)) continue;
    const sid = tk.sessionId ?? tk.id;
    const isRunning = server?.isSessionRunning?.(sid) === true;
    if (isRunning) {
      const list = running.get(tk.groupId) ?? [];
      list.push(sid);
      running.set(tk.groupId, list);
    }
    // 运行中一律视为无错误（新 run 已开始，lastError 的清空可能晚一个 tick）
    if (!isRunning && engine.getSessionLastError?.(sid)) {
      const list = errored.get(tk.groupId) ?? [];
      list.push(sid);
      errored.set(tk.groupId, list);
    }
  }
  return groups.map((g) => ({
    ...g,
    runningSessionIds: running.get(g.id) ?? [],
    errorSessionIds: errored.get(g.id) ?? [],
  }));
}

/** 可见分组（剔除隐藏分组） */
function visibleGroups(
  services: ServiceRegistry,
  engine: AgentEngineWithTasks,
): ReturnType<NonNullable<AgentEngineWithTasks['listTaskGroups']>> {
  const groups = (engine.listTaskGroups?.() ?? []).filter((g) => g.hidden !== true);
  return withGroupRuntime(services, engine, groups);
}

/** 某主对话的侧边对话元数据（缺失能力/无数据统一返回 []） */
function sideChatsOf(engine: AgentEngineWithTasks, parentId: string): SideChatMeta[] {
  return (engine.listSideChats?.(parentId) ?? []).map((tk) => toSideChatMeta(tk, parentId));
}

/** 给任务补上后端权威运行/错误态（列表、全量快照、重排响应统一口径） */
function enrichTasks<T extends { id: string; sessionId?: string }>(
  services: ServiceRegistry,
  engine: AgentEngineWithTasks,
  tasks: T[],
): Array<T & { running: boolean; error: boolean; sideChats: SideChatMeta[] }> {
  const server = services.tryResolve<{ isSessionRunning?: (sid: string) => boolean }>(
    ServiceNames.SERVER_INSTANCE,
  );
  return tasks.map((tk) => {
    const sid = tk.sessionId ?? tk.id;
    const running = server?.isSessionRunning?.(sid) ?? false;
    return {
      ...tk,
      running,
      error: running ? false : Boolean(engine.getSessionLastError?.(sid)),
      sideChats: sideChatsOf(engine, tk.id),
    };
  });
}

/** 广播完整任务 + 分组快照（分组增删 / 批量迁移等无法局部描述的场景） */
function broadcastTasksChanged(services: ServiceRegistry, engine: AgentEngineWithTasks): void {
  broadcastWS(services, {
    type: 'tasks.changed',
    payload: {
      tasks: enrichTasks(services, engine, visibleTasks(engine)),
      groups: visibleGroups(services, engine),
    },
  });
}

type AgentEngineWithTasks = AgentEngine & {
  listTasks?: () => Array<{
    id: string;
    title: string;
    groupId: string;
    createdAt: string;
    updatedAt: string;
    active?: boolean;
    sessionId?: string;
  }>;
  /** 按分组列出任务（组内排序，可分页）；侧边栏按分组按需加载 */
  listTasksInGroup?: (
    groupId: string,
    opts?: { limit?: number; offset?: number },
  ) => {
    tasks: Array<{
      id: string;
      title: string;
      groupId: string;
      createdAt: string;
      updatedAt: string;
      active?: boolean;
      sessionId?: string;
    }>;
    total: number;
  };
  getTask?: (id: string) => {
    id: string;
    title: string;
    groupId: string;
    createdAt: string;
    updatedAt: string;
    active?: boolean;
    sessionId?: string;
  } | null;
  createTask?: (
    title: string,
    groupId?: string,
    id?: string,
  ) => {
    id: string;
    title: string;
    groupId: string;
    createdAt: string;
    updatedAt: string;
    active?: boolean;
    sessionId?: string;
  };
  updateTask?: (
    id: string,
    patch: { title?: string; groupId?: string },
  ) => {
    id: string;
    title: string;
    groupId: string;
    createdAt: string;
    updatedAt: string;
    active?: boolean;
    sessionId?: string;
  } | null;
  deleteTask?: (id: string) => boolean;
  reorderTasks?: (taskIds: string[]) => boolean;
  /** 会话最近一次 run 的错误（任务/分组错误态事实源） */
  getSessionLastError?: (id: string) => { message: string; at: string } | undefined;
  /** 异步确保会话从磁盘加载 */
  ensureSessionLoaded?: (id: string) => Promise<void>;
  /** 某主对话下的侧边对话任务（隐藏 sidechat 分组；createdAt 升序） */
  listSideChats?: (parentId: string) => SideChatTaskLike[];
  listTaskGroups?: () => Array<{
    id: string;
    name: string;
    expanded?: boolean;
    taskCount?: number;
    source?: 'folder' | 'manual';
    dir?: string;
    hidden?: boolean;
    runningSessionIds?: string[];
    errorSessionIds?: string[];
  }>;
  createTaskGroup?: (
    name: string,
    source?: 'folder' | 'manual',
    opts?: { id?: string; dir?: string; hidden?: boolean },
  ) => {
    id: string;
    name: string;
    expanded?: boolean;
    taskCount?: number;
    source?: 'folder' | 'manual';
    dir?: string;
    hidden?: boolean;
  };
  updateTaskGroup?: (
    id: string,
    patch: { name?: string; expanded?: boolean },
  ) => {
    id: string;
    name: string;
    expanded?: boolean;
    taskCount?: number;
  } | null;
  deleteTaskGroup?: (id: string, opts?: { moveTasksTo?: string; deleteTasks?: boolean }) => boolean;
  getHistory?: (id: string) => unknown[];
  getPermissionMode?: (id: string) => 'ask' | 'auto' | 'skip' | undefined;
  getAutoModelState?: (id: string) => unknown;
  deleteSession?: (id: string) => void;
};

function resolveEngine(services: ServiceRegistry): AgentEngineWithTasks | null {
  return services.tryResolve<AgentEngineWithTasks>('agent.engine');
}

// ============================================================================
// 任务
// ============================================================================

/** 隐藏分组（subagent 衍生会话）不出现在侧边栏列表；直接访问 /api/tasks/:id 仍可用 */
function hiddenGroupIds(engine: AgentEngineWithTasks): Set<string> {
  const groups = engine.listTaskGroups?.() ?? [];
  return new Set(groups.filter((g) => g.hidden === true).map((g) => g.id));
}

export function createListTasksHandler(services: ServiceRegistry): RouteHandler {
  return async (req): Promise<HttpResponse> => {
    const engine = resolveEngine(services);
    if (engine) {
      // 分组索引后台构建：列表前等待就绪，避免首屏拿到不完整列表
      await (engine as unknown as { whenReady?: () => Promise<void> }).whenReady?.();
    }
    if (!engine) {
      // 503 语义：内核按序初始化，server 早于 agent 注册，启动窗口内引擎可能尚未就绪。
      // 此时必须返回可重试错误而非 200 空列表——否则前端会把「未就绪」当成「确实为空」，
      // 首屏侧边栏呈现空列表且不重试（需手动刷新才恢复）。
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    // 按分组查询：?groupId=<id>&limit=N&offset=M —— 侧边栏按分组按需加载（组内排序，可分页）。
    // 只返回该组任务（order asc → createdAt desc），total 为该组任务总数；
    // 不再有「跨分组全局排序的扁平分页」，故不会把某些分组（尤其各组 order=0 的任务）挤出分页外。
    const groupId =
      typeof req.query?.groupId === 'string' && req.query.groupId ? req.query.groupId : undefined;
    if (groupId) {
      const rawLimit = Number(req.query?.limit);
      const rawOffset = Number(req.query?.offset);
      const limit = Number.isInteger(rawLimit) && rawLimit > 0 ? rawLimit : undefined;
      const offset = Number.isInteger(rawOffset) && rawOffset > 0 ? rawOffset : 0;
      const { tasks, total } = engine.listTasksInGroup?.(groupId, { limit, offset }) ?? {
        tasks: [],
        total: 0,
      };
      const withRunning = enrichTasks(services, engine, tasks);
      return {
        status: 200,
        body: {
          tasks: withRunning,
          page: { total, limit, offset, hasMore: offset + withRunning.length < total },
        },
      };
    }
    // 全量（无 groupId）：分组 + 全部可见任务。供 SearchModal / WS 重连恢复 / 既有文档契约使用。
    const all = enrichTasks(services, engine, visibleTasks(engine));
    return { status: 200, body: { groups: visibleGroups(services, engine), tasks: all } };
  };
}

/**
 * 目录名 → folder 分组（与前端发消息 / MCP 派发同一规则）：
 * 按名大小写不敏感复用已有分组，不存在则新建 source='folder'（空组由 task-store 自动销毁）。
 */
function resolveFolderGroup(
  engine: AgentEngineWithTasks,
  groupName: string,
): { id: string; name: string; source?: 'folder' | 'manual' } | undefined {
  try {
    const found = engine
      .listTaskGroups?.()
      .find((g) => g.name.toLowerCase() === groupName.toLowerCase());
    if (found) return found;
    return engine.createTaskGroup?.(groupName, 'folder');
  } catch {
    // 分组解析失败：任务落默认分组，不阻断创建
    return undefined;
  }
}

export function createCreateTaskHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const engine = resolveEngine(services);
    if (!engine?.createTask) {
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    const body = (req.body ?? {}) as {
      title?: string;
      groupId?: string;
      deriveGroupName?: string;
      id?: string;
    };
    if (!body.title) {
      return { status: 400, body: { error: ErrorCode.TASK_TITLE_REQUIRED } };
    }
    // deriveGroupName：工作目录名 → 服务端按目录归类建组（前端免一次「查组/建组」串行往返，
    // 发送新任务从 2-3 次请求降到 1 次）。groupId 显式指定优先。
    let groupId = body.groupId;
    let group: { id: string; name: string; source?: 'folder' | 'manual' } | undefined;
    if (!groupId && typeof body.deriveGroupName === 'string' && body.deriveGroupName.trim()) {
      group = resolveFolderGroup(engine, body.deriveGroupName.trim());
      groupId = group?.id;
    }
    const task = engine.createTask(body.title, groupId, body.id);
    const taskWithSideChats = { ...task, sideChats: sideChatsOf(engine, task.id) };
    // 分组必须随任务一起下发：否则前端拿到 groupId 却没有对应分组，任务行不会渲染
    // （默认分组 / 无 deriveGroupName 的创建路径尤其明显）。
    const resolvedGroup =
      group ?? engine.listTaskGroups?.().find((g) => g.id === task.groupId && g.hidden !== true);
    broadcastWS(services, {
      type: 'task.created',
      payload: { task: taskWithSideChats, ...(resolvedGroup ? { group: resolvedGroup } : {}) },
    });
    return {
      status: 201,
      body: { task: taskWithSideChats, ...(resolvedGroup ? { group: resolvedGroup } : {}) },
    };
  };
}

export function createGetTaskHandler(services: ServiceRegistry, env: Environment): RouteHandler {
  return async (_req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const id = params?.id;
    if (!id) {
      return { status: 400, body: { error: ErrorCode.TASK_ID_REQUIRED } };
    }
    const engine = resolveEngine(services);
    if (!engine?.getTask) {
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    await engine.ensureSessionLoaded?.(id);
    const task = engine.getTask(id);
    if (!task) {
      return { status: 404, body: { error: ErrorCode.TASK_NOT_FOUND } };
    }

    // 消息历史
    const history = engine.getHistory?.(id) ?? [];

    // todos（会话级存储：读该 session 的独立文件）
    const todoStore = readSessionTodoStore(getSessionTodoPath(env, id));
    const todos = todoStore.items;

    // contextFiles（暂为空，阶段 5.1 由工具执行轨迹回填）
    const contextFiles: Array<{ path: string; tokens?: number; reason?: string }> = [];

    // 会话级权限模式（前端刷新后恢复 PermissionModeSelector 徽章）
    const permissionMode = engine.getPermissionMode?.(id) ?? undefined;
    // 会话级自动选模状态（前端刷新后恢复选择器 Switch / 已选模型）
    const autoModel = engine.getAutoModelState?.(id) ?? undefined;

    return {
      status: 200,
      body: {
        task: { ...task, sideChats: sideChatsOf(engine, task.id) },
        messages: history,
        todos,
        contextFiles,
        ...(permissionMode ? { permissionMode } : {}),
        ...(autoModel ? { autoModel } : {}),
      },
    };
  };
}

export function createUpdateTaskHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const id = params?.id;
    if (!id) {
      return { status: 400, body: { error: ErrorCode.TASK_ID_REQUIRED } };
    }
    const engine = resolveEngine(services);
    if (!engine?.updateTask) {
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    const body = (req.body ?? {}) as { title?: string; groupId?: string };
    const task = engine.updateTask(id, body);
    if (!task) {
      return { status: 404, body: { error: ErrorCode.TASK_NOT_FOUND } };
    }
    const taskWithSideChats = { ...task, sideChats: sideChatsOf(engine, task.id) };
    // 移组可能触发空分组自动销毁 → 一并广播分组列表
    broadcastWS(services, {
      type: 'task.updated',
      payload: { taskId: taskWithSideChats.id, task: taskWithSideChats },
    });
    broadcastWS(services, {
      type: 'task-groups.changed',
      payload: { groups: visibleGroups(services, engine) },
    });
    return { status: 200, body: taskWithSideChats };
  };
}

export function createDeleteTaskHandler(services: ServiceRegistry): RouteHandler {
  return async (_req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const id = params?.id;
    if (!id) {
      return { status: 400, body: { error: ErrorCode.TASK_ID_REQUIRED } };
    }
    const engine = resolveEngine(services);
    if (!engine?.deleteTask) {
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    // 先删 session 再删 task：session 文件路径按任务总管索引解析分组目录，
    // 任务元信息先删会导致索引失效（只能兜底扫描），先删 session 路径即精确命中
    engine.deleteSession?.(id);
    // 解除该会话及其侧边对话的实时文件监控（任务删除后不再记录外部变更）
    try {
      const filesys = services.tryResolve<FilesysService>(ServiceNames.FILESYS);
      filesys?.unwatchSession(id);
      for (const sideChat of engine.listSideChats?.(id) ?? []) {
        filesys?.unwatchSession(sideChat.id);
      }
    } catch {
      // filesys 未注册/异常不影响任务删除
    }
    const deleted = engine.deleteTask(id);
    if (!deleted) {
      return { status: 404, body: { error: ErrorCode.TASK_NOT_FOUND } };
    }
    // 删除可能触发空分组自动销毁 → 一并广播分组列表
    broadcastWS(services, { type: 'task.deleted', payload: { taskId: id } });
    broadcastWS(services, {
      type: 'task-groups.changed',
      payload: { groups: visibleGroups(services, engine) },
    });
    return { status: 200, body: { deleted: true } };
  };
}

/**
 * PUT /api/tasks/reorder —— 按给定 id 顺序重排任务 order（分组内排序持久化）。
 * body: { taskIds: string[] }
 */
export function createReorderTasksHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const body = (req.body ?? {}) as { taskIds?: string[] };
    if (!body.taskIds || !Array.isArray(body.taskIds) || body.taskIds.length === 0) {
      return { status: 400, body: { error: ErrorCode.TASK_IDS_ARRAY_REQUIRED } };
    }
    const engine = resolveEngine(services);
    if (!engine?.reorderTasks) {
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    const ok = engine.reorderTasks(body.taskIds);
    if (!ok) {
      return { status: 400, body: { error: ErrorCode.SOME_TASK_NOT_FOUND } };
    }
    // 顺序是全局信息，广播完整可见列表（拖拽一次 = 一次广播，低频）
    const tasks = enrichTasks(services, engine, visibleTasks(engine));
    broadcastWS(services, { type: 'tasks.reordered', payload: { tasks } });
    return { status: 200, body: { reordered: true, tasks } };
  };
}

// ============================================================================
// 分组
// ============================================================================

export function createListTaskGroupsHandler(services: ServiceRegistry): RouteHandler {
  return async (): Promise<HttpResponse> => {
    const engine = resolveEngine(services);
    if (!engine) {
      // 同 createListTasksHandler：引擎未就绪时返回可重试错误
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    await (engine as unknown as { whenReady?: () => Promise<void> }).whenReady?.();
    // runningSessionIds：折叠分组不加载任务，前端仍需展示组级运行转圈
    return { status: 200, body: { groups: visibleGroups(services, engine) } };
  };
}

export function createCreateTaskGroupHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const engine = resolveEngine(services);
    if (!engine?.createTaskGroup) {
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    const body = (req.body ?? {}) as { name?: string; source?: 'folder' | 'manual' };
    if (!body.name) {
      return { status: 400, body: { error: ErrorCode.TASK_NAME_REQUIRED } };
    }
    const group = engine.createTaskGroup(body.name, body.source);
    broadcastWS(services, {
      type: 'task-groups.changed',
      payload: { groups: visibleGroups(services, engine) },
    });
    return { status: 201, body: group };
  };
}

export function createUpdateTaskGroupHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const id = params?.id;
    if (!id) {
      return { status: 400, body: { error: ErrorCode.GROUP_ID_REQUIRED } };
    }
    const engine = resolveEngine(services);
    if (!engine?.updateTaskGroup) {
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    const body = (req.body ?? {}) as { name?: string; expanded?: boolean };
    const group = engine.updateTaskGroup(id, body);
    if (!group) {
      return { status: 404, body: { error: ErrorCode.GROUP_NOT_FOUND } };
    }
    broadcastWS(services, {
      type: 'task-groups.changed',
      payload: { groups: visibleGroups(services, engine) },
    });
    return { status: 200, body: group };
  };
}

export function createDeleteTaskGroupHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const id = params?.id;
    if (!id) {
      return { status: 400, body: { error: ErrorCode.GROUP_ID_REQUIRED } };
    }
    const engine = resolveEngine(services);
    if (!engine?.deleteTaskGroup) {
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    const body = (req.body ?? {}) as { moveTasksTo?: string; deleteTasks?: boolean };
    const deleted = engine.deleteTaskGroup(id, {
      moveTasksTo: body.moveTasksTo,
      deleteTasks: body.deleteTasks,
    });
    if (!deleted) {
      return {
        status: 404,
        body: { error: ErrorCode.GROUP_NOT_FOUND_OR_DEFAULT },
      };
    }
    // 组内任务可能被迁移或批量删除 → 广播完整任务 + 分组快照
    broadcastTasksChanged(services, engine);
    return { status: 200, body: { deleted: true } };
  };
}
