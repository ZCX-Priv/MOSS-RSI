// src/modules/file-history/backup.ts
// 内容寻址备份：sha256(content) 命名，同内容只存一份。
// 内容哈希天然去重，节省磁盘空间。

import { createHash } from 'node:crypto';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import {
  copyFile as copyFileAsync,
  mkdir as mkdirAsync,
  readFile as readFileAsync,
  stat as statAsync,
  writeFile as writeFileAsync,
} from 'node:fs/promises';
import { join } from 'node:path';

interface BackupResult {
  /** 内容 sha256（新文件为空字符串） */
  hash: string;
  /** 备份文件路径（新文件为 null） */
  backupPath: string | null;
  /** 是否实际创建了新备份（文件不存在或已存在相同内容备份则为 false） */
  created: boolean;
  /** 原文件大小（字节，新文件为 0） */
  bytes: number;
}

/**
 * 按内容哈希备份文件。
 * - 文件不存在 → 返回 hash='', backupPath=null, created=false（新文件无需备份）
 * - 文件存在 → 计算 sha256，若 backups/<hash>.bak 已存在则跳过（去重），否则 copyFileSync
 *
 * @param absPath 要备份的文件绝对路径
 * @param backupDir 备份目录（~/.moss/file-history/backups/）
 */
export function backupByHash(absPath: string, backupDir: string): BackupResult {
  // 1. 文件不存在：新文件，无需备份
  if (!existsSync(absPath)) {
    return { hash: '', backupPath: null, created: false, bytes: 0 };
  }

  // 2. 读取文件内容
  let buf: Buffer;
  let stat;
  try {
    stat = statSync(absPath);
    buf = readFileSync(absPath);
  } catch (err) {
    throw new Error(
      `backup: failed to read ${absPath}: ${err instanceof Error ? err.message : err}`,
    );
  }

  // 3. 计算 sha256
  const hash = createHash('sha256').update(buf).digest('hex');
  const bytes = stat.size;

  // 4. 构造备份路径
  const backupPath = join(backupDir, `${hash}.bak`);

  // 5. 已存在则跳过（同内容只备份一次）
  if (existsSync(backupPath)) {
    return { hash, backupPath, created: false, bytes };
  }

  // 6. 创建备份目录（若不存在）
  try {
    mkdirSync(backupDir, { recursive: true });
  } catch (err) {
    throw new Error(
      `backup: failed to mkdir ${backupDir}: ${err instanceof Error ? err.message : err}`,
    );
  }

  // 7. 复制文件到备份路径
  try {
    copyFileSync(absPath, backupPath);
  } catch (err) {
    throw new Error(
      `backup: failed to copy ${absPath} → ${backupPath}: ${err instanceof Error ? err.message : err}`,
    );
  }

  return { hash, backupPath, created: true, bytes };
}

/**
 * 从备份路径恢复文件。
 * 调用方需自行用 atomicWriteFile 写回原路径。
 *
 * @param backupPath 备份文件路径
 * @returns 备份文件内容 Buffer（不存在则抛错）
 */
export function readBackup(backupPath: string): Buffer {
  if (!existsSync(backupPath)) {
    throw new Error(`backup not found: ${backupPath}`);
  }
  return readFileSync(backupPath);
}

/** 异步版 backupByHash（语义与同步版一致，不阻塞事件循环） */
export async function backupByHashAsync(absPath: string, backupDir: string): Promise<BackupResult> {
  let stat;
  try {
    stat = await statAsync(absPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      return { hash: '', backupPath: null, created: false, bytes: 0 };
    }
    throw new Error(
      `backup: failed to read ${absPath}: ${err instanceof Error ? err.message : err}`,
    );
  }
  let buf: Buffer;
  try {
    buf = await readFileAsync(absPath);
  } catch (err) {
    throw new Error(
      `backup: failed to read ${absPath}: ${err instanceof Error ? err.message : err}`,
    );
  }
  const hash = createHash('sha256').update(buf).digest('hex');
  const bytes = stat.size;
  const backupPath = join(backupDir, `${hash}.bak`);
  try {
    await statAsync(backupPath);
    return { hash, backupPath, created: false, bytes };
  } catch {
    // 备份尚不存在：继续创建
  }
  try {
    await mkdirAsync(backupDir, { recursive: true });
  } catch (err) {
    throw new Error(
      `backup: failed to mkdir ${backupDir}: ${err instanceof Error ? err.message : err}`,
    );
  }
  try {
    await copyFileAsync(absPath, backupPath);
  } catch (err) {
    throw new Error(
      `backup: failed to copy ${absPath} → ${backupPath}: ${err instanceof Error ? err.message : err}`,
    );
  }
  return { hash, backupPath, created: true, bytes };
}

/** 异步读取备份内容（不存在时抛与同步版一致的错误） */
export async function readBackupAsync(backupPath: string): Promise<Buffer> {
  try {
    return await readFileAsync(backupPath);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`backup not found: ${backupPath}`);
    }
    throw err;
  }
}

/** 异步版 backupBufferByHash（同内容去重语义一致） */
export async function backupBufferByHashAsync(
  buf: Buffer,
  backupDir: string,
): Promise<BackupResult> {
  const hash = createHash('sha256').update(buf).digest('hex');
  const bytes = buf.length;
  const backupPath = join(backupDir, `${hash}.bak`);
  try {
    await statAsync(backupPath);
    return { hash, backupPath, created: false, bytes };
  } catch {
    // 备份尚不存在：继续创建
  }
  try {
    await mkdirAsync(backupDir, { recursive: true });
  } catch (err) {
    throw new Error(
      `backup: failed to mkdir ${backupDir}: ${err instanceof Error ? err.message : err}`,
    );
  }
  try {
    await writeFileAsync(backupPath, buf);
  } catch (err) {
    throw new Error(
      `backup: failed to write ${backupPath}: ${err instanceof Error ? err.message : err}`,
    );
  }
  return { hash, backupPath, created: true, bytes };
}

/**
 * 按内容哈希备份内存 Buffer（终端快照检测：磁盘已被终端命令改写，
 * "执行前内容"只存在于 filesys 读缓存中，无法用 backupByHash 读盘备份）。
 * 同内容与 backupByHash 共享 <hash>.bak 命名空间（天然去重）。
 */
export function backupBufferByHash(buf: Buffer, backupDir: string): BackupResult {
  const hash = createHash('sha256').update(buf).digest('hex');
  const bytes = buf.length;
  const backupPath = join(backupDir, `${hash}.bak`);
  if (existsSync(backupPath)) {
    return { hash, backupPath, created: false, bytes };
  }
  try {
    mkdirSync(backupDir, { recursive: true });
  } catch (err) {
    throw new Error(
      `backup: failed to mkdir ${backupDir}: ${err instanceof Error ? err.message : err}`,
    );
  }
  try {
    writeFileSync(backupPath, buf);
  } catch (err) {
    throw new Error(
      `backup: failed to write ${backupPath}: ${err instanceof Error ? err.message : err}`,
    );
  }
  return { hash, backupPath, created: true, bytes };
}
