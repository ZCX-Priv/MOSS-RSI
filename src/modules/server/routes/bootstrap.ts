// src/modules/server/routes/bootstrap.ts
// GET /api/bootstrap：首屏合并端点。
// 设计目标：
// - 复用现有单端点 handler（脱敏/字段/错误语义单一真相源），不复制业务实现；
// - 各 part 并行执行，单 part 失败/超时只记 failures，不拖垮其他 part；
// - agents/taskGroups 依赖 deferred 模块/后台索引：未就绪直接返回 503 失败，由前端回退单端点，
//   不在这里等待 whenReady，避免阻塞 config；
// - 不缓存整包响应（防止失效错误），只依赖底层不可变数据缓存。

import type { ConfigService, Environment, ServiceRegistry } from '../../../core/types';
import { ServiceNames } from '../../../core/types';
import type { HttpRequest, HttpResponse, RouteHandler } from '../types';
import { createListAgentsHandler } from './agents';
import { createListCommandsHandler } from './commands';
import { createGetApiConfigHandler, createGetAppConfigHandler } from './config';
import { createListSkillsHandler } from './skills';
import { createListTaskGroupsHandler } from './tasks';
import { createListToolsHandler } from './tools';
import { createListWorkspacesHandler } from './workspaces';

export const BOOTSTRAP_PARTS = [
  'config',
  'apiConfig',
  'tools',
  'skills',
  'agents',
  'workspaces',
  'commands',
  'taskGroups',
] as const;

export type BootstrapPart = (typeof BOOTSTRAP_PARTS)[number];

export interface BootstrapFailure {
  status: number;
  error?: string;
}

export interface BootstrapResponseBody {
  ok: boolean;
  generatedAt: number;
  config?: unknown;
  apiConfig?: unknown;
  tools?: unknown;
  skills?: unknown;
  agents?: unknown;
  workspaces?: unknown;
  commands?: unknown;
  taskGroups?: unknown;
  failures: Partial<Record<BootstrapPart, BootstrapFailure>>;
  timings: Partial<Record<BootstrapPart, number>>;
}

const PART_SET = new Set<string>(BOOTSTRAP_PARTS);
const PART_TIMEOUT_MS = 1500;

class BootstrapTimeoutError extends Error {
  constructor(part: BootstrapPart) {
    super(`bootstrap part timeout: ${part}`);
    this.name = 'BootstrapTimeoutError';
  }
}

/** 解析 ?parts=a,b,c；缺省/空值返回全部；非法返回 null */
export function parseBootstrapParts(raw: string | undefined): BootstrapPart[] | null {
  if (raw === undefined || raw.trim() === '') return [...BOOTSTRAP_PARTS];
  const parts: BootstrapPart[] = [];
  for (const token of raw.split(',')) {
    const name = token.trim();
    if (name === '') continue;
    if (!PART_SET.has(name)) return null;
    if (!parts.includes(name as BootstrapPart)) parts.push(name as BootstrapPart);
  }
  if (parts.length === 0) return [...BOOTSTRAP_PARTS];
  return parts;
}

function timeoutPromise<T>(promise: Promise<T>, ms: number, part: BootstrapPart): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new BootstrapTimeoutError(part)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, timeout]).finally(() => {
    if (timer !== null) clearTimeout(timer);
  });
}

function errorFromBody(body: unknown): string | undefined {
  if (body && typeof body === 'object' && 'error' in body) {
    const error = (body as { error?: unknown }).error;
    return typeof error === 'string' ? error : undefined;
  }
  return undefined;
}

function unavailable(error: string): HttpResponse {
  return { status: 503, body: { error } };
}

/**
 * 构造 bootstrap handler。
 * 每个 part 直接调用现有单端点 handler；缺失关键 registry 时返回 503 失败而非空成功。
 */
export function createBootstrapHandler(
  services: ServiceRegistry,
  config: ConfigService,
  env: Environment,
): RouteHandler {
  const listAgents = createListAgentsHandler(services);
  const listCommands = createListCommandsHandler(services);
  const listSkills = createListSkillsHandler(services, env);
  const listWorkspaces = createListWorkspacesHandler(services);
  const listTools = createListToolsHandler(services, config);
  const listTaskGroups = createListTaskGroupsHandler(services);
  const getAppConfig = createGetAppConfigHandler(config);
  const getApiConfig = createGetApiConfigHandler(config);

  const resolvePart = (part: BootstrapPart, req: HttpRequest): Promise<HttpResponse> => {
    switch (part) {
      case 'config':
        return Promise.resolve(getAppConfig(req));
      case 'apiConfig':
        return Promise.resolve(getApiConfig(req));
      case 'tools':
        if (!services.tryResolve(ServiceNames.TOOL_REGISTRY)) {
          return Promise.resolve(unavailable('TOOL_REGISTRY_UNAVAILABLE'));
        }
        return Promise.resolve(listTools(req));
      case 'skills': {
        const registry = services.tryResolve<{ isReady?: () => boolean }>('skill.registry');
        if (!registry) {
          return Promise.resolve(unavailable('SKILL_REGISTRY_UNAVAILABLE'));
        }
        // 后台播种未完成时不返回空列表（会被前端缓存）；前端会回退 /api/skills 等待就绪
        if (typeof registry.isReady === 'function' && !registry.isReady()) {
          return Promise.resolve(unavailable('SKILL_REGISTRY_NOT_READY'));
        }
        return Promise.resolve(listSkills(req));
      }
      case 'commands': {
        const registry = services.tryResolve<{ isReady?: () => boolean }>('command.registry');
        if (!registry) {
          return Promise.resolve(unavailable('COMMAND_REGISTRY_UNAVAILABLE'));
        }
        // 异步初始加载未完成时不返回空列表；前端回退 /api/commands 等待就绪
        if (typeof registry.isReady === 'function' && !registry.isReady()) {
          return Promise.resolve(unavailable('COMMAND_REGISTRY_NOT_READY'));
        }
        return Promise.resolve(listCommands(req));
      }
      case 'workspaces':
        return Promise.resolve(listWorkspaces(req));
      case 'agents':
        if (!services.tryResolve(ServiceNames.AGENT_REGISTRY)) {
          return Promise.resolve(unavailable('AGENT_REGISTRY_UNAVAILABLE'));
        }
        return Promise.resolve(listAgents(req));
      case 'taskGroups': {
        const engine = services.tryResolve<{ isReady?: () => boolean }>(ServiceNames.AGENT_ENGINE);
        if (!engine) return Promise.resolve(unavailable('AGENT_ENGINE_UNAVAILABLE'));
        // 未就绪不等待 whenReady：前端 useTasks 会回退 /api/task-groups（其本身等待并重试）
        if (typeof engine.isReady === 'function' && !engine.isReady()) {
          return Promise.resolve(unavailable('AGENT_ENGINE_NOT_READY'));
        }
        return Promise.resolve(listTaskGroups(req));
      }
    }
  };

  return async (req: HttpRequest): Promise<HttpResponse> => {
    const parts = parseBootstrapParts(req.query.parts);
    if (parts === null) {
      return { status: 400, body: { error: 'INVALID_BOOTSTRAP_PARTS' } };
    }
    // 合成干净的 GET 请求：避免 parts query 泄露给子 handler
    const partReq: HttpRequest = {
      method: 'GET',
      url: '/api/bootstrap',
      path: '/api/bootstrap',
      query: {},
      headers: req.headers,
      body: null,
      rawBody: '',
    };
    const failures: Partial<Record<BootstrapPart, BootstrapFailure>> = {};
    const timings: Partial<Record<BootstrapPart, number>> = {};
    const body: BootstrapResponseBody = {
      ok: true,
      generatedAt: Date.now(),
      failures,
      timings,
    };

    await Promise.all(
      parts.map(async (part) => {
        const startedAt = performance.now();
        try {
          const resp = await timeoutPromise(resolvePart(part, partReq), PART_TIMEOUT_MS, part);
          if (resp.status >= 200 && resp.status < 300) {
            (body as unknown as Record<string, unknown>)[part] = resp.body;
          } else {
            failures[part] = {
              status: resp.status,
              ...(errorFromBody(resp.body) ? { error: errorFromBody(resp.body) } : {}),
            };
          }
        } catch (err) {
          if (err instanceof BootstrapTimeoutError) {
            failures[part] = { status: 504, error: 'TIMEOUT' };
          } else {
            failures[part] = {
              status: 500,
              error: err instanceof Error ? err.message : String(err),
            };
          }
        } finally {
          timings[part] = Math.round((performance.now() - startedAt) * 10) / 10;
        }
      }),
    );

    body.ok = Object.keys(failures).length === 0;
    const coreFailed =
      (parts.includes('config') && failures.config !== undefined) ||
      (parts.includes('apiConfig') && failures.apiConfig !== undefined);
    return { status: coreFailed ? 503 : 200, body };
  };
}
