# MOSS Web API 规范

> MOSS 前后端统一使用**标准 Web API**：HTTP REST（`/api/*`）+ WebSocket（`/ws`）。
> 浏览器 WebUI、Electron GUI 与 TUI 共用同一套契约，不提供自定义 URI 协议。
>
> REST/WS 的完整清单见 [frontend-backend-api.md](./frontend-backend-api.md)；机器可读契约见 [openapi.json](./openapi.json)；代码与命名约定见 [code-style.md](./code-style.md)。

---

## 一、设计目标

1. **前后端分离**：WebUI、GUI、TUI 共用同一套 Web API 契约，不各自拼接 URL 与端口。
2. **本地通信**：TUI 与 MOSS 守护进程通过 `127.0.0.1` 的 HTTP/WS 通信，端口与 token 自动发现。
3. **标准载体**：所有传输均基于标准 HTTP/WebSocket；GUI 窗口直接加载后端 HTTP 页面（开发态 Vite 代理），不使用自定义协议或渲染进程 IPC 事件桥。
4. **非破坏性**：REST/WS 契约与 WebUI 行为保持稳定。

---

## 二、端点与鉴权

### 2.1 端点

- REST：统一前缀 `/api`，JSON 请求/响应体（二进制端点除外）；默认监听 `http://127.0.0.1:7766`，实际端口以服务实际监听为准。
- WebSocket：统一端点 `/ws`（远程 HTTPS 场景下为 `wss://`）。

### 2.2 鉴权

| 场景 | 方式 |
|---|---|
| 本机 HTTP | `Authorization: Bearer <security.authToken>`；token 为空则无需鉴权 |
| 本机 WebSocket | 同源信任，不强制 token |
| 音视频直链 | `GET /api/filesystem/media?token=<token>`（`<video>/<audio>` 无法带 Header） |
| 远程访问 | `RemoteGuard` 在 HTTP/WS/静态资源/`/mcp` 前校验局域网/公网密码 cookie |

- 公开端点：`/api/health`、`/api/version`、`/api/workspaces/:id/icon`、`/api/filesystem/media`。
- token 不应写入日志、截图或错误消息。
- 本地 TUI 可直接从 `~/.moss/config/config.json` 的 `security.authToken` 读取（同 OS 用户权限）。
- Electron GUI 窗口的 `/api/` 请求由主进程按后端 origin 自动注入 Bearer token；ServerUI 窗口通过本地协议 `moss-server-ui://` 加载，经 preload 获取后端 origin，访问后端 `/api/` 时同样由主进程自动注入 Bearer token。浏览器直接访问 `/server-ui/` 时为同源访问。

---

## 三、HTTP 约定

- 方法：`GET` / `POST` / `PUT` / `PATCH` / `DELETE`。
- 路径：统一前缀 `/api`，REST 风格资源路径；路径参数与查询参数使用 URL 编码。
- 请求体与响应体：`application/json`；二进制端点返回原始字节流。
- 错误：非 2xx 返回 `{ "error": string }`，`error` 可能是稳定错误码或可直接展示的文本。
- 超时与重试：服务端不自动重试请求；调用方按实际需要设置请求超时并在收到非 2xx 时自行决定是否重试。
- CORS：`Access-Control-Allow-Origin: *`，允许 `Content-Type, Authorization`；开发模式由 Vite 代理 `/api` + `/ws`。

### 二进制端点

- `GET /api/filesystem/raw`
- `GET /api/filesystem/media`
- `GET /api/computer/screenshot`
- `GET /api/migration/backup/download`
- `GET /api/workspaces/:id/icon`

---

## 四、事件通道（WebSocket）

- 端点：`ws://<host>:<port>/ws`（远程 HTTPS 场景为 `wss`）。
- 帧格式：`{ type: string; sessionId?: string; payload?: unknown }`。
- 连接后发送 `session.subscribe`（顶层 `sessionId`）订阅会话；服务端补发 pending ask/confirm。
- 心跳：每 15s 发 `{type:'ping'}`，服务端回 `pong`；30s 无消息视为死链。
- 断线重连后需重新发送 `session.subscribe`；断线期间不保证事件补发，重连后调用 `GET /api/session/:id/state` 或历史接口自愈。
- 24 种入站消息、出站事件与 payload 见 [frontend-backend-api.md 第三章](./frontend-backend-api.md#三websocket-协议)。

---

## 五、TUI 本地连接发现

TUI 客户端（`UI/TUI/src/api/http.ts` 与 `UI/TUI/src/api/autostart.ts`）只读本地文件，不探测端口、不扫描网络：

1. 命令行 `--api <url>` 显式指定后端地址；token 读自 `~/.moss/config/config.json` 的 `security.authToken`。
2. 未指定 `--api` 时，读取 `MOSS_DATA_DIR`（缺省 `~/.moss`）下 `moss.pid` 的 `port`，拼出 `http://127.0.0.1:<port>`。
3. `MOSS_DATA_DIR` 与 TUI 偏好由 `UI/TUI/src/store/prefs.ts` 统一管理（缺省 `~/.moss`）。
4. 读取不到 `moss.pid` 端口时由启动流程（`ensureBackendTarget`）决定是否拉起本机后端。

TUI 启动流程：

1. `ensureBackendTarget(apiArg)` 得到 `{ baseUrl, port, token }` 并创建原生 `MossHttpClient`。
2. `GET /api/health` 探活。
3. `GET /api/tasks` 拉任务列表。
4. 通过 `UI/TUI/src/api/ws.ts` 的 `MossWsClient` 连接 `/ws` 并发送 `session.subscribe` 订阅当前会话；事件写入 `UI/TUI/src/view/runtime.ts` 原生运行时与 `view/projection.ts` 视图投影（无适配器/端口层）。

---

## 六、版本演进

- 加法兼容变更（新增路由、响应字段、可选参数）不升版本。
- 破坏性变更（删除/重命名字段、改变类型或鉴权方式）才引入 `/api/v2`，旧版本保留过渡期。

---

## 七、安全边界

1. **默认仅回环**：开发模式强制 `127.0.0.1`；`security.bindLocalhostOnly` 默认 true。
2. **token 最小暴露**：token 不应写入日志、截图或错误消息；TUI 从本机配置读取；GUI 主进程仅对后端 origin 的 `/api/` 请求注入 token。
3. **远程访问**：开启 `remote.enabled` 后由 `RemoteGuard` 统一拦截非本机请求，局域网与公网密码各自独立。
4. **跨源限制**：CORS 允许 `*` 且使用 Bearer token，适合本地跨源（如 Vite `:3000` → MOSS `:7766`）。远程密码门卫依赖 cookie，不支持任意跨源部署；远程跨源需后续引入 credentials/CORS 白名单方案。
5. **二进制直链**：`/api/filesystem/media` 使用 query token，仅限本机/受信网络；不要在日志中记录完整 URL。
