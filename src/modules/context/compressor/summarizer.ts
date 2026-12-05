// src/modules/context/compressor/summarizer.ts
// 摘要生成（分片 + 合并）：
// - 摘要请求 messages = [静态 system 前缀, ...被压缩区消息, 压缩指令]
//   ——复用主对话的 system 前缀，摘要请求本身命中前缀缓存
// - region 超过 maxSummaryInputTokens 时按消息边界分片逐片摘要，再合并（避免摘要请求自身超窗 400）
// - 单条超大消息在「摘要请求内」做头尾截断（不修改会话原文）
// - 指令从 agent/prompt/compact/compaction.md 加载（{{FOCUS}} 变量），缺失则抛错放弃本轮压缩
// - 单次失败不重试（瞬时错误除外）：空结果/截断 → 抛错，由调用方放弃本轮压缩

import type { Environment } from '../../../core/types';
import type { CompactionConfig, ContextMessage } from '../types';
import type { LLMRouter } from '../../contracts';
import type { UnifiedMessage, UnifiedRequest, UnifiedResponse } from '../../llm/types';
import { loadPromptFile, renderTemplate } from '../prompt-loader';
import { sanitizeMessages } from '../healer/pair-sanitize';
import { estimateTextTokens, estimateMessagesTokens } from '../budgeter/estimator';

/** 手动压缩附加焦点的引导语前缀 */
const FOCUS_PREFIX = '\n\n本次压缩的附加焦点（优先保留以下内容）：';

/** 摘要请求的固定余量（结构/指令开销） */
const SUMMARY_PROTOCOL_MARGIN = 1024;
/** 单条消息在摘要请求内的头尾保留比例（超出片预算时） */
const MESSAGE_HEAD_RATIO = 0.7;
const MESSAGE_TAIL_RATIO = 0.2;

/**
 * 加载压缩指令（agent/prompt/compact/compaction.md；缺失则抛错，调用方放弃本轮压缩）。
 * @param focus 手动压缩时的附加焦点文本（可空）
 */
export function loadCompactionInstruction(env: Environment, focus?: string): string {
  const template = loadPromptFile(env, 'compact/compaction.md');
  if (template.trim() === '') {
    throw new Error('compaction prompt missing (compaction.md)');
  }
  const focusBlock = focus && focus.trim() !== '' ? `${FOCUS_PREFIX}${focus.trim()}` : '';
  return renderTemplate(template, { FOCUS: focusBlock });
}

/** 合并已有摘要/分片摘要的指令（追加在合并请求 user 消息中） */
const MERGE_INSTRUCTION = `以上是待合并的已有摘要。请把它们合并为一份**单一**的任务简报，严格按 compaction.md 的章节与规则输出：
- 合并重复事实，保留所有路径/ID/命令/错误原文/用户约束；
- 被后续内容取代的旧结论删除；
- 不要输出“以下是合并结果”等元话语，只输出结构化简报。
${'{FOCUS}'}`;

export interface SummarizeInput {
  env: Environment;
  config: CompactionConfig;
  llm: LLMRouter;
  /** 静态系统提示词（cache-aligned 前缀） */
  staticSystemPrompt: string;
  /** 被压缩区消息（活跃、未 folded） */
  region: ContextMessage[];
  /** 附加焦点（手动压缩） */
  focus?: string;
  /** 摘要模型（已解析的请求 model 名，如 'deepseek-chat'） */
  summaryModelId: string;
  /** 已有摘要文本（合并旧块/旧摘要时传入；作为合并输入） */
  priorSummaries?: string[];
  /** 单次摘要请求最大输入 token（默认 config.maxSummaryInputTokens） */
  maxInputTokens?: number;
}

export class SummarizeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SummarizeError';
  }
}

/**
 * 摘要请求前的配对净化（与主发送视图同一口径）。
 * 暴露为纯函数便于测试：assistant(tool_calls) → user → tool 的错位必须在这里被修平。
 */
export function sanitizeCompactionRegion(region: readonly ContextMessage[]): ContextMessage[] {
  return sanitizeMessages(region).messages;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/** 摘要超时（配置可能来自旧配置文件，运行时兜底） */
function resolveSummaryTimeoutMs(config: CompactionConfig): number {
  const v = config.summaryTimeoutMs;
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? Math.min(v, 600000) : 120000;
}

/** 是否值得重试的瞬时错误（4xx/空输出/截断不重试） */
function isTransientSummaryError(err: unknown): boolean {
  if (err instanceof SummarizeError) return false;
  const status = (err as { status?: unknown } | null)?.status;
  if (typeof status === 'number') {
    return status === 408 || status === 429 || status >= 500;
  }
  if (err instanceof TypeError) return true; // fetch failed
  const msg = err instanceof Error ? err.message : String(err);
  return /ECONNRESET|ETIMEDOUT|socket hang up|aborted|timeout|fetch failed/i.test(msg);
}

/**
 * 带总超时的摘要调用：最多 2 次，仅瞬时错误重试，总耗时不超过 timeoutMs。
 * 超时/失败统一转 SummarizeError，由调用方放弃本轮压缩（不修改会话）。
 */
async function completeSummaryWithTimeout(
  llm: LLMRouter,
  request: UnifiedRequest,
  timeoutMs: number,
): Promise<UnifiedResponse> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), remaining);
    try {
      return await llm.complete(request, controller.signal);
    } catch (err) {
      lastError = err;
      if (attempt === 1 || !isTransientSummaryError(err)) break;
      const wait = Math.min(500, Math.max(0, deadline - Date.now()));
      if (wait <= 0) break;
      await sleep(wait);
    } finally {
      clearTimeout(timer);
    }
  }
  const msg = lastError instanceof Error ? lastError.message : String(lastError ?? '');
  if (lastError === undefined || /aborted|timeout/i.test(msg)) {
    throw new SummarizeError(`summarizer timed out after ${timeoutMs}ms`);
  }
  throw new SummarizeError(msg);
}

/** 被压缩区消息 → UnifiedMessage（与视图构建相同的转换口径） */
function regionToUnifiedMessages(region: readonly ContextMessage[]): UnifiedMessage[] {
  return region.map(m => ({
    role: m.role,
    content: m.content,
    toolCallId: m.toolCallId,
    toolCalls: m.toolCalls?.map(tc => ({
      id: tc.id,
      type: 'function' as const,
      function: { name: tc.name, arguments: tc.arguments },
    })),
    name: m.name,
  }));
}

/** 单条消息在摘要请求内的头尾截断（不修改会话原文） */
function clampMessageForSummary(m: ContextMessage, budgetTokens: number): ContextMessage {
  const tokens = estimateTextTokens(m.content) + 8;
  if (tokens <= budgetTokens || m.content.length === 0) return m;
  const keepChars = Math.max(
    400,
    Math.floor(m.content.length * Math.min(1, budgetTokens / Math.max(1, tokens))),
  );
  const head = Math.max(200, Math.floor(keepChars * MESSAGE_HEAD_RATIO));
  const tail = Math.max(100, Math.floor(keepChars * MESSAGE_TAIL_RATIO));
  const content = `${m.content.slice(0, head)}\n\n…（摘要请求内中段省略 ${m.content.length - head - tail} 字符）…\n\n${m.content.slice(m.content.length - tail)}`;
  return { ...m, content };
}

/** 按消息边界把 region 切成若干片，每片估算 ≤ budgetTokens */
export function splitRegionByBudget(
  region: readonly ContextMessage[],
  budgetTokens: number,
): ContextMessage[][] {
  const budget = Math.max(1000, Math.floor(budgetTokens));
  const chunks: ContextMessage[][] = [];
  let current: ContextMessage[] = [];
  let used = 0;
  for (const m of region) {
    const clamped = clampMessageForSummary(m, budget);
    const t = estimateMessagesTokens([clamped]);
    if (current.length > 0 && used + t > budget) {
      chunks.push(current);
      current = [];
      used = 0;
    }
    current.push(clamped);
    used += t;
  }
  if (current.length > 0) chunks.push(current);
  return chunks.length > 0 ? chunks : [region.slice()];
}

/** 单次摘要请求（system + 消息 + 指令） */
async function summarizeOnce(
  input: SummarizeInput,
  messages: ContextMessage[],
  instruction: string,
): Promise<string> {
  const { config, llm, summaryModelId } = input;
  const sanitized = sanitizeCompactionRegion(messages);
  if (sanitized.length === 0) {
    throw new SummarizeError('no valid messages after tool pair sanitize');
  }
  const requestMessages: UnifiedMessage[] = [
    { role: 'system', content: input.staticSystemPrompt },
    ...regionToUnifiedMessages(sanitized),
    { role: 'user', content: instruction },
  ];
  const response = await completeSummaryWithTimeout(
    llm,
    {
      model: summaryModelId,
      messages: requestMessages,
      stream: false,
      max_tokens: config.summaryMaxTokens,
    },
    resolveSummaryTimeoutMs(config),
  );
  const summary = response.content.trim();
  if (summary === '') {
    throw new SummarizeError('summarizer returned empty output');
  }
  if (response.finish_reason === 'length') {
    throw new SummarizeError('summarizer output truncated (finish_reason=length)');
  }
  return summary;
}

/** 合并多份摘要（片摘要 + priorSummaries） */
async function mergeSummaries(
  input: SummarizeInput,
  summaries: string[],
  instruction: string,
): Promise<string> {
  const { config, llm, summaryModelId } = input;
  const text = summaries
    .map((s, i) => `--- 摘要片段 ${i + 1} ---\n${s.trim()}`)
    .join('\n\n');
  const mergeInstruction = MERGE_INSTRUCTION.replace('{FOCUS}', instruction ? `\n\n${instruction}` : '');
  const response = await completeSummaryWithTimeout(
    llm,
    {
      model: summaryModelId,
      messages: [
        { role: 'system', content: input.staticSystemPrompt },
        { role: 'user', content: `${text}\n\n${mergeInstruction}` },
      ],
      stream: false,
      max_tokens: config.summaryMaxTokens,
    },
    resolveSummaryTimeoutMs(config),
  );
  const summary = response.content.trim();
  if (summary === '') throw new SummarizeError('summary merge returned empty output');
  if (response.finish_reason === 'length') {
    throw new SummarizeError('summary merge truncated (finish_reason=length)');
  }
  return summary;
}

/**
 * 生成压缩摘要（分片 + 合并）。
 * 返回纯文本摘要（不含 <context-block> 标签，由调用方包裹）。
 */
export async function summarizeRegion(input: SummarizeInput): Promise<string> {
  const { env, config, staticSystemPrompt, region, focus, priorSummaries } = input;
  if (region.length === 0 && (priorSummaries ?? []).length === 0) {
    throw new SummarizeError('empty compaction region');
  }

  const instruction = loadCompactionInstruction(env, focus);
  const maxInput = Math.max(
    10_000,
    input.maxInputTokens ?? config.maxSummaryInputTokens ?? 200_000,
  );
  const fixedTokens =
    estimateTextTokens(staticSystemPrompt) + estimateTextTokens(instruction) + SUMMARY_PROTOCOL_MARGIN;
  const budget = maxInput - fixedTokens;
  if (budget < 2000) {
    throw new SummarizeError(
      `summarizer input budget too small (system+instruction ${fixedTokens} > max ${maxInput})`,
    );
  }

  const priors = (priorSummaries ?? []).map(s => s.trim()).filter(s => s !== '');
  const regionTokens = estimateMessagesTokens(region);

  // 无需分片：单次摘要（含 priorSummaries 合并进指令尾部）
  if (regionTokens <= budget && priors.length === 0) {
    return await summarizeOnce(input, region, instruction);
  }

  // 分片摘要（每片独立请求）
  const chunks = splitRegionByBudget(region, budget);
  const partSummaries: string[] = priors.length > 0 ? [...priors] : [];
  for (const chunk of chunks) {
    const part = await summarizeOnce(input, chunk, instruction);
    partSummaries.push(part);
  }

  if (partSummaries.length === 1) return partSummaries[0];

  // 合并摘要：片摘要总量通常远小于 maxInput；极端情况下再做一层压缩合并
  const mergedInputTokens =
    estimateTextTokens(partSummaries.join('\n\n')) + estimateTextTokens(instruction) + SUMMARY_PROTOCOL_MARGIN;
  if (mergedInputTokens <= maxInput) {
    return await mergeSummaries(input, partSummaries, instruction);
  }
  // 二次合并：把片摘要按预算分组，逐组合并后再总合并（最多两层）
  const groups: string[][] = [];
  let group: string[] = [];
  let used = 0;
  for (const s of partSummaries) {
    const t = estimateTextTokens(s);
    if (group.length > 0 && used + t > budget) {
      groups.push(group);
      group = [];
      used = 0;
    }
    group.push(s);
    used += t;
  }
  if (group.length > 0) groups.push(group);
  const merged: string[] = [];
  for (const g of groups) {
    merged.push(await mergeSummaries(input, g, instruction));
  }
  return merged.length === 1 ? merged[0] : await mergeSummaries(input, merged, instruction);
}

/** 摘要请求的输入 token 估算（测试/遥测用） */
export function estimateSummaryRequestTokens(staticSystemPrompt: string, region: ContextMessage[]): number {
  return estimateTextTokens(staticSystemPrompt) + estimateMessagesTokens(region) + SUMMARY_PROTOCOL_MARGIN;
}
