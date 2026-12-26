// UI/ServerUI/src/components/settings/sections/ServiceSettingsSection.tsx
import { useEffect, useMemo, useState } from 'react';

import { api } from '../../../api/client';
import { useSectionDraft } from '../../../hooks/useSectionDraft';
import type { AppConfig, ConfigPatch, UiCapabilities, UiKind } from '../../../types/api';
import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { Input } from '../../ui/Input';
import { NumberInput } from '../../ui/NumberInput';
import { Select } from '../../ui/Select';
import { SettingRow } from '../../ui/SettingRow';
import { Switch } from '../../ui/Switch';
import { SectionHeader } from '../SectionHeader';
import type { SettingsSectionProps } from '../types';

interface ServiceDraft {
  host: string;
  port: number;
  autoPort: boolean;
  locale: string;
  daemonEnabled: boolean;
  uiDefault: UiKind | '';
  preventSleep: boolean;
}

const UI_LABELS: Record<UiKind, string> = {
  tui: 'TUI',
  gui: 'GUI',
  webui: 'WebUI',
};

const HOST_OPTIONS = [
  { value: '127.0.0.1', label: '127.0.0.1（仅本机）' },
  { value: '0.0.0.0', label: '0.0.0.0（全部网卡）' },
];

function buildSource(config: AppConfig, capabilities: UiCapabilities | null): ServiceDraft {
  const savedUi = config.ui?.default;
  const effectiveUi =
    savedUi && (!capabilities || capabilities.supported.includes(savedUi))
      ? savedUi
      : (capabilities?.defaultUi ?? '');
  return {
    host: config.server.host,
    port: config.server.port,
    autoPort: config.server.autoPort,
    locale: config.server.locale ?? 'zh',
    daemonEnabled: config.daemon.enabled,
    uiDefault: effectiveUi,
    preventSleep: config.power.preventSleep,
  };
}

export function ServiceSettingsSection({ config, savePatch, onDirtyChange }: SettingsSectionProps) {
  const [capabilities, setCapabilities] = useState<UiCapabilities | null>(null);
  const source = useMemo(() => buildSource(config, capabilities), [config, capabilities]);

  useEffect(() => {
    let alive = true;
    api
      .getUiCapabilities()
      .then((next) => {
        if (alive) setCapabilities(next);
      })
      .catch(() => {
        if (alive) setCapabilities({ cli: true, gui: true, supported: [], defaultUi: null });
      });
    return () => {
      alive = false;
    };
  }, []);

  const buildPatch = (draft: ServiceDraft): ConfigPatch => {
    if (!draft.host.trim()) throw new Error('监听地址不能为空');
    if (!Number.isInteger(draft.port) || draft.port < 1 || draft.port > 65535) {
      throw new Error('端口必须是 1-65535 的整数');
    }
    const patch: ConfigPatch = {
      server: {
        host: draft.host.trim(),
        port: draft.port,
        autoPort: draft.autoPort,
        locale: draft.locale,
      },
      daemon: { enabled: draft.daemonEnabled },
      power: { preventSleep: draft.preventSleep },
    };
    if (draft.uiDefault) patch.ui = { default: draft.uiDefault };
    return patch;
  };

  const { draft, setDraft, dirty, saving, save, reset } = useSectionDraft(
    source,
    buildPatch,
    savePatch,
    { onDirtyChange },
  );

  // 能力矩阵加载后，确保默认 UI 落在当前环境支持的列表内
  useEffect(() => {
    if (!capabilities) return;
    const supported = capabilities.supported;
    if (supported.length === 0) return;
    if (!draft.uiDefault || !supported.includes(draft.uiDefault)) {
      const fallback =
        capabilities.defaultUi && supported.includes(capabilities.defaultUi)
          ? capabilities.defaultUi
          : supported[0];
      setDraft((prev) => ({ ...prev, uiDefault: fallback }));
    }
  }, [capabilities, draft.uiDefault, setDraft]);

  const supportedUis = capabilities?.supported ?? [];
  const effectiveUi =
    draft.uiDefault && supportedUis.includes(draft.uiDefault)
      ? draft.uiDefault
      : (capabilities?.defaultUi ?? supportedUis[0] ?? '');
  const uiOptions = supportedUis.map((kind) => ({ value: kind, label: UI_LABELS[kind] }));
  const hostIsCustom = draft.host !== '127.0.0.1' && draft.host !== '0.0.0.0';
  const [customHostMode, setCustomHostMode] = useState(false);
  const showCustomHost = customHostMode || hostIsCustom;

  return (
    <div className="settings-section">
      <SectionHeader
        title="服务设置"
        description="后端监听地址、端口、默认 UI、守护进程与电源策略"
        dirty={dirty}
        saving={saving}
        onSave={() => void save()}
        onReset={reset}
      />

      <Card title="服务与网络" subtitle="修改监听地址或端口后需要重启 MOSS 后端生效">
        <div className="settings-card-body">
          <SettingRow
            label="监听地址"
            badge={<Badge tone="warning">需重启服务生效</Badge>}
            description="默认仅监听 127.0.0.1；绑定 0.0.0.0 会暴露到局域网，请配合安全设置使用"
            control={
              <div style={{ display: 'flex', gap: 8, width: '100%' }}>
                <Select
                  aria-label="监听地址"
                  value={showCustomHost ? '__custom__' : draft.host}
                  options={[...HOST_OPTIONS, { value: '__custom__', label: '自定义地址…' }]}
                  onChange={(value) => {
                    if (value === '__custom__') {
                      setCustomHostMode(true);
                      return;
                    }
                    setCustomHostMode(false);
                    setDraft((prev) => ({ ...prev, host: value }));
                  }}
                />
                {showCustomHost && (
                  <Input
                    aria-label="自定义监听地址"
                    value={hostIsCustom ? draft.host : ''}
                    placeholder="输入自定义监听地址"
                    onChange={(event) =>
                      setDraft((prev) => ({ ...prev, host: event.target.value }))
                    }
                  />
                )}
              </div>
            }
            wide
          />
          <SettingRow
            label="服务端口"
            badge={<Badge tone="warning">需重启服务生效</Badge>}
            description="MOSS 后端 HTTP / WebSocket 监听端口（1-65535）"
            control={
              <NumberInput
                aria-label="服务端口"
                value={draft.port}
                min={1}
                max={65535}
                step={1}
                onChange={(value) =>
                  setDraft((prev) => ({ ...prev, port: value === undefined ? Number.NaN : value }))
                }
              />
            }
          />
          <SettingRow
            label="自动端口漂移"
            badge={<Badge tone="warning">需重启服务生效</Badge>}
            description="配置端口被占用时自动寻找可用端口启动"
            control={
              <Switch
                label="自动端口漂移"
                checked={draft.autoPort}
                onChange={(checked) => setDraft((prev) => ({ ...prev, autoPort: checked }))}
              />
            }
          />
          <SettingRow
            label="界面语言"
            description="MOSS 后端与日志使用的界面语言"
            control={
              <Select
                aria-label="界面语言"
                value={draft.locale}
                options={[
                  { value: 'zh', label: '简体中文' },
                  { value: 'en', label: 'English' },
                ]}
                onChange={(value) => setDraft((prev) => ({ ...prev, locale: value }))}
              />
            }
          />
        </div>
      </Card>

      <Card title="启动与运行" subtitle="默认 UI、守护进程与系统电源策略">
        <div className="settings-card-body">
          <SettingRow
            label="默认 UI"
            badge={<Badge tone="muted">下次启动生效</Badge>}
            description="仅显示当前环境支持的 UI 类型；后续通过图标入口或 moss 命令启动时默认进入该 UI"
            control={
              <Select
                aria-label="默认 UI"
                value={effectiveUi}
                options={uiOptions.length > 0 ? uiOptions : [{ value: '', label: '加载中…' }]}
                disabled={!capabilities || uiOptions.length === 0}
                onChange={(value) => {
                  if (supportedUis.includes(value as UiKind)) {
                    setDraft((prev) => ({ ...prev, uiDefault: value as UiKind }));
                  }
                }}
              />
            }
          />
          <SettingRow
            label="守护进程"
            badge={<Badge tone="warning">需重启服务生效</Badge>}
            description="运行时维护 PID 文件并监听系统退出信号，供 CLI 启停与状态查询使用"
            control={
              <Switch
                label="守护进程"
                checked={draft.daemonEnabled}
                onChange={(checked) => setDraft((prev) => ({ ...prev, daemonEnabled: checked }))}
              />
            }
          />
          <SettingRow
            label="阻止系统休眠"
            description="MOSS 运行期间持有系统级防休眠句柄（允许关闭屏幕），配置修改后热生效"
            control={
              <Switch
                label="阻止系统休眠"
                checked={draft.preventSleep}
                onChange={(checked) => setDraft((prev) => ({ ...prev, preventSleep: checked }))}
              />
            }
          />
        </div>
      </Card>
    </div>
  );
}
