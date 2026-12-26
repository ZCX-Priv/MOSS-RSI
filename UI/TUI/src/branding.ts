// UI/TUI/src/branding.ts
/**
 * 品牌档案：MOSS 只有一个品牌档。
 *
 * 开屏标题与主题对都集中在这里；`/settings` 的 brand 选项也只有
 * `auto`（跟随明暗）与 `moss`（显式锁定）。原有其他品牌档已按产品要求删除。
 */

import type { BrandSetting } from './view/contracts/channel-display';
import type { ThemeName } from './theme';
import { isLightThemeActive } from './theme';

export type { BrandSetting } from './view/contracts/channel-display';

/** 品牌档位（只有 MOSS）。 */
export type Brand = 'moss';

/** 后端 id → 品牌档：MOSS 恒为 `moss`。 */
function brandOfBackend(_backendId: string | undefined): Brand {
  return 'moss';
}

/** 合成当前品牌：`MOSS_TUI_BRAND`（测试缝）> 设置项 > 后端自动。 */
export function resolveBrand(
  setting: BrandSetting | undefined,
  backendId: string | undefined,
): Brand {
  const forced = process.env.MOSS_TUI_BRAND;
  if (forced === 'moss') return 'moss';
  if (setting === 'moss') return 'moss';
  return brandOfBackend(backendId);
}

/** 一副开屏标题词：两行大字 + 窄终端纯文字档。 */
interface BrandSplashWords {
  readonly top: string;
  readonly bottom: string;
  readonly plain: string;
}

/** MOSS 开屏标题：单行品牌名，`bottom` 留空以复用两行排版。 */
export const BRAND_SPLASH_WORDS: Readonly<Record<Brand, BrandSplashWords>> = Object.freeze({
  moss: Object.freeze({ top: 'MOSS', bottom: '', plain: 'MOSS' }),
});

/** 品牌默认主题对：深色 `moss-night`，浅色 `moss-day`。 */
const MOSS_BRAND_THEMES: Readonly<{ dark: 'moss-night'; light: 'moss-day' }> = Object.freeze({
  dark: 'moss-night',
  light: 'moss-day',
});

/** 品牌 → 主题对（ThemeProvider 的品牌默认档查这里）。 */
const BRAND_THEMES: Readonly<
  Partial<Record<Brand, { readonly dark: string; readonly light: string }>>
> = Object.freeze({
  moss: MOSS_BRAND_THEMES,
});

/**
 * 品牌默认档的落位：浅色档 → 浅色主题，深色档 → 深色主题。
 * 判据是解析后色板的明暗（`isLightThemeActive`），不是主题名的字面量。
 */
export function brandThemeFor(brand: Brand, themeName: ThemeName): string | undefined {
  const pair = BRAND_THEMES[brand];
  if (pair === undefined) return undefined;
  return isLightThemeActive(themeName) ? pair.light : pair.dark;
}

/** `/settings` 里 `moss-tui.brand` 的选项（结构与 MOSS 同形，值只有 MOSS）。 */
export const BRAND_SETTING_OPTIONS: readonly {
  readonly value: BrandSetting;
  readonly label: string;
  readonly descriptions: { readonly zh: string };
}[] = [
  {
    value: 'auto',
    label: 'Follow terminal (default)',
    descriptions: { zh: '跟随终端明暗（默认）' },
  },
  { value: 'moss', label: 'MOSS (deep blue)', descriptions: { zh: 'MOSS（深蓝）' } },
];

// ── 品牌的运行时镜像（ThemeProvider 在 Chat 外层，拿不到 channel prop） ──────

let activeBrand: Brand = 'moss';
const brandListeners = new Set<() => void>();

/** 更新当前品牌（值不变时无操作）。 */
export function setActiveBrand(brand: Brand): void {
  if (brand === activeBrand) return;
  activeBrand = brand;
  for (const listener of brandListeners) listener();
}

/** 当前品牌（恒为 `moss`）。 */
export function getActiveBrand(): Brand {
  return activeBrand;
}

/** 订阅品牌变化（`useSyncExternalStore` 的订阅缝）。 */
export function subscribeActiveBrand(listener: () => void): () => void {
  brandListeners.add(listener);
  return () => {
    brandListeners.delete(listener);
  };
}
