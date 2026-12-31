// src/modules/tools/shared/agent-seed.ts
// agent/ 提示词目录播种 + 内容指纹自动迁移。
// 首次运行：从 <packageRoot>/agent/ 递归复制到 ~/.moss/agent/（含 prompt/ 与 documents/）。
// 已初始化：先清理废弃路径，再把旧布局（根级模块目录 / prompts/）迁入 prompt/，
// 最后逐文件内容指纹对比同步——用户未修改的文件自动升级到新版，
// 用户修改过的文件保留不动（内容哈希不匹配任何已知播种指纹）。
// 指纹记录：~/.moss/agent/.seed-manifest.json（path → 上次播种内容 sha256）。
// 失败不阻断启动（静默降级，调用方各自处理目录缺失场景）。
// 附带清理历史遗留：旧版 prompts/ 一层嵌套、早期误放入 main/ 子目录的提示词与已移除的 spec 目录（见 DEPRECATED_SEED_PATHS）。

import { createHash } from 'node:crypto';
import {
  copyFileSync,
  cpSync,
  type Dirent,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  copyFile,
  cp,
  mkdir,
  readdir as readdirAsync,
  readFile,
  rm as rmAsync,
  stat,
  writeFile,
} from 'node:fs/promises';
import { dirname, join, relative, sep } from 'node:path';

import type { Environment } from '../../../core/types';
import { DEFAULT_STAT_CONCURRENCY, mapWithConcurrency } from '../../../utils/concurrency';

/** 是否已执行过本次进程内的播种检查（幂等加速；stat 代价低，但避免重复日志/IO） */
let seeded = false;
/** 异步播种进行中：同步调用方据此直接视为已播种，避免并发重复劳动 */
let seedingInProgress = false;
/**
 * 首次全量复制（dest 不存在时的 cp）进行中。
 * 此时用户目录只包含部分文件，读取方（工作台注册表等）应回退到只读的包内目录，
 * 避免扫描到半成品数据或为重复 IO 付费；复制完成后该标记立即复位。
 */
let initialCopyInProgress = false;

/** 首次全量复制是否进行中（供只读注册表在播种窗口内回退包内不可变数据） */
export function isAgentInitialCopyInProgress(): boolean {
  return initialCopyInProgress;
}

/** 已知旧版种子内容指纹（relpath → sha256 列表）。 */
const LEGACY_MAIN_SYSTEM_HASHES: ReadonlyArray<string> = [
  '61a92fc6c815da130d26a3f17ebe0d87d954bb897f9eda175b6fd901659d64f0',
  'd56794dff898e11fe8fdaafbc8c6e196a8b62e5a99a939cb7cb4b31745b06bf8',
  // 二期版本（环境变量注入版）：rules 并入 system、环境信息迁往 env-context 前的形态
  '5008ed358b2239ceeab49d6ec42a31c8aec809e9f3ab08b6fcc402c1fe69bf54',
  // 二期落地版（rules 并入 + 环境信息迁 env-context）：三期新增语言思考/输出渲染段前的形态
  '83a6f4069fe6ca3c1849a29f3c171e13366204b842d4b0f022ab9af614c47169',
];

/** main/rules.md 历史种子哈希（内容已并入 system.md，仅用于迁移识别） */
const LEGACY_MAIN_RULES_HASHES: ReadonlyArray<string> = [
  '9a80c5af645cf3feffacf6cfe936349424c19085fa0cfff09c1659c799b91928',
  'afecb8d831bd60b5c9254def1e9baac7974989fa3481079c1d2e8c2114d8e48a',
  '166d069be3dd54329e74fd53a04e302b3de075cd0a7088f8970ab4bee3e3c5f7',
];

/**
 * 已知旧版种子内容指纹（relpath → sha256 列表）。
 * 用于 manifest 缺失时的首次迁移：目标内容命中任一旧指纹 = 用户未修改的旧版 → 升级。
 * 后续版本演进由 manifest 机制接管，新迁移时在此追加旧指纹即可。
 * 同时登记旧布局键与新布局键（prompt/...），覆盖「manifest 缺失 + 已完成目录迁移」场景。
 */
const LEGACY_SEED_HASHES: Readonly<Record<string, ReadonlyArray<string>>> = {
  'main/system.md': LEGACY_MAIN_SYSTEM_HASHES,
  'main/rules.md': LEGACY_MAIN_RULES_HASHES,
  'prompt/main/system.md': LEGACY_MAIN_SYSTEM_HASHES,
  'prompt/main/rules.md': LEGACY_MAIN_RULES_HASHES,
};

/** manifest 文件名（~/.moss/agent/ 下） */
const MANIFEST_FILE = '.seed-manifest.json';

/**
 * 已废弃的种子路径（relpath，相对 ~/.moss/agent/）。
 * 系统提示词加载器只读 main/*.md，早期版本误放进 main/ 子目录的提示词从未生效；
 * spec 功能已整体移除；rules.md 内容已并入 system.md（rules 解析段同步移除）；
 * base.md 已更名为 identity.md（identity 本就是加载器第二候选名）。
 * 启动播种时从用户目录清理残留（幂等）。
 */
const DEPRECATED_SEED_PATHS: ReadonlyArray<string> = [
  'main/system',
  'main/base',
  'main/base.md',
  'main/rule',
  'main/spec',
  'main/rules.md',
  // 提示词精简（去英文/去 fallback/合并 distill）：清理用户目录残留
  'agenteam/usage-en.md',
  // usage-zh.md 更名为 usage.md：清理用户目录旧文件（新文件由本次播种写入）
  'subagent/usage-zh.md',
  // agenteam 模块整体废弃：旧工具说明与模板目录迁往 subagent
  'agenteam',
  'fallback',
  'memory/distill-system.md',
];

/** 旧版提示词模块目录（相对 ~/.moss/agent/）：整体迁入 prompt/ 下 */
const LEGACY_PROMPT_DIRS: ReadonlyArray<string> = [
  'main',
  'subagent',
  'code-mode',
  'compact',
  'context',
  'heal',
  'insight',
  'mcp',
  'memory',
  'rules',
  'safety',
  'title',
  'tool-result',
  'translate',
];

/** 源/目标文件 stat 快照（v2 manifest）：未变化时跳过读取与哈希 */
interface SeedFileStat {
  srcSize: number;
  srcMtimeMs: number;
  dstSize: number;
  dstMtimeMs: number;
}

interface SeedManifest {
  version: 1 | 2;
  /** relpath（posix）→ 上次播种内容 sha256 */
  files: Record<string, string>;
  /** v2：每个文件的源/目标 stat 快照（缺失则退化为全量哈希比对） */
  stats?: Record<string, SeedFileStat>;
  /**
   * 源目录轻量签名（relpath + size + mtimeMs 的 sha256）。
   * 命中且用户目录存在时跳过全量 stat/哈希比对，避免首条消息/启动被 4MB 级提示词播种阻塞。
   */
  sourceSignature?: string;
}

function isSeedFileStat(value: unknown): value is SeedFileStat {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.srcSize === 'number' &&
    typeof v.srcMtimeMs === 'number' &&
    typeof v.dstSize === 'number' &&
    typeof v.dstMtimeMs === 'number'
  );
}

function statsMatch(
  prev: SeedFileStat | undefined,
  src: { size: number; mtimeMs: number },
  dst: { size: number; mtimeMs: number },
): boolean {
  return (
    prev !== undefined &&
    prev.srcSize === src.size &&
    prev.srcMtimeMs === src.mtimeMs &&
    prev.dstSize === dst.size &&
    prev.dstMtimeMs === dst.mtimeMs
  );
}

function sha256(buf: Buffer): string {
  return createHash('sha256').update(buf).digest('hex');
}

/** 递归枚举目录下所有文件的绝对路径 */
function listFilesRecursive(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string): void => {
    let entries: string[] = [];
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const name of entries) {
      const full = join(dir, name);
      try {
        if (statSync(full).isDirectory()) {
          walk(full);
        } else {
          out.push(full);
        }
      } catch {
        // 单项失败忽略
      }
    }
  };
  walk(root);
  return out;
}

/** 异步判断路径是否存在（启动播种路径不使用同步 existsSync） */
async function pathExistsAsync(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/** 递归枚举目录下所有文件的绝对路径（异步版） */
async function listFilesRecursiveAsync(root: string): Promise<string[]> {
  const out: string[] = [];
  const walk = async (dir: string): Promise<void> => {
    let entries: Dirent[] = [];
    try {
      entries = await readdirAsync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) await walk(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  await walk(root);
  return out;
}

/** 单目录迁移（异步版）：from/** → to/**（只复制目标不存在的文件） */
async function migrateDirIfPossibleAsync(from: string, to: string): Promise<boolean> {
  let ok = true;
  const files = await listFilesRecursiveAsync(from);
  let processed = 0;
  for (const file of files) {
    processed++;
    if (processed % 16 === 0) await yieldToEventLoop();
    const rel = relative(from, file).split(sep).join('/');
    const target = join(to, ...rel.split('/'));
    try {
      if (await pathExistsAsync(target)) continue;
      await mkdir(join(target, '..'), { recursive: true });
      await copyFile(file, target);
    } catch {
      ok = false;
    }
  }
  return ok;
}

/** 旧目录布局迁移（异步版） */
async function migrateLegacyPromptLayoutAsync(dest: string): Promise<void> {
  const promptRoot = join(dest, 'prompt');
  for (const name of LEGACY_PROMPT_DIRS) {
    const legacy = join(dest, name);
    let isDir = false;
    try {
      isDir = (await stat(legacy)).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) continue;
    if (!(await migrateDirIfPossibleAsync(legacy, join(promptRoot, name)))) continue;
    try {
      await rmAsync(legacy, { recursive: true, force: true });
    } catch {
      // 删除失败忽略（文件已迁移，下次启动重试清理）
    }
  }
  const legacyPrompts = join(dest, 'prompts');
  if (!(await pathExistsAsync(legacyPrompts))) return;
  if (!(await migrateDirIfPossibleAsync(legacyPrompts, promptRoot))) return;
  try {
    await rmAsync(legacyPrompts, { recursive: true, force: true });
  } catch {
    // 删除失败忽略
  }
}

/** 旧 code-mode 提示词目录迁移（异步版） */
async function migrateLegacyPtcPromptAsync(dest: string): Promise<void> {
  const targetDir = join(dest, 'prompt', 'ptc');
  const sources = [join(dest, 'prompt', 'code-mode'), join(dest, 'code-mode')];
  for (const source of sources) {
    let isDir = false;
    try {
      isDir = (await stat(source)).isDirectory();
    } catch {
      isDir = false;
    }
    if (!isDir) continue;
    const files = await listFilesRecursiveAsync(source);
    let ok = true;
    for (const file of files) {
      const rel = relative(source, file).split(sep).join('/');
      const renamed = rel === 'ptc.md' ? 'main.md' : rel === 'super-ptc.md' ? 'super.md' : rel;
      const target = join(targetDir, ...renamed.split('/'));
      try {
        if (await pathExistsAsync(target)) continue;
        await mkdir(join(target, '..'), { recursive: true });
        await copyFile(file, target);
      } catch {
        ok = false;
      }
    }
    if (!ok) continue;
    try {
      await rmAsync(source, { recursive: true, force: true });
    } catch {
      // 删除失败忽略
    }
  }
}

/** 清理废弃种子路径（异步版） */
async function cleanupDeprecatedSeedPathsAsync(dest: string): Promise<void> {
  for (const rel of DEPRECATED_SEED_PATHS) {
    const target = join(dest, ...rel.split('/'));
    try {
      if (await pathExistsAsync(target)) {
        await rmAsync(target, { recursive: true, force: true });
      }
    } catch {
      // 单项失败忽略
    }
  }
}

/**
 * 单目录迁移：from/** → to/**（只复制目标不存在的文件，不覆盖新布局）。
 * 任一文件复制失败返回 false，调用方保留旧目录，下次启动重试。
 */
function migrateDirIfPossible(from: string, to: string): boolean {
  let ok = true;
  for (const file of listFilesRecursive(from)) {
    const rel = relative(from, file).split(sep).join('/');
    const target = join(to, ...rel.split('/'));
    try {
      if (existsSync(target)) continue;
      mkdirSync(join(target, '..'), { recursive: true });
      copyFileSync(file, target);
    } catch {
      ok = false;
    }
  }
  return ok;
}

/**
 * 旧目录布局迁移：~/.moss/agent/{<module>,prompts}/** → ~/.moss/agent/prompt/**（保留用户改动）。
 * - 先迁根级旧模块目录（较新），再用历史 prompts/ 补缺；
 * - 目标文件已存在 → 跳过（新布局优先，不覆盖用户现有文件）；
 * - 全部复制成功后才删除旧目录；失败则保留，下次启动重试；
 * - 幂等：旧目录不存在时直接返回。
 */
function migrateLegacyPromptLayout(dest: string): void {
  const promptRoot = join(dest, 'prompt');

  for (const name of LEGACY_PROMPT_DIRS) {
    const legacy = join(dest, name);
    if (!existsSync(legacy) || !statSync(legacy).isDirectory()) continue;
    if (!migrateDirIfPossible(legacy, join(promptRoot, name))) continue;
    try {
      rmSync(legacy, { recursive: true, force: true });
    } catch {
      // 删除失败忽略（文件已迁移，下次启动重试清理）
    }
  }

  const legacyPrompts = join(dest, 'prompts');
  if (!existsSync(legacyPrompts)) return;
  if (!migrateDirIfPossible(legacyPrompts, promptRoot)) return;
  try {
    rmSync(legacyPrompts, { recursive: true, force: true });
  } catch {
    // 删除失败忽略（已迁移文件不受影响）
  }
}

/**
 * 旧 code-mode 提示词目录迁移：`prompt/code-mode` / `code-mode` → `prompt/ptc`。
 * 文件重命名：ptc.md → main.md，super-ptc.md → super.md；目标已存在时保留目标（新布局优先）。
 * 全部复制成功后才删除源目录；失败保留，下次启动重试。
 */
function migrateLegacyPtcPrompt(dest: string): void {
  const targetDir = join(dest, 'prompt', 'ptc');
  const sources = [join(dest, 'prompt', 'code-mode'), join(dest, 'code-mode')];
  for (const source of sources) {
    try {
      if (!existsSync(source) || !statSync(source).isDirectory()) continue;
    } catch {
      continue;
    }
    const files = listFilesRecursive(source);
    let ok = true;
    for (const file of files) {
      const rel = relative(source, file).split(sep).join('/');
      const renamed = rel === 'ptc.md' ? 'main.md' : rel === 'super-ptc.md' ? 'super.md' : rel;
      const target = join(targetDir, ...renamed.split('/'));
      try {
        if (existsSync(target)) continue;
        mkdirSync(join(target, '..'), { recursive: true });
        copyFileSync(file, target);
      } catch {
        ok = false;
      }
    }
    if (!ok) continue;
    try {
      rmSync(source, { recursive: true, force: true });
    } catch {
      // 删除失败忽略：文件已迁移，下次启动重试清理
    }
  }
}

/** 解析 manifest 文本（缺失/损坏返回空 manifest；兼容 v1） */
function parseManifest(rawText: string): SeedManifest {
  try {
    const raw = JSON.parse(rawText) as Partial<SeedManifest>;
    if (raw && typeof raw === 'object' && raw.files && typeof raw.files === 'object') {
      const stats: Record<string, SeedFileStat> = {};
      if (raw.stats && typeof raw.stats === 'object') {
        for (const [rel, value] of Object.entries(raw.stats)) {
          if (isSeedFileStat(value)) stats[rel] = value;
        }
      }
      return {
        version: raw.version === 2 ? 2 : 1,
        files: raw.files as Record<string, string>,
        ...(Object.keys(stats).length > 0 ? { stats } : {}),
        ...(typeof raw.sourceSignature === 'string'
          ? { sourceSignature: raw.sourceSignature }
          : {}),
      };
    }
  } catch {
    // 缺失/损坏：视为无记录
  }
  return { version: 1, files: {} };
}

/** 读取 manifest（缺失/损坏返回空 manifest） */
function readManifest(manifestPath: string): SeedManifest {
  try {
    return parseManifest(readFileSync(manifestPath, 'utf8'));
  } catch {
    return { version: 1, files: {} };
  }
}

async function readManifestAsync(manifestPath: string): Promise<SeedManifest> {
  try {
    return parseManifest(await readFile(manifestPath, 'utf8'));
  } catch {
    return { version: 1, files: {} };
  }
}

/**
 * manifest 旧键重映射：旧模块键与历史 prompts/ 键 → prompt/ 前缀键。
 * 根模块键优先，prompts/ 只补缺，避免旧目录覆盖较新的根目录版本。
 */
function remapLegacyManifest(files: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [rel, hash] of Object.entries(files)) {
    const legacyModule = LEGACY_PROMPT_DIRS.some((name) => rel.startsWith(`${name}/`));
    if (legacyModule) {
      const mapped = `prompt/${rel}`;
      if (!(mapped in out)) out[mapped] = hash;
      continue;
    }
    if (rel.startsWith('prompts/')) continue;
    out[rel] = hash;
  }
  for (const [rel, hash] of Object.entries(files)) {
    if (!rel.startsWith('prompts/')) continue;
    const mapped = `prompt/${rel.slice('prompts/'.length)}`;
    if (!(mapped in out)) out[mapped] = hash;
  }
  // code-mode → ptc 目录/文件重命名：把旧 manifest 键映射到新路径，
  // 保证用户修改过的旧提示词在迁移后仍被判定为“用户版”，不会被新版覆盖。
  const renamed: Record<string, string> = {};
  for (const [rel, hash] of Object.entries(out)) {
    if (rel.startsWith('prompt/code-mode/')) {
      const file = rel.slice('prompt/code-mode/'.length);
      const name = file === 'ptc.md' ? 'main.md' : file === 'super-ptc.md' ? 'super.md' : file;
      const mapped = `prompt/ptc/${name}`;
      if (!(mapped in renamed)) renamed[mapped] = hash;
      continue;
    }
    renamed[rel] = hash;
  }
  return renamed;
}

function writeManifest(manifestPath: string, manifest: SeedManifest): void {
  try {
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), 'utf8');
  } catch {
    // 写失败静默：下次启动会重走对比（幂等）
  }
}

/** 源目录轻量签名：只 stat，不读内容 */
function computeSourceSignature(src: string): string {
  const files = listFilesRecursive(src).sort();
  const parts: string[] = [];
  for (const file of files) {
    try {
      const st = statSync(file);
      parts.push(`${relative(src, file).split(sep).join('/')}:${st.size}:${st.mtimeMs}`);
    } catch {
      // 单项失败忽略
    }
  }
  return sha256(Buffer.from(parts.join('|'), 'utf8'));
}

async function computeSourceSignatureAsync(src: string): Promise<string> {
  const files = (await listFilesRecursiveAsync(src)).sort();
  const entries = await mapWithConcurrency(
    files,
    DEFAULT_STAT_CONCURRENCY,
    async (file): Promise<string | null> => {
      try {
        const st = await stat(file);
        return `${relative(src, file).split(sep).join('/')}:${st.size}:${st.mtimeMs}`;
      } catch {
        // 单项失败忽略
        return null;
      }
    },
  );
  return sha256(Buffer.from(entries.filter((e): e is string => e !== null).join('|'), 'utf8'));
}

/** 清理用户目录中已废弃的种子路径（幂等；单项失败不阻断，下次启动重试） */
function cleanupDeprecatedSeedPaths(dest: string): void {
  for (const rel of DEPRECATED_SEED_PATHS) {
    const target = join(dest, ...rel.split('/'));
    try {
      if (existsSync(target)) rmSync(target, { recursive: true, force: true });
    } catch {
      // 单项失败忽略
    }
  }
}

/**
 * 播种内置 agent 提示词到 ~/.moss/agent/（带内容指纹自动迁移）。
 * 失败不阻断启动（静默降级，调用方各自处理目录缺失场景）。
 */
export function seedBuiltinAgentPrompts(env: Environment): boolean {
  if (seeded || seedingInProgress) return true;
  const src = join(env.packageRoot, 'agent');
  const dest = join(env.dataDir, 'agent');
  try {
    if (!existsSync(src)) {
      // 无种子源（异常安装），跳过；调用方回退到各自默认逻辑
      seeded = true;
      return false;
    }
    const sourceSignature = computeSourceSignature(src);
    const manifestPath = join(dest, MANIFEST_FILE);
    if (existsSync(dest)) {
      const existing = readManifest(manifestPath);
      if (existing.sourceSignature === sourceSignature && Object.keys(existing.files).length > 0) {
        seeded = true;
        return true;
      }
    }
    // 旧布局迁移在清理废弃路径之后执行，避免把历史误放入 main 子目录的内容搬进新布局
    if (!existsSync(dest)) {
      // 首次初始化：全量复制 + 记录 manifest
      cpSync(src, dest, { recursive: true });
      // 复制源可能是历史构建产物：先清理废弃路径，再把旧 prompts/ 层归位
      cleanupDeprecatedSeedPaths(dest);
      migrateLegacyPromptLayout(dest);
      migrateLegacyPtcPrompt(dest);
      const files: Record<string, string> = {};
      const stats: Record<string, SeedFileStat> = {};
      for (const file of listFilesRecursive(src)) {
        const rel = relative(src, file).split(sep).join('/');
        try {
          const srcStat = statSync(file);
          const dstStat = statSync(join(dest, ...rel.split('/')));
          // 首次播种只复制 + stat，不读内容算哈希：4MB/245 文件全量 sha256 会阻塞启动/首条消息；
          // 后续源签名变化时才按需计算哈希比对。
          files[rel] = '';
          stats[rel] = {
            srcSize: srcStat.size,
            srcMtimeMs: srcStat.mtimeMs,
            dstSize: dstStat.size,
            dstMtimeMs: dstStat.mtimeMs,
          };
        } catch {
          // 单项失败忽略
        }
      }
      writeManifest(join(dest, MANIFEST_FILE), {
        version: 2,
        files,
        stats,
        sourceSignature,
      });
      seeded = true;
      return true;
    }

    // 已初始化：先清理历史遗留的废弃路径，再把旧布局迁入 prompt/，最后做逐文件内容指纹同步
    cleanupDeprecatedSeedPaths(dest);
    migrateLegacyPromptLayout(dest);
    migrateLegacyPtcPrompt(dest);
    const oldManifest = readManifest(manifestPath);
    const previousFiles = remapLegacyManifest(oldManifest.files);
    const previousStats = oldManifest.stats ?? {};
    const newFiles: Record<string, string> = {};
    const newStats: Record<string, SeedFileStat> = {};
    for (const file of listFilesRecursive(src)) {
      const rel = relative(src, file).split(sep).join('/');
      const target = join(dest, ...rel.split('/'));
      let srcStat: { size: number; mtimeMs: number };
      try {
        srcStat = statSync(file);
      } catch {
        continue;
      }
      let dstStat: { size: number; mtimeMs: number } | null = null;
      try {
        dstStat = statSync(target);
      } catch {
        dstStat = null;
      }
      const prevStat = previousStats[rel];
      const prevHash = previousFiles[rel];
      if (prevHash !== undefined && dstStat !== null && statsMatch(prevStat, srcStat, dstStat)) {
        // 源/目标 stat 与上次播种一致：跳过读取与哈希（启动期大头开销）
        newFiles[rel] = prevHash;
        if (prevStat) newStats[rel] = prevStat;
        continue;
      }
      const srcHash = sha256(readFileSync(file));
      let targetHash: string | null = null;
      try {
        if (dstStat !== null) targetHash = sha256(readFileSync(target));
      } catch {
        targetHash = null;
      }
      let finalHash: string | null = null;
      if (targetHash === null) {
        // 目标缺失 → 复制
        mkdirSync(dirname(target), { recursive: true });
        copyFileSync(file, target);
        finalHash = srcHash;
      } else if (targetHash === srcHash) {
        // 已最新
        finalHash = srcHash;
      } else {
        const seededHash = previousFiles[rel];
        const legacyHashes = LEGACY_SEED_HASHES[rel];
        // 首次播种为省哈希写入空前缀（''）：此时若目标 stat 仍与播种时一致，
        // 可判定用户未修改 → 允许随内置源升级；目标 stat 变了则保守保留用户内容。
        const targetUnchangedSinceSeed =
          prevStat !== undefined &&
          dstStat !== null &&
          dstStat.size === prevStat.dstSize &&
          dstStat.mtimeMs === prevStat.dstMtimeMs;
        if (
          targetHash === seededHash ||
          (seededHash === '' && targetUnchangedSinceSeed) ||
          (legacyHashes && legacyHashes.includes(targetHash))
        ) {
          // 目标 == 上次播种内容 / 已知旧版种子 → 用户未修改 → 升级为新版
          copyFileSync(file, target);
          finalHash = srcHash;
        }
        // 用户修改过 → 保留不动；manifest 不记该文件播种哈希（下次源再变仍判定为用户版）
      }
      if (finalHash !== null) {
        newFiles[rel] = finalHash;
        try {
          const after = statSync(target);
          newStats[rel] = {
            srcSize: srcStat.size,
            srcMtimeMs: srcStat.mtimeMs,
            dstSize: after.size,
            dstMtimeMs: after.mtimeMs,
          };
        } catch {
          // stat 失败忽略（下次仍走哈希比对）
        }
      }
    }
    writeManifest(manifestPath, {
      version: 2,
      files: newFiles,
      stats: newStats,
      sourceSignature,
    });
    seeded = true;
    return true;
  } catch {
    // 播种失败不阻断，返回 false 让调用方走兜底
    return false;
  }
}

/** 让出事件循环（异步播种逐批处理，避免长同步 IO 阻塞 WS 握手/健康检查） */
async function yieldToEventLoop(): Promise<void> {
  await new Promise<void>((resolve) => setImmediate(resolve));
}

/**
 * 异步播种版本（deferred 模块初始化用）：
 * - 与同步版共享 v2 manifest stat 快路径与 seeded 状态；
 * - 逐文件 await fs/promises 并每 16 个文件让出事件循环，保证端口就绪后事件循环可响应
 *   （TUI 启动时能立即完成健康检查与 WS 握手）。
 */
export async function seedBuiltinAgentPromptsAsync(env: Environment): Promise<boolean> {
  if (seeded || seedingInProgress) return true;
  seedingInProgress = true;
  const src = join(env.packageRoot, 'agent');
  const dest = join(env.dataDir, 'agent');
  try {
    // 入口先让出事件循环，避免 async 函数第一个 await 之前的同步段阻塞端口就绪后的请求
    await yieldToEventLoop();
    if (!(await pathExistsAsync(src))) {
      seeded = true;
      return false;
    }
    const sourceSignature = await computeSourceSignatureAsync(src);
    if (await pathExistsAsync(dest)) {
      const existing = await readManifestAsync(join(dest, MANIFEST_FILE));
      if (existing.sourceSignature === sourceSignature && Object.keys(existing.files).length > 0) {
        seeded = true;
        return true;
      }
    }
    if (!(await pathExistsAsync(dest))) {
      initialCopyInProgress = true;
      try {
        await cp(src, dest, { recursive: true });
      } finally {
        initialCopyInProgress = false;
      }
      await cleanupDeprecatedSeedPathsAsync(dest);
      await migrateLegacyPromptLayoutAsync(dest);
      await migrateLegacyPtcPromptAsync(dest);
      const files: Record<string, string> = {};
      const stats: Record<string, SeedFileStat> = {};
      const srcFiles = await listFilesRecursiveAsync(src);
      const manifestEntries = await mapWithConcurrency(
        srcFiles,
        DEFAULT_STAT_CONCURRENCY,
        async (file): Promise<{ rel: string; info: SeedFileStat } | null> => {
          const rel = relative(src, file).split(sep).join('/');
          try {
            const [srcStat, dstStat] = await Promise.all([
              stat(file),
              stat(join(dest, ...rel.split('/'))),
            ]);
            // 首次播种不读内容算哈希（见同步版说明）；后续变更时再按需哈希比对
            return {
              rel,
              info: {
                srcSize: srcStat.size,
                srcMtimeMs: srcStat.mtimeMs,
                dstSize: dstStat.size,
                dstMtimeMs: dstStat.mtimeMs,
              },
            };
          } catch {
            // 单项失败忽略
            return null;
          }
        },
      );
      for (const entry of manifestEntries) {
        if (!entry) continue;
        files[entry.rel] = '';
        stats[entry.rel] = entry.info;
      }
      await writeFile(
        join(dest, MANIFEST_FILE),
        JSON.stringify({ version: 2, files, stats, sourceSignature }, null, 2),
        'utf8',
      );
      seeded = true;
      return true;
    }

    await cleanupDeprecatedSeedPathsAsync(dest);
    await migrateLegacyPromptLayoutAsync(dest);
    await migrateLegacyPtcPromptAsync(dest);
    const manifestPath = join(dest, MANIFEST_FILE);
    const oldManifest = await readManifestAsync(manifestPath);
    const previousFiles = remapLegacyManifest(oldManifest.files);
    const previousStats = oldManifest.stats ?? {};
    const newFiles: Record<string, string> = {};
    const newStats: Record<string, SeedFileStat> = {};
    let processed = 0;
    for (const file of await listFilesRecursiveAsync(src)) {
      const rel = relative(src, file).split(sep).join('/');
      const target = join(dest, ...rel.split('/'));
      processed++;
      if (processed % 16 === 0) await yieldToEventLoop();
      let srcStat: { size: number; mtimeMs: number };
      try {
        srcStat = await stat(file);
      } catch {
        continue;
      }
      let dstStat: { size: number; mtimeMs: number } | null = null;
      try {
        dstStat = await stat(target);
      } catch {
        dstStat = null;
      }
      const prevStat = previousStats[rel];
      const prevHash = previousFiles[rel];
      if (prevHash !== undefined && dstStat !== null && statsMatch(prevStat, srcStat, dstStat)) {
        newFiles[rel] = prevHash;
        if (prevStat) newStats[rel] = prevStat;
        continue;
      }
      const srcHash = sha256(await readFile(file));
      let targetHash: string | null = null;
      try {
        if (dstStat !== null) targetHash = sha256(await readFile(target));
      } catch {
        targetHash = null;
      }
      let finalHash: string | null = null;
      if (targetHash === null) {
        await mkdir(dirname(target), { recursive: true });
        await copyFile(file, target);
        finalHash = srcHash;
      } else if (targetHash === srcHash) {
        finalHash = srcHash;
      } else {
        const seededHash = previousFiles[rel];
        const legacyHashes = LEGACY_SEED_HASHES[rel];
        // 与同步版一致：首次播种的空哈希基线用「目标 stat 未变」推断用户未修改
        const targetUnchangedSinceSeed =
          prevStat !== undefined &&
          dstStat !== null &&
          dstStat.size === prevStat.dstSize &&
          dstStat.mtimeMs === prevStat.dstMtimeMs;
        if (
          targetHash === seededHash ||
          (seededHash === '' && targetUnchangedSinceSeed) ||
          (legacyHashes && legacyHashes.includes(targetHash))
        ) {
          await copyFile(file, target);
          finalHash = srcHash;
        }
      }
      if (finalHash !== null) {
        newFiles[rel] = finalHash;
        try {
          const after = await stat(target);
          newStats[rel] = {
            srcSize: srcStat.size,
            srcMtimeMs: srcStat.mtimeMs,
            dstSize: after.size,
            dstMtimeMs: after.mtimeMs,
          };
        } catch {
          // stat 失败忽略
        }
      }
    }
    await writeFile(
      manifestPath,
      JSON.stringify({ version: 2, files: newFiles, stats: newStats, sourceSignature }, null, 2),
      'utf8',
    );
    seeded = true;
    return true;
  } catch {
    return false;
  } finally {
    seedingInProgress = false;
  }
}
