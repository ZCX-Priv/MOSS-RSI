// src/modules/memory/storage.ts
// 记忆宫殿存储：{scope}/memory/{wing}/{room}/{hash}.json。
// 全局 ~/.moss/memory/（wing='user' 为个人记忆；项目 wing 复用全局宫殿做 Tunnel 关联）；
// 项目级 {cwd}/.moss/memory/（wing=项目目录名）。
// 写盘节流的 touch（召回时更新访问计数，异步合并写）。

import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

import type { Environment } from '../../core/types';
import { DEFAULT_IO_CONCURRENCY, mapWithConcurrency } from '../../utils/concurrency';
import type {
  MemoryHall,
  MemoryRecord,
  MemoryScope,
  MemoryUpsertInput,
  ScopedMemoryRecord,
} from './types';
import { MEMORY_HALLS } from './types';

/** 计算记忆内容哈希（sha256 前 16 位 hex） */
export function computeMemoryId(input: {
  wing: string;
  room: string;
  verbatim: string;
  insight: string;
}): string {
  const canonical = JSON.stringify({
    wing: input.wing,
    room: input.room,
    verbatim: input.verbatim,
    insight: input.insight,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 16);
}

/** 全局记忆宫殿根目录 */
export function globalMemoryRoot(env: Environment): string {
  return join(env.dataDir, 'memory');
}

/** 项目级记忆宫殿根目录 */
export function projectMemoryRoot(cwd: string): string {
  return join(cwd, '.moss', 'memory');
}

/** 系统作用域标记（本机全盘模式；无单一项目根） */
export const SYSTEM_SCOPE = '__system__';

/** 是否为系统作用域（无单一项目根：记忆入全局、不建项目根，避免相对路径写入进程目录） */
export function isSystemScope(cwd: string): boolean {
  return !cwd || cwd === SYSTEM_SCOPE;
}

/**
 * 记忆双作用域根解析：
 * - global 恒为全局宫殿；
 * - project 仅非系统作用域存在（系统作用域无项目根，项目翼记忆归档到全局）。
 */
export function memoryRoots(
  env: Environment,
  cwd: string,
): { global: string; project: string | null } {
  return {
    global: globalMemoryRoot(env),
    project: isSystemScope(cwd) ? null : projectMemoryRoot(cwd),
  };
}

/** 项目 wing 名（目录名；用于项目记忆归档与 Tunnel 关联）。系统作用域固定 'system'。 */
export function projectWing(cwd: string): string {
  if (isSystemScope(cwd)) return 'system';
  return basename(cwd) || 'default';
}

/** 目录名安全化（wing/room 作为目录名：去非法字符） */
function safeDirName(name: string): string {
  const cleaned = name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '_').trim();
  return cleaned === '' || cleaned === '.' || cleaned === '..' ? '_' : cleaned;
}

function ensureDir(dir: string): void {
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }
}

/** 纯解析：JSON 对象 → ScopedMemoryRecord（无效返回 null；同步/异步共用） */
function parseMemoryRecord(raw: unknown, scope: MemoryScope): ScopedMemoryRecord | null {
  const rec = raw as Partial<MemoryRecord>;
  if (
    !rec ||
    typeof rec.id !== 'string' ||
    typeof rec.wing !== 'string' ||
    typeof rec.room !== 'string' ||
    typeof rec.insight !== 'string'
  ) {
    return null;
  }
  return {
    id: rec.id,
    wing: rec.wing,
    room: rec.room,
    hall: MEMORY_HALLS.includes(rec.hall as MemoryHall) ? (rec.hall as MemoryHall) : 'event',
    verbatim: rec.verbatim ?? '',
    insight: rec.insight,
    source: rec.source ?? { at: new Date().toISOString() },
    // 历史记忆没有来源字段：按自动提取归类（蒸馏是主要写入路径）
    origin:
      rec.origin === 'manual' || rec.origin === 'active' || rec.origin === 'auto'
        ? rec.origin
        : 'auto',
    tags: Array.isArray(rec.tags) ? rec.tags.filter((x): x is string => typeof x === 'string') : [],
    importance: typeof rec.importance === 'number' ? Math.min(1, Math.max(0, rec.importance)) : 0.5,
    pinned: rec.pinned === true,
    accessCount: typeof rec.accessCount === 'number' ? rec.accessCount : 0,
    ...(rec.lastAccessedAt ? { lastAccessedAt: rec.lastAccessedAt } : {}),
    createdAt: rec.createdAt ?? new Date().toISOString(),
    updatedAt: rec.updatedAt ?? new Date().toISOString(),
    scope,
  };
}

/** 单文件解析（无效文件跳过返回 null） */
export function readMemoryFile(file: string, scope: MemoryScope): ScopedMemoryRecord | null {
  try {
    return parseMemoryRecord(JSON.parse(readFileSync(file, 'utf8')), scope);
  } catch {
    return null;
  }
}

/** 异步单文件解析（fs/promises） */
export async function readMemoryFileAsync(
  file: string,
  scope: MemoryScope,
): Promise<ScopedMemoryRecord | null> {
  try {
    return parseMemoryRecord(JSON.parse(await readFile(file, 'utf8')), scope);
  } catch {
    return null;
  }
}

/** 枚举某作用域宫殿全部记忆 */
export function listAllMemories(root: string, scope: MemoryScope): ScopedMemoryRecord[] {
  if (!existsSync(root)) return [];
  const out: ScopedMemoryRecord[] = [];
  for (const wingEntry of readdirSync(root, { withFileTypes: true })) {
    if (!wingEntry.isDirectory() || wingEntry.name === 'scripts') continue;
    const wingDir = join(root, wingEntry.name);
    for (const roomEntry of readdirSync(wingDir, { withFileTypes: true })) {
      if (!roomEntry.isDirectory()) continue;
      const roomDir = join(wingDir, roomEntry.name);
      for (const file of readdirSync(roomDir)) {
        if (!file.endsWith('.json')) continue;
        const rec = readMemoryFile(join(roomDir, file), scope);
        if (rec) out.push(rec);
      }
    }
  }
  return out;
}

/** 记忆文件元信息（增量索引用：只 stat 不读内容） */
export interface MemoryFileInfo {
  file: string;
  scope: MemoryScope;
  mtimeMs: number;
  size: number;
}

/**
 * 枚举宫殿内全部记忆文件 + mtime/size（供检索器做增量索引）。
 * 单文件 stat 失败（并发删除/权限）时跳过，不阻断整轮扫描。
 */
export function scanMemoryFileInfos(root: string, scope: MemoryScope): MemoryFileInfo[] {
  if (!existsSync(root)) return [];
  const out: MemoryFileInfo[] = [];
  for (const wingEntry of readdirSync(root, { withFileTypes: true })) {
    if (!wingEntry.isDirectory() || wingEntry.name === 'scripts') continue;
    const wingDir = join(root, wingEntry.name);
    for (const roomEntry of readdirSync(wingDir, { withFileTypes: true })) {
      if (!roomEntry.isDirectory()) continue;
      const roomDir = join(wingDir, roomEntry.name);
      for (const file of readdirSync(roomDir)) {
        if (!file.endsWith('.json')) continue;
        const full = join(roomDir, file);
        try {
          const st = statSync(full);
          if (!st.isFile()) continue;
          out.push({ file: full, scope, mtimeMs: st.mtimeMs, size: st.size });
        } catch {
          // 单文件失败跳过
        }
      }
    }
  }
  return out;
}

/** 落盘前剔除运行期 scope 字段（记忆文件只应含 MemoryRecord 字段） */
function toDiskRecord(record: MemoryRecord | ScopedMemoryRecord): MemoryRecord {
  const copy = { ...record } as MemoryRecord & { scope?: MemoryScope };
  delete copy.scope;
  return copy;
}

/** 写入记忆（wing/room 目录自动创建；内容寻址去重） */
export function writeMemory(root: string, record: MemoryRecord): MemoryRecord {
  const wingDir = join(root, safeDirName(record.wing));
  const roomDir = join(wingDir, safeDirName(record.room));
  ensureDir(roomDir);
  writeFileSync(
    join(roomDir, `${record.id}.json`),
    JSON.stringify(toDiskRecord(record), null, 2),
    'utf8',
  );
  return record;
}

/** 构造新记忆记录（id 推导 + 时间戳填充） */
export function buildMemoryRecord(
  input: MemoryUpsertInput,
  at = new Date().toISOString(),
): MemoryRecord {
  const importance =
    typeof input.importance === 'number' ? Math.min(1, Math.max(0, input.importance)) : 0.5;
  return {
    id: computeMemoryId({
      wing: input.wing,
      room: input.room,
      verbatim: input.verbatim,
      insight: input.insight,
    }),
    wing: input.wing,
    room: input.room,
    hall: input.hall,
    verbatim: input.verbatim,
    insight: input.insight,
    source: { ...(input.source ?? {}), at },
    origin: input.origin ?? 'auto',
    tags: input.tags ?? [],
    importance,
    pinned: input.pinned === true,
    accessCount: 0,
    createdAt: at,
    updatedAt: at,
  };
}

/** 双作用域按 id 查找记忆文件路径与记录 */
export function findMemoryAnywhere(
  env: Environment,
  cwd: string,
  id: string,
): { record: ScopedMemoryRecord; file: string; root: string } | null {
  const { global: globalRoot, project } = memoryRoots(env, cwd);
  const roots: Array<{ root: string; scope: MemoryScope }> = [
    ...(project ? [{ root: project, scope: 'project' as const }] : []),
    { root: globalRoot, scope: 'global' as const },
  ];
  for (const { root, scope } of roots) {
    if (!existsSync(root)) continue;
    for (const wingEntry of readdirSync(root, { withFileTypes: true })) {
      if (!wingEntry.isDirectory()) continue;
      const wingDir = join(root, wingEntry.name);
      for (const roomEntry of readdirSync(wingDir, { withFileTypes: true })) {
        if (!roomEntry.isDirectory()) continue;
        const file = join(wingDir, roomEntry.name, `${id}.json`);
        if (existsSync(file)) {
          const rec = readMemoryFile(file, scope);
          if (rec) return { record: rec, file, root };
        }
      }
    }
  }
  return null;
}

/** 更新记忆（原地重写；保留 id 与 createdAt） */
export function rewriteMemory(
  file: string,
  record: MemoryRecord,
  scope: MemoryScope,
): ScopedMemoryRecord {
  writeFileSync(file, JSON.stringify(toDiskRecord(record), null, 2), 'utf8');
  return { ...record, scope };
}

/**
 * 迁移记忆文件到 wing/room 对应的目录并重写内容（update 修改 room 时使用）。
 * 宫殿树/列表按目录枚举，若只改 JSON 里的 room 字段而不移动文件，
 * 目录结构与记录会长期不一致；这里统一搬迁（目标与源相同则原地重写）。
 */
export function moveMemoryToRoom(root: string, file: string, record: MemoryRecord): string {
  const targetDir = join(root, safeDirName(record.wing), safeDirName(record.room));
  ensureDir(targetDir);
  const target = join(targetDir, `${record.id}.json`);
  writeFileSync(target, JSON.stringify(toDiskRecord(record), null, 2), 'utf8');
  if (target !== file) {
    try {
      rmSync(file, { force: true });
    } catch {
      // 旧文件删除失败：保留残留（内容已写入新位置），不阻断更新
    }
  }
  return target;
}

/** 删除记忆 */
export function removeMemoryFile(file: string): boolean {
  try {
    if (existsSync(file)) {
      rmSync(file);
      return true;
    }
  } catch {
    // 删除失败
  }
  return false;
}

/** 清空某作用域宫殿的全部记忆（保留根级 scripts 目录）。返回删除的记忆条数。 */
export function clearMemoryRoot(root: string): number {
  if (!existsSync(root)) return 0;
  let count = 0;
  for (const wingEntry of readdirSync(root, { withFileTypes: true })) {
    if (!wingEntry.isDirectory() || wingEntry.name === 'scripts') continue;
    const wingDir = join(root, wingEntry.name);
    for (const roomEntry of readdirSync(wingDir, { withFileTypes: true })) {
      if (!roomEntry.isDirectory()) continue;
      const roomDir = join(wingDir, roomEntry.name);
      for (const file of readdirSync(roomDir)) {
        if (file.endsWith('.json')) count++;
      }
    }
    rmSync(wingDir, { recursive: true, force: true });
  }
  return count;
}

/** 宫殿树枚举（WebUI 三栏数据源） */
export function buildPalaceTree(
  env: Environment,
  cwd: string,
): {
  wings: Array<{
    wing: string;
    scope: MemoryScope;
    rooms: Array<{
      room: string;
      count: number;
      halls: Array<{ hall: MemoryHall; count: number }>;
    }>;
    total: number;
  }>;
} {
  const { global: globalRoot, project } = memoryRoots(env, cwd);
  const all = [
    ...listAllMemories(globalRoot, 'global'),
    ...(project ? listAllMemories(project, 'project') : []),
  ];
  const wingMap = new Map<
    string,
    { wing: string; scope: MemoryScope; rooms: Map<string, Map<MemoryHall, number>>; total: number }
  >();
  for (const m of all) {
    let w = wingMap.get(m.wing);
    if (!w || (w.scope === 'global' && m.scope === 'project')) {
      w = w ?? { wing: m.wing, scope: m.scope, rooms: new Map(), total: 0 };
      w.scope = m.scope;
      wingMap.set(m.wing, w);
    }
    let room = w.rooms.get(m.room);
    if (!room) {
      room = new Map();
      w.rooms.set(m.room, room);
    }
    room.set(m.hall, (room.get(m.hall) ?? 0) + 1);
    w.total++;
  }
  return {
    wings: [...wingMap.values()]
      .map((w) => ({
        wing: w.wing,
        scope: w.scope,
        rooms: [...w.rooms.entries()]
          .map(([room, halls]) => ({
            room,
            count: [...halls.values()].reduce((s, x) => s + x, 0),
            halls: [...halls.entries()].map(([hall, count]) => ({ hall, count })),
          }))
          .sort((a, b) => b.count - a.count),
        total: w.total,
      }))
      .sort((a, b) => b.total - a.total),
  };
}

// ============================================================================
// 异步版存储操作（HTTP/工具热路径用：fs/promises + 有界并发；同步版保留兼容）
// ============================================================================

async function collectMemoryFilesAsync(root: string): Promise<string[]> {
  let wings;
  try {
    wings = await readdir(root, { withFileTypes: true });
  } catch {
    return [];
  }
  const files: string[] = [];
  for (const wingEntry of wings) {
    if (!wingEntry.isDirectory() || wingEntry.name === 'scripts') continue;
    const wingDir = join(root, wingEntry.name);
    let rooms;
    try {
      rooms = await readdir(wingDir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const roomEntry of rooms) {
      if (!roomEntry.isDirectory()) continue;
      const roomDir = join(wingDir, roomEntry.name);
      let names: string[];
      try {
        names = await readdir(roomDir);
      } catch {
        continue;
      }
      for (const file of names) {
        if (file.endsWith('.json')) files.push(join(roomDir, file));
      }
    }
  }
  return files;
}

/** 异步枚举某作用域宫殿全部记忆（并发读文件，顺序与同步版一致） */
export async function listAllMemoriesAsync(
  root: string,
  scope: MemoryScope,
): Promise<ScopedMemoryRecord[]> {
  const files = await collectMemoryFilesAsync(root);
  const records = await mapWithConcurrency(files, DEFAULT_IO_CONCURRENCY, (file) =>
    readMemoryFileAsync(file, scope),
  );
  return records.filter((rec): rec is ScopedMemoryRecord => rec !== null);
}

/** 异步枚举记忆文件元信息（只 stat；并发 32） */
export async function scanMemoryFileInfosAsync(
  root: string,
  scope: MemoryScope,
): Promise<MemoryFileInfo[]> {
  const files = await collectMemoryFilesAsync(root);
  const infos = await mapWithConcurrency(
    files,
    DEFAULT_IO_CONCURRENCY,
    async (file): Promise<MemoryFileInfo | null> => {
      try {
        const st = await stat(file);
        if (!st.isFile()) return null;
        return { file, scope, mtimeMs: st.mtimeMs, size: st.size };
      } catch {
        return null;
      }
    },
  );
  return infos.filter((info): info is MemoryFileInfo => info !== null);
}

/** 异步写入记忆（wing/room 目录自动创建） */
export async function writeMemoryAsync(root: string, record: MemoryRecord): Promise<MemoryRecord> {
  const wingDir = join(root, safeDirName(record.wing));
  const roomDir = join(wingDir, safeDirName(record.room));
  await mkdir(roomDir, { recursive: true });
  await writeFile(
    join(roomDir, `${record.id}.json`),
    JSON.stringify(toDiskRecord(record), null, 2),
    'utf8',
  );
  return record;
}

/** 异步原地重写记忆 */
export async function rewriteMemoryAsync(
  file: string,
  record: MemoryRecord,
  scope: MemoryScope,
): Promise<ScopedMemoryRecord> {
  await writeFile(file, JSON.stringify(toDiskRecord(record), null, 2), 'utf8');
  return { ...record, scope };
}

/** 异步迁移记忆到 wing/room 目录 */
export async function moveMemoryToRoomAsync(
  root: string,
  file: string,
  record: MemoryRecord,
): Promise<string> {
  const targetDir = join(root, safeDirName(record.wing), safeDirName(record.room));
  await mkdir(targetDir, { recursive: true });
  const target = join(targetDir, `${record.id}.json`);
  await writeFile(target, JSON.stringify(toDiskRecord(record), null, 2), 'utf8');
  if (target !== file) {
    try {
      await rm(file, { force: true });
    } catch {
      // 旧文件删除失败：保留残留（内容已写入新位置），不阻断更新
    }
  }
  return target;
}

/** 异步删除记忆文件 */
export async function removeMemoryFileAsync(file: string): Promise<boolean> {
  try {
    await stat(file);
    await rm(file);
    return true;
  } catch {
    return false;
  }
}

/** 异步清空某作用域宫殿（保留根级 scripts 目录） */
export async function clearMemoryRootAsync(root: string): Promise<number> {
  let wings;
  try {
    wings = await readdir(root, { withFileTypes: true });
  } catch {
    return 0;
  }
  let count = 0;
  const wingDirs: string[] = [];
  for (const wingEntry of wings) {
    if (!wingEntry.isDirectory() || wingEntry.name === 'scripts') continue;
    const wingDir = join(root, wingEntry.name);
    wingDirs.push(wingDir);
    try {
      const rooms = await readdir(wingDir, { withFileTypes: true });
      for (const roomEntry of rooms) {
        if (!roomEntry.isDirectory()) continue;
        try {
          const names = await readdir(join(wingDir, roomEntry.name));
          for (const file of names) if (file.endsWith('.json')) count += 1;
        } catch {
          // 忽略单房间失败
        }
      }
    } catch {
      // 忽略单翼失败
    }
  }
  await mapWithConcurrency(wingDirs, DEFAULT_IO_CONCURRENCY, async (dir) => {
    try {
      await rm(dir, { recursive: true, force: true });
    } catch {
      // 忽略删除失败
    }
  });
  return count;
}

/** 异步按 id 查找记忆文件路径与记录 */
export async function findMemoryAnywhereAsync(
  env: Environment,
  cwd: string,
  id: string,
): Promise<{ record: ScopedMemoryRecord; file: string; root: string } | null> {
  const { global: globalRoot, project } = memoryRoots(env, cwd);
  const roots: Array<{ root: string; scope: MemoryScope }> = [
    ...(project ? [{ root: project, scope: 'project' as const }] : []),
    { root: globalRoot, scope: 'global' as const },
  ];
  for (const { root, scope } of roots) {
    let wings;
    try {
      wings = await readdir(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const wingEntry of wings) {
      if (!wingEntry.isDirectory()) continue;
      const wingDir = join(root, wingEntry.name);
      let rooms;
      try {
        rooms = await readdir(wingDir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const roomEntry of rooms) {
        if (!roomEntry.isDirectory()) continue;
        const file = join(wingDir, roomEntry.name, `${id}.json`);
        try {
          await stat(file);
        } catch {
          continue;
        }
        const rec = await readMemoryFileAsync(file, scope);
        if (rec) return { record: rec, file, root };
      }
    }
  }
  return null;
}

/** 异步宫殿树枚举 */
export async function buildPalaceTreeAsync(
  env: Environment,
  cwd: string,
): Promise<ReturnType<typeof buildPalaceTree>> {
  const { global: globalRoot, project } = memoryRoots(env, cwd);
  const [globalMemories, projectMemories] = await Promise.all([
    listAllMemoriesAsync(globalRoot, 'global'),
    project ? listAllMemoriesAsync(project, 'project') : Promise.resolve([]),
  ]);
  const all = [...globalMemories, ...projectMemories];
  const wingMap = new Map<
    string,
    { wing: string; scope: MemoryScope; rooms: Map<string, Map<MemoryHall, number>>; total: number }
  >();
  for (const m of all) {
    let w = wingMap.get(m.wing);
    if (!w || (w.scope === 'global' && m.scope === 'project')) {
      w = w ?? { wing: m.wing, scope: m.scope, rooms: new Map(), total: 0 };
      w.scope = m.scope;
      wingMap.set(m.wing, w);
    }
    let room = w.rooms.get(m.room);
    if (!room) {
      room = new Map();
      w.rooms.set(m.room, room);
    }
    room.set(m.hall, (room.get(m.hall) ?? 0) + 1);
    w.total++;
  }
  return {
    wings: [...wingMap.values()]
      .map((w) => ({
        wing: w.wing,
        scope: w.scope,
        rooms: [...w.rooms.entries()]
          .map(([room, halls]) => ({
            room,
            count: [...halls.values()].reduce((s, x) => s + x, 0),
            halls: [...halls.entries()].map(([hall, count]) => ({ hall, count })),
          }))
          .sort((a, b) => b.count - a.count),
        total: w.total,
      }))
      .sort((a, b) => b.total - a.total),
  };
}
