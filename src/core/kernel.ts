// src/core/kernel.ts
// Microkernel 主类：组装所有内核服务，静态编排模块生命周期。
// 模块（modules）由内核直接静态 import，按固定顺序初始化、反向销毁。

import { existsSync, type FSWatcher, watch } from 'node:fs';
import { join } from 'node:path';

import agent from '../modules/agent';
import agentBus from '../modules/agent-bus';
import context from '../modules/context';
import daemon from '../modules/daemon';
import filesys from '../modules/filesys';
import hooks from '../modules/hooks';
// 关键路径模块静态导入（必须参与健康检查/首批对话）；
// deferred 模块改为动态 import（见 MODULE_FACTORIES 的 load 字段），
// 避免 voice/browser/computer/im/file-history 等代码进入启动静态闭包。
import llm from '../modules/llm';
import mcp from '../modules/mcp';
import memory from '../modules/memory';
import modelArchive from '../modules/model-archive';
import rules from '../modules/rules';
import safety from '../modules/safety';
import server from '../modules/server';
import terminal from '../modules/terminal';
import tools from '../modules/tools';
import { createConfigService } from './config-service';
import { detectEnvironment, isDevMode } from './env';
import { createEventBus } from './event-bus';
import { reloadBackendResources, setBackendLocale, t } from './i18n';
import { createRootLogger, type RootLogger } from './logger';
import { installProcessGuards } from './process-guards';
import { createServiceRegistry } from './service-registry';
import { startupProfiler } from './startup-profiler';
import type {
  AppConfig,
  ConfigService,
  Environment,
  EventBus,
  KernelContext,
  Logger,
  LogLevel,
  Module,
  ModuleContext,
  ServiceRegistry,
} from './types';
import { ServiceNames } from './types';

const MODULE_INIT_TIMEOUT_MS = 30_000;
const MODULE_DESTROY_TIMEOUT_MS = 10_000;

type DeferredModuleName = import('../modules/deferred-bundle').DeferredModuleName;

function loadDeferredModule(name: DeferredModuleName): Promise<{ default: () => Module }> {
  return import('../modules/deferred-bundle').then((mod) => mod.loadDeferredModule(name));
}

/**
 * 模块依赖声明（name → 必须先 active 的模块）。
 * 初始化按拓扑波次并行执行：同波模块互不依赖，可同时初始化；
 * 依赖失败/超时的模块仍会初始化（由各模块 tryResolve 降级），避免一处失败拖死全链路。
 *
 * 关键路径：server 无依赖 → 第一波立即监听端口；tools/filesys 等同波并行；
 * agent 只依赖真正需要的服务模块，不再被 voice/browser/im 等慢模块串行拖累。
 */
const MODULE_FACTORIES: Array<{
  name: string;
  /** 关键路径模块：静态导入并同步实例化 */
  create?: () => Module;
  /** deferred 模块：动态 import，代码不进入启动静态闭包 */
  load?: () => Promise<{ default: () => Module }>;
  deps: string[];
  /**
   * 初始化档位：
   * - critical（缺省）：阻塞 `kernel.start()`，健康接口/对话核心依赖它们；
   * - deferred：critical 就绪、端口可用之后再空闲初始化，不拖慢启动。
   * critical 模块若依赖 deferred，依赖闭包会自动把它提升为 critical。
   */
  phase?: 'critical' | 'deferred';
}> = [
  { name: 'llm', create: llm, deps: [] },
  { name: 'server', create: server, deps: [] },
  { name: 'remote', load: () => loadDeferredModule('remote'), deps: ['server'], phase: 'deferred' },
  { name: 'tools', create: tools, deps: [] },
  { name: 'mcp', create: mcp, deps: [] },
  { name: 'computer', load: () => loadDeferredModule('computer'), deps: [], phase: 'deferred' },
  {
    name: 'browser',
    load: () => loadDeferredModule('browser'),
    deps: ['computer'],
    phase: 'deferred',
  },
  { name: 'update', load: () => loadDeferredModule('update'), deps: [], phase: 'deferred' },
  { name: 'filesys', create: filesys, deps: [] },
  { name: 'terminal', create: terminal, deps: ['filesys'] },
  { name: 'safety', create: safety, deps: [] },
  { name: 'rules', create: rules, deps: [] },
  { name: 'hooks', create: hooks, deps: [] },
  { name: 'memory', create: memory, deps: [] },
  // 模型档案/自动选模：轻量服务装配；档案目录懒加载，不占启动关键路径
  { name: 'model-archive', create: modelArchive, deps: ['llm', 'tools'] },
  { name: 'voice', load: () => loadDeferredModule('voice'), deps: [], phase: 'deferred' },
  { name: 'context', create: context, deps: ['llm'] },
  { name: 'agent-bus', create: agentBus, deps: [] },
  {
    name: 'agent',
    create: agent,
    deps: [
      'tools',
      'filesys',
      'safety',
      'rules',
      'hooks',
      'memory',
      'context',
      'agent-bus',
      'model-archive',
    ],
  },
  {
    name: 'subagent',
    load: () => loadDeferredModule('subagent'),
    deps: ['agent', 'tools', 'agent-bus'],
    phase: 'deferred',
  },
  // im → server（路由注册在初始化时完成；消息到达时 tryResolve agent 执行，不阻塞 agent 初始化）
  { name: 'im', load: () => loadDeferredModule('im'), deps: ['server'], phase: 'deferred' },
  {
    name: 'file-history',
    load: () => loadDeferredModule('file-history'),
    deps: ['tools', 'filesys'],
    phase: 'deferred',
  },
  // 守护进程 PID：提前到 critical 波次（server 之后），Electron/TUI 不再等待 deferred 初始化
  { name: 'daemon', create: daemon, deps: ['server'] },
  {
    name: 'automation',
    load: () => loadDeferredModule('automation'),
    deps: ['agent', 'server'],
    phase: 'deferred',
  },
  // migration → agent（会话热写入经 tryResolve 运行时解析）
  {
    name: 'migration',
    load: () => loadDeferredModule('migration'),
    deps: ['agent', 'server'],
    phase: 'deferred',
  },
];

type ModuleState =
  'deferred' | 'loaded' | 'initializing' | 'active' | 'destroying' | 'shutdown' | 'error';

interface ModuleEntry {
  name: string;
  /** deferred 占位条目在按需加载前为 null */
  instance: Module | null;
  state: ModuleState;
  /** 初始化失败原因（critical 模块据此中止启动，避免无服务空跑） */
  error?: string;
}

interface KernelStartOptions {
  /** 前台运行（不 detach） */
  foreground?: boolean;
  /** 初始日志级别 */
  logLevel?: LogLevel;
  /**
   * 需要跳过的模块名（MODULE_FACTORIES 中的 name）。
   * 用于无 HTTP 服务的轻量入口，如 `moss mcp`（stdio MCP 服务器）：
   * 不能起 server/remote（会与常驻 MOSS 抢端口），也不需要 daemon/automation/update。
   */
  disabledModules?: string[];
  /**
   * 是否注册进程级异常兜底（常驻服务传 true）。
   * 必须在模块初始化/预热之前生效，否则启动阶段的未处理拒绝仍会让进程退出。
   */
  processGuards?: boolean;
}

export class Microkernel {
  private env: Environment | null = null;
  private logger: Logger | null = null;
  private rootLogger: RootLogger | null = null;
  private eventBus: EventBus | null = null;
  private services: ServiceRegistry | null = null;
  private config: ConfigService | null = null;
  private readonly modules: ModuleEntry[] = [];
  private readonly factories = new Map(MODULE_FACTORIES.map((f) => [f.name, f]));
  private readonly disabled = new Set<string>();
  /** name → 正在进行的按需初始化 Promise（并发幂等） */
  private readonly ensuring = new Map<string, Promise<void>>();
  private moduleCtx: ModuleContext | null = null;
  /** critical 波次就绪闸门：ensureModule 在此之前等待，避免在核心服务注册前初始化 deferred 模块 */
  private readyGate: Promise<void> = Promise.resolve();
  private resolveReadyGate: (() => void) | null = null;
  private i18nWatcher?: FSWatcher;
  private started = false;
  /** 停机幂等：信号/清理并发触发时复用同一次销毁流程。 */
  private stopping: Promise<void> | null = null;

  async start(options: KernelStartOptions = {}): Promise<KernelContext> {
    if (this.started) {
      throw new Error(t('kernel.alreadyStarted'));
    }

    // 启动仪表：从进程启动到 ready 的阶段耗时（不引入任何 IO）
    startupProfiler.mark('kernel.start');
    startupProfiler.startLagSampling();

    // 1. 初始化内核服务
    this.env = detectEnvironment();
    this.rootLogger = createRootLogger(this.env, options.logLevel ?? 'info');
    // 启动阶段控制台先缓存，ready 后一次性输出（避免逐行同步输出拖慢启动）
    this.rootLogger.console.startBuffering();
    this.logger = this.rootLogger.logger;
    // 进程级兜底必须尽早安装：配置加载 / 模块初始化 / 预热阶段的未处理拒绝也不能杀死后端
    if (options.processGuards === true) {
      installProcessGuards(this.logger);
    }
    this.logger.info(t('kernel.starting'), {
      platform: this.env.platform,
      arch: this.env.arch,
      bunVersion: this.env.runtimeVersion,
      pid: this.env.pid,
      dataDir: this.env.dataDir,
    });

    this.eventBus = createEventBus(this.logger);
    this.services = createServiceRegistry(this.logger);

    // 2. 加载配置
    this.config = createConfigService(this.env, this.eventBus, this.logger);
    startupProfiler.mark('config.start');
    try {
      await this.config.load();
      setBackendLocale(this.config.getAppConfig().server.locale === 'en' ? 'en' : 'zh');
      // 启动 i18n 资源目录 watcher，实现运行期文案就地热重载
      this.startBackendI18nWatcher();
      // 应用配置中的日志级别与文件策略，并清理一次过期日志
      const logsCfg = this.config.getAppConfig().logs;
      this.applyLogsConfig(logsCfg);
      // 过期日志清理（文件扫描/删除）延后到端口可用后，不阻塞启动
      const removed = 0;
      this.logger.info(t('kernel.configLoaded'), {
        logLevel: logsCfg.level,
        expiredLogsRemoved: removed,
      });
      setTimeout(() => {
        void this.rootLogger?.writer.cleanupNowAsync().catch(() => {
          // 清理失败不影响运行
        });
      }, 100);
    } catch (err) {
      this.logger.error(t('kernel.configLoadFailed'), {
        error: err instanceof Error ? err.message : String(err),
      });
      // 真正回退到默认配置，避免后续所有模块因 "Config not loaded" 连锁失败
      this.config.loadDefaults();
      this.applyLogsConfig(this.config.getAppConfig().logs);
    }
    startupProfiler.mark('config.end');

    // 订阅 config:changed：日志级别/文件策略热更新（无需重启）
    this.eventBus.onAction('config:changed', (data) => {
      const which = (data as { which?: string } | null)?.which;
      if (which && which !== 'app') return;
      this.applyLogsConfig(this.config!.getAppConfig().logs);
    });

    // 3. 构建模块上下文（完整能力）
    const moduleCtx: ModuleContext = {
      logger: this.logger,
      config: this.config,
      eventBus: this.eventBus,
      services: this.services,
      env: this.env,
      ensureModule: (name: string) => this.ensureModule(name),
    };
    this.moduleCtx = moduleCtx;

    // 注册配置服务（工具运行时读取 config.json/api.json，如 web 工具解析搜索服务商）
    this.services.register(ServiceNames.CONFIG_SERVICE, this.config, { scope: 'kernel' });

    // 4. 实例化 critical 模块；deferred 只登记占位状态，不加载代码、不初始化
    const disabled = new Set(options.disabledModules ?? []);
    this.disabled.clear();
    for (const name of disabled) this.disabled.add(name);
    for (const factory of MODULE_FACTORIES) {
      if (disabled.has(factory.name)) {
        this.logger.debug('module disabled by start options', { name: factory.name });
        continue;
      }
      if ((factory.phase ?? 'critical') === 'deferred') {
        this.modules.push({ name: factory.name, instance: null, state: 'deferred' });
        continue;
      }
      if (!factory.create) {
        this.logger.warn('kernel: critical module missing create factory', { name: factory.name });
        continue;
      }
      const entry: ModuleEntry = {
        name: factory.name,
        instance: factory.create(),
        state: 'loaded',
      };
      this.modules.push(entry);
    }

    // 拓扑波次并行初始化：同波模块无相互依赖，可同时初始化。
    // settled 同时包含 active 与 error（失败模块视为“已结算”，避免依赖方永远等待）。
    const depsByName = new Map(MODULE_FACTORIES.map((f) => [f.name, f.deps]));
    const settled = new Set<string>();

    // critical 依赖闭包：critical 模块若依赖 deferred 模块，把该依赖一并提升为 critical，
    // 保证「启动返回时核心链路所需服务都已注册」。
    const criticalNames = new Set(
      MODULE_FACTORIES.filter((f) => (f.phase ?? 'critical') === 'critical').map((f) => f.name),
    );
    let expanded = true;
    while (expanded) {
      expanded = false;
      for (const name of Array.from(criticalNames)) {
        for (const dep of depsByName.get(name) ?? []) {
          if (!criticalNames.has(dep) && !disabled.has(dep) && depsByName.has(dep)) {
            criticalNames.add(dep);
            expanded = true;
          }
        }
      }
    }

    const criticalEntries = this.modules.filter(
      (m) => m.instance !== null && criticalNames.has(m.name),
    );
    const deferredFactories = MODULE_FACTORIES.filter(
      (f) => (f.phase ?? 'critical') === 'deferred' && !disabled.has(f.name),
    );

    // critical 就绪闸门：deferred 的按需初始化必须等核心服务注册完成
    this.readyGate = new Promise<void>((resolve) => {
      this.resolveReadyGate = resolve;
    });

    await this.initModuleWave(criticalEntries, depsByName, disabled, settled, moduleCtx);
    // critical 模块是主服务/对话核心的硬依赖：任何一个失败都必须中止启动。
    // 旧实现只记日志继续跑，会出现「server 初始化失败但进程仍在」的幽灵实例
    // （端口被占时还会额外起浏览器桥接），用户看到的就是「server 启动失败」。
    const failedCritical = criticalEntries.filter((entry) => entry.state === 'error');
    if (failedCritical.length > 0) {
      const detail = failedCritical
        .map((entry) => `${entry.name}${entry.error ? `（${entry.error}）` : ''}`)
        .join('；');
      this.logger?.error('kernel: 关键模块初始化失败，启动中止', {
        modules: failedCritical.map((entry) => entry.name),
      });
      // 标记已启动，确保调用方 catch 后的 kernel.stop() 能销毁已激活模块（释放监听套接字）。
      this.started = true;
      throw new Error(`关键模块初始化失败，启动中止：${detail}`);
    }
    startupProfiler.mark('critical.ready');

    // 暴露模块状态服务（供 health 路由使用；ensure 供路由/工具按需激活 deferred 模块）
    this.services.register(
      'kernel.modules',
      {
        getList: (): Array<{ name: string; state: ModuleState }> =>
          this.modules.map((m) => ({ name: m.name, state: m.state })),
        ensure: (name: string): Promise<void> => this.ensureModule(name),
      },
      { scope: 'kernel' },
    );

    // 暴露日志服务（供 /api/logs 路由使用：文件枚举 / 查询过滤 / 清理 / 级别调整）
    this.services.register(ServiceNames.LOGGER, this.rootLogger.service, { scope: 'kernel' });

    // 远程访问开启时：在 kernel.start 返回前初始化 remote（注册门卫/路由），
    // 避免 0.0.0.0 已监听但门卫尚未注入的窗口；未开启时保持 deferred，首次访问 /api/remote* 再激活。
    if (this.config?.getAppConfig().remote?.enabled === true && !disabled.has('remote')) {
      await this.ensureModule('remote', true);
    }

    this.started = true;
    this.resolveReadyGate?.();
    this.resolveReadyGate = null;
    await this.eventBus.broadcast('kernel:ready', { pid: this.env.pid });
    startupProfiler.mark('kernel.ready');
    startupProfiler.stopLagSampling();

    const activeCount = this.modules.filter((m) => m.state === 'active').length;
    this.logger.info(t('kernel.ready'), {
      activeModules: activeCount,
      services: this.services.list(),
      deferredModules: deferredFactories.length,
    });
    this.logger.info('startup budget', startupProfiler.summary());
    this.rootLogger.console.flush();

    // critical 模块的后台预热：等 ready 后 300ms 启动，避免与首条消息抢 CPU
    const criticalWarmTimer = setTimeout(() => {
      void this.runWarmups(criticalEntries, moduleCtx);
    }, 300);
    criticalWarmTimer.unref?.();

    // deferred 模块不再 eager 初始化：只对必须及时恢复/连接且轻量的模块做 idle prewarm，
    // 其余在首次路由/工具使用时由 ensureModule 激活（server 按路径前缀触发）。
    this.scheduleDeferredPrewarm();
    startupProfiler.mark('deferred.idle');

    return this.makeContext();
  }

  /** 在首屏可用后按延迟激活轻量 deferred 模块（不阻塞启动、不抢首条消息） */
  private scheduleDeferredPrewarm(): void {
    const schedule = (name: string, delayMs: number): void => {
      if (this.disabled.has(name)) return;
      const timer = setTimeout(() => {
        if (!this.started) return;
        void this.ensureModule(name);
      }, delayMs);
      timer.unref?.();
    };
    // 错峰预激活：避免多个模块在首屏加载/首条消息窗口集中初始化抢占主线程。
    // automation：恢复 cron/once 定时器（初始化本身轻量；IO 已异步化）
    schedule('automation', 500);
    // 电脑控制 / 浏览器：启动后 idle 自动激活（浏览器模块初始化即启动本地桥接，
    // 已安装的浏览器扩展自动重连；不主动弹出内置浏览器窗口）。
    schedule('computer', 1500);
    schedule('browser', 3000);
    // file-history / subagent：写工具与 agent 工具首次调用前完成预激活
    schedule('file-history', 2500);
    schedule('subagent', 2500);
    // im：有启用机器人时保留自动连接，但放到首屏后 idle
    schedule('im', 4000);
    // update：网络检查延后，不参与启动
    schedule('update', 15_000);
  }

  /**
   * 按需初始化 deferred 模块（并发幂等）。
   * - 先递归确保依赖模块；
   * - 动态 import 独立 chunk；
   * - 初始化失败记录 error 状态但不抛出（路由/工具按服务可用性降级）；
   * - force=true 用于 kernel.start 返回前的 remote 门卫初始化。
   */
  private ensureModule(name: string, force = false): Promise<void> {
    if (this.disabled.has(name)) return Promise.resolve();
    const factory = this.factories.get(name);
    if (!factory) return Promise.resolve();
    const existing = this.modules.find((m) => m.name === name);
    if (existing?.state === 'active' || existing?.state === 'error') return Promise.resolve();
    const inflight = this.ensuring.get(name);
    if (inflight) return inflight;

    const promise = this.doEnsureModule(name, factory, force).finally(() => {
      this.ensuring.delete(name);
    });
    this.ensuring.set(name, promise);
    return promise;
  }

  private async doEnsureModule(
    name: string,
    factory: (typeof MODULE_FACTORIES)[number],
    force: boolean,
  ): Promise<void> {
    if (!force) {
      await this.readyGate;
      if (this.stopping !== null || !this.started) return;
    }
    // 依赖先就绪（critical 依赖已在 active；deferred 依赖递归激活）
    for (const dep of factory.deps) {
      if (!this.disabled.has(dep) && this.factories.has(dep)) {
        await this.ensureModule(dep, force);
      }
    }

    let entry = this.modules.find((m) => m.name === name);
    if (!entry) {
      entry = { name, instance: null, state: 'loaded' };
      this.modules.push(entry);
    }
    if (entry.state === 'active' || entry.state === 'error') return;
    if (this.stopping !== null) return;

    const startedAt = performance.now();
    entry.state = 'initializing';
    try {
      let create = factory.create;
      if (!create) {
        if (!factory.load) throw new Error('module has no factory export');
        const mod = await factory.load();
        create = mod.default;
      }
      if (!create) throw new Error('module has no factory export');
      const instance = create();
      entry.instance = instance;
      const ctx = this.moduleCtx;
      if (!ctx) throw new Error('kernel module context unavailable');
      const initPromise = instance.initialize(ctx);
      const syncEndAt = performance.now();
      await this.withTimeout(initPromise, MODULE_INIT_TIMEOUT_MS, `initialize(module:${name})`);
      entry.state = 'active';
      ctx.logger.info(t('kernel.moduleActivated', { name }), {
        durationMs: Math.round(performance.now() - startedAt),
        syncMs: Math.round(syncEndAt - startedAt),
      });
      startupProfiler.recordModule(name, startedAt, syncEndAt, performance.now());
      // warmup 不阻塞调用方（首次路由请求先返回，warmup 在后续事件循环分片执行）
      if (typeof instance.warmup === 'function') {
        const warmTimer = setTimeout(() => {
          void this.runWarmups([entry!], ctx);
        }, 0);
        warmTimer.unref?.();
      }
    } catch (err) {
      entry.state = 'error';
      entry.error = err instanceof Error ? err.message : String(err);
      this.logger?.error(t('kernel.moduleInitFailed', { name }), { error: entry.error });
      startupProfiler.recordModule(name, startedAt, performance.now(), performance.now());
    }
  }

  /**
   * 运行模块的后台预热（不阻塞启动、不参与 3s 验收）。
   * 单个失败只记日志；加载期间已停机则跳过。
   */
  private async runWarmups(entries: ModuleEntry[], moduleCtx: ModuleContext): Promise<void> {
    const targets = entries.filter(
      (e) => e.state === 'active' && e.instance !== null && typeof e.instance.warmup === 'function',
    );
    if (targets.length === 0 || !this.started) return;
    await Promise.allSettled(
      targets.map(async (entry) => {
        const startedAt = performance.now();
        try {
          await entry.instance!.warmup!(moduleCtx);
          moduleCtx.logger.debug('kernel: module warmup done', {
            name: entry.name,
            durationMs: Math.round(performance.now() - startedAt),
          });
        } catch (err) {
          moduleCtx.logger.warn('kernel: module warmup failed', {
            name: entry.name,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }),
    );
  }

  /**
   * 按拓扑波次并行初始化一组模块。
   * settled 跨批次共享：deferred 批次能看到 critical 已结算的模块，不必重复等待。
   */
  private async initModuleWave(
    entries: ModuleEntry[],
    depsByName: Map<string, string[]>,
    disabled: Set<string>,
    settled: Set<string>,
    moduleCtx: ModuleContext,
  ): Promise<void> {
    const pending = [...entries];
    while (pending.length > 0) {
      const ready = pending.filter((entry) => {
        const deps = depsByName.get(entry.name) ?? [];
        return deps.every((dep) => disabled.has(dep) || !depsByName.has(dep) || settled.has(dep));
      });
      // 依赖成环/声明错误时兜底：剩余模块一次性并行初始化，绝不阻塞启动。
      const wave = ready.length > 0 ? ready : pending.splice(0, pending.length);
      if (ready.length > 0) {
        for (const entry of ready) pending.splice(pending.indexOf(entry), 1);
      }
      await Promise.all(
        wave.map(async (entry) => {
          entry.state = 'initializing';
          const startedAt = performance.now();
          // 同步段结束时刻：initialize 是 async，调用后返回 Promise 时同步阻塞已结束
          let syncEndAt = startedAt;
          try {
            if (!entry.instance) throw new Error('module instance missing');
            const initPromise = entry.instance.initialize(moduleCtx);
            syncEndAt = performance.now();
            await this.withTimeout(
              initPromise,
              MODULE_INIT_TIMEOUT_MS,
              `initialize(module:${entry.name})`,
            );
            entry.state = 'active';
            moduleCtx.logger.info(t('kernel.moduleActivated', { name: entry.name }), {
              durationMs: Math.round(performance.now() - startedAt),
              syncMs: Math.round(syncEndAt - startedAt),
            });
          } catch (err) {
            entry.state = 'error';
            entry.error = err instanceof Error ? err.message : String(err);
            moduleCtx.logger.error(t('kernel.moduleInitFailed', { name: entry.name }), {
              error: entry.error,
            });
          } finally {
            startupProfiler.recordModule(entry.name, startedAt, syncEndAt, performance.now());
            settled.add(entry.name);
          }
        }),
      );
    }
  }

  async stop(): Promise<void> {
    if (this.stopping) return this.stopping;
    if (!this.started) {
      return;
    }
    this.stopping = this.doStop().finally(() => {
      this.stopping = null;
    });
    return this.stopping;
  }

  private async doStop(): Promise<void> {
    this.logger?.info(t('kernel.stopping'));
    await this.eventBus?.broadcast('kernel:shutdown', {});

    // 反向顺序销毁
    for (const entry of [...this.modules].reverse()) {
      if (entry.state !== 'active' || !entry.instance) continue;
      entry.state = 'destroying';
      try {
        if (entry.instance.destroy) {
          await this.withTimeout(
            entry.instance.destroy(),
            MODULE_DESTROY_TIMEOUT_MS,
            `destroy(module:${entry.name})`,
          );
        }
        this.services?.unregisterScope(entry.name);
        this.eventBus?.offAll(entry.name);
        entry.state = 'shutdown';
        this.logger?.info(t('kernel.moduleDestroyed', { name: entry.name }));
      } catch (err) {
        entry.state = 'error';
        this.logger?.error(t('kernel.moduleDestroyFailed', { name: entry.name }), {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    this.i18nWatcher?.close();
    this.i18nWatcher = undefined;
    this.started = false;
    this.ensuring.clear();
    this.logger?.info(t('kernel.stopped'));
    // 停机：控制台补输出 + 等待日志队列落盘（异步写不丢尾部日志）
    this.rootLogger?.console.flush();
    await this.rootLogger?.writer.flush().catch(() => {});
  }

  isStarted(): boolean {
    return this.started;
  }

  /** 应用 config.logs（级别 + 文件策略）到根日志器（启动与 config:changed 热更新共用） */
  private applyLogsConfig(logsCfg: AppConfig['logs']): void {
    if (!this.logger || !this.rootLogger) return;
    if (this.logger.getLevel() !== logsCfg.level) {
      this.logger.setLevel(logsCfg.level);
    }
    this.rootLogger.writer.setPolicy({
      maxFileBytes: Math.round(logsCfg.maxFileMb * 1024 * 1024),
      retentionDays: logsCfg.retentionDays,
    });
  }

  /**
   * 启动对后端 i18n 资源目录（src/core/i18n/locales/）的防抖 watcher。
   * 变更时调用 reloadBackendResources() 就地重载，让运行中的 t() 立即反映磁盘文案改动。
   * 仅当目录存在（开发/未打包场景）时生效；失败仅记日志，不阻断启动。
   */
  private startBackendI18nWatcher(): void {
    if (!this.env || !this.logger) return;
    // 生产运行不监听源码文案目录：既无意义又增加启动期 watcher 开销
    if (!isDevMode()) return;
    const dir = join(this.env.packageRoot, 'src', 'core', 'i18n', 'locales');
    if (!existsSync(dir)) {
      this.logger.debug('i18n locale dir not found, skipping watcher', { dir });
      return;
    }
    let debounce: ReturnType<typeof setTimeout> | null = null;
    try {
      this.i18nWatcher = watch(dir, { recursive: true }, () => {
        if (debounce) clearTimeout(debounce);
        debounce = setTimeout(() => {
          reloadBackendResources().catch((err) => {
            this.logger?.warn('i18n reload failed', {
              error: err instanceof Error ? err.message : String(err),
            });
          });
        }, 300);
      });
      this.logger.debug('i18n locale watcher started', { dir });
    } catch (err) {
      this.logger.warn('i18n locale watcher start failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  private withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`Operation "${label}" timed out after ${ms}ms`)),
        ms,
      );
    });
    try {
      return Promise.race([promise, timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private makeContext(): KernelContext {
    if (!this.logger || !this.config || !this.eventBus || !this.services || !this.env) {
      throw new Error(t('kernel.notInitialized'));
    }
    return {
      logger: this.logger,
      config: this.config,
      eventBus: this.eventBus,
      services: this.services,
      env: this.env,
      kernel: {
        stop: () => this.stop(),
        ensureModule: (name: string) => this.ensureModule(name),
      },
    };
  }
}
