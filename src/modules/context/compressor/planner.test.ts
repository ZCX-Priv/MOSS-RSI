// src/modules/context/compressor/planner.test.ts
// 压缩规划：保护区（最后用户消息/锚定）、消费型工具结果可压缩、候选段。

import { describe, expect, it } from 'bun:test';

import { ENV_CONTEXT_MSG_NAME } from '../compiler/env-context';
import { ensureMessageRefs } from '../context-refs';
import type { ContextMessage } from '../types';
import { planCompaction, shouldCompact } from './planner';

function msg(role: ContextMessage['role'], content: string, name?: string): ContextMessage {
  return { role, content, ...(name ? { name } : {}) };
}

describe('planCompaction', () => {
  it('usableInput 口径：80% 阈值不再对窗口生效', () => {
    // 真实 30 万 / 可用 61.5 万 ≈ 49%：不触发强制（旧实现 30 万 / 100 万 = 30% 不触发，但估算失真时会）
    expect(shouldCompact(300_000, 615_000, 0.8)).toBe(false);
    expect(shouldCompact(500_000, 615_000, 0.8)).toBe(true);
  });

  it('最后一条用户消息及其之后恒保留', () => {
    const messages: ContextMessage[] = [
      msg('user', 'env', ENV_CONTEXT_MSG_NAME),
      ...Array.from({ length: 10 }, (_, i) =>
        msg(i % 2 === 0 ? 'user' : 'assistant', `m${i} ${'x'.repeat(500)}`),
      ),
      msg('user', '最后一条指令', undefined),
      msg('assistant', '回答', undefined),
    ];
    ensureMessageRefs({ id: 's', messages, updatedAt: '' });
    const plan = planCompaction(messages, {
      recentZoneTokens: 100,
      minFoldTokens: 10,
      minCompactMessages: 2,
      recentMessages: 2,
    });
    expect(plan.ok).toBe(true);
    // 候选区不能包含最后一条 user（索引 11）及其之后的 assistant
    expect(plan.endIdx).toBeLessThan(11);
  });

  it('锚定消息不进入候选区，但两侧可形成独立候选段', () => {
    const messages: ContextMessage[] = [
      msg('user', 'env', ENV_CONTEXT_MSG_NAME),
      msg('user', 'a'.repeat(400)),
      msg('assistant', 'b'.repeat(400)),
      msg('assistant', 'rules', 'active-rules'),
      msg('user', 'c'.repeat(400)),
      msg('assistant', 'd'.repeat(400)),
      msg('user', 'last'),
    ];
    ensureMessageRefs({ id: 's', messages, updatedAt: '' });
    const plan = planCompaction(messages, {
      recentZoneTokens: 50,
      minFoldTokens: 10,
      minCompactMessages: 2,
      recentMessages: 2,
    });
    expect(plan.candidates.length).toBeGreaterThan(0);
    // 候选段不得包含 active-rules
    for (const c of plan.candidates) {
      for (let i = c.startIdx; i <= c.endIdx; i++) {
        expect(messages[i].name).not.toBe('active-rules');
      }
    }
  });

  it('消费型工具结果不占用最近区保护预算', () => {
    const bigTool = msg('tool', 'z'.repeat(50_000), 'run_code');
    const messages: ContextMessage[] = [
      msg('user', 'env', ENV_CONTEXT_MSG_NAME),
      msg('user', 'task'),
      msg('assistant', 'tool call'),
      bigTool,
      msg('assistant', 'done'),
      msg('user', 'next'),
    ];
    ensureMessageRefs({ id: 's', messages, updatedAt: '' });
    const plan = planCompaction(messages, {
      recentZoneTokens: 1000,
      minFoldTokens: 10,
      minCompactMessages: 2,
      recentMessages: 2,
    });
    // 大工具结果不应单独撑爆保护区：最后 user 仍在保留区，但工具消息可落入候选区
    expect(plan.ok).toBe(true);
    const candidateIndexes = plan.candidates.flatMap((c) =>
      Array.from({ length: c.endIdx - c.startIdx + 1 }, (_, i) => c.startIdx + i),
    );
    expect(candidateIndexes).toContain(3);
  });
});
