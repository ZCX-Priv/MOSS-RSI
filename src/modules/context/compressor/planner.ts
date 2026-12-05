// src/modules/context/compressor/planner.ts
// 压缩规划（增量折叠，模型主导 + 引擎兜底共用）：
// - 最近工作区逐字保留：最近 N 条 + 最近 recentZoneTokens（消费型工具结果不保护）
// - 最后一条真实用户消息恒保护；env/skill/rules/memory 锚定恒保护
// - 候选区按「连续可折叠段」输出（供 nudge 展示 / 自动压缩选择最老段）
// - 经济学检查：区 token ≥ minFoldTokens、消息数 ≥ minCompactMessages
// 旧实现按「窗口 × tailKeepRatio」盲留尾部（估算单位），会把超大工具结果留在视图内，
// 是压缩后仍超窗 400 的直接成因；现改为 token 级最近区 + 工具结果消费后即可压缩。

import type { ContextMessage, ContextSessionLike } from '../types';
import { estimateMessageTokens, estimateMessagesTokens } from '../budgeter/estimator';
import { ENV_CONTEXT_MSG_NAME } from '../compiler/env-context';
import { ACTIVE_RULES_MSG_NAME, MEMORY_L1_MSG_NAME } from '../compiler/view-builder';
import { isCarrierMessage } from '../blocks/store';
import { isRef } from '../context-refs';

/** 尾部保底最少消息数（即使超预算也保留最近 2 条，避免空尾部） */
const MIN_RECENT_KEEP = 2;
/** 默认最近工作区消息条数（软保护） */
const DEFAULT_RECENT_MESSAGES = 5;
/** 可压缩区最少消息数（低于此值跳过压缩；可被配置覆盖） */
export const MIN_COMPACT_MESSAGES = 4;

/** 可折叠候选段 */
export interface CompactionCandidate {
  startIdx: number;
  endIdx: number;
  startRef?: string;
  endRef?: string;
  tokens: number;
  count: number;
}

export interface CompactionPlan {
  /** 主候选区起始索引（含；基于传入的活跃消息数组） */
  startIdx: number;
  /** 主候选区结束索引（含） */
  endIdx: number;
  startRef?: string;
  endRef?: string;
  /** 主候选区估算 token */
  regionTokens: number;
  /** 主候选区消息数 */
  regionCount: number;
  /** 全部候选段（最老在前；供 nudge 展示，最多 3 段） */
  candidates: CompactionCandidate[];
  /** 规划是否有效 */
  ok: boolean;
  /** 无效原因 */
  reason?: string;
}

export interface PlanCompactionOptions {
  /** 最近工作区逐字保留 token */
  recentZoneTokens: number;
  /** 可压缩区最小 token（经济学检查） */
  minFoldTokens: number;
  /** 可压缩区最少消息数 */
  minCompactMessages?: number;
  /** 最近工作区最少消息数（默认 5） */
  recentMessages?: number;
}

/** 是否触发压缩：used ≥ usableInput × ratio（可用输入预算，不是窗口） */
export function shouldCompact(usedTokens: number, usableInputTokens: number, ratio: number): boolean {
  if (usableInputTokens <= 0) return false;
  return usedTokens >= Math.floor(usableInputTokens * ratio);
}

/** 锚定消息（恒保护，不进入折叠区） */
export function isAnchorMessage(m: ContextMessage): boolean {
  return (
    m.name === ENV_CONTEXT_MSG_NAME ||
    m.name === 'skill-inject' ||
    m.name === ACTIVE_RULES_MSG_NAME ||
    m.name === MEMORY_L1_MSG_NAME
  );
}

/** 是否消费型工具结果（read/bash/search 等；被模型消费后可优先压缩） */
const CONSUMABLE_TOOL_NAMES = new Set(['read', 'bash', 'terminal', 'run_code', 'grep', 'glob', 'web', 'search', 'context']);

function isConsumableToolResult(m: ContextMessage): boolean {
  if (m.role !== 'tool') return false;
  const name = (m.name ?? '').toLowerCase();
  return CONSUMABLE_TOOL_NAMES.has(name) || name.startsWith('mcp__') || name.startsWith('mcp_');
}

/** 最后一条真实用户消息下标（role=user 且无 name；-1 = 无） */
function lastRealUserIndex(msgs: readonly ContextMessage[]): number {
  for (let i = msgs.length - 1; i >= 0; i--) {
    const m = msgs[i];
    if (m.role === 'user' && !m.name && !m.deletedAt) return i;
  }
  return -1;
}

/**
 * 规划压缩边界。
 * @param activeMsgs 活跃消息（调用方已过滤 deletedAt/folded/compacted；含锚定消息）
 */
export function planCompaction(
  activeMsgs: readonly ContextMessage[],
  opts: PlanCompactionOptions,
): CompactionPlan {
  const minMsgs = Math.max(2, opts.minCompactMessages ?? MIN_COMPACT_MESSAGES);
  const recentMessages = Math.max(MIN_RECENT_KEEP, opts.recentMessages ?? DEFAULT_RECENT_MESSAGES);
  const recentZoneTokens = Math.max(1, opts.recentZoneTokens);

  const invalid = (reason: string): CompactionPlan => ({
    startIdx: 0,
    endIdx: -1,
    regionTokens: 0,
    regionCount: 0,
    candidates: [],
    ok: false,
    reason,
  });

  // head：env-context 之后才可压缩（env-context 恒为第 0 条活跃消息）
  let head = 0;
  if (activeMsgs.length > 0 && activeMsgs[0].name === ENV_CONTEXT_MSG_NAME) {
    head = 1;
  }
  if (activeMsgs.length - head < minMsgs) {
    return invalid('too few compactable messages');
  }

  // 最近工作区起点：从末尾向前累积 token；消费型工具结果不占用保护预算
  const lastUser = lastRealUserIndex(activeMsgs);
  let tailStart = activeMsgs.length;
  let acc = 0;
  for (let i = activeMsgs.length - 1; i > head; i--) {
    const m = activeMsgs[i];
    const keptCount = activeMsgs.length - i;
    // 最后一条真实用户消息及其之后的消息恒保留（不能把用户指令压掉）
    if (lastUser >= 0 && i === lastUser) {
      tailStart = i;
      break;
    }
    if (keptCount > recentMessages && acc >= recentZoneTokens && !isConsumableToolResult(m)) break;
    if (!isConsumableToolResult(m)) acc += estimateMessageTokens(m);
    tailStart = i;
  }

  // 边界对齐：保留区开头不能是孤立 tool（回退把它的 assistant 一并保留）
  while (tailStart > head && tailStart < activeMsgs.length && activeMsgs[tailStart].role === 'tool') {
    tailStart--;
  }
  if (tailStart <= head) {
    return invalid('tail retention covers all messages');
  }

  // 可折叠区 = [head, tailStart-1]，排除锚定消息后按连续段切分
  const candidates: CompactionCandidate[] = [];
  let segStart = -1;
  const flush = (endIdx: number): void => {
    if (segStart < 0) return;
    const seg = activeMsgs.slice(segStart, endIdx + 1);
    const count = seg.length;
    if (count < minMsgs) {
      segStart = -1;
      return;
    }
    const tokens = estimateMessagesTokens(seg);
    if (tokens < opts.minFoldTokens) {
      segStart = -1;
      return;
    }
    const startRef = seg.find(m => isRef(m.ref))?.ref;
    const endRef = [...seg].reverse().find(m => isRef(m.ref))?.ref;
    candidates.push({
      startIdx: segStart,
      endIdx,
      ...(startRef ? { startRef } : {}),
      ...(endRef ? { endRef } : {}),
      tokens,
      count,
    });
    segStart = -1;
  };
  for (let i = head; i < tailStart; i++) {
    if (isAnchorMessage(activeMsgs[i])) {
      flush(i - 1);
      continue;
    }
    if (segStart < 0) segStart = i;
  }
  flush(tailStart - 1);

  if (candidates.length === 0) {
    return invalid('no compactable candidate region');
  }

  // 主候选：最老的一段；其余候选最多保留 3 段给 nudge 展示
  const primary = candidates[0];
  return {
    startIdx: primary.startIdx,
    endIdx: primary.endIdx,
    ...(primary.startRef ? { startRef: primary.startRef } : {}),
    ...(primary.endRef ? { endRef: primary.endRef } : {}),
    regionTokens: primary.tokens,
    regionCount: primary.count,
    candidates: candidates.slice(0, 3),
    ok: true,
  };
}

/** 判断消息是否为压缩保护区（锚定消息：env-context / skill-inject / rules / memory） */
export function isProtectedMessage(m: ContextMessage): boolean {
  return isAnchorMessage(m);
}

/** 判断是否为摘要载体（新 context-block / 旧 compaction-summary；多轮压缩时合并） */
export function isCompactionSummaryMessage(m: ContextMessage): boolean {
  return isCarrierMessage(m);
}

/** 计算「最近工作区」实际 token（遥测用；不含锚定） */
export function recentZoneTokensUsed(
  session: ContextSessionLike,
  recentZoneTokens: number,
): number {
  let acc = 0;
  for (let i = session.messages.length - 1; i >= 0; i--) {
    const m = session.messages[i];
    if (m.deletedAt || m.foldedAt) continue;
    if (isAnchorMessage(m)) continue;
    acc += estimateMessageTokens(m);
    if (acc >= recentZoneTokens) break;
  }
  return acc;
}
