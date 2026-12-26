// UI/WebUI/src/components/pages/SettingsPage.tsx
import type { LucideIcon } from 'lucide-react';
import {
  Activity,
  ArrowUpRight,
  Book,
  Bot,
  Bug,
  Check,
  ChevronDown,
  ClipboardList,
  DatabaseBackup,
  Earth,
  Eye,
  Globe,
  Info,
  Layers,
  LayoutDashboard,
  Loader2,
  MessageSquare,
  Monitor,
  Moon,
  Notebook,
  Palette,
  Pencil,
  Plus,
  RefreshCw,
  ScrollText,
  Search,
  Server,
  Settings,
  ShieldCheck,
  Smartphone,
  Sparkles,
  SquareMousePointer,
  Sun,
  Terminal,
  Trash2,
  Webhook,
  Wrench,
  X,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet, useLocation, useNavigate } from 'react-router-dom';
import { toast } from 'sonner';

import { api } from '../../api/http';
import { useI18n } from '../../contexts/I18nContext';
import { useTheme } from '../../contexts/ThemeContext';
import { useAgents } from '../../hooks/useAgents';
import { useReducedMotion } from '../../hooks/useAnimationClass';
import { useCommands } from '../../hooks/useCommands';
import { useConfig } from '../../hooks/useConfig';
import { useTools } from '../../hooks/useTools';
import { useUiPreference } from '../../hooks/useUiPreference';
import type { Locale } from '../../i18n';
import { BrandIcon } from '../../lib/BrandIcon';
import { DEFAULT_LEVELS } from '../../lib/model-utils';
import { eventToShortcut, formatShortcutLabel } from '../../lib/shortcut';
import { resolveSkillIcon, SKILL_ICON_CHOICES } from '../../lib/skill-icons';
import { isWakeLockSupported } from '../../lib/tab-wake-lock';
import { ACCENT_PRESETS, DEFAULT_ACCENT_HEX } from '../../lib/theme-palette';
import { TOOL_ICON_MAP } from '../../lib/tool-icons';
import { cn } from '../../lib/utils';
import {
  RIGHT_PANEL_PRESETS,
  type RightPanelPreset,
  rightPanelPresetOf,
  type StepDisplayLevel,
  useStore,
} from '../../store';
import type { SettingsSection } from '../../types';
import type {
  AgentDetail,
  ContextEngineConfig,
  LogFileInfo,
  LogLevel,
  LogsConfig,
  PtcConfig,
  SafetyConfig,
  SafetyRules,
  ToolItem,
  UiKind,
} from '../../types/api';
import { ConfirmDialog } from '../overlays/ConfirmDialog';
import { CreateAgentDialog } from '../settings/CreateAgentDialog';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/AlertDialog';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/Dialog';
import { Input } from '../ui/Input';
import { Label } from '../ui/Label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { Switch } from '../ui/Switch';
import { Tabs, TabsList, TabsTrigger } from '../ui/Tabs';
import { Textarea } from '../ui/Textarea';
import { ToolEditDialog } from './settings/ToolEditDialog';

// 服务商设置页（App.tsx 从本模块导入）
export { ProviderSettings } from './ProviderSettings';
// 规则 / 钩子 / 记忆引擎设置分区（App.tsx 从本模块导入）
export { RulesSettingsSection } from './settings/RulesSettingsSection';
export { HooksSettingsSection } from './settings/HooksSettingsSection';
export { MemorySettingsSection } from './settings/MemorySettingsSection';
// 远程控制设置分区（App.tsx 从本模块导入）
export { RemoteSettingsSection } from './settings/RemoteSettingsSection';
// IM 连接设置分区（App.tsx 从本模块导入）
export { ImSettingsSection } from './settings/ImSettingsSection';
// 浏览器设置分区（App.tsx 从本模块导入）：胶囊导航容器 + 三模式子页
export { BrowserSettingsSection } from './settings/BrowserSettingsSection';
export { BrowserBuiltinSection } from './settings/BrowserBuiltinSection';
export { BrowserExtensionSection } from './settings/BrowserExtensionSection';
export { BrowserCdpSection } from './settings/BrowserCdpSection';
// 电脑控制设置分区（cua-driver 状态与 computer 工具参数）
export { ComputerSettingsSection } from './settings/ComputerSettingsSection';
// 数据迁移设置分区（外部 Agent 会话导入 / MOSS 备份导出与恢复）
export { MigrationSettingsSection } from './settings/MigrationSettingsSection';

interface NavItem {
  id: SettingsSection;
  labelKey: string;
  Icon: LucideIcon;
}

export const settingsNavItems: NavItem[] = [
  { id: 'overview', labelKey: 'settings.nav.overview', Icon: LayoutDashboard },
  { id: 'general', labelKey: 'settings.nav.general', Icon: Settings },
  { id: 'appearance', labelKey: 'settings.nav.appearance', Icon: Palette },
  { id: 'agent', labelKey: 'settings.nav.agent', Icon: Bot },
  { id: 'provider', labelKey: 'settings.nav.provider', Icon: Server },
  { id: 'context', labelKey: 'settings.nav.context', Icon: Layers },
  { id: 'tools', labelKey: 'settings.nav.tools', Icon: Wrench },
  { id: 'safety', labelKey: 'settings.nav.safety', Icon: ShieldCheck },
  { id: 'browser', labelKey: 'settings.nav.browser', Icon: Earth },
  { id: 'computer', labelKey: 'settings.nav.computer', Icon: SquareMousePointer },
  { id: 'remote', labelKey: 'settings.nav.remote', Icon: Smartphone },
  { id: 'im', labelKey: 'settings.nav.im', Icon: MessageSquare },
  { id: 'logs', labelKey: 'settings.nav.logs', Icon: ScrollText },
  { id: 'commands', labelKey: 'settings.nav.commands', Icon: Terminal },
  { id: 'hooks', labelKey: 'settings.nav.hooks', Icon: Webhook },
  { id: 'migration', labelKey: 'settings.nav.migration', Icon: DatabaseBackup },
  { id: 'about', labelKey: 'settings.nav.about', Icon: Info },
];

interface SearchableSetting {
  labelKey: string;
  descriptionKey?: string;
  section: SettingsSection;
}

export const settingsSearchIndex: SearchableSetting[] = [
  // 页面级（导航项 + placeholder 页面描述）
  { labelKey: 'settings.nav.overview', section: 'overview' },
  {
    labelKey: 'settings.overview.usageTitle',
    descriptionKey: 'settings.overview.usageDesc',
    section: 'overview',
  },
  {
    labelKey: 'settings.overview.resourcesTitle',
    descriptionKey: 'settings.overview.resourcesDesc',
    section: 'overview',
  },
  { labelKey: 'settings.nav.general', section: 'general' },
  { labelKey: 'settings.nav.appearance', section: 'appearance' },
  { labelKey: 'settings.nav.render', section: 'render' },
  {
    labelKey: 'settings.render.markdown',
    descriptionKey: 'settings.render.markdownDesc',
    section: 'render',
  },
  {
    labelKey: 'settings.render.math',
    descriptionKey: 'settings.render.mathDesc',
    section: 'render',
  },
  {
    labelKey: 'settings.render.mathFallback',
    descriptionKey: 'settings.render.mathFallbackDesc',
    section: 'render',
  },
  {
    labelKey: 'settings.render.mermaid',
    descriptionKey: 'settings.render.mermaidDesc',
    section: 'render',
  },
  {
    labelKey: 'settings.render.codeHighlight',
    descriptionKey: 'settings.render.codeHighlightDesc',
    section: 'render',
  },
  {
    labelKey: 'settings.render.filePreview',
    descriptionKey: 'settings.render.filePreviewDesc',
    section: 'render',
  },
  { labelKey: 'settings.nav.anim', section: 'anim' },
  { labelKey: 'settings.anim.master', descriptionKey: 'settings.anim.masterDesc', section: 'anim' },
  { labelKey: 'settings.anim.route', descriptionKey: 'settings.anim.routeDesc', section: 'anim' },
  {
    labelKey: 'settings.anim.message',
    descriptionKey: 'settings.anim.messageDesc',
    section: 'anim',
  },
  { labelKey: 'settings.anim.list', descriptionKey: 'settings.anim.listDesc', section: 'anim' },
  { labelKey: 'settings.anim.stat', descriptionKey: 'settings.anim.statDesc', section: 'anim' },
  { labelKey: 'settings.anim.hub', descriptionKey: 'settings.anim.hubDesc', section: 'anim' },
  { labelKey: 'settings.anim.panel', descriptionKey: 'settings.anim.panelDesc', section: 'anim' },
  { labelKey: 'settings.nav.agent', section: 'agent' },
  { labelKey: 'settings.nav.provider', section: 'provider' },
  { labelKey: 'settings.nav.context', section: 'context' },
  {
    labelKey: 'settings.context.compactionTitle',
    descriptionKey: 'settings.context.compactionDesc',
    section: 'context',
  },
  {
    labelKey: 'settings.context.summaryModel',
    descriptionKey: 'settings.context.summaryModelDesc',
    section: 'context',
  },
  {
    labelKey: 'settings.context.healerTitle',
    descriptionKey: 'settings.context.healerDesc',
    section: 'context',
  },
  { labelKey: 'settings.nav.tools', section: 'tools' },
  {
    labelKey: 'settings.tools.maxTurnsLabel',
    descriptionKey: 'settings.tools.maxTurnsDesc',
    section: 'tools',
  },
  { labelKey: 'settings.nav.safety', section: 'safety' },
  { labelKey: 'settings.nav.browser', section: 'browser' },
  {
    labelKey: 'settings.browser.modeTabs.builtin',
    descriptionKey: 'settings.browser.modeTabs.builtinDesc',
    section: 'browser',
  },
  {
    labelKey: 'settings.browser.modeTabs.extension',
    descriptionKey: 'settings.browser.modeTabs.extensionDesc',
    section: 'browser',
  },
  {
    labelKey: 'settings.browser.modeTabs.cdp',
    descriptionKey: 'settings.browser.modeTabs.cdpDesc',
    section: 'browser',
  },
  { labelKey: 'settings.nav.computer', section: 'computer' },
  {
    labelKey: 'settings.computer.statusTitle',
    descriptionKey: 'settings.computer.statusDesc',
    section: 'computer',
  },
  {
    labelKey: 'settings.computer.paramsTitle',
    descriptionKey: 'settings.computer.paramsDesc',
    section: 'computer',
  },
  { labelKey: 'settings.nav.remote', section: 'remote' },
  { labelKey: 'settings.remote.title', descriptionKey: 'settings.remote.desc', section: 'remote' },
  {
    labelKey: 'settings.remote.lan.title',
    descriptionKey: 'settings.remote.lan.desc',
    section: 'remote',
  },
  {
    labelKey: 'settings.remote.tunnel.title',
    descriptionKey: 'settings.remote.tunnel.desc',
    section: 'remote',
  },
  { labelKey: 'settings.nav.im', section: 'im' },
  { labelKey: 'settings.im.subtitle', descriptionKey: 'settings.im.intro', section: 'im' },
  {
    labelKey: 'settings.im.pairingTitle',
    descriptionKey: 'settings.im.pairingDesc',
    section: 'im',
  },
  { labelKey: 'settings.nav.logs', section: 'logs' },
  {
    labelKey: 'settings.safety.defaultMode',
    descriptionKey: 'settings.safety.defaultModeDesc',
    section: 'safety',
  },
  {
    labelKey: 'settings.safety.confirmTimeout',
    descriptionKey: 'settings.safety.confirmTimeoutDesc',
    section: 'safety',
  },
  {
    labelKey: 'settings.safety.sandboxTitle',
    descriptionKey: 'settings.safety.sandboxDesc',
    section: 'safety',
  },
  {
    labelKey: 'settings.safety.rulesTitle',
    descriptionKey: 'settings.safety.rulesDesc',
    section: 'safety',
  },
  {
    labelKey: 'settings.commands.title',
    descriptionKey: 'settings.commands.subtitle',
    section: 'commands',
  },
  { labelKey: 'settings.commands.createCommand', section: 'commands' },
  {
    labelKey: 'settings.placeholder.rulesTitle',
    descriptionKey: 'settings.placeholder.rulesDesc',
    section: 'rules',
  },
  {
    labelKey: 'settings.placeholder.memoryTitle',
    descriptionKey: 'settings.placeholder.memoryDesc',
    section: 'memory',
  },
  {
    labelKey: 'settings.placeholder.hooksTitle',
    descriptionKey: 'settings.placeholder.hooksDesc',
    section: 'hooks',
  },
  { labelKey: 'settings.nav.migration', section: 'migration' },
  {
    labelKey: 'settings.migration.tabs.external',
    descriptionKey: 'settings.migration.sourcesDesc',
    section: 'migration',
  },
  {
    labelKey: 'settings.migration.exportTitle',
    descriptionKey: 'settings.migration.backupDesc',
    section: 'migration',
  },
  {
    labelKey: 'settings.migration.importTitle',
    descriptionKey: 'settings.migration.mergeNotice',
    section: 'migration',
  },
  { labelKey: 'settings.nav.about', section: 'about' },

  // 通用设置详细项
  {
    labelKey: 'settings.general.theme',
    descriptionKey: 'settings.general.selectTheme',
    section: 'general',
  },
  {
    labelKey: 'settings.general.language',
    descriptionKey: 'settings.general.languageDesc',
    section: 'general',
  },
  {
    labelKey: 'settings.general.defaultUi',
    descriptionKey: 'settings.general.defaultUiDesc',
    section: 'general',
  },
  {
    labelKey: 'settings.general.sendShortcut',
    descriptionKey: 'settings.general.sendShortcutDesc',
    section: 'general',
  },
  {
    labelKey: 'settings.general.followUpBehavior',
    descriptionKey: 'settings.general.followUpBehaviorDesc',
    section: 'general',
  },
  {
    labelKey: 'settings.general.stepDisplay',
    descriptionKey: 'settings.general.stepDisplayDesc',
    section: 'general',
  },
  {
    labelKey: 'settings.general.thinkingTranslation',
    descriptionKey: 'settings.general.thinkingTranslationDesc',
    section: 'general',
  },
  {
    labelKey: 'settings.general.preventSleep',
    descriptionKey: 'settings.general.preventSleepDesc',
    section: 'general',
  },
  {
    labelKey: 'settings.general.preventTabSleep',
    descriptionKey: 'settings.general.preventTabSleepDesc',
    section: 'general',
  },

  // 外观设置详细项
  {
    labelKey: 'settings.appearance.accentColor',
    descriptionKey: 'settings.appearance.accentColorDesc',
    section: 'appearance',
  },
  {
    labelKey: 'settings.appearance.fontSize',
    descriptionKey: 'settings.appearance.fontSizeDesc',
    section: 'appearance',
  },
  {
    labelKey: 'settings.appearance.uiDensity',
    descriptionKey: 'settings.appearance.uiDensityDesc',
    section: 'appearance',
  },
  {
    labelKey: 'settings.appearance.cornerRadius',
    descriptionKey: 'settings.appearance.cornerRadiusDesc',
    section: 'appearance',
  },
  {
    labelKey: 'settings.appearance.rightPanel',
    descriptionKey: 'settings.appearance.rightPanelDesc',
    section: 'appearance',
  },

  // 智能体设置详细项
  { labelKey: 'settings.agent.builtIn', section: 'agent' },
  { labelKey: 'settings.agent.custom', section: 'agent' },
  { labelKey: 'settings.agent.createAgent', section: 'agent' },
  {
    labelKey: 'settings.agent.maxSubagentDepthLabel',
    descriptionKey: 'settings.agent.maxSubagentDepthDesc',
    section: 'agent',
  },

  // 服务商设置详细项
  { labelKey: 'settings.provider.addProvider', section: 'provider' },
  { labelKey: 'settings.provider.providerName', section: 'provider' },
  { labelKey: 'settings.provider.modelName', section: 'provider' },
  { labelKey: 'settings.provider.apiFormat', section: 'provider' },
  { labelKey: 'settings.provider.endpoint', section: 'provider' },
  { labelKey: 'settings.provider.apiKey', section: 'provider' },
  { labelKey: 'settings.provider.balanceUrl', section: 'provider' },
  { labelKey: 'settings.provider.modelsUrl', section: 'provider' },
  {
    labelKey: 'settings.provider.thinkingLevel',
    descriptionKey: 'settings.provider.thinkingModeDesc',
    section: 'provider',
  },

  // 关于设置详细项
  { labelKey: 'settings.about.relatedLinks', section: 'about' },
  { labelKey: 'settings.about.docs', section: 'about' },
];

export function SettingsPage() {
  const { pathname } = useLocation();
  return (
    <section
      key={pathname}
      className="anim-route animate-in fade-in slide-in-from-bottom-1 duration-200 flex-1 overflow-auto"
    >
      <Outlet />
    </section>
  );
}

/** 外观设置：Tab 容器（外观/渲染/动画；路由驱动） */
export function AppearanceSettings() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const tab = pathname.startsWith('/settings/appearance/render')
    ? 'render'
    : pathname.startsWith('/settings/appearance/anim')
      ? 'anim'
      : 'appearance';
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="px-6 py-4">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold text-foreground">{t('settings.nav.appearance')}</h1>
          <p className="text-sm text-muted-foreground">{t('settings.appearance.subtitle')}</p>
        </div>
      </div>
      <Tabs
        value={tab}
        onValueChange={(v) =>
          navigate(
            v === 'appearance'
              ? '/settings/appearance'
              : v === 'render'
                ? '/settings/appearance/render'
                : '/settings/appearance/anim',
          )
        }
      >
        <div className="px-6 py-3">
          <TabsList>
            <TabsTrigger value="appearance" className="gap-1.5">
              <Palette className="size-3.5" />
              {t('settings.nav.appearance')}
            </TabsTrigger>
            <TabsTrigger value="render" className="gap-1.5">
              <Eye className="size-3.5" />
              {t('settings.nav.render')}
            </TabsTrigger>
            <TabsTrigger value="anim" className="gap-1.5">
              <Sparkles className="size-3.5" />
              {t('settings.nav.anim')}
            </TabsTrigger>
          </TabsList>
        </div>
      </Tabs>
      {/* 分区切换入场动画（key=pathname：Tab 切换时重播） */}
      <div
        key={pathname}
        className="anim-route animate-in fade-in slide-in-from-bottom-1 duration-200 flex-1 overflow-auto"
      >
        <Outlet />
      </div>
    </div>
  );
}

/* ===== 渲染设置（render 模块：markdown/公式/图表/高亮/文件预览） ===== */

/** 通用设置行（与 GeneralSettings 行结构对齐：divide-y 分隔 + py-3；children 渲染在描述下方） */
function SettingRow({
  title,
  desc,
  checked,
  disabled,
  onCheckedChange,
  children,
}: {
  title: string;
  desc?: string;
  checked?: boolean;
  disabled?: boolean;
  onCheckedChange?: (v: boolean) => void;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm text-foreground">{title}</span>
        {desc && <span className="text-xs text-muted-foreground">{desc}</span>}
        {children}
      </div>
      {onCheckedChange && (
        <Switch checked={checked} disabled={disabled} onCheckedChange={onCheckedChange} />
      )}
    </div>
  );
}

export function RenderSettingsSection() {
  const { t } = useTranslation();
  const renderSettings = useStore((s) => s.renderSettings);
  const setRenderSetting = useStore((s) => s.setRenderSetting);

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex flex-col gap-3">
        <div className="text-sm font-medium text-foreground">
          {t('settings.render.contentTitle')}
        </div>
        <div className="flex flex-col divide-y divide-border">
          <SettingRow
            title={t('settings.render.markdown')}
            desc={t('settings.render.markdownDesc')}
            checked={renderSettings.markdownEnabled}
            onCheckedChange={(v) => setRenderSetting('markdownEnabled', v)}
          />
          <SettingRow
            title={t('settings.render.math')}
            desc={t('settings.render.mathDesc')}
            checked={renderSettings.mathEnabled}
            onCheckedChange={(v) => setRenderSetting('mathEnabled', v)}
          />
          <SettingRow
            title={t('settings.render.mathFallback')}
            desc={t('settings.render.mathFallbackDesc')}
            checked={renderSettings.mathFallback}
            disabled={!renderSettings.mathEnabled}
            onCheckedChange={(v) => setRenderSetting('mathFallback', v)}
          />
          <SettingRow
            title={t('settings.render.mermaid')}
            desc={t('settings.render.mermaidDesc')}
            checked={renderSettings.mermaidEnabled}
            onCheckedChange={(v) => setRenderSetting('mermaidEnabled', v)}
          />
          <SettingRow
            title={t('settings.render.codeHighlight')}
            desc={t('settings.render.codeHighlightDesc')}
            checked={renderSettings.codeHighlightEnabled}
            onCheckedChange={(v) => setRenderSetting('codeHighlightEnabled', v)}
          />
          <SettingRow
            title={t('settings.render.filePreview')}
            desc={t('settings.render.filePreviewDesc')}
            checked={renderSettings.filePreviewEnabled}
            onCheckedChange={(v) => setRenderSetting('filePreviewEnabled', v)}
          />
        </div>
      </div>
    </div>
  );
}

/* ===== 动画设置（外观页「动画」Tab：总开关 + 分开关 + 系统减弱动态联动） ===== */

export function AnimSettingsSection() {
  const { t } = useTranslation();
  const animationSettings = useStore((s) => s.animationSettings);
  const setAnimationSetting = useStore((s) => s.setAnimationSetting);
  // 系统开启"减弱动态效果"：全部动画强制停用，开关禁用并显示为关（实时生效）
  const reduced = useReducedMotion();
  const masterOff = !animationSettings.enabled;
  const catDisabled = reduced || masterOff;
  const catChecked = (v: boolean) => v && !catDisabled;

  return (
    <div className="flex flex-col gap-6 p-6">
      {reduced && (
        <div className="rounded-md border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
          {t('settings.anim.reducedMotionNotice')}
        </div>
      )}
      <div className="flex flex-col gap-3">
        <div className="text-sm font-medium text-foreground">{t('settings.anim.groupTitle')}</div>
        <div className="flex flex-col divide-y divide-border">
          <SettingRow
            title={t('settings.anim.master')}
            desc={t('settings.anim.masterDesc')}
            checked={animationSettings.enabled && !reduced}
            disabled={reduced}
            onCheckedChange={(v) => setAnimationSetting('enabled', v)}
          />
          <SettingRow
            title={t('settings.anim.route')}
            desc={t('settings.anim.routeDesc')}
            checked={catChecked(animationSettings.route)}
            disabled={catDisabled}
            onCheckedChange={(v) => setAnimationSetting('route', v)}
          />
          <SettingRow
            title={t('settings.anim.message')}
            desc={t('settings.anim.messageDesc')}
            checked={catChecked(animationSettings.message)}
            disabled={catDisabled}
            onCheckedChange={(v) => setAnimationSetting('message', v)}
          />
          <SettingRow
            title={t('settings.anim.list')}
            desc={t('settings.anim.listDesc')}
            checked={catChecked(animationSettings.list)}
            disabled={catDisabled}
            onCheckedChange={(v) => setAnimationSetting('list', v)}
          />
          <SettingRow
            title={t('settings.anim.stat')}
            desc={t('settings.anim.statDesc')}
            checked={catChecked(animationSettings.stat)}
            disabled={catDisabled}
            onCheckedChange={(v) => setAnimationSetting('stat', v)}
          />
          <SettingRow
            title={t('settings.anim.hub')}
            desc={t('settings.anim.hubDesc')}
            checked={catChecked(animationSettings.hub)}
            disabled={catDisabled}
            onCheckedChange={(v) => setAnimationSetting('hub', v)}
          />
          <SettingRow
            title={t('settings.anim.panel')}
            desc={t('settings.anim.panelDesc')}
            checked={catChecked(animationSettings.panel)}
            disabled={catDisabled}
            onCheckedChange={(v) => setAnimationSetting('panel', v)}
          />
        </div>
      </div>
    </div>
  );
}

/* ===== 安全设置（safety 统一权限系统） ===== */

/** 安全设置默认值（后端 config 缺 safety 段时的展示兜底） */
const SAFETY_FALLBACK: SafetyConfig = {
  defaultMode: 'ask',
  confirmTimeoutMinutes: 5,
  blockDangerousCommands: true,
  cautionPolicy: 'ask',
  rules: { allow: [], deny: [], ask: [] },
  protectedPaths: ['~/.ssh', '~/.gnupg', '~/.aws'],
  review: {
    enabled: true,
    model: '',
    reasoningEffort: 'off',
    sensitivity: 'medium',
    timeoutMs: 30000,
    onReviewFailure: 'ask',
    cacheTtlMs: 60000,
    maxIntentChars: 4000,
  },
};

/** 规则列表编辑器（allow/deny/ask 同构） */
function SafetyRuleList({
  titleKey,
  descKey,
  rules,
  onAdd,
  onRemove,
  accentClass,
}: {
  titleKey: string;
  descKey: string;
  rules: string[];
  onAdd: (rule: string) => void;
  onRemove: (rule: string) => void;
  accentClass: string;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState('');

  const add = () => {
    const trimmed = draft.trim();
    if (!trimmed) return;
    if (rules.includes(trimmed)) {
      toast.error(t('settings.safety.ruleDuplicate'));
      return;
    }
    onAdd(trimmed);
    setDraft('');
  };

  return (
    <div className="flex flex-col gap-2 py-3">
      <div className="flex items-center gap-2">
        <span className={cn('size-2 shrink-0 rounded-full', accentClass)} />
        <span className="text-sm font-medium text-foreground">{t(titleKey)}</span>
        <Badge
          variant="secondary"
          className="px-1.5 py-0 text-[10px] font-normal text-muted-foreground"
        >
          {rules.length}
        </Badge>
      </div>
      <p className="text-xs text-muted-foreground">{t(descKey)}</p>
      {rules.length > 0 && (
        <div className="flex flex-col gap-1">
          {rules.map((rule) => (
            <div
              key={rule}
              className="flex items-center justify-between gap-2 rounded-md border border-border bg-muted/30 px-2 py-1"
            >
              <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">
                {rule}
              </code>
              <Button
                variant="ghost"
                size="sm"
                className="h-6 w-6 shrink-0 p-0 text-muted-foreground hover:text-destructive"
                onClick={() => onRemove(rule)}
                title={t('common.delete')}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </div>
          ))}
        </div>
      )}
      <div className="flex items-center gap-2">
        <Input
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              add();
            }
          }}
          placeholder="terminal(git *)"
          className="h-8 flex-1 font-mono text-xs"
        />
        <Button
          variant="outline"
          size="sm"
          className="h-8 shrink-0 gap-1"
          onClick={add}
          disabled={!draft.trim()}
        >
          <Plus className="size-3.5" />
          <span className="hidden sm:inline">{t('settings.safety.addRule')}</span>
        </Button>
      </div>
    </div>
  );
}

export function SafetySettings() {
  const { t } = useTranslation();
  const { appConfig, apiConfig, updateAppConfig } = useConfig();
  const [pathDraft, setPathDraft] = useState('');
  const safety = appConfig?.safety ?? SAFETY_FALLBACK;
  const workingDirectory = useStore((s) => s.workingDirectory);
  // 完全访问警告弹窗（全局默认模式同样需要勾选风险确认）
  const [skipDialogOpen, setSkipDialogOpen] = useState(false);
  const [skipAcknowledged, setSkipAcknowledged] = useState(false);
  // 项目级规则
  const [projectCwd, setProjectCwd] = useState(workingDirectory ?? '');
  const [projectRules, setProjectRules] = useState<SafetyRules>({ allow: [], deny: [], ask: [] });
  const [projectLoading, setProjectLoading] = useState(false);
  const [projectError, setProjectError] = useState('');
  const models = apiConfig?.providers.flatMap((p) => p.models) ?? [];
  // 审查推理挡位：优先取所选审查模型的等级库；继承主模型时回退默认模型的等级库
  const reviewModel =
    models.find((m) => m.id === safety.review.model) ??
    models.find((m) => m.id === appConfig?.agent.defaultModel);
  const reviewLevels =
    reviewModel?.thinkingLevels && reviewModel.thinkingLevels.length > 0
      ? reviewModel.thinkingLevels
      : DEFAULT_LEVELS;
  const storedEffort = safety.review.reasoningEffort;
  const storedEffortInLevels = reviewLevels.some((level) => level.effort === storedEffort);

  const patchSafety = async (patch: Partial<typeof SAFETY_FALLBACK>) => {
    try {
      await updateAppConfig({ safety: { ...safety, ...patch } });
    } catch {
      // toast 已在 useConfig 内处理
    }
  };

  const patchReview = (patch: Partial<typeof SAFETY_FALLBACK.review>) => {
    void patchSafety({ review: { ...safety.review, ...patch } });
  };

  /** 切换全局默认权限模式：选择完全访问时先弹警告 */
  const handleDefaultModeChange = (mode: string) => {
    if (mode === 'skip' && safety.defaultMode !== 'skip') {
      setSkipAcknowledged(false);
      setSkipDialogOpen(true);
      return;
    }
    void patchSafety({ defaultMode: mode as typeof safety.defaultMode });
  };

  /** 读取项目目录的权限规则 */
  const loadProjectRules = async (cwd: string) => {
    const trimmed = cwd.trim();
    if (!trimmed) return;
    setProjectLoading(true);
    setProjectError('');
    try {
      const result = await api.getProjectRules(trimmed);
      setProjectRules(result.rules);
    } catch {
      setProjectRules({ allow: [], deny: [], ask: [] });
      setProjectError(t('settings.safety.projectRulesError'));
    } finally {
      setProjectLoading(false);
    }
  };

  /** 写入项目规则（增删后立即持久化） */
  const patchProjectRules = (
    list: 'allow' | 'deny' | 'ask',
    mutate: (rules: string[]) => string[],
  ) => {
    const next: SafetyRules = { ...projectRules, [list]: mutate([...projectRules[list]]) };
    setProjectRules(next);
    void api
      .updateProjectRules(projectCwd.trim(), next)
      .then((result) => setProjectRules(result.rules))
      .catch(() => setProjectError(t('settings.safety.projectRulesError')));
  };

  const patchRules = (list: 'allow' | 'deny' | 'ask', mutate: (rules: string[]) => string[]) => {
    void patchSafety({ rules: { ...safety.rules, [list]: mutate([...safety.rules[list]]) } });
  };

  const addProtectedPath = () => {
    const trimmed = pathDraft.trim();
    if (!trimmed) return;
    if (safety.protectedPaths.includes(trimmed)) return;
    void patchSafety({ protectedPaths: [...safety.protectedPaths, trimmed] });
    setPathDraft('');
  };

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-foreground">{t('settings.safety.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('settings.safety.subtitle')}</p>
      </div>

      {/* 权限模式 */}
      <div className="flex flex-col gap-3">
        <div className="text-sm font-medium text-foreground">{t('settings.safety.modeTitle')}</div>
        <div className="flex flex-col divide-y divide-border">
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.safety.defaultMode')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.safety.defaultModeDesc')}
              </span>
            </div>
            <Select value={safety.defaultMode} onValueChange={handleDefaultModeChange}>
              <SelectTrigger className="h-8 w-40 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectItem value="ask">{t('permissionMode.ask.label')}</SelectItem>
                <SelectItem value="auto">{t('permissionMode.auto.label')}</SelectItem>
                <SelectItem value="skip">{t('permissionMode.skip.label')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.safety.confirmTimeout')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.safety.confirmTimeoutDesc')}
              </span>
            </div>
            <Input
              type="number"
              min={0}
              max={1440}
              value={safety.confirmTimeoutMinutes}
              onChange={(e) => {
                const v = Math.max(0, Math.min(1440, Number(e.target.value) || 0));
                void patchSafety({ confirmTimeoutMinutes: v });
              }}
              className="h-8 w-24 shrink-0 text-right"
            />
          </div>
        </div>
      </div>

      {/* 自动审查（auto 档：第二模型裁决写操作/命令/外部操作） */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <div className="text-sm font-medium text-foreground">
            {t('settings.safety.reviewTitle')}
          </div>
          <Badge
            variant="secondary"
            className="px-1.5 py-0 text-[10px] font-normal text-muted-foreground"
          >
            AI
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">{t('settings.safety.reviewDesc')}</p>
        <div className="flex flex-col divide-y divide-border">
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.safety.reviewEnabled')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.safety.reviewEnabledDesc')}
              </span>
            </div>
            <Switch
              checked={safety.review.enabled}
              onCheckedChange={(v) => patchReview({ enabled: v })}
            />
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.safety.reviewModel')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.safety.reviewModelDesc')}
              </span>
            </div>
            <Select
              value={safety.review.model || 'inherit'}
              onValueChange={(v) => patchReview({ model: v === 'inherit' ? '' : v })}
              disabled={!safety.review.enabled}
            >
              <SelectTrigger className="h-8 w-52 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectItem value="inherit">{t('settings.safety.reviewModelInherit')}</SelectItem>
                {models.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.safety.reviewEffort')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.safety.reviewEffortDesc')}
              </span>
            </div>
            <Select
              value={safety.review.reasoningEffort}
              onValueChange={(v) =>
                patchReview({ reasoningEffort: v as typeof safety.review.reasoningEffort })
              }
              disabled={!safety.review.enabled}
            >
              <SelectTrigger className="h-8 w-32 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                {!storedEffortInLevels && storedEffort && (
                  <SelectItem value={storedEffort}>{`当前：${storedEffort}`}</SelectItem>
                )}
                {reviewLevels.map((level) => (
                  <SelectItem key={level.id} value={level.effort}>
                    {level.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">
                {t('settings.safety.reviewSensitivity')}
              </span>
              <span className="text-xs text-muted-foreground">
                {t('settings.safety.reviewSensitivityDesc')}
              </span>
            </div>
            <Select
              value={safety.review.sensitivity}
              onValueChange={(v) =>
                patchReview({ sensitivity: v as typeof safety.review.sensitivity })
              }
              disabled={!safety.review.enabled}
            >
              <SelectTrigger className="h-8 w-52 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectItem value="low">{t('settings.safety.reviewSensitivityLow')}</SelectItem>
                <SelectItem value="medium">
                  {t('settings.safety.reviewSensitivityMedium')}
                </SelectItem>
                <SelectItem value="high">{t('settings.safety.reviewSensitivityHigh')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.safety.reviewTimeout')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.safety.reviewTimeoutDesc')}
              </span>
            </div>
            <Input
              type="number"
              min={1000}
              max={300000}
              step={1000}
              value={safety.review.timeoutMs}
              onChange={(e) => {
                const v = Math.max(1000, Math.min(300000, Number(e.target.value) || 30000));
                patchReview({ timeoutMs: v });
              }}
              disabled={!safety.review.enabled}
              className="h-8 w-28 shrink-0 text-right"
            />
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.safety.reviewFallback')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.safety.reviewFallbackDesc')}
              </span>
            </div>
            <Select
              value={safety.review.onReviewFailure}
              onValueChange={(v) =>
                patchReview({ onReviewFailure: v as typeof safety.review.onReviewFailure })
              }
              disabled={!safety.review.enabled}
            >
              <SelectTrigger className="h-8 w-32 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectItem value="ask">{t('settings.safety.reviewFallbackAsk')}</SelectItem>
                <SelectItem value="deny">{t('settings.safety.reviewFallbackDeny')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.safety.reviewCache')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.safety.reviewCacheDesc')}
              </span>
            </div>
            <Input
              type="number"
              min={0}
              max={3600}
              step={10}
              value={Math.round(safety.review.cacheTtlMs / 1000)}
              onChange={(e) => {
                const seconds = Math.max(0, Math.min(3600, Number(e.target.value) || 0));
                patchReview({ cacheTtlMs: seconds * 1000 });
              }}
              disabled={!safety.review.enabled}
              className="h-8 w-24 shrink-0 text-right"
            />
          </div>
        </div>
      </div>

      {/* 智能拦截 */}
      <div className="flex flex-col gap-3">
        <div className="text-sm font-medium text-foreground">
          {t('settings.safety.sandboxTitle')}
        </div>
        <p className="text-xs text-muted-foreground">{t('settings.safety.sandboxDesc')}</p>
        <div className="flex flex-col divide-y divide-border">
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.safety.blockDangerous')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.safety.blockDangerousDesc')}
              </span>
            </div>
            <Switch
              checked={safety.blockDangerousCommands}
              onCheckedChange={(v) => void patchSafety({ blockDangerousCommands: v })}
            />
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.safety.cautionPolicy')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.safety.cautionPolicyDesc')}
              </span>
            </div>
            <Select
              value={safety.cautionPolicy}
              onValueChange={(v) =>
                void patchSafety({ cautionPolicy: v as typeof safety.cautionPolicy })
              }
            >
              <SelectTrigger className="h-8 w-32 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectItem value="ask">{t('settings.safety.cautionAsk')}</SelectItem>
                <SelectItem value="deny">{t('settings.safety.cautionDeny')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-2 py-3">
            <span className="text-sm text-foreground">{t('settings.safety.protectedPaths')}</span>
            <span className="text-xs text-muted-foreground">
              {t('settings.safety.protectedPathsDesc')}
            </span>
            {safety.protectedPaths.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {safety.protectedPaths.map((p) => (
                  <Badge
                    key={p}
                    variant="secondary"
                    className="gap-1 py-0.5 pl-2 pr-1 font-mono text-[11px]"
                  >
                    {p}
                    <button
                      className="rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-destructive"
                      onClick={() =>
                        void patchSafety({
                          protectedPaths: safety.protectedPaths.filter((x) => x !== p),
                        })
                      }
                      title={t('common.delete')}
                    >
                      <X className="size-3" />
                    </button>
                  </Badge>
                ))}
              </div>
            )}
            <div className="flex items-center gap-2">
              <Input
                value={pathDraft}
                onChange={(e) => setPathDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    addProtectedPath();
                  }
                }}
                placeholder="~/.ssh"
                className="h-8 flex-1 font-mono text-xs"
              />
              <Button
                variant="outline"
                size="sm"
                className="h-8 shrink-0 gap-1"
                onClick={addProtectedPath}
                disabled={!pathDraft.trim()}
              >
                <Plus className="size-3.5" />
              </Button>
            </div>
            {/* 硬保护只读展示 */}
            <div className="flex items-center gap-1.5 rounded-md border border-border bg-muted/20 px-2 py-1">
              <ShieldCheck className="size-3 shrink-0 text-muted-foreground" />
              <span className="text-[11px] text-muted-foreground">
                {t('settings.safety.hardProtected')}
                <code className="mx-1 font-mono">~/.moss/config</code>
                {t('settings.safety.hardProtectedDesc')}
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* 规则表 */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <div className="text-sm font-medium text-foreground">
            {t('settings.safety.rulesTitle')}
          </div>
          <Badge
            variant="secondary"
            className="px-1.5 py-0 text-[10px] font-normal text-muted-foreground"
          >
            {t('settings.safety.globalBadge')}
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">{t('settings.safety.rulesDesc')}</p>
        <details className="rounded-md border border-border bg-muted/20 px-2 py-1.5">
          <summary className="cursor-pointer select-none text-xs text-muted-foreground">
            {t('settings.safety.syntaxHelp')}
          </summary>
          <pre className="mt-2 whitespace-pre-wrap break-all font-mono text-[11px] leading-relaxed text-foreground">
            {t('settings.safety.syntaxExamples')}
          </pre>
        </details>
        <div className="flex flex-col divide-y divide-border">
          <SafetyRuleList
            titleKey="settings.safety.denyRules"
            descKey="settings.safety.denyRulesDesc"
            rules={safety.rules.deny}
            onAdd={(rule) => patchRules('deny', (r) => [...r, rule])}
            onRemove={(rule) => patchRules('deny', (r) => r.filter((x) => x !== rule))}
            accentClass="bg-danger"
          />
          <SafetyRuleList
            titleKey="settings.safety.askRules"
            descKey="settings.safety.askRulesDesc"
            rules={safety.rules.ask}
            onAdd={(rule) => patchRules('ask', (r) => [...r, rule])}
            onRemove={(rule) => patchRules('ask', (r) => r.filter((x) => x !== rule))}
            accentClass="bg-warning"
          />
          <SafetyRuleList
            titleKey="settings.safety.allowRules"
            descKey="settings.safety.allowRulesDesc"
            rules={safety.rules.allow}
            onAdd={(rule) => patchRules('allow', (r) => [...r, rule])}
            onRemove={(rule) => patchRules('allow', (r) => r.filter((x) => x !== rule))}
            accentClass="bg-success"
          />
        </div>
      </div>

      {/* 项目级规则（{cwd}/.moss/permissions.json；优先级 会话 > 项目 > 全局） */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <div className="text-sm font-medium text-foreground">
            {t('settings.safety.projectRulesTitle')}
          </div>
          <Badge
            variant="secondary"
            className="px-1.5 py-0 text-[10px] font-normal text-muted-foreground"
          >
            {t('settings.safety.projectBadge')}
          </Badge>
        </div>
        <p className="text-xs text-muted-foreground">{t('settings.safety.projectRulesDesc')}</p>
        <div className="flex items-center gap-2">
          <Input
            value={projectCwd}
            onChange={(e) => setProjectCwd(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') {
                e.preventDefault();
                void loadProjectRules(projectCwd);
              }
            }}
            placeholder={t('settings.safety.projectRulesCwdHint')}
            className="h-8 flex-1 font-mono text-xs"
          />
          <Button
            variant="outline"
            size="sm"
            className="h-8 shrink-0 gap-1"
            disabled={projectLoading || !projectCwd.trim()}
            onClick={() => void loadProjectRules(projectCwd)}
          >
            {projectLoading ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {t('settings.safety.projectRulesLoad')}
          </Button>
        </div>
        {projectError && <p className="text-xs text-destructive">{projectError}</p>}
        <div className="flex flex-col divide-y divide-border">
          <SafetyRuleList
            titleKey="settings.safety.denyRules"
            descKey="settings.safety.denyRulesDesc"
            rules={projectRules.deny}
            onAdd={(rule) => patchProjectRules('deny', (r) => [...r, rule])}
            onRemove={(rule) => patchProjectRules('deny', (r) => r.filter((x) => x !== rule))}
            accentClass="bg-danger"
          />
          <SafetyRuleList
            titleKey="settings.safety.askRules"
            descKey="settings.safety.askRulesDesc"
            rules={projectRules.ask}
            onAdd={(rule) => patchProjectRules('ask', (r) => [...r, rule])}
            onRemove={(rule) => patchProjectRules('ask', (r) => r.filter((x) => x !== rule))}
            accentClass="bg-warning"
          />
          <SafetyRuleList
            titleKey="settings.safety.allowRules"
            descKey="settings.safety.allowRulesDesc"
            rules={projectRules.allow}
            onAdd={(rule) => patchProjectRules('allow', (r) => [...r, rule])}
            onRemove={(rule) => patchProjectRules('allow', (r) => r.filter((x) => x !== rule))}
            accentClass="bg-success"
          />
        </div>
      </div>

      {/* 完全访问警告（全局默认模式） */}
      <ConfirmDialog
        open={skipDialogOpen}
        onOpenChange={(open) => {
          setSkipDialogOpen(open);
          if (!open) setSkipAcknowledged(false);
        }}
        title={t('permissionMode.skipWarning.title')}
        description={t('permissionMode.skipWarning.desc')}
        confirmText={t('permissionMode.skipWarning.confirm')}
        cancelText={t('permissionMode.skipWarning.cancel')}
        variant="danger"
        requireAcknowledge={t('permissionMode.skipWarning.ack')}
        acknowledgeChecked={skipAcknowledged}
        onAcknowledgeChange={setSkipAcknowledged}
        onConfirm={() => patchSafety({ defaultMode: 'skip' })}
      />
    </div>
  );
}

/* ===== 上下文引擎设置（压缩 / 摘要模型 / 自愈） ===== */

/** 请求体字节上限默认值（MiB）——与后端 context.maxRequestBytes 默认一致 */
const DEFAULT_MAX_REQUEST_BYTES_MB = 8;

const CONTEXT_FALLBACK: ContextEngineConfig = {
  compaction: {
    enabled: true,
    compactRatio: 0.8,
    tailKeepRatio: 0.16,
    summaryMaxTokens: 8192,
    minFoldTokens: 400,
    summaryModel: 'inherit',
  },
  healer: { enabled: true, toolNameFuzzy: true, schemaFix: true },
  telemetry: { enabled: true },
  toolResultSummary: { enabled: false, model: '', reasoningEffort: 'off', minChars: 400 },
  maxRequestBytes: DEFAULT_MAX_REQUEST_BYTES_MB * 1024 * 1024,
};

/** 上下文引擎设置行（标题 + 描述 + 控件；复用 safety/render 的行样式） */
function ContextSettingRow({
  title,
  desc,
  children,
}: {
  title: string;
  desc?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-2 border-b border-border/60 py-3 last:border-b-0 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{title}</span>
        {desc ? <span className="text-xs text-muted-foreground">{desc}</span> : null}
      </div>
      {children}
    </div>
  );
}

/** 上下文设置：Tab 容器（引擎/规则/记忆；路由驱动） */
export function ContextSettings() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const suffix = pathname.startsWith('/settings/context/')
    ? pathname.slice('/settings/context/'.length)
    : '';
  const tab = ['rules', 'memory'].includes(suffix) ? suffix : 'engine';

  return (
    <div className="flex h-full flex-col overflow-hidden">
      {/* 标题区：左标题右操作 */}
      <div className="flex flex-col gap-4 px-6 py-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold text-foreground">{t('settings.nav.context')}</h1>
          <p className="text-sm text-muted-foreground">{t('settings.context.subtitle')}</p>
        </div>
      </div>
      <Tabs
        value={tab}
        onValueChange={(v) =>
          navigate(v === 'engine' ? '/settings/context' : `/settings/context/${v}`)
        }
      >
        <div className="px-6 py-3">
          <TabsList>
            <TabsTrigger value="engine" className="gap-1.5">
              <Activity className="size-3.5" />
              {t('settings.context.tabEngine')}
            </TabsTrigger>
            <TabsTrigger value="rules" className="gap-1.5">
              <ClipboardList className="size-3.5" />
              {t('settings.nav.rules')}
            </TabsTrigger>
            <TabsTrigger value="memory" className="gap-1.5">
              <Notebook className="size-3.5" />
              {t('settings.nav.memory')}
            </TabsTrigger>
          </TabsList>
        </div>
      </Tabs>
      {/* 分区切换入场动画（key=pathname：Tab 切换时重播） */}
      <div
        key={pathname}
        className="anim-route animate-in fade-in slide-in-from-bottom-1 duration-200 flex-1 overflow-auto"
      >
        <Outlet />
      </div>
    </div>
  );
}

/** 引擎设置（上下文压缩 / 摘要模型 / 自愈） */
export function ContextEngineSettings() {
  const { t } = useTranslation();
  const { appConfig, apiConfig, updateAppConfig } = useConfig();
  const context = appConfig?.context ?? CONTEXT_FALLBACK;
  const models = apiConfig?.providers.flatMap((p) => p.models) ?? [];
  // 工具结果摘要：模型与推理挡位动态取所选模型的 thinkingLevels（默认继承主模型）
  const toolSummary = context.toolResultSummary ?? {
    enabled: false,
    model: '',
    reasoningEffort: 'off',
    minChars: 400,
  };
  const toolSummaryModel =
    models.find((m) => m.id === toolSummary.model) ??
    models.find((m) => m.id === appConfig?.agent.defaultModel);
  const toolSummaryLevels =
    toolSummaryModel?.thinkingLevels && toolSummaryModel.thinkingLevels.length > 0
      ? toolSummaryModel.thinkingLevels
      : DEFAULT_LEVELS;
  const toolSummaryEffortInLevels = toolSummaryLevels.some(
    (level) => level.effort === toolSummary.reasoningEffort,
  );

  const patchContext = (patch: Partial<ContextEngineConfig>) => {
    void updateAppConfig({ context: { ...context, ...patch } }).catch(() => {
      // toast 已在 useConfig 内处理
    });
  };
  const patchCompaction = (patch: Partial<ContextEngineConfig['compaction']>) => {
    patchContext({ compaction: { ...context.compaction, ...patch } });
  };
  const patchToolSummary = (patch: Partial<typeof toolSummary>) => {
    patchContext({ toolResultSummary: { ...toolSummary, ...patch } });
  };

  return (
    <div className="flex flex-col gap-6 p-6">
      {/* 上下文压缩 */}
      <div className="flex flex-col gap-1">
        <div className="text-sm font-medium text-foreground">
          {t('settings.context.compactionTitle')}
        </div>
        <div className="text-xs text-muted-foreground">{t('settings.context.compactionDesc')}</div>
        <div className="mt-2 flex flex-col rounded-lg border border-border px-4">
          <ContextSettingRow
            title={t('settings.context.compactionEnabled')}
            desc={t('settings.context.compactionEnabledDesc')}
          >
            <Switch
              checked={context.compaction.enabled}
              onCheckedChange={(v) => patchCompaction({ enabled: v })}
            />
          </ContextSettingRow>
          <ContextSettingRow
            title={t('settings.context.compactRatio')}
            desc={t('settings.context.compactRatioDesc')}
          >
            <div className="flex items-center gap-2">
              <input
                type="range"
                min={0.5}
                max={0.95}
                step={0.05}
                value={context.compaction.compactRatio}
                onChange={(e) => patchCompaction({ compactRatio: Number(e.target.value) })}
                className="w-32"
                disabled={!context.compaction.enabled}
              />
              <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">
                {Math.round(context.compaction.compactRatio * 100)}%
              </span>
            </div>
          </ContextSettingRow>
          <ContextSettingRow
            title={t('settings.context.tailKeepRatio')}
            desc={t('settings.context.tailKeepRatioDesc')}
          >
            <div className="flex items-center gap-2">
              <input
                type="range"
                min={0.05}
                max={0.5}
                step={0.01}
                value={context.compaction.tailKeepRatio}
                onChange={(e) => patchCompaction({ tailKeepRatio: Number(e.target.value) })}
                className="w-32"
                disabled={!context.compaction.enabled}
              />
              <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">
                {Math.round(context.compaction.tailKeepRatio * 100)}%
              </span>
            </div>
          </ContextSettingRow>
          <ContextSettingRow
            title={t('settings.context.summaryMaxTokens')}
            desc={t('settings.context.summaryMaxTokensDesc')}
          >
            <Input
              type="number"
              min={512}
              max={32768}
              value={context.compaction.summaryMaxTokens}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v >= 512 && v <= 32768) {
                  patchCompaction({ summaryMaxTokens: Math.round(v) });
                }
              }}
              className="w-28"
              disabled={!context.compaction.enabled}
            />
          </ContextSettingRow>
          <ContextSettingRow
            title={t('settings.context.summaryModel')}
            desc={t('settings.context.summaryModelDesc')}
          >
            <Select
              value={context.compaction.summaryModel}
              onValueChange={(v) => patchCompaction({ summaryModel: v })}
              disabled={!context.compaction.enabled}
            >
              <SelectTrigger className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="inherit">{t('settings.context.summaryModelInherit')}</SelectItem>
                {models.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </ContextSettingRow>
          <ContextSettingRow
            title={t('settings.context.maxRequestBytes')}
            desc={t('settings.context.maxRequestBytesDesc')}
          >
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min={0.25}
                max={64}
                step={0.5}
                value={
                  Math.round(
                    ((context.maxRequestBytes ?? DEFAULT_MAX_REQUEST_BYTES_MB * 1024 * 1024) /
                      (1024 * 1024)) *
                      100,
                  ) / 100
                }
                onChange={(e) => {
                  const mb = Number(e.target.value);
                  if (Number.isFinite(mb) && mb >= 0.25 && mb <= 64) {
                    patchContext({ maxRequestBytes: Math.round(mb * 1024 * 1024) });
                  }
                }}
                className="w-24"
              />
              <span className="text-xs text-muted-foreground">MiB</span>
            </div>
          </ContextSettingRow>
          <ContextSettingRow
            title={t('settings.context.maxContextRatio')}
            desc={t('settings.context.maxContextRatioDesc')}
          >
            <div className="flex items-center gap-2">
              <input
                type="range"
                min={0.3}
                max={0.95}
                step={0.05}
                value={context.compaction.maxContextRatio ?? 0.75}
                onChange={(e) => patchCompaction({ maxContextRatio: Number(e.target.value) })}
                className="w-32"
                disabled={!context.compaction.enabled}
              />
              <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">
                {Math.round((context.compaction.maxContextRatio ?? 0.75) * 100)}%
              </span>
            </div>
          </ContextSettingRow>
          <ContextSettingRow
            title={t('settings.context.emergencyRatio')}
            desc={t('settings.context.emergencyRatioDesc')}
          >
            <div className="flex items-center gap-2">
              <input
                type="range"
                min={0.5}
                max={1}
                step={0.05}
                value={context.compaction.emergencyRatio ?? 0.95}
                onChange={(e) => patchCompaction({ emergencyRatio: Number(e.target.value) })}
                className="w-32"
                disabled={!context.compaction.enabled}
              />
              <span className="w-10 text-right text-xs tabular-nums text-muted-foreground">
                {Math.round((context.compaction.emergencyRatio ?? 0.95) * 100)}%
              </span>
            </div>
          </ContextSettingRow>
          <ContextSettingRow
            title={t('settings.context.growthNudgeTokens')}
            desc={t('settings.context.growthNudgeTokensDesc')}
          >
            <Input
              type="number"
              min={1000}
              max={500000}
              step={1000}
              value={context.compaction.growthNudgeTokens ?? 50000}
              onChange={(e) => {
                const v = Number(e.target.value);
                if (Number.isFinite(v) && v >= 1000 && v <= 500000) {
                  patchCompaction({ growthNudgeTokens: Math.round(v) });
                }
              }}
              className="w-28"
              disabled={!context.compaction.enabled}
            />
          </ContextSettingRow>
          <ContextSettingRow
            title={t('settings.context.toolResultMaxBytes')}
            desc={t('settings.context.toolResultMaxBytesDesc')}
          >
            <div className="flex items-center gap-2">
              <Input
                type="number"
                min={16}
                max={2048}
                step={16}
                value={Math.round((context.compaction.toolResultMaxBytes ?? 200 * 1024) / 1024)}
                onChange={(e) => {
                  const kb = Number(e.target.value);
                  if (Number.isFinite(kb) && kb >= 16 && kb <= 2048) {
                    patchCompaction({ toolResultMaxBytes: Math.round(kb * 1024) });
                  }
                }}
                className="w-24"
              />
              <span className="text-xs text-muted-foreground">KiB</span>
            </div>
          </ContextSettingRow>
        </div>
      </div>

      {/* 工具结果摘要 */}
      <div className="flex flex-col gap-1">
        <div className="text-sm font-medium text-foreground">
          {t('settings.context.toolResultSummaryTitle')}
        </div>
        <div className="text-xs text-muted-foreground">
          {t('settings.context.toolResultSummaryDesc')}
        </div>
        <div className="mt-2 flex flex-col rounded-lg border border-border px-4">
          <ContextSettingRow
            title={t('settings.context.toolResultSummaryEnabled')}
            desc={t('settings.context.toolResultSummaryEnabledDesc')}
          >
            <Switch
              checked={toolSummary.enabled}
              onCheckedChange={(v) => patchToolSummary({ enabled: v })}
            />
          </ContextSettingRow>
          <ContextSettingRow
            title={t('settings.context.toolResultSummaryModel')}
            desc={t('settings.context.toolResultSummaryModelDesc')}
          >
            <Select
              value={toolSummary.model || 'inherit'}
              onValueChange={(v) => patchToolSummary({ model: v === 'inherit' ? '' : v })}
              disabled={!toolSummary.enabled}
            >
              <SelectTrigger className="w-48">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="inherit">
                  {t('settings.context.toolResultSummaryModelInherit')}
                </SelectItem>
                {models.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </ContextSettingRow>
          <ContextSettingRow
            title={t('settings.context.toolResultSummaryEffort')}
            desc={t('settings.context.toolResultSummaryEffortDesc')}
          >
            <Select
              value={toolSummary.reasoningEffort}
              onValueChange={(v) => patchToolSummary({ reasoningEffort: v })}
              disabled={!toolSummary.enabled}
            >
              <SelectTrigger className="w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {!toolSummaryEffortInLevels && toolSummary.reasoningEffort && (
                  <SelectItem value={toolSummary.reasoningEffort}>
                    {`当前：${toolSummary.reasoningEffort}`}
                  </SelectItem>
                )}
                {toolSummaryLevels.map((level) => (
                  <SelectItem key={level.id} value={level.effort}>
                    {level.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </ContextSettingRow>
        </div>
      </div>

      {/* 工具调用自愈 */}
      <div className="flex flex-col gap-1">
        <div className="text-sm font-medium text-foreground">
          {t('settings.context.healerTitle')}
        </div>
        <div className="text-xs text-muted-foreground">{t('settings.context.healerDesc')}</div>
        <div className="mt-2 flex flex-col rounded-lg border border-border px-4">
          <ContextSettingRow
            title={t('settings.context.healerEnabled')}
            desc={t('settings.context.healerEnabledDesc')}
          >
            <Switch
              checked={context.healer.enabled}
              onCheckedChange={(v) => patchContext({ healer: { ...context.healer, enabled: v } })}
            />
          </ContextSettingRow>
          <ContextSettingRow
            title={t('settings.context.toolNameFuzzy')}
            desc={t('settings.context.toolNameFuzzyDesc')}
          >
            <Switch
              checked={context.healer.toolNameFuzzy}
              disabled={!context.healer.enabled}
              onCheckedChange={(v) =>
                patchContext({ healer: { ...context.healer, toolNameFuzzy: v } })
              }
            />
          </ContextSettingRow>
          <ContextSettingRow
            title={t('settings.context.schemaFix')}
            desc={t('settings.context.schemaFixDesc')}
          >
            <Switch
              checked={context.healer.schemaFix}
              disabled={!context.healer.enabled}
              onCheckedChange={(v) => patchContext({ healer: { ...context.healer, schemaFix: v } })}
            />
          </ContextSettingRow>
        </div>
      </div>
    </div>
  );
}

/* ===== 日志设置 ===== */
const LOG_LEVELS: LogLevel[] = ['debug', 'info', 'warn', 'error', 'fatal'];
const LOGS_FALLBACK: LogsConfig = { level: 'info', retentionDays: 14, maxFileMb: 10 };
const LOG_LINE_RE = /^(\S+)\s+(DEBUG|INFO|WARN|ERROR|FATAL)\s*\[([^\]]*)\]\s?(.*)$/;
const LEVEL_BADGE_CLASS: Record<string, string> = {
  DEBUG: 'bg-muted text-muted-foreground',
  INFO: 'bg-info/15 text-info',
  WARN: 'bg-warning/15 text-warning',
  ERROR: 'bg-danger/15 text-danger',
  FATAL: 'bg-danger/15 text-danger-strong',
};

export function LogsSettings() {
  const { t } = useTranslation();
  const { appConfig, updateAppConfig } = useConfig();
  const logs = appConfig?.logs ?? LOGS_FALLBACK;

  const [files, setFiles] = useState<LogFileInfo[]>([]);
  const [file, setFile] = useState('');
  const [minLevel, setMinLevel] = useState<'all' | LogLevel>('all');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [lines, setLines] = useState<string[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(false);
  const PAGE = 200;

  const patchLogs = (p: Partial<LogsConfig>) => {
    void updateAppConfig({ logs: { ...logs, ...p } }).catch(() => {
      // toast 已在 useConfig 内处理
    });
  };

  const loadFiles = useCallback(async (autoPick: boolean) => {
    try {
      const resp = await api.listLogFiles();
      setFiles(resp.files);
      if (autoPick) {
        setFile((prev) =>
          prev && resp.files.some((f) => f.name === prev) ? prev : (resp.files[0]?.name ?? ''),
        );
      }
    } catch {
      // 后端未就绪静默
    }
  }, []);

  const query = useCallback(
    async (offset: number) => {
      setLoading(true);
      try {
        const resp = await api.queryLogs({
          file: file || undefined,
          minLevel: minLevel === 'all' ? undefined : minLevel,
          search: search || undefined,
          limit: PAGE,
          offset,
        });
        setLines((prev) => (offset === 0 ? resp.lines : [...prev, ...resp.lines]));
        setTotal(resp.total);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
      }
    },
    [file, minLevel, search],
  );

  useEffect(() => {
    void loadFiles(true);
  }, [loadFiles]);

  // 实时搜索：输入防抖 300ms 后自动应用查询（无需回车）
  useEffect(() => {
    const timer = setTimeout(() => setSearch(searchInput.trim()), 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  // file / minLevel / search 变化时自动重查（offset=0）
  useEffect(() => {
    void query(0);
  }, [query]);

  const handleCleanup = async () => {
    try {
      const resp = await api.cleanupLogs();
      if (resp.removed > 0) {
        toast.success(t('settings.logs.cleanupDone', { count: resp.removed }));
      } else {
        toast.info(t('settings.logs.cleanupNone'));
      }
      void loadFiles(true);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const fmtSize = (n: number): string =>
    n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${(n / 1024).toFixed(1)} KB`;

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-foreground">{t('settings.logs.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('settings.logs.subtitle')}</p>
      </div>

      {/* 日志配置 */}
      <div className="flex flex-col gap-3">
        <div className="text-sm font-medium text-foreground">{t('settings.logs.configTitle')}</div>
        <div className="flex flex-col divide-y divide-border">
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.logs.level')}</span>
              <span className="text-xs text-muted-foreground">{t('settings.logs.levelDesc')}</span>
            </div>
            <Select value={logs.level} onValueChange={(v) => patchLogs({ level: v as LogLevel })}>
              <SelectTrigger className="h-8 w-36 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                {LOG_LEVELS.map((l) => (
                  <SelectItem key={l} value={l}>
                    {l.toUpperCase()}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.logs.retentionDays')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.logs.retentionDaysDesc')}
              </span>
            </div>
            <Input
              type="number"
              min={1}
              max={365}
              value={logs.retentionDays}
              onChange={(e) => {
                const v = Math.max(1, Math.min(365, Number(e.target.value) || 1));
                patchLogs({ retentionDays: v });
              }}
              className="h-8 w-24 shrink-0 text-right"
            />
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.logs.maxFileMb')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.logs.maxFileMbDesc')}
              </span>
            </div>
            <Input
              type="number"
              min={1}
              max={100}
              value={logs.maxFileMb}
              onChange={(e) => {
                const v = Math.max(1, Math.min(100, Number(e.target.value) || 1));
                patchLogs({ maxFileMb: v });
              }}
              className="h-8 w-24 shrink-0 text-right"
            />
          </div>
        </div>
      </div>

      {/* 日志查看 */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between">
          <div className="text-sm font-medium text-foreground">
            {t('settings.logs.viewerTitle')}
          </div>
          <div className="flex items-center gap-2">
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1.5"
              onClick={() => {
                void loadFiles(true);
                void query(0);
              }}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', loading && 'animate-spin')} />
              {t('settings.logs.refresh')}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="h-7 gap-1.5"
              onClick={() => void handleCleanup()}
            >
              <Trash2 className="h-3.5 w-3.5" />
              {t('settings.logs.cleanup')}
            </Button>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Select value={file} onValueChange={setFile}>
            <SelectTrigger className="h-8 w-64 shrink-0">
              <SelectValue placeholder={t('settings.logs.file')} />
            </SelectTrigger>
            <SelectContent position="popper" align="start">
              {files.map((f) => (
                <SelectItem key={f.name} value={f.name}>
                  {f.name}（{fmtSize(f.size)}）
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={minLevel} onValueChange={(v) => setMinLevel(v as 'all' | LogLevel)}>
            <SelectTrigger className="h-8 w-32 shrink-0">
              <SelectValue />
            </SelectTrigger>
            <SelectContent position="popper" align="start">
              <SelectItem value="all">{t('settings.logs.allLevels')}</SelectItem>
              {LOG_LEVELS.map((l) => (
                <SelectItem key={l} value={l}>
                  {l.toUpperCase()}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <div className="relative w-full sm:w-64 sm:shrink-0">
            <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={t('settings.logs.searchPlaceholder')}
              className="pl-8"
            />
          </div>
          <span className="text-xs text-muted-foreground">
            {t('settings.logs.totalLines', { total })} · {t('settings.logs.newestFirst')}
          </span>
        </div>

        <div className="max-h-[480px] overflow-auto rounded-md border border-border bg-muted/30 p-3">
          {lines.length === 0 && !loading ? (
            <div className="py-8 text-center text-sm text-muted-foreground">
              {t('settings.logs.noLogs')}
            </div>
          ) : (
            <div className="flex flex-col gap-1 font-mono text-xs leading-relaxed">
              {lines.map((l, i) => {
                const m = LOG_LINE_RE.exec(l);
                if (!m) {
                  return (
                    <div key={i} className="whitespace-pre-wrap break-all text-foreground/80">
                      {l}
                    </div>
                  );
                }
                const [, ts, level, scope, rest] = m;
                return (
                  <div key={i} className="flex items-start gap-2 whitespace-pre-wrap break-all">
                    <span className="shrink-0 text-muted-foreground">{ts}</span>
                    <Badge
                      variant="secondary"
                      className={cn(
                        'shrink-0 px-1.5 font-mono text-[10px] font-semibold',
                        LEVEL_BADGE_CLASS[level],
                      )}
                    >
                      {level}
                    </Badge>
                    {scope && <span className="shrink-0 text-muted-foreground/70">[{scope}]</span>}
                    <span className="min-w-0 text-foreground/90">{rest}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {lines.length < total && (
          <Button
            variant="outline"
            size="sm"
            className="self-center"
            disabled={loading}
            onClick={() => void query(lines.length)}
          >
            {t('settings.logs.loadMore')}
          </Button>
        )}
      </div>
    </div>
  );
}

/* ===== 通用设置 ===== */
export function GeneralSettings() {
  const { t } = useTranslation();
  const { mode, setMode } = useTheme();
  const { locale, setLocale } = useI18n();
  const sendShortcut = useStore((s) => s.sendShortcut);
  const setSendShortcut = useStore((s) => s.setSendShortcut);
  const followUpBehavior = useStore((s) => s.followUpBehavior);
  const setFollowUpBehavior = useStore((s) => s.setFollowUpBehavior);
  const stepDisplay = useStore((s) => s.stepDisplay);
  const setStepDisplay = useStore((s) => s.setStepDisplay);
  // 电源/后台策略：电脑休眠写入后端配置，标签页休眠走前端 Wake Lock
  const { appConfig, apiConfig, updateAppConfig } = useConfig();
  const {
    supported: supportedUis,
    value: defaultUi,
    saveDefaultUi,
  } = useUiPreference(appConfig, updateAppConfig);
  const preventTabSleep = useStore((s) => s.preventTabSleep);
  const setPreventTabSleep = useStore((s) => s.setPreventTabSleep);
  const wakeLockSupported = isWakeLockSupported();
  // 自动生成标题：模型与推理挡位从 provider 模型列表动态载入（默认继承主模型）
  const autoTitle = appConfig?.general?.autoTitle ?? {
    enabled: true,
    model: '',
    reasoningEffort: 'off',
  };
  const models = apiConfig?.providers.flatMap((p) => p.models) ?? [];
  const autoTitleModel =
    models.find((m) => m.id === autoTitle.model) ??
    models.find((m) => m.id === appConfig?.agent.defaultModel);
  const autoTitleLevels =
    autoTitleModel?.thinkingLevels && autoTitleModel.thinkingLevels.length > 0
      ? autoTitleModel.thinkingLevels
      : DEFAULT_LEVELS;
  const autoTitleEffortInLevels = autoTitleLevels.some(
    (level) => level.effort === autoTitle.reasoningEffort,
  );
  // 思维链翻译：模型与推理挡位同样从 provider 模型列表动态载入（默认继承主模型）
  const thinkingTranslation = appConfig?.general?.thinkingTranslation ?? {
    enabled: false,
    main: true,
    subagent: true,
    model: '',
    reasoningEffort: 'off',
  };
  const thinkingTranslationModel =
    models.find((m) => m.id === thinkingTranslation.model) ??
    models.find((m) => m.id === appConfig?.agent.defaultModel);
  const thinkingTranslationLevels =
    thinkingTranslationModel?.thinkingLevels && thinkingTranslationModel.thinkingLevels.length > 0
      ? thinkingTranslationModel.thinkingLevels
      : DEFAULT_LEVELS;
  const thinkingTranslationEffortInLevels = thinkingTranslationLevels.some(
    (level) => level.effort === thinkingTranslation.reasoningEffort,
  );
  // 自动选择模型：选模 AI 的模型与推理挡位（旧配置缺失时按默认值）
  const modelSelector = appConfig?.general?.modelSelector ?? {
    model: '',
    reasoningEffort: 'off',
  };
  const modelSelectorModel =
    models.find((m) => m.id === modelSelector.model) ??
    models.find((m) => m.id === appConfig?.agent.defaultModel);
  const modelSelectorLevels =
    modelSelectorModel?.thinkingLevels && modelSelectorModel.thinkingLevels.length > 0
      ? modelSelectorModel.thinkingLevels
      : DEFAULT_LEVELS;
  const modelSelectorEffortInLevels = modelSelectorLevels.some(
    (level) => level.effort === modelSelector.reasoningEffort,
  );
  const patchAutoTitle = (patch: Partial<typeof autoTitle>) => {
    void updateAppConfig({
      general: {
        autoTitle: { ...autoTitle, ...patch },
        thinkingTranslation,
        modelSelector,
      },
    }).catch(() => {
      // toast 已在 useConfig 内处理
    });
  };
  const patchThinkingTranslation = (patch: Partial<typeof thinkingTranslation>) => {
    void updateAppConfig({
      general: {
        autoTitle,
        thinkingTranslation: { ...thinkingTranslation, ...patch },
        modelSelector,
      },
    }).catch(() => {
      // toast 已在 useConfig 内处理
    });
  };
  const patchModelSelector = (patch: Partial<typeof modelSelector>) => {
    void updateAppConfig({
      general: {
        autoTitle,
        thinkingTranslation,
        modelSelector: { ...modelSelector, ...patch },
      },
    }).catch(() => {
      // toast 已在 useConfig 内处理
    });
  };
  // 自定义快捷键录制态：true 时捕获全局 keydown 录制组合键
  const [recordingShortcut, setRecordingShortcut] = useState(false);
  const isPresetShortcut = sendShortcut === 'enter' || sendShortcut === 'mod+enter';
  const shortcutSelectValue =
    sendShortcut === 'enter' ? 'enter' : sendShortcut === 'mod+enter' ? 'ctrl-enter' : 'custom';

  // 录制模式：捕获任意按键组合（Esc 取消；纯修饰键忽略等待主键）
  useEffect(() => {
    if (!recordingShortcut) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') {
        setRecordingShortcut(false);
        return;
      }
      const shortcut = eventToShortcut(e);
      if (shortcut) {
        setSendShortcut(shortcut);
        setRecordingShortcut(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, { capture: true });
    return () => window.removeEventListener('keydown', onKeyDown, { capture: true });
  }, [recordingShortcut, setSendShortcut]);
  // 主题切换动画的扩散圆心：记录最后一次点击选项的坐标；无指针坐标（键盘选择）时回退到触发器中心
  const themeOriginRef = useRef<{ x: number; y: number } | undefined>(undefined);
  const themeTriggerRef = useRef<HTMLButtonElement | null>(null);

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-foreground">{t('settings.general.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('settings.general.subtitle')}</p>
      </div>

      <div className="flex flex-col gap-3">
        <div className="text-sm font-medium text-foreground">
          {t('settings.general.basicSettings')}
        </div>
        <div className="flex flex-col divide-y divide-border">
          {/* 主题 */}
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex flex-col gap-0.5">
              <div className="text-sm text-foreground">{t('settings.general.theme')}</div>
              <div className="text-xs text-muted-foreground">
                {t('settings.general.selectTheme')}
              </div>
            </div>
            <Select
              value={mode}
              onValueChange={(v) => {
                const triggerRect = themeTriggerRef.current?.getBoundingClientRect();
                const origin =
                  themeOriginRef.current ??
                  (triggerRect
                    ? {
                        x: triggerRect.left + triggerRect.width / 2,
                        y: triggerRect.top + triggerRect.height / 2,
                      }
                    : undefined);
                themeOriginRef.current = undefined;
                setMode(v as 'system' | 'light' | 'dark', origin);
              }}
              onOpenChange={(open) => {
                if (!open) themeOriginRef.current = undefined;
              }}
            >
              <SelectTrigger ref={themeTriggerRef} className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent
                onPointerDownCapture={(e) => {
                  themeOriginRef.current = { x: e.clientX, y: e.clientY };
                }}
              >
                <SelectItem
                  value="system"
                  onPointerDown={(e) => {
                    themeOriginRef.current = { x: e.clientX, y: e.clientY };
                  }}
                >
                  <Monitor className="size-3.5" />
                  {t('settings.general.system')}
                </SelectItem>
                <SelectItem
                  value="light"
                  onPointerDown={(e) => {
                    themeOriginRef.current = { x: e.clientX, y: e.clientY };
                  }}
                >
                  <Sun className="size-3.5" />
                  {t('settings.general.light')}
                </SelectItem>
                <SelectItem
                  value="dark"
                  onPointerDown={(e) => {
                    themeOriginRef.current = { x: e.clientX, y: e.clientY };
                  }}
                >
                  <Moon className="size-3.5" />
                  {t('settings.general.dark')}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* 语言 */}
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex flex-col gap-0.5">
              <div className="text-sm text-foreground">{t('settings.general.language')}</div>
              <div className="text-xs text-muted-foreground">
                {t('settings.general.languageDesc')}
              </div>
            </div>
            <Select value={locale} onValueChange={(v) => setLocale(v as Locale)}>
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">
                  <Globe className="size-3.5" />
                  {t('settings.general.autoDetect')}
                </SelectItem>
                <SelectItem value="zh">
                  <Globe className="size-3.5" />
                  {t('settings.general.simplifiedChinese')}
                </SelectItem>
                <SelectItem value="en">
                  <Globe className="size-3.5" />
                  {t('settings.general.english')}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* 默认 UI（仅渲染当前宿主机支持的项） */}
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex flex-col gap-0.5">
              <div className="text-sm text-foreground">{t('settings.general.defaultUi')}</div>
              <div className="text-xs text-muted-foreground">
                {t('settings.general.defaultUiDesc')}
              </div>
            </div>
            <Select
              value={defaultUi ?? undefined}
              onValueChange={(v) => {
                if (!supportedUis.includes(v as UiKind)) return;
                void saveDefaultUi(v as UiKind).catch(() => {
                  // 错误已由 useConfig 统一 toast
                });
              }}
              disabled={supportedUis.length === 0}
            >
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {supportedUis.map((kind) => (
                  <SelectItem key={kind} value={kind}>
                    {kind === 'tui' ? 'TUI' : kind === 'gui' ? 'GUI' : 'WebUI'}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <div className="text-sm font-medium text-foreground">
          {t('settings.general.preferences')}
        </div>
        <div className="flex flex-col divide-y divide-border">
          {/* 发送消息快捷键（预设 + 自定义录制） */}
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex flex-col gap-0.5">
              <div className="text-sm text-foreground">{t('settings.general.sendShortcut')}</div>
              <div className="text-xs text-muted-foreground">
                {t('settings.general.sendShortcutDesc')}
              </div>
            </div>
            <div className="flex items-center gap-2">
              {/* 自定义快捷键：显示当前组合，点击进入录制；录制中显示提示 */}
              {(!isPresetShortcut || recordingShortcut) && (
                <button
                  type="button"
                  onClick={() => setRecordingShortcut(true)}
                  disabled={recordingShortcut}
                  className={cn(
                    'inline-flex h-8 min-w-28 items-center justify-center rounded-md border border-border',
                    'px-2.5 font-mono text-xs transition-colors',
                    recordingShortcut
                      ? 'border-ring bg-muted/60 text-muted-foreground'
                      : 'bg-muted/40 text-foreground hover:border-ring',
                  )}
                >
                  {recordingShortcut
                    ? t('settings.general.sendShortcutRecording')
                    : formatShortcutLabel(sendShortcut)}
                </button>
              )}
              <Select
                value={shortcutSelectValue}
                onValueChange={(v) => {
                  if (v === 'enter') {
                    setSendShortcut('enter');
                  } else if (v === 'ctrl-enter') {
                    setSendShortcut('mod+enter');
                  } else {
                    // 自定义：进入录制模式，捕获到有效组合后保存
                    setRecordingShortcut(true);
                  }
                }}
              >
                <SelectTrigger className="w-40">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="enter">{t('settings.general.sendWithEnter')}</SelectItem>
                  <SelectItem value="ctrl-enter">
                    {t('settings.general.sendWithCtrlEnter')}
                  </SelectItem>
                  <SelectItem value="custom">
                    {t('settings.general.sendWithCustom')}
                    {!isPresetShortcut && ` (${formatShortcutLabel(sendShortcut)})`}
                  </SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>
          {/* 跟进行为（任务进行时发送消息的处理方式） */}
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex flex-col gap-0.5">
              <div className="text-sm text-foreground">
                {t('settings.general.followUpBehavior')}
              </div>
              <div className="text-xs text-muted-foreground">
                {t('settings.general.followUpBehaviorDesc')}
              </div>
            </div>
            <Select
              value={followUpBehavior}
              onValueChange={(v) => setFollowUpBehavior(v as 'queue' | 'guide')}
            >
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="queue">{t('settings.general.followUpQueue')}</SelectItem>
                <SelectItem value="guide">{t('settings.general.followUpGuide')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {/* 任务步骤展示挡位（节点 / 正文 / 工具卡 / 思考的折叠程度） */}
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex flex-col gap-0.5">
              <div className="text-sm text-foreground">{t('settings.general.stepDisplay')}</div>
              <div className="text-xs text-muted-foreground">
                {t('settings.general.stepDisplayDesc')}
              </div>
            </div>
            <Select
              value={stepDisplay}
              onValueChange={(v) => setStepDisplay(v as StepDisplayLevel)}
            >
              <SelectTrigger className="w-40">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="compact">{t('settings.general.stepDisplayCompact')}</SelectItem>
                <SelectItem value="standard">
                  {t('settings.general.stepDisplayStandard')}
                </SelectItem>
                <SelectItem value="detailed">
                  {t('settings.general.stepDisplayDetailed')}
                </SelectItem>
                <SelectItem value="raw">{t('settings.general.stepDisplayRaw')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>

      {/* 自动生成标题：新会话首轮结束后用模型生成一次标题 */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <div className="text-sm font-medium text-foreground">
            {t('settings.general.autoTitle')}
          </div>
          <p className="text-xs text-muted-foreground">{t('settings.general.autoTitleDesc')}</p>
        </div>
        <div className="flex flex-col divide-y divide-border">
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex flex-col gap-0.5">
              <div className="text-sm text-foreground">
                {t('settings.general.autoTitleEnabled')}
              </div>
            </div>
            <Switch
              checked={autoTitle.enabled}
              onCheckedChange={(v) => patchAutoTitle({ enabled: v })}
            />
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <div className="text-sm text-foreground">{t('settings.general.autoTitleModel')}</div>
              <div className="text-xs text-muted-foreground">
                {t('settings.general.autoTitleModelDesc')}
              </div>
            </div>
            <Select
              value={autoTitle.model || 'inherit'}
              onValueChange={(v) => patchAutoTitle({ model: v === 'inherit' ? '' : v })}
              disabled={!autoTitle.enabled}
            >
              <SelectTrigger className="h-8 w-52 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectItem value="inherit">
                  {t('settings.general.autoTitleModelInherit')}
                </SelectItem>
                {models.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <div className="text-sm text-foreground">{t('settings.general.autoTitleEffort')}</div>
              <div className="text-xs text-muted-foreground">
                {t('settings.general.autoTitleEffortDesc')}
              </div>
            </div>
            <Select
              value={autoTitle.reasoningEffort}
              onValueChange={(v) => patchAutoTitle({ reasoningEffort: v })}
              disabled={!autoTitle.enabled}
            >
              <SelectTrigger className="h-8 w-32 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                {!autoTitleEffortInLevels && autoTitle.reasoningEffort && (
                  <SelectItem value={autoTitle.reasoningEffort}>
                    {`当前：${autoTitle.reasoningEffort}`}
                  </SelectItem>
                )}
                {autoTitleLevels.map((level) => (
                  <SelectItem key={level.id} value={level.effort}>
                    {level.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>

      {/* 思维链翻译：实时把模型思维链翻译为 WebUI 当前语言 */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <div className="text-sm font-medium text-foreground">
            {t('settings.general.thinkingTranslation')}
          </div>
          <p className="text-xs text-muted-foreground">
            {t('settings.general.thinkingTranslationDesc')}
          </p>
        </div>
        <div className="flex flex-col divide-y divide-border">
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="text-sm text-foreground">
              {t('settings.general.thinkingTranslationEnabled')}
            </div>
            <Switch
              checked={thinkingTranslation.enabled}
              onCheckedChange={(v) => patchThinkingTranslation({ enabled: v })}
            />
          </div>
          {thinkingTranslation.enabled && (
            <>
              <div className="flex items-center justify-between gap-4 py-3">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="text-sm text-foreground">
                    {t('settings.general.thinkingTranslationMain')}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {t('settings.general.thinkingTranslationMainDesc')}
                  </div>
                </div>
                <Switch
                  checked={thinkingTranslation.main}
                  onCheckedChange={(v) => patchThinkingTranslation({ main: v })}
                />
              </div>
              <div className="flex items-center justify-between gap-4 py-3">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="text-sm text-foreground">
                    {t('settings.general.thinkingTranslationSubagent')}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {t('settings.general.thinkingTranslationSubagentDesc')}
                  </div>
                </div>
                <Switch
                  checked={thinkingTranslation.subagent}
                  onCheckedChange={(v) => patchThinkingTranslation({ subagent: v })}
                />
              </div>
              <div className="flex items-center justify-between gap-4 py-3">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="text-sm text-foreground">
                    {t('settings.general.thinkingTranslationModel')}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {t('settings.general.thinkingTranslationModelDesc')}
                  </div>
                </div>
                <Select
                  value={thinkingTranslation.model || 'inherit'}
                  onValueChange={(v) =>
                    patchThinkingTranslation({ model: v === 'inherit' ? '' : v })
                  }
                >
                  <SelectTrigger className="h-8 w-52 shrink-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" align="start">
                    <SelectItem value="inherit">
                      {t('settings.general.thinkingTranslationModelInherit')}
                    </SelectItem>
                    {models.map((m) => (
                      <SelectItem key={m.id} value={m.id}>
                        {m.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
              <div className="flex items-center justify-between gap-4 py-3">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <div className="text-sm text-foreground">
                    {t('settings.general.thinkingTranslationEffort')}
                  </div>
                  <div className="text-xs text-muted-foreground">
                    {t('settings.general.thinkingTranslationEffortDesc')}
                  </div>
                </div>
                <Select
                  value={thinkingTranslation.reasoningEffort}
                  onValueChange={(v) => patchThinkingTranslation({ reasoningEffort: v })}
                >
                  <SelectTrigger className="h-8 w-32 shrink-0">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent position="popper" align="start">
                    {!thinkingTranslationEffortInLevels && thinkingTranslation.reasoningEffort && (
                      <SelectItem value={thinkingTranslation.reasoningEffort}>
                        {`当前：${thinkingTranslation.reasoningEffort}`}
                      </SelectItem>
                    )}
                    {thinkingTranslationLevels.map((level) => (
                      <SelectItem key={level.id} value={level.effort}>
                        {level.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            </>
          )}
        </div>
      </div>

      {/* 自动选择模型：会话内开启"自动"后，由规则粗筛 + 选模 AI 精选模型 */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1">
          <div className="text-sm font-medium text-foreground">
            {t('settings.general.autoModelSelector')}
          </div>
          <p className="text-xs text-muted-foreground">
            {t('settings.general.autoModelSelectorDesc')}
          </p>
        </div>
        <div className="flex flex-col divide-y divide-border">
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <div className="text-sm text-foreground">
                {t('settings.general.autoModelSelectorModel')}
              </div>
              <div className="text-xs text-muted-foreground">
                {t('settings.general.autoModelSelectorModelDesc')}
              </div>
            </div>
            <Select
              value={modelSelector.model || 'inherit'}
              onValueChange={(v) => patchModelSelector({ model: v === 'inherit' ? '' : v })}
            >
              <SelectTrigger className="h-8 w-52 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                <SelectItem value="inherit">
                  {t('settings.general.autoModelSelectorModelInherit')}
                </SelectItem>
                {models.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <div className="text-sm text-foreground">
                {t('settings.general.autoModelSelectorEffort')}
              </div>
              <div className="text-xs text-muted-foreground">
                {t('settings.general.autoModelSelectorEffortDesc')}
              </div>
            </div>
            <Select
              value={modelSelector.reasoningEffort}
              onValueChange={(v) => patchModelSelector({ reasoningEffort: v })}
            >
              <SelectTrigger className="h-8 w-32 shrink-0">
                <SelectValue />
              </SelectTrigger>
              <SelectContent position="popper" align="start">
                {!modelSelectorEffortInLevels && modelSelector.reasoningEffort && (
                  <SelectItem value={modelSelector.reasoningEffort}>
                    {`当前：${modelSelector.reasoningEffort}`}
                  </SelectItem>
                )}
                {modelSelectorLevels.map((level) => (
                  <SelectItem key={level.id} value={level.effort}>
                    {level.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>

      {/* 运行与连接：防止合盖/空闲导致 WebUI 掉线重载 */}
      <div className="flex flex-col gap-3">
        <div className="text-sm font-medium text-foreground">
          {t('settings.general.powerSettings')}
        </div>
        <div className="flex flex-col divide-y divide-border">
          <SettingRow
            title={t('settings.general.preventSleep')}
            desc={t('settings.general.preventSleepDesc')}
            checked={appConfig?.power?.preventSleep === true}
            onCheckedChange={(v) => {
              void updateAppConfig({ power: { preventSleep: v } }).catch(() => {
                // 错误已由 useConfig 统一 toast
              });
            }}
          />
          <SettingRow
            title={t('settings.general.preventTabSleep')}
            desc={
              wakeLockSupported
                ? t('settings.general.preventTabSleepDesc')
                : t('settings.general.preventTabSleepUnsupported')
            }
            checked={preventTabSleep}
            disabled={!wakeLockSupported}
            onCheckedChange={setPreventTabSleep}
          />
        </div>
      </div>
    </div>
  );
}

/* ===== 智能体设置 ===== */
export function AgentSettings() {
  const { t } = useTranslation();
  const { agents, setDefaultAgent, deleteAgent, reload } = useAgents();
  const { appConfig, updateAppConfig } = useConfig();
  const [createOpen, setCreateOpen] = useState(false);
  const [editing, setEditing] = useState<AgentDetail | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const builtInAgents = agents.filter((a) => a.builtIn);
  const customAgents = agents.filter((a) => !a.builtIn);

  // 子代理嵌套是全局执行策略：放在「智能体」面板，而不是工具面板
  const agentCfg = appConfig?.agent;
  const maxSubagentDepth = agentCfg?.maxSubagentDepth ?? 2;
  const [maxSubagentDepthDraft, setMaxSubagentDepthDraft] = useState(String(maxSubagentDepth));
  useEffect(() => {
    setMaxSubagentDepthDraft(String(maxSubagentDepth));
  }, [maxSubagentDepth]);

  const maxConcurrentSubagents = agentCfg?.maxConcurrentSubagents ?? 4;
  const [maxConcurrentSubagentsDraft, setMaxConcurrentSubagentsDraft] = useState(
    String(maxConcurrentSubagents),
  );
  useEffect(() => {
    setMaxConcurrentSubagentsDraft(String(maxConcurrentSubagents));
  }, [maxConcurrentSubagents]);

  const patchMaxSubagentDepth = async (v: number) => {
    if (!agentCfg || v === maxSubagentDepth) return;
    try {
      await updateAppConfig({ agent: { ...agentCfg, maxSubagentDepth: v } });
    } catch {
      // toast 已在 useConfig 内处理
    }
  };

  /** 子代理嵌套层级：clamp 到 [0,32]（0=不限制）；非法回退当前值 */
  const commitMaxSubagentDepthDraft = () => {
    const raw = maxSubagentDepthDraft.trim();
    const n = Math.round(Number(raw));
    if (!Number.isFinite(n) || n < 0) {
      setMaxSubagentDepthDraft(String(maxSubagentDepth));
      return;
    }
    const clamped = Math.max(0, Math.min(32, n));
    setMaxSubagentDepthDraft(String(clamped));
    void patchMaxSubagentDepth(clamped);
  };

  const patchMaxConcurrentSubagents = async (v: number) => {
    if (!agentCfg || v === maxConcurrentSubagents) return;
    try {
      await updateAppConfig({ agent: { ...agentCfg, maxConcurrentSubagents: v } });
    } catch {
      // toast 已在 useConfig 内处理
    }
  };

  /** 同轮并行子代理上限：clamp 到 [0,32]；0 = 不限制；非法回退当前值 */
  const commitMaxConcurrentSubagentsDraft = () => {
    const raw = maxConcurrentSubagentsDraft.trim();
    const n = Math.round(Number(raw));
    if (!Number.isFinite(n) || n < 0) {
      setMaxConcurrentSubagentsDraft(String(maxConcurrentSubagents));
      return;
    }
    const clamped = Math.max(0, Math.min(32, n));
    setMaxConcurrentSubagentsDraft(String(clamped));
    void patchMaxConcurrentSubagents(clamped);
  };

  const handleEdit = async (id: string) => {
    try {
      const detail = await api.getAgent(id);
      setEditing(detail);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    setBusyId(deleteTarget);
    try {
      await deleteAgent(deleteTarget);
      toast.success(t('settings.agent.deleted'));
      setDeleteTarget(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleSetDefault = async (id: string) => {
    setBusyId(id);
    try {
      await setDefaultAgent(id);
      toast.success(t('settings.agent.defaultSet'));
    } finally {
      setBusyId(null);
    }
  };

  const renderAgentCard = (agent: (typeof agents)[number]) => {
    const isDefault = !!agent.default;
    const isBusy = busyId === agent.id;
    return (
      <Card
        key={agent.id}
        className={cn(
          'flex flex-row items-center gap-3 p-3',
          isDefault && 'border-primary-strong ring-2 ring-primary-strong/20',
        )}
      >
        <div
          className={cn(
            'flex size-9 items-center justify-center rounded-lg',
            isDefault ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground',
          )}
        >
          <Bot className="size-4" />
        </div>
        <div className="flex flex-1 flex-col gap-0.5 min-w-0">
          <span className="text-sm font-medium text-foreground truncate">{agent.name}</span>
          {agent.description && (
            <span className="text-xs text-muted-foreground truncate">{agent.description}</span>
          )}
        </div>
        {isDefault && (
          <>
            <Check className="size-4 text-primary-strong" />
            <Badge>{t('settings.agent.defaultBadge')}</Badge>
          </>
        )}
        {!isDefault && (
          <Button
            variant="ghost"
            size="sm"
            disabled={isBusy}
            onClick={() => void handleSetDefault(agent.id)}
          >
            {isBusy ? <Loader2 className="size-4 animate-spin" /> : t('common.default')}
          </Button>
        )}
        {!agent.builtIn && (
          <>
            <Button
              variant="ghost"
              size="icon-sm"
              title={t('common.edit')}
              disabled={isBusy}
              onClick={() => void handleEdit(agent.id)}
            >
              <Pencil className="size-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon-sm"
              className="text-danger hover:text-danger/80"
              title={t('common.delete')}
              disabled={isBusy}
              onClick={() => setDeleteTarget(agent.id)}
            >
              <Trash2 className="size-3.5" />
            </Button>
          </>
        )}
      </Card>
    );
  };

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-foreground">{t('settings.agent.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('settings.agent.subtitle')}</p>
      </div>

      {/* 全局子代理执行策略 */}
      <div className="flex flex-col gap-3">
        <div className="text-sm font-medium text-foreground">
          {t('settings.agent.subagentExecTitle')}
        </div>
        <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm text-foreground">
              {t('settings.agent.maxSubagentDepthLabel')}
            </span>
            <span className="text-xs text-muted-foreground">
              {t('settings.agent.maxSubagentDepthDesc')}
            </span>
          </div>
          <Input
            type="number"
            min={0}
            max={32}
            value={maxSubagentDepthDraft}
            onChange={(e) => setMaxSubagentDepthDraft(e.target.value)}
            onBlur={commitMaxSubagentDepthDraft}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            className="h-8 w-24 shrink-0 text-right"
            aria-label={t('settings.agent.maxSubagentDepthLabel')}
          />
        </div>
        <div className="flex items-center justify-between gap-4 rounded-lg border border-border px-3 py-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-sm text-foreground">
              {t('settings.agent.maxConcurrentSubagentsLabel')}
            </span>
            <span className="text-xs text-muted-foreground">
              {t('settings.agent.maxConcurrentSubagentsDesc')}
            </span>
          </div>
          <Input
            type="number"
            min={0}
            max={32}
            value={maxConcurrentSubagentsDraft}
            onChange={(e) => setMaxConcurrentSubagentsDraft(e.target.value)}
            onBlur={commitMaxConcurrentSubagentsDraft}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            className="h-8 w-24 shrink-0 text-right"
            aria-label={t('settings.agent.maxConcurrentSubagentsLabel')}
          />
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <div className="text-sm font-medium text-foreground">{t('settings.agent.builtIn')}</div>
        <div className="flex flex-col gap-2">
          {builtInAgents.length === 0 ? (
            <div className="text-xs text-muted-foreground">—</div>
          ) : (
            builtInAgents.map(renderAgentCard)
          )}
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <div className="text-sm font-medium text-foreground">{t('settings.agent.custom')}</div>
        <div className="flex flex-col gap-2">
          {customAgents.length === 0 ? (
            <div className="text-xs text-muted-foreground">—</div>
          ) : (
            customAgents.map(renderAgentCard)
          )}
        </div>
      </div>

      <Button
        variant="outline"
        className="gap-1.5 self-start"
        onClick={() => {
          setEditing(null);
          setCreateOpen(true);
        }}
      >
        <Plus />
        <span>{t('settings.agent.createAgent')}</span>
      </Button>

      {/* 创建/编辑对话框 */}
      <CreateAgentDialog
        open={createOpen || editing !== null}
        onOpenChange={(open: boolean) => {
          if (!open) {
            setCreateOpen(false);
            setEditing(null);
          }
        }}
        editing={editing}
        onSaved={() => void reload()}
      />

      {/* 删除确认 */}
      <AlertDialog open={deleteTarget !== null} onOpenChange={(v) => !v && setDeleteTarget(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('settings.agent.deleteTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('settings.agent.deleteBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-danger text-white hover:bg-danger/90"
              onClick={() => void handleDelete()}
            >
              {t('common.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/* ===== 关于页面 ===== */
/** MOSS 源码仓库（文档与 Issue 均挂在同一仓库下，避免虚构官网地址） */
const MOSS_REPO_URL = 'https://github.com/ZCX-Priv/MOSS-OS';

/** 关于页链接卡：品牌/线性图标 + 标题 + 说明 + 外链箭头 */
function AboutLinkCard({
  icon,
  title,
  desc,
  href,
}: {
  icon: ReactNode;
  title: string;
  desc: string;
  href: string;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noreferrer"
      className="group flex items-start gap-3 rounded-xl border border-border bg-card p-3 transition-colors hover:border-primary/40 hover:bg-muted/40"
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-foreground">
        {icon}
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-sm font-medium text-foreground">{title}</span>
        <span className="text-xs text-muted-foreground">{desc}</span>
      </span>
      <ArrowUpRight className="mt-1 size-4 shrink-0 text-muted-foreground transition-colors group-hover:text-primary-strong" />
    </a>
  );
}

/** 构建信息行（左标签 / 右等宽值） */
function AboutInfoRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between gap-4 py-3">
      <span className="shrink-0 text-sm text-muted-foreground">{label}</span>
      <span className="min-w-0 truncate font-mono text-xs text-foreground/90">{value}</span>
    </div>
  );
}

export function AboutSettings() {
  const { t } = useTranslation();
  // 版本信息来自 /api/version（version / channel / buildDate=运行时）；
  // 拉取失败静默降级为占位符，不在设置页弹错误（后端未启动也能正常浏览关于页）
  const [versionInfo, setVersionInfo] = useState<{
    version: string;
    channel: string;
    buildDate?: string;
  } | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .getVersion()
      .then((info) => {
        if (!cancelled) setVersionInfo(info);
      })
      .catch(() => {
        // 静默降级：构建信息区显示 —
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const versionText = versionInfo?.version ? `v${versionInfo.version}` : '—';
  const channelText = versionInfo?.channel ?? '—';
  const runtimeText = versionInfo?.buildDate ?? '—';

  return (
    <div className="flex flex-col gap-6 p-6">
      <div className="flex flex-col gap-1">
        <h1 className="text-xl font-semibold text-foreground">{t('settings.about.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('settings.about.subtitle')}</p>
      </div>

      {/* 品牌 Hero：MOSS logo + 品牌名 + 定位语 + 版本/通道徽标。
          背景为深蓝光晕 + 极淡电路网格，呼应 MOSS 图标的电路板语言。 */}
      <div className="relative overflow-hidden rounded-2xl border border-border bg-card">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-[radial-gradient(120%_120%_at_50%_-15%,rgba(37,99,235,0.20),transparent_62%)] dark:bg-[radial-gradient(120%_120%_at_50%_-15%,rgba(37,99,235,0.32),transparent_62%)]"
        />
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 opacity-[0.07] [background-image:linear-gradient(var(--border)_1px,transparent_1px),linear-gradient(90deg,var(--border)_1px,transparent_1px)] [background-size:28px_28px]"
        />
        <div className="relative flex flex-col items-center gap-3 px-6 py-10">
          <img
            src="/MOSS.png"
            alt="MOSS"
            width={80}
            height={80}
            draggable={false}
            className="size-20 rounded-2xl object-cover shadow-lg ring-1 ring-border"
          />
          <div className="flex flex-col items-center gap-1">
            <div className="-mr-[0.3em] text-2xl font-semibold tracking-[0.3em] text-foreground">
              MOSS
            </div>
            <p className="text-sm text-muted-foreground">{t('settings.about.tagline')}</p>
          </div>
          <div className="mt-1 flex items-center gap-2">
            <Badge variant="secondary" className="font-normal">
              {versionText}
            </Badge>
            <Badge variant="outline" className="font-normal uppercase">
              {channelText}
            </Badge>
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <div className="text-sm font-medium text-foreground">
          {t('settings.about.relatedLinks')}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <AboutLinkCard
            icon={<BrandIcon name="github" size={18} />}
            title={t('settings.about.repoTitle')}
            desc={t('settings.about.repoDesc')}
            href={MOSS_REPO_URL}
          />
          <AboutLinkCard
            icon={<Book className="size-4" />}
            title={t('settings.about.docs')}
            desc={t('settings.about.docsDesc')}
            href={`${MOSS_REPO_URL}#readme`}
          />
          <AboutLinkCard
            icon={<Bug className="size-4" />}
            title={t('settings.about.issuesTitle')}
            desc={t('settings.about.issuesDesc')}
            href={`${MOSS_REPO_URL}/issues`}
          />
        </div>
      </div>

      <div className="flex flex-col gap-3">
        <div className="text-sm font-medium text-foreground">{t('settings.about.buildInfo')}</div>
        <div className="flex flex-col divide-y divide-border rounded-xl border border-border bg-card px-4">
          <AboutInfoRow label={t('settings.about.versionLabel')} value={versionText} />
          <AboutInfoRow label={t('settings.about.channelLabel')} value={channelText} />
          <AboutInfoRow label={t('settings.about.runtimeLabel')} value={runtimeText} />
        </div>
      </div>

      <div className="text-xs text-muted-foreground">{t('settings.about.copyright')}</div>
    </div>
  );
}

/* ===== 工具设置（内置/自定义工具启停 + 执行策略 + 参数自定义） ===== */
export function ToolsSettings() {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const { tools, toggleTool, saveToolConfig } = useTools();
  const [editingTool, setEditingTool] = useState<ToolItem | null>(null);
  const { appConfig, updateAppConfig } = useConfig();
  const [maxTurnsDraft, setMaxTurnsDraft] = useState('');
  // PTC（工具调用程序 + Intelligent UI）草稿
  const [ptcTimeoutDraft, setPtcTimeoutDraft] = useState('');
  const [ptcMaxCharsDraft, setPtcMaxCharsDraft] = useState('');
  const [ptcMaxParallelDraft, setPtcMaxParallelDraft] = useState('');
  const [ptcNestedDepthDraft, setPtcNestedDepthDraft] = useState('');
  const [ptcMaxProgramsDraft, setPtcMaxProgramsDraft] = useState('');

  /** 编辑对话框保存：写配置成功后 toast 并关闭 */
  const handleSaveToolConfig = async (name: string, config: Record<string, unknown>) => {
    await saveToolConfig(name, config);
    toast.success(t('settings.tools.saved'));
    setEditingTool(null);
  };

  const agentCfg = appConfig?.agent;
  const maxTurns = agentCfg?.maxTurns ?? 0;
  const unlimited = maxTurns === 0;
  const ptc: PtcConfig = agentCfg?.ptc ?? {
    enabled: true,
    uiEnabled: true,
    allowCdn: true,
    timeoutMs: 120_000,
    maxCodeChars: 20_000,
    maxParallelSubCalls: 10,
    fullAccess: false,
    maxNestedDepth: 2,
    maxConcurrentPrograms: 4,
  };

  // config 外部变更（含 WS 热更新）时回填输入框草稿
  useEffect(() => {
    setMaxTurnsDraft(maxTurns === 0 ? '' : String(maxTurns));
  }, [maxTurns]);

  useEffect(() => {
    setPtcTimeoutDraft(String(Math.round(ptc.timeoutMs / 1000)));
    setPtcMaxCharsDraft(String(ptc.maxCodeChars));
    setPtcMaxParallelDraft(String(ptc.maxParallelSubCalls));
    setPtcNestedDepthDraft(String(ptc.maxNestedDepth));
    setPtcMaxProgramsDraft(String(ptc.maxConcurrentPrograms));
  }, [
    ptc.timeoutMs,
    ptc.maxCodeChars,
    ptc.maxParallelSubCalls,
    ptc.maxNestedDepth,
    ptc.maxConcurrentPrograms,
  ]);

  const patchPtc = async (patch: Partial<PtcConfig>) => {
    if (!agentCfg) return;
    try {
      await updateAppConfig({ agent: { ...agentCfg, ptc: { ...ptc, ...patch } } });
    } catch {
      // toast 已在 useConfig 内处理
    }
  };

  const patchMaxTurns = async (v: number) => {
    if (!agentCfg || v === maxTurns) return;
    try {
      await updateAppConfig({ agent: { ...agentCfg, maxTurns: v } });
    } catch {
      // toast 已在 useConfig 内处理
    }
  };

  /** 失焦/回车提交：clamp 到 [200, 100000]；未变化或非法则回退显示原值 */
  const commitMaxTurnsDraft = () => {
    if (unlimited) return;
    const raw = maxTurnsDraft.trim();
    if (raw === '' || raw === String(maxTurns)) {
      setMaxTurnsDraft(String(maxTurns));
      return;
    }
    const n = Math.round(Number(raw));
    if (!Number.isFinite(n) || n <= 0) {
      setMaxTurnsDraft(String(maxTurns));
      return;
    }
    const clamped = Math.max(200, Math.min(100000, n));
    setMaxTurnsDraft(String(clamped));
    void patchMaxTurns(clamped);
  };

  /** 数字输入提交：clamp 到范围内；非法回退当前值 */
  const commitCodeNumber = (
    draft: string,
    current: number,
    min: number,
    max: number,
    apply: (n: number) => Promise<void>,
    resetDraft: (value: number) => void,
  ): void => {
    const raw = draft.trim();
    if (raw === '') {
      resetDraft(current);
      return;
    }
    const n = Math.round(Number(raw));
    const clamped = Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : current;
    resetDraft(clamped);
    if (clamped !== current) void apply(clamped);
  };

  const q = query.trim().toLowerCase();
  const filteredTools = q
    ? tools.filter(
        (tool) => tool.name.toLowerCase().includes(q) || tool.description.toLowerCase().includes(q),
      )
    : tools;

  return (
    <div className="flex flex-col gap-6 p-6">
      {/* 页头：说明与搜索同一行（移动端换行堆叠） */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold text-foreground">{t('settings.nav.tools')}</h1>
          <p className="text-sm text-muted-foreground">{t('settings.tools.subtitle')}</p>
        </div>
        <div className="relative w-full sm:w-64 sm:shrink-0">
          <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="text"
            placeholder={t('settings.tools.searchPlaceholder')}
            className="pl-8"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </div>
      </div>

      {/* 执行策略：工具调用最大轮数（面向小时级长程任务） */}
      <div className="flex flex-col gap-3">
        <div className="text-sm font-medium text-foreground">
          {t('settings.tools.execPolicyTitle')}
        </div>
        <div className="flex flex-col divide-y divide-border">
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.tools.maxTurnsLabel')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.tools.maxTurnsDesc')}
              </span>
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {unlimited ? (
                <span className="text-sm tabular-nums text-muted-foreground">
                  {t('settings.tools.maxTurnsUnlimited')}
                </span>
              ) : (
                <Input
                  type="number"
                  min={200}
                  max={100000}
                  value={maxTurnsDraft}
                  onChange={(e) => setMaxTurnsDraft(e.target.value)}
                  onBlur={commitMaxTurnsDraft}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') e.currentTarget.blur();
                  }}
                  className="h-8 w-24 text-right"
                  aria-label={t('settings.tools.maxTurnsLabel')}
                />
              )}
              <Switch
                checked={unlimited}
                onCheckedChange={(v) => void patchMaxTurns(v ? 0 : 200)}
                aria-label={t('settings.tools.maxTurnsUnlimited')}
              />
            </div>
          </div>
          {!unlimited && (
            <div className="py-3 text-xs text-muted-foreground">
              {t('settings.tools.maxTurnsMinHint')}
            </div>
          )}
        </div>
      </div>

      {/* PTC（工具调用程序 + Intelligent UI）：执行预算 */}
      <div className="flex flex-col gap-3">
        <div className="text-sm font-medium text-foreground">{t('settings.tools.ptcTitle')}</div>
        <div className="flex flex-col divide-y divide-border rounded-lg border border-border px-3">
          <div className="flex items-center justify-between gap-4 py-3">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.tools.ptcEnabled')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.tools.ptcEnabledDesc')}
              </span>
            </div>
            <Switch
              checked={ptc.enabled}
              onCheckedChange={(v) => void patchPtc({ enabled: v })}
              aria-label={t('settings.tools.ptcEnabled')}
            />
          </div>

          <div
            className={cn(
              'flex items-center justify-between gap-4 py-3',
              !ptc.enabled && 'opacity-50',
            )}
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.tools.ptcFullAccess')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.tools.ptcFullAccessDesc')}
              </span>
            </div>
            <Switch
              checked={ptc.fullAccess}
              disabled={!ptc.enabled}
              onCheckedChange={(v) => void patchPtc({ fullAccess: v })}
              aria-label={t('settings.tools.ptcFullAccess')}
            />
          </div>

          <div
            className={cn(
              'flex items-center justify-between gap-4 py-3',
              !ptc.enabled && 'opacity-50',
            )}
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.tools.ptcUiEnabled')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.tools.ptcUiEnabledDesc')}
              </span>
            </div>
            <Switch
              checked={ptc.uiEnabled}
              disabled={!ptc.enabled}
              onCheckedChange={(v) => void patchPtc({ uiEnabled: v })}
              aria-label={t('settings.tools.ptcUiEnabled')}
            />
          </div>

          <div
            className={cn(
              'flex items-center justify-between gap-4 py-3',
              !ptc.enabled && 'opacity-50',
            )}
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.tools.ptcCdnEnabled')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.tools.ptcCdnEnabledDesc')}
              </span>
            </div>
            <Switch
              checked={ptc.allowCdn}
              disabled={!ptc.enabled}
              onCheckedChange={(v) => void patchPtc({ allowCdn: v })}
              aria-label={t('settings.tools.ptcCdnEnabled')}
            />
          </div>

          <div
            className={cn(
              'flex items-center justify-between gap-4 py-3',
              !ptc.enabled && 'opacity-50',
            )}
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.tools.ptcTimeout')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.tools.ptcTimeoutDesc')}
              </span>
            </div>
            <Input
              type="number"
              min={1}
              max={600}
              value={ptcTimeoutDraft}
              disabled={!ptc.enabled}
              onChange={(e) => setPtcTimeoutDraft(e.target.value)}
              onBlur={() =>
                commitCodeNumber(
                  ptcTimeoutDraft,
                  Math.round(ptc.timeoutMs / 1000),
                  1,
                  600,
                  (n) => patchPtc({ timeoutMs: n * 1000 }),
                  (n) => setPtcTimeoutDraft(String(n)),
                )
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="h-8 w-24 shrink-0 text-right"
              aria-label={t('settings.tools.ptcTimeout')}
            />
          </div>

          <div
            className={cn(
              'flex items-center justify-between gap-4 py-3',
              !ptc.enabled && 'opacity-50',
            )}
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.tools.ptcMaxChars')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.tools.ptcMaxCharsDesc')}
              </span>
            </div>
            <Input
              type="number"
              min={1000}
              max={200000}
              value={ptcMaxCharsDraft}
              disabled={!ptc.enabled}
              onChange={(e) => setPtcMaxCharsDraft(e.target.value)}
              onBlur={() =>
                commitCodeNumber(
                  ptcMaxCharsDraft,
                  ptc.maxCodeChars,
                  1000,
                  200000,
                  (n) => patchPtc({ maxCodeChars: n }),
                  (n) => setPtcMaxCharsDraft(String(n)),
                )
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="h-8 w-28 shrink-0 text-right"
              aria-label={t('settings.tools.ptcMaxChars')}
            />
          </div>

          <div
            className={cn(
              'flex items-center justify-between gap-4 py-3',
              !ptc.enabled && 'opacity-50',
            )}
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.tools.ptcMaxParallel')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.tools.ptcMaxParallelDesc')}
              </span>
            </div>
            <Input
              type="number"
              min={1}
              max={32}
              value={ptcMaxParallelDraft}
              disabled={!ptc.enabled}
              onChange={(e) => setPtcMaxParallelDraft(e.target.value)}
              onBlur={() =>
                commitCodeNumber(
                  ptcMaxParallelDraft,
                  ptc.maxParallelSubCalls,
                  1,
                  32,
                  (n) => patchPtc({ maxParallelSubCalls: n }),
                  (n) => setPtcMaxParallelDraft(String(n)),
                )
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="h-8 w-20 shrink-0 text-right"
              aria-label={t('settings.tools.ptcMaxParallel')}
            />
          </div>

          <div
            className={cn(
              'flex items-center justify-between gap-4 py-3',
              !ptc.enabled && 'opacity-50',
            )}
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">
                {t('settings.tools.ptcMaxNestedDepth')}
              </span>
              <span className="text-xs text-muted-foreground">
                {t('settings.tools.ptcMaxNestedDepthDesc')}
              </span>
            </div>
            <Input
              type="number"
              min={0}
              max={32}
              value={ptcNestedDepthDraft}
              disabled={!ptc.enabled}
              onChange={(e) => setPtcNestedDepthDraft(e.target.value)}
              onBlur={() =>
                commitCodeNumber(
                  ptcNestedDepthDraft,
                  ptc.maxNestedDepth,
                  0,
                  32,
                  (n) => patchPtc({ maxNestedDepth: n }),
                  (n) => setPtcNestedDepthDraft(String(n)),
                )
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="h-8 w-20 shrink-0 text-right"
              aria-label={t('settings.tools.ptcMaxNestedDepth')}
            />
          </div>

          <div
            className={cn(
              'flex items-center justify-between gap-4 py-3',
              !ptc.enabled && 'opacity-50',
            )}
          >
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.tools.ptcMaxPrograms')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.tools.ptcMaxProgramsDesc')}
              </span>
            </div>
            <Input
              type="number"
              min={0}
              max={32}
              value={ptcMaxProgramsDraft}
              disabled={!ptc.enabled}
              onChange={(e) => setPtcMaxProgramsDraft(e.target.value)}
              onBlur={() =>
                commitCodeNumber(
                  ptcMaxProgramsDraft,
                  ptc.maxConcurrentPrograms,
                  0,
                  32,
                  (n) => patchPtc({ maxConcurrentPrograms: n }),
                  (n) => setPtcMaxProgramsDraft(String(n)),
                )
              }
              onKeyDown={(e) => {
                if (e.key === 'Enter') e.currentTarget.blur();
              }}
              className="h-8 w-20 shrink-0 text-right"
              aria-label={t('settings.tools.ptcMaxPrograms')}
            />
          </div>
        </div>
        <p className="text-xs text-muted-foreground">{t('settings.tools.ptcHint')}</p>
      </div>

      {/* 工具列表：小标题 + 数量 + 卡片列表 */}
      <div className="flex flex-col gap-3">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium text-foreground">
            {t('settings.tools.listTitle')}
          </span>
          <span className="text-xs text-muted-foreground">
            {t('settings.tools.listCount', { count: tools.length })}
          </span>
        </div>
        <div className="flex flex-col gap-2">
          {filteredTools.length === 0 && (
            <div className="py-12 text-center text-sm text-muted-foreground">
              {t('settings.tools.noTools')}
            </div>
          )}
          {filteredTools.map((tool) => {
            const Icon = TOOL_ICON_MAP[tool.icon ?? ''] ?? Wrench;
            return (
              <Card key={tool.name} className="flex flex-row items-center gap-3 p-3">
                <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                  <Icon className="size-5" />
                </div>
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <div className="flex items-center gap-2">
                    <h3 className="text-sm font-medium text-foreground">{tool.name}</h3>
                    <Badge variant="outline" className="font-normal">
                      {tool.source === 'builtin'
                        ? t('settings.tools.builtin')
                        : t('settings.tools.custom')}
                    </Badge>
                    {tool.configFields && tool.configFields.length > 0 && (
                      <Badge variant="secondary" className="font-normal">
                        {t('settings.tools.paramCount', { count: tool.configFields.length })}
                      </Badge>
                    )}
                    {tool.annotations?.destructiveHint && (
                      <Badge variant="secondary" className="font-normal text-warning">
                        {t('settings.tools.destructive')}
                      </Badge>
                    )}
                    {/* 编辑：自定义工具参数与行为 */}
                    <Button
                      variant="ghost"
                      size="icon"
                      className="ml-auto size-6 text-muted-foreground hover:text-foreground"
                      onClick={() => setEditingTool(tool)}
                      aria-label={t('settings.tools.editTool')}
                      title={t('settings.tools.editTool')}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                  </div>
                  <p className="truncate text-xs text-muted-foreground">{tool.description}</p>
                </div>
                <Switch
                  checked={tool.enabled}
                  onCheckedChange={(checked) => void toggleTool(tool.name, checked)}
                  aria-label={tool.enabled ? t('common.close') : t('common.open')}
                />
              </Card>
            );
          })}
        </div>
      </div>

      {/* 工具编辑对话框：自定义参数与行为（保存写入 config.tools[name]，热生效） */}
      <ToolEditDialog
        tool={editingTool}
        open={editingTool !== null}
        onOpenChange={(open) => !open && setEditingTool(null)}
        onSave={handleSaveToolConfig}
      />
    </div>
  );
}

/* ===== 命令设置（自定义斜杠命令 CRUD；底层 = ~/.moss/commands/<name>.md） ===== */

/** 命令名规则：与后端 use_command/registry 一致 */
const COMMAND_NAME_RE = /^[a-z][a-z0-9-]*$/;

interface CommandFormState {
  name: string;
  description: string;
  icon: string;
  argumentHint: string;
  prompt: string;
}

const EMPTY_COMMAND_FORM: CommandFormState = {
  name: '',
  description: '',
  icon: 'sparkles',
  argumentHint: '',
  prompt: '',
};

/* ===== 外观设置（主题色 / 字号 / 密度 / 圆角 / 侧边栏） ===== */
export function AppearanceSettingsSection() {
  const { t } = useTranslation();
  const accentColor = useStore((s) => s.accentColor);
  const setAccentColor = useStore((s) => s.setAccentColor);
  const fontSize = useStore((s) => s.fontSize);
  const setFontSize = useStore((s) => s.setFontSize);
  const uiDensity = useStore((s) => s.uiDensity);
  const setUiDensity = useStore((s) => s.setUiDensity);
  const cornerRadius = useStore((s) => s.cornerRadius);
  const setCornerRadius = useStore((s) => s.setCornerRadius);
  const rightPanelRatio = useStore((s) => s.rightPanelRatio);
  const rightPanelCustom = useStore((s) => s.rightPanelCustom);
  const setRightPanelRatio = useStore((s) => s.setRightPanelRatio);
  // 手动拖拽过 → 一律显示「自定义」；否则按当前比例命中三档预设
  const rightPanelPreset = rightPanelCustom ? 'custom' : rightPanelPresetOf(rightPanelRatio);

  const isCustom = accentColor.startsWith('#');

  return (
    <div className="flex flex-col gap-6 p-6">
      {/* 主题色 */}
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-0.5">
          <div className="text-sm font-medium text-foreground">
            {t('settings.appearance.accentColor')}
          </div>
          <div className="text-xs text-muted-foreground">
            {t('settings.appearance.accentColorDesc')}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2.5">
          {ACCENT_PRESETS.map((preset) => (
            <button
              key={preset.id}
              type="button"
              onClick={() => setAccentColor(preset.id)}
              className={cn(
                'flex size-8 items-center justify-center rounded-full border-2 transition-all',
                accentColor === preset.id
                  ? 'border-foreground scale-110'
                  : 'border-transparent hover:scale-105',
              )}
              style={{ backgroundColor: preset.color }}
            >
              {accentColor === preset.id && <Check className="size-4 text-white" />}
            </button>
          ))}
          {/* 自定义颜色：label 包裹隐藏 input[type=color]，点击弹出系统调色盘 */}
          <label
            className={cn(
              'flex size-8 cursor-pointer items-center justify-center rounded-full border-2 transition-all',
              isCustom ? 'border-foreground scale-110' : 'border-border hover:scale-105',
            )}
            title={t('settings.appearance.customColor')}
            style={{ backgroundColor: isCustom ? accentColor : undefined }}
          >
            {!isCustom && <Palette className="size-4 text-muted-foreground" />}
            {isCustom && <Check className="size-4 text-white" />}
            <input
              type="color"
              value={isCustom ? accentColor : DEFAULT_ACCENT_HEX}
              onChange={(e) => setAccentColor(e.target.value)}
              className="sr-only"
            />
          </label>
        </div>
      </div>

      {/* 其他外观设置项 */}
      <div className="flex flex-col divide-y divide-border">
        {/* 字号 */}
        <div className="flex items-center justify-between gap-4 py-3">
          <div className="flex flex-col gap-0.5">
            <div className="text-sm text-foreground">{t('settings.appearance.fontSize')}</div>
            <div className="text-xs text-muted-foreground">
              {t('settings.appearance.fontSizeDesc')}
            </div>
          </div>
          <Select
            value={fontSize}
            onValueChange={(v) => setFontSize(v as 'small' | 'medium' | 'large')}
          >
            <SelectTrigger className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="small">{t('settings.appearance.fontSizeSmall')}</SelectItem>
              <SelectItem value="medium">{t('settings.appearance.fontSizeMedium')}</SelectItem>
              <SelectItem value="large">{t('settings.appearance.fontSizeLarge')}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* 界面密度 */}
        <div className="flex items-center justify-between gap-4 py-3">
          <div className="flex flex-col gap-0.5">
            <div className="text-sm text-foreground">{t('settings.appearance.uiDensity')}</div>
            <div className="text-xs text-muted-foreground">
              {t('settings.appearance.uiDensityDesc')}
            </div>
          </div>
          <Select
            value={uiDensity}
            onValueChange={(v) => setUiDensity(v as 'compact' | 'standard' | 'comfortable')}
          >
            <SelectTrigger className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="compact">{t('settings.appearance.densityCompact')}</SelectItem>
              <SelectItem value="standard">{t('settings.appearance.densityStandard')}</SelectItem>
              <SelectItem value="comfortable">
                {t('settings.appearance.densityComfortable')}
              </SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* 圆角 */}
        <div className="flex items-center justify-between gap-4 py-3">
          <div className="flex flex-col gap-0.5">
            <div className="text-sm text-foreground">{t('settings.appearance.cornerRadius')}</div>
            <div className="text-xs text-muted-foreground">
              {t('settings.appearance.cornerRadiusDesc')}
            </div>
          </div>
          <Select
            value={cornerRadius}
            onValueChange={(v) => setCornerRadius(v as 'small' | 'standard' | 'large')}
          >
            <SelectTrigger className="w-32">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="small">{t('settings.appearance.radiusSmall')}</SelectItem>
              <SelectItem value="standard">{t('settings.appearance.radiusStandard')}</SelectItem>
              <SelectItem value="large">{t('settings.appearance.radiusLarge')}</SelectItem>
            </SelectContent>
          </Select>
        </div>

        {/* 右侧面板（宽度占整窗比例：窄 / 标准 / 宽；拖拽微调后显示「自定义」） */}
        <div className="flex items-center justify-between gap-4 py-3">
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="text-sm text-foreground">{t('settings.appearance.rightPanel')}</div>
            <div className="text-xs text-muted-foreground">
              {t('settings.appearance.rightPanelDesc')}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <span className="text-xs tabular-nums text-muted-foreground">
              {Math.round(rightPanelRatio * 1000) / 10}%
            </span>
            <Select
              value={rightPanelPreset}
              onValueChange={(v) => {
                if (v !== 'custom') setRightPanelRatio(RIGHT_PANEL_PRESETS[v as RightPanelPreset]);
              }}
            >
              <SelectTrigger className="w-32">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="narrow">{t('settings.appearance.rightPanelNarrow')}</SelectItem>
                <SelectItem value="standard">
                  {t('settings.appearance.rightPanelStandard')}
                </SelectItem>
                <SelectItem value="wide">{t('settings.appearance.rightPanelWide')}</SelectItem>
                <SelectItem value="custom" disabled>
                  {t('settings.appearance.rightPanelCustom')}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>
      </div>
    </div>
  );
}

export function CommandsSettings() {
  const { t } = useTranslation();
  const { commands, toggleCommand, createCommand, updateCommand, removeCommand } = useCommands();

  // 表单弹窗：null=关闭；{mode:'create'}=新建；{mode:'edit', name}=编辑
  const [form, setForm] = useState<{ mode: 'create' } | { mode: 'edit'; name: string } | null>(
    null,
  );
  const [formState, setFormState] = useState<CommandFormState>(EMPTY_COMMAND_FORM);
  const [formLoading, setFormLoading] = useState(false);
  const [saving, setSaving] = useState(false);

  // 删除确认弹窗
  const [deleting, setDeleting] = useState<string | null>(null);

  const openCreate = () => {
    setFormState(EMPTY_COMMAND_FORM);
    setForm({ mode: 'create' });
  };

  const openEdit = (name: string) => {
    const cmd = commands.find((c) => c.name === name);
    if (!cmd) return;
    setForm({ mode: 'edit', name });
    setFormState({
      name: cmd.name,
      description: cmd.description ?? '',
      icon: cmd.icon ?? 'sparkles',
      argumentHint: cmd.argumentHint ?? '',
      prompt: cmd.prompt ?? '',
    });
  };

  const nameError =
    form?.mode === 'create' && formState.name && !COMMAND_NAME_RE.test(formState.name)
      ? t('settings.commands.nameInvalid')
      : form?.mode === 'create' && formState.name && commands.some((c) => c.name === formState.name)
        ? t('settings.commands.nameExists')
        : null;
  const promptError = !formState.prompt.trim() ? t('settings.commands.promptRequired') : null;
  const canSubmit =
    !saving && !formLoading && !nameError && !promptError && formState.name.trim().length > 0;

  const submit = async () => {
    if (!canSubmit || !form) return;
    setSaving(true);
    const body = {
      ...(form.mode === 'create' ? { name: formState.name.trim() } : {}),
      description: formState.description.trim(),
      icon: formState.icon || 'sparkles',
      argumentHint: formState.argumentHint.trim(),
      prompt: formState.prompt,
    };
    try {
      if (form.mode === 'create') {
        await createCommand(body);
        toast.success(t('settings.commands.created'));
      } else {
        await updateCommand(form.name, body);
        toast.success(t('settings.commands.updated'));
      }
      setForm(null);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  };

  const confirmDelete = async () => {
    if (!deleting) return;
    const name = deleting;
    setDeleting(null);
    try {
      await removeCommand(name);
      toast.success(t('settings.commands.deleted'));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <div className="flex flex-col gap-4 p-6">
      {/* 页头：说明与新建按钮 */}
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold text-foreground">{t('settings.commands.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('settings.commands.subtitle')}</p>
        </div>
        <Button variant="outline" className="gap-1.5 self-start" onClick={openCreate}>
          <Plus className="size-4" />
          <span>{t('settings.commands.createCommand')}</span>
        </Button>
      </div>

      {/* 命令列表 */}
      <div className="flex flex-col gap-2">
        {commands.length === 0 && (
          <div className="py-12 text-center text-sm text-muted-foreground">
            {t('settings.commands.noCommands')}
          </div>
        )}
        {commands.map((cmd) => {
          const Icon = resolveSkillIcon(cmd.icon);
          return (
            <Card key={cmd.name} className="flex flex-row items-center gap-3 p-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
                <Icon className="size-5" />
              </div>
              <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                <div className="flex items-center gap-2">
                  <h3 className="font-mono text-sm font-medium text-foreground">/{cmd.name}</h3>
                  {cmd.argumentHint && (
                    <span className="font-mono text-[11px] text-muted-foreground">
                      {cmd.argumentHint}
                    </span>
                  )}
                </div>
                <p className="truncate text-xs text-muted-foreground">{cmd.description || '—'}</p>
              </div>
              <Switch
                checked={cmd.enabled !== false}
                onCheckedChange={(checked) =>
                  void toggleCommand(cmd.name, checked).catch(() =>
                    toast.error(t('settings.commands.updated')),
                  )
                }
                aria-label={cmd.enabled !== false ? t('common.close') : t('common.open')}
              />
              <Button
                variant="ghost"
                size="sm"
                className="h-8 w-8 shrink-0 p-0 text-muted-foreground hover:text-foreground"
                onClick={() => openEdit(cmd.name)}
                title={t('settings.commands.editCommand')}
              >
                <Pencil className="size-3.5" />
              </Button>
              <Button
                variant="ghost"
                size="sm"
                className="h-8 w-8 shrink-0 p-0 text-muted-foreground hover:text-destructive"
                onClick={() => setDeleting(cmd.name)}
                title={t('common.delete')}
              >
                <Trash2 className="size-3.5" />
              </Button>
            </Card>
          );
        })}
      </div>

      {/* 新建/编辑表单弹窗 */}
      <Dialog open={form !== null} onOpenChange={(o) => !o && !saving && setForm(null)}>
        <DialogContent size="lg">
          <DialogHeader>
            <DialogTitle>
              {form?.mode === 'edit'
                ? t('settings.commands.editCommand')
                : t('settings.commands.createCommand')}
            </DialogTitle>
            <DialogDescription>{t('settings.commands.subtitle')}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            {formLoading ? (
              <div className="flex items-center justify-center gap-2 py-8 text-muted-foreground">
                <Loader2 className="size-4 animate-spin" />
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                {/* 命令名 */}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="cmd-name">{t('settings.commands.name')}</Label>
                  <Input
                    id="cmd-name"
                    value={formState.name}
                    disabled={form?.mode === 'edit'}
                    onChange={(e) => setFormState((s) => ({ ...s, name: e.target.value }))}
                    placeholder="my-command"
                    className="font-mono"
                  />
                  {nameError ? (
                    <span className="text-xs text-destructive">{nameError}</span>
                  ) : (
                    <span className="text-xs text-muted-foreground">
                      {form?.mode === 'edit'
                        ? t('settings.commands.nameLocked')
                        : t('settings.commands.nameDesc')}
                    </span>
                  )}
                </div>
                {/* 描述 */}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="cmd-desc">{t('settings.commands.description')}</Label>
                  <Input
                    id="cmd-desc"
                    value={formState.description}
                    onChange={(e) => setFormState((s) => ({ ...s, description: e.target.value }))}
                  />
                </div>
                {/* 图标 + 参数提示（两列） */}
                <div className="flex flex-col gap-4 sm:flex-row">
                  <div className="flex flex-1 flex-col gap-1.5">
                    <Label>{t('settings.commands.icon')}</Label>
                    <Select
                      value={formState.icon}
                      onValueChange={(v) => setFormState((s) => ({ ...s, icon: v }))}
                    >
                      <SelectTrigger>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="max-h-64">
                        {SKILL_ICON_CHOICES.map((choice) => {
                          const ChoiceIcon = resolveSkillIcon(choice);
                          return (
                            <SelectItem key={choice} value={choice}>
                              <ChoiceIcon className="size-3.5" />
                              <span className="font-mono text-xs">{choice}</span>
                            </SelectItem>
                          );
                        })}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="flex flex-1 flex-col gap-1.5">
                    <Label htmlFor="cmd-arg">{t('settings.commands.argumentHint')}</Label>
                    <Input
                      id="cmd-arg"
                      value={formState.argumentHint}
                      onChange={(e) =>
                        setFormState((s) => ({ ...s, argumentHint: e.target.value }))
                      }
                      placeholder="[issue 编号]"
                      className="font-mono"
                    />
                    <span className="text-xs text-muted-foreground">
                      {t('settings.commands.argumentHintDesc')}
                    </span>
                  </div>
                </div>
                {/* Prompt */}
                <div className="flex flex-col gap-1.5">
                  <Label htmlFor="cmd-prompt">{t('settings.commands.prompt')}</Label>
                  <Textarea
                    id="cmd-prompt"
                    value={formState.prompt}
                    onChange={(e) => setFormState((s) => ({ ...s, prompt: e.target.value }))}
                    className="min-h-[200px] font-mono text-xs"
                    placeholder={t('settings.commands.promptDesc')}
                  />
                  {promptError && <span className="text-xs text-destructive">{promptError}</span>}
                </div>
              </div>
            )}
          </DialogBody>
          <DialogFooter>
            <Button variant="outline" size="sm" onClick={() => setForm(null)} disabled={saving}>
              {t('common.cancel')}
            </Button>
            <Button size="sm" onClick={() => void submit()} disabled={!canSubmit}>
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {t('common.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除确认弹窗（确认类弹窗保持自适应高度） */}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t('common.delete')}
        description={t('settings.commands.deleteConfirm', { name: deleting ?? '' })}
        variant="danger"
        onConfirm={() => void confirmDelete()}
      />
    </div>
  );
}
