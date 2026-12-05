// src/modules/model-archive/index.ts
// 模型档案模块入口：纯 Markdown 档案存储 + AI 直选模型/挡位 + 建档智能体。
// 注册 ServiceNames.MODEL_ARCHIVE；模块初始化只做服务装配（不读盘、不联网）。

import { flattenModels } from '../../core/provider-utils';
import { ServiceNames } from '../../core/types';
import type { Module, ModuleContext } from '../../core/types';
import type { LLMRouter } from '../contracts';
import { ModelArchiveStore, normalizeArchiveText } from './store';
import { generateArchive } from './generator';
import { selectForTask } from './selector';
import type {
  ArchiveGenerateInput,
  ArchiveGenEvent,
  ArchivePatch,
  ModelArchive,
  ModelArchiveService,
  ModelArchiveSummary,
  ModelSelectionResult,
} from './types';

class ModelArchiveServiceImpl implements ModelArchiveService {
  private readonly ctx: ModuleContext;
  private readonly store: ModelArchiveStore;

  constructor(ctx: ModuleContext) {
    this.ctx = ctx;
    this.store = new ModelArchiveStore(ctx.env, ctx.logger.child('model-archive'));
  }

  list(): ModelArchive[] {
    return this.store.list();
  }

  listSummaries(): ModelArchiveSummary[] {
    return this.store.listSummaries();
  }

  get(modelId: string): ModelArchive | null {
    return this.store.get(modelId);
  }

  upsert(archive: ModelArchive): void {
    this.store.upsert(archive);
  }

  remove(modelId: string): void {
    this.store.remove(modelId);
  }

  applyPatches(patches: ArchivePatch[]): { updated: string[]; missing: string[] } {
    const apiConfig = this.ctx.config.getApiConfig();
    const models = flattenModels(apiConfig);
    const updated: string[] = [];
    const missing: string[] = [];

    for (const patch of patches) {
      const target =
        (patch.modelId ? models.find((m) => m.id === patch.modelId) : undefined) ??
        (patch.model ? models.find((m) => m.model === patch.model) : undefined);
      const targetId = target?.id ?? patch.modelId ?? '';
      const existing = targetId ? this.store.get(targetId) : null;
      if (!targetId || (!target && !existing)) {
        missing.push(patch.modelId || patch.model || '(unknown)');
        continue;
      }
      const provider = apiConfig.providers.find((p) => p.models.some((m) => m.id === targetId));
      const body = [patch.markdown?.trim(), patch.note?.trim()].filter(Boolean).join('\n\n');
      const markdown = body || existing?.markdown?.trim() || '';
      if (!markdown) {
        missing.push(patch.modelId || patch.model || targetId);
        continue;
      }
      const archive = normalizeArchiveText(markdown, {
        modelId: targetId,
        providerId: provider?.id ?? existing?.providerId,
        apiModel: target?.model ?? existing?.apiModel,
        modelName: target?.name ?? existing?.modelName,
        ...(existing?.generatedAt ? { generatedAt: existing.generatedAt } : {}),
        source: 'agent',
      });
      if (!archive) {
        missing.push(patch.modelId || patch.model || targetId);
        continue;
      }
      this.store.upsert(archive);
      updated.push(archive.modelId);
    }
    return { updated, missing };
  }

  async selectForTask(input: {
    taskText: string;
    lockedModelId?: string;
  }): Promise<ModelSelectionResult> {
    const llm = this.ctx.services.tryResolve<LLMRouter>(ServiceNames.LLM_ROUTER);
    if (!llm) throw new Error('LLM 路由不可用，无法自动选择模型');
    return selectForTask(
      {
        config: this.ctx.config,
        env: this.ctx.env,
        llm,
        logger: this.ctx.logger.child('model-selector'),
        store: this.store,
      },
      input,
    );
  }

  async generate(
    input: ArchiveGenerateInput,
    onEvent: (event: ArchiveGenEvent) => void,
    signal: AbortSignal,
  ): Promise<ModelArchive> {
    const llm = this.ctx.services.tryResolve<LLMRouter>(ServiceNames.LLM_ROUTER);
    if (!llm) throw new Error('LLM 路由不可用，无法生成档案');
    return generateArchive(
      {
        config: this.ctx.config,
        env: this.ctx.env,
        llm,
        logger: this.ctx.logger.child('model-archive'),
        services: this.ctx.services,
      },
      input,
      onEvent,
      signal,
    );
  }
}

class ModelArchiveModule implements Module {
  async initialize(ctx: ModuleContext): Promise<void> {
    const service = new ModelArchiveServiceImpl(ctx);
    ctx.services.register(ServiceNames.MODEL_ARCHIVE, service, { scope: 'model-archive' });
    ctx.logger.debug('model-archive: service registered', {
      dir: `${ctx.env.configDir}/model-archieves`,
    });
  }
}

export default (): Module => new ModelArchiveModule();
