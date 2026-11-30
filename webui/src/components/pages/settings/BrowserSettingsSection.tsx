// webui/src/components/pages/settings/BrowserSettingsSection.tsx
// 浏览器设置容器：内置 / 插件 / CDP 三模式 Tab（路由驱动）。
// 点击 Tab = 切换默认模式（写入 tools.browser.mode）+ 跳转子页；直接访问子页不写配置。
// 各模式的具体选项在 BrowserBuiltinSection / BrowserExtensionSection / BrowserCdpSection。

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, Outlet, Navigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Earth, Loader2, PlugZap, Puzzle, Sparkles } from 'lucide-react';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { api } from '@/api/http';
import { usePlatform } from '@/hooks/usePlatform';
import { useTools } from '@/hooks/useTools';
import type { BrowserModePreference, BrowserStatus } from '@/types/api';
import { useBrowserToolConfig } from './useBrowserStatus';
import { Section } from './browser-shared';
import { ToolConfigFields } from './ToolConfigFields';

const BROWSER_MODES: Array<{ id: BrowserModePreference; Icon: typeof Earth }> = [
  { id: 'auto', Icon: Sparkles },
  { id: 'builtin', Icon: Earth },
  { id: 'extension', Icon: Puzzle },
  { id: 'cdp', Icon: PlugZap },
];

function isBrowserMode(value: string): value is BrowserModePreference {
  return value === 'auto' || value === 'builtin' || value === 'extension' || value === 'cdp';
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
    // 安装/开关可能由子页触发：父级轻量轮询，保证顶部开关与当前模式同步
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
  const requestedTab: BrowserModePreference = isBrowserMode(suffix) ? suffix : 'auto';
  // auto 偏好没有独立子页，实际渲染当前生效模式的子页
  const tab: BrowserModePreference =
    requestedTab === 'auto' ? (status?.mode ?? 'cdp') : requestedTab;

  const switchMode = (mode: BrowserModePreference) => {
    const effective = mode === 'auto' ? status?.mode ?? 'cdp' : mode;
    navigate(`/settings/browser/${effective}`);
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

  const controlEnabled = status?.controlEnabled === true;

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
          {/* 普通设置条目 + 下拉框（替代胶囊导航；切换仍写入 tools.browser.mode + 子路由） */}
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
                checked={status?.controlEnabled === true}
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
                      : t(`settings.browser.modeTabs.${tab}Desc`)}
                  </span>
                </div>
                <Select
                  value={status?.modePreference ?? tab}
                  onValueChange={(value) => switchMode(value as BrowserModePreference)}
                >
                  <SelectTrigger className="w-56 shrink-0" aria-label={t('settings.browser.modeRowLabel')}>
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

          {controlEnabled && browserTool?.configFields && browserTool.configFields.length > 0 && (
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
                    save={(patch) => save(patch).then(() => undefined).catch(() => undefined)}
                  />
                </div>
              </Section>
            </div>
          )}

          {/* 子页切换入场动画（key=pathname：模式切换时重播）；滚动交给 SettingsPage 外层 */}
          {controlEnabled && (
            <div
              key={pathname}
              className="anim-route animate-in fade-in slide-in-from-bottom-1 duration-200"
            >
              <Outlet />
            </div>
          )}
        </>
      )}
    </div>
  );
}

/** /settings/browser 索引重定向：按已保存的模式跳到对应子页 */
export function BrowserModeRedirect() {
  const { t } = useTranslation();
  const [mode, setMode] = useState<BrowserStatus['mode'] | null>(null);

  useEffect(() => {
    let alive = true;
    void api
      .getBrowserStatus()
      .then((status) => {
        if (alive) setMode(status.mode);
      })
      .catch(() => {
        if (alive) setMode('cdp');
      });
    return () => {
      alive = false;
    };
  }, []);

  if (!mode) {
    return (
      <div className="flex items-center justify-center p-10 text-muted-foreground">
        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
        {t('settings.browser.loading')}
      </div>
    );
  }
  return <Navigate to={`/settings/browser/${mode}`} replace />;
}
