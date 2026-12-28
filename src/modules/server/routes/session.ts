// src/modules/server/routes/session.ts
// 会话管理路由：GET /api/session（列出）、GET /api/session/:id（历史，支持分页）、
//                GET /api/session/:id/state（状态快照）、DELETE /api/session/:id

import { ErrorCode } from '../../../core/error-codes';
import type { ServiceRegistry } from '../../../core/types';
import { ServiceNames } from '../../../core/types';
import type { AgentEngine } from '../../contracts';
import type { AskQuestion } from '../../tools/types';
import type { HttpRequest, HttpResponse, RouteHandler } from '../types';
import { lightenHistoryMessages } from './history-light';

/** 引擎扩展面（可选能力；未实现时安全降级） */
type AgentEngineExt = AgentEngine & {
  getHistory?: (id: string) => unknown[];
  getHistoryPage?: (
    id: string,
    opts?: { limit?: number; before?: number; after?: number },
  ) => {
    messages: unknown[];
    total: number;
    oldestIndex: number;
    newestIndex: number;
    hasMoreBefore: boolean;
  };
  getLiveDraft?: (id: string) => unknown;
  getPermissionMode?: (id: string) => 'ask' | 'auto' | 'skip' | undefined;
  getAutoModelState?: (id: string) => unknown;
  getRunPhase?: (id: string) => 'selecting-model' | 'responding' | undefined;
  setSessionAutoModel?: (id: string, enabled: boolean) => unknown;
  getLastRunStats?: (id: string) => unknown;
  getSessionLastError?: (id: string) => { message: string; at: string } | undefined;
  getToolResult?: (
    id: string,
    toolCallId: string,
  ) => { content: string; isError?: boolean; metadata?: Record<string, unknown> } | null;
  /** 全量用户提问节点（对话导航；不受分页影响） */
  getUserNodes?: (id: string) => Array<{ id: string; index: number; label: string }>;
  getPendingAsks?: (id: string) => Array<{
    toolCallId: string;
    sessionId: string;
    payload: { questions: AskQuestion[] };
  }>;
  getPendingConfirms?: (id: string) => Array<{
    toolCallId: string;
    sessionId: string;
    question: string;
    ruleSuggestion?: string;
  }>;
  /** 异步确保会话从磁盘加载（避免首屏同步读大文件阻塞事件循环） */
  ensureSessionLoaded?: (id: string) => Promise<void>;
};

/** 解析非负整数字符串（非法/缺省返回 undefined） */
function toIndex(raw: string | undefined): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
}

export function createListSessionsHandler(services: ServiceRegistry): RouteHandler {
  return async (): Promise<HttpResponse> => {
    const agent = services.tryResolve<
      AgentEngine & { listSessions?: () => unknown[]; whenReady?: () => Promise<void> }
    >('agent.engine');
    if (!agent?.listSessions) {
      // 503 语义：agent 模块晚于 server 初始化，启动窗口内引擎可能尚未注册。
      // 返回可重试错误而非 200 空列表，避免前端把「未就绪」当成「无会话」而不再重试。
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    // 磁盘索引在后台异步构建：列表请求等待就绪，绝不返回「不完整的空列表」
    await agent.whenReady?.();
    return { status: 200, body: { sessions: agent.listSessions() } };
  };
}

/**
 * 切换会话级自动选模模式（选择器内"自动"Switch）。
 * PUT /api/sessions/:id/model-mode  body: { mode: 'auto' | 'manual' }
 */
export function createSetSessionModelModeHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const sessionId = params?.id;
    if (!sessionId) {
      return { status: 400, body: { error: ErrorCode.SESSION_ID_REQUIRED } };
    }
    const body = (req.body ?? {}) as { mode?: unknown };
    const mode = body.mode === 'auto' || body.mode === 'manual' ? body.mode : null;
    if (!mode) {
      return { status: 400, body: { error: 'MODE_MUST_BE_AUTO_OR_MANUAL' } };
    }
    const engine = services.tryResolve<AgentEngineExt>('agent.engine');
    if (!engine?.setSessionAutoModel) {
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    const state = engine.setSessionAutoModel(sessionId, mode === 'auto');
    if (!state) {
      return { status: 404, body: { error: ErrorCode.TASK_NOT_FOUND } };
    }
    return { status: 200, body: { autoModel: state } };
  };
}

/**
 * 按需思维链翻译：POST /api/session/:id/thinking/translate
 */
export function createTranslateThinkingHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const sessionId = params?.id;
    if (!sessionId) {
      return { status: 400, body: { error: ErrorCode.SESSION_ID_REQUIRED } };
    }
    const body = (req.body ?? {}) as { messageId?: unknown; index?: unknown };
    const messageId = typeof body.messageId === 'string' ? body.messageId.trim() : '';
    if (!messageId) {
      return { status: 400, body: { error: 'messageId is required' } };
    }
    const engine = services.tryResolve<
      AgentEngine & {
        translateThinking?: (sid: string, key: string, index?: number) => Promise<unknown>;
      }
    >('agent.engine');
    if (!engine?.translateThinking) {
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    const index =
      typeof body.index === 'number' && Number.isFinite(body.index) && body.index >= 0
        ? Math.floor(body.index)
        : undefined;
    const result = (await engine.translateThinking(sessionId, messageId, index)) as
      { started: true } | { cached: true; translation: string; lang: string } | { error: string };
    if ('error' in result) {
      const status = result.error === 'not-found' ? 404 : 400;
      return { status, body: { error: result.error } };
    }
    if ('cached' in result) {
      return { status: 200, body: result };
    }
    return { status: 202, body: result };
  };
}

export function createDeleteSessionHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const sessionId = params?.id ?? (req.body as { sessionId?: string } | null)?.sessionId;
    if (!sessionId) {
      return { status: 400, body: { error: ErrorCode.SESSION_ID_REQUIRED } };
    }
    const agent = services.tryResolve<AgentEngine & { deleteSession?: (id: string) => void }>(
      'agent.engine',
    );
    agent?.deleteSession?.(sessionId);
    // 联动清理该会话的持久终端（终端本体在后端进程内存，避免删除会话后残留）
    try {
      const terminals = services.tryResolve<{ disposeSession?: (sid: string) => void }>(
        ServiceNames.TERMINAL,
      );
      terminals?.disposeSession?.(sessionId);
    } catch {
      // 终端服务未注册：忽略
    }
    return { status: 200, body: { deleted: true, sessionId } };
  };
}

/**
 * 会话历史。
 * - 无分页参数：全量返回（保持旧调用方零改动）
 * - limit：最新 limit 条（首屏）
 * - limit + before：index < before 的区间（上滑加载更早）
 * - limit + after：index > after 的区间（断线/完成后的尾部补齐）
 * 分页时每条消息附带绝对 index，并返回 page 元数据（total / 区间 / 是否还有更早）。
 */
export function createSessionHistoryHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const sessionId = params?.id;
    if (!sessionId) {
      return { status: 400, body: { error: ErrorCode.SESSION_ID_REQUIRED } };
    }
    const agent = services.tryResolve<AgentEngineExt>('agent.engine');
    if (!agent?.getHistory) {
      // 503 语义：引擎未就绪（启动窗口）→ 可重试错误，避免前端误判为「该会话没有消息」
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    // 异步读盘：长会话 JSON/journal 读取不阻塞事件循环
    await agent.ensureSessionLoaded?.(sessionId);

    const limit = toIndex(req.query?.limit);
    const before = toIndex(req.query?.before);
    const after = toIndex(req.query?.after);
    const paged = limit !== undefined || before !== undefined || after !== undefined;

    let messages: unknown[];
    let page: unknown;
    if (paged && agent.getHistoryPage) {
      const result = agent.getHistoryPage(sessionId, {
        ...(limit !== undefined ? { limit: limit === 0 ? 1 : limit } : {}),
        ...(before !== undefined ? { before } : {}),
        ...(after !== undefined ? { after } : {}),
      });
      messages = result.messages;
      page = {
        total: result.total,
        oldestIndex: result.oldestIndex,
        newestIndex: result.newestIndex,
        hasMoreBefore: result.hasMoreBefore,
      };
    } else {
      messages = agent.getHistory(sessionId);
    }

    // 分页读取（首屏 / 上滑加载 / 尾部补齐）统一返回轻量工具结果：完整正文与 IntelligentUI spec
    // 在卡片展开时才按 toolCallId 拉取。after 尾部补齐同样轻量化——长任务期间单页工具结果
    // 可达数 MB，整包序列化/传输/解析会同时阻塞后端事件循环与前端主线程（断联与 syncing 卡死根因）。
    if (paged) {
      messages = lightenHistoryMessages(messages);
    }

    // 会话级权限模式（前端刷新后恢复 PermissionModeSelector 徽章）
    const permissionMode = agent.getPermissionMode?.(sessionId) ?? undefined;
    // 会话级自动选模状态（前端刷新后恢复选择器 Switch / 已选模型）
    const autoModel = agent.getAutoModelState?.(sessionId) ?? undefined;
    // 最近一次 run 统计（前端刷新后恢复中控台指标栏）
    const lastRunStats = agent.getLastRunStats?.(sessionId) ?? undefined;
    return {
      status: 200,
      body: {
        sessionId,
        messages,
        ...(page ? { page } : {}),
        ...(permissionMode ? { permissionMode } : {}),
        ...(autoModel ? { autoModel } : {}),
        ...(lastRunStats ? { lastRunStats } : {}),
      },
    };
  };
}

/**
 * 对话节点列表：GET /api/session/:id/nodes
 * 返回全部用户提问（id 与前端消息 itemKey 同口径），供右侧节点导航使用；
 * 不受分页影响 —— 懒加载只加载了末页时，早期节点仍完整可见并可跳转。
 */
export function createSessionNodesHandler(services: ServiceRegistry): RouteHandler {
  return async (_req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const sessionId = params?.id;
    if (!sessionId) {
      return { status: 400, body: { error: ErrorCode.SESSION_ID_REQUIRED } };
    }
    const agent = services.tryResolve<AgentEngineExt>('agent.engine');
    if (!agent?.getUserNodes) {
      // 与其它会话路由同约定：内核启动窗口返回可重试的 503
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    await agent.ensureSessionLoaded?.(sessionId);
    return { status: 200, body: { sessionId, nodes: agent.getUserNodes(sessionId) } };
  };
}

/**
 * 单个工具结果（按需加载）：GET /api/session/:id/tool-result?toolCallId=...
 * 分页历史只给轻量投影；WebUI 展开工具卡时用本接口拿完整正文与 metadata。
 */
export function createSessionToolResultHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const sessionId = params?.id;
    const toolCallId = req.query?.toolCallId;
    if (!sessionId || !toolCallId) {
      return { status: 400, body: { error: 'sessionId and toolCallId are required' } };
    }
    const agent = services.tryResolve<AgentEngineExt>('agent.engine');
    if (!agent?.getToolResult) {
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    await agent.ensureSessionLoaded?.(sessionId);
    const result = agent.getToolResult(sessionId, toolCallId);
    if (!result) {
      return { status: 404, body: { error: 'tool result not found', sessionId, toolCallId } };
    }
    return { status: 200, body: { sessionId, toolCallId, result } };
  };
}

/**
 * 会话状态快照：刷新 / 重连后一次请求把「不丢状态」所需的信息全部取回。
 * running 为后端权威运行态（含 automation / MCP 等外部注册的 run），
 * liveDraft 为进行中的半截流式回复（含 messageId 与长度，前端据此续接 offset）。
 * 与 WS `session.subscribed` 的 payload 同构，两条恢复路径语义一致。
 */
export function createSessionStateHandler(services: ServiceRegistry): RouteHandler {
  return async (_req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const sessionId = params?.id;
    if (!sessionId) {
      return { status: 400, body: { error: ErrorCode.SESSION_ID_REQUIRED } };
    }
    const agent = services.tryResolve<AgentEngineExt>('agent.engine');
    if (!agent) {
      // 503 语义：引擎未就绪（启动窗口）→ 可重试错误。
      // 若返回 200 空快照，前端会把「未就绪」当成「无消息/无运行态」并置 loaded=true，不再重试。
      return { status: 503, body: { error: ErrorCode.AGENT_ENGINE_UNAVAILABLE } };
    }
    await agent.ensureSessionLoaded?.(sessionId);

    let running = false;
    try {
      const server = services.tryResolve<{ isSessionRunning?: (sid: string) => boolean }>(
        ServiceNames.SERVER_INSTANCE,
      );
      running = server?.isSessionRunning?.(sessionId) ?? false;
    } catch {
      running = false;
    }

    let totalMessages = 0;
    let newestIndex = -1;
    try {
      const page = agent?.getHistoryPage?.(sessionId, { limit: 1 });
      totalMessages = page?.total ?? 0;
      newestIndex = page?.newestIndex ?? -1;
    } catch {
      // 会话不存在：空态
    }

    let liveDraft: unknown = null;
    try {
      liveDraft = agent?.getLiveDraft?.(sessionId) ?? null;
    } catch {
      liveDraft = null;
    }

    const pendingAsks = (agent?.getPendingAsks?.(sessionId) ?? []).map((a) => ({
      toolCallId: a.toolCallId,
      sessionId: a.sessionId,
      questions: a.payload.questions,
    }));
    const pendingConfirms = (agent?.getPendingConfirms?.(sessionId) ?? []).map((c) => ({
      toolCallId: c.toolCallId,
      sessionId: c.sessionId,
      question: c.question,
      ruleSuggestion: c.ruleSuggestion,
    }));

    const permissionMode = agent?.getPermissionMode?.(sessionId) ?? undefined;
    const autoModel = agent?.getAutoModelState?.(sessionId) ?? undefined;
    const lastRunStats = agent?.getLastRunStats?.(sessionId) ?? undefined;
    // 运行中一律视为无错误：新 run 已开始，lastError 的持久化清空可能晚一个 tick
    const lastError = running ? undefined : agent?.getSessionLastError?.(sessionId);
    // 阶段仅运行中有意义（选择模型中 / 响应中）；供刷新/重连恢复占位文案
    const phase = running ? agent?.getRunPhase?.(sessionId) : undefined;

    return {
      status: 200,
      body: {
        sessionId,
        running,
        totalMessages,
        newestIndex,
        liveDraft,
        pendingAsks,
        pendingConfirms,
        ...(phase ? { phase } : {}),
        ...(permissionMode ? { permissionMode } : {}),
        ...(autoModel ? { autoModel } : {}),
        ...(lastRunStats ? { lastRunStats } : {}),
        ...(lastError ? { lastError } : {}),
      },
    };
  };
}
