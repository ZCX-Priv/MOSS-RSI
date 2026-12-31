// src/modules/server/routes/workspaces.ts
// 工作台路由：市场列表 / 安装页详情 / 图标 / 按清单安装。
//
// 安装约定：
//   - 市场 Skill 调 installMarketSkill() 下载到 ~/.moss/skills/<name>；
//   - 本地 Skill 从工作台目录只读复制到 ~/.moss/skills/<name>，源目录不移动、不删除；
//   - 市场 MCP 调 McpMarketService.install() 写入 ~/.moss/mcps/<name>.json 并后台托管；
//   - 本地 MCP 读取工作台目录定义、合并凭证后写入 ~/.moss/mcps/<name>.json；
//   - 全部条目成功后写 .install.json；任一条失败则保留未安装状态，重试幂等。

import { cp, mkdir, readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';

import type {
  ConfigService,
  Environment,
  EventBus,
  Logger,
  ServiceRegistry,
} from '../../../core/types';
import { ServiceNames } from '../../../core/types';
import type { MCPManager } from '../../contracts';
import type {
  McpMarketDetail,
  McpMarketEnvField,
  McpMarketInstallOption,
  McpMarketService,
} from '../../mcp/market';
import { seedBuiltinAgentPromptsAsync } from '../../tools/shared/agent-seed';
import { installMarketSkill } from '../../tools/shared/skill-market';
import type { SkillRegistry } from '../../tools/shared/skill-registry';
import {
  WORKSPACE_ID_RE,
  type WorkspaceEntry,
  type WorkspaceMcpRef,
  type WorkspaceRegistry,
  type WorkspaceSkillRef,
} from '../../tools/shared/workspace-registry';
import type { HttpRequest, HttpResponse, RouteHandler } from '../types';

const MCP_NAME_RE = /^[a-zA-Z0-9_-]+$/;
const ENV_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const MAX_ENV_VALUE_CHARS = 8192;

interface WorkspaceSummaryBody {
  id: string;
  name: string;
  description: string;
  iconEmoji: string;
  iconVersion: number;
  order: number;
  version: string;
  installed: boolean;
  installedAt?: string;
  skillCount: number;
  mcpCount: number;
}

interface WorkspaceInstallResult {
  kind: 'skill' | 'mcp';
  name: string;
  ok: boolean;
  message?: string;
}

function resolveWorkspaceRegistry(services: ServiceRegistry): WorkspaceRegistry | null {
  return services.tryResolve<WorkspaceRegistry>(ServiceNames.WORKSPACE_REGISTRY);
}

function resolveSkillRegistry(services: ServiceRegistry): SkillRegistry | null {
  return services.tryResolve<SkillRegistry>(ServiceNames.SKILL_REGISTRY);
}

function resolveMcpManager(services: ServiceRegistry): MCPManager | null {
  return services.tryResolve<MCPManager>(ServiceNames.MCP_MANAGER);
}

function resolveMcpMarket(services: ServiceRegistry): McpMarketService | null {
  return services.tryResolve<McpMarketService>(ServiceNames.MCP_MARKET);
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function readId(params?: Record<string, string>): string {
  const id = params?.id ?? '';
  return WORKSPACE_ID_RE.test(id) ? id : '';
}

/** 解析工作台目录内的相对路径，拒绝越界与绝对路径 */
function resolveInside(root: string, relPath: string): string | null {
  const rel = relPath.trim();
  if (!rel || isAbsolute(rel)) return null;
  const target = resolve(root, ...rel.replace(/\\/g, '/').split('/').filter(Boolean));
  const back = relative(root, target);
  if (!back || back.startsWith('..') || isAbsolute(back)) return null;
  return target;
}

/** 工作台图标文件与版本（mtime）；缺失返回 version 0 */
async function readIconInfoAsync(
  entry: WorkspaceEntry,
): Promise<{ path: string; version: number }> {
  const path = join(entry.rootDir, 'icon.png');
  try {
    return { path, version: (await stat(path)).mtimeMs };
  } catch {
    return { path, version: 0 };
  }
}

async function toSummary(entry: WorkspaceEntry): Promise<WorkspaceSummaryBody> {
  const iconVersion = entry.iconVersion ?? (await readIconInfoAsync(entry)).version;
  return {
    id: entry.id,
    name: entry.name,
    description: entry.description,
    iconEmoji: entry.iconEmoji,
    iconVersion,
    order: entry.order,
    version: entry.version,
    installed: entry.installed,
    ...(entry.installedAt ? { installedAt: entry.installedAt } : {}),
    skillCount: entry.skills.length,
    mcpCount: entry.mcps.length,
  };
}

async function isSkillInstalled(
  ref: WorkspaceSkillRef,
  skillRegistry: SkillRegistry | null,
  env: Environment,
): Promise<boolean> {
  if (skillRegistry?.get(ref.name)) return true;
  try {
    await stat(join(env.dataDir, 'skills', ref.name));
    return true;
  } catch {
    return false;
  }
}

async function rescanWorkspaces(registry: WorkspaceRegistry): Promise<void> {
  await registry.rescanAsync();
}

async function pathExistsAsync(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function isMcpInstalled(ref: WorkspaceMcpRef, manager: MCPManager | null): boolean {
  if (!manager) return false;
  return manager.listServers().some((server) => server.name === ref.name);
}

/** 选市场安装方式：显式 prefer 优先，否则第一个 supported */
function pickInstallOption(
  detail: McpMarketDetail,
  prefer?: 'remote' | 'stdio',
): McpMarketInstallOption | null {
  const supported = detail.installOptions.filter((option) => option.supported);
  if (prefer === 'remote') {
    const remote = supported.find((option) => option.kind === 'remote');
    if (remote) return remote;
  }
  if (prefer === 'stdio') {
    const stdio = supported.find((option) => option.kind === 'stdio');
    if (stdio) return stdio;
  }
  return supported[0] ?? null;
}

/** 把清单声明的必需凭证合并进市场字段（保留市场默认值） */
function mergeRequiredEnv(
  fields: McpMarketEnvField[],
  requiredEnv: string[] | undefined,
): McpMarketEnvField[] {
  const out = fields.map((field) => ({ ...field }));
  for (const name of requiredEnv ?? []) {
    const index = out.findIndex((field) => field.name === name);
    if (index >= 0) {
      if (out[index].fixedValue !== undefined) continue;
      out[index] = { ...out[index], required: true, secret: true };
      continue;
    }
    out.push({ name, required: true, secret: true });
  }
  return out;
}

/** 请求体凭证：{ [mcpName]: { [ENV_KEY]: value } } */
function readEnvInput(raw: unknown): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [name, values] of Object.entries(raw as Record<string, unknown>)) {
    if (!MCP_NAME_RE.test(name)) continue;
    if (!values || typeof values !== 'object' || Array.isArray(values)) continue;
    const map: Record<string, string> = {};
    for (const [key, value] of Object.entries(values as Record<string, unknown>)) {
      if (!ENV_KEY_RE.test(key) || typeof value !== 'string') continue;
      const trimmed = value.trim();
      if (!trimmed || trimmed.length > MAX_ENV_VALUE_CHARS || /[\r\n]/.test(trimmed)) continue;
      map[key] = trimmed;
    }
    out[name] = map;
  }
  return out;
}

function mergeLocalMcpCredentials(
  def: Record<string, unknown>,
  values: Record<string, string>,
): Record<string, unknown> {
  const next = { ...def };
  const transport = typeof next.transport === 'string' ? next.transport : '';
  const targetKey = transport === 'stdio' ? 'env' : 'headers';
  const existing =
    next[targetKey] && typeof next[targetKey] === 'object' && !Array.isArray(next[targetKey])
      ? (next[targetKey] as Record<string, unknown>)
      : {};
  next[targetKey] = {
    ...existing,
    ...Object.fromEntries(
      Object.entries(values).filter(([key]) => ENV_KEY_RE.test(key) || /^[A-Za-z0-9-]+$/.test(key)),
    ),
  };
  return next;
}

/** GET /api/workspaces —— 工作台市场列表 */
export function createListWorkspacesHandler(services: ServiceRegistry): RouteHandler {
  return async (): Promise<HttpResponse> => {
    const registry = resolveWorkspaceRegistry(services);
    if (!registry) return { status: 503, body: { error: 'WORKSPACE_REGISTRY_UNAVAILABLE' } };
    // 用户可直接向 ~/.moss/agent/workspace 增删文件夹；市场列表每次重新扫描（异步单飞）
    await rescanWorkspaces(registry);
    const workspaces = await Promise.all(registry.list().map((entry) => toSummary(entry)));
    return { status: 200, body: { workspaces } };
  };
}

/** GET /api/workspaces/:id/icon —— 工作台图标（只读，允许 img 直接加载） */
export function createWorkspaceIconHandler(services: ServiceRegistry): RouteHandler {
  return async (_req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const registry = resolveWorkspaceRegistry(services);
    const id = readId(params);
    if (!registry || !id) return { status: 404, body: { error: 'WORKSPACE_NOT_FOUND' } };
    const entry = registry.get(id);
    if (!entry) return { status: 404, body: { error: 'WORKSPACE_NOT_FOUND' } };
    const icon = await readIconInfoAsync(entry);
    try {
      const buf = await readFile(icon.path);
      return {
        status: 200,
        headers: {
          'Content-Type': 'image/png',
          'Cache-Control': 'public, max-age=86400',
        },
        body: buf,
      };
    } catch {
      return { status: 404, body: { error: 'WORKSPACE_ICON_NOT_FOUND' } };
    }
  };
}

/** GET /api/workspaces/:id —— 安装页详情（技能 / MCP / 凭证 / 状态） */
export function createGetWorkspaceHandler(
  services: ServiceRegistry,
  env: Environment,
): RouteHandler {
  return async (_req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const registry = resolveWorkspaceRegistry(services);
    const skillRegistry = resolveSkillRegistry(services);
    const manager = resolveMcpManager(services);
    const market = resolveMcpMarket(services);
    const id = readId(params);
    if (!registry) return { status: 503, body: { error: 'WORKSPACE_REGISTRY_UNAVAILABLE' } };
    if (!id) return { status: 404, body: { error: 'WORKSPACE_NOT_FOUND' } };
    await rescanWorkspaces(registry);
    const entry = registry.get(id);
    if (!entry) return { status: 404, body: { error: 'WORKSPACE_NOT_FOUND' } };

    const skills = await Promise.all(
      entry.skills.map(async (ref) => ({
        source: ref.source,
        name: ref.name,
        title: ref.title,
        ...(ref.description ? { description: ref.description } : {}),
        ...(ref.canonicalName ? { canonicalName: ref.canonicalName } : {}),
        ...(ref.iconUrl ? { iconUrl: ref.iconUrl } : {}),
        installed: await isSkillInstalled(ref, skillRegistry, env),
      })),
    );

    const mcps = await Promise.all(
      entry.mcps.map(async (ref) => {
        const base = {
          source: ref.source,
          name: ref.name,
          title: ref.title,
          ...(ref.description ? { description: ref.description } : {}),
          ...(ref.marketSource ? { marketSource: ref.marketSource } : {}),
          ...(ref.id ? { id: ref.id } : {}),
          installed: isMcpInstalled(ref, manager),
          credentials: [] as McpMarketEnvField[],
        };
        if (ref.source === 'local') {
          return {
            ...base,
            credentials: (ref.envFields ?? []).filter((field) => field.fixedValue === undefined),
          };
        }
        if (!market || !ref.id) {
          return {
            ...base,
            credentialsError: market ? 'MCP_MARKET_ID_MISSING' : 'MCP_MARKET_UNAVAILABLE',
          };
        }
        try {
          const detail = await market.detail(ref.marketSource ?? 'mcpmarket', ref.id);
          const option = pickInstallOption(detail, ref.prefer);
          if (!option) {
            return { ...base, credentialsError: 'MCP_MARKET_NO_SUPPORTED_OPTION' };
          }
          return {
            ...base,
            credentials: mergeRequiredEnv(
              option.env.filter((field) => field.fixedValue === undefined),
              ref.requiredEnv,
            ),
            optionLabel: option.label,
          };
        } catch (err) {
          return { ...base, credentialsError: errorMessage(err) };
        }
      }),
    );

    return {
      status: 200,
      body: { workspace: await toSummary(entry), skills, mcps },
    };
  };
}

/** POST /api/workspaces/:id/install —— 按清单安装 Skill / MCP */
export function createInstallWorkspaceHandler(
  services: ServiceRegistry,
  config: ConfigService,
  env: Environment,
  eventBus: EventBus,
  logger: Logger,
): RouteHandler {
  return async (req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const registry = resolveWorkspaceRegistry(services);
    const skillRegistry = resolveSkillRegistry(services);
    const manager = resolveMcpManager(services);
    const market = resolveMcpMarket(services);
    const id = readId(params);
    if (!registry) return { status: 503, body: { error: 'WORKSPACE_REGISTRY_UNAVAILABLE' } };
    if (!skillRegistry) return { status: 503, body: { error: 'SKILL_REGISTRY_UNAVAILABLE' } };
    if (!id) return { status: 404, body: { error: 'WORKSPACE_NOT_FOUND' } };
    // 写操作前确保用户目录已播种，避免回退到包内工作台目录后写入 .install.json
    await seedBuiltinAgentPromptsAsync(env);
    await rescanWorkspaces(registry);
    const entry = registry.get(id);
    if (!entry) return { status: 404, body: { error: 'WORKSPACE_NOT_FOUND' } };

    const body = (req.body ?? {}) as { env?: unknown };
    const envInput = readEnvInput(body.env);
    const results: WorkspaceInstallResult[] = [];
    const localMcpToConnect: string[] = [];

    // 1) 技能
    for (const ref of entry.skills) {
      if (ref.source === 'market') {
        if (!ref.canonicalName) {
          results.push({
            kind: 'skill',
            name: ref.name,
            ok: false,
            message: 'canonicalName missing',
          });
          continue;
        }
        try {
          const result = await installMarketSkill({
            canonicalName: ref.canonicalName,
            ...(ref.iconUrl ? { iconUrl: ref.iconUrl } : {}),
            env,
            registry: skillRegistry,
            config,
          });
          results.push({
            kind: 'skill',
            name: ref.name,
            ok: true,
            message: result.installed ? 'installed' : 'already-installed',
          });
        } catch (err) {
          results.push({ kind: 'skill', name: ref.name, ok: false, message: errorMessage(err) });
        }
        continue;
      }
      const src = ref.dir ? resolveInside(entry.rootDir, ref.dir) : null;
      if (!src || !(await pathExistsAsync(src))) {
        results.push({
          kind: 'skill',
          name: ref.name,
          ok: false,
          message: 'source directory missing',
        });
        continue;
      }
      const dest = join(env.dataDir, 'skills', ref.name);
      if (await pathExistsAsync(dest)) {
        results.push({ kind: 'skill', name: ref.name, ok: true, message: 'already-installed' });
        continue;
      }
      try {
        await mkdir(join(env.dataDir, 'skills'), { recursive: true });
        await cp(src, dest, { recursive: true, force: true });
        results.push({ kind: 'skill', name: ref.name, ok: true, message: 'copied' });
      } catch (err) {
        results.push({ kind: 'skill', name: ref.name, ok: false, message: errorMessage(err) });
      }
    }

    // 2) MCP
    for (const ref of entry.mcps) {
      const values = envInput[ref.name] ?? {};
      if (ref.source === 'market') {
        if (!market || !ref.id) {
          results.push({
            kind: 'mcp',
            name: ref.name,
            ok: false,
            message: market ? 'market id missing' : 'MCP market unavailable',
          });
          continue;
        }
        try {
          const detail = await market.detail(ref.marketSource ?? 'mcpmarket', ref.id);
          const option = pickInstallOption(detail, ref.prefer);
          if (!option) {
            results.push({
              kind: 'mcp',
              name: ref.name,
              ok: false,
              message: 'no supported option',
            });
            continue;
          }
          await market.install(
            {
              source: ref.marketSource ?? 'mcpmarket',
              id: ref.id,
              optionIndex: option.index,
              env: values,
              name: ref.name,
            },
            { awaitConnect: false },
          );
          results.push({ kind: 'mcp', name: ref.name, ok: true, message: 'installed' });
        } catch (err) {
          results.push({ kind: 'mcp', name: ref.name, ok: false, message: errorMessage(err) });
        }
        continue;
      }

      if (!manager) {
        results.push({
          kind: 'mcp',
          name: ref.name,
          ok: false,
          message: 'MCP manager unavailable',
        });
        continue;
      }
      const file = ref.file ? resolveInside(entry.rootDir, ref.file) : null;
      if (!file || !(await pathExistsAsync(file))) {
        results.push({
          kind: 'mcp',
          name: ref.name,
          ok: false,
          message: 'definition file missing',
        });
        continue;
      }
      try {
        const parsed: unknown = JSON.parse(await readFile(file, 'utf8'));
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
          results.push({ kind: 'mcp', name: ref.name, ok: false, message: 'invalid definition' });
          continue;
        }
        const def = mergeLocalMcpCredentials(parsed as Record<string, unknown>, values);
        const exists = manager.listServers().some((server) => server.name === ref.name);
        if (exists) {
          await manager.updateServer(ref.name, def, { connect: false });
        } else {
          await manager.createServer(ref.name, def, { connect: false });
        }
        localMcpToConnect.push(ref.name);
        results.push({ kind: 'mcp', name: ref.name, ok: true, message: 'installed' });
      } catch (err) {
        results.push({ kind: 'mcp', name: ref.name, ok: false, message: errorMessage(err) });
      }
    }

    const installed = results.every((result) => result.ok);
    if (installed) {
      registry.markInstalled(id, {
        version: 1,
        installedAt: new Date().toISOString(),
        skills: entry.skills.map((skill) => skill.name),
        mcps: entry.mcps.map((mcp) => mcp.name),
      });
    }

    // 先落盘再广播：前端收到事件后读取到的是最新安装状态
    await skillRegistry.rescanAsync();
    void eventBus.broadcast('resources:changed', { kind: 'skill', name: '*' }).catch(() => {});
    void eventBus.broadcast('resources:changed', { kind: 'workspace', name: id }).catch(() => {});

    // 本地 MCP 写盘后后台连接；连接失败不回滚安装
    for (const name of localMcpToConnect) {
      if (!manager) break;
      void manager.connect(name).catch((err: unknown) => {
        logger.warn('workspace: local mcp connect failed', { name, error: errorMessage(err) });
      });
    }

    return { status: 200, body: { installed, results } };
  };
}

/** POST /api/workspaces/:id/uninstall —— 解除安装（保留工作台定义，可重新安装） */
export function createUninstallWorkspaceHandler(
  services: ServiceRegistry,
  eventBus: EventBus,
  env: Environment,
): RouteHandler {
  return async (_req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const registry = resolveWorkspaceRegistry(services);
    const id = readId(params);
    if (!registry) return { status: 503, body: { error: 'WORKSPACE_REGISTRY_UNAVAILABLE' } };
    if (!id) return { status: 404, body: { error: 'WORKSPACE_NOT_FOUND' } };
    // 写操作前确保用户目录已播种，避免回退到包内工作台目录后写入 .uninstalled.json
    await seedBuiltinAgentPromptsAsync(env);
    await rescanWorkspaces(registry);
    const entry = registry.get(id);
    if (!entry) return { status: 404, body: { error: 'WORKSPACE_NOT_FOUND' } };

    registry.markUninstalled(id);
    void eventBus.broadcast('resources:changed', { kind: 'workspace', name: id }).catch(() => {});
    return { status: 200, body: { uninstalled: true } };
  };
}
