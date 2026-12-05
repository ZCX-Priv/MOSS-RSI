// src/modules/context/compressor/index.ts
// 压缩执行主流程（折叠语义）：
//   plan（planner）/ 模型指定 range → summarize（分片 + 合并）→ 收缩比检查 →
//   folded 标记（原文保留）→ 创建 ContextBlock → 插入 carrier 摘要消息 → 记录 compactions
// 与旧实现的根本区别：
//   - 不物理删除原文：session.messages 保留全部消息，仅打 foldedAt/foldedBy（视图排除、可检索/解压）
//   - 摘要请求分片：region 超过 maxSummaryInputTokens 时逐片摘要再合并，避免摘要请求自身超窗 400
//   - 旧块合并：新折叠区间若覆盖旧块，旧块作废、其 refs/摘要并入新块（一级块链，无多代分层）

import { randomUUID } from 'node:crypto';
import type { Environment, Logger } from '../../../core/types';
import type {
  CompactionConfig,
  CompactionRecord,
  ContextBlock,
  ContextMessage,
  ContextSessionLike,
} from '../types';
import type { LLMRouter } from '../../contracts';
import { estimateMessageTokens, estimateMessagesTokens, estimateTextTokens } from '../budgeter/estimator';
import { planCompaction, isProtectedMessage } from './planner';
import { summarizeRegion, SummarizeError } from './summarizer';
import {
  buildCarrierMessage,
  carrierBlockId,
  carrierInsertIndex,
  clampSummary,
  createBlock,
  findBlockById,
  foldMessages,
  removeCoveredBlocks,
} from '../blocks/store';
import { ensureMessageRefs, isRef, parseRef, resolveRefRange, sortRefs } from '../context-refs';
import { sanitizeMessages } from '../healer/pair-sanitize';

export interface CompactSessionInput {
  env: Environment;
  config: CompactionConfig;
  llm: LLMRouter;
  logger: Logger;
  /** 静态系统提示词（cache-aligned 摘要请求前缀） */
  staticSystemPrompt: string;
  /** 已解析的摘要模型请求名（providers 扁平视图的 model 字段或主模型名） */
  summaryModelId: string;
  /** 摘要模型记录名（遥测记录用：配置值） */
  summaryModelConfigured: string;
  /** 上下文窗口 token（估算器单位；自动/手动压缩的规划口径） */
  windowTokens: number;
  /** 触发方式 */
  trigger: 'auto' | 'manual' | 'model';
  /** 手动压缩附加焦点 */
  focus?: string;
  /** 模型指定的折叠范围（refs；缺省按 planner 主候选） */
  range?: { startRef: string; endRef: string };
  /** 模型自写摘要（trigger=model 时使用；缺省调用摘要模型） */
  summary?: string;
}

export interface CompactOutcome {
  /** null = 压缩未执行（区太小/摘要失败）；reason 说明原因 */
  record: CompactionRecord | null;
  /** 新创建的上下文块 */
  block?: ContextBlock;
  /** 被折叠（打标记）的消息条数 */
  foldedCount?: number;
  reason?: string;
}

/**
 * 解析摘要模型请求名。
 * @param configured config.context.compaction.summaryModel（'inherit' 或模型 id）
 * @param mainModel 本轮主模型请求名
 * @param apiModels 模型列表（id → model 映射）
 * @returns { requestModel, resolved } resolved=false 表示配置的模型不存在（回退主模型）
 */
export function resolveSummaryModel(
  configured: string,
  mainModel: string,
  apiModels: Array<{ id: string; model: string }>,
): { requestModel: string; resolved: boolean } {
  if (configured === 'inherit' || configured === '' || configured === mainModel) {
    return { requestModel: mainModel, resolved: true };
  }
  const found = apiModels.find(m => m.id === configured || m.model === configured);
  if (found) return { requestModel: found.model, resolved: true };
  return { requestModel: mainModel, resolved: false };
}

/** 活跃消息（未删、未折叠、未压缩） */
function activeMessages(session: ContextSessionLike): ContextMessage[] {
  return session.messages.filter(m => !m.deletedAt && !m.foldedAt && !m.compacted);
}

/** 模型指定范围裁剪：返回待折叠消息（含旧 carrier） */
function resolveModelRange(
  session: ContextSessionLike,
  range: { startRef: string; endRef: string },
): { messages: ContextMessage[]; refs: string[] } | null {
  const resolved = resolveRefRange(session, range.startRef, range.endRef);
  if (!resolved) return null;
  const messages: ContextMessage[] = [];
  for (let i = resolved.startIndex; i <= resolved.endIndex; i++) {
    const m = session.messages[i];
    if (m.deletedAt || m.foldedAt || m.compacted) continue;
    messages.push(m);
  }
  return { messages, refs: resolved.refs };
}

/**
 * 对会话执行一次折叠（原地修改 session：folded 标记、创建块、插入 carrier、追加历史记录）。
 * 调用方负责持久化与 WS 推送。
 */
export async function compactSession(
  session: ContextSessionLike,
  input: CompactSessionInput,
): Promise<CompactOutcome> {
  const { config, llm, logger, env, staticSystemPrompt, trigger, focus } = input;
  const startedAt = Date.now();
  ensureMessageRefs(session);

  const active = activeMessages(session);
  let region: ContextMessage[];
  let regionTokens: number;

  if (input.range) {
    const resolved = resolveModelRange(session, input.range);
    if (!resolved || resolved.messages.length === 0) {
      return { record: null, reason: 'range not found or already folded' };
    }
    region = resolved.messages.filter(m => !isProtectedMessage(m));
    if (region.length === 0) {
      return { record: null, reason: 'no compactable messages (all protected)' };
    }
    // 最后一条真实用户消息及其之后不能折叠（用户意图必须保留）
    const lastRealUser = [...session.messages]
      .reverse()
      .find(m => m.role === 'user' && !m.name && !m.deletedAt && !m.foldedAt);
    if (lastRealUser && region.some(m => m === lastRealUser)) {
      return { record: null, reason: 'range includes the last user message (protected)' };
    }
    regionTokens = estimateMessagesTokens(region);
    if (regionTokens < config.minFoldTokens) {
      return { record: null, reason: `fold economics: region ${regionTokens} < min ${config.minFoldTokens}` };
    }
    if (region.length < Math.max(2, config.minCompactMessages)) {
      return { record: null, reason: `compactable region too small (${region.length} messages)` };
    }
  } else {
    const plan = planCompaction(active, {
      recentZoneTokens: Math.min(
        config.recentZoneTokens,
        Math.max(1, Math.floor(input.windowTokens * config.tailKeepRatio)),
      ),
      minFoldTokens: config.minFoldTokens,
      minCompactMessages: config.minCompactMessages,
      recentMessages: 5,
    });
    if (!plan.ok) {
      return { record: null, reason: plan.reason };
    }
    region = active.slice(plan.startIdx, plan.endIdx + 1).filter(m => !isProtectedMessage(m));
    if (region.length === 0) {
      return { record: null, reason: 'no compactable messages (all protected)' };
    }
    regionTokens = estimateMessagesTokens(region);
  }

  const beforeTokens = estimateMessagesTokens(active);

  // 旧块合并：region 中的 carrier 消息对应旧块；其 refs 与摘要并入新块
  const priorSummaries: string[] = [];
  const mergedRefs: string[] = [];
  for (const m of region) {
    const blockId = carrierBlockId(m) ?? (m.name === 'compaction-summary' ? null : null);
    if (blockId) {
      const old = findBlockById(session, blockId);
      if (old) {
        priorSummaries.push(old.summary);
        mergedRefs.push(...old.refs);
      }
    } else if (m.name === 'compaction-summary' || m.name === 'context-block') {
      // 旧格式摘要消息（没有块记录）：把摘要文本作为合并输入，范围沿用消息自身 ref
      priorSummaries.push(m.content);
    }
  }

  // 生成/校验摘要
  let summary: string;
  if (input.summary && input.summary.trim() !== '') {
    summary = clampSummary(input.summary, config.summaryMaxTokens);
  } else {
    try {
      summary = await summarizeRegion({
        env,
        config,
        llm,
        staticSystemPrompt,
        region,
        ...(focus ? { focus } : {}),
        summaryModelId: input.summaryModelId,
        ...(priorSummaries.length > 0 ? { priorSummaries } : {}),
      });
    } catch (err) {
      const msg =
        err instanceof SummarizeError ? err.message : err instanceof Error ? err.message : String(err);
      logger.warn('context: compaction summarization failed', { sessionId: session.id, error: msg });
      return { record: null, reason: `summarization failed: ${msg}` };
    }
  }

  // 收缩比检查（DSH shrink check）：摘要必须显著小于被折叠区，否则放弃本轮
  const summaryTokens = estimateTextTokens(summary) + 8;
  if (summaryTokens > regionTokens * config.maxShrinkRatio) {
    logger.warn('context: compaction aborted (shrink check failed)', {
      sessionId: session.id,
      regionTokens,
      summaryTokens,
      maxShrinkRatio: config.maxShrinkRatio,
    });
    return {
      record: null,
      reason: `shrink check failed: summary ${summaryTokens} > region ${regionTokens} × ${config.maxShrinkRatio}`,
    };
  }

  // 合并 refs（region 内普通消息 + 旧块 refs；只保留合法且存在的）
  const refSet = new Set<string>();
  for (const m of region) {
    if (isRef(m.ref)) refSet.add(m.ref);
  }
  for (const r of mergedRefs) {
    if (isRef(r)) refSet.add(r);
  }
  const refs = sortRefs([...refSet]);
  if (refs.length === 0) {
    return { record: null, reason: 'no stable refs in region (cannot fold)' };
  }

  // 折叠阶段：原子性（失败恢复原会话）
  // messagesSnapshot 必须浅拷贝数组：splice/fold 都作用在同一数组上，
  // 直接保存引用无法回滚（旧实现用 filter 生成新数组才“看起来”有效）。
  const messagesSnapshot = [...session.messages];
  const foldedStateSnapshot = region.map(m => ({ m, foldedAt: m.foldedAt, foldedBy: m.foldedBy }));
  const compactionsBefore = session.compactions?.length ?? 0;
  const blocksSnapshot = [...(session.contextBlocks ?? [])];
  let foldedCount = 0;
  let block: ContextBlock;
  try {
    foldedCount = foldMessages(session, refs, '__pending__');
    block = createBlock(session, {
      refs,
      summary,
      sourceTokens: regionTokens,
      summaryTokens,
      trigger,
    });
    // 修正 foldedBy（createBlock 之后才知道 id）
    for (const m of session.messages) {
      if (m.foldedBy === '__pending__') m.foldedBy = block.id;
    }
    // carrier 插入位置：region 最后一条消息之后（carrier 无 ref，插入后统一分配）
    const insertAt = carrierInsertIndex(session, refs);
    const carrier = buildCarrierMessage(block);
    session.messages.splice(insertAt, 0, carrier);
    // 分配 carrier ref
    ensureMessageRefs(session);
    block.carrierRef = carrier.ref;
    // 旧块作废（refs 已并入新块；排除刚创建的新块自身）
    removeCoveredBlocks(session, refs, block.id);
    // 记忆蒸馏水位：原文保留，数组下标不变 → 无需重算
  } catch (err) {
    session.messages = messagesSnapshot;
    for (const s of foldedStateSnapshot) {
      s.m.foldedAt = s.foldedAt;
      s.m.foldedBy = s.foldedBy;
    }
    session.contextBlocks = blocksSnapshot;
    if (session.compactions) session.compactions.length = compactionsBefore;
    const msg = err instanceof Error ? err.message : String(err);
    logger.error('context: compaction fold failed; session restored', { sessionId: session.id, error: msg });
    return { record: null, reason: `fold failed: ${msg}` };
  }

  // 压缩后估算（未折叠消息 + carrier）
  const afterActive = session.messages.filter(m => !m.deletedAt && !m.foldedAt && !m.compacted);
  const afterTokens = estimateMessagesTokens(afterActive);

  // 配对自检：折叠不得切断 tool_use/tool_result
  const pairCheck = sanitizeMessages(afterActive);
  if (pairCheck.droppedOrphanTools > 0 || pairCheck.strippedToolCalls > 0) {
    logger.warn('context: compaction left unpaired tool messages', {
      sessionId: session.id,
      orphanTools: pairCheck.droppedOrphanTools,
      strippedToolCalls: pairCheck.strippedToolCalls,
    });
  }

  // 压缩后视图变化：真实 usage 锚点失效（下一轮 usage 返回后重建）
  delete session.contextUsageAnchor;

  // 记录
  const lastRef = refs[refs.length - 1];
  const lastIndex = session.messages.findIndex(m => m.ref === lastRef);
  const boundaryTimestamp = lastIndex >= 0 ? session.messages[lastIndex].timestamp : undefined;
  const record: CompactionRecord = {
    id: randomUUID(),
    at: new Date().toISOString(),
    trigger: trigger === 'model' ? 'manual' : trigger,
    beforeTokens,
    afterTokens,
    compactedCount: foldedCount,
    foldedMessageCount: foldedCount,
    summary,
    ...(boundaryTimestamp ? { boundaryTimestamp } : {}),
    summaryModel: input.summaryModelConfigured,
    durationMs: Date.now() - startedAt,
    blockId: block.id,
    refs,
  };
  if (!session.compactions) session.compactions = [];
  session.compactions.push(record);

  logger.info('context: compaction completed', {
    sessionId: session.id,
    trigger,
    blockId: block.id,
    refs: refs.length,
    foldedCount,
    beforeTokens,
    afterTokens,
    durationMs: record.durationMs,
  });

  return { record, block, foldedCount };
}

/** 估算折叠后 token（工具/预览用；不修改会话） */
export function estimateAfterFold(
  session: ContextSessionLike,
  refs: readonly string[],
  summary: string,
): number {
  const refSet = new Set(refs);
  let tokens = 0;
  for (const m of session.messages) {
    if (m.deletedAt || m.foldedAt || m.compacted) continue;
    if (isRef(m.ref) && refSet.has(m.ref)) continue;
    tokens += estimateMessageTokens(m);
  }
  return tokens + estimateTextTokens(summary) + 8;
}

/** ref 区间是否连续且都存在 */
export function isContiguousRefRange(session: ContextSessionLike, refs: readonly string[]): boolean {
  if (refs.length < 2) return true;
  const nums = refs.map(r => parseRef(r)).filter((n): n is number => n !== null).sort((a, b) => a - b);
  if (nums.length !== refs.length) return false;
  for (let i = 1; i < nums.length; i++) {
    if (nums[i] !== nums[i - 1] + 1) return false;
  }
  return true;
}
