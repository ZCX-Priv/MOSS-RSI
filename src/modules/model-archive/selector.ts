// src/modules/model-archive/selector.ts
// 自动选模：渐进式披露 mini-agent。
// 一级披露只提供「模型名 + 一句话简介」（list/search），由 AI 按需 read 精读档案，
// 最后用 select 提交「模型 + 推理挡位」。同一会话后续轮次模型已锁定，
// 只调用独立的任务难度评估提示词选择挡位，不再加载模型档案。

import { DEFAULT_THINKING_LEVELS, flattenModels } from '../../core/provider-utils';
import type { ConfigService, Environment, Logger, ModelConfig, ThinkingLevelConfig } from '../../core/types';
import type { LLMRouter } from '../contracts';
import { effortToThinking } from '../agent/aux-model';
import { loadPromptFileOrNull } from '../context/prompt-loader';
import type {
  ThinkingConfig,
  UnifiedMessage,
  UnifiedResponse,
  UnifiedTool,
} from '../llm/types';
import { isValidArchive, type ModelArchive, type ModelSelectionResult } from './types';
import { stripLegacyFrontMatter, type ModelArchiveStore } from './store';
import { trimMessagesToBudget } from './generator';

/** mini-agent 总超时 */
const SELECT_TIMEOUT_MS = 60_000;
/** 只选 effort 的单次评估超时 */
const EFFORT_TIMEOUT_MS = 20_000;
/** 选模智能体最大工具轮数 */
const MAX_SELECT_ROUNDS = 8;
/** 选模智能体单轮输出上限 */
const SELECT_MAX_TOKENS = 800;
/** effort 评估输出上限 */
const EFFORT_MAX_TOKENS = 300;
/** 精读单份档案的字符上限 */
const MAX_PER_ARCHIVE_CHARS = 8_000;
/** 一级列表分页 */
const LIST_DEFAULT_LIMIT = 200;
const LIST_MAX_LIMIT = 500;
/** 关键词搜索结果分页 */
const SEARCH_DEFAULT_LIMIT = 50;
const SEARCH_MAX_LIMIT = 200;

export interface SelectorDeps {
  config: ConfigService;
  env: Environment;
  llm: LLMRouter;
  logger: Logger;
  store: ModelArchiveStore;
}

/** 模型可用挡位（模型级等级库，缺省用默认库） */
export function availableLevels(model: ModelConfig): ThinkingLevelConfig[] {
  return model.thinkingLevels && model.thinkingLevels.length > 0
    ? model.thinkingLevels
    : DEFAULT_THINKING_LEVELS;
}

/** 模型默认挡位（thinking.enabled 未指定 effort 时按 medium；不在等级库时回退第一个） */
export function defaultEffort(model: ModelConfig): string {
  const levels = availableLevels(model);
  const configured = model.thinking.enabled
    ? (model.thinking.effort?.trim() || 'medium')
    : 'off';
  if (levels.some((level) => level.effort === configured)) return configured;
  return levels[0]?.effort ?? 'off';
}

function labelFor(model: ModelConfig, effort: string): string | undefined {
  return availableLevels(model).find((level) => level.effort === effort)?.label;
}

/** 从模型输出中提取 JSON（优先代码块，其次首个花括号块） */
export function extractJson(text: string): unknown {
  const source = text.trim();
  if (!source) return null;
  const fence = /```(?:json)?\s*([\s\S]*?)```/i.exec(source);
  const candidate = fence ? fence[1] : source;
  const start = candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  if (start < 0 || end <= start) return null;
  try {
    return JSON.parse(candidate.slice(start, end + 1)) as unknown;
  } catch {
    return null;
  }
}

/**
 * 从档案正文提炼一句话简介（一级披露用）：
 * 优先“一句话定位：xxx”，否则取第一个非标题/表格/分隔线的正文行；超长截断。
 */
export function archiveDescription(markdown: string, maxChars = 160): string {
  const normalized = stripLegacyFrontMatter(markdown);
  const located =
    /一句话定位[*_`]*\s*[:：]\s*([^\n]+)/.exec(normalized)?.[1]?.trim() ?? '';
  let text = located;
  if (!text) {
    for (const line of normalized.split('\n')) {
      const trimmed = line.trim();
      if (
        !trimmed ||
        trimmed.startsWith('#') ||
        trimmed.startsWith('|') ||
        trimmed.startsWith('---')
      ) {
        continue;
      }
      text = trimmed.replace(/^[-*+]\s+/, '').trim();
      if (text) break;
    }
  }
  const flat = text.replace(/\s+/g, ' ').trim();
  if (!flat) return '';
  return flat.length > maxChars ? `${flat.slice(0, maxChars)}…` : flat;
}

/** 内置兜底提示词：选模智能体（外部提示词缺失时仍可工作） */
const FALLBACK_SELECT_PROMPT = `你是 MOSS 的模型选择智能体。根据用户任务，从已建档模型中选择最合适的模型，并确定推理挡位。

你只能使用以下工具：
- list_models：分页浏览模型，返回模型名与一句话简介。
- search_models：按关键词搜索模型，返回模型名与一句话简介。
- read_model：读取指定模型的完整档案（评测数据、适用/不适用任务、推理挡位）。
- select_model：提交最终选择（modelId + reasoningEffort + reason）。

工作流程：
1. 先用 list_models / search_models 定位候选；模型很多时用关键词或分页，不要盲选。
2. 选出 2~5 个候选，用 read_model 精读档案。
3. 最后必须调用 select_model 提交，不要用普通文本回答。

判断原则：
1. 优先依据档案中的评测数据、分维度能力与适用/不适用任务说明判断，不要只看模型名或标签。
2. 任务与档案证据匹配优先：代码/重构看编码与 Agent 数据；长文档看上下文；简单任务看成本与速度。
3. 挡位按任务复杂度选择：简单任务选低挡位或 off；一般开发/分析选 medium；复杂推理/架构设计选 high 或更高（以实际挡位为准）。
4. 能力接近时优先成本低、速度快的。

约束：modelId 必须来自工具返回的候选；reasoningEffort 必须是该模型挡位之一；reason 不超过 80 字。`;

/** 内置兜底提示词：任务难度评估（锁定模型时只选 effort） */
const FALLBACK_EFFORT_PROMPT = `你是 MOSS 的任务难度评估器。阅读用户任务与该模型的可用推理挡位，选择最合适的挡位。

判断标准：
- 简单/闲聊/格式转换 → 低挡位或 off；
- 一般开发/分析 → medium；
- 复杂推理/架构设计/难以验证的问题 → high 或更高（以实际挡位为准）。

只输出一个 JSON 对象，不要输出任何其它文字：
{"reasoningEffort":"候选挡位中的 effort","reason":"不超过 60 字的理由"}

约束：reasoningEffort 必须严格等于给定挡位中出现过的 effort。`;

/** 候选模型 + 档案 */
export interface Candidate {
  model: ModelConfig;
  archive: ModelArchive;
  /** 服务商显示名（档案里的 providerId 映射） */
  providerName: string;
  /** 挡位显示串：Off(off) | Low(low) | ... */
  levelText: string;
}

/** 构建候选：所有已添加、apiKey 非空且已建档的模型（不做能力粗筛） */
export function buildCandidates(
  config: ConfigService,
  store: ModelArchiveStore,
  lockedModelId?: string,
): Candidate[] {
  const api = config.getApiConfig();
  const providerNames = new Map(api.providers.map((p) => [p.id, p.name] as const));
  const models = flattenModels(api).filter((m) => m.apiKey && m.id && m.model);
  const out: Candidate[] = [];
  for (const model of models) {
    const archive = store.get(model.id);
    if (!archive || !isValidArchive(archive)) continue;
    out.push({
      model,
      archive,
      providerName: providerNames.get(archive.providerId) ?? archive.providerId,
      levelText: availableLevels(model)
        .map((level) => `${level.label}(${level.effort})`)
        .join(' | '),
    });
  }
  if (lockedModelId) {
    // 锁定模式：候选只能是锁定模型；没有档案时返回空，由调用方保留锁定模型
    return out.filter((c) => c.model.id === lockedModelId);
  }
  return out;
}

/** 解析选模 AI 模型（配置项或继承主模型） */
function resolveSelectionModel(
  config: ConfigService,
  models: ModelConfig[],
): ModelConfig | null {
  const app = config.getAppConfig();
  const cfg = app.general?.modelSelector ?? { model: '', reasoningEffort: 'off' };
  const main = models.find((m) => m.id === app.agent.defaultModel) ?? null;
  const configured = (cfg.model ?? '').trim();
  if (!configured || configured === 'inherit') return main;
  return models.find((m) => m.id === configured || m.model === configured) ?? main;
}

/** 回退结果：默认模型/第一个可用模型 + 其默认挡位 */
function fallbackResult(
  config: ConfigService,
  models: ModelConfig[],
  reason: string,
): ModelSelectionResult {
  const app = config.getAppConfig();
  const chosen = models.find((m) => m.id === app.agent.defaultModel) ?? models[0];
  if (!chosen) {
    throw new Error('没有可用模型：请先在设置中添加服务商/模型并填写 API Key');
  }
  const effort = defaultEffort(chosen);
  return {
    modelId: chosen.id,
    reasoningEffort: effort,
    ...(labelFor(chosen, effort) ? { reasoningLabel: labelFor(chosen, effort) } : {}),
    reason,
    fallback: true,
  };
}

/** 锁定模式兜底：模型不变，挡位取模型默认；failed=true 供引擎沿用会话上次挡位 */
function lockedFallback(model: ModelConfig, reason: string): ModelSelectionResult {
  const effort = defaultEffort(model);
  return {
    modelId: model.id,
    reasoningEffort: effort,
    ...(labelFor(model, effort) ? { reasoningLabel: labelFor(model, effort) } : {}),
    reason,
    fallback: true,
    failed: true,
  };
}

/** 由模型 + effort 构造成功结果（effort 非法时回退默认挡位） */
function buildSelection(
  candidate: Candidate,
  effort: string,
  reason: string,
): ModelSelectionResult {
  const levels = availableLevels(candidate.model);
  const safeEffort = levels.some((level) => level.effort === effort)
    ? effort
    : defaultEffort(candidate.model);
  return {
    modelId: candidate.model.id,
    reasoningEffort: safeEffort,
    ...(labelFor(candidate.model, safeEffort)
      ? { reasoningLabel: labelFor(candidate.model, safeEffort) }
      : {}),
    reason: reason.trim().slice(0, 200) || 'AI 选择',
    fallback: safeEffort !== effort,
  };
}

// ============================================================================
// mini-agent 工具
// ============================================================================

const MODEL_TOOLS: UnifiedTool[] = [
  {
    type: 'function',
    function: {
      name: 'list_models',
      description:
        '分页浏览已建档模型，返回模型名 + 一句话简介。模型很多时请用 search_models 或调整 offset 分页。',
      parameters: {
        type: 'object',
        properties: {
          offset: { type: 'number', description: '起始下标，默认 0' },
          limit: { type: 'number', description: '返回数量，默认 200，最大 500' },
        },
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'search_models',
      description:
        '按关键词搜索模型（匹配 id、显示名、API 模型名、服务商、简介），返回模型名 + 一句话简介。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '搜索关键词' },
          offset: { type: 'number', description: '起始下标，默认 0' },
          limit: { type: 'number', description: '返回数量，默认 50，最大 200' },
        },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_model',
      description:
        '读取指定模型的完整档案（评测数据、适用/不适用任务）与可用推理挡位。name 可用模型 id、显示名或 API 模型名。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '模型 id / 显示名 / API 模型名' },
        },
        required: ['name'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'select_model',
      description:
        '提交最终选择：模型 + 推理挡位。modelId 必须来自 list_models/search_models 的候选，reasoningEffort 必须是该模型挡位之一。',
      parameters: {
        type: 'object',
        properties: {
          modelId: { type: 'string', description: '候选模型 id' },
          reasoningEffort: { type: 'string', description: '推理挡位 effort' },
          reason: { type: 'string', description: '不超过 80 字的选择理由' },
        },
        required: ['modelId', 'reasoningEffort'],
      },
    },
  },
];

interface ToolContext {
  candidates: Candidate[];
  /** 一句话简介惰性缓存（1 万模型时避免重复扫描正文） */
  descriptions: Map<string, string>;
}

interface ToolSelection {
  modelId: string;
  reasoningEffort: string;
  reason: string;
}

interface ToolOutcome {
  text: string;
  selection?: ToolSelection;
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(n)));
}

function parsePage(
  args: Record<string, unknown>,
  defaultLimit: number,
  maxLimit: number,
): { offset: number; limit: number } {
  return {
    offset: clampInt(args.offset, 0, Number.MAX_SAFE_INTEGER, 0),
    limit: clampInt(args.limit, 1, maxLimit, defaultLimit),
  };
}

function candidateDescription(ctx: ToolContext, candidate: Candidate): string {
  const cached = ctx.descriptions.get(candidate.model.id);
  if (cached !== undefined) return cached;
  const description = archiveDescription(candidate.archive.markdown) || '（暂无简介）';
  ctx.descriptions.set(candidate.model.id, description);
  return description;
}

function candidateLine(ctx: ToolContext, candidate: Candidate): string {
  const provider = candidate.providerName ? ` (${candidate.providerName})` : '';
  return `- ${candidate.model.name || candidate.model.model} [${candidate.model.id}]${provider} — ${candidateDescription(ctx, candidate)}`;
}

function execList(args: Record<string, unknown>, ctx: ToolContext): ToolOutcome {
  const { offset, limit } = parsePage(args, LIST_DEFAULT_LIMIT, LIST_MAX_LIMIT);
  const total = ctx.candidates.length;
  if (total === 0) return { text: '模型库为空：没有任何已建档模型。' };
  const page = ctx.candidates.slice(offset, offset + limit);
  const header =
    `共 ${total} 个已建档模型；当前 offset=${offset}, limit=${limit}, 返回 ${page.length} 个。` +
    (offset + page.length < total
      ? ' 还有更多，可调整 offset 翻页，或用 search_models 按关键词缩小范围。'
      : '');
  return { text: [header, ...page.map((c) => candidateLine(ctx, c))].join('\n') };
}

function execSearch(args: Record<string, unknown>, ctx: ToolContext): ToolOutcome {
  const query = typeof args.query === 'string' ? args.query.trim() : '';
  if (!query) return { text: 'search_models 需要 query 参数（搜索关键词）。' };
  const lower = query.toLowerCase();
  const matched = ctx.candidates.filter((candidate) =>
    [
      candidate.model.id,
      candidate.model.name,
      candidate.model.model,
      candidate.providerName,
      candidateDescription(ctx, candidate),
    ].some((value) => (value ?? '').toLowerCase().includes(lower)),
  );
  if (matched.length === 0) {
    return { text: `关键词 "${query}" 没有匹配到已建档模型。可用 list_models 浏览全部模型。` };
  }
  const { offset, limit } = parsePage(args, SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT);
  const page = matched.slice(offset, offset + limit);
  const header =
    `关键词 "${query}" 匹配 ${matched.length} 个模型；当前 offset=${offset}, limit=${limit}, 返回 ${page.length} 个。` +
    (offset + page.length < matched.length ? ' 还有更多，可调整 offset 翻页或换更精确的关键词。' : '');
  return { text: [header, ...page.map((c) => candidateLine(ctx, c))].join('\n') };
}

function execRead(args: Record<string, unknown>, ctx: ToolContext): ToolOutcome {
  const raw = typeof args.name === 'string' ? args.name.trim() : '';
  if (!raw) {
    return { text: 'read_model 需要 name 参数（模型 id / 显示名 / API 模型名）。' };
  }
  const lower = raw.toLowerCase();
  const candidate =
    ctx.candidates.find((c) => c.model.id === raw) ??
    ctx.candidates.find((c) => (c.model.name ?? '').toLowerCase() === lower) ??
    ctx.candidates.find((c) => (c.model.model ?? '').toLowerCase() === lower);
  if (!candidate) {
    return { text: `未找到模型 "${raw}"。请用 list_models / search_models 确认 id 或名称。` };
  }
  const body = stripLegacyFrontMatter(candidate.archive.markdown).slice(0, MAX_PER_ARCHIVE_CHARS);
  return {
    text: [
      `--- ${candidate.model.name || candidate.model.model} (id=${candidate.model.id})` +
        (candidate.providerName ? ` 服务商=${candidate.providerName}` : ''),
      `reasoningLevels: ${candidate.levelText}`,
      'archive:',
      body,
    ].join('\n'),
  };
}

function execSelect(args: Record<string, unknown>, ctx: ToolContext): ToolOutcome {
  const modelId = typeof args.modelId === 'string' ? args.modelId.trim() : '';
  const reasoningEffort =
    typeof args.reasoningEffort === 'string' ? args.reasoningEffort.trim() : '';
  const reason = typeof args.reason === 'string' ? args.reason.trim().slice(0, 200) : '';
  const candidate = ctx.candidates.find((c) => c.model.id === modelId);
  if (!candidate) {
    return {
      text: `modelId "${modelId}" 不在候选列表中。modelId 必须来自 list_models/search_models 的返回结果。`,
    };
  }
  const levels = availableLevels(candidate.model);
  if (!levels.some((level) => level.effort === reasoningEffort)) {
    return {
      text:
        `reasoningEffort "${reasoningEffort}" 不在 ${candidate.model.name} 的挡位中。` +
        `可用：${levels.map((level) => `${level.label}(${level.effort})`).join(' | ')}`,
    };
  }
  return {
    text: `已提交选择：${candidate.model.name} (${modelId}) / ${reasoningEffort}。`,
    selection: { modelId, reasoningEffort, reason: reason || 'AI 选择' },
  };
}

/** 执行一次工具调用；未知工具/非法参数返回可读错误文本供模型重试 */
function runModelTool(
  name: string,
  argsText: string,
  ctx: ToolContext,
): ToolOutcome {
  let args: Record<string, unknown> = {};
  if (argsText.trim()) {
    try {
      const parsed = JSON.parse(argsText) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { text: '工具参数必须是 JSON 对象。' };
      }
      args = parsed as Record<string, unknown>;
    } catch {
      return { text: '工具参数不是合法 JSON，请重新调用。' };
    }
  }
  switch (name) {
    case 'list_models':
      return execList(args, ctx);
    case 'search_models':
      return execSearch(args, ctx);
    case 'read_model':
      return execRead(args, ctx);
    case 'select_model':
      return execSelect(args, ctx);
    default:
      return {
        text: `未知工具 "${name}"。可用工具：list_models / search_models / read_model / select_model。`,
      };
  }
}

// ============================================================================
// 选模智能体
// ============================================================================

interface SelectionAgentInput {
  taskText: string;
  candidates: Candidate[];
  selectorModel: ModelConfig;
  models: ModelConfig[];
}

/** 解析选模 AI 的推理挡位配置（与旧实现一致） */
function selectorThinking(config: ConfigService): ThinkingConfig {
  const cfg = config.getAppConfig().general?.modelSelector ?? { model: '', reasoningEffort: 'off' };
  return effortToThinking(cfg.reasoningEffort) as ThinkingConfig;
}

async function runSelectionAgent(
  deps: SelectorDeps,
  input: SelectionAgentInput,
): Promise<ModelSelectionResult> {
  const system =
    loadPromptFileOrNull(deps.env, 'model-selection/select.md')?.trim() || FALLBACK_SELECT_PROMPT;
  const contextChars = Math.max(
    32_000,
    Math.floor((input.selectorModel.inputTokens ?? 128_000) * 3 * 0.6),
  );
  const toolContext: ToolContext = { candidates: input.candidates, descriptions: new Map() };
  const messages: UnifiedMessage[] = [
    { role: 'system', content: system },
    {
      role: 'user',
      content: [
        `任务：\n${input.taskText.slice(0, 4000)}`,
        '请使用工具完成选择：先用 list_models / search_models 获取模型名与简介，再用 read_model 精读候选，最后必须调用 select_model 提交 modelId 与 reasoningEffort。不要用普通文本回答。',
      ].join('\n\n'),
    },
  ];
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), SELECT_TIMEOUT_MS);
  try {
    for (let round = 0; round < MAX_SELECT_ROUNDS; round++) {
      trimMessagesToBudget(messages, contextChars);
      const resp: UnifiedResponse = await deps.llm.complete(
        {
          model: input.selectorModel.model,
          messages,
          tools: MODEL_TOOLS,
          toolChoice: 'auto',
          stream: false,
          max_tokens: SELECT_MAX_TOKENS,
          temperature: 0,
          thinking: selectorThinking(deps.config),
        },
        controller.signal,
      );

      const calls = resp.tool_calls ?? [];
      if (calls.length === 0) {
        // 兼容不支持 function calling 的模型：接受文本 JSON（与旧协议一致）
        const parsed = extractJson(resp.content) as {
          modelId?: unknown;
          reasoningEffort?: unknown;
          reason?: unknown;
        } | null;
        const modelId = typeof parsed?.modelId === 'string' ? parsed.modelId.trim() : '';
        const effort =
          typeof parsed?.reasoningEffort === 'string' ? parsed.reasoningEffort.trim() : '';
        const candidate = input.candidates.find((c) => c.model.id === modelId);
        if (candidate && availableLevels(candidate.model).some((level) => level.effort === effort)) {
          return buildSelection(
            candidate,
            effort,
            typeof parsed?.reason === 'string' ? parsed.reason : '',
          );
        }
        if (round === 0) {
          messages.push({ role: 'assistant', content: resp.content });
          messages.push({
            role: 'user',
            content:
              '请调用 list_models / search_models / read_model / select_model 工具完成任务，不要用普通文本回答。',
          });
          continue;
        }
        break;
      }

      messages.push({ role: 'assistant', content: resp.content ?? '', toolCalls: calls });
      for (const call of calls) {
        const outcome = runModelTool(call.function.name, call.function.arguments, toolContext);
        messages.push({
          role: 'tool',
          toolCallId: call.id,
          name: call.function.name,
          content: outcome.text,
        });
        if (outcome.selection) {
          const candidate = input.candidates.find(
            (c) => c.model.id === outcome.selection?.modelId,
          );
          if (candidate) {
            return buildSelection(
              candidate,
              outcome.selection.reasoningEffort,
              outcome.selection.reason,
            );
          }
        }
      }
    }
  } catch (err) {
    deps.logger.warn('model-selector: 选模智能体失败，回退', {
      error: err instanceof Error ? err.message : String(err),
    });
  } finally {
    clearTimeout(timer);
  }
  return fallbackResult(deps.config, input.models, '选模智能体未完成选择，使用默认模型');
}

/**
 * 锁定模型：只评估任务难度并选择挡位。
 * 不依赖模型档案；AI 失败时返回 failed=true，由引擎沿用会话上次挡位。
 */
async function selectEffortForTask(
  deps: SelectorDeps,
  taskText: string,
  model: ModelConfig,
): Promise<ModelSelectionResult> {
  const levels = availableLevels(model);
  const system =
    loadPromptFileOrNull(deps.env, 'model-selection/effort.md')?.trim() || FALLBACK_EFFORT_PROMPT;
  const user = [
    `任务：\n${taskText.slice(0, 4000)}`,
    `模型：${model.name || model.model}（id=${model.id}）`,
    `可用挡位：\n${levels.map((level) => `- ${level.label}(${level.effort})`).join('\n')}`,
    '只输出 JSON：{"reasoningEffort":"...","reason":"..."}',
  ].join('\n\n');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), EFFORT_TIMEOUT_MS);
  try {
    const resp = await deps.llm.complete(
      {
        model: model.model,
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        stream: false,
        max_tokens: EFFORT_MAX_TOKENS,
        temperature: 0,
        thinking: selectorThinking(deps.config),
      },
      controller.signal,
    );
    const parsed = extractJson(resp.content) as {
      reasoningEffort?: unknown;
      reason?: unknown;
    } | null;
    const rawEffort =
      typeof parsed?.reasoningEffort === 'string' ? parsed.reasoningEffort.trim() : '';
    const effort = levels.some((level) => level.effort === rawEffort)
      ? rawEffort
      : defaultEffort(model);
    const reason =
      typeof parsed?.reason === 'string' && parsed.reason.trim()
        ? parsed.reason.trim().slice(0, 200)
        : 'AI 选择';
    return {
      modelId: model.id,
      reasoningEffort: effort,
      ...(labelFor(model, effort) ? { reasoningLabel: labelFor(model, effort) } : {}),
      reason,
      fallback: effort !== rawEffort,
    };
  } catch (err) {
    deps.logger.warn('model-selector: 挡位评估失败，沿用默认挡位', {
      error: err instanceof Error ? err.message : String(err),
    });
    return lockedFallback(model, '挡位评估失败，沿用模型默认挡位');
  } finally {
    clearTimeout(timer);
  }
}

/** 选择任务主入口 */
export async function selectForTask(
  deps: SelectorDeps,
  input: { taskText: string; lockedModelId?: string },
): Promise<ModelSelectionResult> {
  const models = flattenModels(deps.config.getApiConfig()).filter(
    (m) => m.apiKey && m.id && m.model,
  );
  /** 锁定模型（来自配置，不依赖档案是否存在） */
  const lockedModel = input.lockedModelId
    ? models.find((m) => m.id === input.lockedModelId)
    : undefined;
  if (input.lockedModelId && !lockedModel) {
    return fallbackResult(deps.config, models, '锁定模型已不可用，使用默认模型');
  }
  // 模型已锁定：只评估任务难度并选择挡位（不加载候选档案）
  if (lockedModel) {
    return selectEffortForTask(deps, input.taskText, lockedModel);
  }

  const candidates = buildCandidates(deps.config, deps.store);
  if (candidates.length === 0) {
    return fallbackResult(deps.config, models, '没有已建档模型，使用默认模型');
  }

  const selectorModel = resolveSelectionModel(deps.config, models);
  if (!selectorModel) {
    return fallbackResult(deps.config, models, '选模 AI 不可用，使用默认模型');
  }

  return runSelectionAgent(deps, { taskText: input.taskText, candidates, selectorModel, models });
}
