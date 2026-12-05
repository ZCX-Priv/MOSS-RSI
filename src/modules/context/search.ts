// src/modules/context/search.ts
// 会话内上下文检索（BM25）：检索包括已折叠原文在内的全部消息，返回稳定 ref。
// 与 memory/retriever、agent/history-search 同口径（零依赖自实现 + CJK bigram 分词）。

import type { ContextMessage, ContextSessionLike } from './types';
import { tokenize } from '../memory/tokenizer';

/** 检索文档（会话内一条消息） */
export interface ContextSearchDoc {
  ref: string;
  role: ContextMessage['role'];
  text: string;
  folded: boolean;
  timestamp?: string;
}

/** 检索命中 */
export interface ContextSearchHit {
  ref: string;
  role: ContextMessage['role'];
  snippet: string;
  score: number;
  folded: boolean;
  timestamp?: string;
}

/** BM25 参数（与 memory/retriever 一致） */
const K1 = 1.2;
const B = 0.75;
/** 命中片段最大字符数 */
const SNIPPET_MAX = 240;

/** 构造命中片段：以首个命中 token 为中心截取，尽量保留上下文 */
function buildSnippet(text: string, hitTokens: readonly string[]): string {
  if (text.length <= SNIPPET_MAX) return text;
  const lower = text.toLowerCase();
  let at = -1;
  for (const tk of hitTokens) {
    const idx = lower.indexOf(tk.toLowerCase());
    if (idx >= 0 && (at === -1 || idx < at)) at = idx;
  }
  if (at === -1) return `${text.slice(0, SNIPPET_MAX)}…`;
  const half = Math.floor(SNIPPET_MAX / 2);
  const start = Math.max(0, at - half);
  const end = Math.min(text.length, start + SNIPPET_MAX);
  return `${start > 0 ? '…' : ''}${text.slice(start, end)}${end < text.length ? '…' : ''}`;
}

/** 从会话收集可检索文档（跳过软删除/系统消息） */
export function collectSearchDocs(
  session: ContextSessionLike,
  opts: { includeTool?: boolean; includeFolded?: boolean } = {},
): ContextSearchDoc[] {
  const includeTool = opts.includeTool === true;
  const includeFolded = opts.includeFolded !== false;
  const docs: ContextSearchDoc[] = [];
  for (const m of session.messages) {
    if (m.deletedAt) continue;
    if (m.role === 'system') continue;
    if (m.role === 'tool' && !includeTool) continue;
    if (!m.content) continue;
    const folded = Boolean(m.foldedAt || m.compacted);
    if (folded && !includeFolded) continue;
    if (!m.ref) continue;
    docs.push({
      ref: m.ref,
      role: m.role,
      text: m.content,
      folded,
      ...(m.timestamp ? { timestamp: m.timestamp } : {}),
    });
  }
  return docs;
}

/**
 * BM25 检索：对会话消息打分并返回 topK 命中（按得分降序）。
 * @param query 查询文本
 */
export function searchContextMessages(
  session: ContextSessionLike,
  query: string,
  opts: { topK?: number; includeTool?: boolean; includeFolded?: boolean } = {},
): ContextSearchHit[] {
  const topK = Math.max(1, Math.min(50, opts.topK ?? 10));
  const queryTokens = tokenize(query);
  if (queryTokens.length === 0) return [];
  const docs = collectSearchDocs(session, opts);
  if (docs.length === 0) return [];

  const tokenized = docs.map(d => ({ doc: d, tokens: tokenize(d.text) }));
  const df = new Map<string, number>();
  let totalLen = 0;
  for (const t of tokenized) {
    totalLen += t.tokens.length;
    const seen = new Set(t.tokens);
    for (const tk of seen) df.set(tk, (df.get(tk) ?? 0) + 1);
  }
  const avgLen = tokenized.length > 0 ? totalLen / tokenized.length : 0;
  const N = tokenized.length;

  const scored: Array<{ doc: ContextSearchDoc; score: number; hits: string[] }> = [];
  for (const { doc, tokens } of tokenized) {
    const tf = new Map<string, number>();
    for (const tk of tokens) tf.set(tk, (tf.get(tk) ?? 0) + 1);
    let bm25 = 0;
    const hits: string[] = [];
    for (const qt of queryTokens) {
      const f = tf.get(qt);
      if (!f) continue;
      hits.push(qt);
      const n = df.get(qt) ?? 0;
      const idf = Math.log(1 + (N - n + 0.5) / (n + 0.5));
      const norm = (f * (K1 + 1)) / (f + K1 * (1 - B + B * (tokens.length / (avgLen || 1))));
      bm25 += idf * norm;
    }
    if (bm25 > 0) scored.push({ doc, score: bm25, hits });
  }

  return scored
    .sort((a, b) => b.score - a.score)
    .slice(0, topK)
    .map(s => ({
      ref: s.doc.ref,
      role: s.doc.role,
      snippet: buildSnippet(s.doc.text, s.hits),
      score: s.score,
      folded: s.doc.folded,
      ...(s.doc.timestamp ? { timestamp: s.doc.timestamp } : {}),
    }));
}
