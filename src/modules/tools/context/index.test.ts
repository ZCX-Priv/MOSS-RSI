// src/modules/tools/context/index.test.ts
// 验证 context 工具扩展：sessions 全量会话列表（含隐藏）、read 默认父会话/指定会话/分页/过滤、
// search scope=parent/all 与 sessionId 目标检索。

import { describe, expect, it } from 'bun:test';

import type { Logger, ServiceRegistry } from '../../../core/types';
import { ServiceNames } from '../../../core/types';
import type {
  AgentEngine,
  AgentMessage,
  HistorySearchInput,
  HistorySearchResult,
} from '../../contracts';
import type { ToolContext } from '../types';
import contextTool from './index';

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

interface FakeTask {
  id: string;
  title: string;
  groupId: string;
  sideChatParentId?: string;
}

const tasks: FakeTask[] = [
  { id: 'main-1', title: '主对话一', groupId: 'main' },
  { id: 'side-1', title: '侧边对话', groupId: 'sidechat', sideChatParentId: 'main-1' },
  { id: 'main-2', title: '主对话二', groupId: 'main' },
  { id: 'sub-1', title: 'Subagent · 调研', groupId: 'subagent' },
  { id: 'im-1', title: 'IM 会话', groupId: 'im' },
];

const histories: Record<string, AgentMessage[]> = {
  'main-1': [
    { role: 'user', name: 'env-context', content: '内部环境上下文' },
    { role: 'user', content: '父会话提问暗号蓝色海豚', timestamp: '2026-01-01T00:00:01.000Z' },
    { role: 'assistant', content: '父会话回答', timestamp: '2026-01-01T00:00:02.000Z' },
    {
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 'tc1', name: 'read', arguments: '{"path":"a.ts"}' }],
    },
    { role: 'tool', name: 'read', content: '工具结果内容', toolCallId: 'tc1' },
    { role: 'user', content: '已折叠旧消息', foldedAt: '2026-01-01T00:00:03.000Z' },
    { role: 'assistant', content: '已软删消息', deletedAt: '2026-01-01T00:00:04.000Z' },
  ],
  'main-2': [{ role: 'user', content: '第二个会话的秘密' }],
  'side-1': [{ role: 'user', content: '当前侧边问题' }],
};

const sessionsList = [
  {
    id: 'main-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    messageCount: 7,
  },
  {
    id: 'side-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:05.000Z',
    messageCount: 1,
  },
  {
    id: 'main-2',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:09.000Z',
    messageCount: 1,
  },
  {
    id: 'sub-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:02.000Z',
    messageCount: 2,
  },
  {
    id: 'im-1',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:01.000Z',
    messageCount: 2,
  },
];

const searchCalls: HistorySearchInput[] = [];

const fakeEngine = {
  getTask: (id: string) => tasks.find((t) => t.id === id) ?? null,
  listTaskGroups: () => [
    { id: 'main', name: '默认', hidden: false },
    { id: 'sidechat', name: 'Side Chat', hidden: true },
    { id: 'subagent', name: 'Subagent', hidden: true },
    { id: 'im', name: 'IM', hidden: true },
  ],
  listSessions: () => sessionsList,
  getHistory: (id: string) => histories[id] ?? [],
  searchMessages: (input: HistorySearchInput): HistorySearchResult[] => {
    searchCalls.push(input);
    if (input.scope === 'current') {
      const list = histories[input.sessionId ?? ''] ?? [];
      const hits: HistorySearchResult[] = [];
      list.forEach((m, index) => {
        if (m.content.includes(input.query)) {
          hits.push({
            sessionId: input.sessionId ?? '',
            index,
            role: m.role,
            snippet: m.content,
            score: 1,
            compacted: false,
          });
        }
      });
      return hits;
    }
    const all: HistorySearchResult[] = [];
    for (const [sid, list] of Object.entries(histories)) {
      list.forEach((m, index) => {
        if (m.content.includes(input.query)) {
          all.push({
            sessionId: sid,
            index,
            role: m.role,
            snippet: m.content,
            score: 1,
            compacted: false,
          });
        }
      });
    }
    return all;
  },
} as unknown as AgentEngine;

function makeCtx(sessionId: string): ToolContext {
  return {
    sessionId,
    cwd: 'C:/work',
    toolCallId: 'call-1',
    emit: () => {},
    logger,
    services: {
      tryResolve: (name: string) => (name === ServiceNames.AGENT_ENGINE ? fakeEngine : null),
    } as unknown as ServiceRegistry,
  };
}

async function callTool(params: Record<string, unknown>, sessionId = 'side-1') {
  return contextTool.execute(params, makeCtx(sessionId));
}

describe('context tool cross-session actions', () => {
  it('action=sessions 列出全部会话（含隐藏）并按更新时间倒序标记当前/父会话', async () => {
    const res = await callTool({ action: 'sessions' });
    expect(res.isError).toBeFalsy();
    const text = res.content[0]?.type === 'text' ? res.content[0].text : '';
    expect(text).toContain('[main-1] 主对话一');
    expect(text).toContain('父会话');
    expect(text).toContain('当前会话');
    expect(text).toContain('[sub-1] Subagent · 调研 · 子代理');
    expect(text).toContain('[im-1] IM 会话 · IM');
    expect(text).toContain('主对话(默认)');
    // 更新时间最新 main-2 应出现在 main-1 之前
    expect(text.indexOf('[main-2]')).toBeLessThan(text.indexOf('[main-1]'));
    expect(res.metadata?.count).toBe(5);
  });

  it('action=read 默认读取侧边对话的父主会话，过滤内部注入/工具/软删消息', async () => {
    const res = await callTool({ action: 'read' });
    expect(res.isError).toBeFalsy();
    const text = res.content[0]?.type === 'text' ? res.content[0].text : '';
    expect(text).toContain('main-1');
    expect(text).toContain('父会话提问暗号蓝色海豚');
    expect(text).toContain('父会话回答');
    expect(text).toContain('[调用 read]');
    expect(text).toContain('已折叠旧消息');
    expect(text).not.toContain('内部环境上下文');
    expect(text).not.toContain('工具结果内容');
    expect(text).not.toContain('已软删消息');
    expect(res.metadata?.sessionId).toBe('main-1');
  });

  it('action=read 可通过 sessionId 读取其它会话（含 includeTool 与分页 before）', async () => {
    const other = await callTool({ action: 'read', sessionId: 'main-2' });
    const otherText = other.content[0]?.type === 'text' ? other.content[0].text : '';
    expect(otherText).toContain('主对话二');
    expect(otherText).toContain('第二个会话的秘密');

    const withTool = await callTool({ action: 'read', includeTool: true, includeFolded: true });
    const withToolText = withTool.content[0]?.type === 'text' ? withTool.content[0].text : '';
    expect(withToolText).toContain('工具结果内容');
    expect(withToolText).toContain('[已折叠]');

    const page = await callTool({ action: 'read', limit: 1, before: 3 });
    const pageText = page.content[0]?.type === 'text' ? page.content[0].text : '';
    expect(pageText).toContain('#2 [assistant]');
    expect(pageText).toContain('before=2');
    expect(page.metadata?.hasMoreBefore).toBe(true);
  });

  it('action=search scope=parent 检索父主会话并标注标题', async () => {
    searchCalls.length = 0;
    const res = await callTool({ action: 'search', query: '暗号蓝色海豚', scope: 'parent' });
    const text = res.content[0]?.type === 'text' ? res.content[0].text : '';
    expect(res.isError).toBeFalsy();
    expect(text).toContain('主对话一 | main-1#1');
    expect(text).toContain('父会话');
    expect(searchCalls[0]?.scope).toBe('current');
    expect(searchCalls[0]?.sessionId).toBe('main-1');
  });

  it('action=search scope=parent 在非侧边对话报错', async () => {
    const res = await callTool({ action: 'search', query: '秘密', scope: 'parent' }, 'main-1');
    expect(res.isError).toBe(true);
    const text = res.content[0]?.type === 'text' ? res.content[0].text : '';
    expect(text).toContain('不是侧边对话');
  });

  it('action=search scope=all 跨全部会话并标注各自标题；sessionId 优先指定会话', async () => {
    searchCalls.length = 0;
    const all = await callTool({ action: 'search', query: '会话', scope: 'all' });
    const allText = all.content[0]?.type === 'text' ? all.content[0].text : '';
    expect(all.isError).toBeFalsy();
    expect(allText).toContain('主对话二 | main-2#0');
    expect(searchCalls[0]?.scope).toBe('all');

    searchCalls.length = 0;
    const target = await callTool({
      action: 'search',
      query: '秘密',
      sessionId: 'main-2',
      scope: 'all',
    });
    const targetText = target.content[0]?.type === 'text' ? target.content[0].text : '';
    expect(target.isError).toBeFalsy();
    expect(targetText).toContain('主对话二 | main-2#0');
    expect(searchCalls[0]?.scope).toBe('current');
    expect(searchCalls[0]?.sessionId).toBe('main-2');
  });
});
