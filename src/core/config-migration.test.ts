// src/core/config-migration.test.ts
// 旧 agent.codeMode → agent.ptc 迁移单测。
import { describe, expect, test } from 'bun:test';

import { migrateLegacyPtcKey } from './config-service';

describe('migrateLegacyPtcKey', () => {
  test('旧 codeMode 完整迁移到 ptc，字段不变', () => {
    const raw: Record<string, unknown> = {
      agent: { codeMode: { enabled: false, timeoutMs: 123, fullAccess: true } },
    };
    expect(migrateLegacyPtcKey(raw)).toBe(true);
    const agent = raw.agent as Record<string, unknown>;
    expect(agent.ptc).toEqual({ enabled: false, timeoutMs: 123, fullAccess: true });
    expect('codeMode' in agent).toBe(false);
    // 幂等
    expect(migrateLegacyPtcKey(raw)).toBe(false);
  });

  test('同时存在 ptc 与 codeMode：保留 ptc，删除旧键', () => {
    const raw: Record<string, unknown> = {
      agent: { ptc: { enabled: true }, codeMode: { enabled: false } },
    };
    expect(migrateLegacyPtcKey(raw)).toBe(true);
    const agent = raw.agent as Record<string, unknown>;
    expect(agent.ptc).toEqual({ enabled: true });
    expect('codeMode' in agent).toBe(false);
  });

  test('无 agent / 无旧键：不改动', () => {
    expect(migrateLegacyPtcKey(null)).toBe(false);
    expect(migrateLegacyPtcKey({})).toBe(false);
    expect(migrateLegacyPtcKey({ agent: { ptc: { enabled: true } } })).toBe(false);
  });
});
