// src/modules/agent/session-state-db.test.ts
// 大会话 SQLite 增量存储往返/增量写入测试：
//   1. 超过阈值的会话切换 SQLite，不再生成整份 JSON；
//   2. 新实例可从 SQLite 恢复消息与顺序；
//   3. 追加消息只 upsert 变化行，写放大为 O(delta)。

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import type { Environment, Logger } from '../../core/types';
import { closeStateDb, getExistingStateDb } from '../../utils/state-db';
import { SessionStore } from './session';

const logger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  fatal: () => {},
  child: () => logger,
  setLevel: () => {},
  getLevel: () => 'info',
};

let dataDir: string;
let env: Environment;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'moss-state-db-test-'));
  env = { dataDir } as Environment;
});

afterEach(() => {
  closeStateDb(env);
  try {
    rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows 偶发句柄延迟释放
  }
});

function makeStore(): SessionStore {
  return new SessionStore(env, logger, { resolveSessionDir: () => 'test' });
}

describe('SessionStore SQLite 大会话存储', () => {
  it('超过阈值切换 SQLite，跨实例恢复，且后续只写变化消息行', () => {
    const store = makeStore();
    const session = store.getOrCreate('big-session');
    const big = '长文本'.repeat(50_000); // 约 450KB 字符，超过 128KB 切换阈值
    store.addUserMessage(session, big);
    store.addAssistantMessage(session, '收到，开始处理');
    store.persistSession(session);

    expect(existsSync(join(dataDir, 'moss.db'))).toBe(true);
    const db = getExistingStateDb(env);
    expect(db?.hasSession('big-session')).toBe(true);
    expect(db?.loadSession('big-session')?.rows.length).toBe(2);

    // 新实例从 SQLite 恢复（不依赖内存缓存）
    const store2 = makeStore();
    const loaded = store2.get('big-session');
    expect(loaded).not.toBeNull();
    expect(loaded?.messages.length).toBe(2);
    expect(loaded?.messages[0]?.content).toBe(big);
    expect(loaded?.messages[1]?.content).toBe('收到，开始处理');

    // 追加一条消息 + 修改会话元数据：只 upsert 新增行，不重写历史大消息
    store2.addUserMessage(loaded!, '第二轮');
    loaded!.permissionMode = 'auto';
    loaded!.contextFiles.push({ path: 'src/a.ts', reason: 'read' });
    store2.persistSession(loaded!);
    const stats = db?.getStats();
    expect(stats?.messagesUpserted).toBe(3);
    expect(stats?.bytesWritten).toBeLessThan(big.length * 2);

    // 再次重启仍完整
    const store3 = makeStore();
    const reloaded = store3.get('big-session');
    expect(reloaded?.messages.map((m) => m.content)).toEqual([big, '收到，开始处理', '第二轮']);
    expect(reloaded?.permissionMode).toBe('auto');
    expect(reloaded?.contextFiles[0]?.path).toBe('src/a.ts');
  });

  it('中间插入消息后顺序正确且不丢行', () => {
    const store = makeStore();
    const session = store.getOrCreate('order-session');
    store.addUserMessage(session, 'A'.repeat(150_000));
    store.addAssistantMessage(session, 'B');
    store.addUserMessage(session, 'C');
    store.persistSession(session);

    // 在 C 前插入一条 assistant 消息（模拟压缩/归位导致的中部插入）
    const inserted = {
      role: 'assistant' as const,
      content: 'inserted',
      timestamp: new Date().toISOString(),
    };
    session.messages.splice(2, 0, inserted);
    store.persistSession(session);

    const store2 = makeStore();
    const loaded = store2.get('order-session');
    expect(loaded?.messages.map((m) => m.content)).toEqual([
      'A'.repeat(150_000),
      'B',
      'inserted',
      'C',
    ]);
  });
});
