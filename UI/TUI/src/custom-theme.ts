// UI/TUI/src/custom-theme.ts
/**
 * MOSS 的用户自定义颜色主题。
 *
 * 主题是位于 `~/.moss/tui/themes/<name>.json` 的 JSON 文件：
 *
 * ```json
 * { "name": "sakura", "displayName": "Sakura Pink", "base": "dark",
 *   "colors": { "accent": "#FF9EC7", "text": "#E8E6E0" } }
 * ```
 *
 * `base` 为必填（`light`/`dark`/`dark-ansi`），用于选择文件所覆盖的内置
 * 调色板；`colors` 包含 Theme 键的子集。`name`
 * 默认为文件名；`displayName` 默认为 `name`。
 *
 * 校验按 key 尽力而为：未知键和非法颜色值
 * 会跳过并在 stderr 输出警告，绝不致命；JSON 格式错误
 * 或 `base` 非法的文件会被整体跳过（同样给出警告）。
 * 可接受的颜色值形式（与内置调色板及
 * Ink 颜色引擎使用的形式相同）：`#rgb`、`#rrggbb`、`#rrggbbaa`、`rgb(r,g,b)`、
 * `ansi256(n)` 以及 16 个 `ansi:` 名称。
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DATA_DIR } from './lib/paths';
import {
  AUTO_THEME_NAME,
  getTheme,
  isBuiltInThemeName,
  isRetiredThemeKey,
  isThemeColorKey,
  normalizeThemeKey,
  type Theme,
  type ThemeColorKey,
} from './theme';

/** 用户主题可覆盖的基础调色板。 */
const THEME_BASE_NAMES = [
  'light',
  'dark',
  'dark-ansi',
  ] as const;
export type ThemeBase = (typeof THEME_BASE_NAMES)[number];

/** 用户主题文件所在目录（~/.moss/tui/themes）。 */
const CUSTOM_THEME_DIR = join(DATA_DIR, 'themes');

/** 已校验的用户主题文件。`colors` 仅携带被接受的覆盖项。 */
export type CustomThemeSpec = {
  /** 稳定 id：文件的 `name` 字段，省略时为文件名（去掉 .json）。 */
  name: string;
  /** 供选择器使用的人类可读标签；默认为 `name`。 */
  displayName: string;
  /** 此主题所覆盖的内置调色板。 */
  base: ThemeBase;
  /** 已验证的 Theme 键覆盖（基础调色板的子集）。 */
  colors: Partial<Theme>;
  /** 不含 .json 的底层文件名——磁盘加载键。 */
  file: string;
};

// #rgb / #rrggbb / #rrggbbaa
const HEX_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
// rgb(r,g,b)——内置 truecolor 调色板的存储形式
const RGB_RE = /^rgb\(\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*\)$/;
// ansi256(n) —— 受 Ink 颜色引擎支持
const ANSI256_RE = /^ansi256\(\s*(\d{1,3})\s*\)$/;
// 16 个标准 ANSI 名称（dark-ansi 调色板的存储形式）
const ANSI_NAMES = new Set([
  'ansi:black',
  'ansi:red',
  'ansi:green',
  'ansi:yellow',
  'ansi:blue',
  'ansi:magenta',
  'ansi:cyan',
  'ansi:white',
  'ansi:blackBright',
  'ansi:redBright',
  'ansi:greenBright',
  'ansi:yellowBright',
  'ansi:blueBright',
  'ansi:magentaBright',
  'ansi:cyanBright',
  'ansi:whiteBright',
]);

/** 已解析的自定义调色板，以主题名为键（绝不缓存失败结果）。 */
const cache = new Map<string, Theme>();

/**
 * `spec.name` → 加载键（文件名），使 `name` 字段与文件名
 * 不同的主题仍可解析（MOSS_TUI_THEME、/theme、持久化都
 * 使用显示名称）。在首次名称未命中时惰性填充。
 */
const nameIndex = new Map<string, string>();
let nameIndexed = false;

/** 某个值是否指定了三个内置覆盖层调色板之一。 */
function isThemeBase(value: unknown): value is ThemeBase {
  return typeof value === 'string' && THEME_BASE_NAMES.includes(value as ThemeBase);
}

/** 某值是否为规范或已弃用的 Theme 输入键。 */
function isThemeKey(value: unknown): value is ThemeColorKey {
  return isThemeColorKey(value);
}

/**
 * 名称是否可安全用作文件名（不含路径分隔符或点
 * 遍历）。主题名是来自 MOSS_TUI_THEME 和 /theme 的用户输入，因此
 * 它们绝不能逃出主题目录。
 */
export function isSafeThemeName(name: string): boolean {
  return (
    name.length > 0 && name !== '.' && name !== '..' && !name.includes('/') && !name.includes('\\')
  );
}

/**
 * 判断一个值是否为可接受的颜色字符串：#rgb/#rrggbb/#rrggbbaa、
 * rgb(r,g,b)、ansi256(n) 或 16 个 ansi: 名称之一 —— 与
 * 内置调色板和 Ink 颜色引擎接受的格式相同。
 * @param value - 候选颜色值。
 * @returns 当该值是格式良好的颜色字符串时为 True。
 */
function isValidThemeColor(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  if (HEX_RE.test(value)) return true;
  const rgb = RGB_RE.exec(value);
  if (rgb !== null) {
    return rgb.slice(1).every((channel) => Number(channel) <= 255);
  }
  const ansi = ANSI256_RE.exec(value);
  if (ansi !== null) return Number(ansi[1]) <= 255;
  return ANSI_NAMES.has(value);
}

function warn(message: string): void {
  console.warn(`[moss-tui] ${message}`);
}

/**
 * 解析并验证主题文件内容。未知键和无效颜色值被跳过（各自警告）；
 * 不是对象的文件、`base` 无效或 `colors` 不是对象的文件会被整体拒绝。
 * @param text - 原始文件内容。
 * @param fileName - 文件名（带或不带 .json 扩展名）；文件省略 `name` 时
 *   用作加载键和默认主题名。
 * @returns 验证后的 spec，文件不可用时为 undefined。
 */
function parseCustomTheme(text: string, fileName: string): CustomThemeSpec | undefined {
  const fileKey = fileName.toLowerCase().endsWith('.json')
    ? fileName.slice(0, -'.json'.length)
    : fileName;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    warn(`theme file "${fileName}" is not valid JSON; skipped`);
    return undefined;
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    warn(`theme file "${fileName}" is not a JSON object; skipped`);
    return undefined;
  }
  const raw = parsed as Record<string, unknown>;

  const base = raw.base;
  if (typeof base !== 'string' || !isThemeBase(base)) {
    warn(
      `theme "${fileName}": invalid or missing "base" (expected light|dark|dark-ansi); file skipped`,
    );
    return undefined;
  }
  const name = typeof raw.name === 'string' && raw.name.trim() !== '' ? raw.name.trim() : fileKey;
  if (!isSafeThemeName(name)) {
    warn(`theme "${fileName}": unsafe "name" ("${name}"); file skipped`);
    return undefined;
  }
  // displayName 是用户数据入口：内部换行在此压平——它会进入 ThemePicker
  // 的列表行（窗口化按固定行高切片，多行会破坏行高契约），也可能出现在
  // 其他单行 UI（状态栏等）。ListItem 侧的递归压平是第二道防线。
  const displayName =
    typeof raw.displayName === 'string' && raw.displayName.trim() !== ''
      ? raw.displayName.trim().replace(/[\r\n]+/g, ' ')
      : name;

  const colorsRaw = raw.colors;
  if (colorsRaw === undefined) {
    return { name, displayName, base, colors: {}, file: fileKey };
  }
  if (colorsRaw === null || typeof colorsRaw !== 'object' || Array.isArray(colorsRaw)) {
    warn(`theme "${fileName}": "colors" must be an object; file skipped`);
    return undefined;
  }

  // 依据 Theme 约定校验键/颜色，因此未知键和错误
  // 值按每个键跳过（并警告），而不是让主题失效。
  const colors: Partial<Theme> = {};
  for (const [key, value] of Object.entries(colorsRaw)) {
    if (isRetiredThemeKey(key)) continue;
    const normalizedKey = isThemeKey(key) ? normalizeThemeKey(key) : undefined;
    if (normalizedKey === undefined) {
      warn(`theme "${fileName}": unknown color key "${key}" skipped`);
      continue;
    }
    if (!isValidThemeColor(value)) {
      warn(
        `theme "${fileName}": invalid color value for "${key}" (want #rgb/#rrggbb/#rrggbbaa, rgb(r,g,b), ansi256(n) or ansi:name); skipped`,
      );
      continue;
    }
    // 规范名称优先于别名，无论 JSON 属性顺序如何。
    if (normalizedKey !== key && Object.prototype.hasOwnProperty.call(colors, normalizedKey))
      continue;
    colors[normalizedKey] = value;
  }
  return { name, displayName, base, colors, file: fileKey };
}

/**
 * 按名称加载并校验一个用户主题。
 * @param name - 主题名称（不含 .json 的文件名）。
 * @param dir - 主题目录（可注入用于测试）。
 * @returns 校验通过的 spec，缺失或无效时为 undefined。
 */
function loadCustomTheme(
  name: string,
  dir: string = CUSTOM_THEME_DIR,
): CustomThemeSpec | undefined {
  if (!isSafeThemeName(name)) return undefined;
  try {
    return parseCustomTheme(readFileSync(join(dir, `${name}.json`), 'utf8'), name);
  } catch {
    // 文件缺失或不可读：发现过程中的正常情况，不发出警告。
    return undefined;
  }
}

/**
 * 发现主题目录中所有可用的用户主题，按名称排序。
 * 无效文件会被跳过（每个都由 parseCustomTheme 发出警告）。
 * @param dir - 主题目录（可注入以便测试）。
 * @returns 找到的已校验规格。
 */
export function listCustomThemes(dir: string = CUSTOM_THEME_DIR): CustomThemeSpec[] {
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return [];
  }
  return entries
    .filter((entry) => entry.toLowerCase().endsWith('.json'))
    .map((entry) => entry.slice(0, -'.json'.length))
    .filter(isSafeThemeName)
    .map((name) => loadCustomTheme(name, dir))
    .filter((spec): spec is CustomThemeSpec => spec !== undefined)
    .sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * 将 spec 的覆盖项叠加到其基础调色板上。
 * @param spec - 已验证的主题 spec。
 * @returns 完整的具象调色板。
 */
export function buildTheme(spec: CustomThemeSpec): Theme {
  return { ...getTheme(spec.base), ...spec.colors };
}

/**
 * 将用户主题名称解析为其完整调色板，首次加载后缓存。
 * 与文件名不同的 `name` 字段会在首次
 * 未命中时建立索引，因此显示名称在任何地方都能解析。失败不会被缓存，
 * 因此在 TUI 运行期间修复的文件可在下一次尝试时被采用。
 * @param name - 用户主题名称。
 * @returns 构建的调色板；未知/无效时返回 undefined。
 */
export function resolveCustomTheme(name: string): Theme | undefined {
  if (!isSafeThemeName(name)) return undefined;
  const cached = cache.get(name);
  if (cached !== undefined) return cached;
  indexCustomThemeNames();
  const file = nameIndex.get(name) ?? name;
  const spec = loadCustomTheme(file);
  if (spec === undefined) return undefined;
  const theme = buildTheme(spec);
  cache.set(name, theme);
  return theme;
}

/**
 * 惰性地一次性为每个发现的主题建立 `name` → 文件名索引。与
 * 调色板缓存分开，使首次扫描后的未命中开销很低。
 */
function indexCustomThemeNames(): void {
  if (nameIndexed) return;
  for (const spec of listCustomThemes()) {
    nameIndex.set(spec.name, spec.file);
  }
  nameIndexed = true;
}

/**
 * 从本模块的静态视角判断可用性：内置主题、`auto`、有效的用户
 * 主题文件。运行时（插件）主题属于 theme.isThemeAvailable()；
 * 此处的调用方是静态验证脚本。
 */
export function isThemeAvailable(name: string): boolean {
  if (name === AUTO_THEME_NAME || isBuiltInThemeName(name)) return true;
  return resolveCustomTheme(name) !== undefined;
}
