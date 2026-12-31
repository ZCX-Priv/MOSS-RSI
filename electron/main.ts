// electron/main.ts
// MOSS Electron 主进程入口（GUI 客户端 + WebUI 服务面板 + TUI 托盘宿主 + 托盘 + 控制通道）。
//
// 启动模式：
// - 图标入口（无 --ui 参数）：按 config.ui.default + 环境能力矩阵解析生效默认 UI；
// - 显式内部参数 --ui=gui|webui|tui：由公开 CLI 分发器在能力校验后传入；
// - GUI = 完整前端 GUI 客户端窗口（直接加载后端 HTTP / 开发态 Vite）；
//   WebUI = ServerUI 服务面板 + 托盘 + 默认浏览器；
//   TUI = Electron 常驻托盘并托管后端 + 打开终端运行 `moss tui` 连接该后端。

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir, hostname, networkInterfaces, release, type } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  nativeTheme,
  powerMonitor,
  screen,
  session,
  shell,
} from 'electron';

import { detectHostUiCapabilities, isUiKind, type UiKind } from '../src/core/ui-environment';
import { BackendManager } from './gui/backend';
import { type CliRegistrationResult, ensureCliRegistered } from './gui/cli-registration';
import { GuiConfig, type GuiLocale, readStoredLocale } from './gui/config';
import { ControlServer, type GuiWindowMode } from './gui/control-server';
import { DevToolsManager, prepareDevToolsPreferences } from './gui/devtools';
import {
  executeMainGuiAction,
  type GuiAction,
  isMainGuiAction,
  isRendererGuiAction,
  openGuiLogsFolder,
} from './gui/gui-actions';
import {
  type GuiPaths,
  migrateLegacyGuiLayout,
  resolveControlPipePath,
  resolveGuiPaths,
} from './gui/paths';
import { registerServerUiProtocol, registerServerUiScheme } from './gui/server-ui-protocol';
import { ServerUiWindowManager } from './gui/server-ui-window';
import { matchGuiShortcut } from './gui/shortcuts';
import { GuiTrace } from './gui/trace';
import { createGuiTray } from './gui/tray';
import { spawnTuiTerminal } from './gui/tui-terminal';
import { type GuiLaunchIntent, parseGuiLaunchIntent, routeGuiLaunch } from './gui/ui-mode';
import { configurePermissions, resolveWindowIcon, WindowManager } from './gui/window';
import type { WindowChromePayload } from './gui/window-chrome';

const SESSION_STARTED_AT = Date.now();
const BOOT_AT = Number(process.env.MOSS_BOOT_AT) || SESSION_STARTED_AT;

const earlyDataDir = process.env.MOSS_DATA_DIR?.trim()
  ? resolve(process.env.MOSS_DATA_DIR.trim())
  : join(homedir(), '.moss');
migrateLegacyGuiLayout(earlyDataDir);
const earlyProfileDir = join(earlyDataDir, 'gui', 'profile');
try {
  mkdirSync(earlyProfileDir, { recursive: true });
  app.setPath('userData', earlyProfileDir);
  app.setPath('sessionData', earlyProfileDir);
} catch {
  // 路径设置失败时使用 Electron 默认 userData
}

// DevTools 语言跟随 MOSS 界面语言（默认中文）：启动前预置语言偏好、关闭语言推荐横条并锁定 Chromium locale，
// 确保首次打开 DevTools 即为正确语言，不出现 "Switch to Chinese" 横条与停靠方式突变。
const earlyLocale = readStoredLocale(earlyDataDir);
prepareDevToolsPreferences(earlyProfileDir, earlyLocale);
app.commandLine.appendSwitch('lang', earlyLocale === 'en' ? 'en-US' : 'zh-CN');

const earlyDevMode = !app.isPackaged || process.env.MOSS_GUI_DEV === '1';
const earlyBackendRoot = earlyDevMode
  ? resolve(__dirname, '..')
  : join(process.resourcesPath, 'moss');

app.setName('MOSS');
if (process.platform === 'win32') {
  app.setAppUserModelId('com.solo-thinker.moss');
}
// 自定义协议必须在 app ready 之前注册为安全标准协议（ES Module / fetch 需要）
registerServerUiScheme();

type LaunchResolution = { kind: 'run'; ui: UiKind } | { kind: 'error'; message: string };

let mainLogPath: string | null = null;
function logMain(message: string, error?: unknown): void {
  const suffix =
    error instanceof Error ? `: ${error.message}` : error !== undefined ? `: ${String(error)}` : '';
  const line = `[${new Date().toISOString()}] [moss-gui] ${message}${suffix}\n`;
  console.log(line.trimEnd());
  if (!mainLogPath) return;
  try {
    mkdirSync(dirname(mainLogPath), { recursive: true });
    appendFileSync(mainLogPath, line, 'utf8');
  } catch {
    // 日志失败不影响运行
  }
}

let windowManager: WindowManager | null = null;
let serverUiWindow: ServerUiWindowManager | null = null;
/** 当前唯一主 UI（单 UI 生命周期：同一时间只运行 GUI / ServerUI / TUI 之一）。 */
let primaryUi: 'gui' | 'webui' | 'tui' | null = null;
/** 懒创建窗口管理器的工厂（按需只创建当前主 UI 对应的管理器）。 */
let createWindowManager: (() => WindowManager) | null = null;
let createServerUiWindow: (() => ServerUiWindowManager) | null = null;
let controlServer: ControlServer | null = null;
let backendManager: BackendManager | null = null;
let guiConfig: GuiConfig | null = null;
let devToolsManager: DevToolsManager | null = null;
let guiTrace: GuiTrace | null = null;
let guiPaths: GuiPaths | null = null;
/** TUI 终端启动单飞/短防抖：避免托盘连续点击重复开终端标签 */
let tuiLaunchInFlight: Promise<void> | null = null;
let lastTuiLaunchAt = 0;
/** applyGuiIntent('tui') 单飞：避免并发等待/重复销毁窗口 */
let tuiIntentInFlight: Promise<void> | null = null;
let quitting = false;
let cleanedUp = false;
let backendStarted = false;
let pendingOpenBrowser = false;
let guiReady = false;
let pendingIncomingLaunch: LaunchResolution | null = null;
const activeModes = new Set<GuiWindowMode>();
/** 操作系统首选语言（app ready 后填充；独立于 MOSS 自身 --lang，供前端自动检测） */
let systemLanguages: string[] = [];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function sendAll(channel: string, payload: unknown): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

function buildApplicationMenu(): Menu | null {
  if (process.platform !== 'darwin') return null;
  const template: MenuItemConstructorOptions[] = [
    { role: 'appMenu' },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' },
  ];
  return Menu.buildFromTemplate(template);
}

/** ServerUI 顶栏/快捷键允许发送给主进程的动作白名单（不包含新建任务/窗口等 GUI 专属动作）。 */
const SERVER_UI_ALLOWED_ACTIONS: ReadonlySet<GuiAction> = new Set<GuiAction>([
  'close-window',
  'quit',
  'edit-undo',
  'edit-redo',
  'edit-cut',
  'edit-copy',
  'edit-paste',
  'view-fullscreen',
  'view-zoom-in',
  'view-zoom-out',
  'view-zoom-reset',
  'toggle-devtools',
  'open-logs',
  'open-data-dir',
]);

/** 主机地址：优先本机非回环 IPv4，回退后端监听地址。 */
function resolveHostAddress(fallbackOrigin: string): string {
  try {
    for (const list of Object.values(networkInterfaces())) {
      for (const info of list ?? []) {
        if (info.family === 'IPv4' && !info.internal && info.address) return info.address;
      }
    }
  } catch {
    // 忽略网络接口读取失败
  }
  try {
    return new URL(fallbackOrigin).hostname;
  } catch {
    return '127.0.0.1';
  }
}

/** ServerUI 预加载桥所需的运行期信息快照（每次调用实时读取后端状态）。 */
function buildServerUiInfo(): Record<string, unknown> {
  const backend = backendManager;
  const paths = guiPaths;
  const status = backend?.getStatus();
  const origin = backend?.getOrigin() ?? 'http://127.0.0.1:7766';
  const getSystemVersion = (process as NodeJS.Process & { getSystemVersion?: () => string })
    .getSystemVersion;
  const osVersion =
    typeof getSystemVersion === 'function' ? getSystemVersion.call(process) : release();
  return {
    platform: process.platform,
    version: paths?.version ?? app.getVersion(),
    backendOrigin: origin,
    backendPort: backend?.getPort() ?? 7766,
    backendReady: backend?.isReady() ?? false,
    backendOwned: backend?.isOwned() ?? false,
    backendPid: status?.pid ?? null,
    isPackaged: paths?.isPackaged === true,
    dataDir: paths?.dataDir ?? '',
    logsDir: paths?.logsDir ?? '',
    configPath: paths ? join(paths.dataDir, 'config', 'config.json') : '',
    appRoot: paths?.appRoot ?? '',
    hostname: hostname(),
    osType: type(),
    osRelease: release(),
    osVersion,
    hostAddress: resolveHostAddress(origin),
  };
}

function registerIpc(): void {
  ipcMain.on('moss:gui:info', (event) => {
    const backend = backendManager;
    const paths = guiPaths;
    event.returnValue = {
      platform: process.platform,
      version: paths?.version ?? app.getVersion(),
      backendOrigin: backend?.getOrigin() ?? 'http://127.0.0.1:7766',
      isPackaged: backend ? paths?.isPackaged === true : app.isPackaged,
      systemLanguages: [...systemLanguages],
    };
  });

  ipcMain.handle('moss:gui:open-external', async (_event, url: unknown): Promise<void> => {
    if (typeof url !== 'string') return;
    if (/^https?:/i.test(url) || /^mailto:/i.test(url)) {
      await shell.openExternal(url);
    }
  });

  ipcMain.on('moss:gui:report', (_event, channel: unknown, payload: unknown) => {
    if (typeof channel !== 'string') return;
    if (isRecord(payload)) {
      const wall = typeof payload.wall === 'number' ? payload.wall : null;
      guiTrace?.mark(`renderer:${channel}`, {
        ...payload,
        ...(wall !== null ? { wallFromBootMs: Math.round(wall - BOOT_AT) } : {}),
      });
      return;
    }
    guiTrace?.mark(`renderer:${channel}`);
  });

  ipcMain.on('moss:gui:sync-window-chrome', (event, payload: unknown) => {
    if (!isRecord(payload)) return;
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    const durationMs =
      typeof payload.durationMs === 'number' &&
      Number.isFinite(payload.durationMs) &&
      payload.durationMs > 0 &&
      payload.durationMs <= 2000
        ? payload.durationMs
        : undefined;
    const originX = payload.originX;
    const originY = payload.originY;
    const revealRadius = payload.revealRadius;
    const hasGeometry =
      durationMs !== undefined &&
      typeof originX === 'number' &&
      Number.isFinite(originX) &&
      typeof originY === 'number' &&
      Number.isFinite(originY) &&
      typeof revealRadius === 'number' &&
      Number.isFinite(revealRadius) &&
      revealRadius > 0;
    const theme: 'light' | 'dark' | undefined =
      payload.theme === 'light' || payload.theme === 'dark' ? payload.theme : undefined;
    const chromePayload: WindowChromePayload = {
      ...(typeof payload.color === 'string' ? { color: payload.color } : {}),
      ...(typeof payload.symbolColor === 'string' ? { symbolColor: payload.symbolColor } : {}),
      ...(theme !== undefined ? { theme } : {}),
      ...(durationMs !== undefined ? { durationMs } : {}),
      ...(hasGeometry ? { originX, originY, revealRadius } : {}),
    };
    if (windowManager?.hasWindow(win)) {
      windowManager.syncWindowChrome(win, chromePayload);
      return;
    }
    if (serverUiWindow?.hasWindow(win)) {
      serverUiWindow.syncWindowChrome(win, chromePayload);
    }
  });

  ipcMain.on('moss:gui:action', (event, action: unknown) => {
    if (!isMainGuiAction(action)) return;
    if (!guiPaths) return;
    const win = BrowserWindow.fromWebContents(event.sender);
    // ServerUI 窗口只允许其顶栏/快捷键适用的动作（新建任务/窗口等 GUI 专属动作忽略）
    if (win && serverUiWindow?.hasWindow(win) && !SERVER_UI_ALLOWED_ACTIONS.has(action)) return;
    executeMainGuiAction(action, {
      windows: windowManager,
      paths: guiPaths,
      win,
      toggleDevTools: (target) => devToolsManager?.toggle(target),
    });
  });

  // ServerUI 专用桥：服务状态查询 / 启停控制 / 复制 / 打开目录
  ipcMain.on('moss:serverui:info', (event) => {
    event.returnValue = buildServerUiInfo();
  });

  ipcMain.handle('moss:serverui:start', async () => {
    const backend = backendManager;
    if (!backend) return { ok: false, error: '后端管理器未初始化', info: null };
    const ok = backend.isReady() ? true : await backend.start();
    return {
      ok,
      ...(ok ? {} : { error: '后端启动失败' }),
      info: buildServerUiInfo(),
    };
  });

  ipcMain.handle('moss:serverui:stop', async () => {
    const backend = backendManager;
    if (!backend) return { ok: false, error: '后端管理器未初始化', info: null };
    const result = await backend.stopService();
    sendAll('moss:gui:backend-status', {
      ready: backend.isReady(),
      port: backend.getPort(),
      owned: backend.isOwned(),
    });
    return { ...result, info: buildServerUiInfo() };
  });

  ipcMain.handle('moss:serverui:restart', async () => {
    const backend = backendManager;
    if (!backend) return { ok: false, error: '后端管理器未初始化', info: null };
    const ok = await backend.restartService();
    return {
      ok,
      ...(ok ? {} : { error: '后端重启失败' }),
      info: buildServerUiInfo(),
    };
  });

  ipcMain.handle('moss:serverui:copy', (_event, text: unknown) => {
    if (typeof text !== 'string' || !text) return false;
    clipboard.writeText(text);
    return true;
  });

  ipcMain.handle('moss:serverui:open-logs', () => {
    if (guiPaths) openGuiLogsFolder(guiPaths);
  });

  ipcMain.handle('moss:serverui:open-data-dir', async () => {
    if (guiPaths) await shell.openPath(guiPaths.dataDir);
  });
}

/** 主进程统一处理窗口快捷键（菜单上显示的快捷键均走这里，与菜单点击共用同一动作）。 */
function attachGuiShortcuts(win: BrowserWindow, serverUiOnly = false): void {
  win.webContents.on('before-input-event', (event, input) => {
    const action = matchGuiShortcut(input);
    if (!action) return;
    event.preventDefault();
    if (isRendererGuiAction(action)) {
      // ServerUI 不处理新建任务/窗口/设置/关于等 GUI 渲染动作
      if (serverUiOnly) return;
      win.webContents.send('moss:gui:menu-action', action);
      return;
    }
    if (!guiPaths) return;
    if (serverUiOnly && !SERVER_UI_ALLOWED_ACTIONS.has(action)) return;
    executeMainGuiAction(action, {
      windows: windowManager,
      paths: guiPaths,
      win,
      toggleDevTools: (target) => devToolsManager?.toggle(target),
    });
  });
}

/**
 * 为后端 API 请求自动注入 Bearer token（替代原自定义协议代理的 token 注入）：
 * 仅对后端 origin（以及开发态 devUrl）的 /api/ 请求生效，绝不向外部站点泄漏 token。
 */
function installBackendAuthInjection(
  backend: BackendManager,
  config: GuiConfig,
  devUrl: string | undefined,
): void {
  const matchesApiUrl = (url: string): boolean => {
    if (!url) return false;
    const origin = backend.getOrigin();
    if (url.startsWith(`${origin}/api/`)) return true;
    if (devUrl) {
      try {
        const devOrigin = new URL(devUrl).origin;
        const candidate = new URL(url);
        return candidate.origin === devOrigin && candidate.pathname.startsWith('/api/');
      } catch {
        return false;
      }
    }
    return false;
  };

  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ['http://*/*'] },
    (details, callback) => {
      const token = config.getToken();
      if (!token || !matchesApiUrl(details.url)) {
        callback({ requestHeaders: details.requestHeaders });
        return;
      }
      const requestHeaders: Record<string, string> = {};
      for (const [key, value] of Object.entries(details.requestHeaders)) {
        if (key.toLowerCase() === 'authorization') continue;
        requestHeaders[key] = value;
      }
      requestHeaders.Authorization = `Bearer ${token}`;
      callback({ requestHeaders });
    },
  );
}

/** 读取操作系统首选语言列表（需在 app ready 后调用）；失败回退系统区域设置。 */
function readPreferredSystemLanguages(): string[] {
  try {
    const preferred = app.getPreferredSystemLanguages();
    const valid = preferred.filter((tag) => typeof tag === 'string' && tag.trim().length > 0);
    if (valid.length > 0) return valid;
  } catch {
    // 忽略：回退系统区域设置
  }
  try {
    const fallback = app.getSystemLocale();
    if (typeof fallback === 'string' && fallback.trim().length > 0) return [fallback];
  } catch {
    // 忽略
  }
  return [];
}

function readSavedUi(dataDir: string): UiKind | undefined {
  try {
    const filePath = join(dataDir, 'config', 'config.json');
    if (!existsSync(filePath)) return undefined;
    const raw: unknown = JSON.parse(readFileSync(filePath, 'utf8'));
    if (!isRecord(raw) || !isRecord(raw.ui)) return undefined;
    return isUiKind(raw.ui.default) ? raw.ui.default : undefined;
  } catch {
    return undefined;
  }
}

function resolveInitialLaunch(intent: GuiLaunchIntent): LaunchResolution {
  const capabilities = detectHostUiCapabilities({
    packageRoot: earlyBackendRoot,
    hasGuiRuntime: () => true,
  });
  const route = routeGuiLaunch(intent, readSavedUi(earlyDataDir), capabilities);
  if (route.kind === 'run') return { kind: 'run', ui: route.ui };
  return { kind: 'error', message: route.error };
}

function parseLaunchPayload(value: unknown): LaunchResolution | null {
  if (!isRecord(value)) return null;
  if (value.kind === 'run' && isUiKind(value.ui)) {
    return { kind: 'run', ui: value.ui };
  }
  if (value.kind === 'error' && typeof value.message === 'string') {
    return { kind: 'error', message: value.message };
  }
  return null;
}

function buildTuiTerminalEnv(paths: GuiPaths): NodeJS.ProcessEnv {
  const hostEnv = {
    MOSS_GUI_PID: String(process.pid),
    // 宿主已知后端地址：TUI 包装器直接用它启动 TUI，BootScreen 自己等待健康，避免终端静默黑窗
    MOSS_BACKEND_URL: backendManager?.getOrigin() ?? '',
  };
  if (paths.isPackaged) {
    return {
      ...hostEnv,
      MOSS_GUI_EXE: process.execPath,
      MOSS_GUI_APP: dirname(process.execPath),
      // 终端内 `moss tui` 直接运行 TUI 并连接 Electron 已托管的后端，禁止递归再启动 Electron
      MOSS_TUI_DIRECT: '1',
    };
  }
  return {
    ...hostEnv,
    ...(process.env.MOSS_GUI_EXE ? { MOSS_GUI_EXE: process.env.MOSS_GUI_EXE } : {}),
    MOSS_GUI_APP: paths.devRoot,
    MOSS_GUI_MAIN: join(paths.devRoot, 'electron-dist', 'main.cjs'),
    MOSS_TUI_DIRECT: '1',
  };
}

async function launchTuiTerminal(): Promise<void> {
  if (!guiPaths) return;
  if (tuiLaunchInFlight) return tuiLaunchInFlight;
  if (Date.now() - lastTuiLaunchAt < 1500) return;
  lastTuiLaunchAt = Date.now();
  const paths = guiPaths;
  tuiLaunchInFlight = (async () => {
    const result = await spawnTuiTerminal(
      { bunPath: paths.bunPath, mossJsPath: paths.mossJsPath },
      buildTuiTerminalEnv(paths),
    );
    if (!result.ok) {
      logMain('tui terminal launch failed', result.error ?? 'unknown');
      dialog.showErrorBox('MOSS', result.error ?? '启动 TUI 失败');
    }
  })().finally(() => {
    tuiLaunchInFlight = null;
  });
  return tuiLaunchInFlight;
}

function syncModes(): void {
  controlServer?.updateModes(Array.from(activeModes));
}

function ensureBackendStarted(): void {
  if (backendStarted || !backendManager) return;
  backendStarted = true;
  void backendManager.start().then((ok) => {
    if (!ok) logMain('backend start did not become ready');
  });
}

function ensureWindowManager(): WindowManager | null {
  if (!windowManager && createWindowManager) windowManager = createWindowManager();
  return windowManager;
}

function ensureServerUiWindow(): ServerUiWindowManager | null {
  if (!serverUiWindow && createServerUiWindow) serverUiWindow = createServerUiWindow();
  return serverUiWindow;
}

function openWebUiInBrowser(): void {
  if (!backendManager) return;
  if (backendManager.isReady()) void shell.openExternal(backendManager.getOrigin());
  else pendingOpenBrowser = true;
}

/** 显示当前主 UI（托盘「显示主界面」/ 控制通道 show / app activate 使用）。 */
function showPrimaryUi(): void {
  if (primaryUi === 'tui') {
    void launchTuiTerminal();
    return;
  }
  if (primaryUi === 'webui') {
    ensureServerUiWindow()?.show();
    return;
  }
  if (primaryUi === 'gui') {
    ensureWindowManager()?.show();
    return;
  }
  void routeIconEntry();
}

/** 锁屏前各主 UI 窗口是否可见（解锁后据此决定是否恢复显示） */
let visibleBeforeLock: { gui: boolean; webui: boolean } = { gui: false, webui: false };

/**
 * 锁屏/睡眠唤醒/显示器变化后的主进程自愈：
 * - 窗口被系统隐藏/最小化/移到离屏位置/渲染进程崩溃 → 恢复显示并归位；
 * - 通知渲染进程做 WS 探活与状态重对齐（见 preload onSystemResume）。
 */
function recoverAfterSystemResume(reason: 'unlock' | 'resume'): void {
  logMain('session resume', { reason, primaryUi });
  if (primaryUi === 'gui') {
    windowManager?.recoverAfterSystemResume({ wasVisible: visibleBeforeLock.gui });
  } else if (primaryUi === 'webui') {
    serverUiWindow?.recoverAfterSystemResume({ wasVisible: visibleBeforeLock.webui });
  }
  sendAll('moss:gui:system-resume', { reason });
}

function registerPowerLifecycle(): void {
  powerMonitor.on('lock-screen', () => {
    visibleBeforeLock = {
      gui: windowManager?.isVisible() ?? false,
      webui: serverUiWindow?.isVisible() ?? false,
    };
    logMain('session locked', visibleBeforeLock);
  });
  powerMonitor.on('unlock-screen', () => recoverAfterSystemResume('unlock'));
  powerMonitor.on('resume', () => recoverAfterSystemResume('resume'));
  const revalidate = (): void => {
    windowManager?.revalidateWindowBounds();
    serverUiWindow?.revalidateWindowBounds();
  };
  screen.on('display-added', revalidate);
  screen.on('display-removed', revalidate);
  screen.on('display-metrics-changed', revalidate);
}

async function applyGuiIntent(ui: UiKind, options: { openBrowser?: boolean } = {}): Promise<void> {
  if (!backendManager) return;
  ensureBackendStarted();
  if (ui === 'tui') {
    if (tuiIntentInFlight) return tuiIntentInFlight;
    tuiIntentInFlight = (async () => {
      // 单实例切换主 UI：销毁旧的 GUI/ServerUI 窗口，保留托盘与托管后端
      if (primaryUi === 'gui') windowManager?.destroy();
      else if (primaryUi === 'webui') serverUiWindow?.destroy();
      primaryUi = 'tui';
      activeModes.clear();
      syncModes();
      // 不再等待 whenResponsive（最长 10s 无反馈）：TUI 自带 BootScreen 等待后端健康。
      // 仅短暂等待后端进程就绪，随后立刻打开终端；后端未就绪时由 TUI 自行重试。
      const ready = await backendManager.whenReady(3_000);
      if (!ready) logMain('backend not ready before tui launch');
      await launchTuiTerminal();
    })().finally(() => {
      tuiIntentInFlight = null;
    });
    return tuiIntentInFlight;
  }
  const nextUi: 'gui' | 'webui' = ui === 'gui' ? 'gui' : 'webui';

  if (primaryUi === nextUi) {
    if (nextUi === 'gui') {
      ensureWindowManager()?.show();
    } else {
      ensureServerUiWindow()?.show();
      if (options.openBrowser === true) openWebUiInBrowser();
    }
    return;
  }

  // 单实例切换主 UI：销毁旧 UI 窗口，始终只运行一个 UI
  if (primaryUi === 'gui') windowManager?.destroy();
  else if (primaryUi === 'webui') serverUiWindow?.destroy();
  primaryUi = nextUi;
  activeModes.clear();
  activeModes.add(nextUi);
  syncModes();

  if (nextUi === 'gui') {
    ensureWindowManager()?.show();
    return;
  }
  ensureServerUiWindow()?.show();
  if (options.openBrowser === true) openWebUiInBrowser();
}

async function routeIconEntry(): Promise<void> {
  if (!guiPaths) return;
  const capabilities = detectHostUiCapabilities({
    packageRoot: guiPaths.backendRoot,
    hasGuiRuntime: () => true,
  });
  const route = routeGuiLaunch({ source: 'icon' }, readSavedUi(guiPaths.dataDir), capabilities);
  if (route.kind !== 'run') {
    logMain('icon route rejected', route.error);
    return;
  }
  await applyGuiIntent(route.ui, { openBrowser: false });
}

async function handleIncomingLaunch(launch: LaunchResolution): Promise<void> {
  if (launch.kind === 'error') {
    logMain('launch rejected', launch.message);
    process.stderr.write(`${launch.message}\n`);
    if (windowManager || serverUiWindow) {
      dialog.showErrorBox('MOSS', launch.message);
    }
    return;
  }
  await applyGuiIntent(launch.ui, { openBrowser: launch.ui === 'webui' });
}

function runCliRegistration(paths: GuiPaths): CliRegistrationResult {
  const icon = resolveWindowIcon(paths);
  const electronExe =
    process.platform === 'linux' && process.env.APPIMAGE ? process.env.APPIMAGE : process.execPath;
  return ensureCliRegistered({
    isPackaged: paths.isPackaged,
    bunPath: paths.bunPath,
    mossJsPath: paths.mossJsPath,
    electronExe,
    appRoot: paths.isPackaged ? dirname(process.execPath) : paths.devRoot,
    ...(paths.isPackaged ? {} : { appMain: join(paths.devRoot, 'electron-dist', 'main.cjs') }),
    ...(icon ? { iconPath: icon } : {}),
  });
}

/** DevTools 原生窗口辅助脚本路径：打包态必须位于 asar 外的 resources/assets。 */
function resolveDevToolsScriptPath(paths: GuiPaths): string {
  const candidates = app.isPackaged
    ? [
        join(paths.assetDir, 'win32-devtools-icon.ps1'),
        join(process.resourcesPath, 'assets', 'win32-devtools-icon.ps1'),
        join(__dirname, 'win32-devtools-icon.ps1'),
      ]
    : [join(__dirname, 'win32-devtools-icon.ps1'), join(paths.assetDir, 'win32-devtools-icon.ps1')];
  for (const candidate of candidates) {
    if (candidate && existsSync(candidate)) return candidate;
  }
  return join(__dirname, 'win32-devtools-icon.ps1');
}

async function cleanup(): Promise<void> {
  if (cleanedUp) return;
  cleanedUp = true;
  try {
    controlServer?.stop();
  } catch {
    // 忽略
  }
  try {
    await backendManager?.stop();
  } catch {
    // 忽略
  }
  guiConfig?.dispose();
  devToolsManager?.dispose();
  devToolsManager = null;
  guiTrace?.mark('quit');
  guiTrace?.flush();
  app.exit(0);
}

async function bootstrap(initialLaunch: LaunchResolution): Promise<void> {
  app.on('activate', () => {
    showPrimaryUi();
  });

  app.on('window-all-closed', () => {
    // 常驻托盘：不退出
  });

  app.on('before-quit', (event) => {
    if (cleanedUp) return;
    if (quitting) {
      event.preventDefault();
      return;
    }
    quitting = true;
    event.preventDefault();
    windowManager?.setQuitting(true);
    serverUiWindow?.setQuitting(true);
    void cleanup();
  });

  process.on('SIGINT', () => app.quit());
  process.on('SIGTERM', () => app.quit());
  process.on('uncaughtException', (err) => logMain('uncaughtException', err));
  process.on('unhandledRejection', (err) => logMain('unhandledRejection', err));

  // 路径/配置/后端管理器在 app ready 前即可解析：先拉起 Bun 后端，与 Electron 初始化并行，
  // 窗口创建时后端通常已就绪，避免「先等 app ready → 再启动后端 → 再加载页面」的串行等待。
  const version = app.getVersion();
  const devMode = !app.isPackaged || process.env.MOSS_GUI_DEV === '1';
  const paths = resolveGuiPaths({
    isPackaged: !devMode,
    resourcesPath: process.resourcesPath,
    version,
    dataDir: earlyDataDir,
  });
  guiPaths = paths;
  mainLogPath = paths.logFile;
  try {
    mkdirSync(paths.logsDir, { recursive: true });
  } catch {
    // 忽略
  }

  const trace = new GuiTrace(paths.logsDir, version, BOOT_AT);
  guiTrace = trace;

  const config = new GuiConfig({ dataDir: paths.dataDir }, () => {
    trace.mark('config_changed');
    const nextLocale = config.getLocale();
    if (devToolsManager && nextLocale !== devToolsManager.getLocale()) {
      devToolsManager.onLocaleChanged(nextLocale);
    }
  });
  guiConfig = config;

  const backend = new BackendManager(paths, () => config.getPort());
  backendManager = backend;

  // 后端事件监听必须在 start() 之前挂载：避免后端在 app ready 前就绪导致 ready 事件丢失
  backend.on('ready', (payload: unknown) => {
    const data = isRecord(payload) ? payload : {};
    const port = typeof data.port === 'number' ? data.port : backend.getPort();
    trace.mark('backend_health', { port });
    config.refresh();
    config.watch();
    controlServer?.updateBackendPort(port);
    sendAll('moss:gui:backend-status', { ready: true, port, owned: backend.isOwned() });
    if (pendingOpenBrowser && activeModes.has('webui')) {
      pendingOpenBrowser = false;
      void shell.openExternal(backend.getOrigin());
    }
  });

  backend.on('down', (payload: unknown) => {
    const data = isRecord(payload) ? payload : {};
    logMain('backend exited', data.code);
    sendAll('moss:gui:backend-status', {
      ready: false,
      port: backend.getPort(),
      owned: backend.isOwned(),
    });
  });

  backend.on('unavailable', (payload: unknown) => {
    const data = isRecord(payload) ? payload : {};
    logMain('backend unavailable', data.port);
    sendAll('moss:gui:backend-status', {
      ready: false,
      port: backend.getPort(),
      owned: backend.isOwned(),
    });
  });

  backend.on('fatal', (payload: unknown) => {
    const data = isRecord(payload) ? payload : {};
    logMain('backend fatal', data.restarts);
    sendAll('moss:gui:backend-status', {
      ready: false,
      port: backend.getPort(),
      owned: backend.isOwned(),
    });
    dialog.showErrorBox(
      'MOSS 内核启动失败',
      'Bun 内核连续启动失败。请查看 ~/.moss/logs/gui.log，或从托盘菜单重启内核。',
    );
  });

  backend.on('error', (err: unknown) => {
    logMain('backend error', err);
  });

  if (initialLaunch.kind !== 'error') ensureBackendStarted();

  await app.whenReady();

  // 系统首选语言（独立于 MOSS 自身 --lang，供前端「自动检测」使用）
  systemLanguages = readPreferredSystemLanguages();

  // ServerUI 通过本地自定义协议加载 dist/server-ui（不依赖后端 HTTP，停止后仍可打开面板）
  registerServerUiProtocol(join(paths.backendRoot, 'dist', 'server-ui'));
  trace.mark('app_ready');

  if (initialLaunch.kind === 'error') {
    logMain('launch rejected', initialLaunch.message);
    process.stderr.write(`${initialLaunch.message}\n`);
    dialog.showErrorBox('MOSS', initialLaunch.message);
    app.quit();
    return;
  }

  config.watch();

  const devTools = new DevToolsManager({
    profileDir: paths.profileDir,
    locale: config.getLocale(),
    iconPath: resolveWindowIcon(paths),
    scriptPath: resolveDevToolsScriptPath(paths),
    initialTheme: nativeTheme.shouldUseDarkColors ? 'dark' : 'light',
  });
  devToolsManager = devTools;

  const devUrl = process.env.MOSS_GUI_DEV_URL?.trim() || undefined;
  const windowOptions: {
    paths: GuiPaths;
    preloadPath: string;
    trace: GuiTrace;
    backend: BackendManager;
    devUrl?: string;
    getLocale: () => GuiLocale;
    onWindowCreated: (win: BrowserWindow) => void;
    onChromeApplied: (win: BrowserWindow, color: string) => void;
    onThemeSync: (win: BrowserWindow, theme: 'light' | 'dark') => void;
  } = {
    paths,
    preloadPath: join(__dirname, 'preload.cjs'),
    trace,
    backend,
    getLocale: () => config.getLocale(),
    onWindowCreated: (win) => {
      attachGuiShortcuts(win);
      devTools.registerWindow(win);
    },
    onChromeApplied: (win, color) => devTools.updateDockBarColor(win, color),
    onThemeSync: (win, theme) => devTools.setWindowTheme(win, theme),
    ...(devUrl ? { devUrl } : {}),
  };
  // 单 UI 生命周期：按需懒创建当前主 UI 对应的窗口管理器，不为未选 UI 创建窗口/加载页面
  createWindowManager = () => {
    const manager = new WindowManager(windowOptions);
    windowManager = manager;
    return manager;
  };
  createServerUiWindow = () => {
    const manager = new ServerUiWindowManager({
      paths,
      backend,
      preloadPath: join(__dirname, 'server-ui-preload.cjs'),
      onWindowCreated: (win) => {
        attachGuiShortcuts(win, true);
        devTools.registerWindow(win);
      },
      onChromeApplied: (win, color) => devTools.updateDockBarColor(win, color),
      onThemeSync: (win, theme) => devTools.setWindowTheme(win, theme),
    });
    serverUiWindow = manager;
    return manager;
  };
  devTools.setChromeColorProvider((win) => {
    if (windowManager?.hasWindow(win)) return windowManager.getChromeColor(win);
    if (serverUiWindow?.hasWindow(win)) return serverUiWindow.getChromeColor(win);
    return windowManager?.getChromeColor(win) ?? '#171717';
  });

  registerIpc();
  installBackendAuthInjection(backend, config, devUrl);
  configurePermissions(() => [backend.getOrigin(), ...(devUrl ? [devUrl] : [])]);
  Menu.setApplicationMenu(buildApplicationMenu());

  // 先创建托盘：TUI 模式需要等待后端就绪，期间托盘图标应立即可见
  createGuiTray(paths, {
    show: () => {
      showPrimaryUi();
    },
    openWebUI: () => {
      void shell.openExternal(backend.getOrigin());
    },
    restartBackend: () => {
      void backend.restart().then((ok) => {
        if (ok) {
          trace.mark('backend_restarted');
          return;
        }
        void dialog.showMessageBox({
          type: 'info',
          title: 'MOSS',
          message: '当前内核由外部进程启动，无法从 GUI 重启。',
          detail: '请先退出外部启动的后端进程后再重试。',
        });
      });
    },
    registerCli: () => {
      const result = runCliRegistration(paths);
      void dialog.showMessageBox({
        type: result.ok ? 'info' : 'error',
        title: 'MOSS 命令行工具',
        message: result.ok ? 'moss 命令已就绪' : 'moss 命令注册失败',
        detail: result.message,
      });
    },
    quit: () => app.quit(),
  });

  pendingOpenBrowser = false;
  registerPowerLifecycle();
  await applyGuiIntent(initialLaunch.ui, { openBrowser: initialLaunch.ui === 'webui' });
  guiReady = true;
  if (pendingIncomingLaunch) {
    const queued = pendingIncomingLaunch;
    pendingIncomingLaunch = null;
    void handleIncomingLaunch(queued);
  }

  const control = new ControlServer({
    dataDir: paths.dataDir,
    pipePath: resolveControlPipePath(paths.dataDir),
    version,
    getBackendPort: () => backend.getPort(),
    getModes: () => Array.from(activeModes),
  });
  controlServer = control;
  try {
    await control.start({
      show: () => {
        showPrimaryUi();
      },
      showGui: () => {
        void applyGuiIntent('gui');
      },
      showWebui: () => {
        void applyGuiIntent('webui', { openBrowser: true });
      },
      hide: () => {
        windowManager?.hide();
        serverUiWindow?.hide();
      },
      status: () => ({
        pid: process.pid,
        version,
        startedAt: new Date(SESSION_STARTED_AT).toISOString(),
        uptimeMs: Date.now() - SESSION_STARTED_AT,
        backendPort: backend.getPort(),
        backendReady: backend.isReady(),
        backendOwned: backend.isOwned(),
        modes: Array.from(activeModes),
        guiVisible: windowManager?.isVisible() ?? false,
        serverUiVisible: serverUiWindow?.isVisible() ?? false,
      }),
      quit: () => app.quit(),
    });
  } catch (err) {
    logMain('control server start failed', err);
  }

  if (!devMode && process.env.MOSS_GUI_NO_CLI_REGISTER !== '1') {
    setTimeout(() => {
      const result = runCliRegistration(paths);
      if (result.ok) {
        logMain('cli registered', result.shimPath);
      } else {
        logMain('cli registration failed', result.message);
      }
    }, 3000);
  }

  trace.mark('main_ready');
}

const launchIntent = parseGuiLaunchIntent(process.argv);
const initialLaunch = resolveInitialLaunch(launchIntent);

if (!app.requestSingleInstanceLock({ launch: initialLaunch })) {
  app.quit();
} else {
  app.on('second-instance', (_event, _commandLine, _workingDirectory, additionalData) => {
    const payload = isRecord(additionalData) ? additionalData.launch : undefined;
    const launch = parseLaunchPayload(payload);
    if (!launch) return;
    if (!guiReady) {
      pendingIncomingLaunch = launch;
      return;
    }
    void handleIncomingLaunch(launch);
  });

  void bootstrap(initialLaunch).catch((err: unknown) => {
    logMain('bootstrap failed', err);
    dialog.showErrorBox('MOSS 启动失败', err instanceof Error ? err.message : String(err));
    app.quit();
  });
}
