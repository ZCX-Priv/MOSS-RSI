// src/modules/server/routes/browser.ts
// GET  /api/browser/status                  - 模式/桥接/实例/内置 Chrome/CDP/扩展/CfT/AI 标签页
// POST /api/browser/extension/open          - 打开扩展目录（引导用户加载已解压扩展）
// POST /api/browser/builtin                 - {action:'launch'|'close'} 启停内置 Chrome
// POST /api/browser/cdp                     - {action:'connect'|'disconnect', endpoint?} 外部 CDP 直连
// POST /api/browser/chrome-for-testing      - {action:'download'} 后台下载 Chrome for Testing

import type { ServiceRegistry } from '../../../core/types';
import { ServiceNames } from '../../../core/types';
import type { BrowserService } from '../../contracts';
import type { HttpRequest, HttpResponse, RouteHandler } from '../types';

function resolveBrowser(services: ServiceRegistry): BrowserService | null {
  return services.tryResolve<BrowserService>(ServiceNames.BROWSER);
}

/** GET /api/browser/status */
export function createBrowserStatusHandler(services: ServiceRegistry): RouteHandler {
  return async (): Promise<HttpResponse> => {
    const service = resolveBrowser(services);
    if (!service) return { status: 503, body: { error: 'browser service unavailable' } };
    return { status: 200, body: service.getStatus() };
  };
}

/** POST /api/browser/extension/open */
export function createBrowserOpenExtensionHandler(services: ServiceRegistry): RouteHandler {
  return async (): Promise<HttpResponse> => {
    const service = resolveBrowser(services);
    if (!service) return { status: 503, body: { error: 'browser service unavailable' } };
    const result = await service.openExtensionDir();
    return { status: 200, body: result };
  };
}

/** POST /api/browser/builtin */
export function createBrowserBuiltinHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const service = resolveBrowser(services);
    if (!service) return { status: 503, body: { error: 'browser service unavailable' } };
    const body = req.body;
    const action =
      body && typeof body === 'object' && typeof (body as { action?: unknown }).action === 'string'
        ? (body as { action: string }).action
        : '';
    if (action === 'launch') {
      await service.launchBuiltin();
      return { status: 200, body: service.getStatus() };
    }
    if (action === 'close') {
      await service.closeBuiltin();
      return { status: 200, body: service.getStatus() };
    }
    return { status: 400, body: { error: 'action must be launch or close' } };
  };
}

/** POST /api/browser/cdp */
export function createBrowserCdpHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const service = resolveBrowser(services);
    if (!service) return { status: 503, body: { error: 'browser service unavailable' } };
    const body = req.body;
    const action =
      body && typeof body === 'object' && typeof (body as { action?: unknown }).action === 'string'
        ? (body as { action: string }).action
        : '';
    const endpoint =
      body &&
      typeof body === 'object' &&
      typeof (body as { endpoint?: unknown }).endpoint === 'string'
        ? (body as { endpoint: string }).endpoint.trim()
        : '';

    try {
      if (action === 'connect') {
        await service.connectCdp(endpoint || undefined);
        return { status: 200, body: service.getStatus() };
      }
      if (action === 'disconnect') {
        await service.disconnectCdp();
        return { status: 200, body: service.getStatus() };
      }
      return { status: 400, body: { error: 'action must be connect or disconnect' } };
    } catch (err) {
      return {
        status: 502,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}

/** POST /api/browser/chrome-for-testing */
export function createBrowserChromeForTestingHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const service = resolveBrowser(services);
    if (!service) return { status: 503, body: { error: 'browser service unavailable' } };
    const body = req.body;
    const action =
      body && typeof body === 'object' && typeof (body as { action?: unknown }).action === 'string'
        ? (body as { action: string }).action
        : '';
    if (action !== 'download') {
      return { status: 400, body: { error: 'action must be download' } };
    }
    // 后台下载：立即返回当前状态，进度由 /api/browser/status 轮询
    void service.startChromeForTestingDownload();
    return { status: 200, body: service.getStatus() };
  };
}

/** POST /api/browser/control - {action:'enable'|'disable'} 浏览器控制总开关 */
export function createBrowserControlHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const service = resolveBrowser(services);
    if (!service) return { status: 503, body: { error: 'browser service unavailable' } };
    const body = req.body;
    const action =
      body && typeof body === 'object' && typeof (body as { action?: unknown }).action === 'string'
        ? (body as { action: string }).action
        : '';
    if (action !== 'enable' && action !== 'disable') {
      return { status: 400, body: { error: 'action must be enable or disable' } };
    }
    try {
      const status = await service.setControlEnabled(action === 'enable');
      return { status: 200, body: status };
    } catch (err) {
      return {
        status: 502,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}

/** POST /api/browser/mode - {mode:'auto'|'builtin'|'extension'|'cdp'} 切换模式并执行严格隔离 */
export function createBrowserModeHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const service = resolveBrowser(services);
    if (!service) return { status: 503, body: { error: 'browser service unavailable' } };
    const body = req.body;
    const mode =
      body && typeof body === 'object' && typeof (body as { mode?: unknown }).mode === 'string'
        ? (body as { mode: string }).mode
        : '';
    if (mode !== 'auto' && mode !== 'builtin' && mode !== 'extension' && mode !== 'cdp') {
      return { status: 400, body: { error: 'mode must be auto, builtin, extension or cdp' } };
    }
    try {
      const status = await service.setModePreference(mode);
      return { status: 200, body: status };
    } catch (err) {
      return {
        status: 502,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}

/** POST /api/browser/extension/install - {method:'auto'|'registry'|'ui'} 安装扩展 */
export function createBrowserExtensionInstallHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const service = resolveBrowser(services);
    if (!service) return { status: 503, body: { error: 'browser service unavailable' } };
    const body = req.body;
    const methodRaw =
      body && typeof body === 'object' && typeof (body as { method?: unknown }).method === 'string'
        ? (body as { method: string }).method
        : '';
    if (methodRaw && methodRaw !== 'auto' && methodRaw !== 'registry' && methodRaw !== 'ui') {
      return { status: 400, body: { error: 'method must be auto, registry or ui' } };
    }
    try {
      const installer = await service.installExtension(
        methodRaw ? (methodRaw as 'auto' | 'registry' | 'ui') : undefined,
      );
      const status = { ...service.getStatus(), installer };
      if (installer.method === 'registry' && !status.registry.applied && status.registry.error) {
        // 只回传简短错误，避免前端 Toast 被完整状态 JSON 撑爆
        return { status: 502, body: { error: status.registry.error } };
      }
      return { status: 200, body: status };
    } catch (err) {
      return {
        status: 502,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}

/** POST /api/browser/extension/uninstall - {method:'registry'} 移除注册表策略 */
export function createBrowserExtensionUninstallHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const service = resolveBrowser(services);
    if (!service) return { status: 503, body: { error: 'browser service unavailable' } };
    const body = req.body;
    const method =
      body && typeof body === 'object' && typeof (body as { method?: unknown }).method === 'string'
        ? (body as { method: string }).method
        : 'registry';
    if (method !== 'registry') {
      return { status: 400, body: { error: 'method must be registry' } };
    }
    try {
      const registry = await service.uninstallExtensionRegistry();
      return { status: 200, body: { ...service.getStatus(), registry } };
    } catch (err) {
      return {
        status: 502,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}

/** POST /api/browser/extension/elevated-install - 后台发起 UAC 提权安装（HKLM 机器级策略） */
export function createBrowserExtensionElevatedInstallHandler(
  services: ServiceRegistry,
): RouteHandler {
  return async (): Promise<HttpResponse> => {
    const service = resolveBrowser(services);
    if (!service) return { status: 503, body: { error: 'browser service unavailable' } };
    try {
      // 后台等待 UAC 确认；立即返回状态，前端轮询 applied/error
      return { status: 200, body: service.startElevatedInstall() };
    } catch (err) {
      return {
        status: 502,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}

/** POST /api/browser/install - 手动重跑扩展自动安装 */
export function createBrowserInstallHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const service = resolveBrowser(services);
    if (!service) return { status: 503, body: { error: 'browser service unavailable' } };
    const body = req.body;
    const action =
      body && typeof body === 'object' && typeof (body as { action?: unknown }).action === 'string'
        ? (body as { action: string }).action
        : '';
    if (action !== 'run') {
      return { status: 400, body: { error: 'action must be run' } };
    }
    void service.autoInstallExtensions(true).catch(() => undefined);
    return { status: 200, body: service.getStatus() };
  };
}
