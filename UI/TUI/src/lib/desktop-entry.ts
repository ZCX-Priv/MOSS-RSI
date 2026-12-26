// UI/TUI/src/lib/desktop-entry.ts
/**
 * 面向 Linux “用默认处理器打开”路径的最小 XDG desktop-entry 支持。
 * 通用 `xdg-open` 路径执行条目的 `Exec` 时不带 `Terminal=true` 包装，
 * 因此像 `vim.desktop` 这样的终端应用会以 TUI 的非 tty stdio 启动并立即退出。
 * 本模块提供缺失的部分：
 *
 * - 在 XDG 数据目录中按 desktop-file ID（`vim.desktop`）定位条目，
 *   包括旧式 `vendor-app.desktop` → `vendor/app.desktop` 形式；
 * - 解析 `[Desktop Entry]` 组（`Exec`、`Terminal`、`Hidden`、
 *   `TryExec`、`Name`、`Path`），忽略 `[Desktop Action …]` 组；
 * - 为一个目标路径展开 Exec 字段码（`%f`/`%F`/`%u`/`%U`、
 *   `%%`、`%c`、`%k`；`%i` 被丢弃，因为终端应用没有图标）。
 *
 * 刻意比完整 desktop-entry 规范更窄：未知字段码和格式错误的引号
 * 返回 `undefined`，调用方回退到 `xdg-open` 而不是猜测。
 */
import { statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

/** 一个解析后的 `[Desktop Entry]` 组。 */
export interface DesktopEntry {
  readonly id: string;
  readonly path: string;
  readonly exec: string;
  readonly terminal: boolean;
  readonly hidden: boolean;
  readonly name?: string;
  readonly tryExec?: string;
  readonly workingDirectory?: string;
}

const DEFAULT_DATA_DIRS = '/usr/local/share:/usr/share';

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** 反转义 desktop-entry 字符串转义序列（`\s`、`\n`、`\t`、`\r`、`\\`）。 */
function unescapeDesktopValue(value: string): string {
  let out = '';
  for (let i = 0; i < value.length; i++) {
    const ch = value[i]!;
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = value[i + 1];
    if (next === undefined) {
      out += '\\';
      continue;
    }
    i++;
    switch (next) {
      case 's':
        out += ' ';
        break;
      case 'n':
        out += '\n';
        break;
      case 't':
        out += '\t';
        break;
      case 'r':
        out += '\r';
        break;
      default:
        out += next;
        break;
    }
  }
  return out;
}

/** 优先选择 `Name[locale]`（带语言回退），其次是非本地化的 Name。 */
function localizedName(
  values: Map<string, string>,
  locale: string | undefined,
): string | undefined {
  const fallback = values.get('Name');
  if (locale === undefined || locale.trim() === '') return fallback;
  const base = locale.trim().split('.')[0];
  if (base === undefined || base === '') return fallback;
  const normalized = base.replace('-', '_');
  const language = normalized.split('_')[0];
  for (const candidate of [normalized, normalized.replace('_', '-'), language]) {
    if (candidate === undefined || candidate === '') continue;
    const value = values.get(`Name[${candidate}]`);
    if (value !== undefined && value !== '') return value;
  }
  return fallback;
}

/**
 * 解析 desktop 文件的 `[Desktop Entry]` 组。当该组缺失
 * 或没有 `Exec=` 行时返回 undefined（带 Exec 的隐藏条目
 * 仍会返回；调用方检查 {@link DesktopEntry.hidden}）。`locale`
 * 为 `%c` 字段码选择 `Name[locale]` 变体。
 */
export function parseDesktopEntry(
  text: string,
  id: string,
  path: string,
  locale: string | undefined = process.env.LC_ALL ?? process.env.LC_MESSAGES ?? process.env.LANG,
): DesktopEntry | undefined {
  const values = new Map<string, string>();
  let inEntry = false;
  let foundEntry = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '' || line.startsWith('#')) continue;
    if (line.startsWith('[') && line.endsWith(']')) {
      const group = line.slice(1, -1);
      if (group === 'Desktop Entry') {
        inEntry = true;
        foundEntry = true;
        continue;
      }
      if (inEntry) break;
      continue;
    }
    if (!inEntry) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    values.set(line.slice(0, eq).trim(), unescapeDesktopValue(line.slice(eq + 1).trim()));
  }
  if (!foundEntry) return undefined;
  const exec = values.get('Exec') ?? '';
  if (exec === '') return undefined;
  const name = localizedName(values, locale);
  const tryExec = values.get('TryExec');
  const workingDirectory = values.get('Path');
  return {
    id,
    path,
    exec,
    terminal: (values.get('Terminal') ?? '').trim().toLowerCase() === 'true',
    hidden: (values.get('Hidden') ?? '').trim().toLowerCase() === 'true',
    ...(name === undefined ? {} : { name }),
    ...(tryExec === undefined ? {} : { tryExec }),
    ...(workingDirectory === undefined || workingDirectory === '' ? {} : { workingDirectory }),
  };
}

/**
 * 将 desktop 文件 ID 解析为 `$XDG_DATA_HOME` /
 * `$XDG_DATA_DIRS` 下的路径。包含路径分隔符或 `..` 的 ID 会被拒绝，
 * 因此来自 `xdg-mime` 的值无法逃出 applications 目录。
 */
export function findDesktopEntry(
  id: string,
  env: NodeJS.ProcessEnv = process.env,
): string | undefined {
  const trimmed = id.trim();
  if (trimmed === '' || trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..'))
    return undefined;
  const names = trimmed.endsWith('.desktop') ? [trimmed] : [trimmed, `${trimmed}.desktop`];
  const candidates: string[] = [];
  for (const name of names) {
    candidates.push(name);
    if (name.includes('-')) candidates.push(name.replace('-', '/'), name.replace(/-/g, '/'));
  }
  const dataHome =
    env.XDG_DATA_HOME?.trim() || join(env.HOME?.trim() || homedir(), '.local', 'share');
  const dataDirs = (env.XDG_DATA_DIRS?.trim() || DEFAULT_DATA_DIRS).split(':');
  for (const root of [dataHome, ...dataDirs]) {
    if (root === '') continue;
    for (const candidate of candidates) {
      const path = join(root, 'applications', candidate);
      if (isFile(path)) return path;
    }
  }
  return undefined;
}

/**
 * 将 Exec 行拆分为 token。处理 desktop-entry 的引号子集：
 * 双引号将参数分组，反斜杠转义下一个字符；
 * 单引号是普通字符，符合规范。
 */
function tokenizeExec(exec: string): string[] | undefined {
  const tokens: string[] = [];
  let current = '';
  let quoted = false;
  let hasToken = false;
  for (let i = 0; i < exec.length; i++) {
    const ch = exec[i]!;
    if (quoted) {
      if (ch === '\\') {
        const next = exec[i + 1];
        if (next === undefined) return undefined;
        i++;
        current += next;
      } else if (ch === '"') {
        quoted = false;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
      hasToken = true;
      continue;
    }
    if (ch === ' ' || ch === '\t') {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }
    if (ch === '\\') {
      const next = exec[i + 1];
      if (next === undefined) {
        current += '\\';
      } else {
        i++;
        current += next;
      }
      hasToken = true;
      continue;
    }
    current += ch;
    hasToken = true;
  }
  if (quoted) return undefined;
  if (hasToken) tokens.push(current);
  return tokens;
}

interface ExpandState {
  replaced: boolean;
}

/** 展开一个 Exec token；undefined 表示"不支持，回退"。 */
function expandToken(
  token: string,
  target: string,
  uri: string,
  entry: DesktopEntry,
  state: ExpandState,
): string | undefined {
  let out = '';
  for (let i = 0; i < token.length; i++) {
    const ch = token[i]!;
    if (ch !== '%') {
      out += ch;
      continue;
    }
    const code = token[i + 1];
    if (code === undefined) return undefined;
    i++;
    switch (code) {
      case '%':
        out += '%';
        break;
      case 'f':
      case 'F':
        out += target;
        state.replaced = true;
        break;
      case 'u':
      case 'U':
        out += uri;
        state.replaced = true;
        break;
      case 'c':
        out += entry.name ?? '';
        state.replaced = true;
        break;
      case 'k':
        out += entry.path;
        break;
      case 'i':
        state.replaced = true;
        break;
      // 已弃用的字段代码会被丢弃，而不是按字面执行。
      case 'd':
      case 'D':
      case 'n':
      case 'N':
      case 'v':
      case 'm':
        break;
      default:
        return undefined;
    }
  }
  return out;
}

/**
 * 为一个目标展开 desktop 条目的 `Exec` 行。遵循通用的
 * `xdg-open` 路径，仅当未发生文件、URL、`%c` 或 `%i`
 * 替换时才追加目标。对于格式错误的引号或
 * 未知字段码返回 undefined，以便调用方回退到 `xdg-open`。
 */
export function expandExec(
  exec: string,
  target: string,
  entry: DesktopEntry,
): string[] | undefined {
  const tokens = tokenizeExec(exec);
  if (tokens === undefined) return undefined;
  const uri = pathToFileURL(target).href;
  const state: ExpandState = { replaced: false };
  const argv: string[] = [];
  for (const token of tokens) {
    const expanded = expandToken(token, target, uri, entry, state);
    if (expanded === undefined) return undefined;
    if (expanded !== '' || token === '') argv.push(expanded);
  }
  if (!state.replaced) argv.push(target);
  return argv.length === 0 ? undefined : argv;
}
