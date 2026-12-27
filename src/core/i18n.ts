// src/core/i18n.ts
// 后端轻量 i18n：支持 zh/en，默认 zh

import { zh } from './i18n/locales/zh';

type BackendLocale = 'zh' | 'en';

interface I18nState {
  resources: { zh: Record<string, unknown>; en: Record<string, unknown> | null };
  currentLocale: BackendLocale;
}

interface GlobalWithI18nState {
  __MOSS_I18N_STATE__?: I18nState;
}

/**
 * 语言资源：zh 静态加载（默认语言）；en 按需动态加载。
 * 目的：英文文案约 60KB，默认中文用户无需为其支付启动解析成本。
 *
 * 状态挂在 globalThis 上：生产构建会把源码镜像到 dist/ 供内置工具懒加载，
 * 工具内的 i18n 副本与主 bundle 必须共享同一份语言状态，否则工具文案会停留在默认语言。
 */
function getI18nState(): I18nState {
  const holder = globalThis as unknown as GlobalWithI18nState;
  if (!holder.__MOSS_I18N_STATE__) {
    holder.__MOSS_I18N_STATE__ = {
      resources: { zh, en: null },
      currentLocale: 'zh',
    };
  }
  return holder.__MOSS_I18N_STATE__;
}

/** 惰性加载英文资源（locale 切到 en 时触发；加载完成前回退 zh） */
function ensureEnResources(): void {
  const state = getI18nState();
  if (state.resources.en) return;
  void import('./i18n/locales/en')
    .then((mod) => {
      state.resources.en = mod.en;
    })
    .catch(() => {
      // 英文资源加载失败：保持 zh 回退
    });
}

/**
 * 运行期就地重载语言资源：带缓存破坏参数动态导入 locale 模块并替换资源表。
 * 用于开发/代理写入场景下让运行中的 t() 立即反映磁盘文案变更，无需重启进程。
 */
export async function reloadBackendResources(): Promise<void> {
  const [zhMod, enMod] = await Promise.all([
    import(`./i18n/locales/zh?t=${Date.now()}`),
    import(`./i18n/locales/en?t=${Date.now()}`),
  ]);
  const state = getI18nState();
  state.resources.zh = zhMod.zh;
  state.resources.en = enMod.en;
}

export function setBackendLocale(locale: BackendLocale): void {
  const state = getI18nState();
  state.currentLocale = locale;
  if (locale === 'en') ensureEnResources();
}

export function getBackendLocale(): BackendLocale {
  return getI18nState().currentLocale;
}

/** 翻译函数：支持 {{param}} 插值 */
export function t(key: string, params?: Record<string, string | number>): string {
  const state = getI18nState();
  const table = state.resources[state.currentLocale] ?? state.resources.zh;
  const parts = key.split('.');
  let cur: unknown = table;
  for (const p of parts) {
    if (cur && typeof cur === 'object' && p in (cur as Record<string, unknown>)) {
      cur = (cur as Record<string, unknown>)[p];
    } else {
      return key;
    }
  }
  if (typeof cur !== 'string') return key;
  if (!params) return cur;
  return cur.replace(/\{\{(\w+)\}\}/g, (_, k) => String(params[k] ?? ''));
}
