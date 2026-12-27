// scripts/generate-openapi.mjs
// 从 docs/frontend-backend-api.md 的路由表 + 源码注册生成 OpenAPI 3.1。
// 双向核对：源码有而文档缺、文档有而源码无，都会失败并列出差异。

import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DOC_PATH = resolve(ROOT, 'docs/frontend-backend-api.md');
const OUT_PATH = resolve(ROOT, 'docs/openapi.json');

const SOURCE_FILES = [
  'src/modules/server/index.ts',
  'src/modules/remote/index.ts',
  'src/modules/im/routes.ts',
];

const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);

/** 公开端点白名单（与 HttpRouter auth:false 保持一致） */
const PUBLIC_ROUTES = new Set([
  'GET /api/health',
  'GET /api/version',
  'GET /api/workspaces/:id/icon',
  'GET /api/filesystem/media',
]);

/** 返回二进制的端点 */
const BINARY_ROUTES = new Set([
  'GET /api/filesystem/raw',
  'GET /api/filesystem/media',
  'GET /api/computer/screenshot',
  'GET /api/migration/backup/download',
  'GET /api/workspaces/:id/icon',
]);

const TAG_DESCRIPTIONS = {
  health: '健康检查',
  version: '版本信息',
  config: '应用配置',
  'api-config': '模型 API 配置',
  providers: '服务商与模型',
  'model-archives': '模型档案与自动选模',
  session: '会话与消息',
  sessions: '会话上下文/撤回/重生成',
  tasks: '任务',
  'task-groups': '任务分组',
  search: '任务与消息搜索',
  todos: '会话 Todo',
  'file-history': '文件变更历史',
  filesystem: '文件系统',
  filesys: '授权根目录',
  agents: 'Agent 注册表',
  subagents: '子代理',
  'agent-bus': '多智能体总线',
  automations: '自动化任务',
  mcp: 'MCP 客户端与市场',
  skills: 'Skill 与技能市场',
  commands: '自定义斜杠命令',
  tools: '内置工具',
  terminal: '持久终端',
  computer: '桌面控制',
  browser: '浏览器控制',
  logs: '日志',
  'system-monitor': '系统监控',
  usage: '用量统计',
  context: '上下文引擎',
  rules: '规则引擎',
  hooks: '生命周期钩子',
  memory: '记忆引擎',
  safety: '安全与权限规则',
  voice: '语音识别',
  remote: '远程访问',
  migration: '数据迁移',
  workspaces: '工作台',
  im: 'IM 连接',
};

const GENERIC_OBJECT = { type: 'object', additionalProperties: true };

function ref(name) {
  return { $ref: `#/components/schemas/${name}` };
}

function arrayOf(schema) {
  return { type: 'array', items: schema };
}

const SCHEMAS = {
  Error: {
    type: 'object',
    required: ['error'],
    properties: { error: { type: 'string' } },
  },
  HealthResponse: {
    type: 'object',
    properties: {
      status: { type: 'string' },
      timestamp: { type: 'string', format: 'date-time' },
      services: arrayOf({ type: 'string' }),
      uptime: { type: 'number' },
      modules: { type: 'integer' },
      moduleStates: { type: 'object', additionalProperties: { type: 'string' } },
      agentReady: { type: 'boolean' },
    },
  },
  VersionResponse: {
    type: 'object',
    properties: {
      version: { type: 'string' },
      channel: { type: 'string' },
      buildDate: { type: 'string' },
      platform: { type: 'string' },
      arch: { type: 'string' },
      isAndroid: { type: 'boolean' },
    },
  },
  TaskItem: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      title: { type: 'string' },
      groupId: { type: 'string' },
      createdAt: { type: 'string' },
      updatedAt: { type: 'string' },
      active: { type: 'boolean' },
      sessionId: { type: 'string' },
      order: { type: 'number' },
    },
  },
  TaskGroup: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      expanded: { type: 'boolean' },
      taskCount: { type: 'integer' },
      source: { type: 'string', enum: ['folder', 'manual'] },
      dir: { type: 'string' },
      hidden: { type: 'boolean' },
    },
  },
  AgentMessage: {
    type: 'object',
    properties: {
      role: { type: 'string', enum: ['system', 'user', 'assistant', 'tool'] },
      content: { type: 'string' },
      messageId: { type: 'string' },
      timestamp: { type: 'string' },
      clientMessageId: { type: 'string' },
      attachments: arrayOf({ type: 'string' }),
      images: arrayOf({ type: 'string' }),
      toolCallId: { type: 'string' },
      name: { type: 'string' },
      isError: { type: 'boolean' },
      thinking: { type: 'string' },
    },
    additionalProperties: true,
  },
  TodoItem: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      text: { type: 'string' },
      status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
      priority: { type: 'string', enum: ['low', 'medium', 'high'] },
      createdAt: { type: 'string' },
      updatedAt: { type: 'string' },
    },
  },
  ContextFile: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      tokens: { type: 'integer' },
      reason: { type: 'string' },
      missing: { type: 'boolean' },
    },
  },
  TaskList: {
    type: 'object',
    properties: {
      groups: arrayOf(ref('TaskGroup')),
      tasks: arrayOf(ref('TaskItem')),
      page: GENERIC_OBJECT,
    },
  },
  TaskDetail: {
    type: 'object',
    properties: {
      task: ref('TaskItem'),
      messages: arrayOf(ref('AgentMessage')),
      todos: arrayOf(ref('TodoItem')),
      contextFiles: arrayOf(ref('ContextFile')),
      permissionMode: { type: 'string', enum: ['ask', 'auto', 'skip'] },
    },
  },
  SessionState: {
    type: 'object',
    properties: {
      sessionId: { type: 'string' },
      running: { type: 'boolean' },
      totalMessages: { type: 'integer' },
      newestIndex: { type: 'integer' },
      liveDraft: { type: ['object', 'null'], additionalProperties: true },
      pendingAsks: arrayOf(GENERIC_OBJECT),
      pendingConfirms: arrayOf(GENERIC_OBJECT),
      permissionMode: { type: 'string', enum: ['ask', 'auto', 'skip'] },
      lastRunStats: GENERIC_OBJECT,
    },
  },
  SessionList: {
    type: 'object',
    properties: { sessions: arrayOf(GENERIC_OBJECT) },
  },
  ProviderModel: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      model: { type: 'string' },
      thinking: GENERIC_OBJECT,
    },
    additionalProperties: true,
  },
  ProviderConfig: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      format: { type: 'string' },
      endpoint: { type: 'string' },
      apiKey: { type: 'string' },
      models: arrayOf(ref('ProviderModel')),
    },
    additionalProperties: true,
  },
  ProviderOverview: {
    type: 'object',
    properties: {
      providers: arrayOf(ref('ProviderConfig')),
      current: { type: 'string' },
    },
  },
  AgentItem: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      name: { type: 'string' },
      description: { type: 'string' },
      icon: { type: 'string' },
      avatarSeed: { type: 'string' },
      builtIn: { type: 'boolean' },
      default: { type: 'boolean' },
    },
  },
  AgentList: {
    type: 'object',
    properties: {
      agents: arrayOf(ref('AgentItem')),
      default: { type: 'string' },
    },
  },
  AutomationItem: {
    type: 'object',
    properties: {
      id: { type: 'string' },
      title: { type: 'string' },
      description: { type: 'string' },
      scheduleType: { type: 'string', enum: ['cron', 'once'] },
      cron: { type: 'string' },
      runAt: { type: 'string' },
      cwd: { type: 'string' },
      prompt: { type: 'string' },
      enabled: { type: 'boolean' },
      paused: { type: 'boolean' },
      nextRunAt: { type: 'string' },
      lastRunAt: { type: 'string' },
      createdAt: { type: 'string' },
    },
    additionalProperties: true,
  },
  AutomationList: {
    type: 'object',
    properties: { automations: arrayOf(ref('AutomationItem')) },
  },
  McpServer: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      status: { type: 'string', enum: ['connected', 'disconnected', 'error'] },
      toolCount: { type: 'integer' },
      enabled: { type: 'boolean' },
      transport: { type: 'string' },
    },
  },
  McpServerList: {
    type: 'object',
    properties: { servers: arrayOf(ref('McpServer')) },
  },
  McpTool: {
    type: 'object',
    properties: {
      server: { type: 'string' },
      name: { type: 'string' },
      title: { type: 'string' },
      description: { type: 'string' },
      inputSchema: GENERIC_OBJECT,
    },
    additionalProperties: true,
  },
  McpToolList: {
    type: 'object',
    properties: { tools: arrayOf(ref('McpTool')) },
  },
  VoiceStatus: {
    type: 'object',
    properties: {
      available: { type: 'boolean' },
      enabled: { type: 'boolean' },
      runtimeAvailable: { type: 'boolean' },
      platform: { type: 'string' },
      platformSupported: { type: 'boolean' },
      defaultModel: { type: 'string' },
      installed: arrayOf({ type: 'string' }),
      providerId: { type: 'string' },
    },
    additionalProperties: true,
  },
  RemoteStatus: {
    type: 'object',
    description: '远程访问状态快照（LAN / 隧道 / URL / 密码状态）',
    additionalProperties: true,
  },
  FilesystemEntry: {
    type: 'object',
    properties: {
      name: { type: 'string' },
      path: { type: 'string' },
      type: { type: 'string', enum: ['file', 'directory'] },
      size: { type: 'integer' },
      modifiedAt: { type: 'string' },
    },
    additionalProperties: true,
  },
  DirectoryListing: {
    type: 'object',
    properties: {
      path: { type: 'string' },
      root: { type: 'string' },
      entries: arrayOf(ref('FilesystemEntry')),
    },
  },
  InterpreterOption: {
    type: 'object',
    properties: {
      kind: { type: 'string' },
      label: { type: 'string' },
      path: { type: 'string' },
    },
    additionalProperties: true,
  },
  InterpreterList: {
    type: 'object',
    properties: { interpreters: arrayOf(ref('InterpreterOption')) },
  },
  TodoList: {
    type: 'object',
    properties: { todos: arrayOf(ref('TodoItem')) },
  },
  ContextSummary: {
    type: 'object',
    properties: {
      files: arrayOf(ref('ContextFile')),
      totalTokens: { type: 'integer' },
      maxTokens: { type: 'integer' },
    },
  },
};

const RESPONSE_SCHEMAS = {
  'GET /api/health': 'HealthResponse',
  'GET /api/version': 'VersionResponse',
  'GET /api/tasks': 'TaskList',
  'GET /api/tasks/:id': 'TaskDetail',
  'GET /api/session': 'SessionList',
  'GET /api/session/:id/state': 'SessionState',
  'GET /api/providers': 'ProviderOverview',
  'GET /api/agents': 'AgentList',
  'GET /api/automations': 'AutomationList',
  'GET /api/mcp/servers': 'McpServerList',
  'GET /api/mcp/tools': 'McpToolList',
  'GET /api/voice/status': 'VoiceStatus',
  'GET /api/remote/status': 'RemoteStatus',
  'GET /api/filesystem/list': 'DirectoryListing',
  'GET /api/terminal/interpreters': 'InterpreterList',
  'GET /api/todos/:sessionId': 'TodoList',
  'GET /api/sessions/:id/context': 'ContextSummary',
};

function parseSourceRoutes() {
  const routes = [];
  for (const relative of SOURCE_FILES) {
    const absolute = resolve(ROOT, relative);
    const source = readFileSync(absolute, 'utf8');
    const regex = /method:\s*'(GET|POST|PUT|PATCH|DELETE)',\s*pattern:\s*'([^']+)'/g;
    let match;
    while ((match = regex.exec(source)) !== null) {
      routes.push({ method: match[1], path: match[2], source: relative });
    }
  }
  return routes;
}

function parseDocRoutes() {
  const text = readFileSync(DOC_PATH, 'utf8');
  const lines = text.split(/\r?\n/);
  const routes = [];
  let inCodeBlock = false;

  for (const line of lines) {
    if (line.trim().startsWith('```')) {
      inCodeBlock = !inCodeBlock;
      continue;
    }
    if (inCodeBlock) continue;
    const trimmed = line.trim();
    if (!trimmed.startsWith('|')) continue;

    const cells = trimmed.split('|').map((cell) => cell.trim());
    // 首尾空单元格：['', method, path, auth, summary, '']
    if (cells.length < 5) continue;
    const method = cells[1].toUpperCase();
    if (!METHODS.has(method)) continue;

    const pathCell = cells[2];
    const codeSpan = /`([^`]+)`/.exec(pathCell);
    const rawPath = (codeSpan ? codeSpan[1] : pathCell).split('?')[0].trim();
    if (!rawPath.startsWith('/api/')) continue;

    const authCell = cells[3];
    const summary = cells[4] ?? '';
    routes.push({
      method,
      path: rawPath,
      auth: authCell !== '否',
      summary,
    });
  }
  return routes;
}

function keyOf(route) {
  return `${route.method} ${route.path}`;
}

function compareRoutes(sourceRoutes, docRoutes) {
  const sourceMap = new Map(sourceRoutes.map((route) => [keyOf(route), route]));
  const docMap = new Map(docRoutes.map((route) => [keyOf(route), route]));

  const missingInDoc = [...sourceMap.keys()].filter((key) => !docMap.has(key)).sort();
  const extraInDoc = [...docMap.keys()].filter((key) => !sourceMap.has(key)).sort();

  if (missingInDoc.length || extraInDoc.length) {
    const lines = [];
    if (missingInDoc.length) {
      lines.push('文档缺失（源码已注册）：');
      for (const key of missingInDoc) lines.push(`  - ${key}`);
    }
    if (extraInDoc.length) {
      lines.push('文档多余（源码未注册）：');
      for (const key of extraInDoc) lines.push(`  - ${key}`);
    }
    throw new Error(`路由表与源码不一致：\n${lines.join('\n')}`);
  }

  for (const [key, doc] of docMap) {
    const expectedAuth = !PUBLIC_ROUTES.has(key);
    if (doc.auth !== expectedAuth) {
      throw new Error(
        `路由鉴权标记不一致：${key}（文档 ${doc.auth ? '是' : '否'}，源码 ${expectedAuth ? '是' : '否'}）`,
      );
    }
  }

  return { sourceMap, docMap };
}

function toOpenApiPath(path) {
  return path.replace(/:([A-Za-z_][A-Za-z0-9_]*)/g, '{$1}');
}

function operationId(method, path) {
  const parts = path
    .replace(/^\/api\//, '')
    .split('/')
    .filter(Boolean)
    .map((segment) => {
      const param = /^:([A-Za-z_][A-Za-z0-9_]*)$/.exec(segment);
      const raw = param ? param[1] : segment;
      return raw
        .split(/[^A-Za-z0-9]+/)
        .filter(Boolean)
        .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
        .join('');
    });
  return `${method.toLowerCase()}${parts.join('')}`;
}

function pathParameters(path) {
  const params = [];
  const regex = /:([A-Za-z_][A-Za-z0-9_]*)/g;
  let match;
  while ((match = regex.exec(path)) !== null) {
    params.push({
      name: match[1],
      in: 'path',
      required: true,
      schema: { type: 'string' },
    });
  }
  return params;
}

function tagOf(path) {
  const segment = path.split('/')[2] ?? 'api';
  return TAG_DESCRIPTIONS[segment] ? segment : segment;
}

function buildOpenApi(docRoutes) {
  const paths = {};
  const operationIds = new Set();
  const usedTags = new Set();

  for (const route of docRoutes) {
    const key = keyOf(route);
    const openApiPath = toOpenApiPath(route.path);
    const tag = tagOf(route.path);
    usedTags.add(tag);

    let id = operationId(route.method, route.path);
    let suffix = 2;
    while (operationIds.has(id)) {
      id = `${operationId(route.method, route.path)}${suffix}`;
      suffix += 1;
    }
    operationIds.add(id);

    const auth = !PUBLIC_ROUTES.has(key);
    const isBinary = BINARY_ROUTES.has(key);
    const responseSchemaName = RESPONSE_SCHEMAS[key];

    const responses = {
      200: {
        description: '成功',
        content: isBinary
          ? {
              'application/octet-stream': {
                schema: { type: 'string', format: 'binary' },
              },
            }
          : {
              'application/json': {
                schema: responseSchemaName ? ref(responseSchemaName) : GENERIC_OBJECT,
              },
            },
      },
      400: {
        description: '请求参数错误',
        content: { 'application/json': { schema: ref('Error') } },
      },
      404: {
        description: '资源不存在',
        content: { 'application/json': { schema: ref('Error') } },
      },
      500: {
        description: '服务端异常',
        content: { 'application/json': { schema: ref('Error') } },
      },
    };
    if (auth) {
      responses[401] = {
        description: '未鉴权',
        content: { 'application/json': { schema: ref('Error') } },
      };
    }

    const operation = {
      operationId: id,
      tags: [tag],
      summary: route.summary || `${route.method} ${route.path}`,
      security: auth ? [{ bearerAuth: [] }] : [],
      parameters: pathParameters(route.path),
      responses,
    };

    if (route.method === 'POST' || route.method === 'PUT' || route.method === 'PATCH') {
      operation.requestBody = {
        required: false,
        content: { 'application/json': { schema: GENERIC_OBJECT } },
      };
    }

    paths[openApiPath] = {
      ...(paths[openApiPath] ?? {}),
      [route.method.toLowerCase()]: operation,
    };
  }

  const tags = [...usedTags].sort().map((name) => ({
    name,
    description: TAG_DESCRIPTIONS[name] ?? name,
  }));

  return {
    openapi: '3.1.0',
    info: {
      title: 'MOSS API',
      version: '1.0.0',
      description:
        'MOSS REST API（OpenAPI 3.1）。由 docs/frontend-backend-api.md 的路由表与源码注册自动生成；' +
        'Web API 规范见 docs/web-api.md。',
    },
    servers: [
      {
        url: 'http://127.0.0.1:7766',
        description: '本机默认地址；实际端口以服务实际监听为准',
      },
    ],
    tags,
    paths,
    components: {
      securitySchemes: {
        bearerAuth: {
          type: 'http',
          scheme: 'bearer',
          description: 'config.security.authToken；为空时无需鉴权',
        },
      },
      schemas: SCHEMAS,
    },
  };
}

function main() {
  const sourceRoutes = parseSourceRoutes();
  const docRoutes = parseDocRoutes();
  compareRoutes(sourceRoutes, docRoutes);

  const openapi = buildOpenApi(docRoutes);
  writeFileSync(OUT_PATH, `${JSON.stringify(openapi, null, 2)}\n`, 'utf8');

  const operations = Object.values(openapi.paths).reduce(
    (sum, pathItem) => sum + Object.keys(pathItem).length,
    0,
  );
  console.log(`[openapi] source routes: ${sourceRoutes.length}`);
  console.log(`[openapi] doc routes: ${docRoutes.length}`);
  console.log(`[openapi] operations: ${operations}`);
  console.log(`[openapi] wrote ${OUT_PATH}`);
}

try {
  main();
} catch (error) {
  console.error(`[openapi] ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
