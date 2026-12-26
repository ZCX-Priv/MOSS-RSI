// src/modules/agent/side-chat-context.test.ts
// 验证侧边对话主会话上下文构建器：摘要/最近消息格式化、内部注入与工具消息过滤、
// 预算截断、空父会话兜底、不修改入参。

import { describe, expect, it } from 'bun:test';

import type { ContextBlock, ContextMessage } from '../context/types';
import {
  buildSideChatParentContextMessage,
  SIDE_CHAT_PARENT_CONTEXT_MAX_CHARS,
  SIDE_CHAT_PARENT_CONTEXT_MSG_NAME,
  SIDE_CHAT_PARENT_MSG_MAX_CHARS,
} from './side-chat-context';

const baseBlock: ContextBlock = {
  id: 'b1',
  refs: ['m00001', 'm00002'],
  summary: '早期讨论：确定使用 TypeScript 与 Bun 实现。',
  summaryTokens: 20,
  sourceTokens: 120,
  trigger: 'auto',
  createdAt: '2026-01-01T00:00:00.000Z',
};

describe('buildSideChatParentContextMessage', () => {
  it('包含标题、父会话 id、摘要与最近真实消息，并排除内部注入/工具/折叠消息', () => {
    const messages: ContextMessage[] = [
      { role: 'user', name: 'env-context', content: '内部环境上下文' },
      {
        role: 'user',
        content: '主会话提问：暗号蓝色海豚-42',
        timestamp: '2026-01-01T00:00:01.000Z',
      },
      { role: 'assistant', content: '主会话回答：已记录暗号蓝色海豚-42' },
      { role: 'assistant', content: '', toolCalls: [{ id: 'c1', name: 'read', arguments: '{}' }] },
      { role: 'tool', content: '工具结果噪声' },
      { role: 'user', content: '已折叠旧消息', foldedAt: '2026-01-01T00:00:02.000Z' },
      { role: 'assistant', content: '已压缩旧回复', compacted: true },
      { role: 'assistant', content: '已软删消息', deletedAt: '2026-01-01T00:00:03.000Z' },
      { role: 'user', name: 'memory-context', content: '记忆背景' },
    ];

    const built = buildSideChatParentContextMessage({
      parentId: 'parent-1',
      title: '主会话标题',
      messages,
      contextBlocks: [baseBlock],
    });

    expect(built.role).toBe('user');
    expect(built.name).toBe(SIDE_CHAT_PARENT_CONTEXT_MSG_NAME);
    expect(built.content).toContain('主会话：主会话标题（sessionId: parent-1）');
    expect(built.content).toContain('[b1] 早期讨论：确定使用 TypeScript 与 Bun 实现。');
    expect(built.content).toContain('【用户】主会话提问：暗号蓝色海豚-42');
    expect(built.content).toContain('【助手】主会话回答：已记录暗号蓝色海豚-42');
    expect(built.content.indexOf('主会话提问')).toBeLessThan(built.content.indexOf('主会话回答'));
    expect(built.content).not.toContain('内部环境上下文');
    expect(built.content).not.toContain('工具结果噪声');
    expect(built.content).not.toContain('已折叠旧消息');
    expect(built.content).not.toContain('已压缩旧回复');
    expect(built.content).not.toContain('已软删消息');
    expect(built.content).not.toContain('记忆背景');
    expect(built.content).toContain('action=read');
    expect(built.content).toContain('action=sessions');
  });

  it('无 contextBlocks 时回退到最近一条 compactions 摘要', () => {
    const built = buildSideChatParentContextMessage({
      parentId: 'p2',
      title: '',
      messages: [{ role: 'user', content: '最近消息' }],
      compactions: [
        {
          id: 'c1',
          at: '2026-01-01T00:00:00.000Z',
          trigger: 'auto',
          beforeTokens: 100,
          afterTokens: 50,
          compactedCount: 2,
          summary: '第一次摘要',
          summaryModel: 'm',
          durationMs: 1,
        },
        {
          id: 'c2',
          at: '2026-01-01T00:01:00.000Z',
          trigger: 'manual',
          beforeTokens: 100,
          afterTokens: 50,
          compactedCount: 2,
          summary: '最近一次摘要',
          summaryModel: 'm',
          durationMs: 1,
        },
      ],
    });
    expect(built.content).toContain('主会话：未命名会话（sessionId: p2）');
    expect(built.content).toContain('最近一次摘要');
    expect(built.content).not.toContain('第一次摘要');
  });

  it('超长父会话按预算截断：保留最新消息、单条截断、总长度不超上限', () => {
    const messages: ContextMessage[] = [];
    for (let i = 0; i < 80; i++) {
      messages.push({
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `第${i}条 ${'长'.repeat(400)}`,
      });
    }
    messages.push({ role: 'user', content: '最新暗号：紫色星辰-777' });
    const built = buildSideChatParentContextMessage({
      parentId: 'p3',
      title: '长会话',
      messages,
    });
    expect(built.content.length).toBeLessThanOrEqual(SIDE_CHAT_PARENT_CONTEXT_MAX_CHARS);
    expect(built.content).toContain('最新暗号：紫色星辰-777');
    expect(built.content).not.toContain('第0条');
    expect(built.content.length).toBeLessThan(SIDE_CHAT_PARENT_CONTEXT_MAX_CHARS);

    const single = buildSideChatParentContextMessage({
      parentId: 'p4',
      messages: [{ role: 'user', content: '超'.repeat(SIDE_CHAT_PARENT_MSG_MAX_CHARS + 500) }],
    });
    expect(single.content).toContain('…[内容已截断]');
    expect(single.content.length).toBeLessThanOrEqual(SIDE_CHAT_PARENT_CONTEXT_MAX_CHARS);
  });

  it('父会话暂无消息时仍输出背景标题与查询提示', () => {
    const built = buildSideChatParentContextMessage({
      parentId: 'p5',
      title: '空会话',
      messages: [],
    });
    expect(built.content).toContain('主会话：空会话（sessionId: p5）');
    expect(built.content).not.toContain('【主会话最近消息】');
    expect(built.content).toContain('action=sessions');
  });

  it('不修改入参消息对象', () => {
    const message: ContextMessage = { role: 'user', content: '原消息' };
    const snapshot = JSON.stringify(message);
    buildSideChatParentContextMessage({ parentId: 'p6', messages: [message] });
    expect(JSON.stringify(message)).toBe(snapshot);
  });
});
