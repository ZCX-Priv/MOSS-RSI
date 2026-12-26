// UI/ServerUI/src/components/settings/sections/SecuritySettingsSection.tsx
import { RefreshCw, ShieldCheck } from 'lucide-react';
import { useMemo } from 'react';

import { useSectionDraft } from '../../../hooks/useSectionDraft';
import type { AppConfig, ConfigPatch } from '../../../types/api';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { Input } from '../../ui/Input';
import { SettingRow } from '../../ui/SettingRow';
import { Switch } from '../../ui/Switch';
import { SectionHeader } from '../SectionHeader';
import type { SettingsSectionProps } from '../types';

interface SecurityDraft {
  bindLocalhostOnly: boolean;
  authToken: string;
}

function buildSource(config: AppConfig): SecurityDraft {
  return {
    bindLocalhostOnly: config.security.bindLocalhostOnly,
    authToken: '',
  };
}

export function SecuritySettingsSection({
  config,
  savePatch,
  onDirtyChange,
}: SettingsSectionProps) {
  const source = useMemo(() => buildSource(config), [config]);

  const buildPatch = (draft: SecurityDraft): ConfigPatch => {
    const security: Record<string, unknown> = {
      bindLocalhostOnly: draft.bindLocalhostOnly,
    };
    const token = draft.authToken.trim();
    if (token) security.authToken = token;
    return { security };
  };

  const { draft, setDraft, dirty, saving, save, reset } = useSectionDraft(
    source,
    buildPatch,
    savePatch,
    { onDirtyChange },
  );

  const generateToken = (): void => {
    const random =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `${crypto.randomUUID()}${crypto.randomUUID()}`.replace(/-/g, '').slice(0, 40)
        : `${Date.now()}${Math.random().toString(36).slice(2)}`;
    setDraft((prev) => ({ ...prev, authToken: random }));
  };

  return (
    <div className="settings-section">
      <SectionHeader
        title="安全设置"
        description="本机绑定策略与 HTTP API 鉴权令牌"
        dirty={dirty}
        saving={saving}
        onSave={() => void save()}
        onReset={reset}
      />

      <Card
        title={
          <>
            <ShieldCheck />
            访问安全
          </>
        }
        subtitle="建议保持仅本机绑定，并为对外访问设置鉴权令牌"
      >
        <div className="settings-card-body">
          <SettingRow
            label="仅绑定本机回环地址"
            badge={<Badge tone="warning">需重启服务生效</Badge>}
            description="开启后服务仅监听 127.0.0.1，局域网与其他主机无法直接访问；远程访问开关会优先接管绑定策略"
            control={
              <Switch
                label="仅绑定本机回环地址"
                checked={draft.bindLocalhostOnly}
                onChange={(checked) =>
                  setDraft((prev) => ({ ...prev, bindLocalhostOnly: checked }))
                }
              />
            }
          />
          <SettingRow
            label="HTTP 鉴权令牌"
            description="非空时所有 /api 请求需携带 Authorization: Bearer <token>。留空表示保持不变；保存后请同步更新其他客户端。"
            control={
              <div style={{ display: 'flex', gap: 8, width: '100%' }}>
                <Input
                  type="password"
                  aria-label="HTTP 鉴权令牌"
                  value={draft.authToken}
                  placeholder="留空表示不修改"
                  autoComplete="new-password"
                  onChange={(event) =>
                    setDraft((prev) => ({ ...prev, authToken: event.target.value }))
                  }
                />
                <Button variant="outline" size="sm" icon={<RefreshCw />} onClick={generateToken}>
                  生成
                </Button>
              </div>
            }
            wide
          />
        </div>
      </Card>
    </div>
  );
}
