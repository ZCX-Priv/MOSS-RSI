// src/modules/server/routes/usage-state-db.test.ts
// 用量聚合：历史 JSON 扫描 → SQLite 迁移 → 快路径聚合结果一致。

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import type { Environment } from '../../../core/types';
import { closeStateDb, getExistingStateDb } from '../../../utils/state-db';
import type { HttpRequest } from '../types';
import { createUsageOverviewHandler } from './usage';

let dataDir = '';
let env: Environment;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'moss-usage-db-test-'));
  env = {
    dataDir,
    homeDir: dataDir,
    packageRoot: join(dataDir, 'pkg'),
    isWindows: process.platform === 'win32',
    isMac: false,
    isLinux: process.platform === 'linux',
    isAndroid: false,
  } as Environment;
  const groupDir = join(dataDir, 'tasks', 'main', 'g1');
  mkdirSync(groupDir, { recursive: true });
  writeFileSync(
    join(groupDir, 's1.json'),
    JSON.stringify({
      id: 's1',
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-28T08:00:00.000Z',
      lastCwd: dataDir,
      contextTelemetry: {
        usageTotals: { promptTokens: 1000, cachedTokens: 200, completionTokens: 300, requests: 2 },
      },
      messages: [
        { role: 'user', content: '你好 /demo-skill', timestamp: '2026-12-28T07:00:00.000Z' },
        {
          role: 'assistant',
          content: '',
          timestamp: '2026-12-28T07:00:01.000Z',
          toolCalls: [
            { id: 'c1', name: 'terminal', arguments: '{"command":"git status"}' },
            { id: 'c2', name: 'skill', arguments: '{"action":"use","skill":"demo-skill"}' },
          ],
        },
      ],
    }),
    'utf8',
  );
  mkdirSync(join(dataDir, 'skills', 'demo-skill'), { recursive: true });
});

afterEach(() => {
  closeStateDb(env);
  try {
    rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows 句柄延迟
  }
});

describe('usage overview SQLite 迁移', () => {
  it('首次扫描后写 DB，后续请求从 DB 快路径返回相同聚合', async () => {
    const handler = createUsageOverviewHandler(env);
    const req = { query: { range: '7d' } } as unknown as HttpRequest;

    const first = await handler(req, {});
    expect(first.status).toBe(200);
    const body1 = first.body as {
      totals: {
        sessions: number;
        tokens: { prompt: number; cached: number; completion: number };
        toolCalls: number;
        skillLoads: number;
      };
      tools: Array<{ name: string; count: number }>;
    };
    expect(body1.totals.sessions).toBe(1);
    expect(body1.totals.tokens.prompt).toBe(1000);
    expect(body1.totals.tokens.cached).toBe(200);
    expect(body1.totals.tokens.completion).toBe(300);
    expect(body1.totals.toolCalls).toBe(2);
    expect(body1.totals.skillLoads).toBe(2);
    expect(body1.tools.some((t) => t.name === 'terminal' && t.count === 1)).toBe(true);

    const db = getExistingStateDb(env);
    expect(db).not.toBeNull();
    expect(db?.getMeta('usage_migrated')).toBe('1');
    expect(db?.listUsage().length).toBe(1);

    // 强制重新聚合：走 SQLite 快路径，结果一致
    const second = await handler(
      { query: { range: '7d', fresh: '1' } } as unknown as HttpRequest,
      {},
    );
    expect(second.status).toBe(200);
    const body2 = second.body as typeof body1;
    expect(body2.totals.sessions).toBe(1);
    expect(body2.totals.tokens).toEqual(body1.totals.tokens);
    expect(body2.totals.toolCalls).toBe(2);
    expect(body2.totals.skillLoads).toBe(2);
  });
});
