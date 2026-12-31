// src/modules/server/routes/bootstrap.test.ts
import { describe, expect, test } from 'bun:test';

import type { ConfigService, Environment, ServiceRegistry } from '../../../core/types';
import { ServiceNames } from '../../../core/types';
import type { HttpRequest } from '../types';
import {
  BOOTSTRAP_PARTS,
  type BootstrapPart,
  type BootstrapResponseBody,
  createBootstrapHandler,
  parseBootstrapParts,
} from './bootstrap';

interface FakeServicesOptions {
  includeAgents?: boolean;
  taskReady?: boolean;
  skillsReady?: boolean;
  commandsReady?: boolean;
}

function makeConfig(): ConfigService {
  const app = { security: { authToken: 'secret-token' }, server: { port: 7766 } };
  const api = { providers: [{ id: 'p1', apiKey: 'secret-key' }] };
  return {
    getAppConfig: () => app,
    getApiConfig: () => api,
  } as unknown as ConfigService;
}

function makeEnv(): Environment {
  return {
    packageRoot: '/nonexistent-moss-package',
    dataDir: '/nonexistent-moss-data',
  } as unknown as Environment;
}

function makeServices(opts: FakeServicesOptions = {}): ServiceRegistry {
  const map = new Map<string, unknown>();
  map.set(ServiceNames.TOOL_REGISTRY, {
    list: () => [
      {
        name: 'read',
        description: 'Read file',
        icon: 'FileText',
        source: 'builtin',
        annotations: {},
      },
    ],
    isEnabled: () => true,
  });
  map.set('skill.registry', {
    list: () => [
      { name: 's1', description: 'Skill 1', prompt: 'do it', sourceFile: '/tmp/s1/SKILL.md' },
    ],
    isEnabled: () => true,
    isReady: () => opts.skillsReady !== false,
    whenReady: async () => {},
  });
  map.set('command.registry', {
    list: () => [{ name: 'c1', description: 'Cmd', prompt: 'run', sourceFile: '/tmp/c1.md' }],
    isEnabled: () => true,
    isReady: () => opts.commandsReady !== false,
    whenReady: async () => {},
  });
  map.set(ServiceNames.WORKSPACE_REGISTRY, {
    list: () => [],
    rescan: () => {},
    rescanAsync: async () => {},
  });
  if (opts.includeAgents !== false) {
    map.set(ServiceNames.AGENT_REGISTRY, {
      list: () => [{ id: 'agent', name: 'Agent', builtIn: true, default: true }],
      getDefault: () => ({ id: 'agent' }),
    });
  }
  map.set(ServiceNames.AGENT_ENGINE, {
    isReady: () => opts.taskReady !== false,
    whenReady: async () => {},
    listTaskGroups: () => [{ id: 'default', name: '默认任务', expanded: true }],
    listTasks: () => [],
  });
  return {
    tryResolve: <T>(name: string): T | null => (map.get(name) as T | undefined) ?? null,
    list: () => [...map.keys()],
  } as unknown as ServiceRegistry;
}

function makeReq(parts?: string): HttpRequest {
  return {
    method: 'GET',
    url: parts ? `/api/bootstrap?parts=${parts}` : '/api/bootstrap',
    path: '/api/bootstrap',
    query: parts ? { parts } : {},
    headers: {},
    body: null,
    rawBody: '',
  };
}

describe('parseBootstrapParts', () => {
  test('缺省/空值返回全部 part，去重并保持输入顺序', () => {
    expect(parseBootstrapParts(undefined)).toEqual([...BOOTSTRAP_PARTS]);
    expect(parseBootstrapParts('')).toEqual([...BOOTSTRAP_PARTS]);
    expect(parseBootstrapParts('tools, config,tools')).toEqual(['tools', 'config']);
  });

  test('非法 part 返回 null', () => {
    expect(parseBootstrapParts('config,unknown')).toBeNull();
  });
});

describe('createBootstrapHandler', () => {
  test('全量成功：字段与单端点一致且配置脱敏', async () => {
    const handler = createBootstrapHandler(makeServices(), makeConfig(), makeEnv());
    const resp = await handler(makeReq());
    expect(resp.status).toBe(200);
    const body = resp.body as BootstrapResponseBody;
    expect(body.ok).toBe(true);
    expect(Object.keys(body.failures)).toHaveLength(0);
    expect((body.config as { security: { authToken: string } }).security.authToken).toBe('');
    expect((body.apiConfig as { providers: Array<{ apiKey: string }> }).providers[0]?.apiKey).toBe(
      '',
    );
    expect((body.tools as { tools: unknown[] }).tools).toHaveLength(1);
    expect((body.skills as { skills: unknown[] }).skills).toHaveLength(1);
    expect((body.agents as { agents: unknown[] }).agents).toHaveLength(1);
    expect((body.workspaces as { workspaces: unknown[] }).workspaces).toEqual([]);
    expect((body.commands as { commands: unknown[] }).commands).toHaveLength(1);
    expect((body.taskGroups as { groups: unknown[] }).groups).toHaveLength(1);
    expect(Object.keys(body.timings).sort()).toEqual([...BOOTSTRAP_PARTS].sort());
  });

  test('parts 过滤只返回请求字段', async () => {
    const handler = createBootstrapHandler(makeServices(), makeConfig(), makeEnv());
    const resp = await handler(makeReq('config,tools'));
    expect(resp.status).toBe(200);
    const body = resp.body as BootstrapResponseBody;
    expect(body.config).toBeDefined();
    expect(body.tools).toBeDefined();
    expect(body.apiConfig).toBeUndefined();
    expect(body.skills).toBeUndefined();
    expect(Object.keys(body.timings).sort()).toEqual(['config', 'tools']);
  });

  test('非法 parts 返回 400', async () => {
    const handler = createBootstrapHandler(makeServices(), makeConfig(), makeEnv());
    const resp = await handler(makeReq('config,bad'));
    expect(resp.status).toBe(400);
  });

  test('可选 part 缺失/未就绪不阻塞其他 part，且 agents 不返回空成功', async () => {
    const services = makeServices({ includeAgents: false, taskReady: false });
    const handler = createBootstrapHandler(services, makeConfig(), makeEnv());
    const resp = await handler(makeReq());
    expect(resp.status).toBe(200);
    const body = resp.body as BootstrapResponseBody;
    expect(body.ok).toBe(false);
    expect(body.config).toBeDefined();
    expect(body.tools).toBeDefined();
    expect(body.agents).toBeUndefined();
    expect(body.taskGroups).toBeUndefined();
    expect(body.failures.agents?.status).toBe(503);
    expect(body.failures.taskGroups?.status).toBe(503);
    expect(body.failures.agents?.error).toBe('AGENT_REGISTRY_UNAVAILABLE');
    expect(body.failures.taskGroups?.error).toBe('AGENT_ENGINE_NOT_READY');
  });

  test('技能/命令未就绪返回 503 失败而非空列表', async () => {
    const services = makeServices({ skillsReady: false, commandsReady: false });
    const handler = createBootstrapHandler(services, makeConfig(), makeEnv());
    const resp = await handler(makeReq());
    expect(resp.status).toBe(200);
    const body = resp.body as BootstrapResponseBody;
    expect(body.ok).toBe(false);
    expect(body.skills).toBeUndefined();
    expect(body.commands).toBeUndefined();
    expect(body.failures.skills?.status).toBe(503);
    expect(body.failures.commands?.status).toBe(503);
    expect(body.failures.skills?.error).toBe('SKILL_REGISTRY_NOT_READY');
    expect(body.failures.commands?.error).toBe('COMMAND_REGISTRY_NOT_READY');
    // 其他 part 不受影响
    expect(body.tools).toBeDefined();
    expect(body.config).toBeDefined();
  });

  test('核心 config 失败返回 503 且保留其他 part', async () => {
    const config = {
      getAppConfig: () => {
        throw new Error('config broken');
      },
      getApiConfig: () => ({ providers: [] }),
    } as unknown as ConfigService;
    const handler = createBootstrapHandler(makeServices(), config, makeEnv());
    const resp = await handler(makeReq('config,tools'));
    expect(resp.status).toBe(503);
    const body = resp.body as BootstrapResponseBody;
    expect(body.ok).toBe(false);
    expect(body.failures.config?.status).toBe(500);
    expect(body.tools).toBeDefined();
  });

  test('请求的 part 列表类型安全（编译期）', () => {
    const part: BootstrapPart = 'taskGroups';
    expect(part).toBe('taskGroups');
  });
});
