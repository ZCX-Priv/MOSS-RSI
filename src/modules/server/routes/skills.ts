// src/modules/server/routes/skills.ts
// GET /api/skills, GET /api/skills/:name, PATCH /api/skills/:name（启停）
// POST /api/skills（新建目录式 skill）、POST /api/skills/import（前端 zip 解包后批量写文件）
// （自定义斜杠命令 CRUD 见 routes/commands.ts —— command 与 skill 是两个体系）

import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';

import { ErrorCode } from '../../../core/error-codes';
import type { ConfigService, Environment, ServiceRegistry } from '../../../core/types';
import { DEFAULT_IO_CONCURRENCY, mapWithConcurrency } from '../../../utils/concurrency';
import { isPathInside } from '../../../utils/fs';
import type { Skill, SkillRegistry } from '../../tools/shared/skill-registry';
import type { HttpRequest, HttpResponse, RouteHandler } from '../types';

/**
 * 内置技能名集合缓存：包内 skills/ 在进程生命周期内不可变。
 * 旧实现对每个 skill 每次请求都 existsSync 一次；缓存后列表/详情零同步 IO。
 */
const builtinSkillsCache = new WeakMap<Environment, Promise<ReadonlySet<string>>>();

function getBuiltinSkillNames(env: Environment): Promise<ReadonlySet<string>> {
  const cached = builtinSkillsCache.get(env);
  if (cached) return cached;
  const pending = (async (): Promise<ReadonlySet<string>> => {
    const names = new Set<string>();
    try {
      const entries = await readdir(join(env.packageRoot, 'skills'), { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        try {
          const st = await stat(join(env.packageRoot, 'skills', entry.name, 'SKILL.md'));
          if (st.isFile()) names.add(entry.name);
        } catch {
          // 非技能目录：忽略
        }
      }
    } catch {
      // 包内 skills 目录不存在：视为无内置技能
    }
    return names;
  })();
  builtinSkillsCache.set(env, pending);
  return pending;
}

/** Skill → 前端 API 形状（含启停状态与扩展字段） */
function toSkillItem(
  s: Skill,
  registry: SkillRegistry,
  builtinNames: ReadonlySet<string>,
): Record<string, unknown> {
  return {
    name: s.name,
    description: s.description,
    prompt: s.prompt,
    sourceFile: s.sourceFile,
    source: 'user' as const,
    enabled: registry.isEnabled(s.name),
    builtin: builtinNames.has(s.name),
    ...(s.dir ? { dir: s.dir } : {}),
    ...(s.icon ? { icon: s.icon } : {}),
    ...(s.iconUrl ? { iconUrl: s.iconUrl } : {}),
    ...(s.allowedTools ? { allowedTools: s.allowedTools } : {}),
    ...(s.files && s.files.length > 0 ? { files: s.files } : {}),
  };
}

/** 技能文件条目（详情页「文件」板块） */
interface SkillFileEntry {
  path: string;
  size: number;
}

/**
 * 读取技能详情内容：SKILL.md 原文（≤1MB）+ 文件清单大小（异步并发 stat）。
 * 任何读取失败都静默降级，不影响既有字段。
 */
async function buildSkillContent(
  skill: Skill,
): Promise<{ markdown?: string; fileEntries?: SkillFileEntry[] }> {
  const fileEntries: SkillFileEntry[] = [];
  let markdown: string | undefined;

  if (skill.sourceFile) {
    try {
      const st = await stat(skill.sourceFile);
      fileEntries.push({ path: basename(skill.sourceFile), size: st.size });
      // 超过 1MB 不内联原文（前端回退 prompt）
      if (st.size <= 1024 * 1024) {
        markdown = await readFile(skill.sourceFile, 'utf8');
      }
    } catch {
      // 忽略：文件被移动/无权限
    }
  }

  if (skill.dir && skill.files && skill.files.length > 0) {
    const dir = skill.dir;
    const entries = await mapWithConcurrency(
      skill.files,
      DEFAULT_IO_CONCURRENCY,
      async (rel): Promise<SkillFileEntry | null> => {
        try {
          const st = await stat(join(dir, rel));
          return st.isFile() ? { path: rel, size: st.size } : null;
        } catch {
          return null;
        }
      },
    );
    for (const entry of entries) {
      if (entry) fileEntries.push(entry);
    }
  }

  return {
    ...(markdown !== undefined ? { markdown } : {}),
    ...(fileEntries.length > 0 ? { fileEntries } : {}),
  };
}

/** 等待技能后台播种/加载完成（失败时保留已加载内容，避免启动首屏拿到空列表） */
async function awaitSkillRegistryReady(registry: SkillRegistry): Promise<void> {
  if (typeof registry.whenReady !== 'function') return;
  try {
    await registry.whenReady();
  } catch {
    // 加载失败：按当前已加载内容返回
  }
}

export function createListSkillsHandler(services: ServiceRegistry, env: Environment): RouteHandler {
  return async (): Promise<HttpResponse> => {
    const registry = services.tryResolve<SkillRegistry>('skill.registry');
    if (!registry) {
      return { status: 200, body: { skills: [] } };
    }
    await awaitSkillRegistryReady(registry);
    const builtinNames = await getBuiltinSkillNames(env);
    const skills = registry.list().map((s) => toSkillItem(s, registry, builtinNames));
    return { status: 200, body: { skills } };
  };
}

export function createGetSkillHandler(services: ServiceRegistry, env: Environment): RouteHandler {
  return async (_req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const name = params?.name;
    if (!name) {
      return { status: 400, body: { error: ErrorCode.SKILL_NAME_REQUIRED } };
    }
    const registry = services.tryResolve<SkillRegistry>('skill.registry');
    if (!registry) {
      return { status: 404, body: { error: ErrorCode.SKILL_REGISTRY_UNAVAILABLE } };
    }
    await awaitSkillRegistryReady(registry);
    const skill = registry.get(name);
    if (!skill) {
      return { status: 404, body: { error: ErrorCode.SKILL_NOT_FOUND } };
    }
    const builtinNames = await getBuiltinSkillNames(env);
    // 自定义 svg 图标：icon 以 .svg 结尾且为目录式 skill 时读取文件内容
    let iconSvg: string | undefined;
    if (skill.icon && skill.icon.endsWith('.svg') && skill.dir) {
      try {
        const iconPath = resolve(skill.dir, skill.icon);
        // 路径穿越防护：解析后必须仍在 skill 目录内
        if (isPathInside(iconPath, resolve(skill.dir))) {
          iconSvg = await readFile(iconPath, 'utf8');
        }
      } catch {
        // 图标读取失败：忽略，前端回退默认图标
      }
    }
    const content = await buildSkillContent(skill);
    return {
      status: 200,
      body: {
        skill: {
          ...toSkillItem(skill, registry, builtinNames),
          ...(iconSvg ? { iconSvg } : {}),
          ...content,
        },
      },
    };
  };
}

/** PATCH /api/skills/:name — 切换 skill 启用状态（写 config.skills[name].enabled，热生效） */
export function createUpdateSkillHandler(
  services: ServiceRegistry,
  config: ConfigService,
): RouteHandler {
  return async (req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const name = params?.name;
    if (!name) {
      return { status: 400, body: { error: ErrorCode.SKILL_NAME_REQUIRED } };
    }
    const registry = services.tryResolve<SkillRegistry>('skill.registry');
    if (!registry) {
      return { status: 404, body: { error: ErrorCode.SKILL_REGISTRY_UNAVAILABLE } };
    }
    await awaitSkillRegistryReady(registry);
    const skill = registry.get(name);
    if (!skill) {
      return { status: 404, body: { error: ErrorCode.SKILL_NOT_FOUND } };
    }
    const body = req.body as { enabled?: boolean } | undefined;
    if (typeof body?.enabled !== 'boolean') {
      return { status: 400, body: { error: 'enabled (boolean) is required' } };
    }
    try {
      const patch = { skills: { [name]: { enabled: body.enabled } } } as Record<string, unknown>;
      await config.updateAppConfig(patch);
      return { status: 200, body: { name, enabled: body.enabled } };
    } catch (err) {
      return {
        status: 500,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}

/* ===== 新建 / 导入（目录式 skill 写 ~/.moss/skills/<name>/，watch 热重载自动生效） ===== */

/** skill 名合法字符（同时充当文件/目录名，防路径穿越） */
const SKILL_NAME_RE = /^[a-zA-Z0-9_-]+$/;

/** YAML 双引号字符串转义（换行/引号/反斜杠） */
function yamlString(v: string): string {
  return `"${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\r?\n/g, '\\n')}"`;
}

/** 结构化字段 → SKILL.md 全文（frontmatter + prompt body） */
function buildSkillMarkdown(data: {
  name: string;
  description: string;
  prompt: string;
  icon?: string;
}): string {
  const lines: string[] = [
    '---',
    `name: ${data.name}`,
    `description: ${yamlString(data.description)}`,
  ];
  if (data.icon) lines.push(`icon: ${data.icon}`);
  lines.push('---', '', data.prompt.trim(), '');
  return lines.join('\n');
}

/**
 * DELETE /api/skills/:name — 删除技能。
 * 目录式技能删除整个目录，单文件技能删除 .md 本身；内置技能禁止删除。
 */
export function createDeleteSkillHandler(
  services: ServiceRegistry,
  env: Environment,
): RouteHandler {
  return async (_req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const name = params?.name;
    if (!name) {
      return { status: 400, body: { error: ErrorCode.SKILL_NAME_REQUIRED } };
    }
    const registry = services.tryResolve<SkillRegistry>('skill.registry');
    if (!registry) {
      return { status: 404, body: { error: ErrorCode.SKILL_REGISTRY_UNAVAILABLE } };
    }
    await awaitSkillRegistryReady(registry);
    const skill = registry.get(name);
    if (!skill) {
      return { status: 404, body: { error: ErrorCode.SKILL_NOT_FOUND } };
    }
    if ((await getBuiltinSkillNames(env)).has(name)) {
      return { status: 400, body: { error: ErrorCode.BUILTIN_SKILL_UNDELETABLE } };
    }
    // 目录式：删除技能根目录；单文件：删除 .md 源文件
    const target = skill.dir ?? skill.sourceFile;
    if (!target) {
      return { status: 500, body: { error: 'skill source path unavailable' } };
    }
    try {
      await rm(target, { recursive: true, force: true });
      // 同步注销，列表立即一致（fs.watch 随后不会重复广播移除）
      registry.unregister(name);
      return { status: 200, body: { deleted: true, name } };
    } catch (err) {
      return {
        status: 500,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}

interface CreateSkillBody {
  name?: unknown;
  description?: unknown;
  prompt?: unknown;
  icon?: unknown;
}

/** POST /api/skills — 新建目录式 skill（写 ~/.moss/skills/<name>/SKILL.md） */
export function createCreateSkillHandler(
  services: ServiceRegistry,
  env: Environment,
): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const registry = services.tryResolve<SkillRegistry>('skill.registry');
    if (!registry) {
      return { status: 404, body: { error: ErrorCode.SKILL_REGISTRY_UNAVAILABLE } };
    }
    const body = req.body as CreateSkillBody | undefined;
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!SKILL_NAME_RE.test(name)) {
      return { status: 400, body: { error: ErrorCode.SKILL_NAME_INVALID } };
    }
    const description = typeof body?.description === 'string' ? body.description.trim() : '';
    if (!description) {
      return { status: 400, body: { error: ErrorCode.SKILL_DESCRIPTION_REQUIRED } };
    }
    if (registry.get(name)) {
      return { status: 409, body: { error: ErrorCode.SKILL_ALREADY_EXISTS } };
    }
    const prompt = typeof body?.prompt === 'string' ? body.prompt : '';
    const icon = typeof body?.icon === 'string' && body.icon.trim() ? body.icon.trim() : undefined;

    const skillDir = join(env.dataDir, 'skills', name);
    try {
      await mkdir(skillDir, { recursive: true });
      await writeFile(
        join(skillDir, 'SKILL.md'),
        buildSkillMarkdown({ name, description, prompt, icon }),
        'utf8',
      );
      return { status: 200, body: { name } };
    } catch (err) {
      return {
        status: 500,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}

interface ImportSkillFileBody {
  path?: unknown;
  content?: unknown;
  base64?: unknown;
}

interface ImportSkillBody {
  name?: unknown;
  files?: unknown;
}

/**
 * POST /api/skills/import — 前端 zip 解包后批量写入（文本 content / 二进制 base64）。
 * 逐条校验 path 为相对路径且不含 ..，目标必须落在 ~/.moss/skills/<name>/ 内（isPathInside 防穿越）。
 */
export function createImportSkillHandler(
  services: ServiceRegistry,
  env: Environment,
): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const registry = services.tryResolve<SkillRegistry>('skill.registry');
    if (!registry) {
      return { status: 404, body: { error: ErrorCode.SKILL_REGISTRY_UNAVAILABLE } };
    }
    const body = req.body as ImportSkillBody | undefined;
    const name = typeof body?.name === 'string' ? body.name.trim() : '';
    if (!SKILL_NAME_RE.test(name)) {
      return { status: 400, body: { error: ErrorCode.SKILL_NAME_INVALID } };
    }
    if (!Array.isArray(body?.files) || body.files.length === 0) {
      return { status: 400, body: { error: ErrorCode.SKILL_FILES_REQUIRED } };
    }
    if (registry.get(name)) {
      return { status: 409, body: { error: ErrorCode.SKILL_ALREADY_EXISTS } };
    }

    const skillRoot = resolve(env.dataDir, 'skills', name);

    // 先整体校验，全部通过后再落盘（避免半写状态）
    const pending: Array<{ target: string; content: string; encoding: 'utf8' | 'base64' }> = [];
    for (const f of body.files as ImportSkillFileBody[]) {
      const rel = typeof f?.path === 'string' ? f.path.replace(/\\/g, '/').replace(/^\/+/, '') : '';
      if (!rel || rel.split('/').includes('..') || rel.includes('\0')) {
        return { status: 400, body: { error: ErrorCode.SKILL_NAME_INVALID } };
      }
      const target = resolve(skillRoot, rel);
      if (!isPathInside(target, skillRoot)) {
        return { status: 400, body: { error: ErrorCode.SKILL_NAME_INVALID } };
      }
      if (typeof f.content === 'string') {
        pending.push({ target, content: f.content, encoding: 'utf8' });
      } else if (typeof f.base64 === 'string') {
        pending.push({ target, content: f.base64, encoding: 'base64' });
      } else {
        return { status: 400, body: { error: ErrorCode.SKILL_FILES_REQUIRED } };
      }
    }

    try {
      await mkdir(skillRoot, { recursive: true });
      await mapWithConcurrency(pending, DEFAULT_IO_CONCURRENCY, async (p) => {
        await mkdir(dirname(p.target), { recursive: true });
        await writeFile(p.target, p.content, p.encoding);
      });
      return { status: 200, body: { name, files: pending.length } };
    } catch (err) {
      // 失败时清理半写目录
      try {
        await rm(skillRoot, { recursive: true, force: true });
      } catch {
        // 清理失败仅忽略（目录残留不影响后续 409 判断：registry 按 SKILL.md 热重载）
      }
      return {
        status: 500,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}
