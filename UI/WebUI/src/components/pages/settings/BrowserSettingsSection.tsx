// UI/WebUI/src/components/pages/settings/BrowserSettingsSection.tsx
// 浏览器设置容器：胶囊导航（常规 / 内置 / 插件 / CDP，路由驱动）。
// 胶囊只负责页面导航；模式偏好切换在「常规」页完成，由服务端执行严格隔离。
// 自动偏好展示全部模式页（四个 tab）；固定偏好只展示当前模式；控制关闭时只保留常规页。

import { Earth, PlugZap, Puzzle, SlidersHorizontal, Sparkles } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { api } from '../../../api/http';
import { usePlatform } from '../../../hooks/usePlatform';
import { useTools } from '../../../hooks/useTools';
import type { BrowserModePreference, BrowserStatus } from '../../../types/api';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/Select';
import { Switch } from '../../ui/Switch';
import { Tabs, TabsList, TabsTrigger } from '../../ui/Tabs';
import { Section } from './BrowserShared';
import { ToolConfigFields } from './ToolConfigFields';
import { useBrowserToolConfig } from './useBrowserStatus';

/** 常规页模式下拉：四个偏好（自动 = 按设备环境解析） */
const BROWSER_MODES: Array<{ id: BrowserModePreference; Icon: typeof Earth }> = [
  { id: 'auto', Icon: Sparkles },
  { id: 'builtin', Icon: Earth },
  { id: 'extension', Icon: Puzzle },
  { id: 'cdp', Icon: PlugZap },
];

/** 胶囊导航的模式页：auto 没有独立设置页，只展示三个固定模式 */
const MODE_TABS: Array<{ id: 'builtin' | 'extension' | 'cdp'; Icon: typeof Earth }> = [
  { id: 'builtin', Icon: Earth },
  { id: 'extension', Icon: Puzzle },
  { id: 'cdp', Icon: PlugZap },
];

function isModeTab(value: string): value is 'builtin' | 'extension' | 'cdp' {
  return value === 'builtin' || value === 'extension' || value === 'cdp';
}

export function BrowserSettingsSection() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { save } = useBrowserToolConfig();
  const { tools, reload } = useTools();
  const browserTool = tools.find((tool) => tool.name === 'browser');
  const browserValues = browserTool?.configValues ?? {};
  const { platform } = usePlatform();
  const mobileUnavailable = platform.isAndroid;
  const [status, setStatus] = useState<BrowserStatus | null>(null);
  const [controlBusy, setControlBusy] = useState(false);

  useEffect(() => {
    // 标记用户已进入浏览器设置页：全局安装确认弹窗此后才启用状态轮询
    try {
      sessionStorage.setItem('moss-browser-settings-visited', '1');
    } catch {
      // 隐私模式等场景忽略
    }
    window.dispatchEvent(new Event('moss:browser-settings-visited'));
    if (mobileUnavailable) return;
    let alive = true;
    const load = () => {
      void api
        .getBrowserStatus()
        .then((next) => {
          if (alive) setStatus(next);
        })
        .catch(() => {
          if (alive) setStatus(null);
        });
    };
    load();
    // 开关/模式切换会改变胶囊可见性：父级轻量轮询，保持导航与状态同步
    const timer = setInterval(() => {
      if (typeof document !== 'undefined' && document.visibilityState !== 'visible') return;
      load();
    }, 3000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [mobileUnavailable]);

  const suffix = pathname.startsWith('/settings/browser/')
    ? pathname.slice('/settings/browser/'.length)
    : '';
  const controlEnabled = status?.controlEnabled === true;
  // 控制关闭时不提供模式页入口，避免残留子页
  const activeTab = isModeTab(suffix) && controlEnabled ? suffix : 'general';
  const preference = status?.modePreference;
  // 自动偏好（含未加载）展示全部模式页；固定偏好只展示当前模式（严格隔离）
  const visibleModeTabs: typeof MODE_TABS = !controlEnabled
    ? []
    : preference === 'auto' || preference === undefined
      ? MODE_TABS
      : MODE_TABS.filter((tab) => tab.id === preference);

  // 胶囊只切换设置页面，不写入模式配置
  const goTab = (value: string) => {
    if (!isModeTab(value)) {
      if (suffix) navigate('/settings/browser');
      return;
    }
    if (value !== suffix) navigate(`/settings/browser/${value}`);
  };

  const switchMode = (mode: BrowserModePreference) => {
    if (status?.modePreference === mode) return;
    // 模式切换必须由服务端执行隔离动作（停桥接/断 CDP/关内置），不能只写配置
    void api
      .setBrowserMode(mode)
      .then((next) => {
        setStatus(next);
        void reload();
        toast.success(
          t('settings.browser.modeSwitched', { mode: t(`settings.browser.modeTabs.${mode}`) }),
        );
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : String(err));
      });
  };

  const toggleControl = (enabled: boolean) => {
    setControlBusy(true);
    void api
      .setBrowserControl(enabled ? 'enable' : 'disable')
      .then((next) => {
        setStatus(next);
        // 控制开关决定 browser 工具是否出现在工具列表/模型清单，立即同步
        void reload();
        toast.success(
          enabled
            ? t('settings.browser.controlEnabledToast')
            : t('settings.browser.controlDisabledToast'),
        );
      })
      .catch((err) => {
        toast.error(err instanceof Error ? err.message : String(err));
      })
      .finally(() => setControlBusy(false));
  };

  return (
    <div className="flex min-w-0 flex-col">
      <div className="flex flex-col gap-1 px-6 py-4">
        <h1 className="text-xl font-semibold text-foreground">{t('settings.browser.title')}</h1>
        <p className="text-sm text-muted-foreground">
          {mobileUnavailable ? t('common.mobileUnavailableDesc') : t('settings.browser.subtitle')}
        </p>
        {!mobileUnavailable && status && (
          <p className="text-xs text-muted-foreground">
            {t('settings.browser.currentMode', {
              mode: t(`settings.browser.modeTabs.${status.mode}`),
            })}
          </p>
        )}
      </div>

      {mobileUnavailable ? (
        <div className="flex items-center justify-center p-6">
          <div className="flex w-full max-w-md items-center justify-center rounded-xl border border-border bg-muted/30 px-4 py-6 text-center text-xs text-muted-foreground">
            {t('common.mobileUnavailable')}
          </div>
        </div>
      ) : (
        <>
          <Tabs value={activeTab} onValueChange={goTab}>
            <div className="px-6 py-3">
              <TabsList>
                <TabsTrigger value="general" className="gap-1.5">
                  <SlidersHorizontal className="size-3.5" />
                  {t('settings.browser.tabGeneral')}
                </TabsTrigger>
                {visibleModeTabs.map(({ id, Icon }) => (
                  <TabsTrigger key={id} value={id} className="gap-1.5">
                    <Icon className="size-3.5" />
                    {t(`settings.browser.modeTabs.${id}`)}
                  </TabsTrigger>
                ))}
              </TabsList>
            </div>
          </Tabs>

          {/* 页面切换入场动画（key=pathname：tab 切换时重播）；滚动交给 SettingsPage 外层 */}
          <div
            key={pathname}
            className="anim-route animate-in fade-in slide-in-from-bottom-1 duration-200"
          >
            {activeTab === 'general' ? (
              <>
                <div className="flex flex-col gap-2 px-6 py-3">
                  <div className="flex items-center justify-between gap-4">
                    <div className="flex min-w-0 flex-col gap-0.5">
                      <span className="text-sm font-medium text-foreground">
                        {t('settings.browser.controlEnabled')}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {t('settings.browser.controlEnabledDesc')}
                      </span>
                    </div>
                    <Switch
                      checked={controlEnabled}
                      disabled={controlBusy || !status}
                      onCheckedChange={toggleControl}
                      aria-label={t('settings.browser.controlEnabled')}
                    />
                  </div>
                  {controlEnabled && (
                    <div className="flex items-center justify-between gap-4">
                      <div className="flex min-w-0 flex-col gap-0.5">
                        <span className="text-sm font-medium text-foreground">
                          {t('settings.browser.modeRowLabel')}
                        </span>
                        <span className="text-xs text-muted-foreground">
                          {status?.modePreference && status.modePreference !== 'auto'
                            ? t('settings.browser.modeLockedHint', {
                                mode: t(`settings.browser.modeTabs.${status.modePreference}`),
                              })
                            : t(`settings.browser.modeTabs.${status?.mode ?? 'builtin'}Desc`)}
                        </span>
                      </div>
                      <Select
                        value={status?.modePreference ?? 'auto'}
                        onValueChange={(value) => switchMode(value as BrowserModePreference)}
                        disabled={!status}
                      >
                        <SelectTrigger
                          className="w-56 shrink-0"
                          aria-label={t('settings.browser.modeRowLabel')}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {BROWSER_MODES.map(({ id, Icon }) => (
                            <SelectItem key={id} value={id}>
                              <span className="flex items-center gap-2">
                                <Icon className="size-3.5" />
                                {t(`settings.browser.modeTabs.${id}`)}
                              </span>
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </div>
                  )}
                </div>

                {status && !controlEnabled && (
                  <div className="px-6 pb-3">
                    <div className="rounded-xl border border-border bg-muted/30 px-4 py-3 text-xs text-muted-foreground">
                      {t('settings.browser.controlDisabledHint')}
                    </div>
                  </div>
                )}

                {controlEnabled &&
                  browserTool?.configFields &&
                  browserTool.configFields.length > 0 && (
                    <div className="px-6 pb-3">
                      <Section
                        title={t('settings.browser.advancedTitle')}
                        desc={t('settings.browser.advancedDesc')}
                      >
                        <div className="py-2">
                          <ToolConfigFields
                            toolName="browser"
                            fields={browserTool.configFields}
                            values={browserValues}
                            exclude={[
                              'controlEnabled',
                              'mode',
                              'extensionInstallMethod',
                              'cdpEndpoint',
                              'bridgePort',
                              'bridgeToken',
                              'browserPath',
                              'autoDownloadChromeForTesting',
                              'autoInstallExtensions',
                            ]}
                            save={(patch) =>
                              save(patch)
                                .then(() => undefined)
                                .catch(() => undefined)
                            }
                          />
                        </div>
                      </Section>
                    </div>
                  )}
              </>
            ) : (
              <Outlet />
            )}
          </div>
        </>
      )}
    </div>
  );
}
