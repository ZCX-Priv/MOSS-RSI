// src/modules/tools/context/index.ts
// context 工具 execute 逻辑：统一上下文工具，按 action 分派。
//   compress   —— 模型主动折叠指定 ref 区间（模型自写摘要；可检索/可解压）
//   decompress —— 取回某个上下文块覆盖的原文（默认写临时文件）
//   search     —— 历史检索（含已折叠原文；BM25；本会话 / 跨会话）
//   status     —— 上下文用量、块列表、可折叠候选区间
//   compact    —— 引擎自动压缩（旧行为；运行中可用）
// 元数据见同目录 tool.json。

import { ServiceNames } from '../../../core/types';
import { parseRefRange } from '../../context/context-refs';
import type { AgentEngine, ContextEngine, HistorySearchResult } from '../../contracts';
import type { ToolContext, ToolResult } from '../types';

interface ContextParams {
  action?: string;
  // --- 压缩 ---
  range?: string;
  startRef?: string;
  endRef?: string;
  summary?: string;
  // --- 解压 ---
  blockId?: string;
  ref?: string;
  inline?: boolean;
  // --- 搜索 / 读取 ---
  query?: string;
  scope?: string;
  includeCompacted?: boolean;
  includeTool?: boolean;
  topK?: number;
  sessionId?: string;
  limit?: number;
  before?: number;
  includeFolded?: boolean;
  // --- 精简 ---
  focus?: string;
}

function errorText(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

function textResult(text: string, metadata?: Record<string, unknown>): ToolResult {
  return {
    content: [{ type: 'text', text }],
    ...(metadata ? { metadata } : {}),
  };
}

function readLimit(value: unknown, fallback: number, min: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

function resolveEngine(ctx: ToolContext): ContextEngine | null {
  return ctx.services.tryResolve<ContextEngine>(ServiceNames.CONTEXT_ENGINE);
}

function resolveAgentEngine(ctx: ToolContext): AgentEngine | null {
  return ctx.services.tryResolve<AgentEngine>(ServiceNames.AGENT_ENGINE);
}

/** 侧边对话的父主会话 id（非侧边对话返回空串） */
function resolveSideChatParentId(ctx: ToolContext, engine: AgentEngine): string {
  return engine.getTask?.(ctx.sessionId)?.sideChatParentId ?? '';
}

function resolveSessionTitle(engine: AgentEngine, sessionId: string): string {
  const title = engine.getTask?.(sessionId)?.title?.trim();
  return title || '未命名会话';
}

function resolveSessionKind(engine: AgentEngine, sessionId: string): string {
  const task = engine.getTask?.(sessionId);
  if (!task) return '未登记会话';
  if (task.sideChatParentId || task.groupId === 'sidechat') return '侧边对话';
  if (task.groupId === 'subagent') return '子代理';
  if (task.groupId === 'im') return 'IM';
  const group = engine.listTaskGroups?.().find((g) => g.id === task.groupId);
  if (group?.hidden) return `隐藏:${group.name}`;
  const groupName = group?.name?.trim();
  return groupName ? `主对话(${groupName})` : '主对话';
}

function clipReadText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n…[已截断，共 ${text.length} 字符]`;
}

/** 内部注入/背景锚定消息 name（read 读取对话历史时排除；工具结果 role=tool 保留给 includeTool 控制） */
const INTERNAL_READ_SKIP_NAMES = new Set([
  'env-context',
  'active-rules',
  'memory-l1',
  'memory-recall',
  'memory-context',
  'max-turns-notice',
  'system-error',
  'compaction-summary',
  'sidechat-parent-context',
  'agent-message',
]);

/** action=compact：AI 自主压缩（跳过 busy 检查，运行中可用） */
async function runCompact(p: ContextParams, ctx: ToolContext): Promise<ToolResult> {
  const engine = resolveEngine(ctx);
  if (!engine) return errorText('Error: context engine not available');
  if (typeof engine.compactNow !== 'function') {
    return errorText('Error: context engine does not support model-initiated compaction');
  }
  try {
    const outcome = await engine.compactNow(ctx.sessionId, p.focus);
    if (!outcome.ok || !outcome.compaction) {
      return textResult(
        `压缩未执行：${outcome.reason ?? 'compaction not applicable'}。` +
          '当前上下文并未因这次失败而变满，请不要立即重复调用；继续当前任务，必要时先写交接（关键结论/文件路径/下一步）再重试。',
        { ok: false, reason: outcome.reason },
      );
    }
    const c = outcome.compaction;
    return textResult(
      `已完成上下文压缩：${c.beforeTokens} → ${c.afterTokens} tokens，折叠 ${c.compactedCount} 条消息（块 ${c.blockId ?? ''}）。` +
        '原文仍保留在会话中，可用 context action=search / decompress 回查。',
      { ok: true, compactionId: c.id, blockId: c.blockId, refs: c.refs },
    );
  } catch (err) {
    return errorText(
      `Error: compaction failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** action=compress：模型主动折叠指定 ref 区间（模型自写摘要） */
async function runCompress(p: ContextParams, ctx: ToolContext): Promise<ToolResult> {
  const engine = resolveEngine(ctx);
  if (!engine || typeof engine.compressRange !== 'function') {
    return errorText('Error: context engine does not support model-initiated compression');
  }
  const summary = typeof p.summary === 'string' ? p.summary.trim() : '';
  if (summary === '') {
    return errorText(
      'Error: summary is required for action=compress（请亲自写保留关键事实的简报）',
    );
  }
  const rangeText =
    typeof p.range === 'string' && p.range.trim() !== ''
      ? p.range
      : typeof p.startRef === 'string' && typeof p.endRef === 'string'
        ? `${p.startRef}-${p.endRef}`
        : '';
  const range = parseRefRange(rangeText);
  if (!range) {
    return errorText('Error: invalid range（格式 m00012-m00040，或传 startRef/endRef）');
  }
  if (range.start === range.end) {
    return errorText('Error: range 至少包含两条消息（单条请用 read/search 而不必压缩）');
  }
  try {
    const outcome = await engine.compressRange(ctx.sessionId, {
      startRef: range.start,
      endRef: range.end,
      summary,
    });
    if (!outcome.ok || !outcome.compaction) {
      return textResult(
        `折叠未执行：${outcome.reason ?? 'compaction not applicable'}。` +
          '请检查范围是否落在保护区（最近消息/最后一条用户指令/锚定消息），或摘要是否过长；不要立即重复调用。',
        { ok: false, reason: outcome.reason },
      );
    }
    const c = outcome.compaction;
    return textResult(
      `已折叠 ${range.start}-${range.end}（${c.compactedCount} 条，约 ${c.beforeTokens} → ${c.afterTokens} tokens，块 ${c.blockId ?? ''}）。` +
        '原文仍保存在会话中：需要精确细节时用 action=search 检索或 action=decompress 取回。',
      { ok: true, blockId: c.blockId, refs: c.refs },
    );
  } catch (err) {
    return errorText(`Error: compress failed: ${err instanceof Error ? err.message : String(err)}`);
  }
}

/** action=decompress：取回块原文（默认写文件；inline 直返，受限） */
function runDecompress(p: ContextParams, ctx: ToolContext): ToolResult {
  const engine = resolveEngine(ctx);
  if (!engine || typeof engine.decompressBlock !== 'function') {
    return errorText('Error: context engine does not support decompress');
  }
  const target = (p.blockId ?? p.ref ?? '').trim();
  if (target === '') return errorText('Error: blockId or ref is required for action=decompress');
  try {
    const result = engine.decompressBlock(ctx.sessionId, target, { inline: p.inline === true });
    if (!result.ok) {
      return textResult(`取回失败：${result.reason ?? 'unknown'}`, { ok: false });
    }
    if (result.content) {
      return textResult(
        `块 ${result.blockId} 原文（${result.tokens ?? 0} tokens）：\n\n${result.content}`,
        { ok: true, blockId: result.blockId, refs: result.refs, tokens: result.tokens },
      );
    }
    return textResult(
      `块 ${result.blockId} 原文已写入：${result.path}\n（${result.tokens ?? 0} tokens；用 read 工具分页查看）\n\n预览：\n${result.preview ?? ''}`,
      { ok: true, blockId: result.blockId, path: result.path, tokens: result.tokens },
    );
  } catch (err) {
    return errorText(
      `Error: decompress failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

/** action=status：用量、块列表、可折叠候选 */
function runStatus(ctx: ToolContext): ToolResult {
  const engine = resolveEngine(ctx);
  if (!engine || typeof engine.getContextStatus !== 'function') {
    return errorText('Error: context engine does not support status');
  }
  const status = engine.getContextStatus(ctx.sessionId);
  if (!status) return errorText('Error: session not found');
  const blocks =
    status.blocks.length > 0
      ? status.blocks
          .map(
            (b) =>
              `- ${b.id}（${b.refs[0] ?? ''}${b.refs.length > 1 ? `-${b.refs[b.refs.length - 1]}` : ''}）：约 ${b.summaryTokens} tokens，覆盖 ${b.refs.length} 条`,
          )
          .join('\n')
      : '- （暂无）';
  const candidates =
    status.candidates.length > 0
      ? status.candidates
          .map(
            (c) =>
              `- ${c.startRef ?? '?'}-${c.endRef ?? '?'}：约 ${c.tokens} tokens，${c.count} 条`,
          )
          .join('\n')
      : '- （暂无可折叠区间）';
  return textResult(
    `上下文用量：真实锚定 ${status.usedTokens} tokens / 可用输入预算 ${status.usableInputTokens}（${status.percentOfUsable}%）；窗口 ${status.windowTokens}。\n` +
      `已折叠消息：${status.foldedMessages} 条；压缩块 ${status.blocks.length} 个：\n${blocks}\n\n可折叠候选：\n${candidates}\n\n` +
      '如需释放空间：context action=compress（range + summary）；需要细节：action=search / action=decompress。',
    {
      ok: true,
      usedTokens: status.usedTokens,
      usableInputTokens: status.usableInputTokens,
      blocks: status.blocks.length,
    },
  );
}

/** action=sessions：列出全部会话（含隐藏会话），供跨会话读取/检索选择目标 */
function runSessions(p: ContextParams, ctx: ToolContext): ToolResult {
  const engine = resolveAgentEngine(ctx);
  if (!engine || typeof engine.listSessions !== 'function') {
    return errorText('Error: agent session listing unavailable');
  }
  const limit = readLimit(p.limit, 30, 1, 50);
  let sessions: ReturnType<NonNullable<AgentEngine['listSessions']>>;
  try {
    sessions = engine.listSessions();
  } catch (err) {
    return errorText(
      `Error: list sessions failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!sessions || sessions.length === 0) {
    return textResult('当前没有任何会话。', { count: 0, returned: 0 });
  }
  const sorted = [...sessions].sort((a, b) => {
    const ta = Date.parse(a.updatedAt || '');
    const tb = Date.parse(b.updatedAt || '');
    return (Number.isFinite(tb) ? tb : 0) - (Number.isFinite(ta) ? ta : 0);
  });
  const parentId = resolveSideChatParentId(ctx, engine);
  const rows = sorted.slice(0, limit).map((s) => {
    const title = resolveSessionTitle(engine, s.id);
    const kind = resolveSessionKind(engine, s.id);
    const marks = [
      s.id === ctx.sessionId ? '当前会话' : '',
      parentId && s.id === parentId ? '父会话' : '',
    ].filter(Boolean);
    const time = s.updatedAt ? ` · ${s.updatedAt}` : '';
    return `- [${s.id}] ${title} · ${kind} · ${s.messageCount} 条${time}${
      marks.length > 0 ? ` · ${marks.join('/')}` : ''
    }`;
  });
  const more =
    sorted.length > limit
      ? `\n（共 ${sorted.length} 个会话，仅列出最近 ${limit} 个；可增大 limit 或直接传 sessionId 读取/检索）`
      : '';
  return textResult(
    `全部会话共 ${sorted.length} 个（含隐藏的侧边对话/子代理/IM 会话；用 action=read sessionId=<id> 读取历史，action=search sessionId=<id> 检索）：\n${rows.join('\n')}${more}`,
    { count: sorted.length, returned: rows.length },
  );
}

/** action=read：读取指定会话（侧边对话默认父主会话）的历史消息，支持 before 分页 */
function runRead(p: ContextParams, ctx: ToolContext): ToolResult {
  const engine = resolveAgentEngine(ctx);
  if (!engine || typeof engine.getHistory !== 'function') {
    return errorText('Error: agent history unavailable');
  }
  const parentId = resolveSideChatParentId(ctx, engine);
  const requested = typeof p.sessionId === 'string' ? p.sessionId.trim() : '';
  const target = requested || parentId || ctx.sessionId;
  const title = resolveSessionTitle(engine, target);
  let history: ReturnType<NonNullable<AgentEngine['getHistory']>>;
  try {
    history = engine.getHistory(target);
  } catch (err) {
    return errorText(
      `Error: read history failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  if (!history || history.length === 0) {
    const known = engine.listSessions?.().some((s) => s.id === target);
    const note =
      known === false ? `会话不存在：${target}` : `会话 ${target}（${title}）暂无可读取的对话消息`;
    const hint = requested
      ? '可用 action=sessions 查看全部会话 id。'
      : parentId
        ? `本会话为侧边对话，默认读取父会话 ${parentId}；可传 sessionId 指定其它会话。`
        : '可传 sessionId 指定其它会话（先 action=sessions 查看列表）。';
    return textResult(`${note}。${hint}`, { sessionId: target, total: 0, returned: 0 });
  }

  const includeTool = p.includeTool === true;
  const includeFolded = p.includeFolded !== false;
  const limit = readLimit(p.limit, 20, 1, 50);
  const before =
    typeof p.before === 'number' && Number.isFinite(p.before) ? Math.trunc(p.before) : null;

  const eligible: Array<{ index: number; m: (typeof history)[number] }> = [];
  for (let index = 0; index < history.length; index++) {
    const m = history[index];
    if (!m) continue;
    if (m.deletedAt) continue;
    if (m.role === 'system') continue;
    // 跳过内部注入锚定/背景消息（env-context / memory / active-rules / 侧边上下文等）；
    // 注意 role=tool 的 name 是工具名，不在该名单内，由 includeTool 控制是否包含
    if (m.name && INTERNAL_READ_SKIP_NAMES.has(m.name)) continue;
    if (m.role === 'tool' && !includeTool) continue;
    if ((m.foldedAt || m.compacted) && !includeFolded) continue;
    const content = typeof m.content === 'string' ? m.content.trim() : '';
    const toolCalls = Array.isArray(m.toolCalls) ? m.toolCalls : [];
    if (!content && toolCalls.length === 0) continue;
    eligible.push({ index, m });
  }
  const total = eligible.length;
  const prior = before === null ? eligible : eligible.filter((e) => e.index < before);
  const slice = prior.slice(-limit);
  if (slice.length === 0) {
    return textResult(
      `会话：${title}（sessionId=${target}）｜可读消息 ${total} 条，但在 ${
        before === null ? '当前范围' : `before=${before} 之前`
      }没有可返回的消息。`,
      { sessionId: target, total, returned: 0, hasMoreBefore: prior.length > 0 },
    );
  }
  const lines = slice.map(({ index, m }) => {
    const flags: string[] = [];
    if (m.foldedAt || m.compacted) flags.push('已折叠');
    if (m.role === 'tool') flags.push('工具结果');
    const flagText = flags.length > 0 ? `[${flags.join('/')}]` : '';
    const time = m.timestamp ? ` ${m.timestamp}` : '';
    let body = typeof m.content === 'string' ? m.content.trim() : '';
    if (!body && Array.isArray(m.toolCalls) && m.toolCalls.length > 0) {
      body = m.toolCalls.map((tc) => `[调用 ${tc.name}] ${tc.arguments}`).join('\n');
    }
    return `#${index} [${m.role}]${flagText}${time}\n${clipReadText(body, 4000)}`;
  });
  const hasMoreBefore = prior.length > slice.length;
  const rangeText = `${slice[0].index}..${slice[slice.length - 1].index}`;
  const moreText = hasMoreBefore
    ? `\n\n还有更早消息：可传 before=${slice[0].index} 继续读取。`
    : '';
  return textResult(
    `会话：${title}（sessionId=${target}）｜可读消息 ${total} 条｜返回 index ${rangeText}（${slice.length} 条${
      hasMoreBefore ? '，存在更早消息' : ''
    }）：\n${lines.join('\n\n')}${moreText}`,
    { sessionId: target, total, returned: slice.length, hasMoreBefore },
  );
}

/** action=search：本会话 / 父会话 / 指定会话 / 跨全部会话（含隐藏）检索 */
function runSearch(p: ContextParams, ctx: ToolContext): ToolResult {
  if (!p.query) return errorText('Error: query is required for search');
  const requestedSession = typeof p.sessionId === 'string' ? p.sessionId.trim() : '';
  const scope = p.scope === 'all' ? 'all' : p.scope === 'parent' ? 'parent' : 'current';
  const defaultTopK = readLimit(ctx.toolConfig?.defaultTopK, 10, 1, 50);
  const maxTopK = readLimit(ctx.toolConfig?.maxTopK, 50, 1, 50);
  const topK = Math.min(maxTopK, Math.max(1, p.topK ?? defaultTopK));
  const includeCompacted =
    p.includeCompacted ??
    (typeof ctx.toolConfig?.defaultIncludeCompacted === 'boolean'
      ? ctx.toolConfig.defaultIncludeCompacted
      : true);
  const agentEngine = resolveAgentEngine(ctx);

  const searchTargetSession = (
    engine: AgentEngine,
    targetSessionId: string,
    labelPrefix: string,
    metadataScope: string,
  ): ToolResult => {
    const title = resolveSessionTitle(engine, targetSessionId);
    let hits: HistorySearchResult[];
    try {
      hits = engine.searchMessages({
        query: p.query as string,
        scope: 'current',
        sessionId: targetSessionId,
        topK,
        includeCompacted,
        includeTool: p.includeTool === true,
      });
    } catch (err) {
      return errorText(`Error: search failed: ${err instanceof Error ? err.message : String(err)}`);
    }
    if (hits.length === 0) {
      return textResult(
        `未检索到与「${p.query}」相关的历史记录（${labelPrefix}：${title}，sessionId=${targetSessionId}）。`,
        { count: 0, scope: metadataScope, sessionId: targetSessionId },
      );
    }
    const lines = hits.map((h) => {
      const tag = `${title} | ${h.sessionId}#${h.index}`;
      const flags = `${h.compacted ? '｜已压缩' : ''}`;
      const time = h.timestamp ? ` ${h.timestamp}` : '';
      return `- [${tag}] ${h.role}${flags}${time}\n  ${h.snippet}`;
    });
    return textResult(
      `检索到 ${hits.length} 条相关历史（${labelPrefix}：${title}，sessionId=${targetSessionId}）：\n${lines.join('\n')}`,
      { count: hits.length, scope: metadataScope, sessionId: targetSessionId },
    );
  };

  // 显式指定 sessionId：检索任意会话（含隐藏会话），优先级高于 scope
  if (requestedSession) {
    if (!agentEngine || typeof agentEngine.searchMessages !== 'function') {
      return errorText('Error: agent history search unavailable');
    }
    return searchTargetSession(agentEngine, requestedSession, '指定会话', 'session');
  }

  if (scope === 'parent') {
    if (!agentEngine || typeof agentEngine.searchMessages !== 'function') {
      return errorText('Error: agent history search unavailable');
    }
    const parentId = resolveSideChatParentId(ctx, agentEngine);
    if (!parentId) {
      return errorText(
        'Error: 当前会话不是侧边对话，没有父会话；请改用 scope=all 或传 sessionId 指定会话',
      );
    }
    return searchTargetSession(agentEngine, parentId, '父会话', 'parent');
  }

  if (scope === 'current') {
    const engine = resolveEngine(ctx);
    if (!engine || typeof engine.searchContext !== 'function') {
      return errorText('Error: context engine does not support search');
    }
    const result = engine.searchContext(ctx.sessionId, p.query, {
      topK,
      includeTool: p.includeTool === true,
      includeFolded: p.includeCompacted !== false,
    });
    if (!result.ok) return errorText(`Error: search failed: ${result.reason ?? 'unknown'}`);
    if (result.hits.length === 0) {
      return textResult(`未检索到与「${p.query}」相关的会话历史（含已折叠原文）。`, { count: 0 });
    }
    const lines = result.hits.map((h) => {
      const flags = `${h.folded ? '｜已折叠' : ''}`;
      const time = h.timestamp ? ` ${h.timestamp}` : '';
      return `- [${h.ref}] ${h.role}${flags}${time}\n  ${h.snippet}`;
    });
    return textResult(
      `检索到 ${result.hits.length} 条会话历史（含已折叠原文；用 action=decompress 或 read 回看原文）：\n${lines.join('\n')}`,
      { count: result.hits.length, scope },
    );
  }

  // scope === 'all'：跨全部会话（含隐藏的子代理/侧边对话/IM）
  if (!agentEngine || typeof agentEngine.searchMessages !== 'function') {
    return errorText('Error: agent history search unavailable');
  }
  let hits: HistorySearchResult[];
  try {
    hits = agentEngine.searchMessages({
      query: p.query,
      scope: 'all',
      sessionId: ctx.sessionId,
      topK,
      includeCompacted,
      includeTool: p.includeTool === true,
    });
  } catch (err) {
    return errorText(`Error: search failed: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (hits.length === 0) {
    return textResult(`未检索到与「${p.query}」相关的历史记录（scope=all）。`, { count: 0, scope });
  }
  const titleCache = new Map<string, string>();
  const lines = hits.map((h) => {
    let title = titleCache.get(h.sessionId);
    if (!title) {
      title = resolveSessionTitle(agentEngine, h.sessionId);
      titleCache.set(h.sessionId, title);
    }
    const tag = `${title} | ${h.sessionId}#${h.index}`;
    const flags = `${h.compacted ? '｜已压缩' : ''}`;
    const time = h.timestamp ? ` ${h.timestamp}` : '';
    return `- [${tag}] ${h.role}${flags}${time}\n  ${h.snippet}`;
  });
  return textResult(
    `检索到 ${hits.length} 条相关历史（scope=all，跨全部会话，含隐藏会话）：\n${lines.join('\n')}`,
    { count: hits.length, scope },
  );
}

export default {
  async execute(params: unknown, ctx: ToolContext): Promise<ToolResult> {
    const p = (params ?? {}) as ContextParams;
    switch (p.action) {
      case 'compress':
        return runCompress(p, ctx);
      case 'decompress':
        return runDecompress(p, ctx);
      case 'search':
        return runSearch(p, ctx);
      case 'sessions':
        return runSessions(p, ctx);
      case 'read':
        return runRead(p, ctx);
      case 'status':
        return runStatus(ctx);
      case 'compact':
        return runCompact(p, ctx);
      default:
        return errorText(
          'Error: action must be one of compress, decompress, search, sessions, read, status, compact',
        );
    }
  },
};
