// UI/ServerUI/src/components/settings/sections/RemoteSettingsSection.tsx
import { Copy, ExternalLink, Globe, KeyRound, RefreshCw, Smartphone, Wifi } from 'lucide-react';
import { useEffect, useState } from 'react';

import { serverUiBridge } from '../../../bridge/server-ui-bridge';
import { useRemoteStatus } from '../../../hooks/useRemoteStatus';
import { copyText } from '../../../lib/clipboard';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { ConfirmDialog } from '../../ui/ConfirmDialog';
import { Input } from '../../ui/Input';
import { Select } from '../../ui/Select';
import { SettingRow } from '../../ui/SettingRow';
import { Switch } from '../../ui/Switch';
import { useToast } from '../../ui/Toast';
import type { SettingsSectionProps } from '../types';

const TUNNEL_PHASE_LABEL: Record<string, string> = {
  idle: '未启动',
  downloading: '下载 cloudflared 中',
  starting: '启动中',
  registering: '注册隧道中',
  ready: '已就绪',
  error: '启动失败',
};

function tunnelPhaseTone(phase: string): 'success' | 'warning' | 'danger' | 'muted' | 'info' {
  if (phase === 'ready') return 'success';
  if (phase === 'error') return 'danger';
  if (phase === 'idle') return 'muted';
  return 'info';
}

export function RemoteSettingsSection({ config, savePatch, serviceReady }: SettingsSectionProps) {
  const toast = useToast();
  const remote = useRemoteStatus(serviceReady);
  const status = remote.status;
  const passwords = remote.passwords;

  const [confirmRemote, setConfirmRemote] = useState<boolean | null>(null);
  const [customLanPin, setCustomLanPin] = useState('');
  const [customPublicPin, setCustomPublicPin] = useState('');
  const [lanIpInput, setLanIpInput] = useState('');
  const [disclaimerAccepted, setDisclaimerAccepted] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [restartRequired, setRestartRequired] = useState(false);

  useEffect(() => {
    if (status) setLanIpInput(status.lanIpOverride);
  }, [status]);

  const run = async (key: string, fn: () => Promise<void>, okMessage?: string): Promise<void> => {
    if (busy) return;
    setBusy(key);
    try {
      await fn();
      if (okMessage) toast.success(okMessage);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '操作失败');
    } finally {
      setBusy(null);
    }
  };

  const handleCopy = async (text: string, label: string): Promise<void> => {
    const ok = await copyText(text);
    if (ok) toast.success(`已复制${label}`);
    else toast.error('复制失败');
  };

  const handleOpen = async (url: string): Promise<void> => {
    if (serverUiBridge) await serverUiBridge.openExternal(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
  };

  if (!serviceReady) {
    return (
      <div className="settings-section">
        <div className="offline-banner">
          <Globe />
          <span>MOSS 服务未运行，启动服务后才能查看和修改远程访问设置。</span>
        </div>
      </div>
    );
  }

  const phase = status?.tunnel.phase ?? 'idle';
  const tunnelBusy = phase === 'downloading' || phase === 'starting' || phase === 'registering';
  const lanCandidates = status?.lanCandidates ?? [];
  const lanOptions = [
    { value: '', label: '自动选择局域网地址' },
    ...lanCandidates.map((ip) => ({ value: ip, label: ip })),
  ];
  if (status?.lanIpOverride && !lanCandidates.includes(status.lanIpOverride)) {
    lanOptions.push({ value: status.lanIpOverride, label: `${status.lanIpOverride}（手动覆盖）` });
  }

  return (
    <div className="settings-section">
      <div className="settings-section-header">
        <div>
          <h2 className="settings-section-title">远程访问</h2>
          <p className="settings-section-desc">
            通过局域网或公网隧道在手机/其他设备上访问 WebUI；远程总开关会触发热重绑（127.0.0.1 ⇄
            0.0.0.0）
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          icon={<RefreshCw />}
          loading={remote.loading}
          onClick={() => void remote.refresh()}
        >
          刷新状态
        </Button>
      </div>

      {remote.error && <div className="error-banner">{remote.error}</div>}
      {restartRequired && (
        <div className="offline-banner">
          <RefreshCw />
          <span style={{ flex: 1 }}>
            远程访问总开关已保存，绑定地址变更需要重启 MOSS 服务后生效。
          </span>
          {serverUiBridge ? (
            <Button
              variant="primary"
              size="sm"
              loading={busy === 'restart'}
              onClick={() =>
                void run(
                  'restart',
                  async () => {
                    const bridge = serverUiBridge;
                    if (!bridge) throw new Error('请在桌面端 ServerUI 中重启服务');
                    const result = await bridge.restartService();
                    if (!result.ok) throw new Error(result.error ?? '服务重启失败');
                    await remote.refresh();
                    setRestartRequired(false);
                  },
                  '服务已重启，远程访问配置已生效',
                )
              }
            >
              立即重启服务
            </Button>
          ) : (
            <span className="muted">请在服务面板中重启服务</span>
          )}
        </div>
      )}

      <Card title="访问地址" subtitle="局域网与公网隧道的可访问地址">
        <div className="card-body">
          <div className="remote-status-grid">
            <div className="remote-address-card">
              <span className="address-row-label">局域网地址</span>
              <span className="address-row-url">{status?.lanUrl ?? '未开启或未探测到'}</span>
              {status?.lanUrl && (
                <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="btn-icon"
                    icon={<Copy />}
                    aria-label="复制局域网地址"
                    onClick={() => void handleCopy(status.lanUrl ?? '', '局域网地址')}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    className="btn-icon"
                    icon={<ExternalLink />}
                    aria-label="打开局域网地址"
                    onClick={() => void handleOpen(status.lanUrl ?? '')}
                  />
                </div>
              )}
            </div>
            <div className="remote-address-card">
              <span className="address-row-label">公网地址</span>
              <span className="address-row-url">{status?.tunnelUrl ?? '隧道未就绪'}</span>
              {status?.tunnelUrl && (
                <div style={{ display: 'flex', gap: 4, marginTop: 4 }}>
                  <Button
                    variant="ghost"
                    size="sm"
                    className="btn-icon"
                    icon={<Copy />}
                    aria-label="复制公网地址"
                    onClick={() => void handleCopy(status.tunnelUrl ?? '', '公网地址')}
                  />
                  <Button
                    variant="ghost"
                    size="sm"
                    className="btn-icon"
                    icon={<ExternalLink />}
                    aria-label="打开公网地址"
                    onClick={() => void handleOpen(status.tunnelUrl ?? '')}
                  />
                </div>
              )}
            </div>
          </div>
          <div className="kv-grid" style={{ marginTop: 12 }}>
            <div className="kv-item">
              <span className="kv-label">局域网访问</span>
              <span className="kv-value">
                <Badge tone={status?.lanEnabled ? 'success' : 'muted'}>
                  {status?.lanEnabled ? '已允许' : '已禁止'}
                </Badge>
              </span>
            </div>
            <div className="kv-item">
              <span className="kv-label">局域网 IP</span>
              <span className="kv-value mono">{status?.lanIp ?? '未探测到'}</span>
            </div>
            <div className="kv-item">
              <span className="kv-label">隧道状态</span>
              <span className="kv-value">
                <Badge tone={tunnelPhaseTone(phase)}>{TUNNEL_PHASE_LABEL[phase] ?? phase}</Badge>
                {status?.tunnel.detail ? (
                  <span className="muted"> {status.tunnel.detail}</span>
                ) : null}
              </span>
            </div>
            <div className="kv-item">
              <span className="kv-label">远程总开关</span>
              <span className="kv-value">
                <Badge tone={status?.enabled ? 'success' : 'muted'}>
                  {status?.enabled ? '已开启' : '未开启'}
                </Badge>
              </span>
            </div>
          </div>
        </div>
      </Card>

      <Card title="访问控制" subtitle="总开关、局域网开关与密码保护">
        <div className="settings-card-body">
          <SettingRow
            label="远程访问总开关"
            badge={<Badge tone="warning">需重启服务生效</Badge>}
            description="开启后主服务绑定 0.0.0.0 并启用请求门卫；关闭时同时停止公网隧道。保存后需重启 MOSS 服务使绑定变更生效"
            control={
              <Switch
                label="远程访问总开关"
                checked={status?.enabled ?? config.remote.enabled}
                disabled={!status || busy !== null}
                onChange={(checked) => setConfirmRemote(checked)}
              />
            }
          />
          <SettingRow
            label="允许局域网访问"
            description="关闭后拒绝所有局域网来源请求（公网隧道不受影响）"
            control={
              <Switch
                label="允许局域网访问"
                checked={status?.lanEnabled ?? true}
                disabled={!status?.enabled || busy !== null}
                onChange={(checked) =>
                  void run(
                    'lan',
                    () => remote.setLan(checked),
                    checked ? '已允许局域网访问' : '已禁止局域网访问',
                  )
                }
              />
            }
          />
          <SettingRow
            label="局域网密码保护"
            description="开启后局域网访问需要输入 8 位数字密码"
            control={
              <Switch
                label="局域网密码保护"
                checked={status?.lanPasswordEnabled ?? true}
                disabled={!status?.enabled || busy !== null}
                onChange={(checked) =>
                  void run(
                    'lan-password',
                    () => remote.setLanPassword(checked ? 'enable' : 'disable'),
                    checked ? '已开启局域网密码保护' : '已关闭局域网密码保护',
                  )
                }
              />
            }
          />
          <SettingRow
            label="局域网密码"
            description="8 位数字访问密码；可刷新或自定义"
            control={
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  flexWrap: 'wrap',
                  justifyContent: 'flex-end',
                }}
              >
                <code className="mono" style={{ fontSize: 15, letterSpacing: 2 }}>
                  {passwords?.lan ?? '—'}
                </code>
                <Button
                  variant="ghost"
                  size="sm"
                  className="btn-icon"
                  icon={<Copy />}
                  aria-label="复制局域网密码"
                  disabled={!passwords?.lan}
                  onClick={() => void handleCopy(passwords?.lan ?? '', '局域网密码')}
                />
                <Button
                  variant="outline"
                  size="sm"
                  icon={<RefreshCw />}
                  disabled={busy !== null}
                  onClick={() =>
                    void run(
                      'lan-refresh',
                      () => remote.setLanPassword('refresh'),
                      '已刷新局域网密码',
                    )
                  }
                >
                  刷新
                </Button>
              </div>
            }
            wide
          />
          <SettingRow
            label="自定义局域网密码"
            description="输入新的 8 位数字密码后点击应用"
            control={
              <div style={{ display: 'flex', gap: 8, width: '100%' }}>
                <Input
                  aria-label="自定义局域网密码"
                  value={customLanPin}
                  inputMode="numeric"
                  maxLength={8}
                  placeholder="8 位数字"
                  onChange={(event) =>
                    setCustomLanPin(event.target.value.replace(/\D/g, '').slice(0, 8))
                  }
                />
                <Button
                  variant="primary"
                  size="sm"
                  disabled={customLanPin.length !== 8 || busy !== null}
                  onClick={() =>
                    void run(
                      'lan-custom',
                      async () => {
                        await remote.setLanPassword('custom', customLanPin);
                        setCustomLanPin('');
                      },
                      '已更新局域网密码',
                    )
                  }
                >
                  应用
                </Button>
              </div>
            }
            wide
          />
          <SettingRow
            label="局域网 IP 覆盖"
            description="自动探测不准确时可手动指定局域网访问使用的 IPv4 地址"
            control={
              <div style={{ display: 'flex', gap: 8, width: '100%' }}>
                <Select
                  aria-label="局域网 IP 候选"
                  value={status?.lanIpOverride ?? ''}
                  options={lanOptions}
                  disabled={!status || busy !== null}
                  onChange={(value) =>
                    void run('lan-ip', () => remote.setLanIp(value), '已更新局域网 IP')
                  }
                />
                <Input
                  aria-label="自定义局域网 IP"
                  value={lanIpInput}
                  placeholder="例如 192.168.1.10"
                  onChange={(event) => setLanIpInput(event.target.value)}
                />
                <Button
                  variant="outline"
                  size="sm"
                  disabled={busy !== null || lanIpInput.trim() === (status?.lanIpOverride ?? '')}
                  onClick={() =>
                    void run(
                      'lan-ip-custom',
                      () => remote.setLanIp(lanIpInput.trim()),
                      '已更新局域网 IP',
                    )
                  }
                >
                  应用
                </Button>
              </div>
            }
            wide
          />
        </div>
      </Card>

      <Card
        title={
          <>
            <Smartphone />
            公网隧道
          </>
        }
        subtitle="通过 cloudflared 临时公网访问 WebUI；开启前需确认免责声明"
      >
        <div className="settings-card-body">
          <SettingRow
            label="隧道状态"
            description="公网隧道由 cloudflared 提供，重启后会自动恢复上次开启状态"
            control={
              <Badge tone={tunnelPhaseTone(phase)}>{TUNNEL_PHASE_LABEL[phase] ?? phase}</Badge>
            }
          />
          <SettingRow
            label="免责声明"
            description="我了解公网隧道会将 WebUI 暴露到互联网，已开启密码保护并自行承担安全责任"
            control={
              <label className="checkbox-row">
                <input
                  type="checkbox"
                  checked={disclaimerAccepted}
                  onChange={(event) => setDisclaimerAccepted(event.target.checked)}
                />
                已阅读并同意
              </label>
            }
          />
          <SettingRow
            label="隧道操作"
            description="启动前需要先开启远程访问总开关"
            control={
              <div style={{ display: 'flex', gap: 8 }}>
                <Button
                  variant="primary"
                  size="sm"
                  loading={busy === 'tunnel-start' || tunnelBusy}
                  disabled={!status?.enabled || !disclaimerAccepted || busy !== null || tunnelBusy}
                  onClick={() =>
                    void run('tunnel-start', () => remote.startTunnel(true), '公网隧道已启动')
                  }
                >
                  启动隧道
                </Button>
                <Button
                  variant="danger"
                  size="sm"
                  loading={busy === 'tunnel-stop'}
                  disabled={phase === 'idle' || busy !== null}
                  onClick={() =>
                    void run('tunnel-stop', () => remote.stopTunnel(), '公网隧道已停止')
                  }
                >
                  停止隧道
                </Button>
              </div>
            }
          />
          <SettingRow
            label="公网密码"
            description="公网访问始终需要 8 位数字密码；自定义后隧道重启不会自动轮换"
            control={
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 6,
                  flexWrap: 'wrap',
                  justifyContent: 'flex-end',
                }}
              >
                <code className="mono" style={{ fontSize: 15, letterSpacing: 2 }}>
                  {passwords?.public ?? '—'}
                </code>
                <Button
                  variant="ghost"
                  size="sm"
                  className="btn-icon"
                  icon={<Copy />}
                  aria-label="复制公网密码"
                  disabled={!passwords?.public}
                  onClick={() => void handleCopy(passwords?.public ?? '', '公网密码')}
                />
                <Button
                  variant="outline"
                  size="sm"
                  icon={<RefreshCw />}
                  disabled={busy !== null}
                  onClick={() =>
                    void run(
                      'public-refresh',
                      () => remote.setTunnelPassword('refresh'),
                      '已刷新公网密码',
                    )
                  }
                >
                  刷新
                </Button>
              </div>
            }
            wide
          />
          <SettingRow
            label="自定义公网密码"
            description="输入新的 8 位数字密码后点击应用"
            control={
              <div style={{ display: 'flex', gap: 8, width: '100%' }}>
                <Input
                  aria-label="自定义公网密码"
                  value={customPublicPin}
                  inputMode="numeric"
                  maxLength={8}
                  placeholder="8 位数字"
                  onChange={(event) =>
                    setCustomPublicPin(event.target.value.replace(/\D/g, '').slice(0, 8))
                  }
                />
                <Button
                  variant="primary"
                  size="sm"
                  disabled={customPublicPin.length !== 8 || busy !== null}
                  onClick={() =>
                    void run(
                      'public-custom',
                      async () => {
                        await remote.setTunnelPassword('custom', customPublicPin);
                        setCustomPublicPin('');
                      },
                      '已更新公网密码',
                    )
                  }
                >
                  应用
                </Button>
              </div>
            }
            wide
          />
        </div>
      </Card>

      <div
        className="card"
        style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', gap: 8 }}
      >
        <KeyRound style={{ width: 15, height: 15, color: 'var(--primary)' }} />
        <span className="muted">
          提示：开启远程访问后，请在手机浏览器访问上方的局域网或公网地址，并输入对应 8 位密码。
        </span>
      </div>

      <ConfirmDialog
        open={confirmRemote !== null}
        title={confirmRemote ? '开启远程访问' : '关闭远程访问'}
        message={
          confirmRemote
            ? '开启后 MOSS 将监听 0.0.0.0 并启用请求门卫；保存后需要重启 MOSS 服务生效。确定开启吗？'
            : '关闭后服务将重新绑定回 127.0.0.1，并自动停止公网隧道；保存后需要重启 MOSS 服务生效。确定关闭吗？'
        }
        confirmText={confirmRemote ? '保存并开启' : '保存并关闭'}
        danger={!confirmRemote}
        loading={busy === 'remote-toggle'}
        onCancel={() => setConfirmRemote(null)}
        onConfirm={() => {
          const next = confirmRemote;
          setConfirmRemote(null);
          if (next === null) return;
          void run(
            'remote-toggle',
            async () => {
              await savePatch({ remote: { ...config.remote, enabled: next } });
              if (!next) await remote.stopTunnel().catch(() => undefined);
              await remote.refresh();
              setRestartRequired(true);
            },
            next ? '远程访问配置已保存，请重启服务生效' : '远程访问配置已保存，请重启服务生效',
          );
        }}
      />
    </div>
  );
}
