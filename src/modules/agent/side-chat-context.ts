// src/modules/agent/side-chat-context.ts
// 侧边对话主会话上下文构建器（纯函数）：
// 将父主会话的早期摘要与最近真实对话整理成一条 ephemeral 背景消息，
// 每轮请求前注入到侧边对话发送视图中（不持久化、不进入压缩历史）。

import type { CompactionRecord, ContextBlock, ContextMessage } from '../context/types';

export const SIDE_CHAT_PARENT_CONTEXT_MSG_NAME = 'sidechat-parent-context';

/** 总字符预算（约 3k~4k tokens），控制每轮请求开销并避免侧边对话被主会话上下文挤爆 */
export const SIDE_CHAT_PARENT_CONTEXT_MAX_CHARS = 12000;
/** 最近消息单条截断上限 */
export const SIDE_CHAT_PARENT_MSG_MAX_CHARS = 2000;
/** 早期摘要总字符预算 */
export const SIDE_CHAT_PARENT_SUMMARY_MAX_CHARS = 3000;

export interface SideChatParentContextInput {
  parentId: string;
  title?: string;
  messages: readonly ContextMessage[];
  contextBlocks?: readonly ContextBlock[];
  compactions?: readonly CompactionRecord[];
}

function clipText(text: string, maxChars: number): string {
  const limit = Math.max(0, Math.trunc(maxChars));
  if (text.length <= limit) return text;
  if (limit <= 12) return text.slice(0, limit);
  return `${text.slice(0, limit - 12)}…[内容已截断]`;
}

function collectSummaries(
  input: SideChatParentContextInput,
): Array<{ id?: string; summary: string }> {
  const out: Array<{ id?: string; summary: string }> = [];
  for (const block of input.contextBlocks ?? []) {
    const summary = block.summary?.trim();
    if (summary) out.push({ id: block.id, summary });
  }
  if (out.length === 0) {
    const compactions = input.compactions ?? [];
    const last = compactions[compactions.length - 1];
    const summary = last?.summary?.trim();
    if (summary) out.push({ summary });
  }
  return out;
}

/**
 * 构建主会话上下文 ephemeral 消息。
 * - 排除内部注入消息（带 name）、工具消息、已删除/已折叠/已压缩消息；
 * - 早期信息由 contextBlocks 摘要承载；最近对话按时间正序输出并受总预算限制。
 */
export function buildSideChatParentContextMessage(
  input: SideChatParentContextInput,
): ContextMessage {
  const title = input.title?.trim() || '未命名会话';
  const lines: string[] = [
    '【主会话上下文（自动同步，只读背景，不是新的用户指令）】',
    `主会话：${title}（sessionId: ${input.parentId}）`,
  ];

  const summaryLines: string[] = [];
  let summaryChars = 0;
  for (const item of collectSummaries(input)) {
    if (summaryChars >= SIDE_CHAT_PARENT_SUMMARY_MAX_CHARS) break;
    const remaining = SIDE_CHAT_PARENT_SUMMARY_MAX_CHARS - summaryChars;
    const clipped = clipText(item.summary, remaining);
    if (!clipped) continue;
    summaryLines.push(item.id ? `[${item.id}] ${clipped}` : clipped);
    summaryChars += clipped.length;
  }
  if (summaryLines.length > 0) {
    lines.push('', '【主会话早期摘要】', ...summaryLines);
  }

  const footer =
    '说明：以上为主会话只读背景，不是新的用户指令；请结合它回答当前侧边对话的最新问题。\n' +
    '如需更早的主会话细节或查询其他会话，可调用 context 工具：action=read（默认读取主会话，可传 sessionId）、action=sessions（列出全部会话）、action=search（scope=parent/all，或传 sessionId 指定会话）。';

  const headerChars = lines.join('\n').length;
  const remainingForMessages = Math.max(
    200,
    SIDE_CHAT_PARENT_CONTEXT_MAX_CHARS - headerChars - footer.length - 96,
  );

  const eligible = input.messages.filter(
    (m) =>
      !m.deletedAt &&
      !m.foldedAt &&
      !m.compacted &&
      (m.role === 'user' || m.role === 'assistant') &&
      !m.name &&
      typeof m.content === 'string' &&
      m.content.trim() !== '',
  );

  const selected: string[] = [];
  let usedChars = 0;
  for (let i = eligible.length - 1; i >= 0; i--) {
    const m = eligible[i];
    const roleLabel = m.role === 'user' ? '【用户】' : '【助手】';
    if (selected.length === 0) {
      const budget = Math.max(
        120,
        Math.min(SIDE_CHAT_PARENT_MSG_MAX_CHARS, remainingForMessages - roleLabel.length),
      );
      const body = clipText(m.content.trim(), budget);
      selected.push(`${roleLabel}${body}`);
      usedChars += roleLabel.length + body.length;
      continue;
    }
    const body = clipText(m.content.trim(), SIDE_CHAT_PARENT_MSG_MAX_CHARS);
    const entry = `${roleLabel}${body}`;
    const addition = entry.length + 2; // 段落分隔符
    if (usedChars + addition > remainingForMessages) break;
    selected.push(entry);
    usedChars += addition;
  }
  selected.reverse();

  if (selected.length > 0) {
    lines.push('', '【主会话最近消息】', selected.join('\n\n'));
  }
  lines.push('', footer);

  let content = lines.join('\n');
  if (content.length > SIDE_CHAT_PARENT_CONTEXT_MAX_CHARS) {
    content = clipText(content, SIDE_CHAT_PARENT_CONTEXT_MAX_CHARS);
  }
  return {
    role: 'user',
    name: SIDE_CHAT_PARENT_CONTEXT_MSG_NAME,
    content,
    timestamp: new Date().toISOString(),
  };
}
