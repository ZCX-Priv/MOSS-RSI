// UI/WebUI/src/i18n/index.ts
import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';

import { en } from './locales/en';
import { zh } from './locales/zh';

/** 用户可选语言（含"自动检测"） */
const LOCALE_CHOICES = ['auto', 'zh', 'en'] as const;
export type Locale = (typeof LOCALE_CHOICES)[number];
/** 实际生效语言（i18next 与后端只认 zh/en） */
export type ResolvedLocale = 'zh' | 'en';
/** 拥有翻译资源的语言 */
const SUPPORTED_LOCALES = ['zh', 'en'] as const;
export const DEFAULT_LOCALE: Locale = 'auto';
export const LOCALE_STORAGE_KEY = 'moss-locale';

/**
 * 获取自动检测使用的语言标签列表：
 * - GUI 窗口：优先主进程提供的系统首选语言（独立于 MOSS 自身 --lang，避免被上次语言锁定）；
 * - 浏览器 WebUI：退回 navigator.languages / navigator.language。
 */
function getPreferredLanguageTags(): readonly string[] {
  if (typeof window !== 'undefined') {
    try {
      const info = window.mossGui?.getInfo();
      const systemLanguages = info?.systemLanguages;
      if (Array.isArray(systemLanguages)) {
        const valid = systemLanguages.filter(
          (tag) => typeof tag === 'string' && tag.trim().length > 0,
        );
        if (valid.length > 0) return valid;
      }
    } catch {
      // 旧预加载或 IPC 异常：退回浏览器语言
    }
  }
  if (typeof navigator !== 'undefined') {
    if (Array.isArray(navigator.languages) && navigator.languages.length > 0) {
      return navigator.languages;
    }
    if (typeof navigator.language === 'string' && navigator.language) {
      return [navigator.language];
    }
  }
  return [];
}

/** 把用户选择解析为实际语言：auto → 按系统首选语言检测（zh* 开头取 zh，否则 en） */
export function resolveLocale(locale: Locale): ResolvedLocale {
  if (locale !== 'auto') return locale;
  const first = getPreferredLanguageTags()[0] ?? '';
  return first.toLowerCase().startsWith('zh') ? 'zh' : 'en';
}

export const resources = {
  zh: { translation: zh },
  en: { translation: en },
};

i18n.use(initReactI18next).init({
  resources,
  lng: resolveLocale(DEFAULT_LOCALE),
  fallbackLng: 'zh',
  interpolation: { escapeValue: false },
  returnNull: false,
});

// Vite HMR 接缝：编辑 locales/*.ts 时，模块重新执行产出新的 resources，
// 此处把最新资源包写入 i18next 单例并触发重渲染，实现文案热更新（无需硬刷新）。
if (import.meta.hot) {
  import.meta.hot.accept((mod) => {
    if (!mod?.resources) return;
    for (const lng of SUPPORTED_LOCALES) {
      i18n.addResourceBundle(
        lng,
        'translation',
        mod.resources[lng]?.translation ?? {},
        true, // 深度
        true, // overwrite
      );
    }
    void i18n.reloadResources([...SUPPORTED_LOCALES]);
  });
}

export { i18n };
