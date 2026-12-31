// src/modules/tools/shared/workspace-registry.ts
// 工作台注册表：扫描 ~/.moss/agent/workspace/<id>/ 下的工作台定义。
//
// 每个工作台目录包含：
//   workspace.json  元信息（名称/描述/emoji/版本/顺序）
//   skills.json     Skill 清单（market / local）
//   mcps.json       MCP 清单（market / local）
//   prompt.md       工作台专属提示词
//   documents/      专属文档库
//   skills/         专属本地 Skill 目录
//   mcps/           专属本地 MCP 目录
//
// 包内 agent/workspace/ 只作为播种源；运行期唯一加载源是用户目录。
// 安装状态写入用户目录的 .install.json，绝不写入包内目录。

import {
  type Dirent,
  existsSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { join } from 'node:path';

import type { Environment, Logger } from '../../../core/types';
import { DEFAULT_IO_CONCURRENCY, mapWithConcurrency } from '../../../utils/concurrency';
import type { McpMarketEnvField, McpMarketSource } from '../../mcp/market';
import { isAgentInitialCopyInProgress } from './agent-seed';

/** 工作台 id：文件夹名，限制为安全的小写标识 */
export const WORKSPACE_ID_RE = /^[a-z0-9][a-z0-9-]*$/;
/** SkillHub canonicalName */
const CANONICAL_NAME_RE = /^@[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/;
/** 本地/安装后的技能名 */
const SKILL_NAME_RE = /^[a-z][a-z0-9-]*$/;
/** MCP 服务器名（与 MCPManager 校验一致） */
const MCP_NAME_RE = /^[a-zA-Z0-9_-]+$/;
/** 市场条目 id 的保守字符集 */
const MARKET_ID_RE = /^[A-Za-z0-9._:-]+$/;

export interface WorkspaceSkillRef {
  source: 'market' | 'local';
  /** 本地技能名 / 市场安装后的技能名 */
  name: string;
  title: string;
  description?: string;
  /** market */
  canonicalName?: string;
  iconUrl?: string;
  /** local：相对工作台根目录 */
  dir?: string;
}

export interface WorkspaceMcpRef {
  source: 'market' | 'local';
  /** 最终写入 ~/.moss/mcps/<name>.json 的服务器名 */
  name: string;
  title: string;
  description?: string;
  /** market */
  marketSource?: McpMarketSource;
  id?: string;
  prefer?: 'remote' | 'stdio';
  /** 把市场元数据里的可选字段提升为必填 */
  requiredEnv?: string[];
  /** local：相对工作台根目录的定义文件 */
  file?: string;
  /** local：凭证字段声明 */
  envFields?: McpMarketEnvField[];
}

interface WorkspaceInstallState {
  version: 1;
  installedAt: string;
  skills: string[];
  mcps: string[];
}

export interface WorkspaceEntry {
  id: string;
  name: string;
  description: string;
  iconEmoji: string;
  version: string;
  order: number;
  /** 用户目录中的工作台根目录 */
  rootDir: string;
  installed: boolean;
  installedAt?: string;
  /** 无安装状态时默认视为已安装（通用工作台） */
  defaultInstalled: boolean;
  /** 不限制 Skill/MCP，运行行为等同无工作台（通用工作台） */
  unrestricted: boolean;
  skills: WorkspaceSkillRef[];
  mcps: WorkspaceMcpRef[];
  /** prompt.md 内容（缺失为 null） */
  prompt: string | null;
  /** icon.png mtime（异步扫描时顺带 stat；缺失为 0；同步扫描路径不填） */
  iconVersion?: number;
  /** 清单内的技能名集合 */
  skillNames: string[];
  /** 清单内的 MCP 服务器名集合 */
  mcpNames: string[];
}

export interface WorkspaceRegistry {
  list(): WorkspaceEntry[];
  get(id: string): WorkspaceEntry | null;
  prompt(id: string): string | null;
  docsRoot(id: string): string | null;
  skillNames(id: string): string[];
  mcpNames(id: string): string[];
  markInstalled(id: string, state: WorkspaceInstallState): void;
  /** 解除安装：清除 .install.json，写入 .uninstalled.json；保留工作台定义 */
  markUninstalled(id: string): void;
  rescan(): void;
  /** 异步重扫（HTTP 热路径用：不阻塞事件循环；并发请求单飞去重） */
  rescanAsync(): Promise<void>;
  root(): string;
}

function readJsonObject(path: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function readJsonObjectAsync(path: string): Promise<Record<string, unknown> | null> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

async function fileExistsAsync(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

function asTrimmedString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.trim() !== '');
}

/** 解析本地 MCP 的凭证字段声明（与市场安装表单同形状） */
function normalizeEnvFields(raw: unknown): McpMarketEnvField[] {
  if (!Array.isArray(raw)) return [];
  const out: McpMarketEnvField[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const name = asTrimmedString(obj.name);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
    const formatRaw = asTrimmedString(obj.format);
    const format: McpMarketEnvField['format'] =
      formatRaw === 'number' || formatRaw === 'boolean' || formatRaw === 'filepath'
        ? formatRaw
        : 'string';
    out.push({
      name,
      ...(asTrimmedString(obj.label) ? { label: asTrimmedString(obj.label) } : {}),
      ...(asTrimmedString(obj.description)
        ? { description: asTrimmedString(obj.description) }
        : {}),
      required: obj.required === true,
      secret: obj.secret === true,
      ...(typeof obj.default === 'string' ? { default: obj.default } : {}),
      ...(typeof obj.placeholder === 'string' ? { placeholder: obj.placeholder } : {}),
      ...(Array.isArray(obj.choices)
        ? { choices: obj.choices.filter((v): v is string => typeof v === 'string') }
        : {}),
      ...(format !== 'string' ? { format } : {}),
      ...(typeof obj.fixedValue === 'string' ? { fixedValue: obj.fixedValue } : {}),
    });
  }
  return out;
}

function normalizeSkillRefs(raw: unknown): WorkspaceSkillRef[] {
  if (!Array.isArray(raw)) return [];
  const out: WorkspaceSkillRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const source = obj.source === 'local' ? 'local' : obj.source === 'market' ? 'market' : null;
    if (!source) continue;
    const title = asTrimmedString(obj.title);
    const description = asTrimmedString(obj.description);
    if (source === 'market') {
      const canonicalName = asTrimmedString(obj.canonicalName);
      const name = asTrimmedString(obj.installName);
      if (!CANONICAL_NAME_RE.test(canonicalName) || !SKILL_NAME_RE.test(name)) continue;
      out.push({
        source,
        name,
        title: title || name,
        ...(description ? { description } : {}),
        canonicalName,
        ...(asTrimmedString(obj.iconUrl) ? { iconUrl: asTrimmedString(obj.iconUrl) } : {}),
      });
      continue;
    }
    const name = asTrimmedString(obj.name);
    const dir = asTrimmedString(obj.dir);
    if (!SKILL_NAME_RE.test(name) || !dir) continue;
    out.push({
      source,
      name,
      title: title || name,
      ...(description ? { description } : {}),
      dir,
    });
  }
  return out;
}

function normalizeMcpRefs(raw: unknown): WorkspaceMcpRef[] {
  if (!Array.isArray(raw)) return [];
  const out: WorkspaceMcpRef[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Record<string, unknown>;
    const source = obj.source === 'local' ? 'local' : obj.source === 'market' ? 'market' : null;
    if (!source) continue;
    const name = asTrimmedString(obj.name);
    if (!MCP_NAME_RE.test(name)) continue;
    const title = asTrimmedString(obj.title);
    const description = asTrimmedString(obj.description);
    if (source === 'market') {
      const id = asTrimmedString(obj.id);
      if (!MARKET_ID_RE.test(id)) continue;
      const marketSourceRaw = asTrimmedString(obj.marketSource);
      const marketSource: McpMarketSource =
        marketSourceRaw === 'official' || marketSourceRaw === 'modelscope'
          ? marketSourceRaw
          : 'mcpmarket';
      const prefer =
        obj.prefer === 'stdio' ? 'stdio' : obj.prefer === 'remote' ? 'remote' : undefined;
      const requiredEnv = asStringList(obj.requiredEnv).filter((key) =>
        /^[A-Za-z_][A-Za-z0-9_]*$/.test(key),
      );
      out.push({
        source,
        name,
        title: title || name,
        ...(description ? { description } : {}),
        marketSource,
        id,
        ...(prefer ? { prefer } : {}),
        ...(requiredEnv.length > 0 ? { requiredEnv } : {}),
      });
      continue;
    }
    const file = asTrimmedString(obj.file);
    if (!file) continue;
    const envFields = normalizeEnvFields(obj.envFields);
    out.push({
      source,
      name,
      title: title || name,
      ...(description ? { description } : {}),
      file,
      ...(envFields.length > 0 ? { envFields } : {}),
    });
  }
  return out;
}

class WorkspaceRegistryImpl implements WorkspaceRegistry {
  private cache: WorkspaceEntry[] | null = null;
  private rescanPromise: Promise<void> | null = null;
  /** 包内工作台目录只读且随安装包固定，异步回退扫描结果可长期缓存 */
  private pkgCache: WorkspaceEntry[] | null = null;

  constructor(
    private readonly env: Environment,
    private readonly logger: Logger,
  ) {}

  root(): string {
    return join(this.env.dataDir, 'agent', 'workspace');
  }

  private ensure(): WorkspaceEntry[] {
    if (this.cache) return this.cache;
    // 只读回退：用户目录尚无内容时读包内内置工作台（不主动触发全量 agent 播种，
    // 播种由 subagent 模块后台负责，写操作在 handler 内显式等待播种完成）。
    const userRoot = this.root();
    const pkgRoot = join(this.env.packageRoot, 'agent', 'workspace');
    let scanned = existsSync(userRoot) ? this.scan(userRoot) : [];
    if (scanned.length === 0 && pkgRoot !== userRoot && existsSync(pkgRoot)) {
      scanned = this.scan(pkgRoot);
    }
    this.cache = scanned;
    return this.cache;
  }

  private scan(root: string = this.root()): WorkspaceEntry[] {
    let entries: string[] = [];
    try {
      entries = readdirSync(root);
    } catch {
      return [];
    }
    const out: WorkspaceEntry[] = [];
    for (const id of entries) {
      if (!WORKSPACE_ID_RE.test(id)) continue;
      const dir = join(root, id);
      let isDir = false;
      try {
        isDir = statSync(dir).isDirectory();
      } catch {
        isDir = false;
      }
      if (!isDir) continue;
      const meta = readJsonObject(join(dir, 'workspace.json'));
      if (!meta) {
        this.logger.warn('workspace: workspace.json missing or invalid', { id, dir });
        continue;
      }
      const name = asTrimmedString(meta.name);
      if (!name) {
        this.logger.warn('workspace: workspace.json has no name', { id, dir });
        continue;
      }
      const skillsJson = readJsonObject(join(dir, 'skills.json'));
      const mcpsJson = readJsonObject(join(dir, 'mcps.json'));
      const state = readJsonObject(join(dir, '.install.json'));
      const installedAt = state ? asTrimmedString(state.installedAt) : '';
      const defaultInstalled = meta.defaultInstalled === true;
      const unrestricted = meta.unrestricted === true;
      // 通用工作台默认安装：没有显式安装状态时，只要没有卸载墓碑就视为已安装
      const tombstone = existsSync(join(dir, '.uninstalled.json'));
      const installed = installedAt !== '' || (defaultInstalled && !tombstone);
      const skills = normalizeSkillRefs(skillsJson?.skills);
      const mcps = normalizeMcpRefs(mcpsJson?.mcps);
      out.push({
        id,
        name,
        description: asTrimmedString(meta.description),
        iconEmoji: asTrimmedString(meta.iconEmoji) || '🗂️',
        version: asTrimmedString(meta.version) || '1.0.0',
        order: typeof meta.order === 'number' && Number.isFinite(meta.order) ? meta.order : 999,
        rootDir: dir,
        installed,
        ...(installedAt ? { installedAt } : {}),
        defaultInstalled,
        unrestricted,
        skills,
        mcps,
        prompt: this.readPromptText(dir),
        skillNames: skills.map((skill) => skill.name),
        mcpNames: mcps.map((mcp) => mcp.name),
      });
    }
    out.sort((a, b) => (a.order === b.order ? a.name.localeCompare(b.name) : a.order - b.order));
    return out;
  }

  private readPromptText(dir: string): string | null {
    try {
      const raw = readFileSync(join(dir, 'prompt.md'), 'utf8');
      return raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw;
    } catch {
      return null;
    }
  }

  list(): WorkspaceEntry[] {
    return this.ensure();
  }

  get(id: string): WorkspaceEntry | null {
    if (!WORKSPACE_ID_RE.test(id)) return null;
    return this.ensure().find((entry) => entry.id === id) ?? null;
  }

  prompt(id: string): string | null {
    return this.get(id)?.prompt ?? null;
  }

  docsRoot(id: string): string | null {
    const entry = this.get(id);
    if (!entry) return null;
    const dir = join(entry.rootDir, 'documents');
    try {
      return existsSync(dir) && statSync(dir).isDirectory() ? dir : null;
    } catch {
      return null;
    }
  }

  skillNames(id: string): string[] {
    return this.get(id)?.skillNames ?? [];
  }

  mcpNames(id: string): string[] {
    return this.get(id)?.mcpNames ?? [];
  }

  markInstalled(id: string, state: WorkspaceInstallState): void {
    const entry = this.get(id);
    if (!entry) return;
    try {
      writeFileSync(join(entry.rootDir, '.install.json'), JSON.stringify(state, null, 2), 'utf8');
      rmSync(join(entry.rootDir, '.uninstalled.json'), { force: true });
      entry.installed = true;
      entry.installedAt = state.installedAt;
    } catch (err) {
      this.logger.warn('workspace: write install state failed', {
        id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  markUninstalled(id: string): void {
    const entry = this.get(id);
    if (!entry) return;
    try {
      rmSync(join(entry.rootDir, '.install.json'), { force: true });
      writeFileSync(
        join(entry.rootDir, '.uninstalled.json'),
        JSON.stringify({ uninstalledAt: new Date().toISOString() }, null, 2),
        'utf8',
      );
      entry.installed = false;
      delete entry.installedAt;
    } catch (err) {
      this.logger.warn('workspace: write uninstall state failed', {
        id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** 异步扫描（fs/promises + 有界并发；保持与同步 scan 完全一致的字段/排序/日志语义） */
  private async scanAsync(root: string = this.root()): Promise<WorkspaceEntry[]> {
    let dirents: Dirent[];
    try {
      dirents = await readdir(root, { withFileTypes: true });
    } catch {
      return [];
    }
    const ids = dirents
      .filter((entry) => entry.isDirectory() && WORKSPACE_ID_RE.test(entry.name))
      .map((entry) => entry.name);
    const scanned = await mapWithConcurrency(
      ids,
      DEFAULT_IO_CONCURRENCY,
      async (id): Promise<WorkspaceEntry | null> => {
        const dir = join(root, id);
        // 单个工作台的元数据/清单/提示词/图标版本互不依赖，一次并行读取（原先 8 次串行 IO 往返）
        const [meta, skillsJson, mcpsJson, state, tombstone, rawPrompt, iconVersion] =
          await Promise.all([
            readJsonObjectAsync(join(dir, 'workspace.json')),
            readJsonObjectAsync(join(dir, 'skills.json')),
            readJsonObjectAsync(join(dir, 'mcps.json')),
            readJsonObjectAsync(join(dir, '.install.json')),
            fileExistsAsync(join(dir, '.uninstalled.json')),
            readFile(join(dir, 'prompt.md'), 'utf8').catch(() => null),
            stat(join(dir, 'icon.png')).then(
              (st) => st.mtimeMs,
              () => 0,
            ),
          ]);
        if (!meta) {
          this.logger.warn('workspace: workspace.json missing or invalid', { id, dir });
          return null;
        }
        const name = asTrimmedString(meta.name);
        if (!name) {
          this.logger.warn('workspace: workspace.json has no name', { id, dir });
          return null;
        }
        const installedAt = state ? asTrimmedString(state.installedAt) : '';
        const defaultInstalled = meta.defaultInstalled === true;
        const unrestricted = meta.unrestricted === true;
        // 通用工作台默认安装：没有显式安装状态时，只要没有卸载墓碑就视为已安装
        const installed = installedAt !== '' || (defaultInstalled && !tombstone);
        const skills = normalizeSkillRefs(skillsJson?.skills);
        const mcps = normalizeMcpRefs(mcpsJson?.mcps);
        const prompt =
          rawPrompt === null
            ? null
            : rawPrompt.charCodeAt(0) === 0xfeff
              ? rawPrompt.slice(1)
              : rawPrompt;
        return {
          id,
          name,
          description: asTrimmedString(meta.description),
          iconEmoji: asTrimmedString(meta.iconEmoji) || '🗂️',
          version: asTrimmedString(meta.version) || '1.0.0',
          order: typeof meta.order === 'number' && Number.isFinite(meta.order) ? meta.order : 999,
          rootDir: dir,
          installed,
          ...(installedAt ? { installedAt } : {}),
          defaultInstalled,
          unrestricted,
          skills,
          mcps,
          prompt,
          iconVersion,
          skillNames: skills.map((skill) => skill.name),
          mcpNames: mcps.map((mcp) => mcp.name),
        };
      },
    );
    return scanned
      .filter((entry): entry is WorkspaceEntry => entry !== null)
      .sort((a, b) => (a.order === b.order ? a.name.localeCompare(b.name) : a.order - b.order));
  }

  /** 异步重扫：并发请求单飞去重；扫描完成前保留旧缓存，完成后原子替换 */
  async rescanAsync(): Promise<void> {
    if (this.rescanPromise) return this.rescanPromise;
    this.rescanPromise = (async () => {
      // 只读列表不主动触发全量 agent 播种（避免首屏被 4MB 级复制/扫描抢占 IO）；
      // 播种由 subagent 模块后台负责，安装/卸载等写操作在 handler 内显式等待播种完成。
      const userRoot = this.root();
      const pkgRoot = join(this.env.packageRoot, 'agent', 'workspace');
      let scanned: WorkspaceEntry[];
      if (pkgRoot !== userRoot && isAgentInitialCopyInProgress()) {
        // 首次播种正在复制用户目录：直接使用只读包内工作台，避免扫描半成品目录
        if (this.pkgCache === null) this.pkgCache = await this.scanAsync(pkgRoot);
        scanned = this.pkgCache;
      } else {
        scanned = await this.scanAsync(userRoot);
        if (scanned.length === 0 && pkgRoot !== userRoot) {
          if (this.pkgCache === null) this.pkgCache = await this.scanAsync(pkgRoot);
          scanned = this.pkgCache;
        }
      }
      this.cache = scanned;
    })().finally(() => {
      this.rescanPromise = null;
    });
    return this.rescanPromise;
  }

  rescan(): void {
    this.cache = null;
  }
}

export function createWorkspaceRegistry(env: Environment, logger: Logger): WorkspaceRegistry {
  return new WorkspaceRegistryImpl(env, logger);
}
