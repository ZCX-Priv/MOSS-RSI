// src/core/logger-async.test.ts
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, test } from 'bun:test';

import { createRootLogger } from './logger';
import type { Environment } from './types';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
});

function makeEnv(): { env: Environment; logsDir: string } {
  const dataDir = mkdtempSync(join(tmpdir(), 'moss-logger-async-'));
  dirs.push(dataDir);
  const logsDir = join(dataDir, 'logs');
  return {
    env: {
      dataDir,
      logsDir,
      isWindows: process.platform === 'win32',
    } as unknown as Environment,
    logsDir,
  };
}

describe('日志异步查询与同步查询一致性', () => {
  test('过滤/搜索/分页/total 与同步版完全一致', async () => {
    const { env, logsDir } = makeEnv();
    const { mkdirSync } = await import('node:fs');
    mkdirSync(logsDir, { recursive: true });
    const file = 'moss-2026-01-01.log';
    const lines: string[] = [];
    for (let i = 0; i < 600; i++) {
      const level = i % 3 === 0 ? 'INFO' : i % 3 === 1 ? 'WARN' : 'ERROR';
      lines.push(
        `2026-01-01T00:00:${String(i % 60).padStart(2, '0')}.000Z ${level}  [pid:1]  测试消息 foo-${i} ${'中文内容'.repeat(i % 5)}`,
      );
    }
    writeFileSync(join(logsDir, file), `${lines.join('\n')}\n`, 'utf8');
    const root = createRootLogger(env, 'error');
    const opts = { file, minLevel: 'info' as const, search: 'foo-', limit: 5, offset: 2 };
    const syncResult = root.service.readLogs(opts);
    const asyncResult = await root.service.readLogsAsync(opts);
    expect(asyncResult).toEqual(syncResult);
    expect(asyncResult.total).toBeGreaterThan(100);
    expect(asyncResult.lines).toHaveLength(5);

    const searchResult = root.service.readLogs({ file, search: 'foo-59', limit: 10 });
    const searchAsync = await root.service.readLogsAsync({ file, search: 'foo-59', limit: 10 });
    expect(searchAsync).toEqual(searchResult);

    const filesSync = root.service.getLogFiles();
    const filesAsync = await root.service.getLogFilesAsync();
    expect(filesAsync.map((f) => f.name)).toEqual(filesSync.map((f) => f.name));
  });
});
