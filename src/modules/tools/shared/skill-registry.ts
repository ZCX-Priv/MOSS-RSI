// src/modules/tools/shared/skill-registry.ts
// Skill 注册表（icon 扩展）。
//
// 两种格式（~/.moss/skills/ 下）：
//   1. 目录式（标准）：<name>/SKILL.md（frontmatter: name/description/allowed-tools?/icon?）
//      + scripts/ + references/ + assets/（渐进披露 L3，LLM 经 read 工具按需读取）
//   2. 单文件（兼容旧格式）：<name>.md（frontmatter + body）
// 播种/升级：包内 skills/ 与 ~/.moss/skills/ 逐文件哈希对比——用户未改的文件自动升级，
// 用户改过的文件保留；manifest v2 记录逐文件指纹（兼容旧版字符串数组）。
// 启用/禁用：config.skills[name].enabled（缺省启用），listEnabled()/isEnabled() 实时读取。
// 热重载：递归监听用户目录，目录级增量重载。

import { createHash } from 'node:crypto';
import * as nodeFs from 'node:fs';
import { type Dirent, type FSWatcher, watch } from 'node:fs';
import {
  copyFile as copyFileAsync,
  cp as cpAsync,
  mkdir as mkdirAsync,
  readdir,
  readFile,
  stat,
  writeFile as writeFileAsync,
} from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';

import { t } from '../../../core/i18n';
import type { ConfigService, Environment, EventBus, Logger } from '../../../core/types';
import { DEFAULT_IO_CONCURRENCY, mapWithConcurrency } from '../../../utils/concurrency';
import { splitFrontMatter } from './frontmatter';

export interface Skill {
  name: string;
  description: string;
  /** SKILL.md body / 单文件 body（prompt 模板，可能含 {{placeholder}} 占位符） */
  prompt: string;
  /** 来源文件绝对路径（目录式 = SKILL.md；单文件 = .md 本身） */
  sourceFile?: string;
  /** 目录式 skill 的根目录（单文件为 undefined） */
  dir?: string;
  /** 扩展：图标（Lucide kebab-case 名，或 .svg 文件名——相对 skill 目录） */
  icon?: string;
  /** 市场安装图标（.market.json 中的 http(s) URL；管理面板优先展示） */
  iconUrl?: string;
  /** 标准字段：激活时建议允许的工具列表（提示性约束） */
  allowedTools?: string[];
  /** 附属文件清单（references/scripts/assets 下相对路径；LLM 按需 read） */
  files?: string[];
}

/**
 * 热重载结果：
 *   reloaded  —— 内容有变化，已替换并需要通知订阅方
 *   unchanged —— 语义内容未变（touch/附件变更/幽灵事件），无需重复通知
 *   conflict  —— 同名的另一个来源已占用，保留先注册者
 */
type SkillReloadResult = 'reloaded' | 'unchanged' | 'conflict';

export interface SkillRegistry {
  register(skill: Skill): void;
  unregister(name: string): void;
  get(name: string): Skill | null;
  list(): Skill[];
  /** 后台播种/加载完成（未完成时 list() 可能为空，调用方可按需等待） */
  whenReady(): Promise<void>;
  /** 后台播种/加载是否已完成（bootstrap 据此决定立即 503 回退，避免把未就绪当空列表） */
  isReady(): boolean;
  /** 启用状态（实时读 config.skills[name].enabled，缺省 true） */
  isEnabled(name: string): boolean;
  /**
   * 重新扫描用户技能目录；返回本次新增/变化的技能名。
   * 供安装等外部写入后立即生效（不依赖 fs.watch 的 300ms 防抖）。
   */
  rescan(): string[];
  /** 异步重扫（HTTP/工具热路径用；不阻塞事件循环） */
  rescanAsync(): Promise<string[]>;
  /**
   * 替换某个来源文件对应的 skill（热重载用）。
   * 若新 skill 的 name 与已注册的同名 skill 冲突但 sourceFile 不同，则返回 conflict（旧优先）。
   */
  reloadBySourceFile(sourceFile: string, skill: Skill): SkillReloadResult;
  /** 移除指定来源文件对应的 skill（文件删除时调用）；返回被移除的 skill 名，未注册返回 null */
  removeBySourceFile(sourceFile: string): string | null;
}

/** 语义指纹：注册表实际使用的字段（附件内容变化不改变指纹，附件增删会体现在 files 列表中） */
function skillSignature(skill: Skill): string {
  return JSON.stringify({
    name: skill.name,
    description: skill.description,
    prompt: skill.prompt,
    icon: skill.icon ?? '',
    iconUrl: skill.iconUrl ?? '',
    allowedTools: skill.allowedTools ?? [],
    files: skill.files ?? [],
  });
}

class SkillRegistryImpl implements SkillRegistry {
  private readonly skills = new Map<string, Skill>();
  /** sourceFile -> skill name 索引（热重载定位用） */
  private readonly fileIndex = new Map<string, string>();
  /** sourceFile -> 最近一次注册的语义指纹（过滤未变化的重复事件） */
  private readonly signatures = new Map<string, string>();

  register(skill: Skill): void {
    const existing = this.skills.get(skill.name);
    if (existing?.sourceFile) {
      this.fileIndex.delete(existing.sourceFile);
      this.signatures.delete(existing.sourceFile);
    }
    this.skills.set(skill.name, skill);
    if (skill.sourceFile) {
      this.fileIndex.set(skill.sourceFile, skill.name);
      this.signatures.set(skill.sourceFile, skillSignature(skill));
    }
  }

  unregister(name: string): void {
    const existing = this.skills.get(name);
    if (existing?.sourceFile) {
      this.fileIndex.delete(existing.sourceFile);
      this.signatures.delete(existing.sourceFile);
    }
    this.skills.delete(name);
  }

  get(name: string): Skill | null {
    return this.skills.get(name) ?? null;
  }

  list(): Skill[] {
    return Array.from(this.skills.values());
  }

  isEnabled(name: string): boolean {
    // 由构造时注入的 configReader 读取（避免循环依赖：registry 构造早于 config 加载完成时回退 true）
    return this.configReader ? this.configReader(name) : true;
  }

  private configReader: ((name: string) => boolean) | null = null;

  /** 注入启用状态读取器（createSkillRegistry 中设置） */
  setEnabledReader(reader: (name: string) => boolean): void {
    this.configReader = reader;
  }

  /** 重扫实现（createSkillRegistry 中注入，持有用户目录与广播通道） */
  private rescanFn: (() => string[]) | null = null;
  private rescanAsyncFn: (() => Promise<string[]>) | null = null;

  setRescanFn(fn: () => string[]): void {
    this.rescanFn = fn;
  }

  setRescanAsyncFn(fn: () => Promise<string[]>): void {
    this.rescanAsyncFn = fn;
  }

  rescan(): string[] {
    return this.rescanFn ? this.rescanFn() : [];
  }

  async rescanAsync(): Promise<string[]> {
    if (this.rescanAsyncFn) return this.rescanAsyncFn();
    return this.rescan();
  }

  /** 后台播种/加载完成信号（tools 模块 warmup 使用） */
  private readyPromise: Promise<void> = Promise.resolve();
  /** 默认 true：未注入 readyPromise 的轻量/测试实例视为已就绪 */
  private ready = true;

  setReadyPromise(promise: Promise<void>): void {
    this.ready = false;
    this.readyPromise = promise;
    void promise.then(
      () => {
        this.ready = true;
      },
      () => {
        this.ready = true;
      },
    );
  }

  whenReady(): Promise<void> {
    return this.readyPromise;
  }

  isReady(): boolean {
    return this.ready;
  }

  reloadBySourceFile(sourceFile: string, skill: Skill): SkillReloadResult {
    // 同名 skill 若已被其他来源占用，保留先注册的（此处不能先删旧条目，否则会丢失原 skill）
    const existing = this.skills.get(skill.name);
    if (existing && existing.sourceFile !== sourceFile) {
      return 'conflict';
    }
    const oldName = this.fileIndex.get(sourceFile);
    // 文件曾注册过且 name 变了，先移除旧的
    if (oldName && oldName !== skill.name) {
      this.skills.delete(oldName);
      this.fileIndex.delete(sourceFile);
      this.signatures.delete(sourceFile);
    }
    const signature = skillSignature(skill);
    const unchanged = this.signatures.get(sourceFile) === signature;
    this.skills.set(skill.name, skill);
    this.fileIndex.set(sourceFile, skill.name);
    this.signatures.set(sourceFile, signature);
    return unchanged ? 'unchanged' : 'reloaded';
  }

  removeBySourceFile(sourceFile: string): string | null {
    const name = this.fileIndex.get(sourceFile);
    this.signatures.delete(sourceFile);
    if (!name) return null;
    this.skills.delete(name);
    this.fileIndex.delete(sourceFile);
    return name;
  }
}

/**
 * Skill 播种 manifest（v2）：逐文件内容指纹。
 * - 记录每个内置 skill 上次播种的 relpath → sha256。
 * - userOwned=true：用户自建/改版，永不覆盖。
 * - 兼容旧版字符串数组（v1）：迁移时以目标目录当前内容为基线。
 */
const SEED_MANIFEST_FILE = '.seed-manifest.json';

interface SkillSeedEntry {
  userOwned?: boolean;
  files: Record<string, string>;
}

interface SkillSeedManifest {
  version: 2;
  skills: Record<string, SkillSeedEntry>;
  /**
   * 内置 skills 目录的轻量签名（目录项 + SKILL.md mtime/size）。
   * 命中时跳过逐文件内容哈希（用户 skills 可能达 100MB+，全量 sha256 是启动后台阻塞源）。
   */
  builtinSignature?: string;
}

/** 文件内容 sha256；读取失败返回 null */
async function sha256FileAsync(path: string): Promise<string | null> {
  try {
    return createHash('sha256')
      .update(await readFile(path))
      .digest('hex');
  } catch {
    return null;
  }
}

/** 递归枚举目录下所有文件（跳过隐藏项、node_modules） */
async function listFilesRecursiveAsync(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const name = entry.name;
      if (name.startsWith('.') || name === 'node_modules' || name === '__pycache__') continue;
      const full = join(dir, name);
      if (entry.isDirectory()) {
        await walk(full);
      } else if (entry.isFile()) {
        out.push(full);
      }
    }
  };
  await walk(root);
  return out;
}

/**
 * 内置 skills 目录轻量签名：所有内置 skill 文件的 relpath + size + mtimeMs。
 * 只 stat 不读内容；覆盖 SKILL.md 之外的脚本/资源文件，内置技能升级任何文件都会触发同步，
 * 同时避免对 100MB+ 用户目录做全量 sha256（启动后台阻塞源）。
 */
async function computeBuiltinSkillsSignatureAsync(
  builtinDir: string,
  entries: string[],
): Promise<string> {
  const perSkill = await mapWithConcurrency(
    [...entries].sort(),
    DEFAULT_IO_CONCURRENCY,
    async (name): Promise<string[]> => {
      const dir = join(builtinDir, name);
      try {
        if (!(await stat(dir)).isDirectory()) return [];
        if (!(await fileExistsAsync(join(dir, 'SKILL.md')))) return [];
      } catch {
        // 非 skill 目录/不可读：跳过（与播种遍历规则一致）
        return [];
      }
      const files = (await listFilesRecursiveAsync(dir)).sort();
      const stats = await mapWithConcurrency(files, DEFAULT_IO_CONCURRENCY, async (full) => {
        try {
          const st = await stat(full);
          const rel = relative(dir, full).split(sep).join('/');
          return `${rel}:${st.size}:${st.mtimeMs}`;
        } catch {
          return null;
        }
      });
      return [`[${name}]`, ...stats.filter((s): s is string => s !== null)];
    },
  );
  return perSkill.flat().join('|');
}

/** 目录内容指纹（relpath posix → sha256） */
async function hashDirAsync(root: string): Promise<Record<string, string>> {
  const files = await listFilesRecursiveAsync(root);
  const hashes = await mapWithConcurrency(files, DEFAULT_IO_CONCURRENCY, async (full) => {
    const rel = relative(root, full).split(sep).join('/');
    const hash = await sha256FileAsync(full);
    return hash ? { rel, hash } : null;
  });
  const out: Record<string, string> = {};
  for (const item of hashes) {
    if (item) out[item.rel] = item.hash;
  }
  return out;
}

/** 解析 manifest 文本：兼容旧版字符串数组；损坏/缺失视为空 */
function parseSkillSeedManifest(rawText: string): SkillSeedManifest {
  try {
    const raw = JSON.parse(rawText) as unknown;
    if (Array.isArray(raw)) {
      const skills: Record<string, SkillSeedEntry> = {};
      for (const name of raw) {
        if (typeof name === 'string') skills[name] = { files: {} };
      }
      return { version: 2, skills };
    }
    if (raw && typeof raw === 'object') {
      const obj = raw as { version?: unknown; skills?: unknown; builtinSignature?: unknown };
      if (obj.version === 2 && obj.skills && typeof obj.skills === 'object') {
        const skills: Record<string, SkillSeedEntry> = {};
        for (const [name, value] of Object.entries(obj.skills as Record<string, unknown>)) {
          if (!value || typeof value !== 'object') continue;
          const entry = value as { userOwned?: unknown; files?: unknown };
          const files: Record<string, string> = {};
          if (entry.files && typeof entry.files === 'object') {
            for (const [rel, hash] of Object.entries(entry.files as Record<string, unknown>)) {
              if (typeof hash === 'string') files[rel] = hash;
            }
          }
          skills[name] = entry.userOwned === true ? { userOwned: true, files } : { files };
        }
        return {
          version: 2,
          skills,
          ...(typeof obj.builtinSignature === 'string'
            ? { builtinSignature: obj.builtinSignature }
            : {}),
        };
      }
    }
  } catch {
    // 缺失/损坏：视为空 manifest
  }
  return { version: 2, skills: {} };
}

/** 读取 manifest：缺失/损坏视为空 */
async function readSkillSeedManifestAsync(manifestPath: string): Promise<SkillSeedManifest> {
  try {
    return parseSkillSeedManifest(await readFile(manifestPath, 'utf8'));
  } catch {
    return { version: 2, skills: {} };
  }
}

/**
 * 逐 skill 播种（v2 哈希 manifest）：把包内 skills/ 异步同步到 ~/.moss/skills/。
 * - 新 skill：目标缺失则全量复制；目标已存在且内容与内置一致则接管，否则视为用户自建。
 * - 已有 skill：逐文件比较；目标 == 上次播种指纹 → 用户未改 → 升级；否则保留用户改动。
 * - 用户删除过的 skill（manifest 有记录、目标目录缺失）不补种。
 * - 目标存在但 manifest 无记录且与内置不一致 → userOwned=true，永不覆盖。
 * - 播种失败不阻断启动，仅记录日志。
 */
async function seedBuiltinSkillsAsync(
  builtinDir: string,
  userDir: string,
  logger: Logger,
): Promise<void> {
  try {
    let builtinEntries: string[];
    try {
      builtinEntries = await readdir(builtinDir);
    } catch {
      return;
    }

    try {
      await stat(userDir);
    } catch {
      await mkdirAsync(userDir, { recursive: true });
    }

    const manifestPath = join(userDir, SEED_MANIFEST_FILE);
    const manifest = await readSkillSeedManifestAsync(manifestPath);

    // 轻量签名快路径：内置 skills 未变化且 manifest 命中时，直接跳过逐文件哈希/复制。
    // 用户目录 100MB+ 时全量 sha256 会在后台阻塞事件循环数秒；签名只读目录项与 SKILL.md stat。
    const builtinSignature = await computeBuiltinSkillsSignatureAsync(builtinDir, builtinEntries);
    if (manifest.builtinSignature === builtinSignature && Object.keys(manifest.skills).length > 0) {
      logger.debug('skills seed skipped (signature unchanged)', {
        skills: Object.keys(manifest.skills).length,
      });
      return;
    }

    // 收集内置 skill 名单（仅含 SKILL.md 的目录）
    const builtinChecks = await mapWithConcurrency(
      builtinEntries,
      DEFAULT_IO_CONCURRENCY,
      async (entry) => {
        const dir = join(builtinDir, entry);
        try {
          return (await stat(dir)).isDirectory() && (await fileExistsAsync(join(dir, 'SKILL.md')));
        } catch {
          return false;
        }
      },
    );
    const builtinNames = new Set<string>(builtinEntries.filter((_entry, i) => builtinChecks[i]));

    // v1 迁移：已记录但无指纹的条目，以目标当前内容为基线；
    // 已从内置目录移除的（如 brainstorming/tdd）标记 userOwned，永不覆盖。
    for (const [name, entry] of Object.entries(manifest.skills)) {
      if (Object.keys(entry.files).length > 0) continue;
      const targetDir = join(userDir, name);
      if (await fileExistsAsync(targetDir)) {
        entry.files = await hashDirAsync(targetDir);
        if (!builtinNames.has(name)) entry.userOwned = true;
      }
    }

    let seeded = 0;
    let updated = 0;
    let preserved = 0;
    let skipped = 0;

    for (const entry of builtinEntries) {
      const builtinSkillDir = join(builtinDir, entry);
      try {
        const [isDir, hasSkillMd] = await Promise.all([
          stat(builtinSkillDir).then((st) => st.isDirectory()),
          fileExistsAsync(join(builtinSkillDir, 'SKILL.md')),
        ]);
        if (!isDir || !hasSkillMd) continue;
      } catch {
        continue;
      }

      const targetDir = join(userDir, entry);
      const current = manifest.skills[entry];

      if (!(await fileExistsAsync(targetDir))) {
        // 用户删除过（manifest 有记录）→ 不补种
        if (current) {
          skipped++;
          continue;
        }
        await cpAsync(builtinSkillDir, targetDir, { recursive: true });
        manifest.skills[entry] = { files: await hashDirAsync(builtinSkillDir) };
        seeded++;
        logger.info(t('tools.seededSkill', { name: entry }), {});
        continue;
      }

      if (current?.userOwned) {
        preserved++;
        continue;
      }

      const builtinFiles = await hashDirAsync(builtinSkillDir);

      if (!current) {
        // 目标存在但 manifest 无记录：内容与内置一致则接管，否则视为用户自建
        const targetFiles = await hashDirAsync(targetDir);
        const same =
          Object.keys(builtinFiles).length > 0 &&
          Object.keys(builtinFiles).every((rel) => targetFiles[rel] === builtinFiles[rel]);
        if (same) {
          manifest.skills[entry] = { files: builtinFiles };
          skipped++;
        } else {
          manifest.skills[entry] = { userOwned: true, files: targetFiles };
          preserved++;
        }
        continue;
      }

      // manifest 有记录：逐文件比较（同一 skill 内文件并发处理，失败单项不影响其他文件）
      const oldFiles = current.files;
      const fileChanged = await mapWithConcurrency(
        Object.entries(builtinFiles),
        DEFAULT_IO_CONCURRENCY,
        async ([rel, builtinHash]): Promise<boolean> => {
          const targetFile = join(targetDir, ...rel.split('/'));
          const builtinFile = join(builtinSkillDir, ...rel.split('/'));
          const targetHash = await sha256FileAsync(targetFile);
          if (targetHash === null) {
            // 目标文件缺失 → 从内置补齐
            await mkdirAsync(dirname(targetFile), { recursive: true });
            await copyFileAsync(builtinFile, targetFile);
            oldFiles[rel] = builtinHash;
            return true;
          }
          if (targetHash === oldFiles[rel]) {
            // 用户未改 → 内置更新则覆盖
            if (targetHash !== builtinHash) {
              await copyFileAsync(builtinFile, targetFile);
              oldFiles[rel] = builtinHash;
              return true;
            }
          }
          // 用户改过 → 保留，不更新该文件的基线
          return false;
        },
      );
      const changed = fileChanged.some(Boolean);

      // 内置已删除的文件：停止跟踪；不删除用户目录中的文件（避免误删数据）
      const removedCandidates = Object.keys(oldFiles).filter((rel) => !builtinFiles[rel]);
      if (removedCandidates.length > 0) {
        const removedHashes = await mapWithConcurrency(
          removedCandidates,
          DEFAULT_IO_CONCURRENCY,
          async (rel) => {
            const targetHash = await sha256FileAsync(join(targetDir, ...rel.split('/')));
            return { rel, match: targetHash !== null && targetHash === oldFiles[rel] };
          },
        );
        for (const item of removedHashes) {
          if (item.match) delete oldFiles[item.rel];
        }
      }

      if (changed) updated++;
      else skipped++;
    }

    // 旧 manifest 中已不在内置目录、但仍在用户目录的条目：标记 userOwned，不补种
    for (const [name, entry] of Object.entries(manifest.skills)) {
      if (builtinNames.has(name)) continue;
      const targetDir = join(userDir, name);
      if (!(await fileExistsAsync(targetDir))) continue;
      entry.userOwned = true;
      if (Object.keys(entry.files).length === 0) entry.files = await hashDirAsync(targetDir);
    }

    manifest.builtinSignature = builtinSignature;
    try {
      await writeFileAsync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
    } catch (err) {
      logger.warn(t('tools.seedManifestWriteFailed'), {
        error: err instanceof Error ? err.message : String(err),
      });
    }
    logger.info('skills seed summary', { seeded, updated, preserved, skipped });
  } catch (err) {
    // 播种整体失败：不阻断启动
    logger.warn(t('tools.seedBuiltinSkillsFailed'), {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}

/**
 * 创建 Skill 注册表：从 ~/.moss/skills/ 加载（目录式 SKILL.md + 兼容单文件 .md）。
 * 首次启动播种内置模板。递归监听用户目录实现热重载。
 */
export function createSkillRegistry(
  env: Environment,
  logger: Logger,
  eventBus: EventBus,
  config?: ConfigService,
): SkillRegistry {
  const reg = new SkillRegistryImpl();
  const builtinDir = join(env.packageRoot, 'skills'); // 仅作种子源
  const userDir = join(env.dataDir, 'skills'); // 唯一加载源

  // 启用状态读取器（config.skills[name].enabled，缺省 true）
  if (config) {
    reg.setEnabledReader((name: string) => {
      try {
        const cfg = config.getAppConfig();
        return cfg.skills?.[name]?.enabled !== false;
      } catch {
        return true;
      }
    });
  }

  // 安装等外部写入后可显式重扫：立即注册并广播 resources:changed（不依赖 watch 防抖）
  reg.setRescanFn(() => {
    const names = loadSkillsFromDirSync(reg, userDir, logger);
    for (const name of names) {
      void eventBus.broadcast('resources:changed', { kind: 'skill', name });
    }
    return names;
  });
  reg.setRescanAsyncFn(async () => {
    const names = await loadSkillsFromDirAsync(reg, userDir, logger);
    for (const name of names) {
      void eventBus.broadcast('resources:changed', { kind: 'skill', name });
    }
    return names;
  });

  // 播种 + 加载改为后台分片执行：启动路径立即返回空注册表，
  // tools 模块 warmup 通过 whenReady() 等待完成后再广播。
  const ready = (async (): Promise<void> => {
    await yieldToLoop();
    // 首次启动播种：若 ~/.moss/skills 不存在，从内置目录递归复制
    await seedBuiltinSkillsAsync(builtinDir, userDir, logger);
    await yieldToLoop();
    await loadSkillsFromDirAsync(reg, userDir, logger);
    // watcher 延迟 1s，避免与首条消息抢 CPU
    setTimeout(() => {
      startWatch(reg, userDir, logger, eventBus).catch((err) => {
        logger.debug(t('tools.skillWatchFailed'), {
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }, 1000);
  })();
  reg.setReadyPromise(ready);

  return reg;
}

/** 让出事件循环一轮（分片执行，避免后台重活阻塞首条消息） */
function yieldToLoop(): Promise<void> {
  return new Promise<void>((resolve) => setTimeout(resolve, 0));
}

/** 同步从目录加载：目录式（<name>/SKILL.md）优先，兼容单文件 .md；返回本次新增/变化的技能名 */
function loadSkillsFromDirSync(reg: SkillRegistry, dir: string, logger: Logger): string[] {
  const changed: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return changed;
  }
  for (const entry of entries) {
    const full = join(dir, entry);
    let st: { isDirectory(): boolean; isFile(): boolean };
    try {
      st = statSync(full);
    } catch {
      continue;
    }
    try {
      if (st.isDirectory()) {
        // 目录式 skill：<name>/SKILL.md
        const skillMd = join(full, 'SKILL.md');
        if (fileExists(skillMd)) {
          const skill = parseSkillFile(skillMd, full);
          if (skill && reg.reloadBySourceFile(skillMd, skill) === 'reloaded') {
            changed.push(skill.name);
          }
        }
      } else if (st.isFile() && entry.endsWith('.md')) {
        // 兼容单文件 skill
        const skill = parseSkillFile(full, undefined);
        if (skill && reg.reloadBySourceFile(full, skill) === 'reloaded') {
          changed.push(skill.name);
        }
      }
    } catch (err) {
      logger.warn(t('tools.loadSkillFailed', { file: full }), {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return changed;
}

/** 异步版技能目录加载：并行读取/解析，主线程按目录项顺序注册（结果顺序与同步版一致） */
async function loadSkillsFromDirAsync(
  reg: SkillRegistry,
  dir: string,
  logger: Logger,
): Promise<string[]> {
  let entries: string[];
  try {
    entries = await readdir(dir);
  } catch {
    return [];
  }
  const parsed = await mapWithConcurrency(
    entries,
    DEFAULT_IO_CONCURRENCY,
    async (entry): Promise<{ sourceFile: string; skill: Skill } | null> => {
      const full = join(dir, entry);
      let st: { isDirectory(): boolean; isFile(): boolean };
      try {
        st = await stat(full);
      } catch {
        return null;
      }
      try {
        if (st.isDirectory()) {
          const skillMd = join(full, 'SKILL.md');
          if (await fileExistsAsync(skillMd)) {
            const skill = await parseSkillFileAsync(skillMd, full);
            return skill ? { sourceFile: skillMd, skill } : null;
          }
          return null;
        }
        if (st.isFile() && entry.endsWith('.md')) {
          const skill = await parseSkillFileAsync(full, undefined);
          return skill ? { sourceFile: full, skill } : null;
        }
      } catch (err) {
        logger.warn(t('tools.loadSkillFailed', { file: full }), {
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return null;
    },
  );
  const changed: string[] = [];
  for (const item of parsed) {
    if (!item) continue;
    if (reg.reloadBySourceFile(item.sourceFile, item.skill) === 'reloaded') {
      changed.push(item.skill.name);
    }
  }
  return changed;
}

async function fileExistsAsync(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function readMarketIconUrlAsync(dir: string): Promise<string | undefined> {
  try {
    const raw = await readFile(join(dir, '.market.json'), 'utf8');
    const data = JSON.parse(raw) as { iconUrl?: unknown };
    return typeof data.iconUrl === 'string' && /^https?:\/\//i.test(data.iconUrl)
      ? data.iconUrl
      : undefined;
  } catch {
    return undefined;
  }
}

async function collectSkillFilesAsync(dir: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (current: string): Promise<void> => {
    let entries: string[];
    try {
      entries = await readdir(current);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name.startsWith('.') || name === 'node_modules' || name === '__pycache__') continue;
      const full = join(current, name);
      try {
        const st = await stat(full);
        if (st.isDirectory()) {
          await walk(full);
        } else if (st.isFile()) {
          const rel = relative(dir, full).split(sep).join('/');
          if (rel !== 'SKILL.md') out.push(rel);
        }
      } catch {
        // 跳过
      }
    }
  };
  await walk(dir);
  return out.sort().slice(0, 500);
}

async function parseSkillFileAsync(
  filePath: string,
  dir: string | undefined,
): Promise<Skill | null> {
  const raw = await readFile(filePath, 'utf8');
  const { frontMatter, body } = splitFrontMatter(raw);
  const name = frontMatter.name;
  if (!name || typeof name !== 'string' || !/^[a-z][a-z0-9-]*$/.test(name)) {
    return null;
  }
  const description = typeof frontMatter.description === 'string' ? frontMatter.description : '';
  const icon =
    typeof frontMatter.icon === 'string' && frontMatter.icon ? frontMatter.icon : undefined;
  const allowedTools =
    typeof frontMatter['allowed-tools'] === 'string' && frontMatter['allowed-tools']
      ? (frontMatter['allowed-tools'] as string)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
  const iconUrl = dir ? await readMarketIconUrlAsync(dir) : undefined;
  const files = dir ? await collectSkillFilesAsync(dir) : undefined;
  return {
    name,
    description,
    prompt: body.trim(),
    sourceFile: filePath,
    ...(dir ? { dir } : {}),
    ...(icon ? { icon } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    ...(allowedTools ? { allowedTools } : {}),
    ...(files ? { files } : {}),
  };
}

/**
 * 解析 skill 文件（SKILL.md 或单文件 .md）：YAML front-matter + Markdown body。
 * front-matter：name（必填）、description（可选）、allowed-tools（可选，逗号分隔）、
 * icon（可选，Lucide 名或 .svg 文件名）。
 * 目录式 skill 额外收集 references/scripts/assets 附属文件清单。
 */
function parseSkillFile(filePath: string, dir: string | undefined): Skill | null {
  const raw = readFileSync(filePath, 'utf8');
  const { frontMatter, body } = splitFrontMatter(raw);
  const name = frontMatter.name;
  if (!name || typeof name !== 'string' || !/^[a-z][a-z0-9-]*$/.test(name)) {
    return null;
  }
  const description = typeof frontMatter.description === 'string' ? frontMatter.description : '';
  const icon =
    typeof frontMatter.icon === 'string' && frontMatter.icon ? frontMatter.icon : undefined;
  const allowedTools =
    typeof frontMatter['allowed-tools'] === 'string' && frontMatter['allowed-tools']
      ? (frontMatter['allowed-tools'] as string)
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : undefined;
  const iconUrl = dir ? readMarketIconUrl(dir) : undefined;
  return {
    name,
    description,
    prompt: body.trim(),
    sourceFile: filePath,
    ...(dir ? { dir } : {}),
    ...(icon ? { icon } : {}),
    ...(iconUrl ? { iconUrl } : {}),
    ...(allowedTools ? { allowedTools } : {}),
    ...(dir ? { files: collectSkillFiles(dir) } : {}),
  };
}

/** 读取市场安装写入的 .market.json 图标（仅接受 http(s) URL） */
function readMarketIconUrl(dir: string): string | undefined {
  try {
    const raw = readFileSync(join(dir, '.market.json'), 'utf8');
    const data = JSON.parse(raw) as { iconUrl?: unknown };
    return typeof data.iconUrl === 'string' && /^https?:\/\//i.test(data.iconUrl)
      ? data.iconUrl
      : undefined;
  } catch {
    return undefined;
  }
}

/** 收集目录式 skill 的附属文件（递归；排除 SKILL.md、隐藏项与 node_modules） */
function collectSkillFiles(dir: string): string[] {
  const out: string[] = [];
  const walk = (current: string): void => {
    let entries: string[];
    try {
      entries = readdirSync(current);
    } catch {
      return;
    }
    for (const name of entries) {
      if (name.startsWith('.') || name === 'node_modules' || name === '__pycache__') continue;
      const full = join(current, name);
      try {
        const st = statSync(full);
        if (st.isDirectory()) {
          walk(full);
        } else if (st.isFile()) {
          const rel = relative(dir, full).split(sep).join('/');
          if (rel !== 'SKILL.md') out.push(rel);
        }
      } catch {
        // 跳过
      }
    }
  };
  walk(dir);
  return out.sort().slice(0, 500);
}

function fileExists(path: string): boolean {
  try {
    return nodeFs.existsSync(path);
  } catch {
    return false;
  }
}

/** 热重载事件聚合窗口：Windows 下一次磁盘变更常被拆成多个 fs.watch 事件 */
const SKILL_WATCH_DEBOUNCE_MS = 300;

/** 事件路径是否属于应忽略的噪音（隐藏项 / node_modules / __pycache__） */
function isIgnoredRelPath(relPath: string): boolean {
  return relPath
    .split('/')
    .some((seg) => !seg || seg.startsWith('.') || seg === 'node_modules' || seg === '__pycache__');
}

/** 启动 fs.watch 递归监听用户 skills 目录，实现热重载（防抖批量 + 语义指纹去重） */
async function startWatch(
  reg: SkillRegistry,
  dir: string,
  logger: Logger,
  eventBus: EventBus,
): Promise<void> {
  try {
    await stat(dir);
  } catch {
    // 目录不存在，跳过监听
    return;
  }
  let watcher: FSWatcher;
  try {
    watcher = watch(dir, { recursive: true });
  } catch (err) {
    logger.debug(t('tools.skillDirWatchUnavailable'), {
      error: err instanceof Error ? err.message : String(err),
    });
    return;
  }
  /** 资源变更通知：广播给订阅方（前端 WS 刷新等） */
  function notify(name: string): void {
    void eventBus.broadcast('resources:changed', { kind: 'skill', name });
  }
  /** 重载一个 skill 来源（目录式 SKILL.md 或单文件 .md）；文件不存在则移除 */
  function reloadPath(full: string, isDirSkill: boolean): void {
    try {
      if (!fileExists(full)) {
        // 仅当确实移除过注册项时才记日志/广播，避免重复事件刷屏
        const removed = reg.removeBySourceFile(full);
        if (removed) {
          logger.info(t('tools.skillRemoved', { file: full }));
          notify(removed);
        }
        return;
      }
      const skill = parseSkillFile(full, isDirSkill ? join(full, '..') : undefined);
      if (!skill) {
        // 半写入/暂态无效内容：保留旧版本，等下一次事件修复（不能当作删除）
        logger.warn(t('tools.skillReloadInvalidSkipped', { file: full }));
        return;
      }
      const result = reg.reloadBySourceFile(full, skill);
      if (result === 'reloaded') {
        logger.info(t('tools.skillReloaded', { name: skill.name }), { file: full });
        notify(skill.name);
      } else if (result === 'unchanged') {
        logger.debug(t('tools.skillReloadUnchanged', { name: skill.name }), { file: full });
      } else {
        logger.debug(t('tools.skillReloadConflict', { name: skill.name, file: full }));
      }
    } catch (err) {
      logger.warn(t('tools.reloadSkillFailed', { file: full }), {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // 同一个 SKILL.md 的来源路径合并处理；删除后 300ms 内重建不会触发误移除
  const pending = new Map<string, boolean>();
  let debounce: ReturnType<typeof setTimeout> | null = null;
  const flush = (): void => {
    debounce = null;
    const entries = Array.from(pending);
    pending.clear();
    for (const [full, isDirSkill] of entries) reloadPath(full, isDirSkill);
  };
  const schedule = (full: string, isDirSkill: boolean): void => {
    pending.set(full, isDirSkill);
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(flush, SKILL_WATCH_DEBOUNCE_MS);
  };

  watcher.on('change', (_eventType: string, filename: string | Buffer | null) => {
    if (filename === null || Buffer.isBuffer(filename)) return;
    const name: string = filename.replace(/\\/g, '/');
    if (!name) return;
    const segs = name.split('/');
    if (segs.length === 1) {
      // 根层：单文件 .md 或 skill 目录本身的创建/删除/重命名
      if (isIgnoredRelPath(name)) return;
      if (name.endsWith('.md')) {
        const full = join(dir, name);
        // 同名目录式 skill 优先：先查 <basename>/SKILL.md
        const base = name.replace(/\.md$/i, '');
        const dirSkillMd = join(dir, base, 'SKILL.md');
        if (fileExists(dirSkillMd)) {
          schedule(dirSkillMd, true);
        } else {
          schedule(full, false);
        }
      } else {
        // 目录事件：尝试加载 <name>/SKILL.md，不存在则移除该 skill
        schedule(join(dir, name, 'SKILL.md'), true);
      }
    } else {
      // 子路径事件：目录式 skill 内部变更 → 重载该 skill 的 SKILL.md
      if (isIgnoredRelPath(name)) return;
      schedule(join(dir, segs[0], 'SKILL.md'), true);
    }
  });
  // watcher 的 error 事件若无监听会抛出并终止进程
  watcher.on('error', (err: Error) => {
    logger.warn(t('tools.skillDirWatchUnavailable'), { error: err.message });
  });
}

// ============================================================================
// 同步 fs 操作封装（避免在初始化路径中引入异步复杂性）
// ============================================================================
// Bun 与 Node 均提供同步 API；这里通过 require 拿到 node:fs 的同步版本。

function readdirSync(dir: string): string[] {
  return nodeFs.readdirSync(dir) as string[];
}

function statSync(path: string): { isDirectory(): boolean; isFile(): boolean } {
  return nodeFs.statSync(path) as { isDirectory(): boolean; isFile(): boolean };
}

function readFileSync(path: string, encoding: BufferEncoding): string {
  return nodeFs.readFileSync(path, encoding);
}
