# MOSS 系统架构

## 一、总体架构

MOSS 是一个基于 **微内核 + 模组化架构** 的 AI Agent 应用，运行在 Bun 运行时上。25 个模组由内核编排：critical 模组静态 import，deferred 模组经 `deferred-bundle` 聚合动态 import；初始化按依赖拓扑波次并行执行（critical 依赖闭包会提升被依赖的 deferred 模组），critical 失败中止启动，端口就绪后初始化 deferred，停机时按登记顺序反向销毁。

```
┌─────────────────────────────────────────────────────────┐
│              WebUI / Electron GUI / TUI                 │
│   React 19 + shadcn/ui + Tailwind 4 + i18next（共用 API）│
│  构建: Vite → dist/webui/（WebUI / ServerUI）            │
└──────────────┬──────────────────────┬───────────────────┘
               │ HTTP REST (/api/*)    │ WebSocket (/ws)
               ▼                      ▼
┌─────────────────────────────────────────────────────────┐
│                   Server 模组 (Bun.serve)                │
│  HTTP 路由 + WS 处理 + 静态资源服务 + /mcp 对外端点        │
│  端口: 7766 (config.json)                                │
└──────────────┬──────────────────────────────────────────┘
               │ ServiceRegistry 依赖注入
               ▼
┌─────────────────────────────────────────────────────────┐
│                     微内核 (Kernel)                       │
│  ConfigService │ EventBus │ ServiceRegistry │ Logger     │
│   静态模块注册表 + 依赖拓扑波次编排（critical / deferred） │
└──────────────┬──────────────────────────────────────────┘
               │ 按依赖拓扑波次加载（critical 静态 / deferred 动态）
               ▼
┌──────────────┬──────────────┬──────────────┬──────────────┬──────────────┐
│   LLM 模组   │ Server 模组  │ Remote 模组  │ Tools 模组   │  MCP 模组    │
│ (多 Provider)│  (HTTP+WS)   │ (远程访问)   │(工具+Skill)  │ (双向 MCP)   │
└──────────────┴──────────────┴──────────────┴──────────────┴──────────────┘
┌──────────────┬──────────────┬──────────────┬──────────────┬──────────────┐
│ Computer模组 │ Browser 模组 │ Update 模组  │ Filesys 模组 │Terminal 模组 │
│  (桌面操作)  │ (浏览器控制) │ (版本检查)   │  (虚拟FS)    │ (持久终端)   │
└──────────────┴──────────────┴──────────────┴──────────────┴──────────────┘
┌──────────────┬──────────────┬──────────────┬──────────────┬──────────────┐
│ Safety 模组  │ Rules 模组   │ Hooks 模组   │ Memory 模组  │Model-archive │
│ (权限决策)   │ (用户规则)   │ (生命周期)   │ (记忆引擎)   │ (模型档案)   │
└──────────────┴──────────────┴──────────────┴──────────────┴──────────────┘
┌──────────────┬──────────────┬──────────────┬──────────────┬──────────────┐
│ Voice 模组   │Context 模组  │Agent-bus 模组│ Agent 模组   │Subagent 模组 │
│ (本地语音)   │(上下文引擎)  │(多智能体总线)│(ReAct 引擎)  │ (子代理委派) │
└──────────────┴──────────────┴──────────────┴──────────────┴──────────────┘
┌──────────────┬──────────────┬──────────────┬──────────────┬──────────────┐
│  IM 模组     │File-history  │ Daemon 模组  │Automation模组│ Migration模组│
│ (IM 连接器)  │ (文件历史)   │ (PID 维护)   │ (定时任务)   │ (迁移备份)   │
└──────────────┴──────────────┴──────────────┴──────────────┴──────────────┘
```

## 二、目录结构

```
MOSS/
├── UI/
│   ├── GUI/                     # GUI 专属 UI 层（自定义顶栏/菜单/窗口桥接，由 WebUI 构建引用）
│   ├── WebUI/                   # 前端（React 19 + shadcn/ui + Tailwind 4）
│   │   ├── compat/              # 浏览器兼容层（polyfills.js + Vite 插件）
│   │   ├── public/              # 静态资源（voice-capture-worklet.js 与第三方解码库）
│   │   ├── scripts/             # 构建辅助脚本（如 copy-music-assets.mjs）
│   │   ├── src/
│   │   │   ├── api/             # HTTP + WS 客户端封装
│   │   │   ├── components/      # UI 组件（pages/layout/overlays/shared/subagent/ui）
│   │   │   ├── contexts/        # Theme + I18n Context
│   │   │   ├── hooks/           # 业务 hooks（useXxx.ts）
│   │   │   ├── i18n/            # 国际化（zh/en）
│   │   │   ├── lib/             # 无 React 依赖工具（统一替代旧 utils/）
│   │   │   ├── render/          # 文件/富媒体渲染器（PDF/Office/图片/音视频/乐谱/3D/CAD 等）
│   │   │   ├── store/           # 全局状态（Zustand + IndexedDB）
│   │   │   ├── styles/          # 全局样式与设计令牌
│   │   │   └── types/           # 前后端共享类型（api.ts 等）
│   │   ├── package.json         # 前端独立依赖
│   │   └── vite.config.ts       # Vite 配置（3000 端口 + /api + /ws 代理）
│   ├── TUI/                     # 终端界面（MOSS 后端纯客户端，复用 Web API 契约）
│   │   ├── scripts/             # 构建/开发/无头自检脚本（build/dev/backend/smoke/pty-smoke/render-regress）
│   │   └── src/                 # api/backends/bootstrap/channel/components/hooks/ink/lib/math/
│   │                            #   native-ts/screens/sessions/store/terminal-utils/trajectory/view
│   └── ServerUI/                # 服务器面板（React 19 + Vite，1Panel 风格，构建到 dist/server-ui）
│       └── src/                 # api/bridge/components/hooks/lib/styles/types
├── electron/
│   ├── main.ts                  # Electron 主进程（GUI/ServerUI/TUI 启动路由、托盘、控制通道、token 注入）
│   ├── preload.ts               # GUI 预加载桥（window.mossGui）
│   └── gui/                     # GUI 窗口/后端管理/配置/路径/控制通道/快捷键/托盘/菜单动作
│       ├── backend.ts           # 后端子进程管理
│       ├── server-ui-window.ts  # ServerUI 窗口（本地协议加载 + preload 服务控制）
│       ├── server-ui-preload.ts # ServerUI 预加载桥（window.mossServerUi）
│       ├── server-ui-protocol.ts / server-ui-path.ts  # moss-server-ui:// 本地协议与路径解析
│       └── tray.ts / ui-mode.ts / window.ts / cli-registration.ts / win32-devtools-*
├── src/
│   ├── main.ts                  # 入口：CLI 解析 + 启动 Kernel
│   ├── cli/                     # CLI 命令实现（start/stop/status/restart/mcp/update/version/browser-policy）
│   ├── core/                    # 微内核
│   │   ├── types.ts             # 服务契约接口与 ServiceNames
│   │   ├── kernel.ts            # Kernel 启动流程（MODULE_FACTORIES + 依赖波次编排）
│   │   ├── config-service.ts    # 配置服务（默认值合并 + 延迟 Zod 校验 + 热重载）
│   │   ├── config-schema.ts     # AppConfig / ApiConfig Zod schema（动态 import）
│   │   ├── service-registry.ts  # 服务注册表
│   │   ├── event-bus.ts         # 事件总线（Filter + Action）
│   │   ├── env.ts               # 环境检测
│   │   ├── ui-environment.ts    # 多形态 UI 能力探测与路由
│   │   ├── app-version.ts       # 应用版本单一来源（APP_VERSION）
│   │   └── logger.ts            # 日志服务
│   ├── modules/                 # 25 个模组（critical 静态 import / deferred 动态 import）
│   │   ├── contracts.ts         # 跨模组服务契约
│   │   ├── deferred-bundle.ts   # 11 个 deferred 模组的聚合动态入口
│   │   ├── llm/                 # LLM 路由 + Provider 实现
│   │   ├── server/              # HTTP + WS 服务
│   │   ├── remote/              # 远程访问（局域网 / cloudflared 隧道 / 请求门卫）
│   │   ├── tools/               # 内置工具 + Skill/Command/工作台注册表（21 个内置工具）
│   │   ├── mcp/                 # MCP 客户端管理 + MCP 市场 + 对外 MCP Server
│   │   ├── computer/            # cua-driver 桌面操作
│   │   ├── browser/             # 浏览器扩展桥接 / 内置 Chrome / CDP
│   │   ├── update/              # 版本检查（多 npm registry 镜像测速）
│   │   ├── filesys/             # 虚拟文件系统（roots/缓存/变更事件）
│   │   ├── terminal/            # 持久终端 PTY
│   │   ├── safety/              # 统一权限决策 + 自动审查
│   │   ├── rules/               # 用户规则引擎
│   │   ├── hooks/               # 生命周期钩子引擎
│   │   ├── memory/              # 记忆引擎
│   │   ├── model-archive/       # 模型档案 / 自动选模
│   │   ├── voice/               # 本地语音识别（sherpa-onnx）
│   │   ├── context/             # 上下文引擎（压缩/自愈/图像优化/位置/遥测）
│   │   ├── agent-bus/           # 多智能体总线（成员树 / 收件箱 / 频道 / JSONL 审计）
│   │   ├── agent/               # Agent 引擎（ReAct 循环 / 侧边对话 / 任务管理）
│   │   ├── subagent/            # Agent 注册表 + 一次性子代理运行（sync/async）
│   │   ├── im/                  # IM 连接器（微信 iLink / QQ 官方机器人）
│   │   ├── file-history/        # 文件历史（追踪/快照/回滚）
│   │   ├── daemon/              # PID 文件维护 + 优雅退出
│   │   ├── automation/          # 自动化任务（cron/once 调度）
│   │   └── migration/           # 外部 Agent 会话导入 / MOSS 备份恢复
│   ├── types/                   # 全局类型声明
│   └── utils/                   # 通用工具
├── browser-extension/           # Chrome 扩展（MOSS Browser Bridge，Manifest V3）
├── agent/prompt/                # Agent 系统提示词（.md，播种到 ~/.moss/agent/prompt/）
├── agent/documents/             # 能力最佳实践文档库（播种到 ~/.moss/agent/documents/）
├── agent/workspace/             # 23 个工作台模板（播种到 ~/.moss/agent/workspace/）
├── skills/                      # Skill 定义（.md，YAML front-matter，播种到 ~/.moss/skills/）
├── mcps/                        # MCP 资源占位目录（运行期配置写入 ~/.moss/mcps/）
├── config/                      # 配置模板
│   ├── config.json              # AppConfig 模板
│   └── api.json                 # ApiConfig 模板
├── docs/                        # 架构、API、代码规范与 OpenAPI 契约
├── scripts/
│   ├── build.mjs                # 构建（Bun 后端 + Vite 前端 + TUI + Electron + 打包）
│   ├── build-gui.mjs            # GUI 资源组装（app + 后端包根 + Bun 运行时）
│   ├── build-electron.mjs       # esbuild 打包 Electron 主进程/preload
│   ├── build-server-ui.mjs      # 构建 UI/ServerUI（Vite + tsc）
│   ├── build-gui-icons.mjs      # 由 MOSS.png 生成应用/托盘图标
│   ├── dev.mjs                  # 开发（并行启动后端 + WebUI 前端）
│   ├── dev-gui.mjs              # GUI / ServerUI 开发入口
│   ├── generate-openapi.mjs     # 由 API 文档与源码生成 OpenAPI 3.1
│   ├── check-style.mjs          # 统一风格硬约束检查
│   ├── install-ui.mjs           # 安装 WebUI + TUI + ServerUI 依赖
│   └── transparent-workspace-icons.mjs
├── bin/moss.js                  # 公开 CLI 分发器（moss / moss tui / moss gui / moss webui）
├── package.json                 # 根 package.json（后端依赖与统一脚本）
└── tsconfig.json                # TypeScript 配置（exclude: UI）
```

### 2.1 架构分级（文件夹 = 层级）

本项目以文件夹表达架构层级，而不是只靠文档描述：

| 层级 | 路径约定 | 允许内容 | 禁止 |
|---|---|---|---|
| **L0 内核** | `src/core/` | 配置、事件总线、服务注册、日志、类型、启动编排 | 任何业务能力、工具实现、Agent 循环 |
| **L1 模组** | `src/modules/<module>/` | 一个可拆装模组；`index.ts` 只做服务注册与装配 | 跨模组直接 import 实现文件（应走 `contracts.ts` / `core/types.ts`） |
| **L2 子域** | `<module>/<subdomain>/` | 模组内部按职责拆子目录（如 `tools/run_code/runtime`、`context/compiler`、`tools/read/handlers`） | 子域之间循环依赖 |
| **L3 文件** | `index.ts` / `types.ts` / `registry.ts` / `runner.ts` / `tool.json` / `*.test.ts` | 单一实现单元，测试与实现同目录 | 一个文件混合多个子域 |
| **前端** | `UI/WebUI/src/{api,components,contexts,hooks,i18n,lib,render,store,styles,types}` | `components/{pages,layout,shared,subagent,ui}` 按角色分层；TUI/ServerUI/GUI 遵循同套命名与分层约定 | 页面直接实现网络/状态底层；使用路径别名或非约定命名 |
| **提示词/资源** | `agent/prompt/<domain>/`、`agent/documents/`、`skills/`、`mcps/`、`config/`、`browser-extension/` | 内容与代码分离，可被用户覆盖/播种 | 在代码里硬编码大段提示词 |

**审计结论（2026-12）**：整体符合文件夹分级；仍有 3 项技术债：

1. `src/modules/agent/engine.ts` 约 200KB，混合 ReAct 循环 / 工具执行 / MCP 桥接 / 历史管理（L2 未拆）。
2. `UI/WebUI/src/components/pages/MainTaskPanel.tsx` 约 162KB、`SettingsPage.tsx` 约 163KB、`ProviderSettings.tsx` 约 102KB（`TaskPage.tsx` 已薄化为 0.8KB 入口），多个子域仍集中在单文件。
3. 跨模组实现 import 仍较多（约 215 处，含类型与共享 helper，如 `agent` → `tools/run_code/sdk`、`server` → `subagent/types`），未完全收敛到 contracts。

新增代码必须遵守上表；上述存量债务在后续迭代分批拆分。

## 三、微内核架构

### 3.1 核心服务

内核提供 4 个核心服务，所有模组通过 `ModuleContext` 注入：

| 服务 | 接口 | 职责 |
|---|---|---|
| `ConfigService` | `src/core/config-service.ts` | 加载/校验/更新 `config.json` + `api.json`，Zod 校验，文件 watcher 热重载 |
| `EventBus` | `src/core/event-bus.ts` | Filter 模式（链式修改数据）+ Action 模式（并行副作用）|
| `ServiceRegistry` | `src/core/service-registry.ts` | 服务注册/解析，按 scope 隔离注销 |
| `Logger` | `src/core/logger.ts` | 分级日志（debug/info/warn/error/fatal），子日志器，文件轮转与保留策略 |

### 3.2 模组系统

模组由内核静态编排（`src/core/kernel.ts` 的 `MODULE_FACTORIES`），无清单文件：

| 类型 | 目录 | 上下文 | 权限 |
|---|---|---|---|
| **模组 (Module)** | `src/modules/*/` | `ModuleContext`（完整能力）| 可注册服务（scope 隔离，销毁时自动注销）|

**25 个模组（按 `MODULE_FACTORIES` 顺序）**：

| # | 模组 | 阶段 | 依赖（`deps`） |
|---|---|---|---|
| 1 | `llm` | critical | — |
| 2 | `server` | critical | — |
| 3 | `remote` | deferred | `server` |
| 4 | `tools` | critical | — |
| 5 | `mcp` | critical | — |
| 6 | `computer` | deferred | — |
| 7 | `browser` | deferred | `computer` |
| 8 | `update` | deferred | — |
| 9 | `filesys` | critical | — |
| 10 | `terminal` | critical | `filesys` |
| 11 | `safety` | critical | — |
| 12 | `rules` | critical | — |
| 13 | `hooks` | critical | — |
| 14 | `memory` | critical | — |
| 15 | `model-archive` | critical | `llm`、`tools` |
| 16 | `voice` | deferred | — |
| 17 | `context` | critical | `llm` |
| 18 | `agent-bus` | critical | — |
| 19 | `agent` | critical | `tools`、`filesys`、`safety`、`rules`、`hooks`、`memory`、`context`、`agent-bus`、`model-archive` |
| 20 | `subagent` | deferred | `agent`、`tools`、`agent-bus` |
| 21 | `im` | deferred | `server` |
| 22 | `file-history` | deferred | `tools`、`filesys` |
| 23 | `daemon` | deferred | `server` |
| 24 | `automation` | deferred | `agent`、`server` |
| 25 | `migration` | deferred | `agent`、`server` |

**加载流程**（`src/core/kernel.ts`）：

1. **实例化**：critical 模组静态 import，在启动阶段同步实例化；deferred 模组不进入启动静态闭包，由 `src/modules/deferred-bundle.ts` 聚合为单个动态 import chunk，启动期与 critical 初始化并发预加载。
2. **依赖闭包提升**：从 critical 模组出发展开依赖闭包；若 critical 模组依赖某个 deferred 模组，则将该依赖自动提升为 critical，保证 `kernel.start()` 返回时核心链路服务已注册。
3. **critical 波次初始化**：按依赖关系计算就绪集合，同一波次内互不依赖的模组并行 `initialize()`；单模块超时 30s；失败模块状态置为 `error` 并结算，但其依赖方仍继续（各模块通过 `tryResolve` 降级）。任一 critical 模组失败时，内核记录错误并中止启动（抛错，调用方 `kernel.stop()` 会销毁已激活模组释放端口）。
4. **ready 与 deferred 放行**：注册 `kernel.modules`、`kernel.logger` 服务，广播 `kernel:ready`，critical 模块延迟 300ms 启动后台 `warmup`；随后放行 deferred gate，deferred 模组按同一拓扑波次机制初始化（失败仅记日志并登记 `error`），完成后执行各自 `warmup`。
5. **模块状态**：`loaded` / `initializing` / `active` / `destroying` / `shutdown` / `error`，供 `/api/health` 展示。
6. **销毁**：`stop()` 广播 `kernel:shutdown`，按登记顺序反向遍历 active 模组执行 `destroy()`（单模块超时 10s），随后 `services.unregisterScope(name)` + `eventBus.offAll(name)` 回收服务与订阅，最后刷新日志。
7. **按需跳过**：`KernelStartOptions.disabledModules` 供轻量入口跳过模组。stdio MCP 入口（`bun dist/main.js mcp` / `bun src/main.ts mcp`）跳过 `server / remote / daemon / update / browser`，避免与常驻实例抢端口，并通过环境变量 `MOSS_STDIO_MCP=1` 让 `automation` 跳过调度器。

新增模组：在 `src/modules/` 下创建目录实现 `Module` 接口，在 `kernel.ts` 的 `MODULE_FACTORIES` 中声明 `deps` 与 `phase`；若为 `deferred`，还需在 `src/modules/deferred-bundle.ts` 中导出对应工厂。

### 3.3 标准服务名

由各模组注册到 `ServiceRegistry`，定义在 `src/core/types.ts` `ServiceNames`：

| 服务名 | 注册者 | 接口契约 |
|---|---|---|
| `llm.router` | LLM 模组 | `LLMRouter`（complete/stream/listProviders/resolveProviderForModel）|
| `server.instance` | Server 模组 | `ServerInstance`（addRoute/broadcastWS/sendToSession/onWSMessage/rebind）|
| `remote.service` | Remote 模组 | `RemoteService`（状态快照/开关/局域网/隧道/密码）|
| `tool.registry` | Tools 模组 | `ToolRegistry`（register/get/list/listSchemas/execute）|
| `skill.registry` | Tools 模组 | `SkillRegistry`（register/list/get/reloadBySourceFile）|
| `workspace.registry` | Tools 模组 | `WorkspaceRegistry`（工作台定义扫描 / prompt / docsRoot / skillNames / mcpNames / 安装状态）|
| `command.registry` | Tools 模组 | `CommandRegistry`（自定义斜杠命令注册表）|
| `mcp.manager` | MCP 模组 | `MCPManager`（listServers/listTools/callTool/connect/disconnect）|
| `mcp.market` | MCP 模组 | `McpMarketService`（市场搜索 / 详情 / 安装托管）|
| `mcp.task.registry` | MCP 模组 | 对外派发任务注册表（进度/轨迹/结果状态）|
| `computer.service` | Computer 模组 | `ComputerService`（连接/调用/截图/活动/暂停/安装）|
| `browser.service` | Browser 模组 | `BrowserService`（扩展桥接/内置 Chrome/AI 标签页/CDP 页面操作）|
| `file.sys` | Filesys 模组 | `FilesysService`（统一文件 IO / 读缓存 / roots / 变更事件）|
| `terminal.service` | Terminal 模组 | `TerminalService`（PTY 会话/输入/输出快照/状态）|
| `safety.service` | Safety 模组 | `SafetyService`（统一权限决策 + 会话规则 + 自动审查 + 规则建议）|
| `rules.engine` | Rules 模组 | `RulesEngine`（用户规则存储/加载/条件注入）|
| `hooks.engine` | Hooks 模组 | `HooksEngine`（生命周期事件钩子执行）|
| `memory.engine` | Memory 模组 | `MemoryEngine`（记忆宫殿存储/检索/蒸馏）|
| `model.archive` | model-archive 模组 | `ModelArchiveService`（模型建档 / 自动选模 / 档案读写）|
| `voice.service` | Voice 模组 | `VoiceService`（状态/本地模型安装/识别会话）|
| `context.engine` | Context 模组 | `ContextEngine`（拼接/压缩/自愈/预算/治理/遥测）|
| `agent.engine` | Agent 模组 | `AgentEngine`（run/resolveAsk/resolveConfirm）|
| `agent.bus` | agent-bus 模组 | `AgentBus`（register/update/send/drainInbox/snapshot）|
| `agent.registry` | subagent 模组 | `AgentRegistry`（list/get/create/update/delete/setDefault）|
| `subagent.runner` | subagent 模组 | `SubagentRunner`（sync/async 一次性子代理运行）|
| `im.service` | IM 模组 | `IMService`（机器人状态快照 / 渠道描述符）|
| `file.history` | File-history 模组 | `FileHistoryService`（Track Edit + Snapshot + undo/restore）|
| `automation.service` | Automation 模组 | `AutomationService`（list/create/update/delete/trigger/pause/resume/history）|
| `migration.service` | Migration 模组 | `MigrationService`（外部会话导入 / MOSS 备份导出与恢复）|
| `kernel.config` | Kernel | `ConfigService`（运行时读取 config.json / api.json）|
| `kernel.logger` | Kernel | `LogService`（文件枚举/查询过滤/清理/级别调整）|
| `kernel.modules` | Kernel | `{ getList(): Array<{ name, state }> }`（模块状态，供 health 路由）|

## 四、前后端交互

### 4.1 通信通道

| 通道 | 用途 | 协议 |
|---|---|---|
| **HTTP REST** | 配置、Provider、模型档案、会话、侧边对话、任务、Agent 注册表、子代理、MCP 与市场、Skills/Commands/工作台、自动化、文件系统、终端、浏览器/桌面、日志/系统监控/用量、上下文、规则/钩子/记忆/安全、语音、远程访问、迁移、UI 能力、IM | `/api/*`，JSON（**214 条**：server 190 + remote 10 + im 14） |
| **WebSocket** | 流式任务（assistant-text/thinking/tool-call 实时推送）、ask/confirm 回复、todo/上下文更新、任务元信息、终端、语音、自动化、AI 诊断、模型档案、用量/配置/资源变更推送 | `/ws`，JSON 帧（24 种入站 + 语音二进制帧） |
| **MCP over HTTP** | 对外暴露 MOSS 工具（`mcpServer.enabled` 时） | `/mcp` |
| **MCP over stdio** | 后端 stdio MCP 入口，供 Claude Desktop / Cursor 等外部客户端调用 | stdio（`bun dist/main.js mcp` 或 `bun src/main.ts mcp`） |

所有前后端能力统一走标准 Web API：HTTP REST（`/api/*`）+ WebSocket（`/ws`）。浏览器 WebUI、Electron GUI 与 TUI 共用同一套契约。详见 [web-api.md](./web-api.md)。

### 4.2 鉴权

- 配置项：`config.security.authToken`（空字符串表示无需鉴权）
- 客户端：HTTP 头 `Authorization: Bearer <token>`，WS 同源信任不强制
- 服务端：`HttpRouter.checkAuth()` 校验，空 token 放行所有请求
- 前端：`localStorage['moss-token']` 存储，`api/http.ts` 自动注入
- 远程访问开启时：`RemoteGuard` 在 HTTP/WS/静态资源/`/mcp` 前统一拦截非本机请求，局域网与公网密码各自独立 cookie

### 4.3 静态资源服务

`src/modules/server/static-assets.ts`：
- 根目录：`<packageRoot>/dist/webui/`
- ServerUI：`/server-ui/` 映射 `<packageRoot>/dist/server-ui/`（全部 `no-cache`，不进入内存缓存）；Electron 的 ServerUI 窗口通过本地协议 `moss-server-ui://` 读取同一构建目录，不依赖后端 HTTP 即可打开面板
- SPA fallback：非 `/api/` 非 `/ws` 的未匹配路径返回 `index.html`
- MIME 映射：`.html/.js/.mjs/.css/.json/.png/.jpg/.jpeg/.gif/.svg/.ico/.webp/.woff/.woff2/.ttf/.map/.txt/.webmanifest` 等
- 缓存：`.html`、`sw.js`、`registerSW.js`、`manifest.webmanifest`、`voice-capture-worklet.js`、`spessasynth_processor.min.js` 为 `no-cache` 且不进入内存缓存；其余带 hash 的静态资源响应 `public, max-age=86400` 并进入内存缓存

### 4.4 开发模式

| 模式 | 前端 | 后端 | 通信 |
|---|---|---|---|
| **开发** | `cd UI/WebUI && npx vite`（3000 端口）| `bun run --watch src/main.ts start --foreground`（7766 端口）| Vite 代理 `/api` + `/ws` → 7766 |
| **生产** | `dist/webui/` 静态文件 | `dist/main.js`（分包产物 + chunks） | 同源直连 7766 |

## 五、配置系统

### 5.1 AppConfig（`~/.moss/config/config.json`）

```json
{
  "version": 1,
  "server": { "host": "127.0.0.1", "port": 7766, "autoPort": true, "locale": "zh" },
  "daemon": { "enabled": true },
  "ui": {},
  "general": {
    "autoTitle": { "enabled": true, "model": "", "reasoningEffort": "off" },
    "thinkingTranslation": { "enabled": false, "main": true, "subagent": true, "model": "", "reasoningEffort": "off" },
    "modelSelector": { "model": "", "reasoningEffort": "off" }
  },
  "power": { "preventSleep": false },
  "logs": { "level": "info", "retentionDays": 14, "maxFileMb": 10 },
  "update": { "autoCheck": true, "channel": "stable", "checkIntervalHours": 24 },
  "agent": {
    "defaultModel": "deepseek-chat",
    "maxTokens": 8192,
    "maxTurns": 0,
    "workingDirectory": "",
    "llmStreamIdleTimeoutMs": 900000,
    "maxParallelTools": 4,
    "maxConcurrentSubagents": 4,
    "maxSubagentDepth": 2,
    "cacheWarmup": { "enabled": true, "timeoutMs": 8000, "warmedTtlMs": 1800000, "settleMs": 300 },
    "ptc": {
      "enabled": true,
      "uiEnabled": true,
      "allowCdn": true,
      "timeoutMs": 120000,
      "maxCodeChars": 20000,
      "maxParallelSubCalls": 10,
      "fullAccess": false,
      "maxNestedDepth": 2,
      "maxConcurrentPrograms": 4
    }
  },
  "security": { "authToken": "", "bindLocalhostOnly": true },
  "remote": { "enabled": false, "lanEnabled": true, "lanPasswordEnabled": true, "lanIpOverride": "" },
  "filesys": { "roots": [], "cacheMaxBytes": 67108864, "cacheMaxEntries": 2048, "cacheMaxFileBytes": 4194304 },
  "safety": {
    "defaultMode": "ask",
    "confirmTimeoutMinutes": 5,
    "blockDangerousCommands": true,
    "cautionPolicy": "ask",
    "rules": { "allow": [], "deny": [], "ask": [] },
    "protectedPaths": ["~/.ssh", "~/.gnupg", "~/.aws"],
    "review": { "enabled": true, "model": "", "reasoningEffort": "off", "sensitivity": "medium", "timeoutMs": 30000, "onReviewFailure": "ask", "cacheTtlMs": 60000, "maxIntentChars": 4000 }
  },
  "voice": { "enabled": false, "localModel": "", "language": "auto" },
  "appearance": { "accentColor": "#2563EB" },
  "tools": {
    "read": { "enabled": true },
    "write": { "enabled": true, "requireConfirmation": true },
    "edit": { "enabled": true, "requireConfirmation": false },
    "terminal": { "enabled": true, "timeout": 30000, "requireConfirmation": true },
    "skill": { "enabled": true },
    "mcp": { "enabled": true }
  },
  "mcpServers": {}
}
```

说明：

- `agent.maxTurns: 0` 表示不限制轮数；`agent.maxConcurrentRuns` 缺省按内存自适应（<2GB 为 2，否则 4）；`agent.cacheWarmup` 为同前缀首请求缓存预热屏障；`agent.ptc` 控制 `run_code`（PTC）开关、超时、并行子调用、嵌套深度与并发程序上限。
- `general` 控制自动生成标题、思维链翻译与自动选模；`ui.default` 持久化默认启动 UI；`power.preventSleep` 阻止系统睡眠；`appearance.accentColor` 同步主题色给桌面操作模块。
- `logs` 段控制日志级别/保留天数/单文件大小（旧版 `daemon.logLevel` 加载时自动迁移到 `logs.level`）。
- `tools` 段 schema 由 `src/modules/tools/manifest.ts` 扫描各工具目录的 `tool.json` 自动生成，新增工具无需手工改 `config-service.ts`。
- 其余可选段：`mcp`（客户端调用超时 / sampling）、`mcpServer`（对外 MCP Server）、`skills` / `commands`（启停）、`fileHistory`、`context`（压缩/自愈/遥测/图像优化/位置等）、`voice`（仅本地模型与语言，无在线服务商字段），内层字段均有默认值，旧配置缺段自动补全。

### 5.2 ApiConfig（`~/.moss/config/api.json`）

```json
{
  "version": 2,
  "providers": [
    {
      "id": "provider_0001",
      "name": "DeepSeek",
      "format": "openai-chat",
      "endpoint": "https://api.deepseek.com",
      "apiKey": "",
      "models": [
        { "id": "model_0001", "name": "DeepSeek Chat", "model": "deepseek-chat", "thinking": { "enabled": false } },
        { "id": "model_0002", "name": "DeepSeek Reasoner", "model": "deepseek-reasoner", "thinking": { "enabled": true, "effort": "high" } }
      ]
    },
    {
      "id": "provider_0002",
      "name": "Anthropic",
      "format": "anthropic",
      "endpoint": "https://api.anthropic.com/v1",
      "apiKey": "",
      "models": [
        { "id": "model_0003", "name": "Claude Sonnet 4.5", "model": "claude-sonnet-4-5", "thinking": { "enabled": true, "effort": "high", "budgetTokens": 4096 } }
      ]
    }
    // openai-responses, gemini, qwen, glm, kimi...
  ]
}
```

`providers` 为数组，每个 Provider 含内部唯一 `id`、显示名 `name`、接口格式与模型列表，并支持可选的 `balanceUrl` / `modelsUrl` / `icon` / `services`（如文件存储）；`models` 为对象数组（`id`/`name`/`model`/模型级 `thinking`），并支持 `inputTokens` / `outputTokens` / `contextWindow` / `temperature` / `topP` / `topK` / `thinkingLevels` 等可选字段。旧版 version 1 扁平结构（含 `defaultProvider`）加载时自动迁移；旧版 `search` / `voice` provider 条目会在加载时过滤清理。

### 5.3 支持的 Provider 格式

| format | endpoint 示例 | thinking 支持 |
|---|---|---|
| `openai-chat` | `https://api.openai.com/v1` | 是（`reasoning_effort`；DeepSeek 使用 `thinking.type` 并回传 `reasoning_content`）|
| `openai-responses` | `https://api.openai.com/v1` | 是（effort）|
| `anthropic` | `https://api.anthropic.com/v1` | 是（adaptive + effort / budgetTokens）|
| `gemini` | `https://generativelanguage.googleapis.com/v1beta` | 是（thinkingBudget / thinkingLevel）|

### 5.4 配置热重载

`ConfigService` 延迟启动 `fs.watch` 监听 `config.json` + `api.json`：
- 文件变更 → 300ms 防抖 → 重新读取 + 默认值合并 + Zod 校验 → 广播 `config:changed` 事件
- 通知所有 `onChange` 订阅者（前端可通过 WS `config.changed` 推送或重新拉取）；写入采用临时文件 + rename 原子写，避免半写损坏配置

## 六、Agent 引擎工作流

```
用户消息（task.stream / task.guide）
   │
   ▼
AgentEngine.run({ sessionId, userMessage, cwd, onEvent })
   │
   ├── 1. context 引擎构建系统提示词与请求视图（env / 位置 / rules 注入 / memory 召回 / 工作台提示词；
   │      降级 fallback：静态提示 + 纯函数视图构建）
   ├── 2. 获取/创建 session（SessionStore，防抖批量刷盘）；侧边对话注入父会话临时上下文
   ├── 3. 添加 user message
   ├── 4. 收集工具（ToolRegistry + MCP tools，前缀 mcp__server__tool；按工作台限制白名单）
   ├── 5. 模型选择（会话级自动/手动选模；自动模式经模型档案选择模型与推理挡位）
   │
   └── ReAct 循环（maxTurns=0 表示不限轮）:
       ├── 6. context 引擎流水线（env 保障 → 压缩决策 → 缓存对齐视图）+ 缓存预热屏障
       ├── 7. 转 UnifiedMessage，调 llm.stream(req, provider)
       │   └── 流式 delta:
       │       ├── text → onEvent('assistant-text')
       │       ├── thinking → onEvent('assistant-thinking')
       │       ├── tool_call → 累积 id/name/args（tool-call-delta）
       │       ├── finish → 记录 finishReason
       │       └── error → onEvent('error')
       ├── 8. 记录 assistant message（含 toolCalls）
       ├── 9. 无 tool_calls → 结束循环
       ├── 10. 有 tool_calls → 按安全策略执行:
       │   ├── onEvent('tool-call-start')
       │   ├── 参数自愈（context 引擎：JSON 修复/工具名纠正/schema 修正）
       │   ├── safety 统一权限决策（ask / auto / skip；auto 可触发第二模型自动审查
       │   │   review-start/review-end；敏感工具逐次确认）
       │   ├── 只读安全工具（parallelSafe）连续段并行执行（上限 maxParallelTools，缺省 4；
       │   │   多个 ask / subagent 调用支持特殊并行）
       │   ├── 内置工具: ToolRegistry.execute(ctx)
       │   │   ├── ctx.askUser() → onEvent('ask') → 等待前端回复
       │   │   ├── 确认请求 → onEvent('confirm-required') → 等待前端回复
       │   │   └── run_code（PTC）→ 独立 Bun 子进程编排工具 / 渲染智能界面
       │   ├── MCP 工具: mcpManager.callTool(server, tool, args)
       │   ├── onEvent('tool-call-end')；file-history 记录编辑 / undo 快照
       │   └── 记录 tool message 到 session
       └── 11. 继续下一轮
   │
   ▼
onEvent('done', finishReason)
返回 { sessionId, finishReason, finalText, history }
```

- `task.guide`：任务运行中追加引导消息；`task.abort`：中断当前 run。
- `ask` / `confirm-required` 按 `sessionId + toolCallId` 唯一键管理，避免并发任务串答。
- 生命周期钩子（SessionStart / UserPromptSubmit / PreToolUse / PostToolUse / Stop / SessionEnd）经 hooks 引擎 fail-open 执行。
- 侧边对话（`POST /api/side-chats` 等）映射到隐藏 `sidechat` 分组下的任务/会话，以父会话上下文作为 ephemeral messages 注入，不写入主会话历史。
- 自动审查（`safety.review`）：`auto` 模式下可调用独立审查模型评估风险，结果通过 `review-start` / `review-end` 事件推送，失败策略由 `onReviewFailure`（ask / deny）决定。

### 6.1 多智能体（Subagent + AgentBus）

```
主代理 run ──agent(mode=sync)──▶ SubagentRunner.run ──▶ AgentEngine.run(agentId=模板)
     │                                  │
     │                                  └─ systemPrompt 叠加 / tools 白名单 / model / maxTurns
     │
     ├──agent(mode=async)──▶ SubagentRunner.start ──▶ 后台 AgentEngine.run
     │        │                        │
     │        │                        └─ 完成后 bus.send(to=parent, kind=result)
     │        └─ 立即返回 agentId/sessionId（主代理继续工作）
     │
     ├──agent_status(action=list|get|cancel) ──▶ AgentBus（成员树 / 收件箱 / 取消）
     └──agent_message(to=all|parent|agentId|sessionId) ──▶ AgentBus.send
                                                          │
                    run 开始 / 每轮工具后 ◀── drainInbox ──┘
                    （注入 role=user + name=agent-message 的 [智能体消息]）
```

- 内置模板 `explorer / planner / coder / reviewer` 默认 `maxTurns = 200`；子代理最大嵌套层级由 `agent.maxSubagentDepth` 控制（缺省 2）。
- 成员树：主代理 `main`，子代理 `a1/a2/...`；`rootSessionId` 为主任务 id。
- 收件箱：消息只投递给运行中的成员；`kind=result` 允许投递给已结束的父代理，等下一次 run 注入。
- 审计：`~/.moss/agent-bus/<rootSessionId>.jsonl`；事件经 `agent-bus:event` → WS `agent-bus.event`。
- UI：任务页右侧「智能体」标签展示成员树 + 通信记录（全部/频道/私信）。

## 七、远程访问与安全

### 7.1 绑定地址

`computeBindHost()`（`src/modules/server/index.ts`）按优先级决定监听地址：

1. 开发模式且未开启远程 → 强制 `127.0.0.1`
2. `remote.enabled = true` → `0.0.0.0`（局域网可达）
3. `security.bindLocalhostOnly = true` → `127.0.0.1`
4. 否则使用 `server.host`

`remote.enabled` 变更时 server 以同端口热重绑（`rebind`），失败回滚原 hostname。

### 7.2 鉴权分层

| 层 | 机制 |
|---|---|
| API | `security.authToken` → `Authorization: Bearer <token>`（空值放行） |
| 局域网 | `remote.lanPasswordEnabled` 时要求 8 位数字密码，cookie 按 `lan` scope |
| 公网隧道 | cloudflared quick tunnel + 独立 8 位数字密码，cookie 按 `public` scope |
| 请求门卫 | `RemoteGuard` 覆盖 HTTP / WS / 静态资源 / `/mcp`，本机请求零开销直通 |

密码与隧道状态持久化在 `~/.moss/remote/`；MOSS 重启后按持久化标记自动恢复隧道。远程管理接口为 `/api/remote/*`（status / enable / disable / lan / lan/password / lan-ip / tunnel/start / tunnel/stop / tunnel/password / passwords）。

### 7.3 安全与权限决策

- `safety.service`（`src/modules/safety/`）统一处理工具调用权限：`safety.defaultMode` 为 `ask / auto / skip`，`confirmTimeoutMinutes` 控制等待确认超时（0 = 永不）。
- 规则支持 `allow / deny / ask` 模式列表与保护路径（`protectedPaths`，默认 `~/.ssh`、`~/.gnupg`、`~/.aws`）；危险命令由 `blockDangerousCommands` 拦截，`cautionPolicy` 决定可疑操作的 `ask / deny`。
- `auto` 档可启用 `review` 第二模型审查（`model / reasoningEffort / sensitivity / timeoutMs / onReviewFailure / cacheTtlMs / maxIntentChars`）；「始终允许」规则按范围分别落在会话内存、项目级 `<cwd>/.moss/permissions.json` 与全局规则。
- 工具自身还支持 `tool.json` 的 `requireConfirmation` 与 `destructiveHint` 等元数据，与安全策略叠加生效。

## 八、数据持久化

所有用户数据存储在 `~/.moss/`（`env.dataDir`，可用 `MOSS_DATA_DIR` 覆盖）；规则/记忆/钩子另支持项目级作用域 `<cwd>/.moss/`。

| 路径 | 用途 | 格式 |
|---|---|---|
| `~/.moss/config/config.json` | AppConfig | JSON |
| `~/.moss/config/api.json` | ApiConfig（v2 providers 结构） | JSON |
| `~/.moss/config/model-archieves/<modelId>.md` | 模型档案（目录名保持代码拼写 `model-archieves`） | Markdown |
| `~/.moss/moss.pid` / `~/.moss/moss.lock` | 守护进程 PID / 单实例锁 | JSON |
| `~/.moss/logs/` | 日志文件（按保留策略轮转清理） | 文本 |
| `~/.moss/tasks/<groupId>/` | 任务分组目录（`task.json` 为任务元信息，根索引 `task.json` / task-store v4；旧 `sessions/` 启动时迁移） | JSON |
| `~/.moss/tasks/<groupId>/<sessionId>.json` | 会话历史（每会话一文件） | JSON |
| `~/.moss/live/<sessionId>.json` | 运行中实时草稿 | JSON |
| `~/.moss/todo/<sessionId>.json` | 会话级 Todo 列表 | JSON |
| `~/.moss/agents.json` | Agent 注册表（旧 `agenteam.json` 启动时自动迁移） | JSON |
| `~/.moss/automations.json` / `automations-history.json` | 自动化任务与运行历史 | JSON |
| `~/.moss/skills/` | 用户 Skill（唯一运行时加载源；包内 `skills/` 为播种源，按内容哈希同步升级未修改文件，用户修改保留） | .md（YAML front-matter + body） |
| `~/.moss/commands/` | 自定义斜杠命令 | .md |
| `~/.moss/agent/prompt/<domain>/` | 用户自定义系统提示词（`main/` 等；包内 `agent/` 播种，哈希清单 `.seed-manifest.json`） | .md |
| `~/.moss/agent/documents/` | 能力最佳实践文档库（`documents` 工具检索） | .md |
| `~/.moss/agent/attachments/` | 粘贴附件落盘 | 二进制 |
| `~/.moss/agent/tmp/tool-results/<sessionId>/` | 超大工具结果落盘 | 文本/JSON |
| `~/.moss/agent/workspace/<id>/` | 工作台定义与安装状态（`.install.json`；包内 `agent/workspace/` 为播种源） | JSON/MD/资源 |
| `~/.moss/memory/` | 记忆宫殿存储（全局作用域） | JSON |
| `~/.moss/rules/` | 用户规则（全局作用域） | JSON |
| `~/.moss/hooks/` | 生命周期钩子（全局作用域） | JSON |
| `~/.moss/file-history/` | 文件历史快照 / 转录（JSONL）/ 回收站 | JSON/JSONL |
| `~/.moss/backups/` | MOSS 备份导出默认目录 | zip/加密包 |
| `~/.moss/migration/` | 外部会话导入去重状态 | JSON |
| `~/.moss/browser/` | 内置 Chrome profile / 扩展与桥接状态 | 目录 |
| `~/.moss/computer/` | cua-driver 截图落盘 | 图片 |
| `~/.moss/models/asr/` | 本地语音模型与 VAD 模型（sherpa-onnx） | 模型文件 |
| `~/.moss/remote/` | 远程访问密码、设置、隧道状态与 cloudflared 缓存（`bin/`） | JSON/二进制 |
| `~/.moss/mcps/<name>.json` | MCP 服务器配置（含市场安装结果） | JSON |
| `~/.moss/tools/` | 自定义工具目录 | 工具目录 |
| `~/.moss/im/` | IM 机器人配置、状态与附件 | JSON/二进制 |
| `~/.moss/agent-bus/<rootSessionId>.jsonl` | 多智能体通信审计日志 | JSONL |
| `~/.moss/terminal/` | 终端会话持久化（`sessions/`、`output/`、`cmds/`、`rc/`；旧 `terminal-output/`、`terminal-cmds/`、`terminals/` 启动时迁移） | JSON/文本 |
| `~/.moss/cache/` | 用量索引（`usage-index.json`）、位置缓存等 | JSON |
| `~/.moss/gui/`、`gui.json`、`desktop.json` | Electron GUI profile、控制通道状态与桌面布局 | 目录/JSON |
| `<cwd>/.moss/rules/`、`<cwd>/.moss/memory/`、`<cwd>/.moss/hooks/`、`<cwd>/.moss/permissions.json` | 项目级规则 / 记忆 / 钩子 / 项目级允许规则 | JSON |

## 九、相关文档

- [代码规范](./code-style.md) —— 全项目排版、命名、导入、TypeScript、注释与架构约定
- [API 参考（REST + WebSocket）](./frontend-backend-api.md) —— 214 条路由、24 种 WS 入站与鉴权/错误约定
- [Web API 规范](./web-api.md) —— REST/WS 约定、鉴权、版本演进与 TUI 本地通信
- [OpenAPI 3.1](./openapi.json) —— 机器可读 API 契约（由 `npm run docs:openapi` 生成）
