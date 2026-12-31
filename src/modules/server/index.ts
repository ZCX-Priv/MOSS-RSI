// src/modules/server/index.ts
// Server 模块入口：基于 Bun.serve 启动 HTTP + WebSocket 服务。

import type { Server, ServerWebSocket } from 'bun';

import { isDevMode } from '../../core/env';
import { t } from '../../core/i18n';
import { startupProfiler } from '../../core/startup-profiler';
import type { Module, ModuleContext } from '../../core/types';
import { ServiceNames } from '../../core/types';
import { detectHostUiCapabilities } from '../../core/ui-environment';
import { LiveMossPortError, resolveStartupPort } from '../../utils/port-guard';
import { applyPreventSleep, disposePreventSleep } from '../../utils/prevent-sleep';
import type { AgentEvent } from '../contracts';
import { McpExpose } from '../mcp/expose';
import { HttpRouter } from './http-router';
import { createAgentBusSnapshotHandler } from './routes/agent-bus';
import {
  createCreateAgentHandler,
  createDeleteAgentHandler,
  createGetAgentHandler,
  createListAgentsHandler,
  createSetDefaultAgentHandler,
  createUpdateAgentHandler,
} from './routes/agents';
import {
  createAutomationHistoryHandler,
  createCreateAutomationHandler,
  createDeleteAutomationHandler,
  createGetAutomationHandler,
  createListAutomationsHandler,
  createPauseAutomationHandler,
  createResumeAutomationHandler,
  createTriggerAutomationHandler,
  createUpdateAutomationHandler,
} from './routes/automations';
import { createBootstrapHandler } from './routes/bootstrap';
import {
  createBrowserBuiltinHandler,
  createBrowserCdpHandler,
  createBrowserChromeForTestingHandler,
  createBrowserControlHandler,
  createBrowserExtensionElevatedInstallHandler,
  createBrowserExtensionInstallHandler,
  createBrowserExtensionUninstallHandler,
  createBrowserInstallHandler,
  createBrowserModeHandler,
  createBrowserOpenExtensionHandler,
  createBrowserStatusHandler,
} from './routes/browser';
import {
  createCreateCommandHandler,
  createDeleteCommandHandler,
  createListCommandsHandler,
  createToggleCommandHandler,
  createUpdateCommandHandler,
} from './routes/commands';
import {
  createComputerControlHandler,
  createComputerHealthHandler,
  createComputerInstallHandler,
  createComputerScreenshotHandler,
  createComputerStatusHandler,
  createComputerWindowsHandler,
} from './routes/computer';
import {
  createGetApiConfigHandler,
  createGetAppConfigHandler,
  createUpdateApiConfigHandler,
  createUpdateAppConfigHandler,
} from './routes/config';
import {
  createCompactPreviewHandler,
  createContextCompactionsHandler,
  createContextStatsHandler,
  createContextStatusHandler,
  createDecompressBlockHandler,
  createManualCompactHandler,
  createSummaryModelsHandler,
} from './routes/context';
import {
  createListFileHistoryHandler,
  createRestoreFileHistoryHandler,
  createUndoFileHistoryHandler,
} from './routes/file-history';
import {
  createGetRootsHandler,
  createListDirectoryHandler,
  createListDrivesHandler,
  createMediaHandler,
  createReadFileHandler,
  createResolvePathsHandler,
  createSaveAttachmentHandler,
  createSearchFilesHandler,
  createSuggestPathsHandler,
  createTextExtractHandler,
  createUpdateRootsHandler,
  createUploadFileHandler,
  createWatchFilesHandler,
} from './routes/filesystem';
import { createHealthHandler } from './routes/health';
import {
  createCreateHookHandler,
  createDeleteHookHandler,
  createGetHookHandler,
  createHookHistoryHandler,
  createListHooksHandler,
  createTestHookHandler,
  createUpdateHookHandler,
} from './routes/hooks';
import {
  createCleanupLogsHandler,
  createLogFilesHandler,
  createQueryLogsHandler,
} from './routes/logs';
import {
  createCallMcpToolHandler,
  createConnectMcpServerHandler,
  createCreateMcpServerHandler,
  createDeleteMcpServerHandler,
  createDisconnectMcpServerHandler,
  createListMcpServersHandler,
  createListMcpToolsHandler,
  createUpdateMcpServerHandler,
} from './routes/mcp';
import {
  createMcpMarketDetailHandler,
  createMcpMarketInstallHandler,
  createMcpMarketQueryHandler,
} from './routes/mcp-market';
import {
  createClearMemoryHandler,
  createCreateMemoryHandler,
  createDeleteMemoryHandler,
  createDistillMemoryHandler,
  createGetMemoryHandler,
  createListMemoryHandler,
  createMemoryTreeHandler,
  createUpdateMemoryHandler,
} from './routes/memory';
import {
  createBackupDefaultPathHandler,
  createBackupDownloadHandler,
  createBackupExportHandler,
  createBackupImportHandler,
  createBackupInspectHandler,
  createExternalSessionsHandler,
  createImportExternalHandler,
  createMigrationSourcesHandler,
} from './routes/migration';
import {
  createDeleteModelArchiveHandler,
  createGetModelArchiveHandler,
  createListModelArchivesHandler,
  createSaveModelArchiveHandler,
} from './routes/model-archives';
import {
  createAddProviderModelsHandler,
  createAddProviderServiceHandler,
  createCreateProviderHandler,
  createDeleteProviderHandler,
  createDeleteProviderModelHandler,
  createDeleteProviderServiceHandler,
  createFetchProviderModelsHandler,
  createListProvidersHandler,
  createProviderBalanceHandler,
  createReorderProvidersHandler,
  createSetCurrentModelHandler,
  createTestProviderModelHandler,
  createUpdateProviderHandler,
  createUpdateProviderModelHandler,
  createUpdateProviderServiceHandler,
} from './routes/providers';
import {
  createClearRulesHandler,
  createCreateRuleHandler,
  createDeleteRuleHandler,
  createGetRuleHandler,
  createListRulesHandler,
  createUpdateRuleHandler,
} from './routes/rules';
import { createGetProjectRulesHandler, createUpdateProjectRulesHandler } from './routes/safety';
import { createSearchHandler } from './routes/search';
import {
  createDeleteSessionHandler,
  createListSessionsHandler,
  createSessionHistoryHandler,
  createSessionNodesHandler,
  createSessionStateHandler,
  createSessionToolResultHandler,
  createSetSessionModelModeHandler,
  createTranslateThinkingHandler,
} from './routes/session';
import { createSessionContextHandler } from './routes/session-context';
import {
  createCreateSideChatHandler,
  createDeleteSideChatHandler,
  createUpdateSideChatHandler,
} from './routes/side-chats';
import {
  createInstallMarketSkillHandler,
  createMarketCategoriesHandler,
  createMarketSkillDetailHandler,
  createMarketSkillsHandler,
} from './routes/skill-market';
import {
  createCreateSkillHandler,
  createDeleteSkillHandler,
  createGetSkillHandler,
  createImportSkillHandler,
  createListSkillsHandler,
  createUpdateSkillHandler,
} from './routes/skills';
import { createCancelSubagentHandler, createRunSubagentHandler } from './routes/subagents';
import { createSystemMonitorSnapshotHandler } from './routes/system-monitor';
import {
  createCreateTaskGroupHandler,
  createCreateTaskHandler,
  createDeleteTaskGroupHandler,
  createDeleteTaskHandler,
  createGetTaskHandler,
  createListTaskGroupsHandler,
  createListTasksHandler,
  createReorderTasksHandler,
  createUpdateTaskGroupHandler,
  createUpdateTaskHandler,
} from './routes/tasks';
import { createListInterpretersHandler } from './routes/terminal';
import { createListTodosHandler, createReplaceTodosHandler } from './routes/todos';
import { createListToolsHandler, createUpdateToolHandler } from './routes/tools';
import {
  createRegenerateTargetHandler,
  createTruncateHandler,
  createTruncatePreviewHandler,
  createTruncateRestoreHandler,
} from './routes/truncate';
import { createUiCapabilitiesHandler } from './routes/ui';
import { createUsageOverviewHandler, stopUsageWatcher } from './routes/usage';
import { createVersionHandler } from './routes/version';
import {
  createVoiceEnableHandler,
  createVoiceInstallHandler,
  createVoiceModelsHandler,
  createVoiceSetDefaultModelHandler,
  createVoiceSetLanguageHandler,
  createVoiceStatusHandler,
  createVoiceUninstallHandler,
} from './routes/voice';
import {
  createGetWorkspaceHandler,
  createInstallWorkspaceHandler,
  createListWorkspacesHandler,
  createUninstallWorkspaceHandler,
  createWorkspaceIconHandler,
} from './routes/workspaces';
import { StaticAssets } from './static-assets';
import type {
  GuardRequestContext,
  RequestGuard,
  Route,
  ServerInstance,
  WSConnection,
  WSMessageHandler,
} from './types';
import { WsHandler } from './ws-handler';

type BunServer = Server<{ connId: string }>;

type BunWebSocket = ServerWebSocket<{ connId: string }> & {
  __conn?: WSConnection;
  __id?: string;
};

class ServerModule implements Module {
  private ctx!: ModuleContext;
  private router!: HttpRouter;
  private wsHandler!: WsHandler;
  private assets!: StaticAssets;
  private mcpExpose!: McpExpose;
  /** 请求门卫（remote 模块注入；null 时零开销直通） */
  private guard: RequestGuard | null = null;
  private server: BunServer | null = null;
  private actualPort = 0;
  private actualHost = '127.0.0.1';
  /** 热重绑互斥（并发 rebind 串行化） */
  private rebinding: Promise<void> | null = null;

  async initialize(ctx: ModuleContext): Promise<void> {
    this.ctx = ctx;
    this.assets = new StaticAssets(ctx.env);
    this.router = new HttpRouter(ctx.config, ctx.logger, this.assets);
    this.wsHandler = new WsHandler(ctx.services, ctx.logger, ctx.env);
    this.mcpExpose = new McpExpose({
      config: ctx.config,
      services: ctx.services,
      logger: ctx.logger,
    });
    startupProfiler.mark('server.construct');

    this.registerRoutes();
    startupProfiler.mark('server.routes');

    await this.startServer();
    startupProfiler.mark('server.bind');

    // 概览页数据不在启动期预热：system-monitor 在首次请求时后台采样；
    // usage 改为按需查询（WP2 迁 SQLite 后为聚合查询），避免启动 1.5s 后
    // PowerShell 采样与 150MB 会话全量解析抢占首屏 CPU/磁盘。

    // 注册 ServerInstance 服务（host/baseUrl 用 getter：热重绑后动态反映最新绑定）
    const self = this;
    const instance: ServerInstance = {
      get raw() {
        return self.server;
      },
      get host() {
        return self.actualHost;
      },
      get port() {
        return self.actualPort;
      },
      get baseUrl() {
        return `http://${self.actualHost}:${self.actualPort}`;
      },
      addRoute: (route: Route) => this.router.addRoute(route),
      broadcastWS: (msg: unknown) => this.wsHandler.broadcast(msg),
      sendToSession: (sid: string, msg: unknown) => this.wsHandler.sendToSession(sid, msg),
      sendAgentEvent: (sid: string, event: AgentEvent) => this.wsHandler.sendAgentEvent(sid, event),
      registerExternalRun: (sid: string, c: AbortController) =>
        this.wsHandler.registerExternalRun(sid, c),
      unregisterExternalRun: (sid: string, c: AbortController) =>
        this.wsHandler.unregisterExternalRun(sid, c),
      isSessionRunning: (sid: string) => this.wsHandler.isSessionRunning(sid),
      onWSMessage: (h: WSMessageHandler) => this.wsHandler.onWSMessage(h),
      setRequestGuard: (guard: RequestGuard) => {
        this.guard = guard;
      },
      rebind: (hostname: string) => this.rebind(hostname),
      stop: async () => {
        // 关停必须立即断开活跃连接，避免监听套接字/句柄被残留进程继承
        if (this.server) await this.server.stop(true);
      },
    };
    ctx.services.register(ServiceNames.SERVER_INSTANCE, instance, {
      scope: 'server',
    });

    // 阶段5.3：订阅 config:changed 事件，转发为 WS config.changed
    // 通过 EventBus 解耦，避免 config-service / kernel 直接依赖 server.instance（循环依赖）
    ctx.eventBus.onAction('config:changed', (data) => {
      this.wsHandler.broadcast({ type: 'config.changed', payload: data });
    });
    // 电源策略：按配置持有/释放系统级防休眠句柄（config.json 修改后热生效，无需重启）
    const applyPowerPolicy = (): void => {
      applyPreventSleep(ctx.config.getAppConfig().power?.preventSleep === true, ctx.logger);
    };
    applyPowerPolicy();
    ctx.eventBus.onAction('config:changed', (data) => {
      const which = (data as { which?: string } | null)?.which;
      if (which && which !== 'app') return;
      applyPowerPolicy();
    });
    // 资源文件（skill/spec/tool）热重载事件，转发为 WS resources.changed
    ctx.eventBus.onAction('resources:changed', (data) => {
      this.wsHandler.broadcast({ type: 'resources.changed', payload: data });
    });
    // MCP 连接状态变化（后台连接开始/完成/断开/失败），转发为 WS mcp.status
    // 前端 useMcp 监听后自动刷新列表（启动后台连接完成时无需手动刷新）
    ctx.eventBus.onAction('mcp:server:connecting', (data) => {
      this.wsHandler.broadcast({ type: 'mcp.status', payload: data });
    });
    ctx.eventBus.onAction('mcp:server:connected', (data) => {
      this.wsHandler.broadcast({ type: 'mcp.status', payload: data });
    });
    ctx.eventBus.onAction('mcp:server:disconnected', (data) => {
      this.wsHandler.broadcast({ type: 'mcp.status', payload: data });
    });
    ctx.eventBus.onAction('mcp:server:error', (data) => {
      this.wsHandler.broadcast({ type: 'mcp.status', payload: data });
    });
    // 服务器定义删除：前端立即从列表移除（无需等待手动刷新）
    ctx.eventBus.onAction('mcp:server:deleted', (data) => {
      this.wsHandler.broadcast({ type: 'mcp.status', payload: data });
    });
    // MCP 市场安装阶段（下载/安装/启动）：前端进度条
    ctx.eventBus.onAction('mcp:install:progress', (data) => {
      this.wsHandler.broadcast({ type: 'mcp.install-progress', payload: data });
    });
    // 子代理事件（子代理 run 的 agent 事件流；前端卡片展示实时过程）
    ctx.eventBus.onAction('subagent:event', (data) => {
      this.wsHandler.broadcast({ type: 'subagent.event', payload: data });
    });
    // 多智能体总线事件（成员状态 / 通信消息；任务页「智能体」标签实时刷新）
    ctx.eventBus.onAction('agent-bus:event', (data) => {
      this.wsHandler.broadcast({ type: 'agent-bus.event', payload: data });
    });

    ctx.logger.info(t('server.started', { host: this.actualHost, port: this.actualPort }), {
      staticAssets: this.assets.isAvailable(),
    });
  }

  async destroy(): Promise<void> {
    // 释放防休眠句柄：进程退出后不得残留常驻的 powershell/caffeinate
    disposePreventSleep(this.ctx?.logger);
    // 概览用量热监控：关闭 fs.watch 并清理合并窗口定时器
    stopUsageWatcher();
    if (this.server) {
      await this.server.stop(true);
      this.ctx.logger.info(t('server.stopped'));
    }
  }

  // ========================================================================

  private registerRoutes(): void {
    const { config, services, env } = this.ctx;

    this.router.addRoute({
      method: 'GET',
      pattern: '/api/health',
      handler: createHealthHandler(services),
      auth: false,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/version',
      handler: createVersionHandler(env),
      auth: false,
    });

    this.router.addRoute({
      method: 'GET',
      pattern: '/api/bootstrap',
      handler: createBootstrapHandler(services, config, env),
      auth: true,
    });

    this.router.addRoute({
      method: 'GET',
      pattern: '/api/config',
      handler: createGetAppConfigHandler(config),
      auth: true,
    });
    this.router.addRoute({
      method: 'PUT',
      pattern: '/api/config',
      handler: createUpdateAppConfigHandler(config),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/ui/capabilities',
      handler: createUiCapabilitiesHandler(config, () =>
        detectHostUiCapabilities({ packageRoot: env.packageRoot }),
      ),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/api-config',
      handler: createGetApiConfigHandler(config),
      auth: true,
    });
    this.router.addRoute({
      method: 'PUT',
      pattern: '/api/api-config',
      handler: createUpdateApiConfigHandler(config),
      auth: true,
    });

    // 数据迁移（外部 Agent 会话导入 / MOSS 备份导出与恢复）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/migration/sources',
      handler: createMigrationSourcesHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/migration/external-sessions',
      handler: createExternalSessionsHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/migration/import-external',
      handler: createImportExternalHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/migration/backup/default-path',
      handler: createBackupDefaultPathHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/migration/backup/export',
      handler: createBackupExportHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/migration/backup/inspect',
      handler: createBackupInspectHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/migration/backup/import',
      handler: createBackupImportHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/migration/backup/download',
      handler: createBackupDownloadHandler(services),
      auth: true,
    });

    this.router.addRoute({
      method: 'GET',
      pattern: '/api/session',
      handler: createListSessionsHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/session/:id',
      handler: createDeleteSessionHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/session/:id',
      handler: createSessionHistoryHandler(services),
      auth: true,
    });
    // 会话状态快照（运行态 + 流式草稿 + 待答/待确认）：刷新/重连后「不丢状态」的唯一入口
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/session/:id/state',
      handler: createSessionStateHandler(services),
      auth: true,
    });
    // 会话级自动选模模式（选择器内"自动"Switch）
    this.router.addRoute({
      method: 'PUT',
      pattern: '/api/sessions/:id/model-mode',
      handler: createSetSessionModelModeHandler(services),
      auth: true,
    });
    // 对话节点列表（全部用户提问，不受分页影响；右侧节点导航用）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/session/:id/nodes',
      handler: createSessionNodesHandler(services),
      auth: true,
    });
    // 工具结果按需加载（分页历史只返回轻量投影，展开卡片时才取完整正文/metadata）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/session/:id/tool-result',
      handler: createSessionToolResultHandler(services),
      auth: true,
    });
    // 按需思维链翻译（用户点击「译文」时触发；译文经 WS 流式推送）
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/session/:id/thinking/translate',
      handler: createTranslateThinkingHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/sessions/:id/context',
      handler: createSessionContextHandler(services, config),
      auth: true,
    });

    // 消息撤回（截断）：预览 + 执行 + 恢复（redo）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/sessions/:id/truncate-preview',
      handler: createTruncatePreviewHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/sessions/:id/truncate',
      handler: createTruncateHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/sessions/:id/truncate-restore',
      handler: createTruncateRestoreHandler(services),
      auth: true,
    });
    // 「重新生成」重跑起点（服务端在完整历史上定位最后的真实用户消息）
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/sessions/:id/regenerate-target',
      handler: createRegenerateTargetHandler(services),
      auth: true,
    });

    this.router.addRoute({
      method: 'GET',
      pattern: '/api/mcp/servers',
      handler: createListMcpServersHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/mcp/tools',
      handler: createListMcpToolsHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/mcp/call',
      handler: createCallMcpToolHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/mcp/connect',
      handler: createConnectMcpServerHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/mcp/disconnect',
      handler: createDisconnectMcpServerHandler(services),
      auth: true,
    });
    // MCP 市场（搜索 / 详情 / 安装托管；静态路由先于 /api/mcp/servers/:name 注册）
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/mcp/market/query',
      handler: createMcpMarketQueryHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/mcp/market/detail',
      handler: createMcpMarketDetailHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/mcp/market/install',
      handler: createMcpMarketInstallHandler(services),
      auth: true,
    });
    // MCP 服务器定义 CRUD（含 enabled 启停切换）
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/mcp/servers',
      handler: createCreateMcpServerHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'PUT',
      pattern: '/api/mcp/servers/:name',
      handler: createUpdateMcpServerHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/mcp/servers/:name',
      handler: createDeleteMcpServerHandler(services),
      auth: true,
    });

    // 技能
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/skills',
      handler: createListSkillsHandler(services, env),
      auth: true,
    });
    // 工作台（静态 /icon 先于 /:id 注册；列表与详情供插件库工作台门类使用）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/workspaces',
      handler: createListWorkspacesHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/workspaces/:id/icon',
      handler: createWorkspaceIconHandler(services),
      auth: false,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/workspaces/:id',
      handler: createGetWorkspaceHandler(services, env),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/workspaces/:id/install',
      handler: createInstallWorkspaceHandler(
        services,
        config,
        env,
        this.ctx.eventBus,
        this.ctx.logger,
      ),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/workspaces/:id/uninstall',
      handler: createUninstallWorkspaceHandler(services, this.ctx.eventBus, env),
      auth: true,
    });
    // SkillHub 技能市场（静态路由必须先于 /api/skills/:name 注册，否则 market 会被当作技能名）
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/skills/market/query',
      handler: createMarketSkillsHandler(),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/skills/market/categories',
      handler: createMarketCategoriesHandler(),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/skills/market/detail',
      handler: createMarketSkillDetailHandler(),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/skills/market/install',
      handler: createInstallMarketSkillHandler(services, config, env),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/skills/:name',
      handler: createGetSkillHandler(services, env),
      auth: true,
    });
    this.router.addRoute({
      method: 'PATCH',
      pattern: '/api/skills/:name',
      handler: createUpdateSkillHandler(services, config),
      auth: true,
    });
    // 删除技能（内置技能由 handler 拒绝）
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/skills/:name',
      handler: createDeleteSkillHandler(services, env),
      auth: true,
    });
    // skills 新建 / zip 导入（前端解包后批量写文件；目录 watch 热重载自动生效）
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/skills',
      handler: createCreateSkillHandler(services, env),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/skills/import',
      handler: createImportSkillHandler(services, env),
      auth: true,
    });
    // commands（自定义斜杠命令：~/.moss/commands/<name>.md）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/commands',
      handler: createListCommandsHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/commands',
      handler: createCreateCommandHandler(services, env),
      auth: true,
    });
    this.router.addRoute({
      method: 'PUT',
      pattern: '/api/commands/:name',
      handler: createUpdateCommandHandler(services, env),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/commands/:name',
      handler: createDeleteCommandHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'PATCH',
      pattern: '/api/commands/:name',
      handler: createToggleCommandHandler(services, config),
      auth: true,
    });

    // tools（工具元信息 + 可编辑参数定义；PATCH 更新 config.tools[name] 热生效）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/tools',
      handler: createListToolsHandler(services, config),
      auth: true,
    });
    this.router.addRoute({
      method: 'PATCH',
      pattern: '/api/tools/:name',
      handler: createUpdateToolHandler(services, config),
      auth: true,
    });

    // 项目级权限规则（{cwd}/.moss/permissions.json）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/safety/project-rules',
      handler: createGetProjectRulesHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'PUT',
      pattern: '/api/safety/project-rules',
      handler: createUpdateProjectRulesHandler(services),
      auth: true,
    });

    // providers（服务商 + 旗下模型；静态路由先于 :id 参数路由注册）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/providers',
      handler: createListProvidersHandler(config),
      auth: true,
    });
    this.router.addRoute({
      method: 'PUT',
      pattern: '/api/providers/current',
      handler: createSetCurrentModelHandler(config),
      auth: true,
    });
    this.router.addRoute({
      method: 'PUT',
      pattern: '/api/providers/reorder',
      handler: createReorderProvidersHandler(config),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/providers',
      handler: createCreateProviderHandler(config),
      auth: true,
    });
    this.router.addRoute({
      method: 'PATCH',
      pattern: '/api/providers/:id',
      handler: createUpdateProviderHandler(config),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/providers/:id',
      handler: createDeleteProviderHandler(config, services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/providers/:id/models',
      handler: createAddProviderModelsHandler(config),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/providers/:id/models/fetch',
      handler: createFetchProviderModelsHandler(config, this.ctx.logger),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/providers/:id/balance',
      handler: createProviderBalanceHandler(config, this.ctx.logger),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/providers/:id/models/:modelId/test',
      handler: createTestProviderModelHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'PATCH',
      pattern: '/api/providers/:id/models/:modelId',
      handler: createUpdateProviderModelHandler(config),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/providers/:id/models/:modelId',
      handler: createDeleteProviderModelHandler(config, services),
      auth: true,
    });
    // 模型档案（自动选模）：查询 / 手工保存 / 删除
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/model-archives',
      handler: createListModelArchivesHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/model-archives/:modelId',
      handler: createGetModelArchiveHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'PUT',
      pattern: '/api/model-archives/:modelId',
      handler: createSaveModelArchiveHandler(services, config),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/model-archives/:modelId',
      handler: createDeleteModelArchiveHandler(services),
      auth: true,
    });
    // services（服务商附加服务，当前仅文件存储）
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/providers/:id/services',
      handler: createAddProviderServiceHandler(config),
      auth: true,
    });
    this.router.addRoute({
      method: 'PATCH',
      pattern: '/api/providers/:id/services/:serviceId',
      handler: createUpdateProviderServiceHandler(config),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/providers/:id/services/:serviceId',
      handler: createDeleteProviderServiceHandler(config),
      auth: true,
    });

    // 待办事项
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/todos/:sessionId',
      handler: createListTodosHandler(env),
      auth: true,
    });
    this.router.addRoute({
      method: 'PUT',
      pattern: '/api/todos/:sessionId',
      handler: createReplaceTodosHandler(env),
      auth: true,
    });

    // file-history（文件历史：列出 + 撤销 + 恢复）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/file-history/:sessionId',
      handler: createListFileHistoryHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/file-history/:sessionId/undo',
      handler: createUndoFileHistoryHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/file-history/:sessionId/restore',
      handler: createRestoreFileHistoryHandler(services),
      auth: true,
    });

    // tasks + 分组
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/tasks',
      handler: createListTasksHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/tasks',
      handler: createCreateTaskHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/tasks/:id',
      handler: createGetTaskHandler(services, env),
      auth: true,
    });
    this.router.addRoute({
      method: 'PATCH',
      pattern: '/api/tasks/:id',
      handler: createUpdateTaskHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/tasks/:id',
      handler: createDeleteTaskHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'PUT',
      pattern: '/api/tasks/reorder',
      handler: createReorderTasksHandler(services),
      auth: true,
    });
    // 侧边对话（隐藏 sidechat 分组下的后端任务/会话，与主对话同链路）
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/side-chats',
      handler: createCreateSideChatHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'PATCH',
      pattern: '/api/side-chats/:id',
      handler: createUpdateSideChatHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/side-chats/:id',
      handler: createDeleteSideChatHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/task-groups',
      handler: createListTaskGroupsHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/task-groups',
      handler: createCreateTaskGroupHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'PATCH',
      pattern: '/api/task-groups/:id',
      handler: createUpdateTaskGroupHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/task-groups/:id',
      handler: createDeleteTaskGroupHandler(services),
      auth: true,
    });

    // 搜索
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/search',
      handler: createSearchHandler(services),
      auth: true,
    });

    // agents（Agent 注册表 CRUD）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/agents',
      handler: createListAgentsHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/agents',
      handler: createCreateAgentHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/agents/:id',
      handler: createGetAgentHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'PATCH',
      pattern: '/api/agents/:id',
      handler: createUpdateAgentHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/agents/:id',
      handler: createDeleteAgentHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'PUT',
      pattern: '/api/agents/default',
      handler: createSetDefaultAgentHandler(services),
      auth: true,
    });

    // subagents（一次性子代理运行）
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/subagents/run',
      handler: createRunSubagentHandler(services),
      auth: true,
    });
    // 单 Agent 终止（对话流 SubagentCard / 智能体标签页）
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/subagents/cancel',
      handler: createCancelSubagentHandler(services),
      auth: true,
    });
    // 多智能体总线快照（任务页「智能体」标签：成员树 + 通信审计）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/agent-bus/snapshot',
      handler: createAgentBusSnapshotHandler(services),
      auth: true,
    });

    // 自动化
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/automations',
      handler: createListAutomationsHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/automations',
      handler: createCreateAutomationHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/automations/:id',
      handler: createGetAutomationHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'PATCH',
      pattern: '/api/automations/:id',
      handler: createUpdateAutomationHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/automations/:id',
      handler: createDeleteAutomationHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/automations/:id/trigger',
      handler: createTriggerAutomationHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/automations/:id/pause',
      handler: createPauseAutomationHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/automations/:id/resume',
      handler: createResumeAutomationHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/automations/:id/history',
      handler: createAutomationHistoryHandler(services),
      auth: true,
    });

    // filesystem（目录选择=前端选择器：drives/list/suggest-paths；附件=前端选择器选路径 + 粘贴落盘）
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/filesystem/resolve-paths',
      handler: createResolvePathsHandler(env, config),
      auth: true,
    });
    // 粘贴附件落盘：base64 → ~/.moss/agent/attachments/<file>，返回绝对路径（附件路径引用）
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/filesystem/save-attachment',
      handler: createSaveAttachmentHandler(env, config),
      auth: true,
    });
    // 文件浏览器「上传」：base64 → 指定授权目录（走 filesys roots 权限；重名 409；上限 12MB）
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/filesystem/upload',
      handler: createUploadFileHandler(this.ctx.services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/filesystem/suggest-paths',
      handler: createSuggestPathsHandler(env),
      auth: true,
    });
    // 终端：本机实测可用的解释器类型（前端「新建终端」菜单数据源）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/terminal/interpreters',
      handler: createListInterpretersHandler(env),
      auth: true,
    });

    // Computer：cua-driver 状态/窗口/实时截图/安装/暂停（computer 模块注册服务；请求时解析）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/computer/status',
      handler: createComputerStatusHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/computer/windows',
      handler: createComputerWindowsHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/computer/health',
      handler: createComputerHealthHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/computer/screenshot',
      handler: createComputerScreenshotHandler(services, config),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/computer/install',
      handler: createComputerInstallHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/computer/control',
      handler: createComputerControlHandler(services),
      auth: true,
    });
    // Browser：桥接/实例/内置 Chrome/扩展目录/CfT 下载（browser 模块注册服务；请求时解析）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/browser/status',
      handler: createBrowserStatusHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/browser/extension/open',
      handler: createBrowserOpenExtensionHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/browser/builtin',
      handler: createBrowserBuiltinHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/browser/cdp',
      handler: createBrowserCdpHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/browser/chrome-for-testing',
      handler: createBrowserChromeForTestingHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/browser/install',
      handler: createBrowserInstallHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/browser/control',
      handler: createBrowserControlHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/browser/mode',
      handler: createBrowserModeHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/browser/extension/install',
      handler: createBrowserExtensionInstallHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/browser/extension/elevated-install',
      handler: createBrowserExtensionElevatedInstallHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/browser/extension/uninstall',
      handler: createBrowserExtensionUninstallHandler(services),
      auth: true,
    });
    // # 文件提及菜单：工作目录递归文件名搜索
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/filesystem/search-files',
      handler: createSearchFilesHandler(env),
      auth: true,
    });
    // 文件浏览器：列出目标目录直接子项（目录 + 文件；走 filesys roots 权限）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/filesystem/list',
      handler: createListDirectoryHandler(this.ctx.services),
      auth: true,
    });
    // 文件浏览器「此电脑」视图：驱动器枚举 + 容量
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/filesystem/drives',
      handler: createListDrivesHandler(env),
      auth: true,
    });
    // 文件只读预览（渲染模块取 docx/pdf/图片/3D 模型二进制；走 filesys roots 权限 + 白名单）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/filesystem/raw',
      handler: createReadFileHandler(this.ctx.services),
      auth: true,
    });
    // 视频/音频直链：<video>/<audio> 无法携带 Authorization 头 → query token 鉴权（handler 内校验）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/filesystem/media',
      handler: createMediaHandler(this.ctx.services, config),
      auth: false,
    });
    // 通用文本提取（Office/电子书等无前端渲染格式的回退）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/filesystem/text',
      handler: createTextExtractHandler(this.ctx.services),
      auth: true,
    });
    // 实时文件监控：注册任务工作目录（文件变更面板的数据来源之一）
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/filesystem/watch',
      handler: createWatchFilesHandler(this.ctx.services),
      auth: true,
    });

    // filesys roots（虚拟文件系统授权目录管理）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/filesys/roots',
      handler: createGetRootsHandler(this.ctx.services),
      auth: true,
    });
    this.router.addRoute({
      method: 'PUT',
      pattern: '/api/filesys/roots',
      handler: createUpdateRootsHandler(this.ctx.services, this.ctx.config),
      auth: true,
    });

    // logs（日志文件列表 / 行查询过滤 / 过期清理）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/logs/files',
      handler: createLogFilesHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/logs',
      handler: createQueryLogsHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/logs/cleanup',
      handler: createCleanupLogsHandler(services),
      auth: true,
    });

    // system-monitor（资源管理器：系统总量 + MOSS 自身占用进程树）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/system-monitor/snapshot',
      handler: createSystemMonitorSnapshotHandler(env),
      auth: true,
    });

    // usage（设置-概览「用量」：跨会话 tokens / 工具 / 技能 / 命令 / 活跃度聚合）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/usage/overview',
      handler: createUsageOverviewHandler(env),
      auth: true,
    });

    // AI 诊断（链路式流式）改走 WebSocket（ws-handler: insight.diagnose），不再提供 HTTP 接口。

    // context（上下文引擎：统计 / 压缩历史 / 手动压缩 / 摘要模型列表）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/context/summary-models',
      handler: createSummaryModelsHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/context/:sessionId/stats',
      handler: createContextStatsHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/context/:sessionId/compactions',
      handler: createContextCompactionsHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/context/:sessionId/compact-preview',
      handler: createCompactPreviewHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/context/:sessionId/compact',
      handler: createManualCompactHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/context/:sessionId/context-status',
      handler: createContextStatusHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/context/:sessionId/blocks/:blockId/decompress',
      handler: createDecompressBlockHandler(services),
      auth: true,
    });

    // rules（规则引擎：双作用域 CRUD）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/rules',
      handler: createListRulesHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/rules',
      handler: createCreateRuleHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/rules',
      handler: createClearRulesHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/rules/:id',
      handler: createGetRuleHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'PATCH',
      pattern: '/api/rules/:id',
      handler: createUpdateRuleHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/rules/:id',
      handler: createDeleteRuleHandler(services),
      auth: true,
    });

    // hooks（钩子引擎：双作用域 CRUD + 测试触发 + 执行历史）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/hooks',
      handler: createListHooksHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/hooks',
      handler: createCreateHookHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/hooks/history',
      handler: createHookHistoryHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/hooks/:id',
      handler: createGetHookHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'PATCH',
      pattern: '/api/hooks/:id',
      handler: createUpdateHookHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/hooks/:id',
      handler: createDeleteHookHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/hooks/:id/test',
      handler: createTestHookHandler(services),
      auth: true,
    });

    // memory（记忆引擎：宫殿树 / 列表搜索 / CRUD + 手动蒸馏）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/memory/tree',
      handler: createMemoryTreeHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/memory/distill',
      handler: createDistillMemoryHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/memory',
      handler: createListMemoryHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/memory',
      handler: createCreateMemoryHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/memory/:id',
      handler: createGetMemoryHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'PATCH',
      pattern: '/api/memory/:id',
      handler: createUpdateMemoryHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/memory/:id',
      handler: createDeleteMemoryHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/memory',
      handler: createClearMemoryHandler(services),
      auth: true,
    });

    // voice（语音识别：总览 / 模型目录 / 开关 / 默认模型 / 安装 / 卸载）
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/voice/status',
      handler: createVoiceStatusHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'GET',
      pattern: '/api/voice/models',
      handler: createVoiceModelsHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/voice/enable',
      handler: createVoiceEnableHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/voice/default-model',
      handler: createVoiceSetDefaultModelHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/voice/language',
      handler: createVoiceSetLanguageHandler(services),
      auth: true,
    });
    this.router.addRoute({
      method: 'POST',
      pattern: '/api/voice/models/:id/install',
      handler: createVoiceInstallHandler(services, this.ctx.logger),
      auth: true,
    });
    this.router.addRoute({
      method: 'DELETE',
      pattern: '/api/voice/models/:id',
      handler: createVoiceUninstallHandler(services),
      auth: true,
    });
  }

  private async startServer(): Promise<void> {
    const cfg = this.ctx.config.getAppConfig();
    const host = computeBindHost(cfg);

    if (isDevMode() && cfg.remote?.enabled) {
      this.ctx.logger.info('dev mode: remote access enabled — bound to 0.0.0.0 (LAN reachable)', {
        host,
      });
    }

    // 快速路径：直接绑定配置端口（省掉 net.createServer 预探测的额外 socket 生命周期）。
    // 只有 EADDRINUSE 才进入端口保卫流程：甄别占用者身份后决定回收/复用/换端口/失败。
    let port = cfg.server.port;
    let bound = false;
    let firstBindError: unknown = null;
    try {
      this.server = this.createServerInstance(port, host);
      bound = true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // Bun 在 Windows 的端口占用错误文本是「Failed to start server. Is port X in use?」，
      // 不包含 EADDRINUSE；必须统一识别，否则端口保卫流程不会触发（不会回收残留/识别健康实例），
      // 模块只会记一条「server 初始化失败」然后空跑。
      if (!isPortConflictMessage(msg)) {
        this.ctx.logger.error(t('server.startFailed', { host, port, msg }), {
          error: msg,
          host,
          port,
        });
        throw err;
      }
      firstBindError = err;
    }

    if (!bound) {
      try {
        const decision = await resolveStartupPort({
          configuredPort: cfg.server.port,
          host,
          autoPort: cfg.server.autoPort,
          packageRoot: this.ctx.env.packageRoot,
          logger: this.ctx.logger,
          isPortFree,
        });
        port = decision.port;
        if (decision.switched) {
          this.ctx.logger.warn(
            t('server.autoPortUnavailable', { configured: cfg.server.port, actual: port }),
          );
          this.ctx.logger.info('server: WebUI 实际地址', {
            url: `http://${host === '0.0.0.0' ? '127.0.0.1' : host}:${port}`,
            configuredPort: cfg.server.port,
          });
        }
        // 端口刚释放/回收后可能有短暂的套接字状态残留，重试前让出一个事件循环周期。
        await new Promise((resolve) => setTimeout(resolve, 200));
        this.server = this.createServerInstance(port, host);
      } catch (err) {
        if (err instanceof LiveMossPortError) {
          this.ctx.logger.error('server: 已有健康 MOSS 实例占用端口，本次启动终止', {
            pid: err.pid,
            port: err.port,
          });
        } else {
          this.ctx.logger.error('server: 启动端口解析失败', {
            error: err instanceof Error ? err.message : String(err),
            firstBindError:
              firstBindError instanceof Error ? firstBindError.message : String(firstBindError),
          });
        }
        throw err;
      }
    }

    this.actualPort = port;
    this.actualHost = host;
  }

  /**
   * 热重绑：停止当前 HTTP/WS 服务并以相同端口按新 hostname 重新监听。
   * router/wsHandler/assets/mcpExpose 实例全部复用（连接状态、订阅集合、activeRuns
   * 天然保留）；运行中 agent 任务与连接解耦，不受影响。前端断连后自动重连。
   * 端口锁定（禁止 autoPort 漂移——手机端正拿着 URL 访问）；失败时按原 hostname 回滚。
   */
  async rebind(hostname: string): Promise<void> {
    // 并发 rebind 串行化（开关快速连点）
    if (this.rebinding) await this.rebinding;
    this.rebinding = (async (): Promise<void> => {
      if (!this.server) throw new Error('server not started');
      const port = this.actualPort;
      const oldHost = this.actualHost;
      if (oldHost === hostname) return;

      this.ctx.logger.info(t('server.rebinding', { from: oldHost, to: hostname }));
      // stop(true)：立即断开活跃连接（含 WS）；旧连接的资源由 Bun 回收
      await this.server.stop(true);
      this.server = null;

      let lastErr: unknown = null;
      for (let i = 0; i < 10; i++) {
        try {
          this.server = this.createServerInstance(port, hostname);
          this.actualHost = hostname;
          return;
        } catch (err) {
          lastErr = err;
          const msg = err instanceof Error ? err.message : String(err);
          if (!isPortConflictMessage(msg)) break;
          // 端口竞态：短暂等待后重试原端口
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
      }
      // 全部失败：按原 hostname 回滚（服务必须保持可用）
      this.server = this.createServerInstance(port, oldHost);
      this.actualHost = oldHost;
      throw lastErr instanceof Error ? lastErr : new Error(String(lastErr));
    })();
    try {
      await this.rebinding;
    } finally {
      this.rebinding = null;
    }
  }

  /**
   * 创建 Bun.serve 实例（startServer 与 rebind 共用）。
   * fetch 最前为请求门卫（remote 模块注入；null 时零开销直通）——覆盖 HTTP/WS/
   * 静态资源//mcp 端点的一切非本机请求。
   */
  private createServerInstance(port: number, hostname: string): BunServer {
    const router = this.router;
    const wsHandler = this.wsHandler;
    const logger = this.ctx.logger;
    const mcpExpose = this.mcpExpose;

    return Bun.serve<{ connId: string }>({
      port,
      hostname,
      // 顶层（HTTP 请求）：Bun 默认 10s 空闲即断连接，慢接口（provider 拉模型、
      // 备份导出等）会被中途杀掉；60s 对本地 API 安全
      idleTimeout: 60,
      fetch: async (req: Request, srv: BunServer): Promise<Response> => {
        const url = new URL(req.url);
        // 按需激活 deferred 模块：首次访问对应路由前缀时初始化（并发幂等，不阻塞无关请求）
        const deferredName = deferredModuleForPath(url.pathname);
        if (deferredName) {
          const ensure = this.ctx.ensureModule;
          if (ensure) await ensure(deferredName);
        }
        // WebSocket 升级
        if (
          req.headers.get('upgrade') === 'websocket' &&
          (url.pathname === '/ws' || url.pathname === '/ws/')
        ) {
          // 请求门卫：远程访问开启时校验 cookie（未认证拒绝握手）
          const guard = this.guard;
          if (guard) {
            const gctx = buildGuardContext(req, srv);
            if (!guard.checkWS(gctx)) {
              return new Response('{"error":"unauthorized"}', {
                status: 401,
                headers: { 'content-type': 'application/json' },
              });
            }
          }
          const connId = crypto.randomUUID();
          const success = srv.upgrade(req, {
            data: { connId },
          });
          if (success) return new Response(null, { status: 101 });
          return new Response('Upgrade failed', { status: 400 });
        }
        // 请求门卫：远程访问开启时拦截非本机请求（HTTP + 静态资源 + /mcp 全覆盖）
        const guard = this.guard;
        if (guard) {
          const gctx = buildGuardContext(req, srv);
          const verdict = guard.precheck(gctx);
          if (verdict.action === 'respond') {
            return new Response(verdict.response.body, {
              status: verdict.response.status,
              headers: verdict.response.headers,
            });
          }
          if (verdict.action === 'login') {
            // 登录表单提交：读 body 后交由门卫处理（校验密码、种 cookie）
            const body = await req.text();
            const resp = guard.handleLogin(gctx, body);
            return new Response(resp.body, { status: resp.status, headers: resp.headers });
          }
          if (verdict.action === 'pass-authenticated') {
            // 远程会话已认证：注入 Authorization（API 鉴权层认可远程 cookie，"两者结合"）
            const extra: Record<string, string> = { authorization: verdict.authorization };
            const mcpResp = await mcpExpose.handleRequest(req);
            if (mcpResp) return mcpResp;
            return handleHttp(req, router, logger, extra);
          }
        }
        // MCP 对外暴露端点（/mcp）：在 router 之前拦截，绕过 body 限制与 SPA fallback
        const mcpResp = await mcpExpose.handleRequest(req);
        if (mcpResp) return mcpResp;
        // 普通 HTTP 请求
        return handleHttp(req, router, logger);
      },
      websocket: {
        // 空闲超时（秒）。三层防御的第二层（前端心跳 Worker 15s 为第一层，页面可见性回补
        // 为第三层）：Chrome 后台标签页会把主线程 timer 节流到 1 分钟一次，即使某次心跳
        // 间隔被拉到 60s 也必须远小于本值，空闲挂后台才不会断连。
        // 注意：必须放在 websocket 块内，顶层放置会被 Bun 静默忽略
        idleTimeout: 300,
        // 背压保护：慢客户端/弱网时避免后端 socket 缓冲无限增长（默认 1MB）。
        // closeOnBackpressureLimit=false：由 WsHandler 根据 send 返回值累计丢帧并主动断开，
        // 这样正常的高频流式仍能工作，只有持续消费不过来才断开。
        backpressureLimit: 1_048_576,
        closeOnBackpressureLimit: false,
        // 禁用 Bun 自动协议层 ping：与 idleTimeout 协同存在 bug
        // （oven-sh/bun#26554：ping 超时导致非优雅关闭 → 代理层 ECONNRESET）。
        // 探活由前端应用层心跳（15s ping / 30s timeout）全权负责
        sendPings: false,
        open(ws: BunWebSocket) {
          const id = ws.data?.connId ?? crypto.randomUUID();
          const conn: WSConnection = {
            id,
            send: (msg: unknown) => {
              try {
                return ws.send(typeof msg === 'string' ? msg : JSON.stringify(msg));
              } catch {
                // 连接已关闭，忽略
                return 0;
              }
            },
            close: () => {
              try {
                ws.close();
              } catch {
                // 静默
              }
            },
          };
          ws.__conn = conn;
          ws.__id = id;
          wsHandler.registerConnection(conn);
        },
        message(ws: BunWebSocket, message: string | Buffer) {
          const id = ws.__id ?? ws.data?.connId;
          if (!id) return;
          // 原样传递：string = JSON 指令；Buffer = 语音二进制音频帧（PCM int16）
          wsHandler.handleMessage(id, message).catch((err) => {
            logger.error(t('server.wsMessageFailed'), {
              error: err instanceof Error ? err.message : String(err),
            });
          });
        },
        close(ws: BunWebSocket) {
          const id = ws.__id ?? ws.data?.connId;
          if (id) wsHandler.unregisterConnection(id);
        },
      },
    });
  }
}

/** 路由前缀 → 需按需激活的 deferred 模块（首次访问触发 ensureModule） */
const DEFERRED_PATH_PREFIXES: ReadonlyArray<readonly [string, string]> = [
  ['/api/remote', 'remote'],
  ['/api/im', 'im'],
  ['/api/browser', 'browser'],
  ['/api/computer', 'computer'],
  ['/api/voice', 'voice'],
  ['/api/automations', 'automation'],
  ['/api/automation', 'automation'],
  ['/api/file-history', 'file-history'],
  ['/api/migration', 'migration'],
  ['/api/agents', 'subagent'],
  ['/api/subagents', 'subagent'],
];

function deferredModuleForPath(pathname: string): string | null {
  for (const [prefix, name] of DEFERRED_PATH_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(prefix + '/')) return name;
  }
  return null;
}

/** 计算绑定地址：dev 未开远程回环（仅本机）→ remote.enabled（0.0.0.0）→ bindLocalhostOnly → server.host。 */
export function computeBindHost(cfg: {
  remote?: { enabled?: boolean };
  security: { bindLocalhostOnly: boolean };
  server: { host: string };
}): string {
  // 开发模式：默认强制仅本机（localhost / 127.0.0.1）；但开启远程访问后允许 0.0.0.0，供局域网手机访问
  if (isDevMode() && !cfg.remote?.enabled) return '127.0.0.1';
  if (cfg.remote?.enabled) return '0.0.0.0';
  return cfg.security.bindLocalhostOnly ? '127.0.0.1' : cfg.server.host;
}

/** 构造门卫请求上下文（headers 小写键 + 客户端 IP）。 */
function buildGuardContext(req: Request, srv: BunServer): GuardRequestContext {
  const headers: Record<string, string> = {};
  req.headers.forEach((v, k) => {
    headers[k.toLowerCase()] = v;
  });
  let clientIp = '';
  try {
    const info = srv.requestIP(req);
    clientIp = info?.address ?? '';
  } catch {
    clientIp = '';
  }
  return { method: req.method, url: req.url, headers, clientIp };
}

/**
 * 是否为「端口被占用」类绑定失败。
 * Bun 在 Windows 抛出的文本为「Failed to start server. Is port 7766 in use?」，
 * 必须与 POSIX 的 EADDRINUSE / address already in use 一并识别，否则端口保卫流程不会触发。
 */
function isPortConflictMessage(msg: string): boolean {
  return /EADDRINUSE|address already in use|Failed to start server|Is port .* in use/i.test(msg);
}

async function isPortFree(host: string, port: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const net = require('node:net');
    const tester = net.createServer();
    tester.once('error', () => resolve(false));
    tester.once('listening', () => {
      tester.close(() => resolve(true));
    });
    tester.listen(port, host);
  });
}

async function handleHttp(
  req: Request,
  router: HttpRouter,
  logger: { debug: (m: string, ctx?: Record<string, unknown>) => void },
  extraHeaders?: Record<string, string>,
): Promise<Response> {
  const url = req.url;
  const method = req.method;
  const headers: Record<string, string> = {};
  req.headers.forEach((v, k) => {
    headers[k.toLowerCase()] = v;
  });
  // 门卫注入的额外头（远程会话已认证时的 Authorization；同键覆盖原值）
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers[k.toLowerCase()] = v;
    }
  }
  const body = req.body ? await req.text() : '';

  // 先判级别再构造翻译字符串/对象：debug 关闭时避免每个请求都做 t() 字典遍历与分配
  const debugLogger = logger as {
    debug: (m: string, ctx?: Record<string, unknown>) => void;
    isLevelEnabled?: (level: 'debug') => boolean;
    getLevel?: () => string;
  };
  if (debugLogger.isLevelEnabled?.('debug') ?? debugLogger.getLevel?.() === 'debug') {
    debugLogger.debug(t('server.httpRequest', { method, url }));
  }

  const result = await router.handle(method, url, headers, body);
  const respHeaders: Record<string, string> = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    ...(result.headers ?? {}),
  };

  if (method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: respHeaders });
  }

  let responseBody: BodyInit | null = null;
  if (result.body !== undefined && result.body !== null) {
    if (typeof result.body === 'string') {
      responseBody = result.body;
    } else if (result.body instanceof Uint8Array) {
      responseBody = result.body as BodyInit;
    } else if (typeof Buffer !== 'undefined' && result.body instanceof Buffer) {
      responseBody = new Uint8Array(result.body as Buffer) as BodyInit;
    } else {
      responseBody = JSON.stringify(result.body);
    }
  }
  return new Response(responseBody, { status: result.status, headers: respHeaders });
}

export default (): Module => new ServerModule();
