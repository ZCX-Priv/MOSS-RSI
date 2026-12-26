// src/modules/context/compressor/fold.test.ts
// 折叠语义：原文保留、carrier 插入、检索命中、旧块合并。

import { describe, expect, it } from 'bun:test';

import type { Environment, Logger } from '../../../core/types';
import type { LLMRouter } from '../../contracts';
import type { UnifiedResponse, UnifiedUsage } from '../../llm/types';
import { ensureMessageRefs } from '../context-refs';
import { searchContextMessages } from '../search';
import {
  type CompactionConfig,
  type ContextMessage,
  type ContextSessionLike,
  DEFAULT_COMPACTION_CONFIG,
} from '../types';
import { compactSession } from './index';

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

const env = { dataDir: 'C:/nonexistent-moss-test', packageRoot: process.cwd() } as Environment;
const usage: UnifiedUsage = { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 };

function okResponse(content: string): UnifiedResponse {
  return { content, finish_reason: 'stop', usage };
}

function makeLlm(): LLMRouter {
  return {
    complete: async () => okResponse('## 持续事实与约束\n- 用户要求重构上下文引擎'),
  } as unknown as LLMRouter;
}

function makeSession(count: number): ContextSessionLike {
  const messages: ContextMessage[] = [];
  for (let i = 0; i < count; i++) {
    messages.push({
      role: i % 2 === 0 ? 'user' : 'assistant',
      content: `${'x'.repeat(200)}#${i}`,
      timestamp: new Date().toISOString(),
    });
  }
  // 放一个可检索的关键事实
  messages[2].content = '关键路径 C:/project/secret-config.json 必须保留';
  return { id: 's1', messages, updatedAt: new Date().toISOString() };
}

function config(overrides: Partial<CompactionConfig> = {}): CompactionConfig {
  return { ...DEFAULT_COMPACTION_CONFIG, ...overrides };
}

function baseInput(
  _session: ContextSessionLike,
  cfg: CompactionConfig,
  range?: { startRef: string; endRef: string },
) {
  return {
    env,
    config: cfg,
    llm: makeLlm(),
    logger,
    staticSystemPrompt: 'SYSTEM',
    summaryModelId: 'test-model',
    summaryModelConfigured: 'inherit',
    windowTokens: 1000,
    trigger: 'auto' as const,
    ...(range ? { range } : {}),
  };
}

describe('折叠语义', () => {
  it('折叠后原文保留、carrier 插入、块记录 refs', async () => {
    const session = makeSession(20);
    const outcome = await compactSession(session, baseInput(session, config()));

    expect(outcome.record).not.toBeNull();
    expect(outcome.block).toBeDefined();
    // 原文一条未删
    expect(session.messages.filter((m) => m.content.includes('#0'))).toHaveLength(1);
    // 折叠标记 + carrier
    const folded = session.messages.filter((m) => m.foldedAt);
    expect(folded.length).toBeGreaterThan(0);
    const carrier = session.messages.find((m) => m.name === 'context-block');
    expect(carrier).toBeDefined();
    expect(carrier!.ref).toBeTruthy();
    expect(outcome.block!.carrierRef).toBe(carrier!.ref);
    // 块 refs 与折叠消息 ref 对应
    expect(outcome.block!.refs.length).toBe(folded.length);
  });

  it('search 能命中已折叠原文（含 ref）', async () => {
    const session = makeSession(20);
    await compactSession(session, baseInput(session, config()));
    const hits = searchContextMessages(session, 'secret-config', {
      includeTool: true,
      includeFolded: true,
    });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits[0].folded).toBe(true);
    expect(hits[0].ref).toMatch(/^m\d+$/);
  });

  it('再次折叠覆盖旧块时合并为单一新块（一级块链）', async () => {
    const session = makeSession(40);
    await compactSession(session, baseInput(session, config({ summaryMaxTokens: 64 })));
    const first = session.contextBlocks?.[0];
    expect(first).toBeDefined();
    const firstRefs = [...first!.refs];

    // 追加新消息后再折叠一个包含旧 carrier 的范围（终点避开最后一条用户指令）
    for (let i = 0; i < 6; i++) {
      session.messages.push({
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `later ${i} ${'y'.repeat(200)}`,
        timestamp: new Date().toISOString(),
      });
    }
    ensureMessageRefs(session);
    const carrier = session.messages.find((m) => m.name === 'context-block');
    expect(carrier?.ref).toBeTruthy();
    const later3 = session.messages.find((m) => m.content.startsWith('later 3 '));
    expect(later3?.ref).toBeTruthy();
    const range = { startRef: firstRefs[0], endRef: later3!.ref! };
    const outcome = await compactSession(
      session,
      baseInput(session, config({ summaryMaxTokens: 64, maxShrinkRatio: 0.95 }), range),
    );

    expect(outcome.record).not.toBeNull();
    // 旧块被合并：只剩一个块，且 refs 覆盖第一次的范围
    expect(session.contextBlocks).toHaveLength(1);
    const merged = session.contextBlocks![0];
    for (const r of firstRefs) expect(merged.refs).toContain(r);
  });
});
