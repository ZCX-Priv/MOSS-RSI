// UI/TUI/src/api/http.ts
// MOSS HTTP 客户端：Bearer 鉴权、超时、JSON 编解码、错误归一化。
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { mossDataDir } from '../store/prefs';

/** 后端发现结果。 */
export interface MossBackendTarget {
  readonly baseUrl: string;
  readonly port: number;
  readonly token: string;
}

/** 读取 ~/.moss/moss.pid 的端口（不存在/损坏返回 undefined）。 */
function readBackendPort(): number | undefined {
  const path = join(mossDataDir(), 'moss.pid');
  if (!existsSync(path)) return undefined;
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { port?: unknown };
    return typeof parsed.port === 'number' && Number.isInteger(parsed.port) && parsed.port > 0
      ? parsed.port
      : undefined;
  } catch {
    return undefined;
  }
}

/** 读取 ~/.moss/config/config.json 的 security.authToken（空 = 不鉴权）。 */
function readAuthToken(): string {
  const path = join(mossDataDir(), 'config', 'config.json');
  if (!existsSync(path)) return '';
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as { security?: { authToken?: unknown } };
    return typeof parsed.security?.authToken === 'string' ? parsed.security.authToken : '';
  } catch {
    return '';
  }
}

/** 解析 `--api` 参数或自动发现后端地址。 */
export function resolveBackendTarget(apiArg?: string): MossBackendTarget | undefined {
  const explicit = apiArg?.trim();
  if (explicit) {
    try {
      const url = new URL(explicit);
      const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
      return { baseUrl: `${url.protocol}//${url.host}`, port, token: readAuthToken() };
    } catch {
      return undefined;
    }
  }
  const port = readBackendPort();
  if (port === undefined) return undefined;
  return { baseUrl: `http://127.0.0.1:${port}`, port, token: readAuthToken() };
}

/** HTTP 错误（带状态码与后端错误体）。 */
class MossHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
    message: string,
  ) {
    super(message);
    this.name = 'MossHttpError';
  }
}

/** 一次请求的可选参数。 */
interface MossRequestOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly query?: Readonly<Record<string, string | number | boolean | undefined>>;
}

/** MOSS REST 客户端。 */
export class MossHttpClient {
  readonly baseUrl: string;
  private readonly token: string;

  constructor(target: MossBackendTarget) {
    this.baseUrl = target.baseUrl;
    this.token = target.token;
  }

  private headers(): Record<string, string> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    return headers;
  }

  private url(path: string, query?: MossRequestOptions['query']): string {
    const url = new URL(`${this.baseUrl}${path}`);
    if (query !== undefined) {
      for (const [key, value] of Object.entries(query)) {
        if (value !== undefined) url.searchParams.set(key, String(value));
      }
    }
    return url.toString();
  }

  /** 发起请求并解析 JSON。 */
  async request<T>(
    method: string,
    path: string,
    body?: unknown,
    options: MossRequestOptions = {},
  ): Promise<T> {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), options.timeoutMs ?? 30_000);
    const signal = options.signal
      ? AbortSignal.any([options.signal, controller.signal])
      : controller.signal;
    try {
      const response = await fetch(this.url(path, options.query), {
        method,
        headers: this.headers(),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal,
      });
      const text = await response.text();
      if (!response.ok) {
        throw new MossHttpError(
          response.status,
          text,
          `${method} ${path} > HTTP ${response.status}`,
        );
      }
      if (text.trim() === '') return undefined as T;
      return JSON.parse(text) as T;
    } finally {
      clearTimeout(timeout);
    }
  }

  get<T>(path: string, options?: MossRequestOptions): Promise<T> {
    return this.request<T>('GET', path, undefined, options);
  }

  post<T>(path: string, body?: unknown, options?: MossRequestOptions): Promise<T> {
    return this.request<T>('POST', path, body, options);
  }

  put<T>(path: string, body?: unknown, options?: MossRequestOptions): Promise<T> {
    return this.request<T>('PUT', path, body, options);
  }

  patch<T>(path: string, body?: unknown, options?: MossRequestOptions): Promise<T> {
    return this.request<T>('PATCH', path, body, options);
  }

  delete<T>(path: string, options?: MossRequestOptions): Promise<T> {
    return this.request<T>('DELETE', path, undefined, options);
  }

  /** 健康检查（返回是否可达且关键模块已就绪）。 */
  async healthy(): Promise<boolean> {
    try {
      const response = await fetch(this.url('/api/health'), {
        headers: this.headers(),
        signal: AbortSignal.timeout(1500),
      });
      if (!response.ok) return false;
      // 端口监听早于 agent 等关键模块注册：agentReady=false 时继续等待（旧后端无字段按可用处理）
      try {
        const data = (await response.json()) as { agentReady?: unknown };
        if (data && data.agentReady === false) return false;
      } catch {
        // 非 JSON 健康响应：按 HTTP 状态判定
      }
      return true;
    } catch {
      return false;
    }
  }
}
