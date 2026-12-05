// src/modules/model-archive/model-archive.test.ts
// 档案存储与自动选模纯逻辑测试：纯 Markdown 归一化、旧格式兼容、AI 直接选模 + 选挡位。

import { describe, it, expect, beforeEach, afterEach } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type {
  ApiConfig,
  AppConfig,
  ConfigService,
  Environment,
  Logger,
  ProviderModelConfig,
} from '../../core/types';
import { DEFAULT_THINKING_LEVELS } from '../../core/provider-utils';
import type { LLMRouter } from '../contracts';
import type { UnifiedRequest, UnifiedResponse, UnifiedMessage, UnifiedToolCall } from '../llm/types';
import {
  ModelArchiveStore,
  normalizeArchive,
  normalizeArchiveText,
  stripLegacyFrontMatter,
} from './store';
import { isValidArchive, type ModelArchive } from './types';
import {
  archiveDescription,
  availableLevels,
  buildCandidates,
  defaultEffort,
  extractJson,
  selectForTask,
} from './selector';
import { extractArchiveMarkdown, trimMessagesToBudget } from './generator';

const logger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  fatal: () => {},
  child: () => logger,
  setLevel: () => {},
  getLevel: () => 'info',
};

let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'moss-archive-test-'));
});

afterEach(() => {
  try {
    rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows 偶发句柄延迟释放
  }
});

function makeEnv(): Environment {
  return { configDir: dataDir, dataDir, packageRoot: '' } as unknown as Environment;
}

function makeArchive(overrides: Partial<ModelArchive> = {}): ModelArchive {
  return {
    version: 2,
    modelId: 'model_1',
    providerId: 'provider_1',
    apiModel: 'gpt-x',
    modelName: 'GPT-X',
    markdown: '# GPT-X\n\n## 1. 定位与总览\n\n测试档案正文。',
    generatedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    source: 'ai',
    ...overrides,
  };
}

const THINKING_LEVELS_FAST = [
  { id: 'off', label: 'Off', effort: 'off' },
  { id: 'fast', label: '快速', effort: 'fast' },
];

/** 构造若干模型的服务商配置 */
function makeProviders(models: ProviderModelConfig[], apiKey = 'key') {
  return [
    {
      id: 'provider_1',
      name: 'Provider',
      format: 'openai-chat' as const,
      endpoint: 'https://example.com/v1',
      apiKey,
      models,
    },
  ];
}

/** 构造 ConfigService 桩（仅 selector 消费的读写方法） */
function makeConfigService(
  models: ProviderModelConfig[],
  defaultModel = models[0]?.id ?? '',
  apiKey = 'key',
): ConfigService {
  const api: ApiConfig = { version: 2, providers: makeProviders(models, apiKey) };
  const app = {
    agent: { defaultModel },
    general: {
      modelSelector: { model: '', reasoningEffort: 'off' },
    },
  } as unknown as AppConfig;
  return {
    getApiConfig: () => api,
    getAppConfig: () => app,
  } as unknown as ConfigService;
}

function makeModel(overrides: Partial<ProviderModelConfig> = {}): ProviderModelConfig {
  return {
    id: 'model_1',
    name: 'GPT-X',
    model: 'gpt-x',
    thinking: { enabled: false },
    ...overrides,
  };
}

describe('纯 Markdown 归一化', () => {
  it('剥离旧版 front-matter 并保留正文', () => {
    const legacy = '---\n{"status":"ready","capabilityIndex":60}\n---\n\n# X\n\n正文';
    expect(stripLegacyFrontMatter(legacy)).toBe('# X\n\n正文');
    expect(stripLegacyFrontMatter('# 纯正文\n\n内容')).toBe('# 纯正文\n\n内容');
  });

  it('normalizeArchiveText 生成 version 2 档案并剥离 front-matter', () => {
    const archive = normalizeArchiveText('---\n{"status":"ready"}\n---\n\n# X\n\n正文', {
      modelId: 'm1',
      providerId: 'p1',
      apiModel: 'x-api',
      modelName: 'X',
      source: 'ai',
    });
    expect(archive?.version).toBe(2);
    expect(archive?.markdown).toBe('# X\n\n正文');
    expect(archive?.modelName).toBe('X');
    expect(archive?.source).toBe('ai');
  });

  it('normalizeArchiveText 拒绝空正文', () => {
    expect(normalizeArchiveText('   \n', { modelId: 'm1' })).toBeNull();
    expect(normalizeArchiveText('---\n{"status":"ready"}\n---\n', { modelId: 'm1' })).toBeNull();
  });

  it('旧 JSON 档案转换为纯 Markdown', () => {
    const archive = normalizeArchive(
      {
        modelId: 'm1',
        modelName: 'GPT-X',
        summary: '测试摘要',
        bestFor: ['coding'],
        aa: { intelligenceIndex: 70, codingIndex: 80 },
        sources: ['https://artificialanalysis.ai/models/gpt-x'],
      },
      'm1',
    );
    expect(archive?.version).toBe(2);
    expect(archive?.markdown.startsWith('# GPT-X')).toBe(true);
    expect(archive?.markdown).toContain('## 适用任务');
    expect(archive?.markdown).toContain('| 综合指数 | 70 |');
    expect(archive?.markdown).toContain('https://artificialanalysis.ai/models/gpt-x');
    expect(archive?.markdown.startsWith('---')).toBe(false);
  });

  it('isValidArchive 仅以正文非空为判据', () => {
    expect(isValidArchive(makeArchive())).toBe(true);
    expect(isValidArchive(makeArchive({ markdown: '   ' }))).toBe(false);
  });
});

describe('ModelArchiveStore', () => {
  it('写入落盘为 .md 并可读取/删除', () => {
    const store = new ModelArchiveStore(makeEnv(), logger);
    store.upsert(makeArchive());
    const file = join(dataDir, 'model-archieves', 'model_1.md');
    expect(existsSync(file)).toBe(true);
    expect(readFileSync(file, 'utf8')).toContain('# GPT-X');
    expect(store.get('model_1')?.markdown).toContain('# GPT-X');
    expect(store.list()).toHaveLength(1);
    expect(store.listSummaries()[0]?.built).toBe(true);
    expect(store.remove('model_1')).toBe(true);
    expect(existsSync(file)).toBe(false);
    expect(store.get('model_1')).toBeNull();
  });

  it('upsert 剥离遗留 front-matter 并清理同名旧 .json', () => {
    const dir = join(dataDir, 'model-archieves');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'model_1.json'), JSON.stringify({ modelName: 'Old' }), 'utf8');
    const store = new ModelArchiveStore(makeEnv(), logger);
    store.upsert(makeArchive({ markdown: '---\n{"status":"ready"}\n---\n\n# New' }));
    expect(store.get('model_1')?.markdown).toBe('# New');
    expect(existsSync(join(dir, 'model_1.json'))).toBe(false);
  });

  it('兼容读取旧 .json（无 markdown 字段）', () => {
    const dir = join(dataDir, 'model-archieves');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'model_1.json'),
      JSON.stringify({
        modelId: 'model_1',
        modelName: 'GPT-X',
        summary: '旧档案',
        aa: { intelligenceIndex: 70 },
      }),
      'utf8',
    );
    const store = new ModelArchiveStore(makeEnv(), logger);
    const archive = store.get('model_1');
    expect(archive?.markdown.startsWith('# GPT-X')).toBe(true);
    expect(archive?.markdown).toContain('旧档案');
  });

  it('同名 .md 优先于旧 .json', () => {
    const dir = join(dataDir, 'model-archieves');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'model_1.json'), JSON.stringify({ modelName: 'JSON 版本' }), 'utf8');
    writeFileSync(join(dir, 'model_1.md'), '# MD 版本', 'utf8');
    const store = new ModelArchiveStore(makeEnv(), logger);
    expect(store.get('model_1')?.markdown).toBe('# MD 版本');
  });

  it('读取旧 .md 时剥离 front-matter', () => {
    const dir = join(dataDir, 'model-archieves');
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, 'legacy_1.md'),
      '---\n{"status":"ready","capabilityIndex":60}\n---\n\n# Legacy\n\n正文',
      'utf8',
    );
    const store = new ModelArchiveStore(makeEnv(), logger);
    expect(store.get('legacy_1')?.markdown).toBe('# Legacy\n\n正文');
  });
});

describe('建档智能体输出与预算', () => {
  it('提取最后一个 markdown 代码块并保留内部代码块', () => {
    const document = '# X\n\n```python\nprint(1)\n```\n\n## End';
    const output = `先说明：\n\n\`\`\`markdown\n# 旧版本\n\`\`\`\n\n\`\`\`markdown\n${document}\n\`\`\`\n`;
    expect(extractArchiveMarkdown(output)).toBe(document);
  });

  it('代码块内 legacy front-matter 会被剥离', () => {
    const output = '```markdown\n---\n{"status":"ready"}\n---\n\n# X\n正文\n```';
    expect(extractArchiveMarkdown(output)).toBe('# X\n正文');
  });

  it('无代码块时整段正文至少 500 字符才视为档案', () => {
    expect(extractArchiveMarkdown('# 只有正文')).toBeNull();
    expect(extractArchiveMarkdown(`# X\n${'正文'.repeat(300)}`)).not.toBeNull();
  });

  it('按上下文预算裁剪早期工具结果并保留最近工具结果', () => {
    const messages: UnifiedMessage[] = [{ role: 'system', content: 'system' }];
    for (let i = 0; i < 6; i++) {
      messages.push({
        role: 'tool',
        toolCallId: `call_${i}`,
        name: 'web',
        content: 'x'.repeat(5000),
      });
    }
    trimMessagesToBudget(messages, 12_000);
    expect((messages[1].content as string).length).toBeLessThan(3000);
    expect(messages[1].content as string).toContain('已截断以适配上下文');
    expect((messages[6].content as string).length).toBe(5000);
  });
});

describe('挡位等级库', () => {
  it('未配置等级库时使用默认库', () => {
    const model = { thinking: { enabled: false } } as Parameters<typeof availableLevels>[0];
    expect(availableLevels(model)).toEqual(DEFAULT_THINKING_LEVELS);
    expect(defaultEffort(model)).toBe('off');
  });

  it('配置了等级库时使用模型自己的库', () => {
    const model = {
      thinking: { enabled: true, effort: 'fast' },
      thinkingLevels: THINKING_LEVELS_FAST,
    } as Parameters<typeof availableLevels>[0];
    expect(availableLevels(model)).toEqual(THINKING_LEVELS_FAST);
    expect(defaultEffort(model)).toBe('fast');
  });

  it('开启思考但未指定挡位时默认 medium', () => {
    const model = { thinking: { enabled: true } } as Parameters<typeof availableLevels>[0];
    expect(defaultEffort(model)).toBe('medium');
  });

  it('配置挡位不在等级库时回退第一个', () => {
    const model = {
      thinking: { enabled: true, effort: 'high' },
      thinkingLevels: THINKING_LEVELS_FAST,
    } as Parameters<typeof availableLevels>[0];
    expect(defaultEffort(model)).toBe('off');
  });
});

describe('候选构建与 JSON 解析', () => {
  it('只保留已建档模型，locked 命中时仅返回该模型', () => {
    const config = makeConfigService([
      makeModel({ id: 'a', model: 'a-api' }),
      makeModel({ id: 'b', model: 'b-api' }),
      makeModel({ id: 'c', model: 'c-api' }),
    ]);
    const store = new ModelArchiveStore(makeEnv(), logger);
    store.upsert(makeArchive({ modelId: 'a', markdown: '# A' }));
    store.upsert(makeArchive({ modelId: 'b', markdown: '# B' }));
    expect(buildCandidates(config, store).map((c) => c.model.id)).toEqual(['a', 'b']);
    expect(buildCandidates(config, store, 'a').map((c) => c.model.id)).toEqual(['a']);
    // locked 模型没有档案：锁定模式不给其它候选
    expect(buildCandidates(config, store, 'c')).toEqual([]);
  });

  it('extractJson 支持代码块与裸 JSON', () => {
    expect(extractJson('```json\n{"modelId":"a","reasoningEffort":"high"}\n```')).toEqual({
      modelId: 'a',
      reasoningEffort: 'high',
    });
    expect(extractJson('结果：{"modelId":"b"} 完毕')).toEqual({ modelId: 'b' });
    expect(extractJson('没有 JSON')).toBeNull();
  });
});

describe('AI 选模智能体 + 挡位评估', () => {
  const models = [
    makeModel({
      id: 'a',
      name: 'A',
      model: 'a-api',
      thinking: { enabled: true, effort: 'fast' },
      thinkingLevels: THINKING_LEVELS_FAST,
    }),
    makeModel({ id: 'b', name: 'B', model: 'b-api', thinking: { enabled: false } }),
  ];

  function makeStore(): ModelArchiveStore {
    const store = new ModelArchiveStore(makeEnv(), logger);
    store.upsert(
      makeArchive({
        modelId: 'a',
        modelName: 'A',
        markdown: '# A\n\n## 1. 定位与总览\n\n- 一句话定位：擅长代码\n- 上下文：200k',
      }),
    );
    store.upsert(
      makeArchive({
        modelId: 'b',
        modelName: 'B',
        markdown: '# B\n\n## 1. 定位与总览\n\n- 一句话定位：擅长写作\n- 上下文：1M',
      }),
    );
    return store;
  }

  function makeDeps(store: ModelArchiveStore, llm: LLMRouter) {
    return {
      config: makeConfigService(models, 'a'),
      env: makeEnv(),
      llm,
      logger,
      store,
    };
  }

  interface Script {
    responses: Array<UnifiedResponse | Error>;
    requests: UnifiedRequest[];
  }

  function makeScriptedLlm(script: Script): LLMRouter {
    return {
      complete: async (req: UnifiedRequest): Promise<UnifiedResponse> => {
        // 消息数组会被后续轮次原地追加：快照一份，保证按轮断言稳定
        script.requests.push({ ...req, messages: [...req.messages] });
        const next = script.responses.shift();
        if (!next) throw new Error('LLM script exhausted');
        if (next instanceof Error) throw next;
        return next;
      },
    } as unknown as LLMRouter;
  }

  function toolCall(id: string, name: string, args: Record<string, unknown>): UnifiedToolCall {
    return { id, type: 'function', function: { name, arguments: JSON.stringify(args) } };
  }

  function response(content: string, calls?: UnifiedToolCall[]): UnifiedResponse {
    return {
      content,
      ...(calls && calls.length > 0 ? { tool_calls: calls } : {}),
      finish_reason: calls && calls.length > 0 ? 'tool_use' : 'stop',
      usage: { prompt_tokens: 10, completion_tokens: 10, total_tokens: 20 },
    };
  }

  function lastToolText(req: UnifiedRequest | undefined): string {
    const toolMessages = req?.messages.filter((m) => m.role === 'tool') ?? [];
    return toolMessages[toolMessages.length - 1]?.content ?? '';
  }

  it('渐进式披露：list → read → select，四个工具可用', async () => {
    const script: Script = {
      requests: [],
      responses: [
        response('', [toolCall('c1', 'list_models', { offset: 0, limit: 100 })]),
        response('', [toolCall('c2', 'read_model', { name: 'B' })]),
        response('', [
          toolCall('c3', 'select_model', {
            modelId: 'b',
            reasoningEffort: 'high',
            reason: '写作任务更适合 B',
          }),
        ]),
      ],
    };
    const result = await selectForTask(makeDeps(makeStore(), makeScriptedLlm(script)), {
      taskText: '写一份报告',
    });

    expect(result.modelId).toBe('b');
    expect(result.reasoningEffort).toBe('high');
    expect(result.reasoningLabel).toBe('High');
    expect(result.fallback).toBe(false);

    expect(script.requests[0]?.tools?.map((tool) => tool.function.name)).toEqual([
      'list_models',
      'search_models',
      'read_model',
      'select_model',
    ]);
    const firstUser = script.requests[0]?.messages.find((m) => m.role === 'user')?.content ?? '';
    expect(firstUser).toContain('写一份报告');
    // list 结果只有名称 + 简介，不含完整档案
    const listResult = lastToolText(script.requests[1]);
    expect(listResult).toContain('[a]');
    expect(listResult).toContain('擅长代码');
    expect(listResult).toContain('擅长写作');
    expect(listResult).not.toContain('## 1. 定位与总览');
    // read 结果包含完整档案与挡位
    const readResult = lastToolText(script.requests[2]);
    expect(readResult).toContain('## 1. 定位与总览');
    expect(readResult).toContain(
      'reasoningLevels: Off(off) | Low(low) | Medium(medium) | High(high)',
    );
  });

  it('list 分页与 search 关键词过滤', async () => {
    const script: Script = {
      requests: [],
      responses: [
        response('', [
          toolCall('c1', 'list_models', { offset: 1, limit: 1 }),
          toolCall('c2', 'search_models', { query: '写作' }),
        ]),
        response('', [
          toolCall('c3', 'select_model', { modelId: 'b', reasoningEffort: 'low' }),
        ]),
      ],
    };
    await selectForTask(makeDeps(makeStore(), makeScriptedLlm(script)), { taskText: '写报告' });
    const toolTexts = (script.requests[1]?.messages ?? [])
      .filter((m) => m.role === 'tool')
      .map((m) => m.content);
    expect(toolTexts[0]).toContain('共 2 个已建档模型');
    expect(toolTexts[0]).toContain('[b]');
    expect(toolTexts[0]).not.toContain('[a]');
    expect(toolTexts[1]).toContain('匹配 1 个模型');
    expect(toolTexts[1]).toContain('[b]');
  });

  it('select 非法挡位：工具返回错误，AI 重试后成功', async () => {
    const script: Script = {
      requests: [],
      responses: [
        response('', [
          toolCall('c1', 'select_model', { modelId: 'b', reasoningEffort: 'ultra' }),
        ]),
        response('', [
          toolCall('c2', 'select_model', { modelId: 'b', reasoningEffort: 'medium' }),
        ]),
      ],
    };
    const result = await selectForTask(makeDeps(makeStore(), makeScriptedLlm(script)), {
      taskText: '写报告',
    });
    expect(result.modelId).toBe('b');
    expect(result.reasoningEffort).toBe('medium');
    const errorText = lastToolText(script.requests[1]);
    expect(errorText).toContain('不在 B 的挡位中');
    expect(errorText).toContain('Medium(medium)');
  });

  it('无工具调用时兼容文本 JSON 输出', async () => {
    const script: Script = {
      requests: [],
      responses: [response('{"modelId":"b","reasoningEffort":"low","reason":"写作"}')],
    };
    const result = await selectForTask(makeDeps(makeStore(), makeScriptedLlm(script)), {
      taskText: '写报告',
    });
    expect(result.modelId).toBe('b');
    expect(result.reasoningEffort).toBe('low');
    expect(result.fallback).toBe(false);
  });

  it('AI 异常：回退默认模型', async () => {
    const script: Script = { requests: [], responses: [new Error('timeout')] };
    const result = await selectForTask(makeDeps(makeStore(), makeScriptedLlm(script)), {
      taskText: '写报告',
    });
    expect(result.modelId).toBe('a');
    expect(result.fallback).toBe(true);
  });

  it('工具轮数耗尽：回退默认模型', async () => {
    const script: Script = {
      requests: [],
      responses: Array.from({ length: 8 }, (_, i) =>
        response('', [toolCall(`c${i}`, 'list_models', { limit: 10 })]),
      ),
    };
    const result = await selectForTask(makeDeps(makeStore(), makeScriptedLlm(script)), {
      taskText: '写报告',
    });
    expect(result.modelId).toBe('a');
    expect(result.fallback).toBe(true);
    expect(script.requests).toHaveLength(8);
  });

  it('已锁定：只调用难度评估提示词选择挡位（无工具）', async () => {
    const script: Script = {
      requests: [],
      responses: [response('{"reasoningEffort":"fast","reason":"切快速挡"}')],
    };
    const result = await selectForTask(makeDeps(makeStore(), makeScriptedLlm(script)), {
      taskText: '继续处理',
      lockedModelId: 'a',
    });
    expect(result.modelId).toBe('a');
    expect(result.reasoningEffort).toBe('fast');
    expect(result.reasoningLabel).toBe('快速');
    expect(result.fallback).toBe(false);
    // 不再拼接候选档案：无 tools，user 只含任务 + 挡位清单
    expect(script.requests[0]?.tools).toBeUndefined();
    const user = script.requests[0]?.messages.find((m) => m.role === 'user')?.content ?? '';
    expect(user).toContain('继续处理');
    expect(user).toContain('Off(off)');
    expect(user).toContain('快速(fast)');
    expect(user).not.toContain('擅长代码');
  });

  it('锁定模型没有档案：仍可评估 effort（行为变化）', async () => {
    const store = new ModelArchiveStore(makeEnv(), logger);
    store.upsert(makeArchive({ modelId: 'b', markdown: '# B' }));
    const script: Script = {
      requests: [],
      responses: [response('{"reasoningEffort":"fast"}')],
    };
    const result = await selectForTask(makeDeps(store, makeScriptedLlm(script)), {
      taskText: '继续',
      lockedModelId: 'a',
    });
    expect(result.modelId).toBe('a');
    expect(result.reasoningEffort).toBe('fast');
    expect(script.requests).toHaveLength(1);
  });

  it('锁定模式 AI 失败：保留锁定模型并标记 failed', async () => {
    const script: Script = { requests: [], responses: [new Error('timeout')] };
    const result = await selectForTask(makeDeps(makeStore(), makeScriptedLlm(script)), {
      taskText: '继续',
      lockedModelId: 'b',
    });
    expect(result.modelId).toBe('b');
    expect(result.reasoningEffort).toBe('off');
    expect(result.fallback).toBe(true);
    expect(result.failed).toBe(true);
  });

  it('没有任何档案：直接回退默认模型', async () => {
    const store = new ModelArchiveStore(makeEnv(), logger);
    const script: Script = { requests: [], responses: [response('{}')] };
    const result = await selectForTask(makeDeps(store, makeScriptedLlm(script)), {
      taskText: '你好',
    });
    expect(result.modelId).toBe('a');
    expect(result.fallback).toBe(true);
    expect(script.requests).toHaveLength(0);
  });
});

describe('一句话简介提取', () => {
  it('优先一句话定位', () => {
    expect(
      archiveDescription('# X\n\n## 1. 定位与总览\n\n- 一句话定位：擅长代码与长文\n- 上下文：1M'),
    ).toBe('擅长代码与长文');
  });

  it('无一句话定位时取首个正文行', () => {
    expect(
      archiveDescription('# X\n\n## 1. 定位与总览\n\n- 厂商：Test\n- 上下文：1M'),
    ).toBe('厂商：Test');
  });

  it('超长截断并压平空白', () => {
    const desc = archiveDescription(`# X\n\n${'长'.repeat(300)}`, 20);
    expect(desc).toHaveLength(21);
    expect(desc.endsWith('…')).toBe(true);
  });
});
