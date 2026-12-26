// src/modules/context/compiler/view-builder.test.ts
// 发送视图构建测试：ephemeral 尾部消息（L2 记忆召回）、锚定消息恒保留、
// breakdown 的 rules/memory 构成统计。

import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, test } from 'bun:test';

import { ensureMessageRefs } from '../context-refs';
import type { ContextMessage, ContextSessionLike } from '../types';
import {
  ACTIVE_RULES_MSG_NAME,
  buildRequestView,
  MEMORY_L1_MSG_NAME,
  MEMORY_RECALL_MSG_NAME,
} from './view-builder';

function mkSession(messages: ContextMessage[]): ContextSessionLike {
  return {
    id: 'test-session',
    messages,
    updatedAt: new Date().toISOString(),
  };
}

describe('view-builder（ephemeral + breakdown 扩展）', () => {
  const baseMessages: ContextMessage[] = [
    { role: 'user', name: 'env-context', content: '[环境上下文]' },
    { role: 'user', content: '用户问题：如何优化缓存？' },
    {
      role: 'assistant',
      content: '我来分析',
      toolCalls: [{ id: 'tc1', name: 'read', arguments: '{"path":"a.ts"}' }],
    },
    { role: 'tool', toolCallId: 'tc1', name: 'read', content: '文件内容...' },
  ];

  test('ephemeral 消息插入到最后一条用户请求之前（不成为尾随指令）', () => {
    const session = mkSession(baseMessages);
    const ephemeral: ContextMessage[] = [
      { role: 'user', name: MEMORY_RECALL_MSG_NAME, content: '[记忆 | 相关记忆]\n- xxx' },
    ];
    const view = buildRequestView(session, 'SYSTEM', {
      ephemeralMessages: ephemeral,
    });
    const userIndex = view.messages.findIndex(
      (m) => m.role === 'user' && m.content.includes('如何优化缓存'),
    );
    const memIndex = view.messages.findIndex((m) => m.name === MEMORY_RECALL_MSG_NAME);
    expect(userIndex).toBeGreaterThan(-1);
    expect(memIndex).toBeGreaterThan(-1);
    // 记忆块在用户请求之前，不会成为模型看到的最后一条用户指令
    expect(memIndex).toBeLessThan(userIndex);
    // 工具循环场景：最后一条是 tool 结果，模型继续执行而不是回确认
    expect(view.messages[view.messages.length - 1]?.role).toBe('tool');
    // session 未被修改
    expect(session.messages).toHaveLength(4);
  });

  test('ephemeral 不改变最后一条用户消息的身份', () => {
    const session = mkSession([
      { role: 'user', name: 'env-context', content: '[环境上下文]' },
      { role: 'user', content: '请只回答：已执行' },
    ]);
    const view = buildRequestView(session, 'SYSTEM', {
      ephemeralMessages: [
        { role: 'user', name: MEMORY_RECALL_MSG_NAME, content: '[记忆 | 相关记忆]\n- xxx' },
      ],
    });
    const last = view.messages[view.messages.length - 1];
    expect(last.role).toBe('user');
    expect(last.content).toBe('请只回答：已执行');
  });

  test('breakdown：rules/memory 段独立统计', () => {
    const session = mkSession([
      ...baseMessages,
      { role: 'user', name: ACTIVE_RULES_MSG_NAME, content: '[项目规则 | TS 规范] 内容内容内容' },
      { role: 'user', name: MEMORY_L1_MSG_NAME, content: '[记忆 | 关键事实] 事实事实' },
    ]);
    const view = buildRequestView(session, 'SYSTEM', {
      ephemeralMessages: [
        { role: 'user', name: MEMORY_RECALL_MSG_NAME, content: '[记忆 | 相关记忆] 召回召回' },
      ],
    });
    expect(view.breakdown.rules).toBeGreaterThan(0);
    expect(view.breakdown.memory).toBeGreaterThan(0);
    expect(view.breakdown.total).toBe(
      view.breakdown.system +
        view.breakdown.env +
        view.breakdown.summary +
        view.breakdown.history +
        view.breakdown.rules +
        view.breakdown.memory,
    );
  });

  test('无 ephemeral 时 breakdown.rules/memory = 0（零注入零开销）', () => {
    const session = mkSession(baseMessages);
    const view = buildRequestView(session, 'SYSTEM', {});
    expect(view.breakdown.rules).toBe(0);
    expect(view.breakdown.memory).toBe(0);
  });

  test('单条超大工具结果：历史全保留、单条视图内截断、估算不超预算', () => {
    const messages: ContextMessage[] = [{ role: 'user', name: 'env-context', content: '[env]' }];
    for (let i = 0; i < 50; i++) {
      messages.push({
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `m${i} ${'x'.repeat(200)}`,
      });
    }
    messages.push({
      role: 'assistant',
      content: '',
      toolCalls: [{ id: 't1', name: 'run_code', arguments: '{}' }],
    });
    messages.push({
      role: 'tool',
      toolCallId: 't1',
      name: 'run_code',
      content: '中'.repeat(200_000),
    });
    messages.push({ role: 'user', content: '继续' });
    const session = mkSession(messages);
    ensureMessageRefs(session);

    const budget = 60_000;
    const view = buildRequestView(session, 'SYSTEM', { budgetTokens: budget });
    // 关键回归：一条超大工具结果绝不能把全部历史挤掉
    expect(view.tailDropped).toBe(0);
    expect(view.messages.length).toBeGreaterThan(20);
    expect(view.breakdown.total).toBeLessThanOrEqual(budget);
    const tool = view.messages.find((m) => m.role === 'tool');
    expect(tool?.content).toContain('单条内容过大');
  });

  test('folded 消息不发送；carrier 锚定保留；视图注入 ref 前缀', () => {
    const messages: ContextMessage[] = [
      { role: 'user', name: 'env-context', content: '[env]' },
      { role: 'user', content: '旧消息', foldedAt: new Date().toISOString(), foldedBy: 'b1' },
      {
        role: 'user',
        name: 'context-block',
        content: '<context-block id="b1" refs="m00002-m00002">摘要</context-block>',
      },
      { role: 'user', content: '新消息' },
    ];
    const session = mkSession(messages);
    ensureMessageRefs(session);
    const view = buildRequestView(session, 'SYSTEM', {});
    expect(view.messages.some((m) => m.content.includes('旧消息'))).toBe(false);
    expect(view.messages.some((m) => m.name === 'context-block')).toBe(true);
    expect(view.messages.find((m) => m.content.includes('新消息'))?.content).toMatch(
      /^\[m00004\] /,
    );
  });

  test('thinking：默认剥离历史 thinking；includeThinking=true 保留全部（DeepSeek 全量回传数据源）', () => {
    const session = mkSession([
      { role: 'user', content: '第一轮' },
      {
        role: 'assistant',
        content: '',
        thinking: '历史思考',
        toolCalls: [{ id: 'tc1', name: 'read', arguments: '{}' }],
      },
      { role: 'tool', toolCallId: 'tc1', name: 'read', content: 'ok' },
      { role: 'user', content: '第二轮' },
      { role: 'assistant', content: '直接回答' },
    ]);

    const stripped = buildRequestView(session, 'SYSTEM', {});
    expect(stripped.messages.every((m) => m.thinking === undefined)).toBe(true);

    const kept = buildRequestView(session, 'SYSTEM', { includeThinking: true });
    expect(kept.messages.find((m) => m.toolCalls)?.thinking).toBe('历史思考');
    // 回传的 thinking 计入上下文估算（不可只保留不计量）
    expect(kept.breakdown.history).toBeGreaterThan(stripped.breakdown.history);
  });

  test('多模态：tool 消息的图片路径被实时读盘编码，且不落 session', () => {
    const dir = mkdtempSync(join(tmpdir(), 'moss-view-img-'));
    try {
      const p = join(dir, 'a.png');
      writeFileSync(p, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
      const session = mkSession([
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'tc1', name: 'read', arguments: '{"path":"a.png"}' }],
        },
        {
          role: 'tool',
          toolCallId: 'tc1',
          name: 'read',
          content: '[image: image/png]',
          images: [p],
        },
      ]);
      const view = buildRequestView(session, 'SYSTEM', {});
      const toolMsg = view.messages.find((m) => m.role === 'tool');
      expect(toolMsg?.images).toHaveLength(1);
      expect(toolMsg?.images?.[0].mimeType).toBe('image/png');
      expect(toolMsg?.images?.[0].path).toBe(p);
      expect(toolMsg?.images?.[0].data.length).toBeGreaterThan(0);
      // session 原文不含 base64（仅路径引用）
      expect(session.messages[1].images).toEqual([p]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('多模态：非图片附件与不可读路径被静默跳过', () => {
    const session = mkSession([
      {
        role: 'user',
        content: '看这个',
        attachments: ['D:\\nonexist\\x.mp4', 'D:\\nonexist\\y.png'],
      },
    ]);
    const view = buildRequestView(session, 'SYSTEM', {});
    const userMsg = view.messages.find((m) => m.role === 'user' && m.content === '看这个');
    expect(userMsg?.images).toBeUndefined();
  });

  test('图片留存：默认持续内联（不再“发一次即降级为路径”占位符）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'moss-view-img-sent-'));
    try {
      const p = join(dir, 'a.png');
      writeFileSync(p, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
      const toolMsg: ContextMessage = {
        role: 'tool',
        toolCallId: 'tc1',
        name: 'read',
        content: '[image: image/png]',
        images: [p],
        imagesSentAt: '2026-01-01T00:00:00.000Z',
      };
      const session = mkSession([
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'tc1', name: 'read', arguments: '{"path":"a.png"}' }],
        },
        toolMsg,
      ]);
      const view = buildRequestView(session, 'SYSTEM', {});
      const tool = view.messages.find((m) => m.role === 'tool');
      // 图片持续内联（默认留存；仅在字节超预算时才淘汰）
      expect(tool?.images).toHaveLength(1);
      expect(tool?.content).not.toContain('占位符');
      // 已内联 → 进入待标记集合（原始对象）
      expect(view.imageMessagesToMark).toContain(toolMsg);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('字节超预算：已看图优先淘汰，未看图保留且最新图恒内联', () => {
    const dir = mkdtempSync(join(tmpdir(), 'moss-view-img-evict-'));
    try {
      const p1 = join(dir, 'a.png');
      const p2 = join(dir, 'b.png');
      writeFileSync(p1, Buffer.alloc(600_000)); // base64 ≈ 800_000 字节
      writeFileSync(p2, Buffer.alloc(600_000));
      const session = mkSession([
        {
          role: 'user',
          content: '旧图（已看过）',
          attachments: [p1],
          imagesSentAt: '2026-01-01T00:00:00.000Z',
        },
        { role: 'assistant', content: '好的' },
        { role: 'user', content: '新图（未看过）', attachments: [p2] },
      ]);
      const view = buildRequestView(session, 'SYSTEM', {
        budgetBytes: 900_000, // 仅容得下一张图
      });
      const oldMsg = view.messages.find((m) => m.content.includes('旧图'));
      const newMsg = view.messages.find((m) => m.content.includes('新图'));
      // 已看过的旧图被淘汰 → 占位符（保留路径，可 read 重看）
      expect(oldMsg?.images).toBeUndefined();
      expect(oldMsg?.content).toContain('占位符');
      expect(oldMsg?.content).toContain(p1);
      // 未看过的新图保留内联（不被“还没读就压掉”）
      expect(newMsg?.images).toHaveLength(1);
      expect(view.evictedImages).toBe(1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('未发送的图片被内联，并回填原始 session 消息进 imageMessagesToMark', () => {
    const dir = mkdtempSync(join(tmpdir(), 'moss-view-img-unsent-'));
    try {
      const p = join(dir, 'a.png');
      writeFileSync(p, Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]));
      const toolMsg: ContextMessage = {
        role: 'tool',
        toolCallId: 'tc1',
        name: 'read',
        content: 'x',
        images: [p],
      };
      const session = mkSession([
        {
          role: 'assistant',
          content: '',
          toolCalls: [{ id: 'tc1', name: 'read', arguments: '{}' }],
        },
        toolMsg,
      ]);
      const view = buildRequestView(session, 'SYSTEM', {});
      expect(view.messages.find((m) => m.role === 'tool')?.images).toHaveLength(1);
      // 必须是原始 session 对象（governor 才能把 imagesSentAt 落盘持久化）
      expect(view.imageMessagesToMark).toContain(toolMsg);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('bytes：图片按文件真实大小计入请求体字节估算（token 估算看不到它）', () => {
    const dir = mkdtempSync(join(tmpdir(), 'moss-view-bytes-'));
    try {
      const p = join(dir, 'big.png');
      writeFileSync(p, Buffer.alloc(3000)); // base64 ≈ ceil(3000/3)*4 = 4000 字节
      const session = mkSession([{ role: 'user', content: '看这个', attachments: [p] }]);
      const view = buildRequestView(session, 'SYSTEM', {});
      expect(view.bytes).toBeGreaterThanOrEqual(4000);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test('budgetBytes：超字节预算时丢弃最旧的非锚定消息（锚定消息恒保留）', () => {
    const lines: ContextMessage[] = [];
    for (let i = 0; i < 30; i++) {
      lines.push({
        role: i % 2 === 0 ? 'user' : 'assistant',
        content: `${i}:${'x'.repeat(20_000)}`,
      });
    }
    const session = mkSession([
      { role: 'user', name: 'env-context', content: '[环境上下文]' },
      ...lines,
      { role: 'user', content: '最后一条问题' },
    ]);
    const view = buildRequestView(session, 'SYSTEM', {
      budgetBytes: 100 * 1024, // 远小于 30 条长消息总量 → 触发字节裁剪
    });
    expect(view.tailDropped).toBeGreaterThan(0);
    // 锚定消息与最新消息仍保留
    expect(view.messages.some((m) => m.name === 'env-context')).toBe(true);
    expect(view.messages.some((m) => m.role === 'user' && m.content === '最后一条问题')).toBe(true);
  });
});
