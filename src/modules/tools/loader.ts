// src/modules/tools/loader.ts
// 统一工具加载器：从目录加载「tool.json + index.ts」结构的工具。
// 内置工具与自定义工具共用此加载器，仅目录来源不同。
// 支持两种 index.ts 导出形式：
//   - 静态：export default { execute: async (params, ctx) => {...} }
//   - 工厂：export default function createExecute(env) { return { execute: ... } }

import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import { getBackendLocale, t } from '../../core/i18n';
import type { Environment, Logger } from '../../core/types';
import { DEFAULT_IO_CONCURRENCY, mapWithConcurrency } from '../../utils/concurrency';
import type { JSONSchema, Tool, ToolAnnotations, ToolConfigManifest } from './types';

// 类型定义已迁移至 types.ts，此处 re-export 保持兼容
export type { ToolConfigManifest } from './types';

/** tool.json 的完整结构 */
interface ToolManifest {
  name: string;
  description: string;
  /** 英文描述（可选；en locale 时替代 description） */
  description_en?: string;
  icon?: string;
  annotations?: ToolAnnotations;
  inputSchema: JSONSchema;
  config?: ToolConfigManifest;
  /** 是否允许同轮并行（仅只读、无副作用工具可声明；缺省 false） */
  parallelSafe?: boolean;
}

/** index.ts 默认导出的两种形式 */
interface ToolExecuteImpl {
  execute: Tool['execute'];
}
type ToolExport = ToolExecuteImpl | ((env: Environment) => ToolExecuteImpl);

/** 异步读取并校验 tool.json（热路径用；与同步版语义一致） */
async function readToolManifestAsync(dir: string, logger: Logger): Promise<ToolManifest | null> {
  const manifestPath = join(dir, 'tool.json');
  let raw: string;
  try {
    raw = await readFile(manifestPath, 'utf8');
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') logger.warn(t('tools.skipNoManifest', { dir }));
    else {
      logger.warn(t('tools.skipInvalidManifest', { dir }), {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    return null;
  }
  try {
    const manifest = JSON.parse(raw) as ToolManifest;
    if (!isValidManifest(manifest)) {
      logger.warn(t('tools.skipMissingFields', { dir }));
      return null;
    }
    return manifest;
  } catch (err) {
    logger.warn(t('tools.skipInvalidManifest', { dir }), {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/** 由 manifest + 执行函数组装 Tool（注入 sourceDir/source） */
function buildTool(
  manifest: ToolManifest,
  dir: string,
  source: 'builtin' | 'custom',
  execute: Tool['execute'],
): Tool {
  return {
    name: manifest.name,
    description: manifest.description,
    descriptionEn: manifest.description_en,
    inputSchema: manifest.inputSchema,
    annotations: manifest.annotations,
    icon: manifest.icon,
    configManifest: manifest.config,
    parallelSafe: manifest.parallelSafe === true,
    execute,
    sourceDir: dir,
    source,
  };
}

/**
 * 从单个目录加载工具（tool.json + index.ts）。
 * 失败返回 null 并记录日志（错误隔离）。
 * @param dir 工具目录绝对路径
 * @param env 运行环境（工厂模式工具需要）
 * @param logger 日志
 * @param source 来源标记
 */
export async function loadToolFromDir(
  dir: string,
  env: Environment,
  logger: Logger,
  source: 'builtin' | 'custom',
): Promise<Tool | null> {
  const indexPath = join(dir, 'index.ts');

  // 1. 读取并校验 tool.json
  const manifest = await readToolManifestAsync(dir, logger);
  if (!manifest) return null;

  // 2. 动态 import index.ts
  let mod: { default?: ToolExport };
  try {
    mod = await import(indexPath);
  } catch (err) {
    logger.warn(t('tools.skipImportFailed', { dir }), {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }

  const exported = mod.default;
  if (!exported) {
    logger.warn(t('tools.skipNoDefaultExport', { dir }));
    return null;
  }

  // 3. 解析导出形式（静态对象 or 工厂函数）
  let impl: ToolExecuteImpl;
  try {
    if (typeof exported === 'function') {
      impl = (exported as (env: Environment) => ToolExecuteImpl)(env);
    } else if (exported && typeof exported === 'object') {
      impl = exported as ToolExecuteImpl;
    } else {
      logger.warn(t('tools.skipInvalidExport', { dir }));
      return null;
    }
  } catch (err) {
    logger.warn(t('tools.factoryFailed', { dir }), {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }

  if (!impl || typeof impl.execute !== 'function') {
    logger.warn(t('tools.skipNoExecute', { dir }));
    return null;
  }

  // 4. 合并 tool.json 静态字段 + index.ts 的 execute，注入 sourceDir/source
  // bind(impl)：保留 this 绑定，防止工具实现采用对象方法模式时 this 丢失
  return buildTool(manifest, dir, source, impl.execute.bind(impl));
}

/** 单个工具实现的惰性加载器（首次 execute 时才 import index.ts，之后复用） */
function createLazyImplLoader(
  dir: string,
  env: Environment,
  logger: Logger,
): () => Promise<ToolExecuteImpl> {
  const indexPath = join(dir, 'index.ts');
  let promise: Promise<ToolExecuteImpl> | null = null;
  return () => {
    if (promise) return promise;
    promise = import(indexPath)
      .then((mod: { default?: ToolExport }) => {
        const exported = mod.default;
        if (!exported) throw new Error(t('tools.skipNoDefaultExport', { dir }));
        if (typeof exported === 'function') {
          return (exported as (env: Environment) => ToolExecuteImpl)(env);
        }
        if (exported && typeof exported === 'object') {
          return exported as ToolExecuteImpl;
        }
        throw new Error(t('tools.skipInvalidExport', { dir }));
      })
      .catch((err: unknown) => {
        // 失败不缓存：下次调用可重试（与热重载语义一致）
        promise = null;
        logger.warn(t('tools.skipImportFailed', { dir }), {
          error: err instanceof Error ? err.message : String(err),
        });
        throw err;
      });
    return promise;
  };
}

/**
 * 启动期工具描述符加载（预生成清单优先）：
 * 生产构建会在 dist/modules/tools/_tools.json 预合并所有 tool.json，
 * 启动只读一个文件；清单缺失（开发态）时回退逐目录扫描。
 * 两种情况都不 import index.ts（execute 首次调用才动态加载实现）。
 */
export function loadToolDescriptorsFromPrebuilt(
  dir: string,
  env: Environment,
  logger: Logger,
): Tool[] | null {
  const file = join(dir, '_tools.json');
  if (!existsSync(file)) return null;
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as {
      tools?: Array<{ dir?: string; manifest?: ToolManifest }>;
    };
    return buildPrebuiltTools(raw, dir, env, logger);
  } catch (err) {
    logger.warn(t('tools.skipInvalidManifest', { dir }), {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/** 异步版预生成清单读取（tools 初始化热路径用） */
export async function loadToolDescriptorsFromPrebuiltAsync(
  dir: string,
  env: Environment,
  logger: Logger,
): Promise<Tool[] | null> {
  const file = join(dir, '_tools.json');
  let rawText: string;
  try {
    rawText = await readFile(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    logger.warn(t('tools.skipInvalidManifest', { dir }), {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
  try {
    const raw = JSON.parse(rawText) as {
      tools?: Array<{ dir?: string; manifest?: ToolManifest }>;
    };
    return buildPrebuiltTools(raw, dir, env, logger);
  } catch (err) {
    logger.warn(t('tools.skipInvalidManifest', { dir }), {
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

function buildPrebuiltTools(
  raw: { tools?: Array<{ dir?: string; manifest?: ToolManifest }> },
  dir: string,
  env: Environment,
  logger: Logger,
): Tool[] | null {
  if (!Array.isArray(raw.tools)) return null;
  const tools: Tool[] = [];
  for (const item of raw.tools) {
    if (!item || typeof item.dir !== 'string' || !item.manifest) continue;
    if (!isValidManifest(item.manifest)) {
      logger.warn(t('tools.skipMissingFields', { dir: join(dir, item.dir) }));
      continue;
    }
    const fullDir = join(dir, item.dir);
    const getImpl = createLazyImplLoader(fullDir, env, logger);
    tools.push(
      buildTool(item.manifest, fullDir, 'builtin', async (params, ctx) => {
        const impl = await getImpl();
        if (typeof impl.execute !== 'function') {
          throw new Error(t('tools.skipNoExecute', { dir: fullDir }));
        }
        return impl.execute(params, ctx);
      }),
    );
  }
  return tools;
}

/**
 * 启动期工具描述符加载（启动性能关键路径）：
 * 只读 tool.json（小文件），不 import index.ts；execute 首次调用时才动态加载实现。
 * 这样 20 个工具（含 pdf/office/sharp/tree-sitter 等重依赖）不会阻塞内核启动，
 * 也避免把事件循环堵住导致 server/context/remote 等模块激活延迟。
 */
export async function loadToolDescriptorsFromDir(
  dir: string,
  env: Environment,
  logger: Logger,
  source: 'builtin' | 'custom',
): Promise<Tool[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }

  const candidates = await mapWithConcurrency(
    entries,
    DEFAULT_IO_CONCURRENCY,
    async (entry): Promise<string | null> => {
      const full = join(dir, entry);
      try {
        if (!(await stat(full)).isDirectory()) return null;
        await stat(join(full, 'tool.json'));
        return full;
      } catch {
        return null;
      }
    },
  );
  const toolDirs = candidates.filter((full): full is string => full !== null).sort();

  const loaded = await mapWithConcurrency(
    toolDirs,
    DEFAULT_IO_CONCURRENCY,
    async (full): Promise<Tool | null> => {
      const manifest = await readToolManifestAsync(full, logger);
      if (!manifest) return null;
      const getImpl = createLazyImplLoader(full, env, logger);
      return buildTool(manifest, full, source, async (params, ctx) => {
        const impl = await getImpl();
        if (typeof impl.execute !== 'function') {
          throw new Error(t('tools.skipNoExecute', { dir: full }));
        }
        return impl.execute(params, ctx);
      });
    },
  );
  return loaded.filter((tool): tool is Tool => tool !== null);
}

// ============================================================================
// 工具文本 locale 解析（description / inputSchema 的双语字段）
// ============================================================================

/**
 * 按当前后端 locale 解析工具描述：en 且存在 descriptionEn 时返回英文，否则中文默认。
 * 每次调用 live 读取 locale（config 变更后下一次 run/请求即生效）。
 */
export function localizeDescription(tool: Pick<Tool, 'description' | 'descriptionEn'>): string {
  return getBackendLocale() === 'en' && tool.descriptionEn ? tool.descriptionEn : tool.description;
}

/** 递归复制 schema 节点：en locale 用 description_en 替换 description，并剥离 description_en 自定义字段 */
function localizeValue(value: unknown, useEn: boolean): unknown {
  if (Array.isArray(value)) {
    return value.map((v) => localizeValue(v, useEn));
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = localizeValue(v, useEn);
    }
    const en = out.description_en;
    if (typeof en === 'string' && useEn) {
      out.description = en;
    }
    delete out.description_en;
    return out;
  }
  return value;
}

/**
 * 按当前后端 locale 解析 inputSchema：返回新对象（不污染原始 manifest），
 * 无论 locale 都剥离 description_en 键（保证发给 LLM 的 schema 无自定义字段）。
 */
export function localizeSchema(schema: JSONSchema): JSONSchema {
  return localizeValue(schema, getBackendLocale() === 'en') as JSONSchema;
}

/**
 * 探测内置工具目录：优先 src/modules/tools，回退 dist/modules/tools。
 * 双路径扫描（src 优先，dist 回退）。
 * 生产构建会把 src/{core,utils,types,modules} 源码闭包镜像到 dist/ 对应位置，
 * 保证 dist/modules/tools 内工具源码的相对 import（../../../core/* 等）可解析。
 */
export function resolveBuiltinDir(env: Environment): string | null {
  const candidates = [
    join(env.packageRoot, 'src', 'modules', 'tools'),
    join(env.packageRoot, 'dist', 'modules', 'tools'),
  ];
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

/** 校验 tool.json 必填字段 */
function isValidManifest(obj: unknown): obj is ToolManifest {
  if (!obj || typeof obj !== 'object') return false;
  const m = obj as Record<string, unknown>;
  return (
    typeof m.name === 'string' &&
    typeof m.description === 'string' &&
    typeof m.inputSchema === 'object' &&
    m.inputSchema !== null
  );
}
