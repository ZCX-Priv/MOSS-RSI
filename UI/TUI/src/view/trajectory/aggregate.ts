// UI/TUI/src/view/trajectory/aggregate.ts
/**
 * 轨迹聚合——热点视图的数据以及会话总计。
 *
 * 账本回答“发生了什么，按顺序”。本模块回答长会话引出的另一个
 * 问题：**时间花在了哪里**。按时间顺序是回答该问题最差的顺序，因此这里
 * 一切都经过分组和排序：每个工具的成本、每个模型阶段的成本
 * （解码 vs. 等待首 token vs. 重试退避）、每轮的成本。
 *
 * 三个细节使数字可信，而不仅仅是看似合理：
 *
 * - **仅自身持续时间。** 一轮的成本是其自身区间，绝不是其子项之和——
 *   同时求和会把其中的每个工具重复计算。
 * - **不伪造跨度。** 未产生流输出的步骤（0.1.5 前没有
 *   `assistant/chunk`，此后没有内嵌的结算流——请求失败，或日志早于 chunk
 *   捕获）不贡献 TTFT 和解码样本，而不是贡献一个会拉低平均值的零。
 * - **突发展开。** 一个折叠运行在账本中是一行，但代表 N 次调用；此处的
 *   计数和总计基于调用，因此 `count` 与实际运行的内容一致。
 */

import type { StepTiming, TrajBuild } from './projection';
import type {
  HotspotRow,
  HotspotSort,
  TrajAggregate,
  TrajNode,
  TrajTokens,
  TrajTotals,
} from './types';

/** 零 token 记账，用作 reduce 种子。 */
const NO_TOKENS: TrajTokens = { input: 0, output: 0, think: 0, cacheRead: 0, cacheWrite: 0 };

/**
 * 按账本顺序访问每个逻辑调用，展开 burst 行。
 *
 * @param nodes - 折叠后的账本。
 * @param visit - 接收每个调用节点，以及它显示在其下的行的账本索引
 *   （折叠成员则为其 burst 行的索引）。
 */
export function forEachCall(
  nodes: readonly TrajNode[],
  visit: (node: TrajNode, ledgerIndex: number) => void,
): void {
  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]!;
    if (node.burst !== undefined) {
      for (const member of node.burst.members) visit(member, index);
      continue;
    }
    if (node.kind === 'tool' || node.kind === 'subtool') visit(node, index);
  }
}

/** 成为一个 {@link HotspotRow} 之前的累积组。 */
interface Bucket {
  totalMs: number;
  count: number;
  tokens: number;
  firstIndex: number;
  error?: boolean;
}

/** 获取或创建桶，并记住命中它的首个账本索引。 */
function bucket(map: Map<string, Bucket>, key: string, ledgerIndex: number): Bucket {
  let slot = map.get(key);
  if (slot === undefined) {
    slot = { totalMs: 0, count: 0, tokens: 0, firstIndex: ledgerIndex };
    map.set(key, slot);
  }
  return slot;
}

/** 实体化并对桶进行排序。 */
function rank(map: Map<string, Bucket>, sort: HotspotSort): HotspotRow[] {
  const rows: HotspotRow[] = [];
  for (const [label, slot] of map) {
    rows.push({
      label,
      totalMs: slot.totalMs,
      count: slot.count,
      tokens: slot.tokens,
      error: slot.error,
      firstIndex: slot.firstIndex,
    });
  }
  return sortRows(rows, sort);
}

/**
 * 按当前排序键对热点行排序。
 *
 * 平局按 label 决出，使顺序成为全序——不稳定的顺序会让
 * 行在会话流式传输时在帧之间跳动。
 */
export function sortRows(rows: readonly HotspotRow[], sort: HotspotSort): HotspotRow[] {
  const key = (row: HotspotRow): number =>
    sort === 'count' ? row.count : sort === 'tokens' ? row.tokens : row.totalMs;
  return [...rows].sort((a, b) => key(b) - key(a) || a.label.localeCompare(b.label));
}

/**
 * 从投影推导热点分组与会话总计。
 *
 * @param build - 当前投影。
 * @param sort - 工具与回合分组的排序键。
 * @returns 排序后的分组，加上场景标题和状态徽标所读取的
 *   计数器。纯函数：此处不会变更 build。
 */
export function aggregate(build: TrajBuild, sort: HotspotSort = 'duration'): TrajAggregate {
  const { nodes, timing, counts } = build;

  const tools = new Map<string, Bucket>();
  const turns = new Map<string, Bucket>();

  let calls = 0;
  let toolMs = 0;
  let retryMs = 0;
  let steps = 0;
  let turnCount = 0;
  let tokens = NO_TOKENS;

  forEachCall(nodes, (node, ledgerIndex) => {
    calls += 1;
    const slot = bucket(tools, node.label, ledgerIndex);
    slot.count += 1;
    slot.totalMs += node.durationMs ?? 0;
    toolMs += node.durationMs ?? 0;
    if (node.status === 'error') slot.error = true;
  });

  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]!;
    switch (node.kind) {
      case 'turn': {
        turnCount += 1;
        const slot = bucket(turns, node.label, index);
        slot.count += 1;
        slot.totalMs += node.durationMs ?? 0;
        if (node.status === 'error') slot.error = true;
        break;
      }
      case 'step':
        steps += 1;
        break;
      case 'retry':
        retryMs += node.durationMs ?? 0;
        break;
      default:
        break;
    }
    if (node.tokens !== undefined) {
      tokens = {
        input: tokens.input + node.tokens.input,
        output: tokens.output + node.tokens.output,
        think: tokens.think + node.tokens.think,
        cacheRead: tokens.cacheRead + node.tokens.cacheRead,
        cacheWrite: tokens.cacheWrite + node.tokens.cacheWrite,
      };
    }
  }

  // 将每一步的 token 成本归因到其回合，以便回合排名可以
  // 同时按 token 数和挂钟时间排序。
  for (const node of nodes) {
    if (node.tokens === undefined) continue;
    const slot = turns.get(`turn ${node.turn}`);
    if (slot !== undefined) {
      slot.tokens += node.tokens.input + node.tokens.output + node.tokens.think;
    }
  }

  const { decodeMs, ttftMs, ttftSamples } = modelTiming(timing);

  const model: HotspotRow[] = [];
  if (decodeMs > 0)
    model.push({
      label: 'decode',
      totalMs: decodeMs,
      count: ttftSamples,
      tokens: tokens.output,
      firstIndex: 0,
    });
  if (ttftSamples > 0)
    model.push({ label: 'ttft', totalMs: ttftMs, count: ttftSamples, tokens: 0, firstIndex: 0 });
  if (retryMs > 0 || counts.retries > 0) {
    const firstRetry = nodes.findIndex((node) => node.kind === 'retry');
    model.push({
      label: 'retry',
      totalMs: retryMs,
      count: counts.retries,
      tokens: 0,
      error: true,
      firstIndex: Math.max(0, firstRetry),
    });
  }

  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  const spanMs =
    first === undefined || last === undefined ? 0 : Math.max(0, lastTime(last) - first.time);

  const totals: TrajTotals = {
    turns: turnCount,
    steps,
    rows: nodes.length,
    calls,
    // 失败和重试次数来自折叠自身的 O(1) 计数器，而不是
    // 而不是在此重新计算：状态行芯片在每次……时读取它们
    // 聊天帧，同一会话的两份独立统计会
    // 最终会产生分歧 —— 而这正是它们所做的。
    errors: counts.errors,
    retries: counts.retries,
    spanMs,
    toolMs,
    decodeMs,
    ttftMs,
    ttftSamples,
    retryMs,
    tokens,
  };

  return {
    tools: rank(tools, sort),
    model: sortRows(model, sort),
    turns: rank(turns, sort),
    totals,
  };
}

/** 节点覆盖的最晚时刻——其关闭时刻，未关闭时为其开始时刻。 */
function lastTime(node: TrajNode): number {
  return node.time + (node.durationMs ?? 0);
}

/**
 * 汇总各步骤的解码耗时与首 token 时间。
 *
 * 只有实际流式输出的步骤才会参与计算：存在 `firstChunk`
 * 意味着模型产生了输出，因此 `firstChunk - startTime` 是真实的 TTFT，
 * `lastChunk - firstChunk` 是真实的解码跨度。没有分块的步骤
 * 会被完全跳过，而不是按零计算。
 */
function modelTiming(timing: ReadonlyMap<string, StepTiming>): {
  decodeMs: number;
  ttftMs: number;
  ttftSamples: number;
} {
  let decodeMs = 0;
  let ttftMs = 0;
  let ttftSamples = 0;
  for (const slot of timing.values()) {
    if (slot.firstChunk === undefined) continue;
    ttftMs += Math.max(0, slot.firstChunk - slot.startTime);
    ttftSamples += 1;
    if (slot.lastChunk !== undefined) decodeMs += Math.max(0, slot.lastChunk - slot.firstChunk);
  }
  return { decodeMs, ttftMs, ttftSamples };
}
