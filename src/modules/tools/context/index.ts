// src/modules/tools/context/index.ts
// context 工具 execute 逻辑：统一上下文工具，按 action 分派。
//   compress   —— 模型主动折叠指定 ref 区间（模型自写摘要；可检索/可解压）
//   decompress —— 取回某个上下文块覆盖的原文（默认写临时文件）
//   search     —— 历史检索（含已折叠原文；BM25；本会话 / 跨会话）
//   status     —— 上下文用量、块列表、可折叠候选区间
//   compact    —— 引擎自动压缩（旧行为；运行中可用）
// 元数据见同目录 tool.json。

import type { ToolContext, ToolResult } from '../types';
import { ServiceNames } from '../../../core/types';
import type { AgentEngine, ContextEngine, HistorySearchResult } from '../../contracts';
import { parseRefRange } from '../../context/context-refs';

interface ContextParams {
  action?: string;
  // --- compress ---
  range?: string;
  startRef?: string;
  endRef?: string;
  summary?: string;
  // --- decompress ---
  blockId?: string;
  ref?: string;
  inline?: boolean;
  // --- search ---
  query?: string;
  scope?: string;
  includeCompacted?: boolean;
  includeTool?: boolean;
  topK?: number;
  // --- compact ---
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
    return errorText(`Error: compaction failed: ${err instanceof Error ? err.message : String(err)}`);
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
    return errorText('Error: summary is required for action=compress（请亲自写保留关键事实的简报）');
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
    return errorText(`Error: decompress failed: ${err instanceof Error ? err.message : String(err)}`);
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
          .map(b => `- ${b.id}（${b.refs[0] ?? ''}${b.refs.length > 1 ? `-${b.refs[b.refs.length - 1]}` : ''}）：约 ${b.summaryTokens} tokens，覆盖 ${b.refs.length} 条`)
          .join('\n')
      : '- （暂无）';
  const candidates =
    status.candidates.length > 0
      ? status.candidates
          .map(c => `- ${c.startRef ?? '?'}-${c.endRef ?? '?'}：约 ${c.tokens} tokens，${c.count} 条`)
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

/** action=search：本会话（含 folded）/ 跨会话检索 */
function runSearch(p: ContextParams, ctx: ToolContext): ToolResult {
  if (!p.query) return errorText('Error: query is required for search');
  const scope = p.scope === 'all' ? 'all' : 'current';
  const defaultTopK = readLimit(ctx.toolConfig?.defaultTopK, 10, 1, 50);
  const maxTopK = readLimit(ctx.toolConfig?.maxTopK, 50, 1, 50);
  const topK = Math.min(maxTopK, Math.max(1, p.topK ?? defaultTopK));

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
    const lines = result.hits.map(h => {
      const flags = `${h.folded ? '｜已折叠' : ''}`;
      const time = h.timestamp ? ` ${h.timestamp}` : '';
      return `- [${h.ref}] ${h.role}${flags}${time}\n  ${h.snippet}`;
    });
    return textResult(
      `检索到 ${result.hits.length} 条会话历史（含已折叠原文；用 action=decompress 或 read 回看原文）：\n${lines.join('\n')}`,
      { count: result.hits.length, scope },
    );
  }

  // 跨会话：沿用 agent 引擎的全量检索
  const engine = ctx.services.tryResolve<AgentEngine>(ServiceNames.AGENT_ENGINE);
  if (!engine || typeof engine.searchMessages !== 'function') {
    return errorText('Error: agent history search unavailable');
  }
  const includeCompacted =
    p.includeCompacted ??
    (typeof ctx.toolConfig?.defaultIncludeCompacted === 'boolean'
      ? ctx.toolConfig.defaultIncludeCompacted
      : true);
  let hits: HistorySearchResult[];
  try {
    hits = engine.searchMessages({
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
  const lines = hits.map(h => {
    const tag = `${h.sessionId}#${h.index}`;
    const flags = `${h.compacted ? '｜已压缩' : ''}`;
    const time = h.timestamp ? ` ${h.timestamp}` : '';
    return `- [${tag}] ${h.role}${flags}${time}\n  ${h.snippet}`;
  });
  return textResult(
    `检索到 ${hits.length} 条相关历史（scope=all，跨会话）：\n${lines.join('\n')}`,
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
      case 'status':
        return runStatus(ctx);
      case 'compact':
        return runCompact(p, ctx);
      default:
        return errorText('Error: action must be one of compress, decompress, search, status, compact');
    }
  },
};
