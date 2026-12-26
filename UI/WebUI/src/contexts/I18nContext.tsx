// UI/WebUI/src/contexts/I18nContext.tsx
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

import { syncBackendLocale } from '../hooks/useLocale';
import type { Locale, ResolvedLocale } from '../i18n';
import { i18n } from '../i18n';
import { LOCALE_STORAGE_KEY, resolveLocale } from '../i18n';
import { idbGetSync, idbSet } from '../lib/idb';

interface I18nContextValue {
  /** 用户选择的语言（可含 'auto'），持久化与设置页下拉显示用该值 */
  locale: Locale;
  setLocale: (locale: Locale) => void;
}

const I18nContext = createContext<I18nContextValue | undefined>(undefined);

/** 语言切换淡入淡出：淡出 100ms + 淡入 100ms（约 200ms）；与 global.css 中 #root 的过渡时长一致 */
const LOCALE_FADE_OUT_MS = 100;
const LOCALE_FADING_CLASS = 'moss-locale-fading';
/** 用户选择快照 key：供 index.html 启动骨架首帧区分「自动检测」与显式语言 */
const LOCALE_CHOICE_SNAPSHOT_KEY = 'moss-locale-choice-fast';
/** 实际生效语言快照 key（与 main.tsx 的 initLocale 共用） */
const LOCALE_SNAPSHOT_KEY = 'moss-locale-fast';

function writeLocaleSnapshots(choice: Locale, resolved: ResolvedLocale): void {
  try {
    localStorage.setItem(LOCALE_CHOICE_SNAPSHOT_KEY, choice);
    localStorage.setItem(LOCALE_SNAPSHOT_KEY, resolved);
  } catch {
    // 快照写失败不影响语言切换
  }
}

function currentResolvedLocale(): ResolvedLocale {
  return i18n.language === 'en' ? 'en' : 'zh';
}

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  } catch {
    return false;
  }
}

function nextFrame(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      resolve();
      return;
    }
    window.requestAnimationFrame(() => resolve());
  });
}

/** 应用实际语言：变更 i18next、同步 DOM lang 与后端 locale */
async function applyResolvedLocale(target: ResolvedLocale): Promise<void> {
  if (currentResolvedLocale() !== target) {
    await i18n.changeLanguage(target);
  }
  document.documentElement.lang = target;
  void syncBackendLocale(target);
}

function getInitialLocale(): Locale {
  const stored = idbGetSync<Locale>(LOCALE_STORAGE_KEY);
  if (stored === 'zh' || stored === 'en' || stored === 'auto') {
    return stored;
  }
  return 'auto';
}

export function I18nProvider({ children }: { children: ReactNode }) {
  // state 保存用户选择值（可含 'auto'）；实际生效语言由 resolveLocale 解析
  const [locale, setLocaleState] = useState<Locale>(getInitialLocale);
  const transitionSeqRef = useRef(0);
  const fadeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 首次挂载：同步 DOM lang、i18n 实例、快照与后端 locale（幂等：后端一致时不写入）
  useEffect(() => {
    const initial = getInitialLocale();
    const resolved = resolveLocale(initial);
    writeLocaleSnapshots(initial, resolved);
    void (async () => {
      await applyResolvedLocale(resolved);
    })();
  }, []);

  // 卸载清理：取消待执行的淡化定时器并移除过渡类
  useEffect(() => {
    return () => {
      transitionSeqRef.current += 1;
      if (fadeTimerRef.current !== null) {
        clearTimeout(fadeTimerRef.current);
        fadeTimerRef.current = null;
      }
      document.documentElement.classList.remove(LOCALE_FADING_CLASS);
    };
  }, []);

  const setLocale = useCallback((newLocale: Locale) => {
    setLocaleState(newLocale);
    void idbSet(LOCALE_STORAGE_KEY, newLocale);
    try {
      localStorage.setItem(LOCALE_CHOICE_SNAPSHOT_KEY, newLocale);
    } catch {
      // 快照写失败不影响语言切换
    }

    const target = resolveLocale(newLocale);
    const seq = transitionSeqRef.current + 1;
    transitionSeqRef.current = seq;
    if (fadeTimerRef.current !== null) {
      clearTimeout(fadeTimerRef.current);
      fadeTimerRef.current = null;
    }
    const root = document.documentElement;

    // 解析结果与当前一致（如中文系统下从「中文」切到「自动检测」）：不触发过渡
    if (currentResolvedLocale() === target) {
      root.classList.remove(LOCALE_FADING_CLASS);
      root.lang = target;
      writeLocaleSnapshots(newLocale, target);
      void syncBackendLocale(target);
      return;
    }

    if (prefersReducedMotion()) {
      root.classList.remove(LOCALE_FADING_CLASS);
      void (async () => {
        await applyResolvedLocale(target);
        if (transitionSeqRef.current !== seq) return;
        writeLocaleSnapshots(newLocale, target);
      })();
      return;
    }

    // 淡出 100ms → 在不可见状态下切换文案 → 等待两帧提交渲染后淡入 100ms
    root.classList.remove(LOCALE_FADING_CLASS);
    // 强制读取布局，确保连续切换时过渡从头开始
    void root.offsetWidth;
    root.classList.add(LOCALE_FADING_CLASS);
    fadeTimerRef.current = setTimeout(() => {
      fadeTimerRef.current = null;
      if (transitionSeqRef.current !== seq) return;
      void (async () => {
        await applyResolvedLocale(target);
        if (transitionSeqRef.current !== seq) return;
        writeLocaleSnapshots(newLocale, target);
        await nextFrame();
        await nextFrame();
        if (transitionSeqRef.current !== seq) return;
        root.classList.remove(LOCALE_FADING_CLASS);
      })();
    }, LOCALE_FADE_OUT_MS);
  }, []);

  return <I18nContext.Provider value={{ locale, setLocale }}>{children}</I18nContext.Provider>;
}

export function useI18n(): I18nContextValue {
  const ctx = useContext(I18nContext);
  if (!ctx) {
    throw new Error('useI18n must be used within I18nProvider');
  }
  return ctx;
}

// 默认导出 DEFAULT_LOCALE 以兼容可能的预加载场景
export { DEFAULT_LOCALE } from '../i18n';
