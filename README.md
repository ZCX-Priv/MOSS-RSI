<div align="center">

<img src="UI/WebUI/public/MOSS.png" width="150" alt="MOSS Logo" />

# MOSS

**微内核 · 模块化 · 可扩展的 AI Agent 操作系统**

[![Version: 2.0.2](https://img.shields.io/badge/Version-2.0.2-brightgreen.svg)](#)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Runtime: Bun](https://img.shields.io/badge/Runtime-Bun%20%3E%3D%201.1.0-orange.svg)](https://bun.sh)
[![UI: React 19](https://img.shields.io/badge/UI-React%2019-61dafb.svg)](https://react.dev)
[![Language: TypeScript](https://img.shields.io/badge/Language-TypeScript-3178c6.svg)](https://www.typescriptlang.org)
[![Protocol: MCP](https://img.shields.io/badge/Protocol-MCP-5e5ce6.svg)](https://modelcontextprotocol.io)

</div>

---

> [!WARNING]
> 尚未完全建造完成，后续破坏性变更较多，请勿用于生产环境！

---

## 简介

MOSS 是一个基于**微内核 + 模组化架构**的本地 AI Agent 应用，运行于 [Bun](https://bun.sh) 运行时之上。它提供 WebUI（浏览器）、GUI（Electron 桌面端 + ServerUI 服务面板）与 TUI（终端）多形态交互界面，以本地常驻服务作为核心载体，将 LLM 推理、工具执行、上下文管理、持久终端、浏览器/桌面操作、语音输入与任务调度整合为一套完整、可扩展的 Agent 运行环境，并支持局域网与公网隧道远程访问。

内核仅提供配置、事件、服务注册与日志四项基础能力，其余一切功能——从 Agent 引擎、LLM 路由到 HTTP 服务与定时任务——均以模组形式挂载，模组之间通过服务契约（`ServiceRegistry`）与事件总线（`EventBus`）解耦协作。25 个模组由内核注册表编排：critical 模组静态 import，deferred 模组经 `deferred-bundle` 聚合动态 import；初始化按依赖拓扑波次并行执行（critical 依赖闭包会自动提升被依赖的 deferred 模组），critical 模组失败会中止启动，端口就绪后再放行 deferred 模组，停机时按登记顺序反向销毁。这种架构使 MOSS 既保持核心的精简稳定，又允许通过 Skill、工作台等扩展方式在不触碰内核的情况下持续扩展能力边界。

## 核心特性

- **微内核架构** —— ConfigService / EventBus / ServiceRegistry / Logger 四大核心服务；25 个模组由内核注册表编排（critical 静态 import / deferred 动态 import，依赖拓扑波次并行初始化，critical 失败中止启动，停机反向销毁）
- **多形态界面** —— WebUI（浏览器）、GUI（Electron 桌面端 + ServerUI 服务面板 + 托盘）、TUI（终端）共用同一套 Web API；默认 UI 可切换，`moss` 分发器按环境能力路由，公开命令为 `moss` / `moss tui` / `moss gui` / `moss webui`
- **ReAct Agent 引擎** —— 流式文本与思维链输出、多轮工具调用循环、只读工具并行执行、任务引导/中断、上下文自动压缩与溢出兜底裁剪、工具调用自愈、侧边对话、自动审查
- **多 LLM Provider 路由** —— 内置 openai-chat / openai-responses / anthropic / gemini 等接口格式，支持 DeepSeek、Anthropic、OpenAI、Gemini、Qwen、GLM、Kimi 等主流模型；按模型自动解析路由，支持 thinking 推理挡位与自定义等级、上下文/输出窗口、余额查询与远程模型列表拉取
- **模型档案与自动选模** —— 生成并保存模型档案（Markdown），自动选模 AI 基于档案选择模型与推理挡位；支持会话级自动/手动选模
- **PTC（工具调用程序 + 智能界面）** —— `run_code` 在独立 Bun 子进程中并行编排工具调用，并可流式渲染内嵌 HTML/TSX 智能界面（Intelligent UI）
- **MCP 双向支持与市场** —— 作为客户端接入任意 Model Context Protocol 外部工具服务器；通过 `/mcp` 端点（及后端 stdio 入口）向外部 Agent 暴露 MOSS 工具；内置 MCP 市场支持搜索与一键安装
- **内置工具集** —— 21 个可配置内置工具（read / write / edit / delete / glob / grep / terminal / wait / todo / ask / web / skill / mcp / memory / context / documents / automation / browser / computer / run_code / set）+ `use_command` 斜杠命令执行，写操作与命令执行可配置逐次确认
- **工作台与插件市场** —— 内置 23 个场景工作台（通用 + 22 个专业工作台，含专属提示词 / 技能 / MCP / 文档）；插件库提供技能市场（SkillHub）、MCP 市场与工作台市场，支持一键安装/卸载
- **Skills 与自定义命令** —— 以 Markdown + YAML front-matter 定义的可复用技能与斜杠命令，支持用户自定义与热重载
- **子代理与多智能体协作** —— `agent` 工具委派一次性子代理：内置 explorer / planner / coder / reviewer 模板、sync/async 模式、独立隐藏会话、嵌套深度保护与实时过程卡片；AgentBus 提供成员树、收件箱、频道广播与 JSONL 审计
- **持久终端** —— 原生 PTY 会话：人类经 WebSocket 操作，Agent 经 terminal 工具操作，二者共用同一批终端
- **浏览器控制** —— Chrome 扩展桥接（CDP）、内置 Chrome、AI 标签页归组与页面操作
- **桌面操作** —— 集成 cua-driver：后台窗口观察、UIA、截图与输入
- **语音输入** —— 本地 sherpa-onnx 模型（zipformer / SenseVoice / Paraformer / Dolphin / Whisper）：浏览器经 AudioWorklet 采集 PCM 并通过 WebSocket 送后端识别，模型下载到 `~/.moss/models/asr/`
- **远程访问** —— 局域网直连 + cloudflared 公网隧道，8 位密码鉴权与请求门卫
- **记忆 / 规则 / 钩子** —— 四层记忆栈（L0-L3）BM25 检索与异步蒸馏；用户规则条件注入；生命周期钩子引擎
- **上下文工程** —— 拼接、压缩、自愈、预算校准、图像优化、位置上下文与遥测
- **文件历史** —— 编辑追踪、快照、撤回与恢复
- **自动化任务** —— 基于 cron 表达式与一次性定时（once）的调度，附带完整运行历史与暂停/恢复控制
- **数据迁移与备份** —— 导入 Claude Code / Codex 会话；导出/恢复 MOSS 备份，支持密码加密
- **IM 连接** —— 接入微信 iLink 与 QQ 官方机器人，支持配对绑定、群聊触发策略、进度推送与权限 / Agent 配置
- **用量与系统监控** —— 跨会话用量聚合统计与系统资源监控
- **侧边对话** —— 在任务右侧边栏发起独立侧边对话，以父会话上下文作为临时背景，不污染主会话历史
- **现代 Web UI** —— React 19 + shadcn/ui + Tailwind 4，中英双语（i18next），PWA 离线可用，主题/字号/密度可调；支持 PDF / Office / 图片 / 音视频 / 乐谱 / 3D / CAD 等富媒体预览
- **安全默认** —— 默认仅绑定 127.0.0.1，支持 Bearer Token 鉴权；统一权限决策（ask / auto / skip）、危险命令拦截、保护路径与自动审查模型，敏感工具可配置逐次确认

## 系统架构

```
┌─────────────────────────────────────────────────────────┐
│              WebUI / Electron GUI / TUI                 │
│   React 19 + shadcn/ui + Tailwind 4 + i18next（共用 API）│
└──────────────┬──────────────────────┬───────────────────┘
               │ HTTP REST (/api/*)    │ WebSocket (/ws)
               ▼                      ▼
┌─────────────────────────────────────────────────────────┐
│                Server 模组 (Bun.serve :7766)             │
│         HTTP 路由 + WS 处理 + 静态资源服务                │
└──────────────┬──────────────────────────────────────────┘
               │ ServiceRegistry 依赖注入
               ▼
┌─────────────────────────────────────────────────────────┐
│                    微内核 (Kernel)                       │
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

**模组一览（25 个，按内核注册表顺序）：**

| 模组 | 阶段 | 职责 | 注册的标准服务 |
|---|---|---|---|
| `llm` | critical | 多 Provider 路由与流式调用 | `llm.router` |
| `server` | critical | HTTP + WebSocket 服务 | `server.instance` |
| `remote` | deferred | 远程访问：局域网直连 / cloudflared 隧道 / 请求门卫 | `remote.service` |
| `tools` | critical | 内置工具 + Skill / Command / 工作台注册表 | `tool.registry`、`skill.registry`、`workspace.registry`、`command.registry` |
| `mcp` | critical | MCP 客户端管理 + 市场 + 对外 MCP Server 暴露 | `mcp.manager`、`mcp.market`、`mcp.task.registry` |
| `computer` | deferred | 集成 cua-driver：后台桌面观察/操作（窗口、UIA、截图、输入） | `computer.service` |
| `browser` | deferred | 浏览器扩展桥接 / 内置 Chrome / AI 标签页 / CDP 操作 | `browser.service` |
| `update` | deferred | npm registry 版本检查（多镜像测速） | — |
| `filesys` | critical | 虚拟文件系统：roots 权限 / 读缓存 / 变更事件 | `file.sys` |
| `terminal` | critical | 持久终端 PTY 会话管理 + 输出缓冲 + 状态 | `terminal.service` |
| `safety` | critical | 统一权限决策 + 会话规则 + 自动审查 | `safety.service` |
| `rules` | critical | 用户规则引擎（存储 / 加载 / 条件注入） | `rules.engine` |
| `hooks` | critical | 生命周期钩子引擎 | `hooks.engine` |
| `memory` | critical | 记忆引擎（存储 / 检索 / 蒸馏） | `memory.engine` |
| `model-archive` | critical | 模型档案 / 自动选模 | `model.archive` |
| `voice` | deferred | 本地语音识别（sherpa-onnx：zipformer / SenseVoice / Paraformer / Dolphin / Whisper） | `voice.service` |
| `context` | critical | 上下文引擎（拼接 / 压缩 / 自愈 / 遥测） | `context.engine` |
| `agent-bus` | critical | 多智能体总线（成员树 / 收件箱 / 频道 / 审计） | `agent.bus` |
| `agent` | critical | ReAct 循环、会话与任务管理、侧边对话、事件流 | `agent.engine` |
| `subagent` | deferred | Agent 注册表 + 一次性子代理运行（sync/async） | `agent.registry`、`subagent.runner` |
| `im` | deferred | IM 连接器（微信 iLink / QQ 官方机器人） | `im.service` |
| `file-history` | deferred | 文件历史（编辑追踪 / 快照 / 回滚） | `file.history` |
| `daemon` | deferred | 运行时 PID 文件维护 + 优雅退出 | — |
| `automation` | deferred | cron / once 定时任务调度 | `automation.service` |
| `migration` | deferred | 外部 Agent 会话导入 / MOSS 备份与恢复 | `migration.service` |

- 内核自身另注册 `kernel.config`、`kernel.logger`、`kernel.modules` 三个基础服务。
- **加载策略**：critical 模组静态 import 并在启动阶段按依赖拓扑波次并行初始化；deferred 模组经 `src/modules/deferred-bundle.ts` 聚合动态 import，待 critical 就绪（端口可用）后放行并按依赖波次初始化。critical 依赖闭包会把被依赖的 deferred 模组自动提升为 critical；任一 critical 模组初始化失败会中止启动，deferred 失败仅记录日志并标记 `error`。单模块初始化超时 30s、销毁超时 10s；停机按登记顺序反向销毁 active 模组。

## 快速开始

### 环境要求

| 依赖 | 版本 | 用途 |
|---|---|---|
| [Bun](https://bun.sh) | >= 1.1.0 | 后端运行时、构建与测试 |
| [Node.js](https://nodejs.org) + npm | >= 22.19（建议 24 LTS） | 前端依赖管理、Vite / Electron 工具链与打包 |

### 安装

```bash
# 克隆仓库
git clone <repository-url>
cd MOSS-OS

# 安装后端依赖；postinstall 会自动安装 UI/WebUI、UI/TUI、UI/ServerUI 依赖
npm install
```

> - 根目录 `npm install` 会通过 `scripts/install-ui.mjs` 依次安装三套 UI 依赖；如只需后端依赖，可设置 `MOSS_SKIP_UI_INSTALL=1` 跳过。
> - 浏览器扩展、语音模型与 cua-driver 均为按需启用：扩展可经 Web UI「设置 → 浏览器」打开扩展目录后手动加载；语音模型在设置中下载到 `~/.moss/models/asr/`；桌面操作在首次使用时由 computer 模组探测/安装驱动程序。

### 首次配置

MOSS 首次启动会自动在 `~/.moss/config/` 下生成配置模板（`api.json` 模板中 `providers` 为空数组）。编辑 `~/.moss/config/api.json`，按以下结构添加至少一个 Provider 并填入 API Key：

```json
{
  "version": 2,
  "providers": [
    {
      "id": "provider_0001",
      "name": "DeepSeek",
      "format": "openai-chat",
      "endpoint": "https://api.deepseek.com",
      "apiKey": "<你的 API Key>",
      "models": [
        {
          "id": "model_0001",
          "name": "DeepSeek Chat",
          "model": "deepseek-chat",
          "thinking": { "enabled": false }
        },
        {
          "id": "model_0002",
          "name": "DeepSeek Reasoner",
          "model": "deepseek-reasoner",
          "thinking": { "enabled": true, "effort": "high" }
        }
      ]
    }
  ]
}
```

其中 `models` 为对象数组，每个模型含 `id`（内部唯一标识）、`name`（显示名）、`model`（发送给 API 的模型名）与模型级 `thinking` 配置；Provider 还支持可选的 `balanceUrl` / `modelsUrl` / `icon` / `services`，模型支持 `inputTokens` / `outputTokens` / `contextWindow` / `temperature` / `topP` / `topK` / `thinkingLevels` 等可选字段。

配置保存后无需重启，内核监听文件变更并自动热重载（300ms 防抖）。

### 启动

公开入口仅提供命令行与图标两种：

```bash
moss            # 按默认 UI 启动（优先 GUI > TUI > WebUI，受当前环境能力限制）
moss tui        # 临时启动 TUI（不修改默认配置）
moss gui        # 临时启动 GUI（不修改默认配置）
moss webui      # 临时启动 WebUI（不修改默认配置）
```

- 首次运行 `moss` 会自动注册命令入口：Windows 生成 `moss.cmd` 与 PowerShell `moss` 函数；POSIX 生成 `moss` shim；子命令统一用空格传递（`moss tui` / `moss gui` / `moss webui`），旧版冒号别名会在注册时清理。
- 默认 UI 可在「设置」的下拉菜单中切换；下拉只显示当前环境支持的 UI。
- 支持 GUI 的 WebUI 形态显示 1Panel 风格 ServerUI 服务面板与托盘图标，并打开浏览器访问 WebUI 地址；面板提供运行概览、服务地址与启停/复制/打开控制，以及扩展设置。
- 支持 GUI 的桌面环境进入 TUI（图标入口默认 UI 为 TUI 或执行 `moss tui`）时，Electron 常驻托盘并托管后端，同时打开终端运行 TUI 连接该后端；关闭终端后托盘与后端仍保留，可随时从托盘再开 TUI、打开 WebUI 或切回 GUI。
- 仅支持 CLI 的环境下，WebUI 后端以命令行形式运行并打印访问地址，不创建托盘或窗口；TUI 直接在终端运行并自举后端。

开发调试脚本：`npm run dev`（WebUI）、`npm run dev:gui`（GUI）、`npm run dev:serverui`（ServerUI）、`npm run dev:tui`（TUI），详见下方「开发指南」。

## 配置

所有配置与用户数据位于 `~/.moss/`：

| 文件 | 职责 |
|---|---|
| `~/.moss/config/config.json` | 应用配置：服务端口、守护进程、Agent 参数、工具开关、安全策略、远程访问、语音等 |
| `~/.moss/config/api.json` | 模型配置：Provider 列表、API Key、模型与 thinking 参数 |

**AppConfig 配置段：**

| 配置段 | 职责 |
|---|---|
| `server` | host / port / autoPort / locale |
| `daemon` | 是否以守护进程方式运行 |
| `ui` | 默认启动 UI（`tui` / `gui` / `webui`，缺省按环境能力选择） |
| `general` | 自动生成标题、思维链翻译、自动选模（模型与推理挡位） |
| `power` | 电源策略（`preventSleep` 阻止系统睡眠） |
| `logs` | 日志级别、保留天数、单文件大小 |
| `update` | 自动检查、channel（stable/beta）、检查间隔 |
| `agent` | 默认模型、maxTokens、maxTurns（0 = 不限轮）、工作目录、SSE 空闲超时、并发上限、缓存预热（`cacheWarmup`）、PTC（`ptc`） |
| `tools` | 各内置工具开关与确认策略（由工具目录下 `tool.json` 自动生成 schema） |
| `mcpServers` / `mcp` / `mcpServer` | 外部 MCP 服务器、客户端选项、对外 MCP Server 暴露 |
| `skills` / `commands` | Skill 与自定义斜杠命令的启停 |
| `security` | `authToken`、`bindLocalhostOnly` |
| `remote` | 远程访问总开关、局域网开关、密码开关、IP 覆盖 |
| `fileHistory` | 文件历史备份数量、保留天数、转录开关 |
| `filesys` | 授权 roots、读缓存上限、终端命令快照检测 |
| `safety` | 默认权限模式、确认超时、危险命令拦截、规则、保护路径与自动审查（`review`） |
| `context` | 上下文压缩 / 自愈 / 遥测 / 工具结果摘要 / 图像优化 / 位置上下文等参数 |
| `voice` | 本地语音输入开关、本地模型、识别语言（仅本地 sherpa-onnx，无在线服务商） |
| `appearance` | 外观主题色（`accentColor`） |

**支持的 Provider 接口格式：**

| format | 示例 endpoint | thinking 支持 |
|---|---|---|
| `openai-chat` | `https://api.openai.com/v1` | 是（`reasoning_effort`；DeepSeek 使用 `thinking.type` 并回传 `reasoning_content`） |
| `openai-responses` | `https://api.openai.com/v1` | 是（effort） |
| `anthropic` | `https://api.anthropic.com/v1` | 是（adaptive + effort / budgetTokens） |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta` | 是（thinkingBudget / thinkingLevel） |

常用配置项（`config.json`）示例：

```json
{
  "server": { "host": "127.0.0.1", "port": 7766 },
  "ui": {},
  "general": { "autoTitle": { "enabled": true }, "modelSelector": { "model": "" } },
  "power": { "preventSleep": false },
  "logs": { "level": "info", "retentionDays": 14, "maxFileMb": 10 },
  "agent": { "defaultModel": "deepseek-chat", "maxTokens": 8192 },
  "security": { "authToken": "", "bindLocalhostOnly": true },
  "remote": { "enabled": false, "lanEnabled": true },
  "voice": { "enabled": false, "localModel": "", "language": "auto" },
  "appearance": { "accentColor": "#2563EB" }
}
```

- `security.authToken`：非空时所有 HTTP 请求需携带 `Authorization: Bearer <token>`
- `tools.*.requireConfirmation`：为 `write` / `delete` / `terminal` 等敏感工具启用逐次确认
- `remote.enabled`：开启后主服务绑定 `0.0.0.0` 并启用请求门卫（详见 [架构文档](docs/architecture.md)）
- 配置文件变更后 300ms 防抖自动重载，无需重启服务

## 技术栈

| 层 | 技术 |
|---|---|
| 后端运行时 | Bun + TypeScript |
| 内核 | 自研微内核（Zod 配置校验、fs.watch 热重载、critical/deferred 分阶段 + 依赖拓扑波次并行加载） |
| LLM 接入 | openai-chat / openai-responses / anthropic / gemini 格式，流式 SSE |
| 工具协议 | Model Context Protocol (MCP) SDK（客户端 + 服务端） |
| 终端 | 原生 PTY + @xterm/headless（服务端）/ @xterm/xterm（前端） |
| 浏览器 | Chrome DevTools Protocol、Chrome for Testing、Manifest V3 扩展 |
| 桌面操作 | cua-driver（窗口 / UIA / 截图 / 输入） |
| 语音 | sherpa-onnx 本地推理（zipformer / SenseVoice / Paraformer / Dolphin / Whisper）+ AudioWorklet 采集 + WebSocket PCM |
| 桌面壳与多端 | Electron 43（GUI / ServerUI 服务面板 / 托盘）、TUI（React 19 + react-reconciler）、electron-builder 打包 |
| 前端框架 | React 19 + React Router 7 |
| UI 组件 | shadcn/ui + Radix UI + Tailwind CSS 4 + Lucide Icons |
| 状态与数据 | Zustand + idb（IndexedDB） |
| 可视化与富媒体 | Three.js / React Three Fiber、Mermaid、Shiki、KaTeX、ECharts、PDF.js、OpenSheetMusicDisplay、WaveSurfer 等 |
| 构建工具 | Vite 8（前端）、bun build（后端打包，分包输出）、esbuild（TUI / Electron）、electron-builder |
| 国际化 | i18next（中文 / English） |

## 项目结构

```
MOSS/
├── UI/
│   ├── GUI/                     # GUI 专属 UI 层（顶栏/菜单/窗口桥接，由 WebUI 构建引用）
│   ├── WebUI/                   # 前端（React 19 + shadcn/ui + Tailwind 4）
│   │   ├── compat/              # 浏览器兼容层（polyfills + Vite 插件）
│   │   ├── public/              # 静态资源（含自有 voice-capture-worklet.js 与第三方解码库）
│   │   ├── scripts/             # 前端构建辅助脚本（如音乐引擎资源拷贝）
│   │   └── src/
│   │       ├── api/                 # HTTP + WS 客户端封装
│   │       ├── components/          # UI 组件（pages/layout/overlays/shared/subagent/ui）
│   │       ├── contexts/            # Theme + I18n Context
│   │       ├── hooks/               # 业务 hooks（useXxx.ts）
│   │       ├── i18n/                # 国际化（zh/en）
│   │       ├── lib/                 # 无 React 依赖工具
│   │       ├── render/              # 文件/富媒体渲染（PDF/Office/图片/音视频/乐谱/3D/CAD 等）
│   │       ├── store/               # 全局状态（Zustand + IndexedDB）
│   │       ├── styles/              # 全局样式与设计令牌
│   │       └── types/               # 前后端共享类型（api.ts）
│   ├── TUI/                     # 终端界面（MOSS 后端纯客户端，复用 Web API 契约）
│   │   └── src/                 # api/backends/bootstrap/channel/components/hooks/ink/lib/
│   │                            #   math/native-ts/screens/sessions/store/terminal-utils/
│   │                            #   trajectory/view
│   └── ServerUI/                # 服务器面板（React 19 + Vite，构建到 dist/server-ui）
├── electron/                    # Electron 主进程/preload/GUI 辅助模块（backend/tray/server-ui-* 等）
├── src/
│   ├── main.ts                  # 入口：CLI 解析 + 启动 Kernel
│   ├── cli/                     # CLI 命令实现
│   ├── core/                    # 微内核（kernel/config/event-bus/logger/ui-environment/...）
│   ├── modules/                 # 25 个模组 + contracts.ts + deferred-bundle.ts
│   │                            #   （agent-bus/agent/subagent/automation/browser/computer/
│   │                            #   model-archive/context/daemon/file-history/filesys/hooks/im/
│   │                            #   llm/mcp/memory/migration/remote/rules/safety/server/terminal/
│   │                            #   tools/update/voice）
│   ├── types/                   # 全局类型声明
│   └── utils/                   # 通用工具
├── browser-extension/           # Chrome 扩展（MOSS Browser Bridge，Manifest V3）
├── agent/prompt/                # Agent 系统提示词（.md，播种到 ~/.moss/agent/prompt/）
├── agent/documents/             # 能力最佳实践文档库（播种到 ~/.moss/agent/documents/）
├── agent/workspace/             # 23 个工作台模板（播种到 ~/.moss/agent/workspace/）
├── skills/                      # Skill 定义（.md + YAML front-matter，播种到 ~/.moss/skills/）
├── mcps/                        # MCP 资源占位目录（运行期配置写入 ~/.moss/mcps/）
├── config/                      # 配置模板（config.json / api.json）
├── docs/                        # 架构、API、代码规范与 OpenAPI 契约
├── scripts/                     # 构建/开发/风格检查/OpenAPI 生成脚本
└── bin/moss.js                  # 公开 CLI 分发器（moss / moss tui / moss gui / moss webui）
```

## 开发指南

### 开发模式

```bash
npm run dev           # WebUI 开发：Bun watch 后端 + Vite（http://localhost:3000）
npm run dev:gui       # GUI 开发：Electron 完整 GUI 客户端（加载 Vite，WebUI 支持 HMR）
npm run dev:serverui  # ServerUI 开发：WebUI 后端管理面板 + 托盘
npm run dev:tui       # TUI 开发；监听重建：npm run dev:tui -- --watch
```

- `dev`：后端 `bun run --watch src/main.ts start --foreground --log-level debug` 监听 **7766** 端口；Vite dev server 监听 **3000** 端口，`/api` 与 `/ws` 自动代理到后端。
- `dev:gui`：启动后直接进入 Electron 完整 GUI 窗口（显式 `--ui=gui`）；WebUI 前端改动通过 Vite 热更新。
- `dev:serverui`：启动后直接进入标题为 `MOSS` 的 ServerUI 窗口（显式 `--ui=webui`，`概述` 默认选中）。面板通过本地协议 `moss-server-ui://` 加载 `dist/server-ui`，提供 1Panel 风格概览、右侧服务地址与启动/停止/重启/复制/打开控制，以及服务、安全、远程访问、日志更新、智能体、工具、安全策略、上下文、存储语音、MCP、外观等设置。WebUI 模式会按产品行为显示托盘并自动打开浏览器 WebUI 地址；浏览器页面来自已有 `dist/webui`，首次使用完整环境建议先 `npm run build`。
- 修改 `UI/ServerUI/*`、`electron/main.ts`、`electron/preload.ts` 或 `electron/gui/server-ui-*.ts` 后请重启 `dev:serverui`（启动时会重新构建 Electron/ServerUI 产物）。
- 所有开发脚本 `Ctrl+C` 优雅退出全部子进程。

### 构建与测试

```bash
npm run build          # 一次完成全量产物 + 当前平台便携版 + 安装程序（输出到 release/）
npm run format         # Prettier 全量格式化
npm run format:check   # 校验排版
npm run lint           # ESLint 检查导入顺序 / import type / any / @ts-*
npm run lint:fix       # ESLint 自动修复
npm run style:check    # 命名、文件头、编码、注释语言、版本一致性检查
npm run typecheck      # 类型检查：根项目 + WebUI + TUI + ServerUI + Electron
npm run test           # 运行测试（bun test）
npm run test:watch     # 监听模式测试
npm run verify         # 格式/lint/风格检查 + typecheck + 编译产物构建（不打包）+ TUI 无头自检
npm run docs:openapi   # 生成 OpenAPI 契约
```

`npm run build` 产物：

- 中间/运行产物：
  - `dist/`：`main.js`（后端分包入口）、`voice-engine-worker.js`、`ui-environment.mjs`、`cli-registration.mjs`、`webui/`、`server-ui/`、`tui/index.mjs`、`modules/tools/`（含工具清单）、`browser-extension/`、`agent/`。
  - `electron-dist/`：`main.cjs`、`preload.cjs`、`server-ui-preload.cjs`（及 Windows DevTools 图标辅助脚本）。
  - `build/gui/`：`app/`（Electron 应用）与 `resources/{moss,runtime,assets}/`（后端包根、内置 Bun 运行时与图标资源）。
- 便携版与安装程序（`release/`，按当前构建平台生成）：
  - Windows：`MOSS-<version>-win-x64-portable.exe`（便携版）、`MOSS-<version>-win-x64-setup.exe`（NSIS 安装程序）、`win-unpacked/`（完整解包目录）。
  - macOS：`MOSS-<version>-mac-<arch>.zip`（便携压缩包）、`MOSS-<version>-mac-<arch>.dmg`（安装镜像）。
  - Linux：`MOSS-<version>-linux-x64.AppImage`（便携可执行）、`MOSS-<version>-linux-x64.deb`（安装包）。
- 构建当前运行平台；跨平台产物由 `.github/workflows/gui.yml` 的 Windows/macOS/Linux 矩阵分别执行 `npm run build` 生成。
- 构建过程显示总进度条（TTY 单行刷新；`MOSS_BUILD_PLAIN=1` 或 CI 环境逐行输出；`MOSS_BUILD_VERBOSE=1` 透传子进程完整日志）。
- 注意事项：GUI 暂存阶段会在 `build/gui/resources/moss` 执行 `npm ci --omit=dev --ignore-scripts`（stamp 命中时自动跳过；首次需要网络或 npm 缓存），并清理 `node_modules` 中的 source map 与 officeparser 浏览器 bundle 以减小压缩体积；Windows 打包关闭差分更新（`differentialPackage: false`）使 NSIS 与便携版复用同一份 7z 应用归档（只压缩一次），同时保持 `compression: normal` 与两个产物；`release/` 每次打包前会被清空；Windows 按 `electron-builder.yml` 的 `signAndEditExecutable: false` 跳过 rcedit 与代码签名，产物为未签名可执行文件。

## 扩展体系

MOSS 提供以下扩展方式：

| 类型 | 位置 | 清单 | 上下文 | 权限 |
|---|---|---|---|---|
| **模组 (Module)** | `src/modules/*/` | —（内核 `MODULE_FACTORIES` 编排） | `ModuleContext` | 可注册受保护服务 |
| **Skill** | `~/.moss/skills/`（唯一加载源；包内 `skills/` 为播种源，按内容哈希同步升级未修改文件，用户修改保留） | YAML front-matter | 工具调用 | Agent 按需加载执行 |
| **工作台 (Workspace)** | `~/.moss/agent/workspace/<id>/`（包内 `agent/workspace/` 为播种源） | `workspace.json` + `skills.json` / `mcps.json` / `prompt.md` / `documents/` / `skills/` / `mcps/` | 专属提示词与资源清单 | 按清单安装 Skill / MCP |
| **MCP 服务器** | `~/.moss/mcps/*.json` | JSON 配置（stdio / http / sse） | 工具协议 | 由 MCP 模块连接托管 |

- 插件库提供技能市场（SkillHub）、MCP 市场与工作台市场，可在 Web UI 的插件库中搜索、一键安装/卸载。
- 新增模组需在 `src/core/kernel.ts` 的 `MODULE_FACTORIES` 中声明 `deps` 与 `phase`（`critical` 静态 import；`deferred` 动态 import 并加入 `src/modules/deferred-bundle.ts`）。

## 文档

- [代码规范](docs/code-style.md) —— 全项目排版、命名、导入、TypeScript、注释与架构约定
- [系统架构详述](docs/architecture.md) —— 微内核、模组系统、Agent 工作流、远程访问、数据持久化
- [API 参考（REST + WebSocket）](docs/frontend-backend-api.md) —— 214 条路由、24 种 WS 入站、鉴权与错误约定
- [Web API 规范](docs/web-api.md) —— REST/WS 约定、鉴权、版本演进与 TUI 本地通信
- [OpenAPI 3.1](docs/openapi.json) —— 机器可读 API 契约

## License

本项目基于 [MIT License](LICENSE) 开源。
