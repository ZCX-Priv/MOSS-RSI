// UI/WebUI/src/main.tsx
import './styles/global.css';

import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router-dom';

import { waitForBackendReady } from './api/readiness';
import { App } from './App';
import { ErrorBoundary } from './components/shared/ErrorBoundary';
import { I18nProvider } from './contexts/I18nContext';
import { ThemeProvider } from './contexts/ThemeContext';
import { i18n, type Locale, LOCALE_STORAGE_KEY, resolveLocale } from './i18n';
import { applyAppearanceToDom } from './lib/appearance';
import { idbGet, idbSet, migrateLegacyDatabase, migrateLegacyLocalStorage } from './lib/idb';
import { normalizeShortcut } from './lib/shortcut';
import { initTabWakeLock } from './lib/tab-wake-lock';
import { isValidRenderSettings } from './render/core/types';
import {
  DEFAULT_WORKING_DIRECTORY,
  LEGACY_DEFAULT_WORKING_DIRECTORY,
  type PersistedState,
  useStore,
} from './store';
import { isValidAnimationSettings } from './types/animation';

// dev 兜底：Vite 重新预构建依赖后，此前引用的 ?v=<hash> chunk 会 404（懒加载渲染器报
// “Failed to fetch dynamically imported module”）。捕获 vite:preloadError 后做一次
// 节流整页重载自愈；10s 内只重载一次，防止异常情况下重载循环。
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  try {
    const KEY = 'moss-preload-reload-at';
    const last = Number(sessionStorage.getItem(KEY) ?? '0');
    if (Date.now() - last < 10_000) return;
    sessionStorage.setItem(KEY, String(Date.now()));
  } catch {
    // sessionStorage 不可用时不节流（仍重载一次）
  }
  window.location.reload();
});

type ThemeMode = 'light' | 'dark' | 'system';

// 防止主题闪烁：在 React 渲染前异步从 IndexedDB 读取主题并设置 data-theme
async function initTheme() {
  try {
    const stored = await idbGet<ThemeMode>('moss-theme');
    const mode = stored === 'light' || stored === 'dark' || stored === 'system' ? stored : 'system';
    const resolved =
      mode === 'system'
        ? window.matchMedia('(prefers-color-scheme: dark)').matches
          ? 'dark'
          : 'light'
        : mode;
    document.documentElement.classList.toggle('dark', resolved === 'dark');
    // 补写 localStorage 快照：供 index.html boot 骨架首帧判定主题（消除白→黑突变）
    try {
      localStorage.setItem('moss-theme-fast', mode);
    } catch {
      // 快照写失败不影响本次启动
    }
  } catch (err) {
    // 启动兜底：主题读取失败跟随系统偏好渲染，不阻塞应用启动
    console.warn('initTheme failed, fallback to system preference:', err);
    const resolved = window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    document.documentElement.classList.toggle('dark', resolved === 'dark');
  }
}

// 防止语言闪烁：在 React 渲染前异步从 IndexedDB 读取语言并初始化 i18n
// 存储值为用户选择（'auto' | 'zh' | 'en'）；未设置过时默认 'auto'，实际语言由 resolveLocale 解析
async function initLocale() {
  try {
    const stored = await idbGet<Locale>(LOCALE_STORAGE_KEY);
    const locale: Locale =
      stored === 'zh' || stored === 'en' || stored === 'auto' ? stored : 'auto';
    const resolved = resolveLocale(locale);
    await i18n.changeLanguage(resolved);
    document.documentElement.lang = resolved;
    // 快照：供 index.html 启动骨架首帧判定语言（与 moss-theme-fast 同模式）
    try {
      localStorage.setItem('moss-locale-fast', resolved);
      // 记录用户选择（auto/zh/en），首次启动骨架据此区分「自动检测」与显式语言
      localStorage.setItem('moss-locale-choice-fast', locale);
    } catch {
      // 快照写失败不影响本次启动
    }
  } catch (err) {
    // 启动兜底：语言初始化失败按默认语言继续，不阻塞应用启动
    console.warn('initLocale failed, fallback to default locale:', err);
  }
}

// store 中需要持久化的 key 列表（与 store 内 idbSet 使用的 key 保持一致）
const PERSISTED_KEYS = [
  'moss-working-directory',
  // 当前工作台（默认 general；列表加载后由 useWorkspaces 校验）
  'moss-current-workspace',
  'moss-recent-directories',
  'moss-recent-dir-aliases',
  'moss-send-shortcut',
  'moss-follow-up-behavior',
  // 任务步骤展示挡位（简洁 / 标准 / 详细 / 原始内容）
  'moss-step-display',
  // 阻止标签页休眠（Screen Wake Lock）
  'moss-prevent-tab-sleep',
  'moss-permission-mode',
  'moss-sidebar-tabs-by-session',
  'moss-render-settings',
  'moss-animation-settings',
  // 排队消息队列：刷新后队列不丢，任务结束后按序继续投递
  'moss-message-queues',
  // 发送区草稿（结构化：wire 文本 + 附件元数据；按会话独立）
  'moss-composer-drafts',
  // 外观设置（此前只写不读：刷新后一律回默认，导致「改了没生效」）
  'moss-accent-color',
  'moss-font-size',
  'moss-ui-density',
  'moss-corner-radius',
  'moss-right-panel-ratio',
  // 右侧面板宽度是否为手动拖拽产生（true → 设置项显示「自定义」）
  'moss-right-panel-custom',
] as const;

/**
 * 预填充 store 的持久化状态到 IndexedDB 内存缓存，并执行一次性迁移：
 * 仅当 IndexedDB 中该 key 无值而旧 localStorage 有值时，把旧值搬入 IndexedDB 并清除 localStorage。
 * 所有 key 并发读取（15 个串行 await 会把首屏推迟数百毫秒）。
 */
async function prefetchStoreState(): Promise<Record<string, unknown>> {
  const result: Record<string, unknown> = {};
  await Promise.all(
    PERSISTED_KEYS.map(async (key) => {
      const current = await idbGet<unknown>(key);
      if (current === undefined) {
        const legacy = localStorage.getItem(key);
        if (legacy !== null) {
          let migrated: unknown = legacy;
          try {
            migrated = JSON.parse(legacy);
          } catch {
            // 非 JSON，按普通字符串处理
          }
          await idbSet(key, migrated);
          localStorage.removeItem(key);
          result[key] = migrated;
        }
        return;
      }
      result[key] = current;
    }),
  );
  // 存量迁移：旧默认工作目录（C:\）→ 本机 System 哨兵（覆盖 IndexedDB 与旧 localStorage 两来源）
  if (result['moss-working-directory'] === LEGACY_DEFAULT_WORKING_DIRECTORY) {
    result['moss-working-directory'] = DEFAULT_WORKING_DIRECTORY;
    await idbSet('moss-working-directory', DEFAULT_WORKING_DIRECTORY);
  }
  return result;
}

// 先迁移旧库数据到 MOSS-DB，再预填充 store 状态（迁移写入内存缓存后，预填充即可命中）
async function initPersisted(): Promise<Record<string, unknown>> {
  try {
    await migrateLegacyDatabase();
    // 最近使用命令：旧 localStorage → IndexedDB（写入内存缓存后，TaskInput 首帧同步读取即可命中）
    await migrateLegacyLocalStorage('moss.recent-commands');
    return await prefetchStoreState();
  } catch (err) {
    // 启动兜底：持久化状态读取失败按空状态继续（全部回落默认值）
    console.warn('initPersisted failed, fallback to defaults:', err);
    return {};
  }
}

/**
 * 已废弃的「专家团」侧边栏标签清洗：过滤旧数据里的 agenteam 标签，
 * 避免升级后出现空白面板与失配的 activeId（全部废弃时回落默认「开始」）。
 */
function sanitizeSidebarTabs(
  raw: PersistedState['sidebarTabsBySession'],
): PersistedState['sidebarTabsBySession'] {
  if (!raw) return undefined;
  const out: NonNullable<PersistedState['sidebarTabsBySession']> = {};
  for (const [sessionId, state] of Object.entries(raw)) {
    if (!state) continue;
    const tabs = state.tabs.filter((tab) => (tab.type as string) !== 'agenteam');
    if (tabs.length === 0) continue;
    const activeId = tabs.some((t) => t.id === state.activeId)
      ? state.activeId
      : (tabs[tabs.length - 1]?.id ?? null);
    out[sessionId] = { tabs, activeId };
  }
  return out;
}

function buildPersistedState(data: Record<string, unknown>): PersistedState {
  return {
    workingDirectory:
      typeof data['moss-working-directory'] === 'string'
        ? (data['moss-working-directory'] as string)
        : undefined,
    currentWorkspaceId:
      typeof data['moss-current-workspace'] === 'string'
        ? (data['moss-current-workspace'] as string)
        : undefined,
    recentDirectories: Array.isArray(data['moss-recent-directories'])
      ? (data['moss-recent-directories'] as string[])
      : undefined,
    recentDirectoryAliases:
      data['moss-recent-dir-aliases'] && typeof data['moss-recent-dir-aliases'] === 'object'
        ? (data['moss-recent-dir-aliases'] as Record<string, string>)
        : undefined,
    sendShortcut:
      typeof data['moss-send-shortcut'] === 'string'
        ? normalizeShortcut(data['moss-send-shortcut'] as string) || undefined
        : undefined,
    followUpBehavior:
      data['moss-follow-up-behavior'] === 'queue' || data['moss-follow-up-behavior'] === 'guide'
        ? (data['moss-follow-up-behavior'] as 'queue' | 'guide')
        : undefined,
    stepDisplay:
      data['moss-step-display'] === 'compact' ||
      data['moss-step-display'] === 'standard' ||
      data['moss-step-display'] === 'detailed' ||
      data['moss-step-display'] === 'raw'
        ? (data['moss-step-display'] as 'compact' | 'standard' | 'detailed' | 'raw')
        : undefined,
    preventTabSleep: data['moss-prevent-tab-sleep'] === true ? true : undefined,
    accentColor:
      typeof data['moss-accent-color'] === 'string' &&
      (data['moss-accent-color'] as string).length > 0
        ? (data['moss-accent-color'] as string)
        : undefined,
    fontSize:
      data['moss-font-size'] === 'small' ||
      data['moss-font-size'] === 'medium' ||
      data['moss-font-size'] === 'large'
        ? (data['moss-font-size'] as 'small' | 'medium' | 'large')
        : undefined,
    uiDensity:
      data['moss-ui-density'] === 'compact' ||
      data['moss-ui-density'] === 'standard' ||
      data['moss-ui-density'] === 'comfortable'
        ? (data['moss-ui-density'] as 'compact' | 'standard' | 'comfortable')
        : undefined,
    cornerRadius:
      data['moss-corner-radius'] === 'small' ||
      data['moss-corner-radius'] === 'standard' ||
      data['moss-corner-radius'] === 'large'
        ? (data['moss-corner-radius'] as 'small' | 'standard' | 'large')
        : undefined,
    rightPanelRatio:
      typeof data['moss-right-panel-ratio'] === 'number' &&
      (data['moss-right-panel-ratio'] as number) > 0 &&
      (data['moss-right-panel-ratio'] as number) < 1
        ? (data['moss-right-panel-ratio'] as number)
        : undefined,
    rightPanelCustom: data['moss-right-panel-custom'] === true ? true : undefined,
    permissionMode:
      data['moss-permission-mode'] === 'ask' ||
      data['moss-permission-mode'] === 'auto' ||
      data['moss-permission-mode'] === 'skip'
        ? (data['moss-permission-mode'] as 'ask' | 'auto' | 'skip')
        : undefined,
    sidebarTabsBySession:
      data['moss-sidebar-tabs-by-session'] &&
      typeof data['moss-sidebar-tabs-by-session'] === 'object'
        ? sanitizeSidebarTabs(
            data['moss-sidebar-tabs-by-session'] as PersistedState['sidebarTabsBySession'],
          )
        : undefined,
    renderSettings: isValidRenderSettings(data['moss-render-settings'])
      ? data['moss-render-settings']
      : undefined,
    animationSettings: isValidAnimationSettings(data['moss-animation-settings'])
      ? data['moss-animation-settings']
      : undefined,
    messageQueues:
      data['moss-message-queues'] && typeof data['moss-message-queues'] === 'object'
        ? (data['moss-message-queues'] as PersistedState['messageQueues'])
        : undefined,
    composerDrafts:
      data['moss-composer-drafts'] && typeof data['moss-composer-drafts'] === 'object'
        ? (data['moss-composer-drafts'] as PersistedState['composerDrafts'])
        : undefined,
  };
}

/**
 * 一次性清理历史坏 Service Worker 与缓存（恢复通道，**仅生产环境**）。
 * 背景：旧版生产 sw.js 因 index.html 未进 precache 而调用 createHandlerBoundToURL('index.html')
 * 抛错，SW 安装/更新必然失败；叠加 skipWaiting:false，旧坏 SW 会长期接管并返回旧应用外壳，
 * 表现为「硬刷新/普通刷新拿不到新版本」。此处主动注销一次并清空 Cache Storage，
 * 让修复后的新 SW 立即生效，无需用户手清站点数据。
 * 用 localStorage 哨兵保证生产只执行一次（幂等、无刷新循环）。
 * dev 也执行：清掉曾启用 devOptions 时残留的 dev SW（devOptions 已关闭，不再需要它）。
 */
async function resetStaleServiceWorker(): Promise<void> {
  // GUI 窗口不启用 PWA Service Worker（preload 暴露 window.mossGui）。
  if (window.mossGui) return;
  if (!('serviceWorker' in navigator)) return;
  const KEY = import.meta.env.PROD ? 'moss-sw-reset-2026-12' : 'moss-dev-sw-reset-2026-11';
  try {
    // 生产：一次性清理历史坏 SW；dev：每次都清掉曾启用 devOptions 时残留的 dev SW。
    // 否则旧 SW 会接管 :3000 返回旧应用外壳（旧 hashed chunk 已不存在 → 白屏 / 重载循环，
    // 且旧 index.html 携带的 manifest link 会让 Chrome 报 Syntax error）。
    if (import.meta.env.PROD && localStorage.getItem(KEY)) return;
    localStorage.setItem(KEY, '1');
    const regs = await navigator.serviceWorker.getRegistrations();
    await Promise.all(regs.map((r) => r.unregister()));
    const keys = await caches.keys();
    await Promise.all(keys.map((k) => caches.delete(k)));
  } catch {
    // 清理失败不阻塞启动
  }
}

// 启动即执行（非阻塞，与主题/语言/持久化初始化并行）
void resetStaleServiceWorker();

// PWA：仅浏览器态注册 Service Worker；GUI 直连 http 同源，不注册 SW 以免缓存外壳干扰。
if (!window.mossGui && 'serviceWorker' in navigator) {
  void import('virtual:pwa-register')
    .then(({ registerSW }) => registerSW({ immediate: true }))
    .catch(() => {
      // SW 注册失败不影响应用运行
    });
}

// 后端就绪探测改为后台进行：**不再阻塞首帧渲染**。
// 数据 hooks（useTasks / useSessionHistory 等）对启动窗口的 503 已有退避重试与 WS 快照兜底，
// 页面可以先渲染 shell，后端模块随后就绪即自动补齐 —— 这是「打开即见界面」的关键。
void waitForBackendReady();

const root = createRoot(document.getElementById('root')!);

/** 渲染应用外壳（可重复调用；React root 幂等） */
function renderApp(): void {
  root.render(
    <StrictMode>
      <ErrorBoundary>
        <ThemeProvider>
          <I18nProvider>
            <HashRouter>
              <App />
            </HashRouter>
          </I18nProvider>
        </ThemeProvider>
      </ErrorBoundary>
    </StrictMode>,
  );
}

// 首帧立即渲染：不再等 IndexedDB（主题/语言/15 个持久化键）读完。
// 主题由 index.html 的 boot 快照提供；语言/外观在异步读取完成后注入 store 并触发重渲染。
// 这是「WebUI 首屏 3s 可交互」的关键：IndexedDB 在低配机器上可能占用数百毫秒。
applyAppearanceToDom(useStore.getState());
renderApp();

// GUI 态：首帧渲染完成即上报可交互里程碑（供性能统计）。
const guiBridge = window.mossGui;
if (guiBridge) {
  requestAnimationFrame(() => {
    guiBridge.report('ui-ready', { at: performance.now() });
  });
}

// 路由 chunk 预热：Splash 展示期间并行加载 TaskPage（与 App.tsx 的 lazy() 同一模块说明符，
// 命中同一请求）。避免「Splash 结束 → 页面仍是 PageLoading」的断层，也让消息渲染更早开始。
void import('./components/pages/TaskPage');

// 设置页 chunk 空闲预取：不阻塞首屏，进入设置页时即时出现（与 App.tsx lazy 使用相同说明符）
const prefetchSettingsChunks = (): void => {
  void import('./components/pages/SettingsPage');
  void import('./components/pages/overview/OverviewSettings');
};
if (typeof window.requestIdleCallback === 'function') {
  window.requestIdleCallback(prefetchSettingsChunks, { timeout: 8_000 });
} else {
  window.setTimeout(prefetchSettingsChunks, 4_000);
}

void Promise.all([initTheme(), initLocale(), initPersisted()])
  .then((results) => {
    const persisted = results[2];
    useStore.getState().hydratePersisted(buildPersistedState(persisted));
    // 持久化外观注入后同步到 DOM（首帧已用默认值渲染，这里修正为主题色/字号/密度/圆角）
    applyAppearanceToDom(useStore.getState());
    // 阻止标签页休眠：按持久化开关申请 Screen Wake Lock（不支持时静默跳过）
    initTabWakeLock();
  })
  .catch((err: unknown) => {
    // 启动链路最后兜底：任何未预期异常也要给用户可见反馈，而非白屏
    console.error('App bootstrap failed:', err);
    const root = document.getElementById('root');
    if (root) {
      const msg = String(err instanceof Error ? err.message : err).replace(/[<>&]/g, (c: string) =>
        c === '<' ? '&lt;' : c === '>' ? '&gt;' : '&amp;',
      );
      root.innerHTML = [
        '<div style="min-height:100vh;display:flex;align-items:center;justify-content:center;background:#09090b;color:#e4e4e7;font-family:system-ui,sans-serif;">',
        '  <div style="max-width:480px;padding:32px;text-align:center;">',
        '    <h1 style="font-size:20px;margin:0 0 12px;">MOSS 启动失败 / Bootstrap failed</h1>',
        '    <p style="font-size:13px;color:#a1a1aa;margin:0 0 16px;word-break:break-all;">' +
          msg +
          '</p>',
        '    <button onclick="location.reload()" style="padding:8px 20px;border-radius:8px;border:1px solid #3f3f46;background:#18181b;color:#e4e4e7;cursor:pointer;">重新加载 / Reload</button>',
        '  </div>',
        '</div>',
      ].join('');
    }
  });
