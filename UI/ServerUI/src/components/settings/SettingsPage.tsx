// UI/ServerUI/src/components/settings/SettingsPage.tsx
import {
  Bot,
  Database,
  Globe,
  Layers,
  type LucideIcon,
  Palette,
  Plug,
  ScrollText,
  Server,
  ShieldAlert,
  ShieldCheck,
  Wrench,
} from 'lucide-react';
import { type ComponentType, useCallback, useEffect, useMemo, useState } from 'react';

import type { AppConfig, ConfigPatch } from '../../types/api';
import { Button } from '../ui/Button';
import { ConfirmDialog } from '../ui/ConfirmDialog';
import { Skeleton } from '../ui/Skeleton';
import { AgentSettingsSection } from './sections/AgentSettingsSection';
import { AppearanceSettingsSection } from './sections/AppearanceSettingsSection';
import { ContextSettingsSection } from './sections/ContextSettingsSection';
import { LogsUpdateSettingsSection } from './sections/LogsUpdateSettingsSection';
import { McpSettingsSection } from './sections/McpSettingsSection';
import { RemoteSettingsSection } from './sections/RemoteSettingsSection';
import { SafetySettingsSection } from './sections/SafetySettingsSection';
import { SecuritySettingsSection } from './sections/SecuritySettingsSection';
import { ServiceSettingsSection } from './sections/ServiceSettingsSection';
import { StorageVoiceSettingsSection } from './sections/StorageVoiceSettingsSection';
import { ToolsSettingsSection } from './sections/ToolsSettingsSection';
import type { SettingsSectionProps, SettingsTheme } from './types';

type SectionId =
  | 'service'
  | 'security'
  | 'remote'
  | 'logs'
  | 'agent'
  | 'tools'
  | 'safety'
  | 'context'
  | 'storage'
  | 'mcp'
  | 'appearance';

interface SectionMeta {
  id: SectionId;
  label: string;
  icon: LucideIcon;
  component: ComponentType<SettingsSectionProps>;
}

const SECTIONS: SectionMeta[] = [
  { id: 'service', label: '服务设置', icon: Server, component: ServiceSettingsSection },
  { id: 'security', label: '安全设置', icon: ShieldCheck, component: SecuritySettingsSection },
  { id: 'remote', label: '远程访问', icon: Globe, component: RemoteSettingsSection },
  { id: 'logs', label: '日志与更新', icon: ScrollText, component: LogsUpdateSettingsSection },
  { id: 'agent', label: '智能体与 PTC', icon: Bot, component: AgentSettingsSection },
  { id: 'tools', label: '工具', icon: Wrench, component: ToolsSettingsSection },
  { id: 'safety', label: '安全策略', icon: ShieldAlert, component: SafetySettingsSection },
  { id: 'context', label: '上下文引擎', icon: Layers, component: ContextSettingsSection },
  { id: 'storage', label: '存储与语音', icon: Database, component: StorageVoiceSettingsSection },
  { id: 'mcp', label: 'MCP', icon: Plug, component: McpSettingsSection },
  { id: 'appearance', label: '外观', icon: Palette, component: AppearanceSettingsSection },
];

interface SettingsPageProps {
  config: AppConfig | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  serviceReady: boolean;
  theme: SettingsTheme;
  reload: () => Promise<void>;
  savePatch: (patch: ConfigPatch) => Promise<AppConfig>;
}

export function SettingsPage({
  config,
  loading,
  saving,
  error,
  serviceReady,
  theme,
  reload,
  savePatch,
}: SettingsPageProps) {
  const [activeId, setActiveId] = useState<SectionId>('service');
  const [dirtyMap, setDirtyMap] = useState<Partial<Record<SectionId, boolean>>>({});
  const [pendingId, setPendingId] = useState<SectionId | null>(null);

  const handleDirtyChange = useCallback((section: SectionId, dirty: boolean) => {
    setDirtyMap((prev) => (prev[section] === dirty ? prev : { ...prev, [section]: dirty }));
  }, []);

  const anyDirty = useMemo(() => Object.values(dirtyMap).some(Boolean), [dirtyMap]);

  useEffect(() => {
    if (!anyDirty) return;
    const handler = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [anyDirty]);

  const activeMeta = SECTIONS.find((item) => item.id === activeId) ?? SECTIONS[0];
  const ActiveComponent = activeMeta.component;

  const switchSection = (id: SectionId): void => {
    setDirtyMap((prev) => ({ ...prev, [activeId]: false }));
    setActiveId(id);
  };

  const requestSwitch = (id: SectionId): void => {
    if (id === activeId) return;
    if (dirtyMap[activeId]) {
      setPendingId(id);
      return;
    }
    switchSection(id);
  };

  if (!config) {
    return (
      <div className="page">
        <div className="page-header">
          <div>
            <h1 className="page-title">设置</h1>
            <p className="page-desc">服务、安全、远程访问与运行参数配置</p>
          </div>
        </div>
        {error ? (
          <div className="error-banner" role="alert">
            <span style={{ flex: 1 }}>加载配置失败：{error}</span>
            <Button variant="secondary" size="sm" loading={loading} onClick={() => void reload()}>
              重试
            </Button>
          </div>
        ) : !serviceReady && !loading ? (
          <div className="offline-banner" role="status">
            <span>MOSS 服务未运行，启动服务后即可加载并修改配置。</span>
          </div>
        ) : (
          <div className="card">
            <div
              className="card-body"
              style={{ display: 'flex', flexDirection: 'column', gap: 12 }}
            >
              <Skeleton width="24%" height={18} />
              <Skeleton width="100%" height={42} />
              <Skeleton width="100%" height={42} />
              <Skeleton width="100%" height={42} />
            </div>
          </div>
        )}
      </div>
    );
  }

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1 className="page-title">设置</h1>
          <p className="page-desc">
            服务、安全、远程访问、日志、智能体、工具与运行参数；每组修改后点击「保存修改」生效
          </p>
        </div>
      </div>

      {!serviceReady && (
        <div className="offline-banner">
          <span>MOSS 服务未运行，部分依赖后端实时数据的设置项暂不可用；可先启动服务再配置。</span>
        </div>
      )}

      <div className="settings-layout">
        <nav className="settings-nav" aria-label="设置分组">
          {SECTIONS.map((section) => {
            const Icon = section.icon;
            const active = section.id === activeId;
            return (
              <button
                key={section.id}
                type="button"
                className={`settings-nav-item${active ? ' active' : ''}`}
                aria-current={active ? 'page' : undefined}
                onClick={() => requestSwitch(section.id)}
              >
                <Icon />
                <span>{section.label}</span>
                {dirtyMap[section.id] && <span className="unsaved-dot" aria-label="有未保存修改" />}
              </button>
            );
          })}
        </nav>

        <div className="settings-content">
          <ActiveComponent
            config={config}
            savePatch={savePatch}
            saving={saving}
            serviceReady={serviceReady}
            theme={theme}
            onDirtyChange={(dirty) => handleDirtyChange(activeId, dirty)}
          />
        </div>
      </div>

      <ConfirmDialog
        open={pendingId !== null}
        title="放弃未保存的修改？"
        message="当前设置分组有尚未保存的修改，切换分组后这些修改将丢失。确定继续吗？"
        confirmText="放弃并切换"
        danger
        onCancel={() => setPendingId(null)}
        onConfirm={() => {
          const next = pendingId;
          setPendingId(null);
          if (next) switchSection(next);
        }}
      />
    </div>
  );
}
