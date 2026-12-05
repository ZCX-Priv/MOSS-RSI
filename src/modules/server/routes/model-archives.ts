// src/modules/server/routes/model-archives.ts
// 模型档案 HTTP 接口（自动选模档案的查询与手工保存）。
// GET    /api/model-archives              —— 档案摘要列表
// GET    /api/model-archives/:modelId     —— 完整档案
// PUT    /api/model-archives/:modelId     —— 保存/覆盖档案（第二页手工编辑）
// DELETE /api/model-archives/:modelId     —— 删除档案

import type { HttpRequest, HttpResponse, RouteHandler } from '../types';
import type { ConfigService, ServiceRegistry } from '../../../core/types';
import { ServiceNames } from '../../../core/types';
import { findModelInProviders } from '../../../core/provider-utils';
import { normalizeArchiveText } from '../../model-archive/store';
import type { ModelArchiveService } from '../../model-archive/types';

function resolveService(services: ServiceRegistry): ModelArchiveService | null {
  return services.tryResolve<ModelArchiveService>(ServiceNames.MODEL_ARCHIVE);
}

export function createListModelArchivesHandler(services: ServiceRegistry): RouteHandler {
  return async (): Promise<HttpResponse> => {
    const service = resolveService(services);
    if (!service) {
      return { status: 503, body: { error: 'MODEL_ARCHIVE_UNAVAILABLE' } };
    }
    return { status: 200, body: { archives: service.listSummaries() } };
  };
}

export function createGetModelArchiveHandler(services: ServiceRegistry): RouteHandler {
  return async (_req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const modelId = params?.modelId;
    if (!modelId) return { status: 400, body: { error: 'MODEL_ID_REQUIRED' } };
    const service = resolveService(services);
    if (!service) {
      return { status: 503, body: { error: 'MODEL_ARCHIVE_UNAVAILABLE' } };
    }
    const archive = service.get(modelId);
    if (!archive) return { status: 404, body: { error: 'MODEL_ARCHIVE_NOT_FOUND' } };
    return { status: 200, body: { archive } };
  };
}

export function createSaveModelArchiveHandler(
  services: ServiceRegistry,
  config: ConfigService,
): RouteHandler {
  return async (req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const modelId = params?.modelId;
    if (!modelId) return { status: 400, body: { error: 'MODEL_ID_REQUIRED' } };
    const service = resolveService(services);
    if (!service) {
      return { status: 503, body: { error: 'MODEL_ARCHIVE_UNAVAILABLE' } };
    }
    const body = (req.body ?? {}) as { markdown?: unknown };
    const markdown = typeof body.markdown === 'string' ? body.markdown.trim() : '';
    if (!markdown) {
      return { status: 400, body: { error: '档案正文不能为空' } };
    }
    const found = findModelInProviders(config.getApiConfig(), modelId);
    const existing = service.get(modelId);
    const archive = normalizeArchiveText(markdown, {
      modelId,
      providerId: found?.provider.id ?? existing?.providerId ?? '',
      apiModel: found?.model.model ?? existing?.apiModel ?? '',
      modelName: found?.model.name ?? existing?.modelName ?? '',
      ...(existing?.generatedAt ? { generatedAt: existing.generatedAt } : {}),
      source: 'manual',
    });
    if (!archive) {
      return { status: 400, body: { error: '档案正文不能为空' } };
    }
    try {
      service.upsert(archive);
      return { status: 200, body: { archive: service.get(modelId) ?? archive } };
    } catch (err) {
      return {
        status: 400,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}

export function createDeleteModelArchiveHandler(services: ServiceRegistry): RouteHandler {
  return async (_req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const modelId = params?.modelId;
    if (!modelId) return { status: 400, body: { error: 'MODEL_ID_REQUIRED' } };
    const service = resolveService(services);
    if (!service) {
      return { status: 503, body: { error: 'MODEL_ARCHIVE_UNAVAILABLE' } };
    }
    service.remove(modelId);
    return { status: 200, body: { deleted: true } };
  };
}
