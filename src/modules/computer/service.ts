// src/modules/computer/service.ts
// Computer 服务实现：持有 cua-driver mcp 子进程（stdio MCP），提供工具调用、
// 面板截图、活动记录、暂停与安装能力。
//
// 设计要点：
// - 单连接：Agent 工具与面板共用一个 cua 运行时；cua 的 session 标签用于隔离快照/token。
// - 惰性/后台连接：模块初始化不阻塞内核；未安装时只记录状态，等用户安装或手动安装后重连。
// - 不自动安装、不自启、不改 PATH；安装是面板中的显式用户动作。
// - 截图落盘在 ~/.moss/computer；cua 的 screenshot_out_file 直接写文件，避免 base64 经 stdio 往返。

import { createHash, randomUUID } from 'node:crypto';
import { existsSync, statSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve, sep } from 'node:path';

import { t } from '../../core/i18n';
import type { ConfigService, Environment, EventBus, Logger } from '../../core/types';
import { McpClient, type McpToolInfo, type McpToolResult, type ServerConfig } from '../mcp/client';
import { type InstallerProxy, startInstallerProxy } from './install-proxy';
import {
  type ComputerDirs,
  ensureComputerDirs,
  getComputerDirs,
  newLivePath,
  newScreenshotPath,
  pruneComputerFiles,
  pruneLiveAfterCapture,
  resolveCuaDriverPath,
} from './paths';
import type {
  ComputerActivity,
  ComputerCallOptions,
  ComputerCapture,
  ComputerConnectionState,
  ComputerFocusResult,
  ComputerHealth,
  ComputerHealthCheck,
  ComputerInstallStatus,
  ComputerOverlayWindow,
  ComputerPreviewTarget,
  ComputerProcessWindow,
  ComputerScreenInfo,
  ComputerService,
  ComputerStatus,
  ComputerToolResult,
  ComputerWindowTarget,
} from './types';
import {
  getCursorPosition as getNativeCursorPosition,
  getForegroundWindowInfo as getNativeForegroundWindow,
  getNativeLastActivePopup,
  getUserIdleMs as getNativeUserIdleMs,
  initNativeWindows,
  isCuaOverlayWindow,
  isInternalWindowClass,
  isNativeWindowEnumerationAvailable,
  isTransientWindowClass,
  listNativeWindows,
  type NativeWindowInfo,
  setCursorPosition as setNativeCursorPosition,
} from './win32';

const CONNECT_TIMEOUT_MS = 15_000;
const VERSION_TIMEOUT_MS = 5_000;
const INSTALL_TIMEOUT_MS = 300_000;
const MAX_ACTIVITIES = 50;
/** 需要前台投递/抢焦点的动作：用户正在操作时让路 */
const USER_PRIORITY_TOOLS = new Set(['bring_to_front', 'focus', 'run_steps', 'run_script']);
/** 会话复活（start_session）超时：失败即轮换标签，不拖住截图 */
const SESSION_REVIVE_TIMEOUT_MS = 8_000;
/** 面板会话预热超时（best-effort，不阻塞连接） */
const SESSION_PREWARM_TIMEOUT_MS = 5_000;
/** 截图失败后的健康检查最小间隔（避免每 1.5s 轮询都触发诊断） */
const HEALTH_MIN_INTERVAL_MS = 30_000;
/** 会话最近操作窗口的有效期（动作侧窗口粘性；面板预览可 allowStale 跳过） */
const ACTIVE_TARGET_TTL_MS = 30_000;
/** 自动目标解析缓存（动作前后两次枚举不抖动） */
const RESOLVE_CACHE_TTL_MS = 250;
/** cua 已登记窗口 id 的缓存（原生浮层可寻址判断；避免每次动作都 list_windows） */
const CUA_WINDOW_IDS_TTL_MS = 1_500;
/** 原生浮层候选上限（Qt 弹层常见「壳 + 内容」多窗口叠加） */
const MAX_OVERLAY_CANDIDATES = 4;

/** cua 官方 Windows 安装脚本 */
const WINDOWS_INSTALLER_URL =
  'https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver/scripts/install.ps1';
/** cua 官方 macOS / Linux 安装脚本 */
const UNIX_INSTALLER_URL =
  'https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver/scripts/install.sh';

/** cua 工具 inputSchema 的最小结构（仅用于检测 session 字段） */
interface McpInputSchemaLike {
  properties?: Record<string, unknown>;
}

/** 面板截图的默认会话标签（与 Agent 会话隔离，避免替换其快照） */
const PANEL_SESSION = 'moss_panel';

/**
 * cua-driver 0.37.0 内置光标会话调色板（src/theme.rs SESSION_CURSOR_FILLS）。
 * 默认主题的颜色由会话标签最后一段决定：纯数字 n>0 → (n-1) % 9；
 * 因此把「最近主题色的索引 + 1」放在标签末段即可稳定控制颜色。
 */
const CUA_CURSOR_FILLS: ReadonlyArray<readonly [number, number, number]> = [
  [178, 132, 255],
  [247, 132, 170],
  [96, 218, 174],
  [244, 178, 66],
  [76, 204, 224],
  [221, 113, 236],
  [232, 82, 98],
  [184, 220, 54],
  [80, 126, 236],
];

/** 蓝色索引（默认主题色 #2563EB 的最近色；配置缺失/非法时回退） */
const DEFAULT_CURSOR_COLOR_INDEX = 8;

/** #RGB / #RRGGBB → [r,g,b]；非法返回 null */
function parseHexColor(value: string): [number, number, number] | null {
  const hex = value.trim().replace(/^#/, '');
  const expanded =
    hex.length === 3
      ? hex
          .split('')
          .map((c) => `${c}${c}`)
          .join('')
      : hex;
  if (!/^[0-9a-fA-F]{6}$/.test(expanded)) return null;
  return [
    Number.parseInt(expanded.slice(0, 2), 16),
    Number.parseInt(expanded.slice(2, 4), 16),
    Number.parseInt(expanded.slice(4, 6), 16),
  ];
}

/** RGB → HSL（h: 0~360，s/l: 0~1）；用于按色相而非纯 RGB 距离匹配主题色 */
function rgbToHsl([r, g, b]: readonly [number, number, number]): {
  h: number;
  s: number;
  l: number;
} {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  const delta = max - min;
  if (delta === 0) return { h: 0, s: 0, l };
  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let h: number;
  if (max === rn) h = (gn - bn) / delta + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / delta + 2;
  else h = (rn - gn) / delta + 4;
  return { h: h * 60, s, l };
}

/** 主题色 → 调色板距离（色相为主，饱和度/亮度辅助） */
function cursorColorDistance(
  target: readonly [number, number, number],
  fill: readonly [number, number, number],
): number {
  const t = rgbToHsl(target);
  const c = rgbToHsl(fill);
  const raw = Math.abs(t.h - c.h);
  const hueDiff = Math.min(raw, 360 - raw);
  return hueDiff * 2 + Math.abs(t.s - c.s) * 100 + Math.abs(t.l - c.l) * 40;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function pickString(obj: unknown, keys: string[]): string | undefined {
  if (!isObject(obj)) return undefined;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'string' && value) return value;
  }
  return undefined;
}

function pickNumber(obj: unknown, keys: string[]): number | undefined {
  if (!isObject(obj)) return undefined;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
  }
  return undefined;
}

function pickBoolean(obj: unknown, keys: string[]): boolean | undefined {
  if (!isObject(obj)) return undefined;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'boolean') return value;
  }
  return undefined;
}

/** 读取 HWND：兼容 number、十进制字符串与 0x 十六进制字符串 */
function pickHwnd(obj: unknown, keys: string[]): number | undefined {
  if (!isObject(obj)) return undefined;
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === 'number' && Number.isFinite(value)) return value;
    if (typeof value === 'string' && value.trim()) {
      const text = value.trim();
      const parsed = /^0x[0-9a-f]+$/i.test(text) ? Number.parseInt(text, 16) : Number(text);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

/** 尝试把文本解析为 JSON 对象（cua 部分工具以 text 返回结构化数据） */
function parseJsonObject(text: string): unknown {
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  if (!(trimmed.startsWith('{') || trimmed.startsWith('['))) return undefined;
  try {
    return JSON.parse(trimmed) as unknown;
  } catch {
    return undefined;
  }
}

function truncate(text: string, max = 4000): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max)}\n…（输出已截断）`;
}

/** 窗口面积（像素） */
function windowArea(bounds: { width: number; height: number }): number {
  return Math.max(0, bounds.width) * Math.max(0, bounds.height);
}

/** 两个窗口矩形是否相交 */
function rectsIntersect(
  a: { x: number; y: number; width: number; height: number },
  b: { x: number; y: number; width: number; height: number },
): boolean {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y;
}

/** 可作为自动目标的窗口（可见、非最小化、非内部/瞬态/Agent 光标浮层） */
function isUsableProcessWindow(item: ComputerProcessWindow): boolean {
  return (
    item.visible &&
    !item.minimized &&
    item.bounds.width >= 80 &&
    item.bounds.height >= 60 &&
    !isInternalWindowClass(item.className) &&
    !isTransientWindowClass(item.className) &&
    !isCuaOverlayWindow(item)
  );
}

/** MOSS 自身 UI 窗口（避免面板自动跟随截到自己形成递归画面） */
function isMossSelfWindow(item: { title: string }): boolean {
  return /\bMOSS(?:-OS)?\b/i.test(item.title);
}

/** 判断窗口是否通过 owner 链归属于某个锚点窗口（最多向上 4 层） */
function isOwnedByWindow(
  item: ComputerProcessWindow,
  anchorWindowId: number,
  byId: Map<number, ComputerProcessWindow>,
): boolean {
  let owner = item.owner;
  for (let depth = 0; depth < 4 && owner; depth += 1) {
    if (owner === anchorWindowId) return true;
    const parent = byId.get(owner);
    if (!parent) return false;
    owner = parent.owner;
  }
  return false;
}

/** 原生窗口信息 → 跨模块契约结构 */
function toProcessWindow(info: NativeWindowInfo): ComputerProcessWindow {
  return {
    windowId: info.hwnd,
    pid: info.pid,
    className: info.className,
    title: info.title,
    bounds: info.bounds,
    visible: info.visible,
    minimized: info.minimized,
    isForeground: info.isForeground,
    owner: info.owner,
    isPopup: info.isPopup,
    isToolWindow: info.isToolWindow,
    zOrder: info.zOrder,
  };
}

/** 是否为传输/连接层错误（可安全重连并重试；超时/中止不在此列） */
function isTransportErrorMessage(message: string): boolean {
  return /\bnot connected\b|connection closed|client is closed|transport closed|EPIPE|ECONNRESET|broken pipe|未连接|连接已关闭|MCP 客户端/i.test(
    message,
  );
}

/** 窗口句柄失效/窗口重建（WPS/Office 重建窗口后旧 HWND 会命中） */
function isStaleWindowErrorMessage(message: string): boolean {
  return /(window|hwnd)[^\n]{0,60}(not found|invalid|closed|不存在|已关闭|no such)|no such window|invalid window handle/i.test(
    message,
  );
}

interface ComputerServiceDeps {
  logger: Logger;
  config: ConfigService;
  env: Environment;
  eventBus: EventBus;
  /** 事件投递：指定 sessionId 发该会话，否则广播；实现方惰性解析 SERVER_INSTANCE */
  emitter: (sessionId: string | undefined, message: unknown) => void;
}

export class ComputerServiceImpl implements ComputerService {
  private readonly logger: Logger;
  private readonly config: ConfigService;
  private readonly env: Environment;
  private readonly eventBus: EventBus;
  private readonly emitter: ComputerServiceDeps['emitter'];
  private readonly dirs: ComputerDirs;

  private driverPath: string | null = null;
  private version: string | null = null;
  private connection: ComputerConnectionState = 'disconnected';
  private error: string | null = null;
  private client: McpClient | null = null;
  private connectPromise: Promise<void> | null = null;
  private tools: McpToolInfo[] = [];
  private toolMap = new Map<string, McpToolInfo>();
  private screen: ComputerScreenInfo | null = null;
  private paused = false;
  private activities: ComputerActivity[] = [];
  private disposed = false;
  /** 电脑控制总开关 */
  private controlEnabled = true;
  /** 安装进度 */
  private installStatus: ComputerInstallStatus = {
    running: false,
    phase: 'idle',
    percent: 0,
    received: 0,
    total: 0,
    message: null,
    error: null,
  };
  /** 后台安装单飞 */
  private installPromise: Promise<void> | null = null;
  /** 连接失败冷却：避免驱动无响应时每次工具调用都重新拉起进程（进程风暴） */
  private nextConnectAt = 0;
  private consecutiveConnectFailures = 0;
  /** 聚焦防抖：同一窗口 2s 内不重复前置（避免每步都闪屏） */
  private lastFocusKey = '';
  private lastFocusAt = 0;
  /**
   * cua 会话标签：logicalKey（panel / 具体 MOSS 会话）→ 当前可用标签。
   * cua 的会话一旦 end_session 就不会被普通动作复活，必须显式 start_session 或换新标签，
   * 否则面板截图会永久失败（session 'moss_panel' has ended）。
   */
  private readonly sessionLabels = new Map<string, string>();
  /** 当前主题色对应的 cua 调色板索引（null = 尚未初始化） */
  private cursorColorIndexCache: number | null = null;
  /** 会话恢复单飞：并发截图同时命中 ended 错误时只执行一次复活/轮换/重连 */
  private readonly sessionRecovering = new Map<string, Promise<void>>();
  /** 恢复失败时轮换标签的序号 */
  private sessionSeq = 0;
  /** 最近一次健康检查结果（连接失败/截图失败/手动诊断时填充） */
  private health: ComputerHealth | null = null;
  private lastHealthAt = 0;
  /** 会话 → 最近一次 Agent 操作窗口（面板自动跟随） */
  private readonly activeTargets = new Map<
    string,
    { pid: number; windowId: number; title?: string; className?: string; at: number }
  >();
  /** 自动目标解析缓存：避免一次动作前后两次 EnumWindows 造成目标抖动 */
  private readonly resolveCache = new Map<string, { at: number; target: ComputerWindowTarget }>();
  /** cua 已登记窗口 id：原生浮层能否直接当 window_id 用（按 pid 缓存） */
  private readonly cuaWindowIdsCache = new Map<number, { at: number; ids: Set<number> }>();

  constructor(deps: ComputerServiceDeps) {
    this.logger = deps.logger;
    this.config = deps.config;
    this.env = deps.env;
    this.eventBus = deps.eventBus;
    this.emitter = deps.emitter;
    this.dirs = getComputerDirs(deps.env);
  }

  /** 读取工具配置（缺省安全值） */
  private readControlConfig(): {
    controlEnabled: boolean;
    installTimeoutMs: number;
    maxActivities: number;
  } {
    let controlEnabled = true;
    let installTimeoutMs = INSTALL_TIMEOUT_MS;
    let maxActivities = MAX_ACTIVITIES;
    try {
      const tools = this.config.getAppConfig().tools as Record<string, Record<string, unknown>>;
      const cfg = tools.computer ?? {};
      if (typeof cfg.controlEnabled === 'boolean') controlEnabled = cfg.controlEnabled;
      if (typeof cfg.installTimeoutMs === 'number' && cfg.installTimeoutMs >= 60_000) {
        installTimeoutMs = Math.min(600_000, Math.trunc(cfg.installTimeoutMs));
      }
      if (typeof cfg.maxActivities === 'number' && cfg.maxActivities >= 10) {
        maxActivities = Math.min(200, Math.trunc(cfg.maxActivities));
      }
    } catch {
      // 配置不可用时使用默认值
    }
    return { controlEnabled, installTimeoutMs, maxActivities };
  }

  async initialize(): Promise<void> {
    this.controlEnabled = this.readControlConfig().controlEnabled;
    this.driverPath = resolveCuaDriverPath(this.env);
    if (!this.driverPath) {
      this.connection = 'disconnected';
      this.emitStatus();
      this.logger.info(t('computer.moduleInitializedWithoutDriver'));
      return;
    }
    // 目录准备、截图清理、版本探测与连接全部移到 warmup
    this.logger.info(t('computer.moduleInitialized'), { driverPath: this.driverPath });
  }

  /** 后台预热：目录创建 + 历史截图清理 + 原生窗口枚举 + 驱动探测/连接 */
  async warmup(): Promise<void> {
    ensureComputerDirs(this.dirs);
    try {
      pruneComputerFiles(this.dirs);
    } catch {
      // 清理失败不影响功能
    }
    // 原生窗口枚举（Windows/Bun FFI）：失败自动回退 cua list_windows，不阻塞启动
    await initNativeWindows();
    if (!this.driverPath) return;
    if (!this.controlEnabled) {
      this.logger.info('computer: 控制已禁用，跳过自动连接');
      return;
    }
    await this.bootstrapDriver();
    this.logger.info('computer: warmup completed', { driverPath: this.driverPath });
  }

  async destroy(): Promise<void> {
    this.disposed = true;
    const client = this.client;
    this.client = null;
    this.connection = 'disconnected';
    this.tools = [];
    this.toolMap.clear();
    this.sessionLabels.clear();
    this.sessionRecovering.clear();
    this.activeTargets.clear();
    this.resolveCache.clear();
    this.cuaWindowIdsCache.clear();
    this.health = null;
    this.screen = null;
    if (client) {
      try {
        await client.disconnect();
      } catch (err) {
        this.logger.warn(
          t('computer.disconnectFailed', {
            error: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }
  }

  private async bootstrapDriver(): Promise<void> {
    if (!this.driverPath) return;
    this.version = await this.readDriverVersion(this.driverPath);
    try {
      await this.ensureConnected();
    } catch (err) {
      this.logger.warn(
        t('computer.connectFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    this.emitStatus();
  }

  getStatus(): ComputerStatus {
    // 工具设置页与本页开关共用同一配置：以配置为准刷新内存开关
    this.controlEnabled = this.readControlConfig().controlEnabled;
    // 手动安装后无需重启：每次读取时重新探测一次（existsSync 成本很低）
    if (!this.driverPath) {
      this.driverPath = resolveCuaDriverPath(this.env);
    }
    const installed = !!this.driverPath && existsSync(this.driverPath);

    let maxImageDimension = 1280;
    let allowForeground = true;
    try {
      const tools = this.config.getAppConfig().tools as Record<string, Record<string, unknown>>;
      const cfg = tools.computer ?? {};
      if (typeof cfg.maxImageDimension === 'number') maxImageDimension = cfg.maxImageDimension;
      if (typeof cfg.allowForeground === 'boolean') allowForeground = cfg.allowForeground;
    } catch {
      // 配置未加载时使用默认值
    }

    return {
      installed,
      controlEnabled: this.controlEnabled,
      install: { ...this.installStatus },
      driverPath: this.driverPath,
      version: this.version,
      connection: this.connection,
      toolCount: this.tools.length,
      screen: this.screen,
      paused: this.paused,
      platform: this.env.platform,
      supported: !this.env.isAndroid,
      capabilities: {
        startSession: this.toolMap.has('start_session'),
        healthReport: this.toolMap.has('health_report'),
        desktopCapture: this.toolMap.has('get_desktop_state'),
        windowCapture: this.toolMap.has('get_window_state'),
      },
      health: this.health,
      config: { maxImageDimension, allowForeground },
      error: this.error,
    };
  }

  async ensureConnected(force = false): Promise<void> {
    if (this.disposed) throw new Error(t('computer.serviceDisposed'));
    if (!this.controlEnabled) throw new Error(t('computer.controlDisabled'));
    if (this.client && this.connection === 'connected') return;
    // 连接失败冷却：避免驱动持续无响应时每次调用都拉起新进程
    if (!force && Date.now() < this.nextConnectAt) {
      const seconds = Math.max(1, Math.ceil((this.nextConnectAt - Date.now()) / 1000));
      throw new Error(
        t('computer.connectCooldown', {
          seconds,
          error: this.error ?? t('computer.driverNotInstalled'),
        }),
      );
    }
    if (this.connectPromise) {
      await this.connectPromise;
      return;
    }
    this.connectPromise = this.doConnect();
    try {
      await this.connectPromise;
    } finally {
      this.connectPromise = null;
    }
  }

  private async doConnect(): Promise<void> {
    if (!this.driverPath) {
      this.driverPath = resolveCuaDriverPath(this.env);
    }
    if (!this.driverPath) {
      this.connection = 'disconnected';
      this.error = t('computer.driverNotInstalled');
      this.emitStatus();
      throw new Error(this.error);
    }

    this.connection = 'connecting';
    this.error = null;
    this.emitStatus();

    const driverDir = dirname(this.driverPath);
    const pathValue = `${driverDir}${sep}${process.env.PATH ?? process.env.Path ?? ''}`;
    const serverConfig: ServerConfig = {
      transport: 'stdio',
      command: this.driverPath,
      args: ['mcp'],
      env: { PATH: pathValue },
    };

    const client = new McpClient(
      'cua-driver',
      serverConfig,
      this.logger.child('cua-driver'),
      this.eventBus,
    );

    try {
      // McpClient 内部超时并关闭 transport，避免超时后留下半连接/孤儿进程
      await client.connect(CONNECT_TIMEOUT_MS);

      if (this.disposed) {
        await client.disconnect().catch(() => {});
        throw new Error(t('computer.serviceDisposed'));
      }

      this.client = client;
      this.tools = client.getTools();
      this.toolMap = new Map(this.tools.map((tool) => [tool.name, tool]));
      this.connection = 'connected';
      this.error = null;
      this.nextConnectAt = 0;
      this.consecutiveConnectFailures = 0;
      // 新连接 = 新的 transport lease：旧会话标签状态全部作废
      this.sessionLabels.clear();
      this.sessionRecovering.clear();
      this.health = null;
      this.lastHealthAt = 0;
      this.screen = await this.readScreenSize(client);
      this.emitStatus();
      this.logger.info(t('computer.connected'), {
        driverPath: this.driverPath,
        toolCount: this.tools.length,
      });
      // 预热面板会话（best-effort）：避免首次面板截图撞上「会话不存在/已结束」多一次往返
      void this.prewarmPanelSession(client);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      try {
        await client.disconnect();
      } catch {
        // 关闭失败忽略
      }
      this.client = null;
      this.tools = [];
      this.toolMap.clear();
      this.sessionLabels.clear();
      this.sessionRecovering.clear();
      this.screen = null;
      this.connection = 'error';
      this.error = message;
      this.consecutiveConnectFailures += 1;
      const backoff = Math.min(
        30_000,
        5_000 * 2 ** Math.max(0, this.consecutiveConnectFailures - 1),
      );
      this.nextConnectAt = Date.now() + backoff;
      this.emitStatus();
      throw new Error(t('computer.connectFailedWithReason', { message }));
    }
  }

  async reconnect(): Promise<void> {
    const client = this.client;
    this.client = null;
    this.connection = 'disconnected';
    this.tools = [];
    this.toolMap.clear();
    this.sessionLabels.clear();
    this.sessionRecovering.clear();
    this.activeTargets.clear();
    this.resolveCache.clear();
    this.cuaWindowIdsCache.clear();
    this.health = null;
    this.lastHealthAt = 0;
    this.screen = null;
    if (client) {
      try {
        await client.disconnect();
      } catch {
        // 忽略
      }
    }
    this.driverPath = resolveCuaDriverPath(this.env);
    this.version = this.driverPath ? await this.readDriverVersion(this.driverPath) : null;
    // 手动重连：跳过冷却并重置失败计数
    this.nextConnectAt = 0;
    this.consecutiveConnectFailures = 0;
    await this.ensureConnected(true);
  }

  isPaused(): boolean {
    return this.paused;
  }

  setPaused(paused: boolean): void {
    this.paused = paused;
    this.emitStatus();
  }

  /** 用户优先配置（读取 tools.computer；配置不可用时用安全默认值） */
  private userPriorityConfig(): {
    enabled: boolean;
    graceMs: number;
    waitMs: number;
    restoreCursor: boolean;
  } {
    const defaults = { enabled: true, graceMs: 700, waitMs: 5000, restoreCursor: true };
    try {
      const tools = this.config.getAppConfig().tools as Record<string, Record<string, unknown>>;
      const cfg = tools.computer ?? {};
      return {
        enabled:
          typeof cfg.respectUserInput === 'boolean' ? cfg.respectUserInput : defaults.enabled,
        graceMs:
          typeof cfg.userInputGraceMs === 'number' && cfg.userInputGraceMs >= 0
            ? cfg.userInputGraceMs
            : defaults.graceMs,
        waitMs:
          typeof cfg.userInputWaitMs === 'number' && cfg.userInputWaitMs >= 0
            ? cfg.userInputWaitMs
            : defaults.waitMs,
        restoreCursor:
          typeof cfg.restoreCursor === 'boolean' ? cfg.restoreCursor : defaults.restoreCursor,
      };
    } catch {
      return defaults;
    }
  }

  /** 距最近一次物理输入毫秒数（null=原生不可用） */
  getUserIdleMs(): number | null {
    return getNativeUserIdleMs();
  }

  /**
   * 等待用户空闲。返回 true 表示可以继续（原本就空闲 / 等待后空闲 / 原生不可用）；
   * false 表示用户在 timeoutMs 内持续操作，调用方应暂缓前台动作。
   */
  async waitForUserIdle(
    opts: { graceMs?: number; timeoutMs?: number; signal?: AbortSignal } = {},
  ): Promise<boolean> {
    const graceMs = Math.max(0, opts.graceMs ?? 700);
    const timeoutMs = Math.max(0, opts.timeoutMs ?? 5000);
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (opts.signal?.aborted) return false;
      const idle = getNativeUserIdleMs();
      if (idle === null) return true;
      if (idle >= graceMs) return true;
      if (Date.now() >= deadline) return false;
      await new Promise((resolve) => setTimeout(resolve, 60));
    }
  }

  /** 是否为需要用户优先让路的动作 */
  private isForegroundSensitive(tool: string, args: Record<string, unknown>): boolean {
    return args.delivery_mode === 'foreground' || USER_PRIORITY_TOOLS.has(tool);
  }

  listToolNames(): string[] {
    return this.tools.map((tool) => tool.name);
  }

  supportsTool(name: string): boolean {
    return this.toolMap.has(name);
  }

  getToolSchema(name: string): unknown | null {
    return this.toolMap.get(name)?.inputSchema ?? null;
  }

  async callTool(
    tool: string,
    args: Record<string, unknown>,
    opts: ComputerCallOptions = {},
  ): Promise<ComputerToolResult> {
    const source = opts.source ?? 'agent';
    if (source !== 'panel' && this.paused) {
      throw new Error(t('computer.pausedByUser'));
    }

    await this.ensureConnected();

    // 用户优先守卫：用户正在操作键鼠时，前台/聚焦类动作先等待让路。
    const priority = this.userPriorityConfig();
    const foregroundSensitive =
      source !== 'panel' && priority.enabled && this.isForegroundSensitive(tool, args);
    if (foregroundSensitive) {
      const idleOk = await this.waitForUserIdle({
        graceMs: priority.graceMs,
        timeoutMs: priority.waitMs,
        signal: opts.signal,
      });
      if (!idleOk) {
        throw new Error(t('computer.userBusy'));
      }
    }
    const cursorBefore =
      foregroundSensitive && priority.restoreCursor ? getNativeCursorPosition() : null;

    const startedAt = Date.now();
    try {
      const { raw, retried } = await this.invokeWithRetry(tool, args, opts);
      const result = this.normalizeResult(raw);
      if (retried) {
        result.text = `${result.text}\n${t('computer.retryAfterReconnect')}`.trim();
      }
      this.trackActiveTarget(opts);
      if (!opts.silent) {
        this.recordActivity(tool, opts, result, Date.now() - startedAt, result.isError === true);
      }
      return result;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const failed: ComputerToolResult = { text: message, images: [], isError: true };
      this.trackActiveTarget(opts);
      if (!opts.silent) {
        this.recordActivity(tool, opts, failed, Date.now() - startedAt, true);
      }
      // 工具级错误由 cua 以 isError 返回；这里抛出的多为传输/超时错误 → 标记连接失效，下次调用重连。
      if (!opts.signal?.aborted) this.markConnectionError(message);
      throw err;
    } finally {
      // 前台动作可能移动真实光标：若动作已结束且光标未被用户接手，恢复原位。
      if (cursorBefore && foregroundSensitive && priority.restoreCursor) {
        // 短暂观察窗口：先取动作落点，稍后再取一次；两次一致说明用户没有接手，
        // 才恢复光标（避免用户正在移动鼠标时被我们抢回去）。
        await new Promise((resolve) => setTimeout(resolve, 20));
        const after = getNativeCursorPosition();
        await new Promise((resolve) => setTimeout(resolve, 120));
        const settled = getNativeCursorPosition();
        if (
          after &&
          settled &&
          after.x === settled.x &&
          after.y === settled.y &&
          (after.x !== cursorBefore.x || after.y !== cursorBefore.y)
        ) {
          setNativeCursorPosition(cursorBefore.x, cursorBefore.y);
        }
      }
    }
  }

  /** Agent 调用携带目标窗口时更新会话活动目标（面板自动跟随）；窗口失效校验交给预览解析 */
  private trackActiveTarget(opts: ComputerCallOptions): void {
    if ((opts.source ?? 'agent') !== 'agent') return;
    if (typeof opts.pid !== 'number' || typeof opts.windowId !== 'number') return;
    this.setActiveTarget(opts.sessionId, {
      pid: opts.pid,
      windowId: opts.windowId,
      ...(opts.windowTitle ? { title: opts.windowTitle } : {}),
      ...(opts.windowClassName ? { className: opts.windowClassName } : {}),
    });
  }

  setActiveTarget(
    sessionId: string | undefined,
    target: { pid: number; windowId: number; title?: string; className?: string },
  ): void {
    const key = sessionId?.trim() || '__shared__';
    this.activeTargets.set(key, { ...target, at: Date.now() });
    this.resolveCache.clear();
  }

  getActiveTarget(
    sessionId?: string,
    opts: { allowStale?: boolean } = {},
  ): {
    pid: number;
    windowId: number;
    title?: string;
    className?: string;
    at: number;
  } | null {
    const key = sessionId?.trim() || '__shared__';
    const entry = this.activeTargets.get(key);
    if (!entry) return null;
    if (!opts.allowStale && Date.now() - entry.at > ACTIVE_TARGET_TTL_MS) {
      this.activeTargets.delete(key);
      return null;
    }
    return entry;
  }

  /**
   * 统一的 cua 调用通道：
   * 1) 按 schema 注入会话标签；
   * 2) 命中会话失效 → start_session 复活；仍失败 → 轮换新标签；仍失败 → 强制重连；
   * 3) 传输层错误重连后重试一次（超时/中止不重试）。
   */
  private async invokeWithRetry(
    tool: string,
    args: Record<string, unknown>,
    opts: ComputerCallOptions,
  ): Promise<{ raw: McpToolResult; retried: boolean }> {
    await this.ensureConnected();

    const finalArgs: Record<string, unknown> = { ...args };
    let key: string | null = null;
    let label: string | null = null;
    if (finalArgs.session === undefined && this.schemaHasSession(tool)) {
      key = this.logicalKey(opts);
      label = this.labelFor(key, opts);
      finalArgs.session = label;
    } else if (typeof finalArgs.session === 'string' && finalArgs.session) {
      key = this.logicalKey(opts);
      label = finalArgs.session;
      this.sessionLabels.set(key, label);
    }

    const timeoutMs = opts.timeoutMs ?? 120_000;
    let transportRetried = false;
    /** 会话恢复次数：0 未恢复；1 已复活/轮换；2 已强制重连 */
    let sessionRecovered = 0;

    const attempt = async (): Promise<McpToolResult> => {
      const client = this.client;
      if (!client) throw new Error(t('computer.serviceUnavailable'));
      return client.callTool(tool, finalArgs, { timeoutMs, signal: opts.signal });
    };

    /** 命中会话失效且还能恢复：执行恢复并返回 true */
    const recoverIfNeeded = async (message: string): Promise<boolean> => {
      if (!key || !label || opts.signal?.aborted === true) return false;
      if (this.isSessionEndedMessage(message) === false) return false;
      if (sessionRecovered >= 2) return false;
      sessionRecovered += 1;
      label = await this.recoverSession(key, label, sessionRecovered);
      finalArgs.session = label;
      return true;
    };

    for (;;) {
      try {
        const raw = await attempt();
        if (raw.isError === true && (await recoverIfNeeded(this.rawText(raw)))) {
          continue;
        }
        return { raw, retried: transportRetried };
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const aborted =
          opts.signal?.aborted === true || (err instanceof Error && err.name === 'AbortError');
        if (aborted) throw err;
        // 会话失效也可能以异常形式抛出
        if (await recoverIfNeeded(message)) continue;
        // 传输类错误视为动作未投递：重连后自动重试一次；超时/中止不重试（动作可能已执行）
        if (!isTransportErrorMessage(message) || transportRetried) throw err;
        this.markConnectionError(message);
        transportRetried = true;
        await this.ensureConnected(true);
        // 新连接 = 新 transport lease：标签状态已清空，重新取基准标签
        if (key) {
          label = this.labelFor(key, opts);
          finalArgs.session = label;
        }
      }
    }
  }

  async captureDesktop(opts: { maxImageDimension?: number } = {}): Promise<ComputerCapture> {
    const path = newLivePath(this.dirs);
    const args: Record<string, unknown> = { screenshot_out_file: path };
    if (typeof opts.maxImageDimension === 'number' && opts.maxImageDimension > 0) {
      args.max_image_dimension = opts.maxImageDimension;
    }
    return this.capture('get_desktop_state', args, path);
  }

  async captureWindow(
    pid: number,
    windowId: number,
    opts: { maxImageDimension?: number } = {},
  ): Promise<ComputerCapture> {
    const path = newLivePath(this.dirs);
    const args: Record<string, unknown> = {
      pid,
      window_id: windowId,
      include_accessibility_tree: false,
      include_screenshot: true,
      display_only: true,
      screenshot_out_file: path,
    };
    if (typeof opts.maxImageDimension === 'number' && opts.maxImageDimension > 0) {
      args.max_image_dimension = opts.maxImageDimension;
    }
    try {
      return await this.capture('get_window_state', args, path);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      if (!isStaleWindowErrorMessage(message)) throw err;
      // 窗口重建（WPS/Office 常见）：选同 pid 可见窗口重试一次，避免面板画面永久卡死
      const windows = await this.listProcessWindows(pid);
      const fallback = windows
        .filter(
          (item) =>
            item.visible &&
            !item.minimized &&
            item.windowId !== windowId &&
            item.bounds.width >= 80 &&
            item.bounds.height >= 60 &&
            !isInternalWindowClass(item.className) &&
            !isTransientWindowClass(item.className) &&
            !isCuaOverlayWindow(item),
        )
        .sort((a, b) => a.zOrder - b.zOrder)[0];
      if (!fallback) throw err;
      args.window_id = fallback.windowId;
      return this.capture('get_window_state', args, newLivePath(this.dirs));
    }
  }

  /**
   * 面板截图统一入口：走会话自愈/重连通道，产物标记为 transient（HTTP 读取后即删）。
   */
  private async capture(
    tool: string,
    args: Record<string, unknown>,
    fallbackPath: string,
  ): Promise<ComputerCapture> {
    let raw: McpToolResult;
    try {
      const resp = await this.invokeWithRetry(tool, args, {
        source: 'panel',
        sessionLabel: PANEL_SESSION,
        timeoutMs: 20_000,
      });
      raw = resp.raw;
    } catch (err) {
      // 截图失败常见于平台权限（macOS 辅助功能/屏幕录制）：限频刷一次健康检查，给出可操作提示
      void this.refreshHealthAfterFailure();
      throw err;
    }
    if (raw.isError) {
      if (!this.isSessionEndedMessage(this.rawText(raw))) void this.refreshHealthAfterFailure();
      throw new Error(this.cuaErrorMessage(raw));
    }
    const actualPath = this.resolveScreenshotPath(raw.structured, fallbackPath);
    if (!(await this.waitForScreenshotFile(actualPath))) {
      this.logScreenshotFailure(tool, actualPath, raw);
      void this.refreshHealthAfterFailure();
      throw new Error(t('computer.screenshotFailed'));
    }
    pruneLiveAfterCapture(this.dirs);
    const title = pickString(raw.structured, ['window_title', 'title', 'app_name']);
    return {
      path: actualPath,
      width: pickNumber(raw.structured, ['screenshot_width', 'width']),
      height: pickNumber(raw.structured, ['screenshot_height', 'height']),
      ...(title ? { title } : {}),
      transient: true,
    };
  }

  getActivities(sessionId?: string): ComputerActivity[] {
    const list = sessionId
      ? this.activities.filter((item) => item.sessionId === sessionId)
      : this.activities;
    return list.slice().sort((a, b) => b.ts - a.ts);
  }

  getDataDir(): string {
    return this.dirs.root;
  }

  createScreenshotPath(kind: string, pid?: number, windowId?: number): string {
    return newScreenshotPath(this.dirs, kind, pid, windowId);
  }

  /** 列出某进程的顶层窗口；Windows 原生枚举优先，失败回退 cua list_windows */
  async listProcessWindows(pid: number): Promise<ComputerProcessWindow[]> {
    const native = listNativeWindows(pid);
    if (native) return native.map(toProcessWindow);
    return this.listCuaWindows(pid);
  }

  /** 当前系统前台窗口（原生枚举不可用时返回 null） */
  getForegroundWindowInfo(): ComputerProcessWindow | null {
    const info = getNativeForegroundWindow();
    return info ? toProcessWindow(info) : null;
  }

  /**
   * 驱动当前登记的窗口 id（cua list_windows；按 pid 缓存 1.5s）。
   * 原生枚举能看到无标题浮层，但 cua 只登记有标题的顶层窗口；
   * 用该集合判断浮层能否直接作为 window_id 使用。
   */
  async getCuaWindowIds(pid: number): Promise<Set<number>> {
    const cached = this.cuaWindowIdsCache.get(pid);
    if (cached && Date.now() - cached.at <= CUA_WINDOW_IDS_TTL_MS) return cached.ids;
    const windows = await this.listCuaWindows(pid, false);
    const ids = new Set(windows.map((item) => item.windowId));
    if (this.cuaWindowIdsCache.size > 100) this.cuaWindowIdsCache.clear();
    this.cuaWindowIdsCache.set(pid, { at: Date.now(), ids });
    return ids;
  }

  /**
   * 自动目标解析（浮层优先）。
   *
   * 锚点优先级：requested → anchorWindowId → 会话最近操作窗口 → 同 pid 前台窗口 → 面积最大主窗口。
   * 浮层优先级：锚点的 last-active popup → 请求的浮层 → 同 pid 前台浮层 → z 序最前浮层。
   * 只有 cua 登记过的浮层才会被切换为 window_id；否则保持锚点，
   * 由工具层改用「整屏截图 + 原生 UIA」呈现浮层（Qt 自绘弹层无标题，驱动无法寻址）。
   *
   * 结果缓存 250ms，避免一次动作前后两次 EnumWindows 造成目标抖动；
   * Agent 每次 callTool 都会通过 setActiveTarget 清空缓存，动作后的浮层检测仍能拿到最新状态。
   */
  async resolveWindowTarget(
    pid: number,
    requestedWindowId?: number,
    opts: { sessionId?: string; anchorWindowId?: number } = {},
  ): Promise<ComputerWindowTarget> {
    const source: ComputerWindowTarget['source'] = isNativeWindowEnumerationAvailable()
      ? 'native'
      : 'cua';
    const foregroundNative = this.getForegroundWindowInfo();
    const foregroundId =
      foregroundNative && foregroundNative.pid === pid && isUsableProcessWindow(foregroundNative)
        ? foregroundNative.windowId
        : 0;
    const cacheKey = `${pid}|${requestedWindowId ?? ''}|${opts.sessionId ?? ''}|${
      opts.anchorWindowId ?? ''
    }|${foregroundId}`;
    const cached = this.getCachedResolve(cacheKey);
    if (cached) return cached;

    const all = await this.listProcessWindows(pid);
    const usable = all.filter(isUsableProcessWindow);
    if (usable.length === 0) {
      const fallback =
        requestedWindowId ?? all.find((item) => item.visible)?.windowId ?? requestedWindowId ?? 0;
      return { windowId: fallback, isOverlay: false, source };
    }

    const sorted = usable.slice().sort((a, b) => a.zOrder - b.zOrder);
    const byId = new Map(sorted.map((item) => [item.windowId, item]));
    const main = sorted.reduce(
      (best, item) => (windowArea(item.bounds) > windowArea(best.bounds) ? item : best),
      sorted[0],
    );
    const requested = requestedWindowId !== undefined ? byId.get(requestedWindowId) : undefined;

    const foreground =
      foregroundNative && foregroundNative.pid === pid && isUsableProcessWindow(foregroundNative)
        ? (byId.get(foregroundNative.windowId) ?? foregroundNative)
        : undefined;

    const active = opts.sessionId ? this.getActiveTarget(opts.sessionId) : null;
    const activeWindow = active && active.pid === pid ? byId.get(active.windowId) : undefined;
    const anchored = opts.anchorWindowId !== undefined ? byId.get(opts.anchorWindowId) : undefined;

    // 调用方可能直接把「原生浮层 HWND」当 window_id 传进来（例如沿用 list_windows 的补充行）。
    // 这类窗口驱动未登记：不能作为锚点/动作目标，改用它 owner 或主窗口作文本锚点，浮层走原生观察。
    let requestedNativeOverlay: ComputerProcessWindow | undefined;
    let anchorCandidate = requested ?? anchored ?? activeWindow ?? foreground ?? main;
    if (requested && source === 'native' && (requested.isPopup || requested.owner !== 0)) {
      const ids = await this.getCuaWindowIds(pid);
      if (!ids.has(requested.windowId)) {
        requestedNativeOverlay = requested;
        anchorCandidate =
          (requested.owner ? byId.get(requested.owner) : undefined) ??
          anchored ??
          activeWindow ??
          foreground ??
          main;
      }
    }
    const anchor = anchorCandidate;
    const anchorArea = windowArea(anchor.bounds);

    const lastPopup = isNativeWindowEnumerationAvailable()
      ? getNativeLastActivePopup(anchor.windowId)
      : null;

    // 浮层候选：结构条件是必要条件（WS_POPUP / owner 链 / 标准对话框 / last-active popup），
    // 面积只作上限保护。普通同级顶层窗口（如 Qt5QWindowIcon）不再被面积规则误判。
    const overlayCandidates = sorted.filter((item) => {
      if (item.windowId === anchor.windowId) return false;
      if (!rectsIntersect(item.bounds, anchor.bounds)) return false;
      const area = windowArea(item.bounds);
      if (area <= 6000 || area >= anchorArea) return false;
      return (
        item.isPopup ||
        isOwnedByWindow(item, anchor.windowId, byId) ||
        item.className === '#32770' ||
        (lastPopup !== null && item.windowId === lastPopup.hwnd)
      );
    });

    const lastPopupOverlay = lastPopup
      ? overlayCandidates.find((item) => item.windowId === lastPopup.hwnd)
      : undefined;
    const requestedOverlay =
      requested && overlayCandidates.some((item) => item.windowId === requested.windowId)
        ? requested
        : undefined;
    const foregroundOverlay = foreground
      ? overlayCandidates.find((item) => item.windowId === foreground.windowId)
      : undefined;
    const zFrontOverlay = overlayCandidates.slice().sort((a, b) => a.zOrder - b.zOrder)[0];
    const primaryOverlay =
      requestedNativeOverlay ??
      lastPopupOverlay ??
      requestedOverlay ??
      foregroundOverlay ??
      zFrontOverlay;

    // Qt 弹层常是「壳 + 内容」多窗口叠加：把与主浮层相交的同进程窗口也作为原生 UIA 候选。
    // 它们不参与 window_id 切换，只用于工具层读取浮层内容。
    const secondaryCandidates = primaryOverlay
      ? sorted
          .filter(
            (item) =>
              item.windowId !== anchor.windowId &&
              item.windowId !== primaryOverlay.windowId &&
              !overlayCandidates.some((candidate) => candidate.windowId === item.windowId) &&
              rectsIntersect(item.bounds, primaryOverlay.bounds) &&
              windowArea(item.bounds) > 6000 &&
              windowArea(item.bounds) < anchorArea,
          )
          .sort((a, b) => a.zOrder - b.zOrder)
      : [];

    // 候选顺序：主浮层在前，其余按 z 序（工具层会遍历这些候选读取原生 UIA）
    const orderedCandidates = primaryOverlay
      ? [
          primaryOverlay,
          ...overlayCandidates
            .filter((item) => item.windowId !== primaryOverlay.windowId)
            .sort((a, b) => a.zOrder - b.zOrder),
          ...secondaryCandidates,
        ].slice(0, MAX_OVERLAY_CANDIDATES)
      : [];

    let cuaWindowIds: Set<number> | null = null;
    if (primaryOverlay && source === 'native') {
      cuaWindowIds = await this.getCuaWindowIds(pid);
    }
    const overlays: ComputerOverlayWindow[] = orderedCandidates.map((item) => ({
      windowId: item.windowId,
      ...(item.className ? { className: item.className } : {}),
      ...(item.title ? { title: item.title } : {}),
      bounds: item.bounds,
      addressable: source === 'cua' ? true : cuaWindowIds?.has(item.windowId) === true,
    }));
    const overlay = overlays[0];

    // 只有驱动登记过的浮层才能切 window_id；否则保持锚点，浮层走原生观察
    const target =
      overlay && overlay.addressable && byId.has(overlay.windowId)
        ? (byId.get(overlay.windowId) ?? anchor)
        : anchor;
    const result: ComputerWindowTarget = {
      windowId: target.windowId,
      isOverlay: target.windowId !== anchor.windowId,
      ...(overlay ? { overlay, overlayCandidates: overlays } : {}),
      mainWindowId: anchor.windowId,
      className: target.className,
      title: target.title,
      bounds: target.bounds,
      source,
    };

    if (this.resolveCache.size > 200) this.resolveCache.clear();
    this.resolveCache.set(cacheKey, { at: Date.now(), target: result });
    return result;
  }

  /** 从解析缓存取结果（供内部高频调用复用；过期返回 null） */
  private getCachedResolve(key: string): ComputerWindowTarget | null {
    const entry = this.resolveCache.get(key);
    if (!entry) return null;
    if (Date.now() - entry.at > RESOLVE_CACHE_TTL_MS) return null;
    return entry.target;
  }

  /**
   * 面板自动目标：Agent 最后操作的窗口（粘性，窗口关闭才失效）；
   * 没有 Agent 目标、目标是 MOSS 自身，或浮层无法单独寻址时返回整屏。
   * 不再跟随系统前台窗口：未调用 computer 工具时面板应显示当前全屏。
   */
  async resolvePreviewTarget(sessionId?: string): Promise<ComputerPreviewTarget> {
    const active = this.getActiveTarget(sessionId, { allowStale: true });
    if (active) {
      const windows = await this.listProcessWindows(active.pid);
      const current = windows.find(
        (item) => item.windowId === active.windowId && item.visible && !item.minimized,
      );
      if (current && !isMossSelfWindow(current)) {
        const target = await this.resolveWindowTarget(active.pid, active.windowId, {
          sessionId,
          anchorWindowId: active.windowId,
        });
        // 浮层是独立窗口且驱动无法寻址：整屏截图才能完整显示它
        if (target.overlay && !target.overlay.addressable) {
          return { source: 'desktop' };
        }
        return {
          pid: active.pid,
          windowId: target.windowId,
          ...(target.title ? { title: target.title } : {}),
          ...(target.className ? { className: target.className } : {}),
          source: 'agent',
          isOverlay: target.isOverlay,
          ...(target.bounds ? { bounds: target.bounds } : {}),
          updatedAt: active.at,
        };
      }
    }

    return { source: 'desktop' };
  }

  /** cua list_windows 回退：只能拿到常规顶层窗口（无原生枚举时使用） */
  private async listCuaWindows(pid: number, onScreenOnly = true): Promise<ComputerProcessWindow[]> {
    try {
      const raw = await this.callTool(
        'list_windows',
        { pid, on_screen_only: onScreenOnly },
        { source: 'panel', timeoutMs: 8_000 },
      );
      if (raw.isError) return [];
      let list: unknown = raw.structured;
      if (!Array.isArray(list)) {
        if (isObject(list) && Array.isArray(list.windows)) list = list.windows;
        else list = parseJsonObject(raw.text);
        if (isObject(list) && Array.isArray((list as Record<string, unknown>).windows)) {
          list = (list as Record<string, unknown>).windows;
        }
      }
      if (!Array.isArray(list)) return [];
      return list
        .filter(isObject)
        .map((item, index) => {
          const boundsObj = isObject(item.bounds) ? item.bounds : {};
          const zIndex = pickNumber(item, ['z_index', 'zIndex']);
          return {
            windowId: pickHwnd(item, ['window_id', 'windowId', 'id']) ?? -1,
            pid,
            className: '',
            title: pickString(item, ['title']) ?? '',
            bounds: {
              x: pickNumber(boundsObj, ['x']) ?? 0,
              y: pickNumber(boundsObj, ['y']) ?? 0,
              width: pickNumber(boundsObj, ['width']) ?? 0,
              height: pickNumber(boundsObj, ['height']) ?? 0,
            },
            visible: pickBoolean(item, ['is_on_screen', 'onScreen']) !== false,
            minimized: pickBoolean(item, ['minimized']) === true,
            isForeground: false,
            owner: 0,
            isPopup: false,
            isToolWindow: false,
            zOrder: zIndex ?? index,
          };
        })
        .filter((item) => item.windowId >= 0);
    } catch {
      return [];
    }
  }

  /**
   * 聚焦窗口：浮层优先（同进程弹出浮层时聚焦浮层，避免把主窗口压到浮层之上）；
   * 前台已是目标窗口时 no-op；浮层聚焦失败不再回退主窗口。
   */
  async focusWindow(
    pid: number,
    windowId?: number,
    opts: { force?: boolean } = {},
  ): Promise<ComputerFocusResult> {
    const target = await this.resolveWindowTarget(pid, windowId);
    const focusId = target.windowId;

    // Qt 自绘浮层不在驱动登记表里：无法 bring_to_front；
    // 直接失败而不是前置主窗口（前置主窗口会把浮层压掉/关闭）。
    if (target.overlay && !target.overlay.addressable) {
      return {
        ok: false,
        fallback: true,
        overlay: true,
        error: 'native overlay is not addressable',
      };
    }

    // 前台已经是目标窗口：不再重复前置（避免闪屏/把浮层压掉）
    const foreground = this.getForegroundWindowInfo();
    if (foreground && foreground.pid === pid && foreground.windowId === focusId) {
      this.lastFocusKey = `${pid}:${focusId}`;
      this.lastFocusAt = Date.now();
      return {
        ok: true,
        focusedWindowId: focusId,
        fallback: target.isOverlay,
        ...(target.isOverlay ? { overlay: true } : {}),
      };
    }

    const key = `${pid}:${focusId}`;
    if (!opts.force && this.lastFocusKey === key && Date.now() - this.lastFocusAt < 2000) {
      // 2s 内已聚焦同一窗口：不重复前置，避免连续动作导致闪屏
      return {
        ok: true,
        focusedWindowId: focusId,
        fallback: target.isOverlay,
        ...(target.isOverlay ? { overlay: true } : {}),
      };
    }

    const bring = async (targetWindowId?: number): Promise<number | undefined> => {
      await this.ensureConnected();
      const args: Record<string, unknown> = { pid };
      if (targetWindowId !== undefined) args.window_id = targetWindowId;
      const raw = await this.callTool('bring_to_front', args, {
        source: 'panel',
        timeoutMs: 8_000,
      });
      if (raw.isError) throw new Error(this.resultErrorMessage(raw));
      const structured = raw.structured ?? parseJsonObject(raw.text);
      return pickHwnd(structured, ['now_fg_hwnd', 'nowFgHwnd', 'window_id']);
    };

    try {
      const hwnd = await bring(focusId);
      const focused =
        hwnd === focusId || (typeof hwnd === 'number' && hwnd !== 0 && !target.isOverlay);
      if (focused) {
        this.lastFocusKey = key;
        this.lastFocusAt = Date.now();
        this.resolveCache.clear();
        return {
          ok: true,
          ...(typeof hwnd === 'number' ? { focusedWindowId: hwnd } : {}),
          fallback: target.isOverlay,
          ...(target.isOverlay ? { overlay: true } : {}),
        };
      }
      // 浮层没有真正成为前台：不再回退主窗口（那会把浮层压掉/关闭）
      if (target.isOverlay) {
        return {
          ok: false,
          fallback: true,
          overlay: true,
          error: t('computer.focusFailed', { pid: String(pid) }),
        };
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn('computer: 目标窗口聚焦失败', {
        pid,
        windowId: focusId,
        overlay: target.isOverlay,
        error: message,
      });
      // 浮层聚焦失败：不再退到主窗口（那会把浮层压掉/关闭）
      if (target.isOverlay) {
        return { ok: false, fallback: true, overlay: true, error: message };
      }
    }

    // 回退 1：同 pid 的可见窗口（z_index 最大）
    const fallbackId = await this.pickFocusFallbackWindow(pid, focusId);
    if (fallbackId !== undefined) {
      try {
        const hwnd = await bring(fallbackId);
        if (typeof hwnd === 'number' && hwnd !== 0) {
          this.lastFocusKey = `${pid}:${fallbackId}`;
          this.lastFocusAt = Date.now();
          this.resolveCache.clear();
          return { ok: true, focusedWindowId: fallbackId, fallback: true };
        }
      } catch {
        // 继续最后一个回退
      }
    }

    // 回退 2：不指定 window_id，让驱动选择该 pid 的首个可见顶层窗口（主窗口）
    try {
      const hwnd = await bring(undefined);
      if (typeof hwnd === 'number' && hwnd !== 0) {
        this.lastFocusKey = `${pid}:`;
        this.lastFocusAt = Date.now();
        this.resolveCache.clear();
        return { ok: true, focusedWindowId: hwnd, fallback: true };
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return { ok: false, fallback: true, error: message };
    }
    return {
      ok: false,
      fallback: true,
      error: t('computer.focusFailed', { pid: String(pid) }),
    };
  }

  /** 解析 list_windows，选出同 pid 可见且 z_index 最大的窗口（排除聚焦失败的原窗口） */
  private async pickFocusFallbackWindow(
    pid: number,
    excludeWindowId?: number,
  ): Promise<number | undefined> {
    try {
      const raw = await this.callTool(
        'list_windows',
        { pid },
        { source: 'panel', timeoutMs: 8_000 },
      );
      if (raw.isError) return undefined;
      let list: unknown = raw.structured;
      if (!Array.isArray(list)) {
        if (isObject(list) && Array.isArray(list.windows)) list = list.windows;
        else {
          const text = raw.text.trim();
          list = parseJsonObject(text);
          if (isObject(list) && Array.isArray(list.windows)) list = list.windows;
        }
      }
      if (!Array.isArray(list)) return undefined;
      const candidates = list
        .filter(isObject)
        .map((item) => ({
          windowId: pickHwnd(item, ['window_id', 'windowId', 'id']),
          onScreen: pickBoolean(item, ['is_on_screen', 'onScreen']),
          minimized: pickBoolean(item, ['minimized']),
          zIndex: pickNumber(item, ['z_index', 'zIndex']),
        }))
        .filter(
          (item) =>
            typeof item.windowId === 'number' &&
            item.windowId !== excludeWindowId &&
            item.minimized !== true &&
            item.onScreen !== false,
        )
        .sort((a, b) => (b.zIndex ?? -1) - (a.zIndex ?? -1));
      return candidates[0]?.windowId;
    } catch {
      return undefined;
    }
  }

  /** 启用/禁用电脑控制（关闭会断开 MCP 连接并停止驱动进程） */
  async setControlEnabled(enabled: boolean): Promise<ComputerStatus> {
    this.controlEnabled = enabled;
    try {
      await this.config.updateAppConfig({
        tools: { computer: { controlEnabled: enabled } },
      } as never);
    } catch {
      // 配置写入失败不阻断当前会话内的开关
    }
    if (!enabled) {
      this.paused = false;
      const client = this.client;
      this.client = null;
      this.connection = 'disconnected';
      this.tools = [];
      this.toolMap.clear();
      this.health = null;
      this.screen = null;
      if (client) {
        try {
          await client.disconnect();
        } catch (err) {
          this.logger.warn(
            t('computer.disconnectFailed', {
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        }
      }
      this.emitStatus();
      return this.getStatus();
    }

    if (!this.driverPath) this.driverPath = resolveCuaDriverPath(this.env);
    if (!this.driverPath) {
      this.connection = 'disconnected';
      this.error = t('computer.driverNotInstalled');
      this.emitStatus();
      throw new Error(this.error);
    }
    await this.ensureConnected(true);
    this.emitStatus();
    return this.getStatus();
  }

  /** 启动后台安装（立即返回；进度由 getStatus().install 暴露） */
  async startInstall(): Promise<ComputerStatus> {
    if (this.env.isAndroid) {
      this.installStatus = {
        running: false,
        phase: 'error',
        percent: 0,
        received: 0,
        total: 0,
        message: null,
        error: t('computer.installUnsupported'),
      };
      return this.getStatus();
    }
    if (this.installPromise) return this.getStatus();

    this.installStatus = {
      running: true,
      phase: 'preparing',
      percent: 2,
      received: 0,
      total: 0,
      message: t('computer.installPhasePreparing'),
      error: null,
    };
    this.connection = 'installing';
    this.error = null;
    this.emitStatus();

    this.installPromise = this.runInstall()
      .catch((err) => {
        const message = err instanceof Error ? err.message : String(err);
        this.installStatus = {
          ...this.installStatus,
          running: false,
          phase: 'error',
          error: message,
          message: null,
        };
        this.connection = 'error';
        this.error = message;
        this.logger.warn(`[computer] 安装失败: ${message}`);
      })
      .finally(() => {
        this.installPromise = null;
        this.emitStatus();
      });
    return this.getStatus();
  }

  /** 兼容旧调用：等待后台安装结束并返回结果 */
  async install(): Promise<{ ok: boolean; output: string }> {
    await this.startInstall();
    const running = this.installPromise;
    if (running) await running;
    const status = this.installStatus;
    return {
      ok: status.phase === 'done',
      output:
        status.error ??
        status.message ??
        (status.phase === 'done'
          ? t('computer.installDone')
          : t('computer.installFailedWithReason', { message: 'unknown' })),
    };
  }

  /** 读取安装器输出流，按行更新阶段提示 */
  private async consumeInstallOutput(
    stream: ReadableStream<Uint8Array>,
    onLine: (line: string) => void,
  ): Promise<void> {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          if (line.trim()) onLine(line.trim());
        }
      }
      if (buffer.trim()) onLine(buffer.trim());
    } finally {
      reader.releaseLock();
    }
  }

  private updateInstallLine(line: string): void {
    if (!this.installStatus.running) return;
    this.installStatus.message = line.slice(0, 300);
    const lower = line.toLowerCase();
    if (lower.includes('verif') || lower.includes('checksum') || lower.includes('sha256')) {
      this.installStatus.phase = 'verifying';
      this.installStatus.percent = Math.max(this.installStatus.percent, 74);
    } else if (lower.includes('extract') || lower.includes('expand')) {
      this.installStatus.phase = 'extracting';
      this.installStatus.percent = Math.max(this.installStatus.percent, 82);
    } else if (lower.includes('junction') || lower.includes('path') || lower.includes('config')) {
      this.installStatus.phase = 'configuring';
      this.installStatus.percent = Math.max(this.installStatus.percent, 88);
    } else if (lower.includes('download')) {
      this.installStatus.phase = 'downloading';
      this.installStatus.percent = Math.max(this.installStatus.percent, 10);
    }
    this.emitStatus();
  }

  private async runInstall(): Promise<void> {
    const windows = this.env.isWindows;
    const scriptPath = join(this.dirs.root, windows ? 'install.ps1' : 'install.sh');
    const cfg = this.readControlConfig();
    let proxy: InstallerProxy | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const resp = await fetch(windows ? WINDOWS_INSTALLER_URL : UNIX_INSTALLER_URL);
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const script = await resp.text();
      if (!script.trim()) throw new Error('empty installer script');
      writeFileSync(scriptPath, script, 'utf8');

      this.installStatus = {
        ...this.installStatus,
        phase: 'downloading',
        percent: 8,
        message: t('computer.installPhaseDownloading'),
      };
      this.emitStatus();

      try {
        proxy = await startInstallerProxy((progress) => {
          if (!this.installStatus.running) return;
          this.installStatus = {
            ...this.installStatus,
            phase: 'downloading',
            received: progress.received,
            total: progress.total,
            percent:
              progress.total > 0
                ? Math.min(
                    70,
                    Math.max(
                      this.installStatus.percent,
                      10 + Math.round((progress.received / progress.total) * 60),
                    ),
                  )
                : this.installStatus.percent,
            message: progress.asset
              ? t('computer.installDownloadingAsset', { asset: progress.asset })
              : t('computer.installPhaseDownloading'),
          };
          this.emitStatus();
        });
      } catch (err) {
        this.logger.warn(
          `[computer] 下载代理启动失败，将退化为阶段进度: ${err instanceof Error ? err.message : String(err)}`,
        );
      }

      const env = { ...process.env };
      if (proxy) env.CUA_DRIVER_RS_DOWNLOAD_BASE_URL = proxy.baseUrl;

      const proc = Bun.spawn(
        windows
          ? [
              'powershell.exe',
              '-NoProfile',
              '-ExecutionPolicy',
              'Bypass',
              '-File',
              scriptPath,
              '-NoAutoStart',
              '-NoPathUpdate',
            ]
          : ['/bin/bash', scriptPath, '--no-modify-path'],
        {
          stdout: 'pipe',
          stderr: 'pipe',
          ...(windows ? { windowsHide: true } : {}),
          env,
        },
      );

      const timeout = new Promise<'timeout'>((resolvePromise) => {
        timer = setTimeout(() => {
          try {
            proc.kill();
          } catch {
            // 忽略
          }
          resolvePromise('timeout');
        }, cfg.installTimeoutMs);
      });

      const outputPromise = (async () => {
        const chunks: string[] = [];
        await Promise.all([
          this.consumeInstallOutput(proc.stdout, (line) => {
            chunks.push(line);
            this.updateInstallLine(line);
          }),
          this.consumeInstallOutput(proc.stderr, (line) => {
            chunks.push(line);
            this.updateInstallLine(line);
          }),
        ]);
        const code = await proc.exited;
        return { code, output: chunks.join('\n').trim() };
      })();

      const raced = await Promise.race([outputPromise, timeout]);
      if (raced === 'timeout') {
        throw new Error(t('computer.installTimeout'));
      }
      if (raced.code !== 0) {
        throw new Error(
          `${t('computer.installFailed', { code: raced.code })}\n${truncate(raced.output)}`,
        );
      }

      this.driverPath = resolveCuaDriverPath(this.env);
      this.version = this.driverPath ? await this.readDriverVersion(this.driverPath) : null;
      if (!this.driverPath) {
        throw new Error(t('computer.installPathNotFound'));
      }

      this.installStatus = {
        ...this.installStatus,
        phase: 'connecting',
        percent: 94,
        message: t('computer.installPhaseConnecting'),
      };
      this.emitStatus();

      this.controlEnabled = true;
      try {
        await this.config.updateAppConfig({
          tools: { computer: { controlEnabled: true } },
        } as never);
      } catch {
        // 配置写入失败不阻断安装结果
      }
      await this.reconnect();

      this.installStatus = {
        running: false,
        phase: 'done',
        percent: 100,
        received: this.installStatus.received,
        total: this.installStatus.total,
        message: t('computer.installDone'),
        error: null,
      };
      this.connection = 'connected';
      this.error = null;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.installStatus = {
        ...this.installStatus,
        running: false,
        phase: 'error',
        error: message,
        message: null,
      };
      this.connection = 'error';
      this.error = message;
    } finally {
      if (timer) clearTimeout(timer);
      proxy?.stop();
      this.emitStatus();
    }
  }

  // ========================================================================
  // 内部工具
  // ========================================================================

  /** cua 工具 schema 是否声明 session 字段 */
  private schemaHasSession(tool: string): boolean {
    const schema = this.getToolSchema(tool) as McpInputSchemaLike | null;
    return (
      !!schema?.properties && Object.prototype.hasOwnProperty.call(schema.properties, 'session')
    );
  }

  /** MOSS 会话 id → 稳定 cua 会话标签（末段为调色板序号，保证颜色跟随主题色） */
  private sessionLabel(sessionId?: string): string {
    const index = this.cursorColorIndex() + 1;
    if (!sessionId) return `moss_shared_${index}`;
    const hash = createHash('sha1').update(sessionId).digest('hex').slice(0, 10);
    return `moss_${hash}_${index}`;
  }

  /** 主题色 → cua 内置调色板最近色索引（色相为主 + 饱和度/亮度辅助） */
  private cursorColorIndex(): number {
    try {
      const hex = this.config.getAppConfig().appearance?.accentColor ?? '';
      const rgb = parseHexColor(hex);
      if (!rgb) return DEFAULT_CURSOR_COLOR_INDEX;
      // 灰度主题色没有可用色相：回退默认蓝色，避免随机落到某个彩色档
      if (rgbToHsl(rgb).s < 0.12) return DEFAULT_CURSOR_COLOR_INDEX;
      let best = DEFAULT_CURSOR_COLOR_INDEX;
      let bestDistance = Number.POSITIVE_INFINITY;
      CUA_CURSOR_FILLS.forEach((fill, index) => {
        const distance = cursorColorDistance(rgb, fill);
        if (distance < bestDistance) {
          bestDistance = distance;
          best = index;
        }
      });
      return best;
    } catch {
      return DEFAULT_CURSOR_COLOR_INDEX;
    }
  }

  /**
   * 主题色变化时轮换会话标签：旧标签 best-effort 结束，下一次调用使用新颜色。
   * 首帧只记录当前索引，避免启动时清空预热的面板会话。
   */
  private refreshCursorColor(): void {
    const index = this.cursorColorIndex();
    if (this.cursorColorIndexCache === null) {
      this.cursorColorIndexCache = index;
      return;
    }
    if (this.cursorColorIndexCache === index) return;
    this.cursorColorIndexCache = index;
    const oldLabels = [...new Set(this.sessionLabels.values())].filter(
      (label) => label !== PANEL_SESSION,
    );
    this.sessionLabels.clear();
    const client = this.client;
    if (!client || !this.toolMap.has('end_session')) return;
    for (const label of oldLabels) {
      void client.callTool('end_session', { session: label }, { timeoutMs: 2_000 }).catch(() => {
        // 旧会话可能已结束：忽略
      });
    }
  }

  /** 逻辑会话键：面板独立一路，Agent 按 MOSS 会话隔离 */
  private logicalKey(opts: ComputerCallOptions): string {
    if ((opts.source ?? 'agent') === 'panel') return '__panel__';
    return opts.sessionId ? `session:${opts.sessionId}` : '__shared__';
  }

  /** 取（或初始化）逻辑会话当前可用的 cua 标签 */
  private labelFor(key: string, opts: ComputerCallOptions): string {
    // 主题色变化 → 清空旧标签（下一次调用用新颜色重建会话）
    this.refreshCursorColor();
    const existing = this.sessionLabels.get(key);
    if (existing) return existing;
    const label = opts.sessionLabel ?? this.sessionLabel(opts.sessionId);
    this.sessionLabels.set(key, label);
    return label;
  }

  /** cua 的「会话失效」错误（普通动作不会复活已结束/不存在的公开标签） */
  private isSessionEndedMessage(message: string): boolean {
    return (
      /session\s+['"]?[A-Za-z0-9_.:-]+['"]?\s+(?:has ended|expired|is invalid)/i.test(message) ||
      /\bsession\s+(?:not found|does not exist|expired)\b/i.test(message) ||
      /\b(?:unknown|no such|invalid|missing)\s+session\b/i.test(message)
    );
  }

  /** 结果中的文本部分（用于错误识别与结构化兜底解析） */
  private rawText(raw: McpToolResult): string {
    return raw.content
      .filter((part) => part.type === 'text')
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('\n');
  }

  /** 生成新的会话标签（cua 明确允许「or use a new session label」） */
  private nextSessionLabel(base: string): string {
    // 末段是主题色调色板序号时必须保持在最后，否则 cua 会退回哈希取色 → 颜色漂移
    const cut = base.lastIndexOf('_');
    if (cut > 0) {
      const suffix = base.slice(cut + 1);
      if (/^\d+$/.test(suffix)) {
        return `${base.slice(0, cut)}_r${++this.sessionSeq}_${suffix}`;
      }
    }
    return `${base}_r${++this.sessionSeq}`;
  }

  /**
   * 会话恢复：attempt=1 先 start_session 复活（幂等），失败则轮换新标签；
   * attempt=2 强制重建 MCP 连接（新 transport lease）并用全新标签。
   * 同一逻辑会话的并发恢复走单飞，避免面板 1.5s 轮询重复执行。
   */
  private async recoverSession(key: string, label: string, attempt: number): Promise<string> {
    const inflight = this.sessionRecovering.get(key);
    if (inflight) {
      await inflight;
      return this.sessionLabels.get(key) ?? label;
    }
    const task = this.doRecoverSession(key, label, attempt);
    this.sessionRecovering.set(key, task);
    try {
      await task;
    } finally {
      this.sessionRecovering.delete(key);
    }
    return this.sessionLabels.get(key) ?? label;
  }

  private async doRecoverSession(key: string, label: string, attempt: number): Promise<void> {
    if (attempt <= 1) {
      const client = this.client;
      if (client && this.toolMap.has('start_session')) {
        try {
          const raw = await client.callTool(
            'start_session',
            { session: label },
            { timeoutMs: SESSION_REVIVE_TIMEOUT_MS },
          );
          if (raw.isError !== true) {
            this.sessionLabels.set(key, label);
            this.logger.info('computer: session revived', { key, label });
            return;
          }
        } catch {
          // 复活失败 → 走标签轮换
        }
      }
      const next = this.nextSessionLabel(label);
      this.sessionLabels.set(key, next);
      this.logger.warn('computer: session rotated', { key, from: label, to: next });
      return;
    }

    // 复活与轮换都失败：强制重建连接（transport lease 变化后旧会话全部作废）
    this.sessionLabels.delete(key);
    this.markConnectionError('session recovery failed');
    await this.ensureConnected(true);
    const next = this.nextSessionLabel(label);
    this.sessionLabels.set(key, next);
    this.logger.warn('computer: session reconnected', { key, to: next });
  }

  /** 连接成功后预热面板会话（失败静默；避免首帧多一次往返） */
  private async prewarmPanelSession(client: McpClient): Promise<void> {
    if (!this.toolMap.has('start_session')) return;
    try {
      const raw = await client.callTool(
        'start_session',
        { session: PANEL_SESSION },
        { timeoutMs: SESSION_PREWARM_TIMEOUT_MS },
      );
      if (raw.isError !== true) this.sessionLabels.set('__panel__', PANEL_SESSION);
    } catch {
      // 预热失败不影响连接；真正调用时会再自愈
    }
  }

  /** 手动/失败后健康检查（cua health_report）：平台能力与权限诊断 */
  async checkHealth(): Promise<ComputerHealth | null> {
    if (this.connection !== 'connected' || !this.toolMap.has('health_report')) return null;
    try {
      const { raw } = await this.invokeWithRetry(
        'health_report',
        {},
        {
          source: 'panel',
          sessionLabel: PANEL_SESSION,
          timeoutMs: 8_000,
        },
      );
      const structured = raw.structured ?? parseJsonObject(this.rawText(raw));
      const health = this.parseHealth(structured);
      this.lastHealthAt = Date.now();
      if (health) {
        this.health = health;
        this.emitStatus();
      }
      return health;
    } catch (err) {
      this.logger.debug('computer: health check failed', {
        error: err instanceof Error ? err.message : String(err),
      });
      return null;
    }
  }

  /** 截图失败后限频刷新健康检查（给出 macOS 权限等可操作提示） */
  private async refreshHealthAfterFailure(): Promise<void> {
    if (Date.now() - this.lastHealthAt < HEALTH_MIN_INTERVAL_MS) return;
    await this.checkHealth();
  }

  /** health_report 结构化结果 → ComputerHealth */
  private parseHealth(value: unknown): ComputerHealth | null {
    if (!isObject(value)) return null;
    const overall = pickString(value, ['overall']);
    if (overall !== 'ok' && overall !== 'degraded' && overall !== 'failed') return null;
    const rawChecks = Array.isArray(value.checks) ? value.checks : [];
    const checks: ComputerHealthCheck[] = [];
    for (const item of rawChecks) {
      if (!isObject(item)) continue;
      const name = pickString(item, ['name']);
      const status = pickString(item, ['status']);
      if (!name || (status !== 'pass' && status !== 'fail' && status !== 'skip')) continue;
      const message = pickString(item, ['message']) ?? '';
      const hint = pickString(item, ['hint']);
      checks.push({ name, status, message, ...(hint ? { hint } : {}) });
    }
    return { overall, checks, checkedAt: Date.now() };
  }

  /** McpClient 结果 → ComputerToolResult（image content 落盘并带 path） */
  private normalizeResult(raw: McpToolResult): ComputerToolResult {
    const texts: string[] = [];
    const images: ComputerToolResult['images'] = [];
    for (const part of raw.content) {
      if (part.type === 'text') {
        if (part.text) texts.push(part.text);
      } else if (part.type === 'image') {
        const saved = this.saveImageData(part.data, part.mimeType);
        if (saved) images.push(saved);
      }
    }
    return {
      text: texts.join('\n'),
      images,
      structured: raw.structured,
      isError: raw.isError === true,
    };
  }

  /** base64 图片落盘（zoom 等内联返回的图片），返回带 path 的 image 记录 */
  private saveImageData(
    data: string,
    mimeType: string,
  ): { data: string; mimeType: string; path: string } | null {
    if (!data) return null;
    try {
      const mime = mimeType || 'image/png';
      const ext = mime === 'image/jpeg' ? '.jpg' : mime === 'image/webp' ? '.webp' : '.png';
      let path = this.createScreenshotPath('inline');
      if (ext !== '.png') path = path.replace(/\.png$/, ext);
      writeFileSync(path, Buffer.from(data, 'base64'));
      return { data, mimeType: mime, path };
    } catch (err) {
      this.logger.warn(
        t('computer.saveImageFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      );
      return null;
    }
  }

  /** cua structuredContent.screenshot_file_path（可能带 ~）→ 绝对路径 */
  private resolveScreenshotPath(structured: unknown, fallback: string): string {
    const raw = pickString(structured, ['screenshot_file_path', 'screenshot_path', 'file_path']);
    if (!raw) return fallback;
    let path = raw;
    if (path.startsWith('~')) path = join(this.env.homeDir, path.slice(1));
    if (!isAbsolute(path)) path = resolve(dirname(fallback), path);
    return path;
  }

  /**
   * 等待 cua 把 screenshot_out_file 落盘（工具返回与文件 flush 之间可能有毫秒级竞态）。
   * 最多等待 1500ms，仍不存在则视为截图失败。
   */
  private async waitForScreenshotFile(path: string, timeoutMs = 1500): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      try {
        const st = statSync(path);
        if (st.isFile() && st.size > 0) return true;
      } catch {
        // 文件尚未创建
      }
      if (Date.now() >= deadline) return false;
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 50));
    }
  }

  /** 截图文件缺失时记录可诊断信息（不把路径/内容暴露给模型） */
  private logScreenshotFailure(tool: string, path: string, raw: McpToolResult): void {
    const text = raw.content
      .filter((part) => part.type === 'text')
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('\n')
      .slice(0, 1000);
    this.logger.warn(t('computer.screenshotFailed'), {
      tool,
      path,
      structured: raw.structured,
      text,
    });
  }

  /** cua 工具错误 → 可读错误文本（code + message），供面板/工具直接展示 */
  private cuaErrorMessage(raw: McpToolResult): string {
    const text = raw.content
      .filter((part) => part.type === 'text')
      .map((part) => (part.type === 'text' ? part.text : ''))
      .join('\n')
      .trim();
    const code = pickString(raw.structured, ['code']);
    if (text && code) return `${text} (${code})`;
    if (text) return text;
    return code ? `cua-driver error: ${code}` : t('computer.screenshotFailed');
  }

  /** 归一化结果（ComputerToolResult）→ 可读错误文本 */
  private resultErrorMessage(raw: ComputerToolResult): string {
    const text = raw.text.trim();
    const code = pickString(raw.structured, ['code']);
    if (text && code) return `${text} (${code})`;
    if (text) return text;
    return code ? `cua-driver error: ${code}` : t('computer.screenshotFailed');
  }

  /** 传输/超时错误：丢弃当前 client，下次 ensureConnected 重新拉起驱动 */
  private markConnectionError(message: string): void {
    if (!this.client) return;
    const client = this.client;
    this.client = null;
    this.connection = 'error';
    this.error = message;
    this.tools = [];
    this.toolMap.clear();
    this.screen = null;
    this.emitStatus();
    void client.disconnect().catch(() => {});
  }

  /** 读取主显示器尺寸（失败返回 null，不影响连接；连接期间不触发重连以免自我等待） */
  private async readScreenSize(client: McpClient): Promise<ComputerScreenInfo | null> {
    if (!client.getTools().some((tool) => tool.name === 'get_screen_size')) return null;
    try {
      const raw = await client.callTool(
        'get_screen_size',
        { session: PANEL_SESSION },
        { timeoutMs: 10_000 },
      );
      const structured = raw.structured ?? parseJsonObject(this.rawText(raw));
      const width = pickNumber(structured, ['width', 'screen_width']);
      const height = pickNumber(structured, ['height', 'screen_height']);
      const scale =
        pickNumber(structured, ['scale_factor', 'scale', 'backing_scale_factor']) ?? null;
      if (typeof width === 'number' && typeof height === 'number') {
        return { width, height, scale };
      }
    } catch (err) {
      this.logger.debug(
        t('computer.screenSizeFailed', {
          error: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    return null;
  }

  /** 读取驱动版本（失败返回 null） */
  private async readDriverVersion(path: string): Promise<string | null> {
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      const proc = Bun.spawn([path, '--version'], {
        stdout: 'pipe',
        stderr: 'pipe',
        windowsHide: true,
      });
      const timeout = new Promise<null>((resolvePromise) => {
        timer = setTimeout(() => {
          try {
            proc.kill();
          } catch {
            // 忽略
          }
          resolvePromise(null);
        }, VERSION_TIMEOUT_MS);
      });
      const resultPromise = (async () => {
        const out = await new Response(proc.stdout).text();
        const code = await proc.exited;
        if (code !== 0) return null;
        const line = out.trim().split(/\r?\n/)[0] ?? '';
        return line || null;
      })();
      return await Promise.race([resultPromise, timeout]);
    } catch {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** 记录一次工具活动（仅 Agent 来源），并推送 WS 事件 */
  private recordActivity(
    tool: string,
    opts: ComputerCallOptions,
    result: ComputerToolResult,
    durationMs: number,
    isError: boolean,
  ): void {
    if ((opts.source ?? 'agent') !== 'agent') return;

    const effect = pickString(result.structured, ['effect', 'result.effect']);
    const verified = pickBoolean(result.structured, ['verified', 'result.verified']);
    const screenshotPath = opts.screenshotPath ?? result.images[0]?.path;
    const activity: ComputerActivity = {
      id: randomUUID(),
      ts: Date.now(),
      sessionId: opts.sessionId,
      action: opts.action ?? tool,
      tool,
      target: opts.target ?? '',
      summary: opts.summary ?? opts.action ?? tool,
      ...(effect ? { effect } : {}),
      ...(verified !== undefined ? { verified } : {}),
      ...(isError ? { isError: true } : {}),
      ...(durationMs >= 0 ? { durationMs } : {}),
      ...(screenshotPath ? { screenshotPath } : {}),
      ...(typeof opts.pid === 'number' ? { pid: opts.pid } : {}),
      ...(typeof opts.windowId === 'number' ? { windowId: opts.windowId } : {}),
      ...(opts.windowClassName ? { windowClassName: opts.windowClassName } : {}),
      ...(opts.windowTitle ? { windowTitle: opts.windowTitle } : {}),
    };

    this.activities.push(activity);
    const maxActivities = this.readControlConfig().maxActivities;
    if (this.activities.length > maxActivities) {
      this.activities.splice(0, this.activities.length - maxActivities);
    }
    this.emitter(activity.sessionId, {
      type: 'computer.activity',
      sessionId: activity.sessionId,
      payload: activity,
    });
  }

  private emitStatus(): void {
    this.emitter(undefined, { type: 'computer.status', payload: this.getStatus() });
  }
}
