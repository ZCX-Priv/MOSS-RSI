# MOSS API 参考（REST + WebSocket）

> 本文档以当前代码为唯一真相源：`src/modules/server/index.ts`、`src/modules/remote/index.ts`、`src/modules/im/routes.ts` 共 **214 条 REST 路由**（server 190 + remote 10 + im 14）；`src/modules/server/ws-handler.ts` 共 **24 种 WS 入站消息**（22 个 switch case + 先于 switch 处理的 `voice.start` / `voice.stop`）。
>
> 本文档是 REST/WS 的**唯一人工维护源**：`npm run docs:openapi` 会解析本文路由表与源码注册，双向核对后生成 `docs/openapi.json`。接口变更时必须同步更新本文，否则生成器会报错。
>
> 配套文档：[architecture.md](./architecture.md)（系统总览与数据持久化）、[web-api.md](./web-api.md)（Web API 规范）、[code-style.md](./code-style.md)（代码规范）。

---

## 一、通用约定

### 1.1 通信通道

| 通道 | 用途 | 协议 |
|---|---|---|
| HTTP REST | 配置、Provider、模型档案、会话、侧边对话、任务、Agent、MCP、Skill/Command/工作台、自动化、文件系统、终端、浏览器/桌面、日志/系统监控/用量、上下文、规则/钩子/记忆/安全、语音、远程、迁移、UI 能力、IM | `/api/*`，JSON |
| WebSocket | 流式任务、ask/confirm 回复、任务/终端/语音/自动化/AI 诊断/模型档案、用量/配置/资源变更 | `/ws`，JSON 帧（另支持语音 PCM 二进制帧） |
| MCP over HTTP | 对外暴露 MOSS 工具（`mcpServer.enabled` 时） | `/mcp` |
| MCP over stdio | 后端 stdio MCP 入口供 Claude Desktop / Cursor 等外部客户端调用 | stdio（`bun dist/main.js mcp` 或 `bun src/main.ts mcp`） |

### 1.2 鉴权

- 配置项：`config.security.authToken`（空字符串表示无需鉴权）。
- HTTP：请求头 `Authorization: Bearer <token>`；WebUI 从 `localStorage['moss-token']` 读取并自动注入。
- WebSocket：同源信任，不强制 Token；远程访问开启时由 `RemoteGuard` 在升级握手前校验远程密码 cookie。
- 公开端点（4 条，`auth: false`）：
  - `GET /api/health`
  - `GET /api/version`
  - `GET /api/workspaces/:id/icon`
  - `GET /api/filesystem/media`（`<video>/<audio>` 无法带 Header，handler 内校验 `?token=`）
- 其余全部路由均要求鉴权。

### 1.3 统一响应与错误

**成功**：HTTP 200，body 为业务数据 JSON（具体结构见各接口与 `docs/openapi.json`）。

**错误**：HTTP 4xx/5xx，body 统一为：

```json
{ "error": "错误描述或稳定错误码" }
```

- `error` 可能是稳定错误码（见 `src/core/error-codes.ts`，如 `TASK_NOT_FOUND`、`INVALID_BODY`）或可直接展示的文本。
- 常见状态码：`400` 参数错误、`401` 未鉴权、`403` 越权/路径越界、`404` 资源不存在、`409` 冲突、`413` 请求体过大、`500` 服务端异常、`503` 依赖服务未就绪（如 `AGENT_ENGINE_UNAVAILABLE`）。
- 服务端不返回堆栈信息。

### 1.4 版本策略

- 加法兼容变更（新增路由/字段/可选参数）不升版本。
- 破坏性变更才引入 `/api/v2`，并保留旧版本过渡期。

### 1.5 CORS

- `Access-Control-Allow-Origin: *`
- `Access-Control-Allow-Methods: GET, POST, PUT, PATCH, DELETE, OPTIONS`
- `Access-Control-Allow-Headers: Content-Type, Authorization`
- 开发模式由 Vite 代理 `/api` + `/ws` → 7766。
- 跨源部署（如 WebUI 在 `http://127.0.0.1:3000`、后端在 `:7766`）可用 Bearer token；远程密码门卫的 cookie 鉴权不支持任意跨源，见 [web-api.md](./web-api.md) 安全边界。

### 1.6 日期、编码与分页

- 时间字段统一 ISO 8601 字符串（如 `2026-08-06T11:21:00.000Z`）。
- 路径参数与查询参数使用 URL 编码；`:param` 段不允许未编码的 `/`。
- 分页：列表接口使用 `limit` / `offset` 或 `before` / `after`，响应可带 `page` 元数据；会话历史以消息边界分页。

### 1.7 Web API 规范化约定

所有前后端能力统一通过标准 Web API 暴露，不提供自定义 URI 协议：

- REST：统一前缀 `/api`，请求/响应体为 JSON（二进制端点除外）。
- WebSocket：统一端点 `/ws`，JSON 帧；任务流式输出、控制消息与事件推送均经此通道。
- 鉴权：`Authorization: Bearer <token>`；公开端点清单见 1.2。
- 错误：非 2xx 统一返回 `{ "error": string }`。
- 本地端点：TUI 通过 `--api` 参数或读取 `moss.pid` / `config.json` 自动发现本机端口与 token，详见 [web-api.md](./web-api.md)。

### 1.8 文档生成

```bash
npm run docs:openapi
```

- 输入：本文 HTTP 路由表 + 三个源码文件的路由注册。
- 输出：`docs/openapi.json`（OpenAPI 3.1）。
- 若源码与文档路由不一致，脚本会列出缺失/多余项并失败。

---

## 二、HTTP REST 接口

以下按业务域分组，共 **214 条**。路径列省略 `http://<host>:<port>` 前缀；鉴权列“否”即公开端点。

### 2.1 健康、版本与 UI 能力（3）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/health` | 否 | 服务状态、运行时长、模块与服务列表 |
| GET | `/api/version` | 否 | 版本、channel、平台/架构、Android 标记 |
| GET | `/api/ui/capabilities` | 是 | 宿主机 UI 能力矩阵（tui/gui/webui 支持项）与生效默认 UI |

**`GET /api/health` 响应**：

```ts
{
  status: 'ok';
  timestamp: string;
  services: string[];
  uptime: number;
  modules: number;
  moduleStates: Record<string, string>;
  agentReady?: boolean;
}
```

### 2.2 应用配置（2）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/config` | 是 | 读取 AppConfig |
| PUT | `/api/config` | 是 | 更新 AppConfig（部分字段） |

### 2.3 API 配置（2）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/api-config` | 是 | 读取 ApiConfig（providers 结构） |
| PUT | `/api/api-config` | 是 | 更新 ApiConfig |

### 2.4 Provider 与模型（15）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/providers` | 是 | Provider/模型总览与当前选择 |
| PUT | `/api/providers/current` | 是 | 设置当前模型 |
| PUT | `/api/providers/reorder` | 是 | Provider 排序 |
| POST | `/api/providers` | 是 | 新建 Provider |
| PATCH | `/api/providers/:id` | 是 | 更新 Provider |
| DELETE | `/api/providers/:id` | 是 | 删除 Provider |
| POST | `/api/providers/:id/models` | 是 | 添加模型 |
| POST | `/api/providers/:id/models/fetch` | 是 | 从远端拉取模型列表 |
| POST | `/api/providers/:id/balance` | 是 | 查询余额 |
| POST | `/api/providers/:id/models/:modelId/test` | 是 | 测试模型可用性 |
| PATCH | `/api/providers/:id/models/:modelId` | 是 | 更新模型 |
| DELETE | `/api/providers/:id/models/:modelId` | 是 | 删除模型 |
| POST | `/api/providers/:id/services` | 是 | 添加服务（搜索/语音等服务商项） |
| PATCH | `/api/providers/:id/services/:serviceId` | 是 | 更新服务 |
| DELETE | `/api/providers/:id/services/:serviceId` | 是 | 删除服务 |

### 2.5 模型档案（4）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/model-archives` | 是 | 模型档案摘要列表 |
| GET | `/api/model-archives/:modelId` | 是 | 读取单个模型档案 |
| PUT | `/api/model-archives/:modelId` | 是 | 保存/覆盖模型档案 |
| DELETE | `/api/model-archives/:modelId` | 是 | 删除模型档案 |

### 2.6 会话（16）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/session` | 是 | 会话列表 |
| GET | `/api/session/:id` | 是 | 会话历史（分页；可带 `limit`/`before`/`after`） |
| DELETE | `/api/session/:id` | 是 | 删除会话 |
| GET | `/api/session/:id/state` | 是 | 会话运行状态快照（运行态/草稿/待答/待确认） |
| GET | `/api/session/:id/nodes` | 是 | 全部用户提问节点（导航用，不受分页影响） |
| GET | `/api/session/:id/tool-result` | 是 | 按 `toolCallId` 取完整工具结果 |
| POST | `/api/session/:id/thinking/translate` | 是 | 按需翻译思维链（译文经 WS 推送） |
| GET | `/api/sessions/:id/context` | 是 | 上下文文件与 token 占用 |
| GET | `/api/sessions/:id/truncate-preview` | 是 | 撤回预览（待删除消息范围） |
| POST | `/api/sessions/:id/truncate` | 是 | 撤回消息（软删除 + 可选文件回滚） |
| POST | `/api/sessions/:id/truncate-restore` | 是 | 恢复撤回 |
| POST | `/api/sessions/:id/regenerate-target` | 是 | 计算重新生成目标 |
| PUT | `/api/sessions/:id/model-mode` | 是 | 会话级自动/手动选模 |
| POST | `/api/side-chats` | 是 | 创建（同 `id` 幂等）侧边对话（body：`parentConversationId`、可选 `id`；新建 201 / 已存在 200） |
| PATCH | `/api/side-chats/:id` | 是 | 更新侧边对话标题 / `open`-`closed` 状态 |
| DELETE | `/api/side-chats/:id` | 是 | 物理删除侧边对话（会话文件 + 隐藏任务） |

> 侧边对话映射为隐藏 `sidechat` 分组下的后端任务/会话；新建/更新/删除通过 WS `task.updated` / `task.deleted` 同步，不进入普通任务列表。

**`GET /api/session/:id/state` 响应**：

```ts
{
  sessionId: string;
  running: boolean;
  totalMessages: number;
  newestIndex: number;
  liveDraft: unknown | null;
  pendingAsks: Array<{ toolCallId: string; sessionId: string; questions: AskQuestion[] }>;
  pendingConfirms: Array<{ toolCallId: string; sessionId: string; question: string; ruleSuggestion?: string }>;
  permissionMode?: 'ask' | 'auto' | 'skip';
  lastRunStats?: RunStats;
}
```

### 2.7 任务与分组（11）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/tasks` | 是 | 任务分组 + 任务列表（`limit`/`offset` 分页） |
| POST | `/api/tasks` | 是 | 创建任务（可预分配 `id` / `deriveGroupName`） |
| GET | `/api/tasks/:id` | 是 | 任务详情、消息、todo、上下文文件 |
| PATCH | `/api/tasks/:id` | 是 | 更新标题 / 分组 |
| DELETE | `/api/tasks/:id` | 是 | 删除任务 |
| PUT | `/api/tasks/reorder` | 是 | 任务排序 |
| GET | `/api/task-groups` | 是 | 分组列表 |
| POST | `/api/task-groups` | 是 | 新建分组 |
| PATCH | `/api/task-groups/:id` | 是 | 重命名 / 折叠状态 |
| DELETE | `/api/task-groups/:id` | 是 | 删除分组（可迁移任务） |
| GET | `/api/search` | 是 | 任务与消息搜索（query `q`） |

### 2.8 Todo 与文件历史（5）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/todos/:sessionId` | 是 | 读取会话 Todo |
| PUT | `/api/todos/:sessionId` | 是 | 覆盖会话 Todo |
| GET | `/api/file-history/:sessionId` | 是 | 会话文件变更历史 |
| POST | `/api/file-history/:sessionId/undo` | 是 | 撤回最近变更 |
| POST | `/api/file-history/:sessionId/restore` | 是 | 恢复被撤回变更 |

### 2.9 Agent 注册表、子代理与多智能体（9）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/agents` | 是 | Agent 列表与默认 Agent |
| POST | `/api/agents` | 是 | 新建 Agent |
| GET | `/api/agents/:id` | 是 | Agent 详情 |
| PATCH | `/api/agents/:id` | 是 | 更新 Agent |
| DELETE | `/api/agents/:id` | 是 | 删除 Agent |
| PUT | `/api/agents/default` | 是 | 设置默认 Agent |
| POST | `/api/subagents/run` | 是 | 运行一次性子代理（同步） |
| POST | `/api/subagents/cancel` | 是 | 终止子代理（递归终止后代） |
| GET | `/api/agent-bus/snapshot` | 是 | 多智能体成员树 + 通信审计快照 |

### 2.10 自动化（9）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/automations` | 是 | 自动化任务列表 |
| POST | `/api/automations` | 是 | 新建（cron / once） |
| GET | `/api/automations/:id` | 是 | 任务详情 |
| PATCH | `/api/automations/:id` | 是 | 更新任务 |
| DELETE | `/api/automations/:id` | 是 | 删除任务 |
| POST | `/api/automations/:id/trigger` | 是 | 立即触发 |
| POST | `/api/automations/:id/pause` | 是 | 暂停 |
| POST | `/api/automations/:id/resume` | 是 | 恢复 |
| GET | `/api/automations/:id/history` | 是 | 运行历史 |

### 2.11 MCP（11）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/mcp/servers` | 是 | MCP 服务器列表与状态 |
| GET | `/api/mcp/tools` | 是 | 工具列表（可按 server 过滤） |
| POST | `/api/mcp/call` | 是 | 调用 MCP 工具 |
| POST | `/api/mcp/connect` | 是 | 连接服务器 |
| POST | `/api/mcp/disconnect` | 是 | 断开服务器 |
| POST | `/api/mcp/market/query` | 是 | MCP 市场搜索 |
| POST | `/api/mcp/market/detail` | 是 | MCP 市场条目详情 |
| POST | `/api/mcp/market/install` | 是 | 安装市场 MCP |
| POST | `/api/mcp/servers` | 是 | 新增服务器配置 |
| PUT | `/api/mcp/servers/:name` | 是 | 更新服务器配置 |
| DELETE | `/api/mcp/servers/:name` | 是 | 删除服务器配置 |

**`POST /api/mcp/call` 请求/响应**：

```ts
// 请求
{ server: string; tool: string; arguments: Record<string, unknown> }
// 响应
{ content: Array<{ type: 'text'; text: string } | { type: 'image'; source: { data: string; mimeType: string } }>; isError?: boolean }
```

### 2.12 Skill / Command / 工具（17）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/skills` | 是 | Skill 列表 |
| GET | `/api/skills/:name` | 是 | Skill 详情 |
| PATCH | `/api/skills/:name` | 是 | 启停 Skill |
| DELETE | `/api/skills/:name` | 是 | 删除 Skill（内置拒绝） |
| POST | `/api/skills` | 是 | 新建 Skill |
| POST | `/api/skills/import` | 是 | 导入 Skill（zip 解包后的文件集） |
| POST | `/api/skills/market/query` | 是 | SkillHub 市场搜索 |
| GET | `/api/skills/market/categories` | 是 | SkillHub 场景分类 |
| POST | `/api/skills/market/detail` | 是 | 市场技能详情 |
| POST | `/api/skills/market/install` | 是 | 安装市场技能 |
| GET | `/api/commands` | 是 | 自定义斜杠命令列表 |
| POST | `/api/commands` | 是 | 新建命令 |
| PUT | `/api/commands/:name` | 是 | 更新命令内容 |
| DELETE | `/api/commands/:name` | 是 | 删除命令 |
| PATCH | `/api/commands/:name` | 是 | 启停命令 |
| GET | `/api/tools` | 是 | 内置工具列表与配置 |
| PATCH | `/api/tools/:name` | 是 | 更新工具配置 |

### 2.13 文件系统（13）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| POST | `/api/filesystem/resolve-paths` | 是 | 解析路径选择器结果 |
| POST | `/api/filesystem/save-attachment` | 是 | 粘贴附件落盘到 `~/.moss/agent/attachments/` |
| POST | `/api/filesystem/upload` | 是 | 上传文件到授权目录（重名 409，上限 12MB） |
| GET | `/api/filesystem/suggest-paths` | 是 | 路径补全建议 |
| GET | `/api/filesystem/search-files` | 是 | 工作目录文件名搜索（`@` 提及菜单） |
| GET | `/api/filesystem/list` | 是 | 列出目录直接子项（走 roots 权限） |
| GET | `/api/filesystem/drives` | 是 | 驱动器枚举与容量 |
| GET | `/api/filesystem/raw` | 是 | 只读文件预览（白名单 + roots 权限） |
| GET | `/api/filesystem/media` | 否 | 音视频直链（handler 内校验 `?token=`） |
| GET | `/api/filesystem/text` | 是 | 通用文本提取（Office / 电子书回退） |
| POST | `/api/filesystem/watch` | 是 | 注册任务工作目录实时监控 |
| GET | `/api/filesys/roots` | 是 | 授权 roots 列表 |
| PUT | `/api/filesys/roots` | 是 | 更新授权 roots |

### 2.14 终端 / 计算机 / 浏览器 / 移动（18）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/terminal/interpreters` | 是 | 本机可用解释器类型 |
| GET | `/api/computer/status` | 是 | cua-driver 安装/连接/屏幕状态 |
| GET | `/api/computer/windows` | 是 | 桌面窗口列表 |
| GET | `/api/computer/health` | 是 | 桌面驱动健康检查 |
| GET | `/api/computer/screenshot` | 是 | 实时截图（返回图片） |
| POST | `/api/computer/install` | 是 | 安装 cua-driver |
| POST | `/api/computer/control` | 是 | 暂停/恢复/重连 Agent 桌面控制 |
| GET | `/api/browser/status` | 是 | 扩展桥接 / 内置 Chrome / 实例状态 |
| POST | `/api/browser/extension/open` | 是 | 打开扩展目录（供手动加载） |
| POST | `/api/browser/builtin` | 是 | 启动 / 停止内置 Chrome |
| POST | `/api/browser/cdp` | 是 | 连接 / 断开外部 CDP |
| POST | `/api/browser/chrome-for-testing` | 是 | 下载 Chrome for Testing |
| POST | `/api/browser/install` | 是 | 运行浏览器安装器 |
| POST | `/api/browser/control` | 是 | 启用 / 停用 Agent 浏览器控制 |
| POST | `/api/browser/mode` | 是 | 切换浏览器模式（auto/builtin/extension/cdp） |
| POST | `/api/browser/extension/install` | 是 | 安装浏览器扩展 |
| POST | `/api/browser/extension/elevated-install` | 是 | UAC 提权安装扩展 |
| POST | `/api/browser/extension/uninstall` | 是 | 卸载扩展注册表项 |

### 2.15 日志、系统监控与用量（5）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/logs/files` | 是 | 日志文件列表 |
| GET | `/api/logs` | 是 | 日志查询（级别/关键字/分页） |
| POST | `/api/logs/cleanup` | 是 | 清理过期日志 |
| GET | `/api/system-monitor/snapshot` | 是 | 系统资源 + MOSS 进程树快照（`light=1` 轻量） |
| GET | `/api/usage/overview` | 是 | 跨会话用量聚合（`range` / `fresh=1`） |

### 2.16 上下文引擎（7）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/context/summary-models` | 是 | 可用摘要模型列表 |
| GET | `/api/context/:sessionId/stats` | 是 | 会话上下文统计 |
| GET | `/api/context/:sessionId/compactions` | 是 | 压缩历史 |
| GET | `/api/context/:sessionId/compact-preview` | 是 | 手动压缩预览 |
| POST | `/api/context/:sessionId/compact` | 是 | 手动触发压缩 |
| GET | `/api/context/:sessionId/context-status` | 是 | 上下文状态总览 |
| POST | `/api/context/:sessionId/blocks/:blockId/decompress` | 是 | 取回压缩块原文 |

### 2.17 规则 / 钩子 / 记忆 / 安全（23）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/rules` | 是 | 规则列表（global / project 双作用域） |
| POST | `/api/rules` | 是 | 新建规则 |
| DELETE | `/api/rules` | 是 | 批量清空规则（`scope`） |
| GET | `/api/rules/:id` | 是 | 规则详情 |
| PATCH | `/api/rules/:id` | 是 | 更新规则 |
| DELETE | `/api/rules/:id` | 是 | 删除规则 |
| GET | `/api/hooks` | 是 | 钩子列表 |
| POST | `/api/hooks` | 是 | 新建钩子 |
| GET | `/api/hooks/history` | 是 | 钩子执行历史 |
| GET | `/api/hooks/:id` | 是 | 钩子详情 |
| PATCH | `/api/hooks/:id` | 是 | 更新钩子 |
| DELETE | `/api/hooks/:id` | 是 | 删除钩子 |
| POST | `/api/hooks/:id/test` | 是 | 手动触发测试 |
| GET | `/api/memory/tree` | 是 | 记忆宫殿树 |
| POST | `/api/memory/distill` | 是 | 手动蒸馏 |
| GET | `/api/memory` | 是 | 记忆列表 / 搜索 |
| POST | `/api/memory` | 是 | 新建记忆 |
| GET | `/api/memory/:id` | 是 | 记忆详情 |
| PATCH | `/api/memory/:id` | 是 | 更新记忆 |
| DELETE | `/api/memory/:id` | 是 | 删除单条记忆 |
| DELETE | `/api/memory` | 是 | 批量清空记忆（`scope`） |
| GET | `/api/safety/project-rules` | 是 | 项目级权限规则（`cwd`） |
| PUT | `/api/safety/project-rules` | 是 | 更新项目级权限规则 |

### 2.18 语音（7）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/voice/status` | 是 | 语音总览（开关/引擎/默认模型/服务商） |
| GET | `/api/voice/models` | 是 | 模型目录与安装状态 |
| POST | `/api/voice/enable` | 是 | 开关语音输入 |
| POST | `/api/voice/default-model` | 是 | 设置默认本地模型 |
| POST | `/api/voice/language` | 是 | 设置识别语言 |
| POST | `/api/voice/models/:id/install` | 是 | 下载并安装模型 |
| DELETE | `/api/voice/models/:id` | 是 | 卸载模型 |

### 2.19 远程访问（10）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/remote/status` | 是 | 远程总览（LAN / 隧道 / URL / 密码状态） |
| POST | `/api/remote/enable` | 是 | 开启远程访问（热重绑 0.0.0.0） |
| POST | `/api/remote/disable` | 是 | 关闭远程访问（热重绑回环） |
| POST | `/api/remote/lan` | 是 | 局域网开关 |
| POST | `/api/remote/lan/password` | 是 | 局域网密码操作（refresh/custom/enable/disable） |
| POST | `/api/remote/lan-ip` | 是 | 手动指定局域网 IP |
| POST | `/api/remote/tunnel/start` | 是 | 启动 cloudflared 隧道 |
| POST | `/api/remote/tunnel/stop` | 是 | 停止隧道 |
| POST | `/api/remote/tunnel/password` | 是 | 公网密码操作（refresh/custom） |
| GET | `/api/remote/passwords` | 是 | 密码明文视图（仅已认证者） |

### 2.20 数据迁移（8）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/migration/sources` | 是 | 可导入的外部 Agent 来源 |
| GET | `/api/migration/external-sessions` | 是 | 外部来源会话列表 |
| POST | `/api/migration/import-external` | 是 | 导入外部会话 |
| GET | `/api/migration/backup/default-path` | 是 | 备份默认路径 |
| POST | `/api/migration/backup/export` | 是 | 导出加密备份 |
| POST | `/api/migration/backup/inspect` | 是 | 检查备份内容 |
| POST | `/api/migration/backup/import` | 是 | 恢复备份（支持 dryRun） |
| GET | `/api/migration/backup/download` | 是 | 下载备份副本（二进制） |

### 2.21 工作台（5）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/workspaces` | 是 | 工作台列表 |
| GET | `/api/workspaces/:id/icon` | 否 | 工作台图标（可带 `?v=` 版本） |
| GET | `/api/workspaces/:id` | 是 | 工作台详情 |
| POST | `/api/workspaces/:id/install` | 是 | 安装工作台（传入 env） |
| POST | `/api/workspaces/:id/uninstall` | 是 | 卸载工作台 |

### 2.22 IM 连接（14）

| 方法 | 路径 | 鉴权 | 说明 |
|---|---|---|---|
| GET | `/api/im/channels` | 是 | IM 渠道描述符 |
| GET | `/api/im/status` | 是 | IM 状态快照 |
| POST | `/api/im/bots` | 是 | 新建/保存机器人 |
| DELETE | `/api/im/bots/:botId` | 是 | 删除机器人 |
| POST | `/api/im/bots/:botId/enable` | 是 | 启用机器人 |
| POST | `/api/im/bots/:botId/disable` | 是 | 停用机器人 |
| POST | `/api/im/bots/:botId/reconnect` | 是 | 重连机器人 |
| POST | `/api/im/bots/:botId/test` | 是 | 发送测试消息 |
| POST | `/api/im/bots/:botId/pairing` | 是 | 刷新配对码 |
| POST | `/api/im/bots/:botId/unbind` | 是 | 解绑用户 |
| POST | `/api/im/provisioning/:channel/start` | 是 | 开始扫码接入 |
| GET | `/api/im/provisioning/:loginId` | 是 | 查询接入进度 |
| POST | `/api/im/provisioning/:loginId/verify` | 是 | 提交验证码 |
| POST | `/api/im/provisioning/:loginId/cancel` | 是 | 取消接入 |

---

## 三、WebSocket 协议

### 3.1 连接

- 地址：`ws://<host>:7766/ws`
- 帧格式：`{ type: string; sessionId?: string; payload?: unknown }`
- 连接后按需发送 `session.subscribe` / `terminal.list`；重连后服务端会补发该会话 pending ask / confirm。
- 连接空闲 300s 由服务端断开；客户端以 15s `ping` / 30s 超时探活。
- 二进制帧：语音 PCM int16 LE @16kHz（仅 `voice.start` 后）。

### 3.2 客户端 → 服务端（24 种 + 二进制帧）

| type | 用途 | payload |
|---|---|---|
| `task.stream` | 发送用户消息并启动流式任务 | `{ message, attachments?, model?, cwd?, runId?, agentId?, permissionMode?, clientMessageId? }` |
| `task.guide` | 运行中追加引导消息 | `{ message, runId?, attachments?, clientMessageId? }` |
| `task.abort` | 中断当前任务 | `{}` |
| `task.create` | 创建任务 | `{ title, groupId?, id? }` |
| `task.switch` | 切换/订阅任务会话（`taskId` 或 `sessionId`） | `{ taskId? }` |
| `session.subscribe` | 订阅会话事件与 pending ask/confirm | `{ sessionId }`（顶层字段） |
| `permission.set` | 设置当前会话权限模式 | `{ mode: 'ask' \| 'auto' \| 'skip' }` |
| `tool.ask.reply` | 回复 ask 提问 | `{ toolCallId, action: 'accept' \| 'cancel', answers? }` |
| `tool.confirm.reply` | 回复工具确认 | `{ toolCallId, ok: boolean, remember?: 'session' \| 'global' }` |
| `automation.run` | 手动触发自动化 | `{ automationId }` |
| `voice.start` | 开始语音识别会话 | `{ modelId? }` |
| `voice.stop` | 结束语音识别 | `{}` |
| `terminal.list` | 列出会话终端 | `{ sessionId? }` |
| `terminal.create` | 创建终端 | `{ sessionId, cwd?, cols?, rows?, title?, interpreter?, creator? }` |
| `terminal.subscribe` | 订阅终端快照 | `{ terminalId, cols?, rows? }` |
| `terminal.input` | 写入终端输入 | `{ terminalId, data }` |
| `terminal.resize` | 调整终端尺寸 | `{ terminalId, cols, rows }` |
| `terminal.close` | 关闭终端 | `{ terminalId }` |
| `terminal.interrupt` | 中断终端当前命令 | `{ terminalId }` |
| `ping` | 心跳 | `{}` |
| `insight.diagnose` | 启动链路式 AI 诊断 | `{ requestId, kind: 'cause' \| 'harness' \| 'resource', sessionId?, providerError? }` |
| `insight.diagnose.cancel` | 取消诊断 | `{ requestId }` |
| `model.archive.generate` | 生成模型档案 | `{ requestId, modelId }` |
| `model.archive.cancel` | 取消模型建档 | `{ requestId }` |

> `voice.start` / `voice.stop` 在 switch 之前单独处理，保证模型加载期间的音频帧不丢；二进制音频帧不携带 `type`。

### 3.3 服务端 → 客户端

**任务流（AgentEvent）**

| type | payload |
|---|---|
| `run-phase` | `{ phase, runId? }` |
| `user-message` | `{ content, clientMessageId, timestamp, attachments?, runId? }` |
| `assistant-text` | `{ text, messageId?, offset?, total? }` |
| `assistant-thinking` | `{ text, messageId?, offset?, total? }` |
| `assistant-thinking-translation-start` | `{ messageId, index? }` |
| `assistant-thinking-translation` | `{ text, messageId?, index? }` |
| `assistant-thinking-translation-end` | `{ messageId, index? }` |
| `tool-call-start` | `{ toolName, toolCallId, args }` |
| `tool-call-delta` | `{ toolName, toolCallId, offset, total, argumentsDelta }` |
| `tool-call-executing` | `{ toolName, toolCallId }` |
| `tool-call-end` | `{ toolName, toolCallId, result }` |
| `run-code-progress` | `{ toolCallId, stage, message? }` |
| `ask` | `{ toolCallId, questions }` |
| `ask-timeout` | `{ toolCallId }` |
| `confirm-required` | `{ toolCallId, toolName, question, details?, ruleSuggestion?, source? }` |
| `confirm-cancel` | `{ toolCallId }` |
| `review-start` | `{ toolCallId, toolName, parentSessionId? }` |
| `review-end` | `{ toolCallId, decision, reason?, riskLevel? }` |
| `stats-updated` | `{ stats: RunStats }` |
| `error` | `{ message, providerError?, messageId? }` |
| `done` | `{ finishReason }` |

**任务元信息**

| type | payload |
|---|---|
| `task.created` | `{ task }` |
| `task.updated` | `{ taskId, task }` |
| `task.deleted` | `{ taskId }` |
| `task.done` | `{ finishReason, finalText }` |
| `task.aborted` | `{ runId }` |
| `tasks.changed` | 任务集合变化 |
| `tasks.reordered` | `{ tasks }` |
| `task-groups.changed` | `{ groups }` |
| `permission.updated` | `{ sessionId, mode }` |

**会话与文件**

| type | payload |
|---|---|
| `session.subscribed` | 会话状态快照 |
| `session-truncated` | 撤回结果 |
| `session-restored` | 恢复结果 |
| `todo-updated` | `{ sessionId, todos }` |
| `context-updated` | `{ sessionId, files, totalTokens, maxTokens }` |
| `file-created` | `{ sessionId, path }` |
| `file-edited` | `{ sessionId, path, linesChanged? }` |
| `file-deleted` | `{ sessionId, path }` |
| `file-moved` | `{ sessionId, from, to }` |
| `terminal-changed` | `{ sessionId }` |

**终端**

| type | payload |
|---|---|
| `terminal.list` | `{ sessionId, terminals, ptyBackend? }` |
| `terminal.snapshot` | `{ terminalId, data }` |
| `terminal.created` / `terminal.data` / `terminal.closed` / `terminal.exit` | 由 TerminalService emitter 广播 |
| `terminal.interrupt.ack` | `{ terminalId }` |

**语音**

| type | payload |
|---|---|
| `voice.ready` | 会话就绪 |
| `voice.final` | `{ text }` |
| `voice.stopped` | 会话结束 |
| `voice.error` | `{ error }` |

**自动化 / 子代理 / MCP / 诊断 / 配置 / 档案 / 用量**

| type | payload |
|---|---|
| `automation.started` | `{ automationId, runId }` |
| `automation.event` | 运行过程事件 |
| `automation.finished` | `{ automationId, runId, status, finalText? }` |
| `subagent.event` | `{ taskId, parentToolCallId?, event }` |
| `agent-bus.event` | `{ type: 'member' \| 'message', member?, message?, rootSessionId }` |
| `mcp.status` | 服务器连接状态 |
| `mcp.install-progress` | 市场安装进度 |
| `resources.changed` | Skill/Spec/工具资源变化 |
| `insight.diagnose.event` | 诊断链路事件 |
| `config.changed` | `{ which: 'app' \| 'api' }` |
| `usage.changed` | 用量索引变化 |
| `model.archive.event` | 模型建档过程事件 |
| `model.archive.done` | `{ requestId, archive }` |
| `model.archive.error` | `{ requestId, error }` |

**回复确认与心跳**

| type | payload |
|---|---|
| `tool.ask.accepted` | `{ toolCallId }` |
| `tool.confirm.accepted` | `{ toolCallId }` |
| `pong` | `{}` |

---

## 四、数据类型定义

### 4.1 消息

```ts
export interface AgentMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  /** 本轮流式 assistant 消息的稳定身份（<sessionId>#<turn>） */
  messageId?: string;
  /** 用户消息附件绝对路径（纯路径引用） */
  attachments?: string[];
  /** 工具结果图片绝对路径（base64 不落库，发送时实时读盘编码） */
  images?: string[];
  imagesSentAt?: string;
  /** 前端生成的稳定消息 id（用于乐观消息与历史回放去重） */
  clientMessageId?: string;
  toolCalls?: Array<{ id: string; name: string; arguments: string }>;  // arguments 为 JSON 字符串
  toolCallId?: string;
  thinking?: string;
  thinkingSignature?: string;
  thinkingMs?: number;
  /** tool 消息的工具名 */
  name?: string;
  isError?: boolean;
  metadata?: Record<string, unknown>;
  todoSnapshot?: TodoItem[];
  timestamp?: string;
  /** 非空表示已被消息撤回（构建 LLM 上下文时过滤） */
  deletedAt?: string;
  /** 已被压缩摘要替代 */
  compacted?: boolean;
}
```

> 会话文件中 `messages` 即 `AgentMessage[]`；历史回放使用同一结构。

### 4.2 配置

```ts
export interface AppConfig {
  version: number;
  server: { host: string; port: number; autoPort: boolean; locale?: string };
  daemon: { enabled: boolean };
  ui?: { default?: 'tui' | 'gui' | 'webui' };
  general?: {
    autoTitle: { enabled: boolean; model: string; reasoningEffort: string };
    thinkingTranslation: { enabled: boolean; main: boolean; subagent: boolean; model: string; reasoningEffort: string };
    modelSelector: { model: string; reasoningEffort: string };
  };
  power?: { preventSleep: boolean };
  logs: { level: 'debug' | 'info' | 'warn' | 'error' | 'fatal'; retentionDays: number; maxFileMb: number };
  update: { autoCheck: boolean; channel: 'stable' | 'beta'; checkIntervalHours: number };
  agent: {
    defaultModel: string;
    maxTokens: number;
    maxTurns: number;                 // 0 = 不限轮
    workingDirectory: string;
    llmStreamIdleTimeoutMs?: number;
    maxParallelTools?: number;
    maxConcurrentRuns?: number;
    maxConcurrentSubagents?: number;
    maxSubagentDepth?: number;
    cacheWarmup?: { enabled: boolean; timeoutMs: number; warmedTtlMs: number; settleMs: number };
    ptc: {
      enabled: boolean;
      uiEnabled: boolean;
      allowCdn: boolean;
      timeoutMs: number;
      maxCodeChars: number;
      maxParallelSubCalls: number;
      fullAccess: boolean;
      maxNestedDepth: number;
      maxConcurrentPrograms: number;
    };
  };
  tools: Record<string, { enabled: boolean; requireConfirmation?: boolean; timeout?: number }>;
  mcpServers: Record<string, unknown>;
  mcp?: { callTimeoutMs?: number; allowSampling?: boolean };
  mcpServer?: {
    enabled: boolean;
    allowedTools: string[];
    responseMode: 'json' | 'sse';
    exposeInternalTools: boolean;
    trackSummary: boolean;
  };
  skills?: Record<string, { enabled?: boolean }>;
  commands?: Record<string, { enabled?: boolean }>;
  security: { authToken: string; bindLocalhostOnly: boolean };
  remote: { enabled: boolean; lanEnabled: boolean; lanPasswordEnabled: boolean; lanIpOverride: string };
  fileHistory?: { enabled: boolean; maxBackupsPerFile: number; transcriptEnabled: boolean; backupRetentionDays: number };
  filesys?: { roots: string[]; cacheMaxBytes: number; cacheMaxEntries: number; cacheMaxFileBytes: number };
  safety?: {
    defaultMode: 'ask' | 'auto' | 'skip';
    confirmTimeoutMinutes: number;
    blockDangerousCommands: boolean;
    cautionPolicy: 'ask' | 'deny';
    rules: { allow: string[]; deny: string[]; ask: string[] };
    protectedPaths: string[];
    review?: {
      enabled: boolean;
      model: string;
      reasoningEffort: string;
      sensitivity: 'low' | 'medium' | 'high';
      timeoutMs: number;
      onReviewFailure: 'ask' | 'deny';
      cacheTtlMs: number;
      maxIntentChars: number;
    };
  };
  context?: Record<string, unknown>;
  voice?: { enabled: boolean; localModel: string; language: string; languageExplicit?: boolean };
  appearance?: { accentColor: string };
}

export type ThinkingEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh';

export interface ProviderModelConfig {
  id: string;
  name: string;
  model: string;
  thinking: { enabled: boolean; effort?: string; label?: string; budgetTokens?: number };
  contextWindow?: string;
  inputTokens?: number;
  outputTokens?: number;
  temperature?: number;
  topP?: number;
  topK?: number;
  thinkingLevels?: Array<{ id: string; label: string; effort: string }>;
}

export interface ProviderServiceConfig {
  id: string;
  name: string;
  type: 'file-storage';
  endpoint: string;
  apiKey: string;
  maxQuota?: number;
  quotaUnit?: 'MB' | 'GB' | 'TB';
}

export interface ProviderConfig {
  id: string;
  name: string;
  format: 'openai-chat' | 'openai-responses' | 'anthropic' | 'gemini';
  endpoint: string;
  apiKey: string;
  balanceUrl?: string;
  modelsUrl?: string;
  icon?: string;
  services?: ProviderServiceConfig[];
  models: ProviderModelConfig[];
}

export interface ApiConfig {
  version: number;   // 2 = providers 数组结构（旧版 1 扁平结构自动迁移）
  providers: ProviderConfig[];
}
```

### 4.3 任务 / Todo / 上下文

```ts
export interface TaskItem {
  id: string;
  title: string;
  groupId: string;
  createdAt: string;
  updatedAt: string;
  active?: boolean;
  sessionId?: string;      // task.id 即 sessionId（当前实现同值）
  order?: number;
}

export interface TaskGroup {
  id: string;
  name: string;
  expanded?: boolean;
  taskCount?: number;
  source?: 'folder' | 'manual';
  dir?: string;
  hidden?: boolean;
}

export interface TodoItem {
  id: string;
  text: string;
  status: 'pending' | 'in_progress' | 'completed';
  priority: 'low' | 'medium' | 'high';
  createdAt: string;
  updatedAt: string;
}

export interface ContextFile {
  path: string;
  tokens?: number;
  reason?: 'read' | 'edit' | 'write' | 'grep' | 'glob' | 'delete' | 'move' | 'copy';
  missing?: boolean;
}
```

### 4.4 Agent / Skill / 自动化 / MCP / IM

```ts
export interface AgentItem {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  avatarSeed?: string;
  builtIn: boolean;
  default?: boolean;
}

export interface AgentDetail extends AgentItem {
  systemPrompt?: string;
  model?: string;
  tools?: string[];
  maxTurns?: number;
  maxTokens?: number;
}

export interface SkillItem {
  name: string;
  description: string;
  prompt: string;
  sourceFile?: string;
  source: 'user';
  enabled: boolean;
  dir?: string;
  icon?: string;
  allowedTools?: string[];
  files?: string[];
}

export interface AutomationItem {
  id: string;
  title: string;
  description?: string;
  icon?: string;
  scheduleType: 'cron' | 'once';
  cron?: string;
  runAt?: string;
  completed?: boolean;
  cwd: string;
  prompt: string;
  agentId?: string;
  enabled: boolean;
  paused: boolean;
  lastRunAt?: string;
  nextRunAt?: string;
  createdAt: string;
}

export interface AutomationRun {
  id: string;
  automationId: string;
  taskId?: string;
  startedAt: string;
  finishedAt?: string;
  status: 'running' | 'success' | 'failed' | 'timeout';
  finishReason?: string;
  finalText?: string;
  error?: string;
}

export interface McpServer {
  name: string;
  status: 'connected' | 'disconnected' | 'error';
  toolCount: number;
  enabled: boolean;
  transport?: string;
}

export interface McpTool {
  server: string;
  name: string;
  title?: string;
  description?: string;
  inputSchema?: unknown;
  annotations?: {
    title?: string;
    readOnlyHint?: boolean;
    destructiveHint?: boolean;
    idempotentHint?: boolean;
    openWorldHint?: boolean;
  };
}

export type ImChannelId = 'wechat-ilink' | 'qq-official';

/** 前端状态快照（不含凭据；对应 GET /api/im/status） */
export interface ImBotStatusSnapshot {
  botId: string;
  channel: ImChannelId;
  name: string;
  enabled: boolean;
  state: 'connected' | 'connecting' | 'offline' | 'error';
  platformIdMasked: string;
  hasCredentials: boolean;
  lastError: string | null;
  lastMessageAt: string | null;
  stats: { received: number; replied: number };
  options: {
    cwd: string;
    permissionMode: 'unset' | 'auto' | 'skip' | 'ask';
    groupTrigger: 'mention' | 'all';
    progress: boolean;
    agentId?: string;
  };
  pairingCode: string;
  boundUsers: Array<{ id: string; name: string; boundAt: string }>;
  credentialPreview: Record<string, string>;
  extra?: Record<string, string>;
}

export interface ImStatusSnapshot {
  bots: ImBotStatusSnapshot[];
  totals: { configured: number; connected: number };
}
```

### 4.5 终端 / 计算机 / 浏览器 / 语音摘要

```ts
export interface TerminalInfo {
  id: string;
  sessionId: string;
  title: string;
  interpreterLabel: string;
  interpreterKind: 'powershell' | 'cmd' | 'bash';
  creator: 'user' | 'ai';
  cwd: string;
  running: boolean;
  exitCode: number | null;
  createdAt: number;
  pty: boolean;
  ptyBackend?: { backend: 'conpty'; buildNumber: number };
  offline?: boolean;
}

export interface ComputerStatus {
  installed: boolean;
  driverPath: string | null;
  version: string | null;
  connection: 'disconnected' | 'connecting' | 'connected' | 'error' | 'installing';
  toolCount: number;
  screen: { width: number; height: number; scale: number | null } | null;
  paused: boolean;
  config: { maxImageDimension: number; allowForeground: boolean };
  error: string | null;
}

export interface VoiceModelStatus {
  id: string;
  engine: 'zipformer' | 'paraformer' | 'sensevoice' | 'dolphin' | 'whisper';
  mode: 'streaming' | 'offline';
  name: string;
  description: string;
  sizeBytes: number;
  languages: string[];
  recommended: boolean;
  state: 'not-installed' | 'downloading' | 'deploying' | 'installed' | 'error';
  progress?: number;
  installedBytes?: number;
  error?: string;
}
```

### 4.6 WebSocket 消息

```ts
export interface WSMessage {
  type: string;
  sessionId?: string;
  payload?: unknown;
}
```

---

## 五、数据持久化

接口读写的数据落在 `~/.moss/`（项目级作用域为 `<cwd>/.moss/`），完整路径表见 [architecture.md 第八章](./architecture.md#八数据持久化)。核心对应关系：

| 接口域 | 持久化路径 |
|---|---|
| 配置 / 模型档案 | `~/.moss/config/config.json`、`api.json`、`model-archieves/<modelId>.md` |
| 任务 / 会话 / 侧边对话 / 草稿 / Todo | `~/.moss/tasks/<groupId>/`（侧边对话在隐藏 `sidechat` 分组）、`~/.moss/live/<sessionId>.json`、`~/.moss/todo/<sessionId>.json` |
| Agent 注册表 | `~/.moss/agents.json` |
| 自动化 | `~/.moss/automations.json`、`automations-history.json` |
| Skill / Command / 工作台 / 提示词 / 附件 | `~/.moss/skills/`、`commands/`、`agent/workspace/<id>/`、`agent/prompt/`、`agent/documents/`、`agent/attachments/`、`agent/tmp/tool-results/` |
| 规则 / 钩子 / 记忆 | `~/.moss/{rules,hooks,memory}/`（项目级 `<cwd>/.moss/`，项目允许规则 `<cwd>/.moss/permissions.json`） |
| 文件历史 / 备份 / 迁移 | `~/.moss/file-history/`、`~/.moss/backups/`、`~/.moss/migration/` |
| 浏览器 / 桌面 / 语音 | `~/.moss/browser/`、`~/.moss/computer/`、`~/.moss/models/asr/` |
| 远程访问 | `~/.moss/remote/`（密码、设置、隧道状态、cloudflared 缓存） |
| MCP / 自定义工具 / IM / 多智能体 | `~/.moss/mcps/<name>.json`、`~/.moss/tools/`、`~/.moss/im/`、`~/.moss/agent-bus/<rootSessionId>.jsonl` |
| 终端 / 缓存 / GUI | `~/.moss/terminal/`、`~/.moss/cache/`（用量索引、位置缓存）、`~/.moss/gui/`、`gui.json`、`desktop.json` |
