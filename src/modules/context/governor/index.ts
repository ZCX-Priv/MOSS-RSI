// src/modules/context/governor/index.ts
// 治理器：每轮 LLM 请求前的统一流水线（engine 调用点）。
//   1. ensureEnvContext（跨天环境追加 / 旧会话补建锚定）
//   1.7 记忆注入（memory 引擎）：L1 关键事实锚定（每会话一次）+ L2 召回（ephemeral 尾部）
//   1.8 规则注入（rules 引擎）：always 段入系统提示（paths 规则由 agent 工具调用后直接追加锚定消息）
//   2. 构建静态系统提示（skill system 模式注入 + always 用户规则段）
//   3. 预览视图估算 → shouldCompact → 同步执行压缩（唯一防溢出时机）
//   4. 溢出兜底：压缩后仍超窗 → view-builder 尾部裁剪（最后防线）
//   5. 最终视图 + breakdown
// 异常降级：任何环节失败 → 兜底视图（degradedReason 标注），绝不中断主循环。

import type { Environment, Logger, ServiceRegistry } from '../../../core/types';
import { ServiceNames } from '../../../core/types';
import type { LLMRouter } from '../../contracts';
import type {
  CompactionRecord,
  ContextEngineConfig,
  ContextMessage,
  ContextSessionLike,
  PreparedRequest,
} from '../types';
import { buildStaticSystemPrompt, buildRequestView, ensureEnvContext, collectSessionImagePaths } from '../compiler';
import type { OptimizedImage, ImageOptimizer } from '../compiler';
import { ensureEnvProbed } from '../compiler/env-probe';
import { ensureLocationProbed } from '../compiler/location';
import { DEFAULT_LOCATION_CONFIG } from '../types';
import type { PromptExtraSection, RulesSectionInput } from '../compiler/system-prompt';
import { MEMORY_CONTEXT_MSG_NAME } from '../compiler/view-builder';
import { compactSession, resolveSummaryModel } from '../compressor';
import { planCompaction } from '../compressor/planner';
import { loadPromptFileOrNull, renderTemplate } from '../prompt-loader';
import { estimateTextTokens, estimateMessagesTokens } from '../budgeter/estimator';
import { compactionActive } from './triggers';
import { decideNudge, nextNudgeState } from './nudge';
import { ensureMessageRefs, latestRef } from '../context-refs';
import { buildRulesSection } from '../../rules/inject';
import type { RulesEngineServiceImpl } from '../../rules/service';
import type { MemoryEngineServiceImpl } from '../../memory/service';

export interface GovernorDeps {
  env: Environment;
  logger: Logger;
  services: ServiceRegistry;
  /** 实时读取上下文引擎配置（热更新） */
  getConfig(): ContextEngineConfig;
  /** 实时读取 LLM Router（延迟解析：llm 模块可能尚未就绪） */
  getLlm(): LLMRouter | null;
  /** 实时读取模型列表（摘要模型解析） */
  getApiModels(): Array<{ id: string; model: string }>;
  /** session 持久化回调（agent 模块 bind 注入） */
  persistSession(session: ContextSessionLike): void;
  /** WS 推送回调 */
  emitWs(sessionId: string, message: unknown): void;
  /** 压缩完成遥测回调 */
  onCompaction(sessionId: string, record: CompactionRecord): void;
  /** 自动压缩失败回调（记录冷却，抑制压力提醒） */
  onCompactionFailure?(sessionId: string, reason: string): void;
  /** 降级遥测回调 */
  onDegraded(sessionId: string, reason: string): void;
  /** 图片优化器（发送前压缩；模块未就绪返回 null → 发送原图） */
  getImageOptimizer?(): ImageOptimizer | null;
  /** 上次自动压缩水位（冷却判定）：{ at: 时间戳ms, tokens: 压缩后估算, windowTokens }；无则 undefined */
  getCompactionGuard?(sessionId: string): { at: number; tokens: number; windowTokens?: number } | undefined;
  /** 记录本次自动压缩水位（供冷却判定；持久化到 session） */
  setCompactionGuard?(
    sessionId: string,
    guard: { at: number; tokens: number; windowTokens: number },
  ): void;
  /** 按真实 usage 校准后的 token 估算（视图估算 → 真实口径；未校准时返回 null） */
  scaleEstimate?(estimateTokens: number): number | null;
  /** 最近一次压缩失败（用于抑制压力提醒，防止模型反复重试） */
  getCompactionFailure?(sessionId: string): { at: number; reason: string } | undefined;
}

export interface PrepareRequestInput {
  session: ContextSessionLike;
  cwd: string;
  /** 主模型请求名（发送给 LLM 的 model 字段值） */
  model: string;
  modelDisplayName: string;
  /** 上下文窗口 token（调用方从模型配置解析） */
  windowTokens: number;
  /** 本轮请求的 max_tokens（输出预算；计算可用输入预算时必须扣除） */
  maxOutputTokens?: number;
  /** tools schema 的 token 估算（由 agent 传入；校准分母包含它） */
  toolsTokensEstimate?: number;
  /** 动态系统提示附加段（PTC SDK 等；由 agent 引擎每轮生成） */
  promptExtras?: PromptExtraSection[] | null;
  /**
   * 是否把 thinking 纳入发送视图与估算。
   * Anthropic 与 DeepSeek 思考模型为 true；其余 OpenAI 兼容默认 false。
   */
  includeThinking?: boolean;
}

/** 构建 always 用户规则段（rules 引擎可用且启用时；失败返回 null） */
function buildRulesSectionForRequest(
  deps: GovernorDeps,
  config: ContextEngineConfig,
  sessionId: string,
  cwd: string,
): RulesSectionInput | null {
  const rulesEngine = deps.services.tryResolve<RulesEngineServiceImpl>(ServiceNames.RULES_ENGINE);
  if (!rulesEngine || !config.rules.enabled) return null;
  try {
    const compiled = rulesEngine.getCompiledSet(cwd);
    const text = buildRulesSection(deps.env, compiled.alwaysRules);
    if (!text) return null;
    const alwaysTokens = estimateTextTokens(text);
    if (alwaysTokens > config.rules.maxAlwaysTokens) {
      deps.logger.warn('context: always rules exceed budget', {
        sessionId,
        alwaysTokens,
        budget: config.rules.maxAlwaysTokens,
      });
      deps.onDegraded(sessionId, `always rules ${alwaysTokens} tokens exceed budget ${config.rules.maxAlwaysTokens}`);
    }
    return { fingerprint: compiled.fingerprint, text };
  } catch (err) {
    deps.logger.warn('context: rules section build failed', {
      sessionId,
      error: err instanceof Error ? err.message : String(err),
    });
    return null;
  }
}

/** 上下文过半提醒消息 name（旧版；ephemeral，仅本次请求视图、不持久化） */
export const CONTEXT_PRESSURE_MSG_NAME = 'context-pressure';

/** 上下文管理 nudge 消息 name（ephemeral；模型自主压缩提醒） */
export const CONTEXT_NUDGE_MSG_NAME = 'context-nudge';

/** nudge 候选区间（渲染用） */
export interface NudgeCandidateView {
  startRef?: string;
  endRef?: string;
  tokens: number;
  count: number;
}

/**
 * 构造上下文管理 nudge 文本（纯函数，便于单测）。
 * 模板缺失时回退内置文本（保证提醒不因提示词文件缺失而消失）。
 */
export function buildContextNudgeText(
  env: Environment,
  input: {
    used: number;
    usable: number;
    ratio: number;
    growth: number;
    force: boolean;
    candidates: ReadonlyArray<NudgeCandidateView>;
  },
): string | null {
  const template = loadPromptFileOrNull(env, 'context/nudge.md');
  const candidateLines =
    input.candidates.length > 0
      ? input.candidates
          .map(c => {
            const range =
              c.startRef && c.endRef
                ? c.startRef === c.endRef
                  ? c.startRef
                  : `${c.startRef}-${c.endRef}`
                : '(refs unavailable)';
            return `- ${range}（约 ${Math.round(c.tokens / 100) / 10}k tokens，${c.count} 条）`;
          })
          .join('\n')
      : '- （暂无可折叠区间）';
  const forceNote = input.force
    ? '\n【强制】已接近可用输入预算上限；若不主动整理，引擎将自动压缩（可能丢失当前任务重点）。'
    : '';
  if (!template) {
    return (
      `上下文使用提醒：当前约 ${input.used} tokens，可用输入预算约 ${input.usable} tokens（${Math.round(input.ratio * 100)}%）。` +
      `\n可折叠内容约 ${input.growth} tokens。\n${candidateLines}${forceNote}\n` +
      '若这些内容已被当前任务消费完，请用 context 工具 action=compress 折叠（范围用 refs 指定），并亲自写保留关键事实的简报。'
    );
  }
  return renderTemplate(template, {
    USED: String(input.used),
    USABLE: String(input.usable),
    PERCENT: String(Math.round(input.ratio * 100)),
    GROWTH: String(input.growth),
    FORCE_NOTE: forceNote,
    CANDIDATES: candidateLines,
    EXTRA: '',
  });
}

/** 压缩失败终态：前端据此结束「压缩中」的未知状态（失败不阻断本轮请求） */
function emitCompactionFailed(
  deps: GovernorDeps,
  sessionId: string,
  trigger: 'auto' | 'manual',
  reason: string,
): void {
  deps.emitWs(sessionId, {
    type: 'compaction-failed',
    sessionId,
    payload: { sessionId, trigger, reason },
  });
}

/**
 * manualCompact 专用：计算估算器单位与真实 token 的换算比例。
 * 与 prepareRequest 的 estimatorScale 同一口径（buildView 预览 + 校准估算）。
 */
function resolveEstimatorScale(
  deps: GovernorDeps,
  session: ContextSessionLike,
  staticSystemPrompt: string,
): number {
  try {
    const preview = buildRequestView(session, staticSystemPrompt, { skipImageEncoding: true });
    if (preview.breakdown.total <= 0) return 1;
    const calibrated = deps.scaleEstimate?.(preview.breakdown.total);
    if (calibrated === null || calibrated === undefined || calibrated <= 0) return 1;
    return preview.breakdown.total / calibrated;
  } catch {
    return 1;
  }
}

/**
 * 构造「上下文过半提醒」文本（纯函数，便于单测）。
 * @param usedTokens 当前上下文占用估算（token）
 * @param maxTokens 模型支持的上下文窗口（token）
 * @param ratio 占用比例（used/max）
 * @returns 提醒文本；提示词文件缺失时返回 null（不注入提醒）
 */
export function buildContextPressureReminder(
  env: Environment,
  usedTokens: number,
  maxTokens: number,
  ratio: number,
): string | null {
  const template = loadPromptFileOrNull(env, 'context/pressure.md');
  if (!template) return null;
  // PERCENT 仅数字（模板中自带 % 号，避免渲染出 "62%%"）
  return renderTemplate(template, {
    PERCENT: String(Math.round(ratio * 100)),
    USED: String(usedTokens),
    MAX: String(maxTokens),
  });
}

/**
 * 请求准备流水线。失败降级（degradedReason 标注）而非抛错。
 */
export async function prepareRequest(
  deps: GovernorDeps,
  input: PrepareRequestInput,
): Promise<PreparedRequest> {
  const { session, cwd, model, modelDisplayName, windowTokens } = input;
  const includeThinking = input.includeThinking === true;
  const config = deps.getConfig();

  // ===== 0. 环境探测（终端/工具链 + 位置）=====
  // 两者都是幂等缓存（首次 ~1s，之后 0ms）；并行执行，不额外串行拖慢会话。
  try {
    await Promise.all([
      ensureEnvProbed(deps.env),
      ensureLocationProbed(deps.env, config.location ?? DEFAULT_LOCATION_CONFIG),
    ]);
  } catch (err) {
    deps.logger.warn('context: env/location probe failed', {
      sessionId: session.id,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // ===== 1. 环境上下文保障（跨天追加 / 旧会话补建；模型信息随消息锚定）=====
  try {
    if (ensureEnvContext(session, deps.env, cwd, model, modelDisplayName)) {
      deps.persistSession(session);
    }
  } catch (err) {
    deps.logger.warn('context: ensureEnvContext failed', {
      sessionId: session.id,
      error: err instanceof Error ? err.message : String(err),
    });
  }

  // ===== 1.7 记忆注入（memory 引擎；模块未启用/未注册时跳过）=====
  const memoryEngine = deps.services.tryResolve<MemoryEngineServiceImpl>(ServiceNames.MEMORY_ENGINE);
  let ephemeralMessages: Array<import('../types').ContextMessage> | undefined;
  if (memoryEngine && config.memory.enabled) {
    try {
      const memoryParts: string[] = [];

      // L1 关键事实：每轮作为背景块注入（不持久化）。
      // 旧实现把它 push 成 user 消息并落在用户请求之后，模型会把它当成最后一条用户指令，
      // 表现为反复回复「收到/明白」而不执行任务。
      const l1Text = memoryEngine.buildL1Section(cwd);
      if (l1Text) memoryParts.push(l1Text);

      // L2 主题召回：query = 最近两条真实用户消息（短消息如「继续」也能召回正确主题）。
      // 同一用户消息的多轮工具循环 query 不变，注入稳定；新消息重新召回，
      // 不再把上一条的召回强制排除（否则记忆会在下一轮突然消失）。
      const userMessages = [...session.messages]
        .reverse()
        .filter(m => m.role === 'user' && !m.deletedAt && !m.compacted && !m.name)
        .slice(0, 2)
        .reverse();
      const lastUser = userMessages[userMessages.length - 1];
      if (lastUser) {
        const query = userMessages.map(m => m.content).join('\n').slice(0, 2000);
        const recall = memoryEngine.buildRecallSection(session, query, cwd);
        // 消息切换（新用户输入）：持久化召回状态（每条消息仅一次，避免轮次级 IO）
        if (recall.queryChanged) {
          deps.persistSession(session);
        }
        if (recall.text && recall.count > 0) {
          memoryParts.push(recall.text);
        }
      }

      if (memoryParts.length > 0) {
        ephemeralMessages = [
          {
            role: 'user',
            name: MEMORY_CONTEXT_MSG_NAME,
            content: memoryParts.join('\n\n'),
            timestamp: new Date().toISOString(),
          },
        ];
      }
    } catch (err) {
      deps.logger.warn('context: memory injection failed', {
        sessionId: session.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // ===== 1.8 always 用户规则段（rules 引擎；paths 规则由 agent 工具调用后追加锚定）=====
  const rulesSection = buildRulesSectionForRequest(deps, config, session.id, cwd);

  // ===== 2. 静态系统提示（纯文本拼接；always 用户规则段）=====
  const staticSystemPrompt = buildStaticSystemPrompt(
    deps.env,
    rulesSection,
    input.promptExtras ?? null,
  );

  // ===== 2.5 图片预优化（发送前压缩；失败回退原图，绝不阻断请求）=====
  let optimizedImages: Map<string, OptimizedImage> | undefined;
  if (config.imageOptimization.enabled) {
    const optimizer = deps.getImageOptimizer?.();
    if (optimizer) {
      const paths = collectSessionImagePaths(session);
      if (paths.length > 0) {
        try {
          const results = await Promise.all(
            paths.map(p =>
              optimizer
                .optimizeImage(p)
                .then(r => [p, r] as const)
                .catch(() => [p, null] as const),
            ),
          );
          const map = new Map<string, OptimizedImage>();
          for (const [p, r] of results) if (r) map.set(p, r);
          if (map.size > 0) optimizedImages = map;
        } catch (err) {
          deps.logger.warn('context: image pre-optimization failed', {
            sessionId: session.id,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
  }

  const buildView = (budgetTokens?: number, budgetBytes?: number, estimateOnly?: boolean) =>
    buildRequestView(session, staticSystemPrompt, {
      includeThinking,
      budgetTokens,
      budgetBytes,
      imageEviction: { enabled: true, protectUnseen: true },
      maxTotalImageBytes: config.imageOptimization.maxTotalImageBytes,
      ...(estimateOnly ? { skipImageEncoding: true } : {}),
      ...(ephemeralMessages ? { ephemeralMessages } : {}),
      ...(optimizedImages ? { optimizedImages } : {}),
    });

  // ===== 3. 预算：可用输入 = 窗口 − max_tokens − 协议余量 =====
  // 旧实现阈值用窗口比例且未扣输出预算（800k + 384k > 1M）→ 压缩后仍然 400。
  let compactionTriggered = false;
  let degradedReason: string | undefined;

  // 旧会话惰性补稳定 ref（压缩/检索/解压都依赖它）
  if (ensureMessageRefs(session)) {
    try {
      deps.persistSession(session);
    } catch {
      // ref 持久化失败不阻断请求；下次 prepare 会再次补
    }
  }

  // 预览只做估算：图片不读盘/不编码，避免每轮为同一批图片付两次编码成本。
  const preview = buildView(undefined, undefined, true);
  const byteBudget = config.maxRequestBytes;
  const protocolMargin = 2048;
  const maxOutputTokens = Math.max(0, input.maxOutputTokens ?? 0);
  const usableInput = Math.max(1, windowTokens - maxOutputTokens - protocolMargin);
  const toolsReserve = Math.max(0, input.toolsTokensEstimate ?? 0);

  // 视图估算（含 tools schema 预留）× 真实 usage 校准比率 = 当前真实占用口径
  const scaledTotal = deps.scaleEstimate?.(preview.breakdown.total + toolsReserve);
  const effectiveTotal =
    scaledTotal !== null && scaledTotal !== undefined && scaledTotal > 0
      ? scaledTotal
      : preview.breakdown.total + toolsReserve;
  const estimatorScale =
    effectiveTotal > 0 && preview.breakdown.total > 0
      ? preview.breakdown.total / effectiveTotal
      : 1;
  const usableInputEst = Math.max(1, Math.round(usableInput * estimatorScale));

  // 压缩规划：nudge 展示候选区间，自动兜底复用同一份计划
  const activeForPlan = session.messages.filter(m => !m.deletedAt && !m.foldedAt && !m.compacted);
  const plan = planCompaction(activeForPlan, {
    recentZoneTokens: Math.min(
      config.compaction.recentZoneTokens,
      Math.max(1, Math.floor(usableInputEst * config.compaction.tailKeepRatio)),
    ),
    minFoldTokens: config.compaction.minFoldTokens,
    minCompactMessages: config.compaction.minCompactMessages,
    recentMessages: 5,
  });
  const foldableTokens = plan.candidates.reduce((s, c) => s + c.tokens, 0);

  // 三档 nudge：soft（增长门控）/ force（强制阈值）/ emergency（应急）
  const recentFailure = deps.getCompactionFailure?.(session.id);
  const suppressedByFailure =
    recentFailure !== undefined && Date.now() - recentFailure.at < config.compaction.cooldownMs;
  const nudge = decideNudge({
    ...(session.contextNudgeState ? { state: session.contextNudgeState } : {}),
    used: effectiveTotal,
    usableInput,
    foldableTokens,
    config: config.compaction,
  });

  /** 本轮注入的 nudge 消息（压缩成功后要从视图移除，避免“已压缩却仍被提醒压缩”） */
  let nudgeMessage: ContextMessage | null = null;

  if (
    (nudge.kind === 'soft' || nudge.kind === 'force') &&
    compactionActive(config.compaction, windowTokens) &&
    !suppressedByFailure
  ) {
    const nudgeText = buildContextNudgeText(deps.env, {
      used: effectiveTotal,
      usable: usableInput,
      ratio: nudge.ratio,
      growth: foldableTokens,
      force: nudge.kind === 'force',
      candidates: plan.ok ? plan.candidates : [],
    });
    if (nudgeText) {
      nudgeMessage = {
        role: 'user',
        name: CONTEXT_NUDGE_MSG_NAME,
        content: nudgeText,
        timestamp: new Date().toISOString(),
      };
      ephemeralMessages = [...(ephemeralMessages ?? []), nudgeMessage];
      // 记录水位（避免同档位每轮重复注入）；压缩成功后由 governor 清除
      session.contextNudgeState = nextNudgeState(nudge, effectiveTotal, latestRef(session));
      try {
        deps.persistSession(session);
      } catch {
        // 水位持久化失败不阻断请求；最坏结果是下次多提醒一次
      }
      deps.logger.debug('context: nudge injected', {
        sessionId: session.id,
        kind: nudge.kind,
        usedTokens: effectiveTotal,
        usableInput,
        ratio: Number(nudge.ratio.toFixed(3)),
        foldableTokens,
        band: nudge.band,
        calibrated: scaledTotal != null,
      });
    }
  }
  // 图片 base64 对 token 估算不可见 → 字节维度独立判定，驱动最终视图的图片淘汰/字节兜底。
  const byteOverBudget = preview.bytes > byteBudget;

  // 自动压缩：force/emergency 且计划有效；force 受冷却，emergency 始终执行（防 400）
  if (
    compactionActive(config.compaction, windowTokens) &&
    plan.ok &&
    (nudge.kind === 'force' || nudge.kind === 'emergency') &&
    // 近期压缩失败时暂停 force 自动重试（emergency 仍执行：宁可再试一次也不能发超窗请求）
    (nudge.kind === 'emergency' || !suppressedByFailure)
  ) {
    const guard = deps.getCompactionGuard?.(session.id);
    // 换模型/换窗口后旧水位失效：否则小窗口的“压缩后 token”会在大窗口里误判冷却。
    const guardValid =
      guard !== undefined &&
      (guard.windowTokens === undefined || guard.windowTokens === windowTokens);
    const cooldownGrowth = Math.max(
      config.compaction.cooldownGrowthMinTokens,
      Math.floor(usableInput * config.compaction.cooldownGrowthWindowRatio),
    );
    // guard.tokens 与 preview.breakdown.total 都是估算器单位，增长阈值同步换算
    const cooldownGrowthEst = Math.max(1, Math.round(cooldownGrowth * estimatorScale));
    const withinCooldown = guardValid
      ? Date.now() - guard.at < config.compaction.cooldownMs &&
        preview.breakdown.total < guard.tokens + cooldownGrowthEst
      : false;

    if (nudge.kind === 'force' && withinCooldown) {
      deps.logger.debug('context: auto compaction skipped (cooldown)', { sessionId: session.id });
    } else {
      const llm = deps.getLlm();
      if (llm) {
        const { requestModel } = resolveSummaryModel(
          config.compaction.summaryModel,
          model,
          deps.getApiModels(),
        );
        deps.emitWs(session.id, {
          type: 'compaction-started',
          sessionId: session.id,
          payload: { sessionId: session.id, trigger: 'auto' },
        });
        try {
          const outcome = await compactSession(session, {
            env: deps.env,
            config: config.compaction,
            llm,
            logger: deps.logger,
            staticSystemPrompt,
            summaryModelId: requestModel,
            summaryModelConfigured: config.compaction.summaryModel,
            // CompactSessionInput.windowTokens 使用估算器单位（与 planner/buildView 一致）
            windowTokens: usableInputEst,
            trigger: 'auto',
          });
          if (outcome.record) {
            compactionTriggered = true;
            // 压缩成功后清除提醒水位：下一轮从新占用重新计增长
            delete session.pressureState;
            delete session.contextNudgeState;
            // 本轮已压缩：nudge 不应再出现在发送视图里（否则模型被要求重复压缩）
            if (nudgeMessage) {
              ephemeralMessages = ephemeralMessages?.filter(m => m !== nudgeMessage);
            }
            deps.persistSession(session);
            deps.onCompaction(session.id, outcome.record);
            deps.setCompactionGuard?.(session.id, {
              at: Date.now(),
              tokens: outcome.record.afterTokens,
              windowTokens,
            });
            deps.emitWs(session.id, {
              type: 'compaction-completed',
              sessionId: session.id,
              payload: { sessionId: session.id, compaction: outcome.record },
            });
          } else if (outcome.reason) {
            // 区太小/摘要失败/收缩比不达标：不算降级（下轮再试），记录失败冷却防复读
            deps.logger.debug('context: auto compaction skipped', {
              sessionId: session.id,
              reason: outcome.reason,
            });
            deps.onCompactionFailure?.(session.id, outcome.reason);
            emitCompactionFailed(deps, session.id, 'auto', outcome.reason);
          }
        } catch (err) {
          degradedReason = `compaction threw: ${err instanceof Error ? err.message : String(err)}`;
          deps.onDegraded(session.id, degradedReason);
          deps.onCompactionFailure?.(session.id, degradedReason);
          emitCompactionFailed(deps, session.id, 'auto', degradedReason);
        }
      } else {
        degradedReason = 'llm router unavailable for compaction';
        deps.onDegraded(session.id, degradedReason);
      }
    }
  }

  // ===== 4. 最终视图（总是按可用输入预算裁剪；发送前硬校验） =====
  // buildView 内部按估算器单位记账：可用输入预算需乘 estimatorScale 换算回估算单位。
  const final = buildView(usableInputEst, byteOverBudget ? byteBudget : undefined);

  if (final.tailDropped > 0) {
    degradedReason = degradedReason ?? `hard ceiling: dropped ${final.tailDropped} head messages`;
    deps.onDegraded(session.id, `tail window dropped ${final.tailDropped} messages`);
  }
  // 发送前硬校验：真实口径（校准后）+ max_tokens + 余量必须落在窗口内。
  // 视图构建已做预算裁剪 / 单条超大内容截断；这里仍超说明锚定消息或图片本身过大，
  // 由 llm router 末位字节护栏兜底（绝不发送必然 400 的请求）。
  const finalScaled = deps.scaleEstimate?.(final.breakdown.total + toolsReserve);
  const finalReal = finalScaled ?? final.breakdown.total + toolsReserve;
  if (finalReal + maxOutputTokens + protocolMargin > windowTokens) {
    const detail = `window guard: ${finalReal} + ${maxOutputTokens} > ${windowTokens}`;
    degradedReason = degradedReason ?? detail;
    deps.onDegraded(session.id, detail);
  }
  // 发送前配对修复统计：出现即说明视图里原本存在未配对的 tool 消息（会丢上下文）
  const repaired = final.sanitizeDropped;
  if (repaired.orphanTools > 0 || repaired.strippedToolCalls > 0) {
    const detail = `tool pairs repaired: -${repaired.orphanTools} orphan results / -${repaired.strippedToolCalls} tool_calls`;
    degradedReason = degradedReason ?? detail;
    deps.logger.warn('context: tool pairs repaired in request view', {
      sessionId: session.id,
      orphanTools: repaired.orphanTools,
      strippedToolCalls: repaired.strippedToolCalls,
    });
    deps.onDegraded(session.id, detail);
  }
  // 极端裁剪后只剩 system：显式降级，避免 provider 收到空对话
  if (final.messages.length <= 1) {
    const detail = 'request view has no conversation messages after windowing';
    degradedReason = degradedReason ?? detail;
    deps.onDegraded(session.id, detail);
  }
  // 字节兜底后仍超上限（锚定消息/单条巨消息本身过大）：显式降级（llm router 还有末位护栏兜底）
  if (final.bytes > byteBudget) {
    degradedReason = degradedReason ?? `request body ${final.bytes}B exceeds cap ${byteBudget}B`;
    deps.onDegraded(session.id, `request body over byte cap: ${final.bytes}/${byteBudget}`);
  }

  // ===== 4.5 图片「已看过」标记：把本轮真正内联发送的图片消息引用交给调用方 =====
  // 调用方在请求**成功送达后**调用 confirmImagesSent 落 imagesSentAt（此后该图视为「已看过」，
  // 在字节超预算时优先被淘汰为占位符）；请求失败则 discardImagesSent 丢弃 →
  // 下次仍会重新发送该图（保证模型至少看过一次）。
  return {
    messages: final.messages,
    // 对外报告真实口径（校准后），与面板/阈值同源
    estimatedTokens: Math.round(finalReal),
    windowTokens,
    compactionTriggered,
    breakdown: final.breakdown,
    ...(final.imageMessagesToMark.length > 0
      ? { imageMessagesToMark: final.imageMessagesToMark }
      : {}),
    ...(degradedReason ? { degradedReason } : {}),
  };
}

/**
 * 手动压缩（空闲时）：复用 compactSession，focus 为用户附加焦点。
 */
export async function manualCompact(
  deps: GovernorDeps,
  input: PrepareRequestInput & {
    focus?: string;
    /** 模型指定的折叠范围（refs） */
    range?: { startRef: string; endRef: string };
    /** 模型自写摘要（缺省调用摘要模型） */
    summary?: string;
  },
): Promise<{ record: CompactionRecord | null; reason?: string }> {
  const config = deps.getConfig();
  const llm = deps.getLlm();
  if (!llm) return { record: null, reason: 'llm router unavailable' };

  const { requestModel } = resolveSummaryModel(
    config.compaction.summaryModel,
    input.model,
    deps.getApiModels(),
  );

  // 静态系统提示（cache-aligned 摘要前缀；含 always 用户规则段）
  const staticSystemPrompt = buildStaticSystemPrompt(
    deps.env,
    buildRulesSectionForRequest(deps, config, input.session.id, input.cwd),
  );
  const estimatorScale = resolveEstimatorScale(deps, input.session, staticSystemPrompt);
  const windowTokensEst = Math.max(1, Math.round(input.windowTokens * estimatorScale));

  deps.emitWs(input.session.id, {
    type: 'compaction-started',
    sessionId: input.session.id,
    payload: { sessionId: input.session.id, trigger: 'manual' },
  });

  let outcome: Awaited<ReturnType<typeof compactSession>>;
  try {
    outcome = await compactSession(input.session, {
      env: deps.env,
      config: config.compaction,
      llm,
      logger: deps.logger,
      staticSystemPrompt,
      summaryModelId: requestModel,
      summaryModelConfigured: config.compaction.summaryModel,
      // 与 auto 同一口径：CompactSessionInput.windowTokens 使用估算器单位
      windowTokens: windowTokensEst,
      trigger: input.summary ? 'model' : 'manual',
      ...(input.focus ? { focus: input.focus } : {}),
      ...(input.range ? { range: input.range } : {}),
      ...(input.summary ? { summary: input.summary } : {}),
    });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    emitCompactionFailed(deps, input.session.id, 'manual', reason);
    return { record: null, reason };
  }

  if (outcome.record) {
    delete input.session.pressureState;
    deps.persistSession(input.session);
    deps.onCompaction(input.session.id, outcome.record);
    deps.emitWs(input.session.id, {
      type: 'compaction-completed',
      sessionId: input.session.id,
      payload: { sessionId: input.session.id, compaction: outcome.record },
    });
  } else if (outcome.reason) {
    emitCompactionFailed(deps, input.session.id, 'manual', outcome.reason);
  }
  return outcome;
}

/**
 * 手动压缩预览（确认对话框数据）：估算可压缩区与保留尾部。
 */
export function previewCompact(
  deps: GovernorDeps,
  session: ContextSessionLike,
  windowTokens: number,
): {
  compactableCount: number;
  compactableTokens: number;
  tailKeepCount: number;
  estimatedAfterTokens: number;
} {
  const config = deps.getConfig();
  const active = session.messages.filter(m => !m.deletedAt && !m.foldedAt && !m.compacted);
  const plan = planCompaction(active, {
    recentZoneTokens: Math.min(
      config.compaction.recentZoneTokens,
      Math.max(1, Math.floor(windowTokens * config.compaction.tailKeepRatio)),
    ),
    minFoldTokens: 1,
    minCompactMessages: 2,
    recentMessages: 5,
  });
  if (!plan.ok) {
    return {
      compactableCount: 0,
      compactableTokens: 0,
      tailKeepCount: active.length,
      estimatedAfterTokens: estimateMessagesTokens(active),
    };
  }
  const region = active.slice(plan.startIdx, plan.endIdx + 1);
  const compactableTokens = estimateMessagesTokens(region);
  const total = estimateMessagesTokens(active);
  return {
    compactableCount: region.length,
    compactableTokens,
    tailKeepCount: active.length - region.length,
    estimatedAfterTokens: total - compactableTokens + config.compaction.summaryMaxTokens,
  };
}
