// src/modules/model-archive/generator.ts
// 建档智能体：用"正在配置的那个模型"作为小型 ReAct 智能体抓取 Artificial Analysis 数据。
// 工具仅 web + run_code（PTC 代码内只允许 web）；过程事件流式回调给设置弹窗。
// 运行约束：最多 200 轮工具调用、不设总时长；max_tokens 与工具结果预算按模型上下文/输出窗口。

import type {
  ConfigService,
  Environment,
  Logger,
  ProviderConfig,
  ServiceRegistry,
} from '../../core/types';
import { ServiceNames } from '../../core/types';
import { loadPromptFileOrNull } from '../context/prompt-loader';
import type { LLMRouter, ToolRegistry } from '../contracts';
import type {
  ModelConfig as RequestModelConfig,
  UnifiedMessage,
  UnifiedTool,
  UnifiedToolCall,
} from '../llm/types';
import type { ToolContext, ToolResult } from '../tools/types';
import { normalizeArchiveText, stripLegacyFrontMatter } from './store';
import type { ArchiveGenerateInput, ArchiveGenEvent, ModelArchive } from './types';

/** 工具循环最大轮数（用户确认：最多 200 轮，不设总时长） */
const MAX_TOOL_ROUNDS = 200;
/** max_tokens 缺省与上下限（按模型输出窗口透传，避免 4096 截断） */
const DEFAULT_MAX_OUTPUT_TOKENS = 32_768;
const MIN_MAX_OUTPUT_TOKENS = 4_096;
const MAX_MAX_OUTPUT_TOKENS = 131_072;
/** 上下文窗口缺省与上下限（用于工具结果/历史预算） */
const DEFAULT_CONTEXT_WINDOW = 200_000;
const MIN_CONTEXT_WINDOW = 32_000;
const MAX_CONTEXT_WINDOW = 2_000_000;
/** 过程事件节流间隔 */
const EVENT_FLUSH_MS = 300;
/** 历史预算裁剪时保留最近 N 条工具结果完整 */
const RECENT_TOOL_MESSAGES_KEEP = 4;
/** 被裁剪的工具结果保留字符数 */
const TRIM_TOOL_MESSAGE_CHARS = 2_000;
/** 前端折叠卡展示的工具参数/结果上限 */
const TOOL_ARGS_PREVIEW_CHARS = 2_000;
const TOOL_RESULT_PREVIEW_CHARS = 4_000;

interface GeneratorDeps {
  config: ConfigService;
  env: Environment;
  llm: LLMRouter;
  logger: Logger;
  services: ServiceRegistry;
}

interface AccumulatedToolCall {
  id: string;
  name: string;
  args: string;
}

function textOfResult(result: ToolResult): string {
  return result.content
    .filter((c): c is { type: 'text'; text: string } => c.type === 'text')
    .map((c) => c.text)
    .join('\n')
    .trim();
}

function clampInt(value: number | undefined, min: number, max: number, fallback: number): number {
  if (value == null || !Number.isFinite(value)) return fallback;
  return Math.max(min, Math.min(max, Math.floor(value)));
}

/** 从模型输出中提取完整 Markdown 档案（纯正文，无 front-matter） */
export function extractArchiveMarkdown(text: string): string | null {
  const normalized = text.replace(/\r\n/g, '\n').trim();
  if (!normalized) return null;

  /** 取最后一个匹配 fence 的代码块正文 */
  const lastFenced = (fencePattern: string): string | null => {
    const re = new RegExp(fencePattern, 'gi');
    let match: RegExpExecArray | null;
    let lastStart = -1;
    while ((match = re.exec(normalized)) !== null) {
      lastStart = match.index;
      if (match[0].length === 0) re.lastIndex++;
    }
    if (lastStart < 0) return null;
    const contentStart = normalized.indexOf('\n', lastStart);
    if (contentStart < 0) return null;
    const end = normalized.lastIndexOf('```');
    if (end <= contentStart) return null;
    const body = stripLegacyFrontMatter(normalized.slice(contentStart + 1, end));
    return body || null;
  };

  // 1) 最后一个 markdown / md 代码块
  const explicit = lastFenced('```(?:markdown|md)\\s*');
  if (explicit) return explicit;
  // 2) 任意代码块兜底
  const generic = lastFenced('```[\\w-]*\\s*');
  if (generic) return generic;
  // 3) 整段就是档案（没有代码块）：至少 500 字符才视为正文，避免把计划/解释当档案
  const whole = stripLegacyFrontMatter(normalized);
  return whole.length >= 500 ? whole : null;
}

/** 估算单条消息字符量 */
function messageChars(message: UnifiedMessage): number {
  const content = typeof message.content === 'string' ? message.content : '';
  const thinking = message.thinking ?? '';
  const toolArgs = (message.toolCalls ?? []).reduce(
    (sum, call) => sum + (call.function.arguments?.length ?? 0),
    0,
  );
  return content.length + thinking.length + toolArgs;
}

/**
 * 按上下文预算裁剪历史：从最早的工具结果开始截断，保留最近几轮完整。
 * 防止 200 轮深度检索把上下文撑爆。
 */
export function trimMessagesToBudget(messages: UnifiedMessage[], budgetChars: number): void {
  let total = messages.reduce((sum, message) => sum + messageChars(message), 0);
  if (total <= budgetChars) return;
  const toolIndexes = messages
    .map((message, index) => (message.role === 'tool' ? index : -1))
    .filter((index) => index >= 0);
  const keep = new Set(toolIndexes.slice(-RECENT_TOOL_MESSAGES_KEEP));
  for (const index of toolIndexes) {
    if (total <= budgetChars) break;
    if (keep.has(index)) continue;
    const message = messages[index];
    const content = typeof message.content === 'string' ? message.content : '';
    if (content.length <= TRIM_TOOL_MESSAGE_CHARS) continue;
    const replaced = `${content.slice(0, TRIM_TOOL_MESSAGE_CHARS)}\n…（已截断以适配上下文）`;
    total -= content.length - replaced.length;
    messages[index] = { ...message, content: replaced };
  }
}

/** 内置兜底提示词（外部提示词缺失时仍可工作） */
const FALLBACK_PROMPT = `你是 MOSS 的模型建档智能体。你的任务是深度研究 Artificial Analysis（artificialanalysis.ai）公开榜单，为指定模型建立一份完整 Markdown 档案。

## 检索要求
1. 使用 web 工具（mode=search/fetch）抓取：
   - https://artificialanalysis.ai/leaderboards/models（总榜）
   - 该模型的详情页 https://artificialanalysis.ai/models/<slug>
   - 详情页中能找到的所有分榜/benchmark 页面
2. 循环补充检索，直到对模型的能力、成本、速度、上下文、适用/不适用场景有足够证据；不要浅尝辄止。
3. 可以使用 run_code 处理抓取到的长文本或表格（代码内只能调用 web 工具）。
4. 只记录页面上真实存在的数据；找不到该模型时在正文中明确写“AA 未找到该模型”，不得编造。

## 质量红线
- 优势只能描述模型能力、评测表现、可验证的行为特征（例如 "SWE-bench Verified 78.5"、"长上下文 1M 下检索衰减较小"）。
- 严禁把 "MIT 开源 / 公司背景 / 部署方式 / 许可证 / 是否免费" 等与模型能力无关的信息写进优势或适用任务。
- 适用/不适用任务必须在正文中给出证据（AA 数据或可验证行为）；没有证据不要写。
- AA 未收录的指标写 "未收录"，不得编造。

## 输出格式
最终只输出一个完整 Markdown 代码块（纯正文，不要 front-matter、不要 JSON），不要输出额外解释：

\`\`\`markdown
# 模型名

## 1. 定位与总览
## 2. Artificial Analysis 榜单表现
## 3. 分维度能力
## 4. 适用任务
## 5. 不适用任务
## 6. 优势
## 7. 限制与风险
## 8. 使用建议
## 9. 数据来源
\`\`\``;

/** 构造临时请求模型配置（无需模型已写入 api.json） */
function buildRequestModel(provider: ProviderConfig, apiModel: string): RequestModelConfig {
  return {
    format: provider.format,
    endpoint: provider.endpoint,
    apiKey: provider.apiKey,
    model: apiModel,
    thinking: { enabled: false },
  };
}

/**
 * 建档智能体主入口。
 * @returns 归一化后的档案（markdown 为完整文档；modelId 为 input.modelId 或临时 pending_ 前缀）
 */
export async function generateArchive(
  deps: GeneratorDeps,
  input: ArchiveGenerateInput,
  onEvent: (event: ArchiveGenEvent) => void,
  signal: AbortSignal,
): Promise<ModelArchive> {
  const provider = deps.config.getApiConfig().providers.find((p) => p.id === input.providerId);
  if (!provider) throw new Error('服务商不存在，请先保存服务商');
  if (!provider.apiKey) throw new Error('该服务商的 API Key 为空，无法调用模型建档');
  if (!input.apiModel.trim()) throw new Error('模型 id 不能为空');

  const registry = deps.services.tryResolve<ToolRegistry>(ServiceNames.TOOL_REGISTRY);
  if (!registry) throw new Error('工具注册表不可用，无法启动建档智能体');

  const schemas = registry.listSchemas().filter((t) => t.name === 'web' || t.name === 'run_code');
  if (!schemas.some((s) => s.name === 'web')) {
    throw new Error(
      'web 工具未启用，无法抓取 Artificial Analysis 榜单（请在设置 → 工具中启用 web）',
    );
  }
  if (schemas.length === 0) throw new Error('web / run_code 工具未启用，无法启动建档智能体');
  const tools: UnifiedTool[] = schemas.map((s) => ({
    type: 'function',
    function: {
      name: s.name,
      description: s.description,
      parameters: s.inputSchema,
    },
  }));

  const basePrompt = loadPromptFileOrNull(deps.env, 'model-archive/generate.md')?.trim();
  const templatePrompt = loadPromptFileOrNull(deps.env, 'model-archive/template.md')?.trim();
  const system = [basePrompt || FALLBACK_PROMPT, templatePrompt ? `\n\n${templatePrompt}` : '']
    .join('')
    .trim();
  const userLines = [
    `需要建档的模型：${input.modelName?.trim() || input.apiModel}`,
    `API 模型名：${input.apiModel}`,
    ...(input.userNote?.trim() ? [`用户补充说明：${input.userNote.trim()}`] : []),
  ];

  const messages: UnifiedMessage[] = [
    { role: 'system', content: system },
    { role: 'user', content: userLines.join('\n') },
  ];

  const controller = new AbortController();
  const onOuterAbort = (): void => controller.abort();
  signal.addEventListener('abort', onOuterAbort, { once: true });
  const model = buildRequestModel(provider, input.apiModel);
  const contextWindow = clampInt(
    input.contextWindowTokens,
    MIN_CONTEXT_WINDOW,
    MAX_CONTEXT_WINDOW,
    DEFAULT_CONTEXT_WINDOW,
  );
  const requestedMaxOutput = clampInt(
    input.maxOutputTokens,
    MIN_MAX_OUTPUT_TOKENS,
    MAX_MAX_OUTPUT_TOKENS,
    DEFAULT_MAX_OUTPUT_TOKENS,
  );
  // 输出窗口不能挤占全部上下文：至少给输入留 8k tokens
  const maxOutputTokens = Math.min(
    requestedMaxOutput,
    Math.max(MIN_MAX_OUTPUT_TOKENS, contextWindow - 8_000),
  );
  // 输入预算 = 上下文窗口 - 输出窗口；按 1 token ≈ 3 字符保守估计
  const inputBudgetTokens = Math.max(8_000, contextWindow - maxOutputTokens);
  const contextChars = Math.max(32_000, Math.floor(inputBudgetTokens * 3 * 0.9));

  // 过程事件节流：thinking/text 分片累积后按时间窗口 flush，避免逐 token 刷屏
  let thinkingBuffer = '';
  let textBuffer = '';
  let lastFlush = 0;
  const flush = (force = false): void => {
    const now = Date.now();
    if (!force && now - lastFlush < EVENT_FLUSH_MS) return;
    lastFlush = now;
    if (thinkingBuffer) {
      onEvent({ type: 'thinking', text: thinkingBuffer });
      thinkingBuffer = '';
    }
    if (textBuffer) {
      onEvent({ type: 'text', text: textBuffer });
      textBuffer = '';
    }
  };

  try {
    let emptyOutputRetries = 0;
    for (let round = 0; round < MAX_TOOL_ROUNDS; round++) {
      trimMessagesToBudget(messages, contextChars);
      const request = {
        model: input.apiModel,
        messages,
        tools,
        toolChoice: 'auto' as const,
        stream: true,
        max_tokens: maxOutputTokens,
      };
      let assistantText = '';
      let assistantThinking = '';
      const toolCalls = new Map<number, AccumulatedToolCall>();

      const stream = deps.llm.streamWithConfig
        ? deps.llm.streamWithConfig(model, request, controller.signal)
        : deps.llm.stream({ ...request, model: input.apiModel }, controller.signal);

      for await (const delta of stream) {
        if (controller.signal.aborted) break;
        switch (delta.type) {
          case 'thinking':
            assistantThinking += delta.text;
            thinkingBuffer += delta.text;
            flush();
            break;
          case 'text':
            assistantText += delta.text;
            textBuffer += delta.text;
            flush();
            break;
          case 'tool_call': {
            const existing = toolCalls.get(delta.index) ?? {
              id: delta.toolCallId,
              name: delta.name,
              args: '',
            };
            if (delta.toolCallId) existing.id = delta.toolCallId;
            if (delta.name) existing.name = delta.name;
            existing.args += delta.argumentsDelta ?? '';
            toolCalls.set(delta.index, existing);
            break;
          }
          case 'error':
            throw new Error(delta.message);
          default:
            break;
        }
      }
      flush(true);
      if (controller.signal.aborted) throw new Error('已取消');

      if (toolCalls.size === 0) {
        // 无工具调用：先尝试提取最终 Markdown 档案
        const markdown = extractArchiveMarkdown(assistantText);
        if (!markdown) {
          // 模型可能只说了“我将检索/以下是计划”就停下：拉回继续检索，而不是直接失败
          if (emptyOutputRetries < 3) {
            emptyOutputRetries++;
            messages.push({ role: 'assistant', content: assistantText });
            messages.push({
              role: 'user',
              content:
                '当前输出不是完整 Markdown 档案。请继续使用 web 工具深入检索 Artificial Analysis，' +
                '并按模板输出一个完整 Markdown 档案（纯正文，不要 front-matter/JSON）；不要只输出计划或解释。',
            });
            continue;
          }
          throw new Error('模型未按模板输出完整 Markdown 档案；请重试，或手动填写');
        }
        const archive = normalizeArchiveText(markdown, {
          modelId: input.modelId?.trim() || `pending_${Date.now()}`,
          providerId: input.providerId,
          apiModel: input.apiModel,
          modelName: input.modelName?.trim() || input.apiModel,
          source: 'ai',
        });
        if (!archive) {
          throw new Error('Markdown 档案正文为空；请重试或手动填写');
        }
        return archive;
      }

      // 记录 assistant 的工具调用消息
      const calls: UnifiedToolCall[] = Array.from(toolCalls.values()).map((c) => ({
        id: c.id || `call_${Math.random().toString(36).slice(2, 10)}`,
        type: 'function',
        function: { name: c.name, arguments: c.args },
      }));
      messages.push({
        role: 'assistant',
        content: assistantText,
        ...(assistantThinking ? { thinking: assistantThinking } : {}),
        toolCalls: calls,
      });

      // 逐个执行工具
      for (const call of calls) {
        if (controller.signal.aborted) throw new Error('已取消');
        let args: unknown = {};
        try {
          args = call.function.arguments ? JSON.parse(call.function.arguments) : {};
        } catch {
          args = {};
        }
        const argPreview = JSON.stringify(args).slice(0, TOOL_ARGS_PREVIEW_CHARS);
        onEvent({ type: 'tool-start', tool: call.function.name, args: argPreview });

        const baseCtx: ToolContext = {
          sessionId: `model_archive_${input.providerId}`,
          cwd: deps.env.dataDir,
          toolCallId: call.id,
          emit: () => {},
          logger: deps.logger,
          services: deps.services,
          signal: controller.signal,
          // 用户主动点击生成，工具只读/受限：跳过内部二次确认
          permissionDecision: 'allowed',
        };

        let result: ToolResult;
        try {
          if (call.function.name === 'run_code') {
            const webOnlyCtx: ToolContext = {
              ...baseCtx,
              toolAllowlist: ['web'],
              invokeTool: async (name, nestedArgs, opts) => {
                if (name !== 'web') {
                  return {
                    content: [{ type: 'text', text: '模型建档智能体只允许在代码内调用 web 工具' }],
                    isError: true,
                  };
                }
                return registry.execute('web', nestedArgs, {
                  ...baseCtx,
                  toolCallId: opts?.callId ?? call.id,
                  signal: opts?.signal ?? controller.signal,
                });
              },
            };
            result = await registry.execute('run_code', args, webOnlyCtx);
          } else if (call.function.name === 'web') {
            result = await registry.execute('web', args, baseCtx);
          } else {
            result = {
              content: [{ type: 'text', text: `不允许的工具：${call.function.name}` }],
              isError: true,
            };
          }
        } catch (err) {
          result = {
            content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }],
            isError: true,
          };
        }

        const output = textOfResult(result);
        onEvent({
          type: 'tool-result',
          tool: call.function.name,
          text: output.slice(0, TOOL_RESULT_PREVIEW_CHARS),
          ...(result.isError ? { isError: true } : {}),
        });
        messages.push({
          role: 'tool',
          toolCallId: call.id,
          name: call.function.name,
          content: output.slice(0, contextChars) || '(empty)',
        });
      }
    }
    throw new Error(
      `建档智能体达到最大工具轮数（${MAX_TOOL_ROUNDS}），仍未输出最终档案；请重试或手动编辑`,
    );
  } finally {
    signal.removeEventListener('abort', onOuterAbort);
  }
}
