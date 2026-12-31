// src/utils/state-db.ts
// 内置 bun:sqlite 状态库（不新增 npm 依赖 / 不新增常驻进程）。
//
// 设计目标（见性能方案 WP2）：
// - 大会话消息增量落盘：只写变化的 message 行，不再每 2s 重写 5.7MB 整份 JSON；
// - 用量/会话索引可按主键/索引查询，替代 150MB 文件全量扫描；
// - 防 SSD 磨损：WAL + synchronous=NORMAL + 批量事务；不做 per-token / 每事件 fsync；
// - 小会话仍走既有 JSON 路径（保持兼容与测试语义），大会话自动切换 DB；
// - 可通过 MOSS_STORAGE=json 强制旧文件模式回退。

import { existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { Database } from 'bun:sqlite';

import type { Environment } from '../core/types';

export interface StoredSessionRow {
  mid: number;
  json: string;
}

export interface StoredSession {
  metaJson: string;
  order: number[];
  rows: StoredSessionRow[];
}

export interface StateDbStats {
  bytesWritten: number;
  transactions: number;
  sessionsSaved: number;
  messagesUpserted: number;
}

interface StoredSessionRecord {
  meta_json: string;
  order_json: string;
}

interface StoredMessageRecord {
  mid: number;
  json: string;
}

interface StoredUsageRecord {
  session_id: string;
  updated_at: string;
  payload_json: string;
}

const DB_FILE = 'moss.db';
const SCHEMA_VERSION = 1;
const openByDataDir = new Map<string, StateDb | null>();

export function isJsonStorageMode(): boolean {
  return process.env.MOSS_STORAGE === 'json';
}

export function getStateDbPath(env: Environment): string {
  return join(env.dataDir, DB_FILE);
}

/** 仅在 DB 文件已存在时打开（小会话/未迁移数据不创建 DB 文件） */
export function getExistingStateDb(env: Environment): StateDb | null {
  if (isJsonStorageMode()) return null;
  const key = env.dataDir;
  if (openByDataDir.has(key)) return openByDataDir.get(key) ?? null;
  const dbPath = getStateDbPath(env);
  if (!existsSync(dbPath)) return null;
  return openStateDb(env);
}

/** 获取或创建状态库（大会话切换/用量写入时调用） */
export function getOrCreateStateDb(env: Environment): StateDb | null {
  if (isJsonStorageMode()) return null;
  const key = env.dataDir;
  if (openByDataDir.has(key)) return openByDataDir.get(key) ?? null;
  return openStateDb(env);
}

function openStateDb(env: Environment): StateDb | null {
  const dbPath = getStateDbPath(env);
  try {
    mkdirSync(dirname(dbPath), { recursive: true });
    const db = new StateDb(dbPath);
    openByDataDir.set(env.dataDir, db);
    return db;
  } catch {
    // 打开失败不阻塞主流程：调用方回退 JSON 路径
    openByDataDir.set(env.dataDir, null);
    return null;
  }
}

/** 测试/停机清理：关闭并释放某数据目录的 DB 句柄 */
export function closeStateDb(env: Environment): void {
  const db = openByDataDir.get(env.dataDir);
  if (db) db.close();
  openByDataDir.delete(env.dataDir);
}

export class StateDb {
  private readonly db: Database;
  private readonly stats: StateDbStats = {
    bytesWritten: 0,
    transactions: 0,
    sessionsSaved: 0,
    messagesUpserted: 0,
  };
  private closed = false;

  constructor(dbPath: string) {
    this.db = new Database(dbPath);
    // 防磨损/并发：WAL + NORMAL；checkpoint 交给 SQLite 自动策略，限制 WAL 体积
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = NORMAL;');
    this.db.exec('PRAGMA busy_timeout = 3000;');
    this.db.exec('PRAGMA wal_autocheckpoint = 1000;');
    this.db.exec('PRAGMA journal_size_limit = 8388608;');
    this.db.exec('PRAGMA temp_store = MEMORY;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        meta_json TEXT NOT NULL,
        order_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS messages (
        session_id TEXT NOT NULL,
        mid INTEGER NOT NULL,
        json TEXT NOT NULL,
        PRIMARY KEY (session_id, mid),
        FOREIGN KEY (session_id) REFERENCES sessions(id) ON DELETE CASCADE
      );
      CREATE TABLE IF NOT EXISTS usage_sessions (
        session_id TEXT PRIMARY KEY,
        updated_at TEXT NOT NULL,
        payload_json TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id);
    `);
    const current = this.getMeta('schema_version');
    if (current === null) {
      this.setMeta('schema_version', String(SCHEMA_VERSION));
      this.setMeta('created_at', new Date().toISOString());
    }
  }

  getMeta(key: string): string | null {
    const row = this.db.query('SELECT value FROM meta WHERE key = ?').get(key) as {
      value: string;
    } | null;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db
      .query(
        'INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value',
      )
      .run(key, value);
  }

  hasSession(sessionId: string): boolean {
    const row = this.db.query('SELECT 1 AS ok FROM sessions WHERE id = ?').get(sessionId) as {
      ok: number;
    } | null;
    return row?.ok === 1;
  }

  listSessionIds(): string[] {
    const rows = this.db.query('SELECT id FROM sessions ORDER BY updated_at DESC').all() as Array<{
      id: string;
    }>;
    return rows.map((r) => r.id);
  }

  loadSession(sessionId: string): StoredSession | null {
    const record = this.db
      .query('SELECT meta_json, order_json FROM sessions WHERE id = ?')
      .get(sessionId) as StoredSessionRecord | null;
    if (!record) return null;
    let order: number[] = [];
    try {
      const parsed = JSON.parse(record.order_json) as unknown;
      if (Array.isArray(parsed)) {
        order = parsed.filter((n): n is number => typeof n === 'number' && Number.isFinite(n));
      }
    } catch {
      order = [];
    }
    const rows = this.db
      .query('SELECT mid, json FROM messages WHERE session_id = ?')
      .all(sessionId) as StoredMessageRecord[];
    const byMid = new Map<number, string>();
    for (const row of rows) byMid.set(row.mid, row.json);
    const orderedRows: StoredSessionRow[] = [];
    for (const mid of order) {
      const json = byMid.get(mid);
      if (json !== undefined) {
        orderedRows.push({ mid, json });
        byMid.delete(mid);
      }
    }
    // 容错：order 缺失/损坏时补入剩余行（按 mid 排序），避免静默丢消息
    if (byMid.size > 0) {
      for (const mid of [...byMid.keys()].sort((a, b) => a - b)) {
        orderedRows.push({ mid, json: byMid.get(mid)! });
      }
    }
    return { metaJson: record.meta_json, order: orderedRows.map((r) => r.mid), rows: orderedRows };
  }

  /**
   * 增量保存会话：
   * - metaJson 为 null 表示元数据未变化；order 为 null 表示顺序未变化；
   * - upserts 只包含内容变化的 message 行；deletedMids 为被移除的消息。
   */
  saveSession(
    sessionId: string,
    metaJson: string | null,
    order: number[] | null,
    upserts: StoredSessionRow[],
    deletedMids: number[],
  ): void {
    if (this.closed) throw new Error('state db closed');
    const now = new Date().toISOString();
    let bytes = 0;
    const tx = this.db.transaction(() => {
      if (metaJson !== null || order !== null) {
        const current = this.db
          .query('SELECT meta_json, order_json FROM sessions WHERE id = ?')
          .get(sessionId) as StoredSessionRecord | null;
        const nextMeta = metaJson ?? current?.meta_json ?? '{}';
        const nextOrder = order !== null ? JSON.stringify(order) : (current?.order_json ?? '[]');
        if (!current) {
          this.db
            .query(
              'INSERT INTO sessions(id, meta_json, order_json, updated_at) VALUES (?, ?, ?, ?)',
            )
            .run(sessionId, nextMeta, nextOrder, now);
        } else if (metaJson !== null || order !== null) {
          this.db
            .query('UPDATE sessions SET meta_json = ?, order_json = ?, updated_at = ? WHERE id = ?')
            .run(nextMeta, nextOrder, now, sessionId);
        }
        bytes += nextMeta.length + nextOrder.length;
      }
      if (upserts.length > 0) {
        const stmt = this.db.query(
          'INSERT INTO messages(session_id, mid, json) VALUES (?, ?, ?) ' +
            'ON CONFLICT(session_id, mid) DO UPDATE SET json = excluded.json',
        );
        for (const row of upserts) {
          stmt.run(sessionId, row.mid, row.json);
          bytes += row.json.length;
        }
      }
      if (deletedMids.length > 0) {
        const stmt = this.db.query('DELETE FROM messages WHERE session_id = ? AND mid = ?');
        for (const mid of deletedMids) stmt.run(sessionId, mid);
      }
    });
    tx();
    this.stats.transactions += 1;
    this.stats.sessionsSaved += 1;
    this.stats.messagesUpserted += upserts.length;
    this.stats.bytesWritten += bytes;
  }

  deleteSession(sessionId: string): void {
    const tx = this.db.transaction(() => {
      this.db.query('DELETE FROM messages WHERE session_id = ?').run(sessionId);
      this.db.query('DELETE FROM sessions WHERE id = ?').run(sessionId);
      this.db.query('DELETE FROM usage_sessions WHERE session_id = ?').run(sessionId);
    });
    tx();
    this.stats.transactions += 1;
  }

  upsertUsage(sessionId: string, payloadJson: string, updatedAt: string): void {
    this.db
      .query(
        'INSERT INTO usage_sessions(session_id, updated_at, payload_json) VALUES (?, ?, ?) ' +
          'ON CONFLICT(session_id) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json',
      )
      .run(sessionId, updatedAt, payloadJson);
    this.stats.bytesWritten += payloadJson.length;
  }

  /** 批量 upsert 用量快照（单事务，避免首次迁移数百次独立提交/同步调用） */
  upsertUsageMany(
    entries: ReadonlyArray<{ sessionId: string; payloadJson: string; updatedAt: string }>,
  ): void {
    if (entries.length === 0) return;
    const stmt = this.db.query(
      'INSERT INTO usage_sessions(session_id, updated_at, payload_json) VALUES (?, ?, ?) ' +
        'ON CONFLICT(session_id) DO UPDATE SET updated_at = excluded.updated_at, payload_json = excluded.payload_json',
    );
    const tx = this.db.transaction(() => {
      for (const entry of entries) {
        stmt.run(entry.sessionId, entry.updatedAt, entry.payloadJson);
        this.stats.bytesWritten += entry.payloadJson.length;
      }
    });
    tx();
    this.stats.transactions += 1;
  }

  listUsage(): StoredUsageRecord[] {
    return this.db
      .query('SELECT session_id, updated_at, payload_json FROM usage_sessions')
      .all() as StoredUsageRecord[];
  }

  deleteUsage(sessionId: string): void {
    this.db.query('DELETE FROM usage_sessions WHERE session_id = ?').run(sessionId);
  }

  getStats(): StateDbStats {
    return { ...this.stats };
  }

  /** 只读快速完整性检查（启动/诊断用） */
  quickCheck(): string {
    const row = this.db.query('PRAGMA quick_check').get() as { quick_check?: string } | null;
    return row?.quick_check ?? 'unknown';
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    try {
      this.db.close();
    } catch {
      // 忽略关闭失败
    }
  }
}
