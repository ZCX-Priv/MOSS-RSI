// UI/TUI/src/history.ts
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

import { DATA_DIR } from './lib/paths';

const HISTORY_DIR = DATA_DIR;
const HISTORY_FILE = join(HISTORY_DIR, 'history.jsonl');
const HISTORY_LOCK = `${HISTORY_FILE}.lock`;

/** 一条持久化的输入历史条目。 */
export type HistoryEntry = {
  text: string;
  /** Unix 毫秒时间戳。 */
  ts: number;
  /**
   * 提交输入时所处工作区的规范化 cwd。在历史记录变为按项目作用域之前写入的
   * 条目上没有此字段；这些遗留条目会在每个项目中保持可见，直到该项目自己的
   * 条目将它们挤出 `HISTORY_LIMIT` 窗口。
   */
  project?: string;
};

/**
 * 每项目条目上限。`↑`/`↓` 和 Ctrl+R 浮层读取同一文件，
 * 因此两者深度都来自这一个数值。
 */
export const HISTORY_LIMIT = 200;
/**
 * 所有项目共用的整文件上限，使用户在多个工作区之间
 * 跳转时不会让 `history.jsonl` 无界增长。
 */
const HISTORY_FILE_LIMIT = 2000;
const LOCK_RETRY_LIMIT = 500;
const LOCK_RETRY_DELAY_MS = 5;
const STALE_LOCK_MS = 30_000;

async function removeStaleHistoryLock(): Promise<boolean> {
  try {
    const ageMs = Date.now() - (await stat(HISTORY_LOCK)).mtimeMs;
    if (ageMs < STALE_LOCK_MS) return false;
    await rm(HISTORY_LOCK, { recursive: true, force: true });
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT') return true;
    throw error;
  }
}

async function withHistoryLock(write: () => Promise<void>): Promise<void> {
  // 0700：history.jsonl 保存用户的原始输入（包括粘贴的密钥），
  // 因此该目录不得对组/其他用户可读。模式仅适用于
  // 仅创建时；已存在的目录保持原样（不迁移 chmod）。
  await mkdir(HISTORY_DIR, { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < LOCK_RETRY_LIMIT; attempt += 1) {
    try {
      await mkdir(HISTORY_LOCK);
      try {
        await write();
      } finally {
        await rm(HISTORY_LOCK, { recursive: true, force: true });
      }
      return;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EEXIST') throw error;
      if (await removeStaleHistoryLock()) continue;
      await delay(LOCK_RETRY_DELAY_MS + Math.floor(Math.random() * 5));
    }
  }
  throw new Error('history lock busy');
}

/**
 * 工作区 cwd 的项目键：绝对路径、正斜杠、无尾随斜杠，
 * 在 Windows 上大小写折叠（其文件系统不区分大小写）。
 * @param cwd - 工作区 cwd；空白表示无作用域。
 * @returns 规范化后的键；无作用域时为 `undefined`。
 */
export function historyProjectKey(cwd: string | undefined): string | undefined {
  if (cwd === undefined || cwd.trim() === '') return undefined;
  const normalized = resolve(cwd)
    .replace(/\\/g, '/')
    .replace(/(.)\/+$/, '$1');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/** `entry` 是否属于 `project` 的历史视图（undefined = 全部）。 */
function inProject(entry: HistoryEntry, project: string | undefined): boolean {
  return project === undefined || entry.project === undefined || entry.project === project;
}

/**
 * 每个项目保留最新的 `HISTORY_LIMIT` 条条目（旧版条目
 * 视为一个桶），然后整体保留最新的 `HISTORY_FILE_LIMIT` 条。
 */
function pruneEntries(entries: readonly HistoryEntry[]): HistoryEntry[] {
  const counts = new Map<string, number>();
  const kept: HistoryEntry[] = [];
  for (let index = entries.length - 1; index >= 0 && kept.length < HISTORY_FILE_LIMIT; index -= 1) {
    const entry = entries[index]!;
    const bucket = entry.project ?? '';
    const count = counts.get(bucket) ?? 0;
    if (count >= HISTORY_LIMIT) continue;
    counts.set(bucket, count + 1);
    kept.push(entry);
  }
  return kept.reverse();
}

function parseRaw(raw: string): HistoryEntry[] {
  const entries: HistoryEntry[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed = JSON.parse(trimmed) as Partial<HistoryEntry>;
      if (typeof parsed.text === 'string' && parsed.text.length > 0) {
        const entry: HistoryEntry = {
          text: parsed.text,
          ts: typeof parsed.ts === 'number' ? parsed.ts : 0,
        };
        if (typeof parsed.project === 'string' && parsed.project !== '')
          entry.project = parsed.project;
        entries.push(entry);
      }
    } catch {
      // Skip malformed lines; the file is best-effort.
    }
  }
  return entries;
}

function loadRaw(): HistoryEntry[] {
  if (!existsSync(HISTORY_FILE)) return [];
  try {
    return parseRaw(readFileSync(HISTORY_FILE, 'utf8'));
  } catch {
    return [];
  }
}

async function loadRawAsync(): Promise<HistoryEntry[]> {
  try {
    return parseRaw(await readFile(HISTORY_FILE, 'utf8'));
  } catch {
    return [];
  }
}

async function persistEntry(trimmed: string, project: string | undefined): Promise<void> {
  try {
    await withHistoryLock(async () => {
      const entries = await loadRawAsync();
      // 在项目视图中跳过连续重复项（重复的
      // 同一命令的提交只会推进现有条目的
      // 时间戳）；另一个项目交错条目不会破坏它，
      // 且视图仍显示的旧版条目算作前一个。
      const last = entries.findLast(
        (entry) =>
          entry.project === project || (project !== undefined && entry.project === undefined),
      );
      if (last && last.text === trimmed) {
        last.ts = Date.now();
      } else {
        const entry: HistoryEntry = { text: trimmed, ts: Date.now() };
        if (project !== undefined) entry.project = project;
        entries.push(entry);
      }
      const sliced = pruneEntries(entries);
      // 原子替换：直接异步覆盖会向……暴露截断的字节
      // 写入中途的同步 loadHistory()（审查发现）。同目录
      // 临时文件 + 重命名在 POSIX 和 Windows 上都是原子的；临时
      // 保持 0600 权限 —— 条目包含完整的用户输入文本。
      const tmpFile = `${HISTORY_FILE}.${process.pid}.tmp`;
      try {
        await writeFile(tmpFile, sliced.map((e) => JSON.stringify(e)).join('\n') + '\n', {
          encoding: 'utf8',
          mode: 0o600,
        });
        await rename(tmpFile, HISTORY_FILE);
      } finally {
        // 失败的改名否则会把用户的原始输入留在
        // 临时文件，appendHistory 的尽力而为 catch 会吞掉该错误。
        await rm(tmpFile, { force: true });
      }
    });
  } catch {
    // Best-effort persistence; history still works for the session.
  }
}

/**
 * 串行化本地追加。文件锁只对跨进程的写入者排序；
 * 没有此链条，两次快速提交可能以任意顺序到达，
 * loadHistory() 会显示为相反顺序。
 */
let appendChain: Promise<void> = Promise.resolve();

/**
 * 将输入追加到持久化历史中，对项目最近一条
 * 记录去重，并将每个项目的记录上限设为 `HISTORY_LIMIT`。
 * @param text - 要持久化的输入；空白输入会被忽略。
 * @param cwd - 输入所属的工作区 cwd；省略 = 不限定范围。
 * @returns 此条目持久化后 resolve；输入路径上的调用方
 * 会有意丢弃它，因为持久化采用尽力而为策略。
 */
export function appendHistory(text: string, cwd?: string): Promise<void> {
  const trimmed = text.trim();
  if (!trimmed) return Promise.resolve();
  const project = historyProjectKey(cwd);
  const queued = appendChain.then(() => persistEntry(trimmed, project));
  // persistEntry 永不 reject，但无论如何保持链条存活，使一次
  // 失败不能阻塞之后的所有追加。
  appendChain = queued.catch(() => {});
  return queued;
}

/**
 * 按时间顺序读取一个项目的持久化历史视图：其自身
 * 条目加上旧版未限定作用域的条目，上限为 `HISTORY_LIMIT`。
 */
function loadProject(cwd: string | undefined): HistoryEntry[] {
  const project = historyProjectKey(cwd);
  return loadRaw()
    .filter((entry) => inProject(entry, project))
    .slice(-HISTORY_LIMIT);
}

/**
 * 读取持久化的历史记录，最新的在前。
 * @param cwd - 限定范围的工作区 cwd；省略 = 所有项目。
 * @returns 按时间倒序排列的持久化条目。
 */
export function loadHistory(cwd?: string): HistoryEntry[] {
  return loadProject(cwd).reverse();
}

/**
 * 按输入框遍历的顺序读取持久化历史：最旧的
 * 在前，这样 `↑` 会先到达最新条目（列表尾部），与
 * 本进程自己推入的条目完全一致。
 * @param cwd - 限定范围的工作区 cwd；省略 = 所有项目。
 * @returns 按时间顺序排列的持久化条目。
 */
export function loadHistoryOldestFirst(cwd?: string): HistoryEntry[] {
  return loadProject(cwd);
}

/**
 * 历史条目的稳定 id（使相同文本之间的 React key 保持区分）。
 * @param entry - 要哈希的历史条目。
 * @param index - 当前渲染结果列表中的位置。
 * @returns 由条目文本、时间戳与索引推导出的 12 位十六进制 id。
 */
export function historyEntryId(entry: HistoryEntry, index = 0): string {
  return createHash('sha1')
    .update(`${entry.text}\0${entry.ts}\0${index}`)
    .digest('hex')
    .slice(0, 12);
}
