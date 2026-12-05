// src/modules/context/blocks/store.ts
// 上下文块（ContextBlock）存储与折叠标记：
// - 折叠 = 给原文消息写 foldedAt/foldedBy（不删除；视图排除，search/decompress 可读）
// - 块 = 一次折叠的摘要 + 覆盖 refs；旧块可被新折叠合并（一级块链，不做多代分层）
// - carrier 消息 = 发送视图中的摘要载体（role=user, name=context-block，锚定恒保留）

import type { ContextBlock, ContextMessage, ContextSessionLike } from '../types';
import { estimateTextTokens } from '../budgeter/estimator';
import { formatRef, parseRef, isRef } from '../context-refs';

/** carrier 消息 name 标识（view-builder 锚定；前端压缩卡片定位） */
export const CONTEXT_BLOCK_MSG_NAME = 'context-block';
/** 旧摘要消息 name（兼容历史；与 context-block 同语义） */
export const LEGACY_SUMMARY_MSG_NAME = 'compaction-summary';

/** 块标签包裹 */
const BLOCK_TAG_OPEN = '<context-block';
const BLOCK_TAG_CLOSE = '</context-block>';

export interface CreateBlockInput {
  refs: string[];
  summary: string;
  sourceTokens: number;
  trigger: 'model' | 'auto' | 'manual';
  summaryTokens?: number;
}

/** 分配块 id（b1、b2…；取现有最大序号 + 1，避免数组长度回退导致复用） */
export function nextBlockId(session: ContextSessionLike): string {
  let max = 0;
  for (const b of session.contextBlocks ?? []) {
    const m = /^b(\d+)$/.exec(b.id);
    if (m) {
      const n = Number.parseInt(m[1], 10);
      if (Number.isFinite(n) && n > max) max = n;
    }
  }
  return `b${max + 1}`;
}

/** 创建块并写入 session.contextBlocks（不插入 carrier、不打折叠标记） */
export function createBlock(session: ContextSessionLike, input: CreateBlockInput): ContextBlock {
  const block: ContextBlock = {
    id: nextBlockId(session),
    refs: [...input.refs],
    summary: input.summary,
    summaryTokens: input.summaryTokens ?? estimateTextTokens(input.summary) + 8,
    sourceTokens: input.sourceTokens,
    trigger: input.trigger,
    createdAt: new Date().toISOString(),
  };
  if (!session.contextBlocks) session.contextBlocks = [];
  session.contextBlocks.push(block);
  return block;
}

/** 给 ref 覆盖的消息打折叠标记（原文保留） */
export function foldMessages(
  session: ContextSessionLike,
  refs: readonly string[],
  blockId: string,
  at: string = new Date().toISOString(),
): number {
  const refSet = new Set(refs);
  let folded = 0;
  for (const m of session.messages) {
    if (!isRef(m.ref) || !refSet.has(m.ref)) continue;
    if (m.foldedAt) continue;
    m.foldedAt = at;
    m.foldedBy = blockId;
    folded++;
  }
  return folded;
}

/** 查找包含指定 ref 的块 */
export function findBlockByRef(
  session: ContextSessionLike,
  ref: string,
): ContextBlock | undefined {
  const n = parseRef(ref);
  if (n === null) return undefined;
  return (session.contextBlocks ?? []).find(b => b.refs.includes(ref));
}

/** 按 id 查找块 */
export function findBlockById(
  session: ContextSessionLike,
  blockId: string,
): ContextBlock | undefined {
  return (session.contextBlocks ?? []).find(b => b.id === blockId);
}

/** 块覆盖的 ref 文本范围（m00012-m00040；单条 m00012） */
export function blockRefsRange(block: ContextBlock): string {
  if (block.refs.length === 0) return '';
  const sorted = [...block.refs].sort((a, b) => (parseRef(a) ?? 0) - (parseRef(b) ?? 0));
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  return first === last ? first : `${first}-${last}`;
}

/**
 * 合并被新折叠区间覆盖的旧块：
 * - 新折叠区间内若含旧块的任一 ref，则旧块整体作废（摘要作为输入由调用方合并）；
 * - excludeBlockId 用于排除刚创建的新块自身（其 refs 与区间有交集）；
 * - 返回被移除的旧块（调用方把它们的摘要拼进新摘要请求）。
 */
export function removeCoveredBlocks(
  session: ContextSessionLike,
  refs: readonly string[],
  excludeBlockId?: string,
): ContextBlock[] {
  if (!session.contextBlocks || session.contextBlocks.length === 0) return [];
  const refSet = new Set(refs);
  const removed: ContextBlock[] = [];
  session.contextBlocks = session.contextBlocks.filter(b => {
    if (excludeBlockId && b.id === excludeBlockId) return true;
    if (b.refs.some(r => refSet.has(r))) {
      removed.push(b);
      return false;
    }
    return true;
  });
  return removed;
}

/**
 * 构造 carrier 摘要消息（发送视图中的摘要载体）。
 * 内容含块 id/refs 与「原文可检索/解压」提示，模型据此知道如何回查。
 */
export function buildCarrierMessage(block: ContextBlock): ContextMessage {
  const range = blockRefsRange(block);
  const content =
    `${BLOCK_TAG_OPEN} id="${block.id}" refs="${range}">\n` +
    `${block.summary.trim()}\n` +
    `${BLOCK_TAG_CLOSE}\n` +
    `[该块覆盖的原始消息仍保存在会话中（${range}）。需要精确细节时：context 工具 action=search 检索，action=decompress 取回原文。]`;
  return {
    role: 'user',
    name: CONTEXT_BLOCK_MSG_NAME,
    content,
    timestamp: block.createdAt,
  };
}

/** 是否为 carrier（新 context-block / 旧 compaction-summary） */
export function isCarrierMessage(m: ContextMessage): boolean {
  return m.name === CONTEXT_BLOCK_MSG_NAME || m.name === LEGACY_SUMMARY_MSG_NAME;
}

/** 从 carrier 内容解析块 id（旧 compaction-summary 可能无 id） */
export function carrierBlockId(m: ContextMessage): string | null {
  const match = /<context-block\s+id="(b\d+)"/.exec(m.content);
  return match ? match[1] : null;
}

/** 块摘要 token 上限内截断（防止模型自写超长摘要） */
export function clampSummary(summary: string, maxTokens: number): string {
  const text = summary.trim();
  if (estimateTextTokens(text) <= maxTokens) return text;
  // 按字符比例估算截断点（CJK 保守 0.6 token/char）
  const ratio = maxTokens / Math.max(1, estimateTextTokens(text));
  const keep = Math.max(200, Math.floor(text.length * ratio) - 16);
  return `${text.slice(0, keep)}\n\n…（摘要超长已截断）`;
}

/** 新建 carrier 并返回插入下标（调用方负责插入 session.messages） */
export function carrierInsertIndex(session: ContextSessionLike, refs: readonly string[]): number {
  // 插入位置 = 折叠区间最后一条 ref 对应的消息之后
  const sorted = [...refs].sort((a, b) => (parseRef(a) ?? 0) - (parseRef(b) ?? 0));
  const lastRef = sorted[sorted.length - 1];
  if (!isRef(lastRef)) return session.messages.length;
  const idx = session.messages.findIndex(m => m.ref === lastRef);
  return idx < 0 ? session.messages.length : idx + 1;
}

/** 块 ID 的 ref 文本（用于日志/工具返回） */
export function blockRangeLabel(block: ContextBlock): string {
  const range = blockRefsRange(block);
  return range === '' ? block.id : `${block.id}(${range})`;
}

/** 摘要标签（压缩提示词合并旧摘要时识别） */
export function isCarrierContent(content: string): boolean {
  return content.includes(BLOCK_TAG_OPEN) || content.includes('<compaction-summary>');
}

/** 兼容导出：旧摘要标签 */
export const LEGACY_SUMMARY_TAG_OPEN = '<compaction-summary>';

/** 生成 ref 列表文本（日志） */
export function refsLabel(refs: readonly string[]): string {
  if (refs.length === 0) return '';
  const sorted = [...refs].sort((a, b) => (parseRef(a) ?? 0) - (parseRef(b) ?? 0));
  return sorted[0] === sorted[sorted.length - 1] ? sorted[0] : `${sorted[0]}-${sorted[sorted.length - 1]}`;
}

/** 确保块引用的 ref 都存在（防止脏数据） */
export function sanitizeBlockRefs(refs: readonly string[]): string[] {
  return refs.filter(isRef).map(r => formatRef(parseRef(r) ?? 0));
}
