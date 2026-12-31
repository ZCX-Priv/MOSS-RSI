// UI/WebUI/src/components/pages/settings-meta.tsx
// 设置页导航/搜索索引元数据：从 SettingsPage 拆出，供 Sidebar 首屏使用，
// 避免静态导入整个设置页（163KB 源码 + 所有设置面板依赖）进入首屏主包。

import type { LucideIcon } from 'lucide-react';
import {
  Bot,
  DatabaseBackup,
  Earth,
  Info,
  Layers,
  LayoutDashboard,
  MessageSquare,
  Palette,
  ScrollText,
  Server,
  Settings,
  ShieldCheck,
  Smartphone,
  SquareMousePointer,
  Terminal,
  Webhook,
  Wrench,
} from 'lucide-react';

import type { SettingsSection } from '../../types';

export interface NavItem {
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

export interface SearchableSetting {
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
