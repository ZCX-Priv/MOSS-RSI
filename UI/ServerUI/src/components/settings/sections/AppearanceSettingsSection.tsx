// UI/ServerUI/src/components/settings/sections/AppearanceSettingsSection.tsx
import { Palette } from 'lucide-react';
import { useMemo } from 'react';

import { useSectionDraft } from '../../../hooks/useSectionDraft';
import type { AppConfig, ConfigPatch } from '../../../types/api';
import { Card } from '../../ui/Card';
import { Input } from '../../ui/Input';
import { Select } from '../../ui/Select';
import { SettingRow } from '../../ui/SettingRow';
import { SectionHeader } from '../SectionHeader';
import type { SettingsSectionProps } from '../types';

interface AppearanceDraft {
  accentColor: string;
}

const PRESET_COLORS = [
  '#2563EB',
  '#0052D9',
  '#00A870',
  '#ED7B2F',
  '#D54941',
  '#7C3AED',
  '#0EA5E9',
  '#334155',
];

function buildSource(config: AppConfig): AppearanceDraft {
  return { accentColor: config.appearance?.accentColor ?? '#2563EB' };
}

export function AppearanceSettingsSection({
  config,
  savePatch,
  theme,
  onDirtyChange,
}: SettingsSectionProps) {
  const source = useMemo(() => buildSource(config), [config]);

  const buildPatch = (draft: AppearanceDraft): ConfigPatch => {
    const color = draft.accentColor.trim();
    if (!/^#[0-9a-fA-F]{6}$/.test(color)) {
      throw new Error('主题色必须是 #RRGGBB 格式的十六进制颜色');
    }
    return { appearance: { accentColor: color.toUpperCase() } };
  };

  const { draft, setDraft, dirty, saving, save, reset } = useSectionDraft(
    source,
    buildPatch,
    savePatch,
    { onDirtyChange },
  );

  return (
    <div className="settings-section">
      <SectionHeader
        title="外观"
        description="WebUI 主题色与 ServerUI 面板主题偏好"
        dirty={dirty}
        saving={saving}
        onSave={() => void save()}
        onReset={reset}
      />

      <Card
        title={
          <>
            <Palette />
            MOSS 主题色
          </>
        }
        subtitle="同步写入配置，供 WebUI 与桌面光标颜色使用"
      >
        <div className="settings-card-body">
          <SettingRow
            label="强调色"
            description="十六进制颜色（#RRGGBB），用于 WebUI 主色调与 computer 原生光标颜色"
            control={
              <div style={{ width: '100%' }}>
                <div className="color-row">
                  <input
                    type="color"
                    aria-label="选择主题色"
                    value={
                      /^#[0-9a-fA-F]{6}$/.test(draft.accentColor) ? draft.accentColor : '#2563EB'
                    }
                    onChange={(event) =>
                      setDraft((prev) => ({
                        ...prev,
                        accentColor: event.target.value.toUpperCase(),
                      }))
                    }
                  />
                  <Input
                    aria-label="主题色十六进制值"
                    value={draft.accentColor}
                    placeholder="#2563EB"
                    onChange={(event) =>
                      setDraft((prev) => ({ ...prev, accentColor: event.target.value }))
                    }
                  />
                </div>
                <div className="swatch-row">
                  {PRESET_COLORS.map((color) => (
                    <button
                      key={color}
                      type="button"
                      className={`swatch${draft.accentColor.toUpperCase() === color ? ' active' : ''}`}
                      style={{ backgroundColor: color }}
                      aria-label={`使用主题色 ${color}`}
                      title={color}
                      onClick={() => setDraft((prev) => ({ ...prev, accentColor: color }))}
                    />
                  ))}
                </div>
              </div>
            }
            wide
          />
        </div>
      </Card>

      <Card title="ServerUI 面板主题" subtitle="仅影响当前服务器面板窗口，保存在本地">
        <div className="settings-card-body">
          <SettingRow
            label="面板主题"
            description="浅色为 1Panel 经典浅色风格（浅色侧栏 + 蓝色选中项）；跟随系统会随操作系统外观自动切换"
            control={
              <Select
                aria-label="ServerUI 面板主题"
                value={theme.mode}
                options={[
                  { value: 'light', label: '浅色主题' },
                  { value: 'dark', label: '深色主题' },
                  { value: 'system', label: '跟随系统' },
                ]}
                onChange={(value) => theme.setMode(value as 'light' | 'dark' | 'system')}
              />
            }
          />
        </div>
      </Card>
    </div>
  );
}
