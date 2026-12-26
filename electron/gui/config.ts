// electron/gui/config.ts
// 读取 ~/.moss/config/config.json 的运行期配置（端口 / token / 绑定策略）。
// 只读，不写回；配置变更通过 fs.watch 防抖刷新。

import { existsSync, type FSWatcher, readFileSync, watch } from 'node:fs';
import { join } from 'node:path';

/** MOSS 界面生效语言（config.server.locale，仅 zh/en） */
export type GuiLocale = 'zh' | 'en';

interface MossRuntimeConfig {
  port: number;
  host: string;
  bindLocalhostOnly: boolean;
  token: string;
  locale: GuiLocale;
}

function normalizeLocale(value: unknown): GuiLocale {
  return typeof value === 'string' && value.trim().toLowerCase().startsWith('en') ? 'en' : 'zh';
}

/**
 * 读取 `<dataDir>/config/config.json` 的 server.locale（不依赖 GuiConfig，可在 app ready 前调用）。
 * 缺失、非法或异常时默认中文。
 */
export function readStoredLocale(dataDir: string): GuiLocale {
  const configPath = join(dataDir, 'config', 'config.json');
  if (!existsSync(configPath)) return 'zh';
  try {
    const raw: unknown = JSON.parse(readFileSync(configPath, 'utf8'));
    if (!isRecord(raw)) return 'zh';
    const server = isRecord(raw.server) ? raw.server : null;
    return normalizeLocale(server?.locale);
  } catch {
    return 'zh';
  }
}

interface GuiConfigOptions {
  dataDir: string;
  fallbackPort?: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readConfig(dataDir: string, fallbackPort: number): MossRuntimeConfig {
  const configPath = join(dataDir, 'config', 'config.json');
  const fallback: MossRuntimeConfig = {
    port: fallbackPort,
    host: '127.0.0.1',
    bindLocalhostOnly: true,
    token: '',
    locale: 'zh',
  };
  if (!existsSync(configPath)) return fallback;

  try {
    const raw: unknown = JSON.parse(readFileSync(configPath, 'utf8'));
    if (!isRecord(raw)) return fallback;

    const server = isRecord(raw.server) ? raw.server : null;
    const security = isRecord(raw.security) ? raw.security : null;

    const rawPort = server?.port;
    const port =
      typeof rawPort === 'number' && Number.isInteger(rawPort) && rawPort > 0 && rawPort <= 65535
        ? rawPort
        : fallbackPort;

    const rawHost = server?.host;
    const host = typeof rawHost === 'string' && rawHost.trim() ? rawHost.trim() : '127.0.0.1';

    const rawBind = security?.bindLocalhostOnly;
    const bindLocalhostOnly = typeof rawBind === 'boolean' ? rawBind : true;

    const rawToken = security?.authToken;
    const token = typeof rawToken === 'string' ? rawToken.trim() : '';

    const locale = normalizeLocale(server?.locale);

    return { port, host, bindLocalhostOnly, token, locale };
  } catch {
    return fallback;
  }
}

export class GuiConfig {
  private readonly dataDir: string;
  private readonly fallbackPort: number;
  private current: MossRuntimeConfig;
  private watcher: FSWatcher | null = null;
  private debounce: NodeJS.Timeout | null = null;
  private readonly onChange: (() => void) | undefined;

  constructor(options: GuiConfigOptions, onChange?: () => void) {
    this.dataDir = options.dataDir;
    this.fallbackPort = options.fallbackPort ?? 7766;
    this.onChange = onChange;
    this.current = readConfig(this.dataDir, this.fallbackPort);
  }

  get(): MossRuntimeConfig {
    return this.current;
  }

  getPort(): number {
    return this.current.port;
  }

  getToken(): string {
    return this.current.token;
  }

  getLocale(): GuiLocale {
    return this.current.locale;
  }

  /** 重新读盘（401 重试、配置热更新时调用）。 */
  refresh(): MossRuntimeConfig {
    this.current = readConfig(this.dataDir, this.fallbackPort);
    return this.current;
  }

  /** 监听配置目录；config.json 变更 300ms 防抖后刷新。 */
  watch(): void {
    if (this.watcher) return;
    const configDir = join(this.dataDir, 'config');
    if (!existsSync(configDir)) return;
    try {
      this.watcher = watch(configDir, { persistent: false }, (_event, filename) => {
        if (filename && String(filename) !== 'config.json') return;
        if (this.debounce) clearTimeout(this.debounce);
        this.debounce = setTimeout(() => {
          this.debounce = null;
          this.refresh();
          this.onChange?.();
        }, 300);
      });
    } catch {
      // 配置监听失败不影响运行
    }
  }

  dispose(): void {
    if (this.debounce) {
      clearTimeout(this.debounce);
      this.debounce = null;
    }
    this.watcher?.close();
    this.watcher = null;
  }
}
