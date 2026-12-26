// src/modules/server/routes/ui.ts
// GET /api/ui/capabilities：返回宿主机 UI 能力矩阵与生效默认 UI。
// 默认 UI 的保存复用现有 PUT /api/config（config.ui.default）。

import type { ConfigService } from '../../../core/types';
import {
  detectHostUiCapabilities,
  resolveEffectiveDefault,
  type UiCapabilities,
  type UiKind,
} from '../../../core/ui-environment';
import type { RouteHandler } from '../types';

interface UiCapabilitiesResponse extends UiCapabilities {
  /** 生效默认 UI：已保存值在当前环境不受支持时为本次回退值，不改写配置。 */
  defaultUi: UiKind | null;
}

export function createUiCapabilitiesHandler(
  config: Pick<ConfigService, 'getAppConfig'>,
  detect: () => UiCapabilities = detectHostUiCapabilities,
): RouteHandler {
  return async () => {
    const capabilities = detect();
    const saved = config.getAppConfig().ui?.default;
    const defaultUi = resolveEffectiveDefault(saved, capabilities.supported);
    const body: UiCapabilitiesResponse = {
      cli: capabilities.cli,
      gui: capabilities.gui,
      supported: capabilities.supported,
      defaultUi,
    };
    return { status: 200, body };
  };
}
