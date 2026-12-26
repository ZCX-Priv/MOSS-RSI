// src/core/config-schema.ts
// 配置 zod schema 的独立模块（只在需要校验时动态 import）。
//
// 为什么独立：zod v4 打包后约 729KB，若被 config-service 静态 import，会进入
// 启动静态闭包，在 0.8GHz 单核机器上是数百毫秒到秒级的解析/求值成本。
// config-service 启动期走「快速默认值合并」路径，本模块只在配置文件变更、
// 后台校验、PATCH 写入时按需加载。

import { z } from 'zod';

import { toolConfigEntries } from '../modules/tools/manifest';
import type { ConfigFieldSchema, ToolConfigManifest } from '../modules/tools/types';

/** zod v4 的 ZodRawShape 是只读映射，内部构建/校验用可写别名 */
type ZodShape = Record<string, z.ZodTypeAny>;

// ============================================================================
// 工具配置 schema（从 tool.json 的 config 段构建）
// ============================================================================

/**
 * 从 tool.json 的 config 段构建 zod shape。
 * - enabled 字段自动注入 boolean（所有工具都有）
 * - 其他字段从 config.schema 获取约束，或从 defaults 值类型推断
 * - 所有字段带 .default(默认值)：旧 config.json 缺新增字段时自动补全
 */
export function buildConfigShape(config: ToolConfigManifest): ZodShape {
  const shape: ZodShape = {};
  shape.enabled = z.boolean().default(true);
  for (const [key, val] of Object.entries(config.defaults)) {
    if (key === 'enabled') continue;
    const fieldSchema = config.schema?.[key];
    if (fieldSchema) {
      shape[key] = buildZodField(fieldSchema).default(val);
    } else {
      shape[key] = inferZodFromValue(val).default(val);
    }
  }
  // 通用行为字段：未在工具 config 中声明时也注入 optional，避免 PATCH 写入被 strip
  if (!('requireConfirmation' in shape)) {
    shape.requireConfirmation = z.boolean().optional();
  }
  return shape;
}

function buildZodField(field: ConfigFieldSchema): z.ZodTypeAny {
  switch (field.type) {
    case 'boolean':
      return z.boolean();
    case 'integer': {
      let s = z.number().int();
      if (field.min !== undefined) s = s.min(field.min);
      if (field.max !== undefined) s = s.max(field.max);
      return s;
    }
    case 'enum': {
      const values = (field.options ?? []).map((item) => item.value).filter(Boolean);
      if (values.length === 0) return z.string();
      return z.enum(values as [string, ...string[]]);
    }
    case 'string':
      return z.string();
    default:
      return z.unknown();
  }
}

function inferZodFromValue(val: unknown): z.ZodTypeAny {
  if (typeof val === 'boolean') return z.boolean();
  if (typeof val === 'number') return z.number();
  if (typeof val === 'string') return z.string();
  return z.unknown();
}

/**
 * 校验工具 config 补丁（PATCH /api/tools/:name 的 config 字段用）。
 * 字段 key 必须在 shape 声明集合内，未知字段报错；值类型用对应 zod 字段校验。
 */
export function validateToolConfigPatch(
  shape: ZodShape,
  patch: Record<string, unknown>,
): { ok: true } | { ok: false; error: string } {
  for (const [key, value] of Object.entries(patch)) {
    if (key === 'requireConfirmation' && !(key in shape)) {
      if (typeof value !== 'boolean') {
        return {
          ok: false,
          error: 'Invalid value for field "requireConfirmation": expected boolean',
        };
      }
      continue;
    }
    const field = shape[key];
    if (!field) {
      return { ok: false, error: `Unknown config field "${key}"` };
    }
    const r = field.safeParse(value);
    if (!r.success) {
      const issue = r.error.issues[0];
      return {
        ok: false,
        error: `Invalid value for field "${key}": ${issue?.message ?? 'invalid'}`,
      };
    }
  }
  return { ok: true };
}

/** 构建 tools Zod schema（每个工具字段 .default() + passthrough 允许多余字段） */
function buildToolsSchema() {
  const shape: ZodShape = {};
  for (const { name, config } of toolConfigEntries()) {
    if (!config) {
      shape[name] = z.unknown().optional();
      continue;
    }
    const spec = z.object(buildConfigShape(config));
    shape[name] = spec.default({ ...config.defaults });
  }
  return z.object(shape).passthrough();
}

// ============================================================================
// 应用配置 schema
// ============================================================================

const logLevelSchema = z.enum(['debug', 'info', 'warn', 'error', 'fatal']);

const thinkingLevelSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  effort: z.string().min(1),
});

const providerThinkingSchema = z.object({
  enabled: z.boolean(),
  effort: z.string().optional(),
  label: z.string().optional(),
  budgetTokens: z.number().int().positive().optional(),
});

const providerModelConfigSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  model: z.string(),
  thinking: providerThinkingSchema,
  contextWindow: z.string().optional(),
  inputTokens: z.number().int().positive().optional(),
  outputTokens: z.number().int().positive().optional(),
  temperature: z.number().min(0).max(2).optional(),
  topP: z.number().min(0).max(1).optional(),
  topK: z.number().int().min(0).max(100).optional(),
  thinkingLevels: z.array(thinkingLevelSchema).optional(),
});

const providerServiceSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  type: z.literal('file-storage'),
  endpoint: z.string(),
  apiKey: z.string(),
  maxQuota: z.number().positive().optional(),
  quotaUnit: z.enum(['MB', 'GB', 'TB']).optional(),
});

const providerConfigSchema = z.object({
  id: z.string().min(1),
  name: z.string(),
  format: z.enum(['openai-chat', 'openai-responses', 'anthropic', 'gemini']),
  endpoint: z.string(),
  apiKey: z.string(),
  balanceUrl: z.string().optional(),
  modelsUrl: z.string().optional(),
  icon: z.string().optional(),
  services: z.array(providerServiceSchema).optional(),
  models: z.array(providerModelConfigSchema).default([]),
});

const fileHistorySchema = z.object({
  enabled: z.boolean(),
  maxBackupsPerFile: z.number().int().min(1).max(100),
  transcriptEnabled: z.boolean(),
  backupRetentionDays: z.number().int().min(0).max(365),
});

// filesys：内层字段全部 .default() —— 旧 config.json 缺失时自动补全而非整体校验失败
const filesysSchema = z.object({
  roots: z.array(z.string()).default([]),
  cacheMaxBytes: z
    .number()
    .int()
    .positive()
    .default(64 * 1024 * 1024),
  cacheMaxEntries: z.number().int().positive().default(2048),
  cacheMaxFileBytes: z
    .number()
    .int()
    .positive()
    .default(4 * 1024 * 1024),
  terminalWatch: z
    .object({
      enabled: z.boolean().default(true),
      maxFiles: z.number().int().positive().default(4000),
      timeoutMs: z.number().int().positive().default(3000),
      totalTimeoutMs: z.number().int().positive().default(600),
    })
    .prefault({}),
});

// safety：统一权限决策配置（内层全 .default() 自愈，旧 config.json 缺字段自动补全）
const safetySchema = z.object({
  defaultMode: z.enum(['ask', 'auto', 'skip']).default('ask'),
  confirmTimeoutMinutes: z.number().int().min(0).max(1440).default(5),
  blockDangerousCommands: z.boolean().default(true),
  cautionPolicy: z.enum(['ask', 'deny']).default('ask'),
  rules: z
    .object({
      allow: z.array(z.string()).default([]),
      deny: z.array(z.string()).default([]),
      ask: z.array(z.string()).default([]),
    })
    .prefault({}),
  protectedPaths: z.array(z.string()).default(['~/.ssh', '~/.gnupg', '~/.aws']),
  // 自动审查（auto 档的第二模型审查）：内层全默认自愈
  review: z
    .object({
      enabled: z.boolean().default(true),
      model: z.string().default(''),
      reasoningEffort: z.string().default('off'),
      sensitivity: z.enum(['low', 'medium', 'high']).default('medium'),
      timeoutMs: z.number().int().min(1000).max(300000).default(30000),
      onReviewFailure: z.enum(['ask', 'deny']).default('ask'),
      cacheTtlMs: z.number().int().min(0).max(3600000).default(60000),
      maxIntentChars: z.number().int().min(200).max(20000).default(4000),
    })
    .prefault({}),
});

// logs：日志系统配置（内层全 .default() 自愈；外层 .prefault({}) 使旧 config.json 缺段自动补全）
const logsSchema = z.object({
  level: logLevelSchema.default('info'),
  retentionDays: z.number().int().min(1).max(365).default(14),
  maxFileMb: z.number().min(1).max(100).default(10),
});

// context：上下文引擎配置（压缩/自愈/遥测）
const contextSchema = z.object({
  compaction: z
    .object({
      enabled: z.boolean().default(true),
      compactRatio: z.number().min(0.5).max(0.95).default(0.8),
      tailKeepRatio: z.number().min(0.05).max(0.5).default(0.16),
      summaryMaxTokens: z.number().int().positive().default(8192),
      summaryTimeoutMs: z.number().int().min(5000).max(600000).default(120000),
      minFoldTokens: z.number().int().positive().default(400),
      summaryModel: z.string().default('inherit'),
      maxShrinkRatio: z.number().min(0.1).max(0.95).default(0.5),
      minCompactMessages: z.number().int().min(2).max(100).default(4),
      cooldownGrowthTokens: z.number().int().min(0).default(2000),
      cooldownMs: z.number().int().min(0).default(60000),
      cooldownGrowthMinTokens: z.number().int().min(0).default(8000),
      cooldownGrowthWindowRatio: z.number().min(0).max(0.5).default(0.02),
      maxContextRatio: z.number().min(0.3).max(0.95).default(0.75),
      emergencyRatio: z.number().min(0.5).max(1).default(0.95),
      growthNudgeTokens: z.number().int().min(1000).max(500000).default(50000),
      recentZoneTokens: z.number().int().min(1000).max(500000).default(50000),
      maxSummaryInputTokens: z.number().int().min(10000).max(1000000).default(200000),
      nudgeEnabled: z.boolean().default(true),
      toolResultMaxBytes: z
        .number()
        .int()
        .min(16 * 1024)
        .max(2 * 1024 * 1024)
        .default(200 * 1024),
    })
    .prefault({}),
  healer: z
    .object({
      enabled: z.boolean().default(true),
      toolNameFuzzy: z.boolean().default(true),
      schemaFix: z.boolean().default(true),
    })
    .prefault({}),
  telemetry: z
    .object({
      enabled: z.boolean().default(true),
    })
    .prefault({}),
  rules: z
    .object({
      enabled: z.boolean().default(true),
      maxAlwaysTokens: z.number().int().positive().default(4000),
      maxInjectPerSession: z.number().int().positive().min(1).max(100).default(20),
    })
    .prefault({}),
  hooks: z
    .object({
      enabled: z.boolean().default(true),
      defaultTimeout: z.number().int().positive().default(10000),
    })
    .prefault({}),
  memory: z
    .object({
      enabled: z.boolean().default(true),
      distillModel: z.string().default('inherit'),
      distillMinMessages: z.number().int().min(1).max(100).default(6),
      recallTopK: z.number().int().min(1).max(50).default(5),
      recallTokenBudget: z.number().int().positive().default(2000),
      l1ImportanceThreshold: z.number().min(0).max(1).default(0.75),
      l1MaxEntries: z.number().int().min(1).max(100).default(20),
      recallInsightWeight: z.number().min(0).max(10).default(2.0),
      recallTagWeight: z.number().min(0).max(10).default(1.5),
      recallVerbatimWeight: z.number().min(0).max(10).default(1.0),
      recallRecencyHalfLifeDays: z.number().min(1).max(3650).default(30),
      recallPinnedBoost: z.number().min(1).max(10).default(1.15),
      recallDedupThreshold: z.number().min(0).max(1).default(0.8),
      recallMinScoreRatio: z.number().min(0).max(1).default(0.25),
      recallMaxPerRoom: z.number().int().min(0).max(100).default(0),
    })
    .prefault({}),
  imageOptimization: z
    .object({
      enabled: z.boolean().default(true),
      maxEdgePx: z.number().int().min(256).max(8192).default(1568),
      quality: z.number().int().min(1).max(100).default(82),
      format: z.enum(['auto', 'png', 'jpeg', 'webp']).default('auto'),
      lossless: z.boolean().default(false),
      maxInlineBytesPerImage: z
        .number()
        .int()
        .min(0)
        .default(1024 * 1024),
      skipBelowBytes: z
        .number()
        .int()
        .min(0)
        .default(64 * 1024),
      maxTotalImageBytes: z
        .number()
        .int()
        .min(0)
        .default(4 * 1024 * 1024),
    })
    .prefault({}),
  thinking: z
    .object({
      replayOpenAICompat: z.boolean().default(false),
    })
    .prefault({}),
  pressureReminder: z
    .object({
      enabled: z.boolean().default(true),
      ratio: z.number().min(0.1).max(0.95).default(0.5),
      growthTokens: z.number().int().min(0).default(8000),
      bandStep: z.number().min(0.01).max(1).default(0.1),
    })
    .prefault({}),
  // 工具结果摘要（默认关闭）：开启后工具结果先由摘要模型压缩，再写入会话供主模型使用
  toolResultSummary: z
    .object({
      enabled: z.boolean().default(false),
      model: z.string().default(''),
      reasoningEffort: z.string().default('off'),
      minChars: z.number().int().min(0).max(100_000).default(400),
    })
    .prefault({}),
  location: z
    .object({
      enabled: z.boolean().default(true),
      endpoints: z
        .array(z.string().min(1))
        .min(1)
        .max(4)
        .default(['https://ipapi.co/json/', 'https://ipinfo.io/json']),
      timeoutMs: z.number().int().min(200).max(10_000).default(1500),
      cacheTtlHours: z.number().int().min(1).max(720).default(24),
    })
    .prefault({}),
  maxRequestBytes: z
    .number()
    .int()
    .min(262144)
    .max(67108864)
    .default(8 * 1024 * 1024),
});

/** PTC（工具调用程序 + Intelligent UI）配置 */
const ptcSchema = z.object({
  enabled: z.boolean().default(true),
  uiEnabled: z.boolean().default(true),
  /** 是否允许内嵌页面 / 智能界面引用外部 CDN 资源 */
  allowCdn: z.boolean().default(true),
  timeoutMs: z.number().int().min(1_000).max(600_000).default(120_000),
  maxCodeChars: z.number().int().min(1_000).max(200_000).default(20_000),
  maxParallelSubCalls: z.number().int().min(1).max(32).default(10),
  /** 超级PTC：放开 import / fetch / 真实 env / Bun 等完全体能力 */
  fullAccess: z.boolean().default(false),
  /** 最大嵌套层数（顶层算第 1 层；0 = 不限制） */
  maxNestedDepth: z.number().int().min(0).max(32).default(2),
  /** 同时运行的 run_code 子进程上限（0 = 不限制） */
  maxConcurrentPrograms: z.number().int().min(0).max(32).default(4),
});

/** 通用设置（UI「通用」页的后端项） */
const generalSchema = z
  .object({
    // 自动生成标题：新会话首轮结束后用模型生成一次标题
    autoTitle: z
      .object({
        enabled: z.boolean().default(true),
        /** 标题模型 id；'' = 继承主模型 */
        model: z.string().default(''),
        /** 推理挡位：off/none 关闭思考，其余 effort 透传 provider */
        reasoningEffort: z.string().default('off'),
      })
      .prefault({}),
    // 思维链翻译：切换到译文时按需翻译为 WebUI 当前语言
    thinkingTranslation: z
      .object({
        /** 主开关（默认关） */
        enabled: z.boolean().default(false),
        /** 主代理思维链翻译（主开关开启后生效） */
        main: z.boolean().default(true),
        /** 子代理思维链翻译（主开关开启后生效） */
        subagent: z.boolean().default(true),
        /** 翻译模型 id；'' = 继承主模型 */
        model: z.string().default(''),
        /** 推理挡位：off/none 关闭思考，其余 effort 透传 provider */
        reasoningEffort: z.string().default('off'),
      })
      .prefault({}),
    // 自动选择模型：选模 AI 直接阅读全部已建档候选并选择模型 + 推理挡位
    modelSelector: z
      .object({
        /** 选模 AI 模型 id；'' = 继承主模型 */
        model: z.string().default(''),
        /** 推理挡位：off/none 关闭思考，其余 effort 透传 provider */
        reasoningEffort: z.string().default('off'),
      })
      .prefault({}),
  })
  .prefault({});

export const appConfigSchema = z.object({
  version: z.number().int().positive(),
  server: z.object({
    host: z.string(),
    port: z.number().int().min(1).max(65535),
    autoPort: z.boolean(),
    locale: z.string().optional(),
  }),
  daemon: z.object({
    enabled: z.boolean(),
  }),
  /** 多形态 UI 配置：默认启动 UI（未设置时由启动路由按环境自动选择）。 */
  ui: z
    .object({
      default: z.enum(['tui', 'gui', 'webui']).optional(),
    })
    .prefault({}),
  /** 通用设置（自动生成标题等） */
  general: generalSchema,
  /** 电源策略：preventSleep=true 阻止系统睡眠（缺省关闭；旧配置缺此段时按默认值补齐） */
  power: z
    .object({
      preventSleep: z.boolean().default(false),
    })
    .prefault({}),
  logs: logsSchema.prefault({}),
  update: z.object({
    autoCheck: z.boolean(),
    channel: z.enum(['stable', 'beta']),
    checkIntervalHours: z.number().int().min(1),
  }),
  agent: z.object({
    defaultModel: z.string(),
    maxTokens: z.number().int().positive(),
    maxTurns: z.number().int().min(0),
    llmStreamIdleTimeoutMs: z.number().int().min(30_000).max(3_600_000).optional(),
    workingDirectory: z.string(),
    /** 同轮只读工具最大并行数（1 = 串行；缺省 4） */
    maxParallelTools: z.number().int().min(1).max(8).default(4),
    /** 同时运行的 agent run 上限（缺省按内存自适应） */
    maxConcurrentRuns: z.number().int().min(1).max(16).optional(),
    /** 同轮并发子代理上限（0 = 不限制；缺省 4） */
    maxConcurrentSubagents: z.number().int().min(0).max(32).default(4),
    /** 子代理最大嵌套层级（0=不限制；1=只能派发一层；2=主→子→孙；缺省 2） */
    maxSubagentDepth: z.number().int().min(0).max(32).default(2),
    /** 同前缀首请求缓存预热屏障（默认开） */
    cacheWarmup: z
      .object({
        enabled: z.boolean().default(true),
        timeoutMs: z.number().int().min(500).max(60_000).default(8000),
        warmedTtlMs: z.number().int().min(10_000).max(86_400_000).default(1_800_000),
        settleMs: z.number().int().min(0).max(10_000).default(300),
      })
      .prefault({}),
    ptc: ptcSchema.default({
      enabled: true,
      uiEnabled: true,
      allowCdn: true,
      timeoutMs: 120_000,
      maxCodeChars: 20_000,
      maxParallelSubCalls: 10,
      fullAccess: false,
      maxNestedDepth: 2,
      maxConcurrentPrograms: 4,
    }),
  }),
  tools: buildToolsSchema(),
  mcpServers: z.record(z.string(), z.unknown()),
  mcp: z
    .object({
      callTimeoutMs: z.number().int().positive().optional(),
      allowSampling: z.boolean().optional(),
    })
    .optional(),
  mcpServer: z
    .object({
      enabled: z.boolean(),
      allowedTools: z.array(z.string()),
      responseMode: z.enum(['json', 'sse']).default('sse'),
      exposeInternalTools: z.boolean().default(false),
      trackSummary: z.boolean().default(true),
    })
    .optional(),
  skills: z.record(z.string(), z.object({ enabled: z.boolean().optional() })).optional(),
  commands: z.record(z.string(), z.object({ enabled: z.boolean().optional() })).optional(),
  security: z.object({
    authToken: z.string(),
    bindLocalhostOnly: z.boolean(),
  }),
  remote: z
    .object({
      enabled: z.boolean().default(false),
      lanEnabled: z.boolean().default(true),
      lanPasswordEnabled: z.boolean().default(true),
      lanIpOverride: z.string().default(''),
    })
    .prefault({}),
  fileHistory: fileHistorySchema.optional(),
  filesys: filesysSchema.optional(),
  safety: safetySchema.optional(),
  context: contextSchema.optional(),
  voice: z
    .object({
      enabled: z.boolean().default(false),
      localModel: z.string().default(''),
      language: z.string().default('auto'),
      languageExplicit: z.boolean().default(false),
    })
    .prefault({}),
  // 外观主题色：WebUI 同步写入，computer 原生光标颜色映射用
  appearance: z
    .object({
      accentColor: z.string().default('#2563EB'),
    })
    .prefault({}),
});

/** 旧版搜索服务商（已彻底移除）：加载时过滤，避免整份 api.json 校验失败 */
function isLegacySearchProvider(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const record = value as { kind?: unknown; format?: unknown };
  return record.kind === 'search' || record.format === 'search';
}

/**
 * 旧版在线语音服务商（已彻底移除）：加载时过滤。
 * 语音识别只保留本地 sherpa-onnx 引擎，voice 服务商条目及其 API Key 一并清理。
 */
function isLegacyVoiceProvider(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const record = value as { kind?: unknown; format?: unknown };
  return record.kind === 'voice' || record.format === 'voice';
}

export const apiConfigSchema = z.object({
  version: z.number().int().positive(),
  providers: z.preprocess(
    (value) =>
      Array.isArray(value)
        ? value.filter((item) => !isLegacySearchProvider(item) && !isLegacyVoiceProvider(item))
        : value,
    z.array(providerConfigSchema),
  ),
});
