// UI/TUI/src/theme-catalog.ts
/**
 * 主题选择器与通道操作共享的本地主题目录。
 *
 * 该目录是有序投影，而非缓存：静态 JSON 调色板仍
 * 归 customTheme.ts 所有，运行时调色板仍归 TuiThemeHost 所有。
 * 顺序即优先级契约：auto、内置、静态文件、运行时。
 */

import { buildTheme, type CustomThemeSpec, listCustomThemes, type ThemeBase } from './custom-theme';
import { AUTO_THEME_NAME, getTheme, normalizeThemePalette, type Theme, THEME_NAMES } from './theme';
import type { TuiThemeHost, TuiThemeRegistration } from './view/themes';

/** 一条目录项的来源。 */
type ThemeCatalogSource = 'auto' | 'builtin' | 'static' | 'runtime';

/** 一个可选主题及其完全解析的调色板。 */
export interface ThemeCatalogEntry {
  readonly name: string;
  readonly displayName: string;
  readonly source: ThemeCatalogSource;
  readonly theme: Theme;
  readonly base?: ThemeBase;
  readonly file?: string;
}

function keyOf(name: string): string {
  return name.toLowerCase();
}

function entry(
  name: string,
  displayName: string,
  source: ThemeCatalogSource,
  theme: Theme,
  base?: ThemeBase,
  file?: string,
): ThemeCatalogEntry {
  return Object.freeze({
    name,
    displayName,
    source,
    theme,
    ...(base === undefined ? {} : { base }),
    ...(file === undefined ? {} : { file }),
  });
}

/**
 * 每个内置主题作为 `base` 扮演的角色。mist 和 sakura 行扮演
 * 三种经典角色之一（它们自己的名字不是 base）；品牌对
 * 扮演其品牌家族的 dark/light 角色——即 `dark`/`light` 的品牌适配
 * （它们自己的名字也是 base，参见 THEME_BASE_NAMES）。
 * 对 THEME_NAMES 全覆盖，因此新增内置主题必须决定一个角色才能编译。
 */
const BUILT_IN_BASE: Readonly<Record<(typeof THEME_NAMES)[number], ThemeBase>> = {
  'moss-night': 'dark',
  'moss-day': 'light',
  dark: 'dark',
  'dark-ansi': 'dark-ansi',
  light: 'light',
  'pink-night': 'dark',
  'pink-ansi': 'dark-ansi',
  'pink-day': 'light',
};

function builtInEntries(): ThemeCatalogEntry[] {
  return [
    entry(AUTO_THEME_NAME, AUTO_THEME_NAME, 'auto', getTheme(AUTO_THEME_NAME)),
    ...THEME_NAMES.map((name) => entry(name, name, 'builtin', getTheme(name), BUILT_IN_BASE[name])),
  ];
}

function staticEntries(specs: readonly CustomThemeSpec[], seen: Set<string>): ThemeCatalogEntry[] {
  const entries: ThemeCatalogEntry[] = [];
  for (const spec of specs) {
    const key = keyOf(spec.name);
    if (seen.has(key)) continue;
    const item = entry(
      spec.name,
      spec.displayName,
      'static',
      buildTheme(spec),
      spec.base,
      spec.file,
    );
    entries.push(item);
    // 也保留磁盘上的别名：运行时贡献不得
    // 意外地让静态文件通过不同名称可达。
    seen.add(key);
    seen.add(keyOf(spec.file));
  }
  return entries;
}

function runtimeEntries(host: TuiThemeHost | undefined, seen: Set<string>): ThemeCatalogEntry[] {
  if (host === undefined) return [];
  let rawSnapshot: unknown;
  try {
    rawSnapshot = host.getSnapshot();
  } catch {
    return [];
  }
  // 结构宿主可能返回任何东西（null、Set、……）；规范化
  // 非数组，使目录构建永不导致选择器/补全渲染崩溃。
  const snapshot: readonly TuiThemeRegistration[] = Array.isArray(rawSnapshot) ? rawSnapshot : [];
  const entries: ThemeCatalogEntry[] = [];
  // 注册顺序取决于插件加载时机。对投影排序，以便
  // 选择器和补全在等价组合之间保持稳定。
  // 先过滤格式错误的条目：结构化宿主的快照是不可信的，
  // 且比较器绝不能看到非字符串名称。比较
  // 小写化键，使排序不依赖运行时 ICU 区域设置。
  const ordered = snapshot
    .filter((registration) => typeof registration?.name === 'string')
    .sort((a, b) => {
      const ka = keyOf(a.name);
      const kb = keyOf(b.name);
      return ka < kb ? -1 : ka > kb ? 1 : 0;
    });
  for (const registration of ordered) {
    const key = keyOf(registration.name);
    if (seen.has(key)) continue;
    let palette: Theme | undefined;
    try {
      palette = normalizeThemePalette(host.resolve(registration.name));
    } catch {
      palette = undefined;
    }
    if (palette === undefined) {
      // 嵌入器提供的结构化宿主可能在……之前暴露元数据
      // 其解析器已接好；仍提供安全、确定性的调色板。
      if (
        registration.base !== 'light' &&
        registration.base !== 'dark' &&
        registration.base !== 'dark-ansi'
      )
        continue;
      palette = normalizeThemePalette({ ...getTheme(registration.base), ...registration.colors });
    }
    if (palette === undefined) continue;
    entries.push(
      entry(
        registration.name,
        registration.displayName || registration.name,
        'runtime',
        palette,
        registration.base,
      ),
    );
    seen.add(key);
  }
  return entries;
}

/** 按优先级排序的列表条目：auto、built-ins、static、runtime。 */
export function listThemeCatalog(host?: TuiThemeHost): readonly ThemeCatalogEntry[] {
  const entries = builtInEntries();
  const seen = new Set(entries.map((item) => keyOf(item.name)));
  entries.push(...staticEntries(listCustomThemes(), seen));
  entries.push(...runtimeEntries(host, seen));
  return Object.freeze(entries);
}

function findStaticSpec(name: string): CustomThemeSpec | undefined {
  try {
    return listCustomThemes().find((spec) => spec.name === name || spec.file === name);
  } catch {
    return undefined;
  }
}
