// src/modules/server/routes/tools.ts
// GET   /api/tools         - 列出所有已加载工具的完整信息（含可编辑参数定义与当前生效值）
// PATCH /api/tools/:name  - 更新工具配置（enabled / config 段字段），写 config.tools[name]，触发热生效

import { ErrorCode } from '../../../core/error-codes';
import { getBackendLocale } from '../../../core/i18n';
import type { ConfigService, ServiceRegistry } from '../../../core/types';
import { ServiceNames } from '../../../core/types';
import type { ToolRegistry } from '../../contracts';
import { localizeDescription } from '../../tools/loader';
import { compareToolNames } from '../../tools/sort';
import type { ConfigFieldOption, ConfigFieldSchema, ToolConfigManifest } from '../../tools/types';
import type { HttpRequest, HttpResponse, RouteHandler } from '../types';

/** 从工具的 configManifest 构建字段定义列表（排除 enabled；requireConfirmation 由通用行为区统一呈现） */
function buildConfigFields(manifest: ToolConfigManifest | undefined): Array<{
  key: string;
  type: 'boolean' | 'integer' | 'string' | 'enum';
  default: unknown;
  min?: number;
  max?: number;
  step?: number;
  options?: ConfigFieldOption[];
  label?: string;
  description?: string;
  unit?: string;
}> {
  if (!manifest) return [];
  const en = getBackendLocale() === 'en';
  const fields: Array<{
    key: string;
    type: 'boolean' | 'integer' | 'string' | 'enum';
    default: unknown;
    min?: number;
    max?: number;
    step?: number;
    options?: ConfigFieldOption[];
    label?: string;
    description?: string;
    unit?: string;
  }> = [];
  for (const [key, def] of Object.entries(manifest.defaults)) {
    // 内部字段不暴露给设置页
    if (key === 'enabled' || key === 'requireConfirmation' || key === 'modeSetByUser') continue;
    const fieldSchema: ConfigFieldSchema | undefined = manifest.schema?.[key];
    const type = fieldSchema?.type ?? inferType(def);
    const options = fieldSchema?.options?.map((item) => ({
      value: item.value,
      label: (en ? item.label_en : item.label) ?? item.label,
    }));
    fields.push({
      key,
      type,
      default: def,
      ...(fieldSchema?.min !== undefined ? { min: fieldSchema.min } : {}),
      ...(fieldSchema?.max !== undefined ? { max: fieldSchema.max } : {}),
      ...(fieldSchema?.step !== undefined ? { step: fieldSchema.step } : {}),
      ...(options && options.length > 0 ? { options } : {}),
      label: (en ? fieldSchema?.label_en : fieldSchema?.label) ?? fieldSchema?.label,
      description:
        (en ? fieldSchema?.description_en : fieldSchema?.description) ?? fieldSchema?.description,
      unit: (en ? fieldSchema?.unit_en : fieldSchema?.unit) ?? fieldSchema?.unit,
    });
  }
  return fields;
}

/** 从默认值类型推断字段类型 */
function inferType(val: unknown): 'boolean' | 'integer' | 'string' {
  if (typeof val === 'boolean') return 'boolean';
  if (typeof val === 'number') return 'integer';
  return 'string';
}

/** GET /api/tools：返回所有已加载工具（含 disabled）的完整信息 */
export function createListToolsHandler(
  services: ServiceRegistry,
  config: ConfigService,
): RouteHandler {
  // manifest 对象来自 _tools.json/loader，热重载会替换对象 → WeakMap 自动失效；
  // 按 locale 缓存字段定义，避免每次 /api/tools 为每个工具重建 configFields。
  const fieldsCache = new WeakMap<
    object,
    { locale: string; fields: ReturnType<typeof buildConfigFields> }
  >();
  const getFields = (
    manifest: ToolConfigManifest | undefined,
  ): ReturnType<typeof buildConfigFields> => {
    if (!manifest) return [];
    const locale = getBackendLocale();
    const cached = fieldsCache.get(manifest);
    if (cached && cached.locale === locale) return cached.fields;
    const fields = buildConfigFields(manifest);
    fieldsCache.set(manifest, { locale, fields });
    return fields;
  };

  return async (): Promise<HttpResponse> => {
    const registry = services.tryResolve<ToolRegistry>(ServiceNames.TOOL_REGISTRY);
    if (!registry) {
      return { status: 200, body: { tools: [] } };
    }
    // 一次读取配置快照，替代每个工具重复 config.getAppConfig()
    let storedTools: Record<string, Record<string, unknown>> = {};
    try {
      const cfg = config.getAppConfig();
      storedTools = (cfg.tools ?? {}) as Record<string, Record<string, unknown>>;
    } catch {
      storedTools = {};
    }
    // 顺序：首字母分组（A→Z→a→z→0→9），组内长度升序，同长度按字符序（与发给模型的工具列表一致）
    // browser / computer 的控制总开关关闭时从列表移除：设置页工具卡片随之消失，重新开启自动恢复。
    const tools = registry
      .list()
      .sort((a, b) => compareToolNames(a.name, b.name))
      .map((t) => {
        const stored = storedTools[t.name] ?? {};
        if ((t.name === 'browser' || t.name === 'computer') && stored.controlEnabled === false) {
          return null;
        }
        // 当前生效值 = defaults 深合并 config.json 覆盖值（config 优先）
        const configValues: Record<string, unknown> = { ...(t.configManifest?.defaults ?? {}) };
        for (const [k, v] of Object.entries(stored)) configValues[k] = v;
        return {
          name: t.name,
          description: localizeDescription(t),
          icon: t.icon,
          source: t.source ?? 'builtin',
          annotations: t.annotations,
          sourceDir: t.sourceDir,
          enabled: registry.isEnabled(t.name),
          configFields: getFields(t.configManifest),
          configValues,
        };
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
    return { status: 200, body: { tools } };
  };
}

/**
 * PATCH /api/tools/:name：更新工具配置。
 * - body.config：任意已声明字段的子集（enabled / requireConfirmation / config 段字段）
 * - body.enabled：布尔（旧格式兼容，等价 config.enabled）
 */
export function createUpdateToolHandler(
  services: ServiceRegistry,
  config: ConfigService,
): RouteHandler {
  return async (req: HttpRequest, params?: Record<string, string>): Promise<HttpResponse> => {
    const name = params?.name;
    if (!name) {
      return { status: 400, body: { error: ErrorCode.TOOL_NAME_REQUIRED } };
    }
    const body = (req.body ?? {}) as {
      enabled?: boolean;
      config?: Record<string, unknown>;
    };

    // 合并旧格式 { enabled } 与新格式 { config: {...} }
    const patch: Record<string, unknown> = { ...(body.config ?? {}) };
    if (typeof body.enabled === 'boolean') {
      if (typeof patch.enabled === 'boolean' && patch.enabled !== body.enabled) {
        return {
          status: 400,
          body: {
            error: ErrorCode.TOOL_CONFIG_INVALID,
            message: 'Conflicting "enabled" values in body',
          },
        };
      }
      patch.enabled = body.enabled;
    }
    if (Object.keys(patch).length === 0) {
      return { status: 400, body: { error: ErrorCode.TOOL_ENABLED_REQUIRED } };
    }

    const registry = services.tryResolve<ToolRegistry>(ServiceNames.TOOL_REGISTRY);
    const tool = registry?.get(name);
    if (!registry || !tool) {
      return { status: 404, body: { error: ErrorCode.TOOL_NOT_FOUND } };
    }

    // 字段校验：shape 来自工具自身 configManifest（builtin/custom 统一），无声明时仅允许 enabled/requireConfirmation。
    // zod 校验器动态加载（仅 PATCH 路径触发，不进启动闭包）。
    if (tool.configManifest) {
      const { buildConfigShape, validateToolConfigPatch } =
        await import('../../../core/config-schema');
      const shape = buildConfigShape(tool.configManifest);
      const validation = validateToolConfigPatch(shape, patch);
      if (!validation.ok) {
        return {
          status: 400,
          body: { error: ErrorCode.TOOL_CONFIG_INVALID, message: validation.error },
        };
      }
    }

    try {
      // updateAppConfig 做 deep merge，仅需传 patch；写入后 registry 实时生效
      await config.updateAppConfig({
        tools: { [name]: patch },
      } as never);
      // 返回合并后的完整生效值（defaults + 存储值 + 本次 patch）
      const merged: Record<string, unknown> = { ...(tool.configManifest?.defaults ?? {}) };
      let stored: Record<string, unknown> = {};
      try {
        const allTools = config.getAppConfig().tools as Record<string, Record<string, unknown>>;
        stored = allTools[name] ?? {};
      } catch {
        stored = {};
      }
      for (const [k, v] of Object.entries(stored)) merged[k] = v;
      return { status: 200, body: { name, config: merged } };
    } catch (err) {
      return {
        status: 400,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}
