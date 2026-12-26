// src/modules/server/routes/computer.ts
// GET  /api/computer/status     - 驱动/连接/暂停状态 + 最近活动
// GET  /api/computer/windows    - 窗口列表（面板目标选择器）
// GET  /api/computer/health     - 驱动健康检查（权限/平台能力诊断）
// GET  /api/computer/screenshot - 面板实时画面（PNG 字节）
// POST /api/computer/install    - 安装 cua-driver（用户显式触发）
// POST /api/computer/control    - 暂停 / 恢复 / 重连

import { readFileSync, unlinkSync } from 'node:fs';

import type { ConfigService, ServiceRegistry } from '../../../core/types';
import { ServiceNames } from '../../../core/types';
import type { ComputerCapture, ComputerService, ComputerWindowInfo } from '../../contracts';
import type { HttpRequest, HttpResponse, RouteHandler } from '../types';

/** 默认截图长边上限（与 computer 工具默认值一致） */
const DEFAULT_MAX_IMAGE_DIMENSION = 1280;

function resolveComputer(services: ServiceRegistry): ComputerService | null {
  return services.tryResolve<ComputerService>(ServiceNames.COMPUTER);
}

/** Android 等平台无法运行桌面驱动：直接拒绝，避免无谓拉起进程 */
function unsupportedPlatform(service: ComputerService): HttpResponse | null {
  return service.getStatus().supported
    ? null
    : {
        status: 409,
        body: { error: 'COMPUTER_UNSUPPORTED_PLATFORM' },
      };
}

function computerMaxImageDimension(config: ConfigService): number {
  try {
    const tools = config.getAppConfig().tools as Record<string, Record<string, unknown>>;
    const value = tools.computer?.maxImageDimension;
    return typeof value === 'number' && Number.isFinite(value) && value >= 0
      ? value
      : DEFAULT_MAX_IMAGE_DIMENSION;
  } catch {
    return DEFAULT_MAX_IMAGE_DIMENSION;
  }
}

/** 从 cua list_windows 结果中提取窗口数组（structured 优先，text JSON 兜底） */
function extractWindows(structured: unknown, text: string): ComputerWindowInfo[] {
  let data: unknown = structured;
  if (!data) {
    try {
      const trimmed = text.trim();
      if (trimmed.startsWith('{') || trimmed.startsWith('[')) data = JSON.parse(trimmed);
    } catch {
      // 非 JSON 文本：返回空列表
    }
  }
  if (!data || typeof data !== 'object') return [];

  const record = data as Record<string, unknown>;
  const rawList = Array.isArray(record.windows) ? record.windows : Array.isArray(data) ? data : [];
  const windows: ComputerWindowInfo[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const w = item as Record<string, unknown>;
    const windowId = typeof w.window_id === 'number' ? w.window_id : undefined;
    const pid = typeof w.pid === 'number' ? w.pid : undefined;
    if (windowId === undefined || pid === undefined) continue;
    // 过滤 cua 自己的合成光标覆盖层（实现细节；截图会被驱动拒绝）
    const appName = typeof w.app_name === 'string' ? w.app_name : '';
    const title = typeof w.title === 'string' ? w.title : '';
    if (appName === 'cua-driver.exe' || title.startsWith('Cua.AgentCursorOverlay')) continue;
    const bounds =
      w.bounds && typeof w.bounds === 'object'
        ? (() => {
            const b = w.bounds as Record<string, unknown>;
            const x = typeof b.x === 'number' ? b.x : 0;
            const y = typeof b.y === 'number' ? b.y : 0;
            const width = typeof b.width === 'number' ? b.width : 0;
            const height = typeof b.height === 'number' ? b.height : 0;
            return { x, y, width, height };
          })()
        : undefined;
    windows.push({
      window_id: windowId,
      pid,
      ...(typeof w.app_name === 'string' ? { app_name: w.app_name } : {}),
      ...(typeof w.title === 'string' ? { title: w.title } : {}),
      ...(bounds ? { bounds } : {}),
      ...(typeof w.is_on_screen === 'boolean' ? { is_on_screen: w.is_on_screen } : {}),
      ...(typeof w.z_index === 'number' || w.z_index === null
        ? { z_index: w.z_index as number | null }
        : {}),
    });
  }
  return windows;
}

function parseNumber(value: string | undefined): number | undefined {
  if (!value) return undefined;
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
}

/** GET /api/computer/status?sessionId= */
export function createComputerStatusHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const service = resolveComputer(services);
    if (!service) {
      return { status: 503, body: { error: 'computer service unavailable' } };
    }
    const sessionId = (req.query.sessionId ?? '').trim();
    return {
      status: 200,
      body: {
        ...service.getStatus(),
        // 无会话（新建对话 taskId 为空）时没有任何归属活动：
        // 不能回退成全局列表，否则新会话面板会显示上一个会话的步骤。
        activities: sessionId ? service.getActivities(sessionId) : [],
      },
    };
  };
}

/** GET /api/computer/windows?onScreenOnly=1 */
export function createComputerWindowsHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const service = resolveComputer(services);
    if (!service) {
      return { status: 503, body: { error: 'computer service unavailable' } };
    }
    const unsupported = unsupportedPlatform(service);
    if (unsupported) return unsupported;
    const onScreenOnly = req.query.onScreenOnly !== '0';
    try {
      const result = await service.callTool(
        'list_windows',
        { on_screen_only: onScreenOnly },
        { source: 'panel', sessionLabel: 'moss_panel', timeoutMs: 20_000 },
      );
      return {
        status: 200,
        body: { windows: extractWindows(result.structured, result.text) },
      };
    } catch (err) {
      return {
        status: 502,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}

/** GET /api/computer/health：驱动健康检查（权限/平台能力） */
export function createComputerHealthHandler(services: ServiceRegistry): RouteHandler {
  return async (): Promise<HttpResponse> => {
    const service = resolveComputer(services);
    if (!service) {
      return { status: 503, body: { error: 'computer service unavailable' } };
    }
    const unsupported = unsupportedPlatform(service);
    if (unsupported) return unsupported;
    try {
      const health = await service.checkHealth();
      return { status: 200, body: { health } };
    } catch (err) {
      return {
        status: 502,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}

/** GET /api/computer/screenshot?target=auto|desktop|window&sessionId=&pid=&windowId=&maxDimension= */
export function createComputerScreenshotHandler(
  services: ServiceRegistry,
  config: ConfigService,
): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const service = resolveComputer(services);
    if (!service) {
      return { status: 503, body: { error: 'computer service unavailable' } };
    }
    const unsupported = unsupportedPlatform(service);
    if (unsupported) return unsupported;

    const target = (req.query.target ?? 'auto').trim();
    const sessionId = (req.query.sessionId ?? '').trim() || undefined;
    const requestedMax = parseNumber(req.query.maxDimension);
    const maxDimension =
      requestedMax !== undefined && requestedMax >= 0
        ? requestedMax
        : computerMaxImageDimension(config);

    let previewSource: 'agent' | 'desktop' | 'window' = 'desktop';
    let previewPid: number | undefined;
    let previewWindowId: number | undefined;
    let previewTitle: string | undefined;
    let previewClass: string | undefined;

    try {
      let capture: ComputerCapture;
      if (target === 'auto') {
        const preview = await service.resolvePreviewTarget(sessionId);
        previewPid = preview.pid;
        previewWindowId = preview.windowId;
        previewTitle = preview.title;
        previewClass = preview.className;
        if (
          preview.source !== 'desktop' &&
          typeof preview.pid === 'number' &&
          typeof preview.windowId === 'number'
        ) {
          try {
            capture = await service.captureWindow(preview.pid, preview.windowId, {
              maxImageDimension: maxDimension,
            });
            previewSource = preview.source;
          } catch {
            // 窗口截图失败（窗口重建/被驱动拒绝）：回退整屏，保证面板仍有画面
            capture = await service.captureDesktop({ maxImageDimension: maxDimension });
            previewSource = 'desktop';
          }
        } else {
          capture = await service.captureDesktop({ maxImageDimension: maxDimension });
          previewSource = 'desktop';
        }
      } else if (target === 'window') {
        const pid = parseNumber(req.query.pid);
        const windowId = parseNumber(req.query.windowId);
        if (pid === undefined || windowId === undefined) {
          return {
            status: 400,
            body: { error: 'pid and windowId are required for target=window' },
          };
        }
        capture = await service.captureWindow(pid, windowId, { maxImageDimension: maxDimension });
        previewSource = 'window';
        previewPid = pid;
        previewWindowId = windowId;
      } else if (target === 'desktop') {
        capture = await service.captureDesktop({ maxImageDimension: maxDimension });
        previewSource = 'desktop';
      } else {
        return { status: 400, body: { error: 'target must be auto, desktop or window' } };
      }

      // 窗口截图驱动可能返回标题；优先用它作为面板目标标签
      if (capture.title) previewTitle = capture.title;
      if (capture.className) previewClass = capture.className;

      const file = readFileSync(capture.path);
      // 面板实时画面是临时产物：读入内存后立即删除，避免每 1.5s 堆积一个 PNG
      if (capture.transient) {
        try {
          unlinkSync(capture.path);
        } catch {
          // 删除失败交给 live 目录的定期清理
        }
      }
      const headers: Record<string, string> = {
        'Content-Type': 'image/png',
        'Content-Length': String(file.length),
        'Cache-Control': 'no-store',
        // 跨域（远程访问）时允许前端读取目标元信息头
        'Access-Control-Expose-Headers':
          'X-Computer-Target-Source, X-Computer-Target-Pid, X-Computer-Target-Window-Id, X-Computer-Target-Title, X-Computer-Target-Class',
        'X-Computer-Target-Source': previewSource,
        ...(previewPid !== undefined ? { 'X-Computer-Target-Pid': String(previewPid) } : {}),
        ...(previewWindowId !== undefined
          ? { 'X-Computer-Target-Window-Id': String(previewWindowId) }
          : {}),
        ...(previewTitle ? { 'X-Computer-Target-Title': encodeURIComponent(previewTitle) } : {}),
        ...(previewClass ? { 'X-Computer-Target-Class': encodeURIComponent(previewClass) } : {}),
      };
      return {
        status: 200,
        headers,
        body: new Uint8Array(file),
      };
    } catch (err) {
      return {
        status: 502,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}

/** POST /api/computer/install */
export function createComputerInstallHandler(services: ServiceRegistry): RouteHandler {
  return async (): Promise<HttpResponse> => {
    const service = resolveComputer(services);
    if (!service) {
      return { status: 503, body: { error: 'computer service unavailable' } };
    }
    // 后台安装：立即返回当前状态，进度由 /api/computer/status 轮询
    const status = await service.startInstall();
    return { status: 200, body: status };
  };
}

/** POST /api/computer/control { action: 'enable' | 'disable' | 'pause' | 'resume' | 'reconnect' } */
export function createComputerControlHandler(services: ServiceRegistry): RouteHandler {
  return async (req: HttpRequest): Promise<HttpResponse> => {
    const service = resolveComputer(services);
    if (!service) {
      return { status: 503, body: { error: 'computer service unavailable' } };
    }
    const body = (req.body ?? {}) as { action?: unknown };
    const action = typeof body.action === 'string' ? body.action : '';

    try {
      if (action === 'enable') {
        return { status: 200, body: await service.setControlEnabled(true) };
      } else if (action === 'disable') {
        return { status: 200, body: await service.setControlEnabled(false) };
      } else if (action === 'pause') {
        service.setPaused(true);
      } else if (action === 'resume') {
        service.setPaused(false);
      } else if (action === 'reconnect') {
        await service.reconnect();
      } else {
        return {
          status: 400,
          body: { error: 'action must be enable, disable, pause, resume or reconnect' },
        };
      }
      return { status: 200, body: service.getStatus() };
    } catch (err) {
      return {
        status: 502,
        body: { error: err instanceof Error ? err.message : String(err) },
      };
    }
  };
}
