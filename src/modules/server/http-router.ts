// src/modules/server/http-router.ts
// HTTP 路由装配：匹配、鉴权、请求体解析、分发。
// 路由匹配使用按路径段构建的 Trie（静态段 Map + 参数段），替代 190 条路由线性正则扫描；
// 匹配顺序保持「静态段优先于参数段」，避免参数路由抢占具体静态路由。

import { t } from '../../core/i18n';
import type { ConfigService, Logger } from '../../core/types';
import { type StaticAssets } from './static-assets';
import type { HttpRequest, HttpResponse, Route, RouteHandler } from './types';

interface CompiledRoute {
  method: string;
  pattern: string;
  /** 参数名列表 */
  paramNames: string[];
  handler: RouteHandler;
  auth: boolean;
}

interface TrieNode {
  staticChildren: Map<string, TrieNode>;
  paramChild: TrieNode | null;
  paramName: string | null;
  /** method → route（同一路径可注册多个方法） */
  handlers: Map<string, CompiledRoute>;
}

function createTrieNode(): TrieNode {
  return {
    staticChildren: new Map(),
    paramChild: null,
    paramName: null,
    handlers: new Map(),
  };
}

interface MatchedRoute {
  route: CompiledRoute;
  params: Record<string, string>;
}

export class HttpRouter {
  private readonly routes: CompiledRoute[] = [];
  private readonly trie: TrieNode = createTrieNode();
  private readonly config: ConfigService;
  private readonly logger: Logger;
  private readonly assets: StaticAssets;

  constructor(config: ConfigService, logger: Logger, assets: StaticAssets) {
    this.config = config;
    this.logger = logger;
    this.assets = assets;
  }

  addRoute(route: Route): void {
    const { paramNames, segments } = compilePattern(route.pattern);
    const method = route.method.toUpperCase();
    const compiled: CompiledRoute = {
      method,
      pattern: route.pattern,
      paramNames,
      handler: route.handler,
      auth: route.auth,
    };
    this.routes.push(compiled);

    let node = this.trie;
    for (const segment of segments) {
      if (segment.kind === 'static') {
        const value = segment.value ?? '';
        let child = node.staticChildren.get(value);
        if (!child) {
          child = createTrieNode();
          node.staticChildren.set(value, child);
        }
        node = child;
      } else {
        if (!node.paramChild) {
          node.paramChild = createTrieNode();
          node.paramName = segment.name ?? null;
        }
        node = node.paramChild;
      }
    }
    if (!node.handlers.has(method)) node.handlers.set(method, compiled);

    if (this.logger.isLevelEnabled?.('debug') ?? this.logger.getLevel() === 'debug') {
      this.logger.debug(t('server.routeRegistered', { method, pattern: route.pattern }));
    }
  }

  /**
   * 处理请求。返回 Response 对象供 Bun.serve fetch 回调使用。
   */
  async handle(
    method: string,
    url: string,
    headers: Record<string, string>,
    body: string,
  ): Promise<{
    status: number;
    headers: Record<string, string>;
    body: unknown;
  }> {
    const methodUpper = method.toUpperCase();
    const urlObj = parseUrl(url);
    const path = urlObj.pathname;

    // API 请求不进入静态资源分支（旧实现每次先 await tryServe 再判 /api/，多一次异步跳转）
    if (path.startsWith('/api/')) {
      return await this.handleApi(methodUpper, url, path, urlObj.query, headers, body);
    }

    // 1. 静态资源
    const asset = await this.assets.tryServe(path);
    if (asset) {
      return asset;
    }

    // 2. 根路径 / SPA fallback
    if (path === '/' || path === '') {
      const indexAsset = await this.assets.tryServe('/');
      if (indexAsset) return indexAsset;
      return {
        status: 200,
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
        body: '<html><body><h1>MOSS</h1><p>WebUI not built. Run <code>npm run build:webui</code>.</p></body></html>',
      };
    }

    return {
      status: 404,
      headers: { 'Content-Type': 'application/json' },
      body: { error: 'Not Found', path },
    };
  }

  /** Trie 匹配：静态段优先，匹配失败回溯参数段；返回首个完整匹配 */
  private matchRoute(method: string, path: string): MatchedRoute | null {
    const segments = path.split('/').filter((s) => s !== '');
    const paramValues: string[] = [];
    const match = this.matchNode(this.trie, segments, 0, method, paramValues);
    if (!match) return null;
    const params: Record<string, string> = {};
    const names = match.route.paramNames;
    for (let i = 0; i < names.length; i++) {
      const raw = paramValues[i] ?? '';
      try {
        params[names[i]] = decodeURIComponent(raw);
      } catch {
        // 非法编码交给调用方返回 400
        throw new URIError('Invalid URL encoding in path parameter');
      }
    }
    return { route: match.route, params };
  }

  private matchNode(
    node: TrieNode,
    segments: string[],
    index: number,
    method: string,
    paramValues: string[],
  ): { route: CompiledRoute } | null {
    if (index === segments.length) {
      const route = node.handlers.get(method);
      return route ? { route } : null;
    }
    const segment = segments[index];
    // 静态优先
    const staticChild = node.staticChildren.get(segment);
    if (staticChild) {
      const matched = this.matchNode(staticChild, segments, index + 1, method, paramValues);
      if (matched) return matched;
    }
    // 参数段回溯
    if (node.paramChild) {
      paramValues.push(segment);
      const matched = this.matchNode(node.paramChild, segments, index + 1, method, paramValues);
      if (matched) return matched;
      paramValues.pop();
    }
    return null;
  }

  private async handleApi(
    method: string,
    url: string,
    path: string,
    query: Record<string, string>,
    headers: Record<string, string>,
    rawBody: string,
  ): Promise<{ status: number; headers: Record<string, string>; body: unknown }> {
    // 请求体大小上限，防止内存耗尽（DoS）
    // 16MB：为「粘贴图片转附件」的 base64 载荷留出空间（原图上限约 12MB）
    const MAX_BODY_BYTES = 16 * 1024 * 1024;
    if (rawBody.length > MAX_BODY_BYTES) {
      return {
        status: 413,
        headers: { 'Content-Type': 'application/json' },
        body: { error: 'Request body too large' },
      };
    }

    let matched: MatchedRoute | null;
    try {
      matched = this.matchRoute(method, path);
    } catch {
      return {
        status: 400,
        headers: { 'Content-Type': 'application/json' },
        body: { error: 'Invalid URL encoding in path parameter' },
      };
    }
    if (!matched) {
      return {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
        body: { error: 'API endpoint not found', path, method },
      };
    }

    const { route, params } = matched;
    // 鉴权：纯同步比较，避免每个请求多一次 Promise/await
    if (route.auth && !this.checkAuth(headers)) {
      return {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
        body: { error: 'Unauthorized' },
      };
    }

    const body = parseBody(rawBody, headers['content-type'] ?? '');
    const req: HttpRequest = {
      method,
      // 必须保留完整 URL（含 query）：memory/rules/hooks 等路由通过 new URL(req.url) 读取查询参数，
      // 只传 pathname 会让 cwd/scope/origin/q 等过滤条件全部失效。
      url,
      path,
      query,
      headers,
      body,
      rawBody,
    };

    try {
      const resp: HttpResponse = await route.handler(req, params);
      return {
        status: resp.status,
        headers: { 'Content-Type': 'application/json', ...(resp.headers ?? {}) },
        body: resp.body,
      };
    } catch (err) {
      this.logger.error(t('server.routeHandlerError', { method, path }), {
        error: err instanceof Error ? err.message : String(err),
      });
      return {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
        body: { error: err instanceof Error ? err.message : 'Internal Server Error' },
      };
    }
  }

  private checkAuth(headers: Record<string, string>): boolean {
    const cfg = this.config.getAppConfig();
    if (!cfg.security.authToken) return true; // 未设置 token 时无需鉴权
    const auth = headers['authorization'] ?? '';
    const token = auth.startsWith('Bearer ') ? auth.slice(7) : auth;
    return token === cfg.security.authToken;
  }
}

interface PatternSegment {
  kind: 'static' | 'param';
  value?: string;
  name?: string;
}

function compilePattern(pattern: string): { paramNames: string[]; segments: PatternSegment[] } {
  const paramNames: string[] = [];
  const segments: PatternSegment[] = [];
  for (const raw of pattern.split('/')) {
    if (raw === '') continue;
    if (raw.startsWith(':') && raw.length > 1) {
      const name = raw.slice(1);
      paramNames.push(name);
      segments.push({ kind: 'param', name });
    } else {
      segments.push({ kind: 'static', value: raw });
    }
  }
  return { paramNames, segments };
}

interface ParsedUrl {
  pathname: string;
  query: Record<string, string>;
}

function parseUrl(url: string): ParsedUrl {
  // 快路径：无 query 且是纯路径（本地 API/静态请求最常见）时免去 URL 解析
  if (!url.includes('?')) {
    try {
      const u = new URL(url, 'http://localhost');
      return { pathname: u.pathname, query: {} };
    } catch {
      return { pathname: url.split('?')[0] ?? '/', query: {} };
    }
  }
  try {
    const u = new URL(url, 'http://localhost');
    const query: Record<string, string> = {};
    u.searchParams.forEach((v, k) => {
      query[k] = v;
    });
    return { pathname: u.pathname, query };
  } catch {
    const [path, qs] = url.split('?');
    const query: Record<string, string> = {};
    if (qs) {
      for (const pair of qs.split('&')) {
        const [k, v] = pair.split('=');
        if (k) query[decodeURIComponent(k)] = decodeURIComponent(v ?? '');
      }
    }
    return { pathname: path, query };
  }
}

function parseBody(raw: string, contentType: string): unknown {
  if (!raw) return null;
  if (contentType.includes('application/json')) {
    try {
      return JSON.parse(raw);
    } catch {
      return null;
    }
  }
  // 其他 content-type 直接返回原始字符串
  return raw;
}
