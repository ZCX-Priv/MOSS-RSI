// UI/WebUI/src/components/pages/WorkspaceDetailPage.tsx
// 工作台安装页：展示 Skill / MCP 清单、MCP 凭证、安装状态与逐项结果。

import { CheckCircle2, Download, Eye, EyeOff, Info, Loader2, Play, XCircle } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router-dom';
import { toast } from 'sonner';

import { api } from '../../api/http';
import { useMcp } from '../../hooks/useMcp';
import { useSkills } from '../../hooks/useSkills';
import { useWorkspaces } from '../../hooks/useWorkspaces';
import { cn } from '../../lib/utils';
import { useStore } from '../../store';
import type {
  McpMarketEnvField,
  WorkspaceDetail,
  WorkspaceInstallResultItem,
  WorkspaceMcpItem,
} from '../../types/api';
import {
  DetailHeaderCard,
  DetailLoading,
  DetailPageShell,
  DetailSectionCard,
} from '../shared/PluginDetailLayout';
import { PluginIcon } from '../shared/PluginIcon';
import { WorkspaceIcon } from '../shared/WorkspaceIcon';
import { Badge } from '../ui/Badge';
import { Button } from '../ui/Button';
import { Input } from '../ui/Input';
import { Label } from '../ui/Label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/Select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '../ui/Tabs';

/** 初始凭证值：只填市场/清单声明的默认值 */
function buildDefaults(mcps: WorkspaceMcpItem[]): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const mcp of mcps) {
    const values: Record<string, string> = {};
    for (const field of mcp.credentials) {
      if (field.fixedValue !== undefined) continue;
      if (typeof field.default === 'string' && field.default !== '')
        values[field.name] = field.default;
    }
    out[mcp.name] = values;
  }
  return out;
}

function isEditable(field: McpMarketEnvField): boolean {
  return field.fixedValue === undefined;
}

function isSecretField(field: McpMarketEnvField): boolean {
  return field.secret || /KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL/i.test(field.name);
}

/** 后端逐项结果的稳定短码 → i18n key */
const RESULT_MESSAGE_KEYS: Record<string, string> = {
  installed: 'plugins.workspaceResultInstalled',
  'already-installed': 'plugins.workspaceResultAlready',
  copied: 'plugins.workspaceResultCopied',
};

export function WorkspaceDetailPage() {
  const { t } = useTranslation();
  const { id = '' } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const currentWorkspaceId = useStore((s) => s.currentWorkspaceId);
  const setCurrentWorkspace = useStore((s) => s.setCurrentWorkspace);
  const { reload: reloadWorkspaces } = useWorkspaces();
  const { reload: reloadSkills } = useSkills();
  const { reload: reloadMcp } = useMcp();

  const [detail, setDetail] = useState<WorkspaceDetail | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [installing, setInstalling] = useState(false);
  const [installError, setInstallError] = useState<string | null>(null);
  const [results, setResults] = useState<WorkspaceInstallResultItem[] | null>(null);
  const [envValues, setEnvValues] = useState<Record<string, Record<string, string>>>({});
  const [visibleSecrets, setVisibleSecrets] = useState<Set<string>>(new Set());
  const [showOptional, setShowOptional] = useState<Record<string, boolean>>({});

  const load = useCallback(async (): Promise<void> => {
    if (!id) return;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await api.getWorkspace(id);
      setDetail(data);
      setEnvValues(buildDefaults(data.mcps));
      setResults(null);
      setInstallError(null);
    } catch (err) {
      setDetail(null);
      setLoadError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    void load();
  }, [load]);

  const missing = useMemo(() => {
    if (!detail) return [] as string[];
    const out: string[] = [];
    for (const mcp of detail.mcps) {
      for (const field of mcp.credentials) {
        if (!isEditable(field) || !field.required) continue;
        if (!(envValues[mcp.name]?.[field.name] ?? '').trim()) {
          out.push(`${mcp.name}.${field.name}`);
        }
      }
    }
    return out;
  }, [detail, envValues]);

  const updateValue = (mcpName: string, fieldName: string, value: string): void => {
    setEnvValues((prev) => ({
      ...prev,
      [mcpName]: { ...(prev[mcpName] ?? {}), [fieldName]: value },
    }));
  };

  const toggleSecret = (key: string): void => {
    setVisibleSecrets((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const useWorkspace = (): void => {
    if (!detail) return;
    setCurrentWorkspace(detail.workspace.id);
    toast.success(t('taskInput.workspaceSwitched', { name: detail.workspace.name }));
    navigate('/task');
  };

  const install = async (): Promise<void> => {
    if (!detail || installing || missing.length > 0) return;
    setInstalling(true);
    setInstallError(null);
    setResults(null);
    try {
      const res = await api.installWorkspace(detail.workspace.id, envValues);
      setResults(res.results);
      if (res.installed) {
        toast.success(t('plugins.workspaceInstallSuccess', { name: detail.workspace.name }));
        await Promise.allSettled([reloadWorkspaces(), reloadSkills(), reloadMcp()]);
        await load();
        // load() 会重置结果列表；安装成功后重新展示逐项结果
        setResults(res.results);
      } else {
        toast.error(t('plugins.workspaceInstallFailed'));
      }
    } catch (err) {
      setInstallError(err instanceof Error ? err.message : String(err));
    } finally {
      setInstalling(false);
    }
  };

  const renderCredentialField = (mcp: WorkspaceMcpItem, field: McpMarketEnvField) => {
    const value = envValues[mcp.name]?.[field.name] ?? '';
    const requiredMissing = field.required && !value.trim();
    const key = `${mcp.name}:${field.name}`;
    const choices =
      field.choices && field.choices.length > 0
        ? field.choices
        : field.format === 'boolean'
          ? ['true', 'false']
          : undefined;
    return (
      <div key={key} className="flex flex-col gap-1.5">
        <Label className="flex min-w-0 items-center gap-1 text-xs">
          {field.required && <span className="text-destructive">*</span>}
          <span className="truncate font-mono">{field.name}</span>
          {field.label && field.label !== field.name && (
            <span className="truncate font-normal text-muted-foreground">{field.label}</span>
          )}
          {field.description && (
            <span title={field.description} className="inline-flex shrink-0">
              <Info className="size-3.5 text-muted-foreground" aria-label={field.description} />
            </span>
          )}
        </Label>
        {choices ? (
          <Select
            value={value || undefined}
            onValueChange={(next) => updateValue(mcp.name, field.name, next)}
          >
            <SelectTrigger className={cn(requiredMissing && 'border-destructive')}>
              <SelectValue placeholder={t('plugins.mcpInstallSelectPlaceholder')} />
            </SelectTrigger>
            <SelectContent>
              {choices.map((choice) => (
                <SelectItem key={choice} value={choice}>
                  {choice}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : isSecretField(field) ? (
          <div className="relative">
            <Input
              type={visibleSecrets.has(key) ? 'text' : 'password'}
              value={value}
              placeholder={field.placeholder || field.name}
              className={cn('pr-9 font-mono text-xs', requiredMissing && 'border-destructive')}
              onChange={(event) => updateValue(mcp.name, field.name, event.target.value)}
            />
            <button
              type="button"
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
              title={
                visibleSecrets.has(key)
                  ? t('plugins.mcpInstallHideSecret')
                  : t('plugins.mcpInstallShowSecret')
              }
              aria-label={
                visibleSecrets.has(key)
                  ? t('plugins.mcpInstallHideSecret')
                  : t('plugins.mcpInstallShowSecret')
              }
              onClick={() => toggleSecret(key)}
            >
              {visibleSecrets.has(key) ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </button>
          </div>
        ) : (
          <Input
            type={field.format === 'number' ? 'number' : 'text'}
            value={value}
            placeholder={field.placeholder || field.default || field.name}
            className={cn('font-mono text-xs', requiredMissing && 'border-destructive')}
            onChange={(event) => updateValue(mcp.name, field.name, event.target.value)}
          />
        )}
        {field.description && (
          <p className="text-[11px] leading-snug text-muted-foreground">{field.description}</p>
        )}
        {requiredMissing && (
          <p className="text-[11px] text-destructive">{t('plugins.mcpInstallFieldRequired')}</p>
        )}
      </div>
    );
  };

  const renderMcp = (mcp: WorkspaceMcpItem) => {
    const editable = mcp.credentials.filter(isEditable);
    const required = editable.filter((field) => field.required);
    const optional = editable.filter((field) => !field.required);
    return (
      <div key={mcp.name} className="flex flex-col gap-3 rounded-lg border border-border p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-0.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <h4 className="truncate text-sm font-medium text-foreground">{mcp.title}</h4>
              <Badge variant="outline" className="font-normal">
                {mcp.source === 'local'
                  ? t('plugins.workspaceSourceLocal')
                  : t('plugins.workspaceSourceMarket')}
              </Badge>
              {mcp.installed && (
                <Badge variant="secondary" className="font-normal">
                  {t('plugins.workspaceInstalled')}
                </Badge>
              )}
            </div>
            <p className="text-xs text-muted-foreground">{mcp.description || mcp.name}</p>
          </div>
          <span className="font-mono text-[11px] text-muted-foreground/70">{mcp.name}</span>
        </div>

        {mcp.credentialsError ? (
          <p className="text-[11px] text-destructive">
            {t('plugins.workspaceCredentialsUnavailable')}：{mcp.credentialsError}
          </p>
        ) : editable.length === 0 ? null : (
          <div className="flex flex-col gap-3">
            {required.length > 0 && (
              <div className="grid gap-3 sm:grid-cols-2">
                {required.map((field) => renderCredentialField(mcp, field))}
              </div>
            )}
            {optional.length > 0 && (
              <div className="rounded-lg border border-border px-3 py-2">
                <button
                  type="button"
                  className="flex w-full items-center justify-between text-xs text-muted-foreground hover:text-foreground"
                  onClick={() =>
                    setShowOptional((prev) => ({ ...prev, [mcp.name]: !prev[mcp.name] }))
                  }
                >
                  <span>{t('plugins.workspaceOptional', { count: optional.length })}</span>
                  <span>{showOptional[mcp.name] ? '−' : '+'}</span>
                </button>
                {showOptional[mcp.name] && (
                  <div className="mt-3 grid gap-3 sm:grid-cols-2">
                    {optional.map((field) => renderCredentialField(mcp, field))}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>
    );
  };

  if (loading) return <DetailLoading />;

  if (loadError || !detail) {
    return (
      <DetailPageShell
        title={t('plugins.workspaceDetailTitle')}
        backTo="/plugins?tab=workspace"
        backLabel={t('plugins.workspaceDetailBack')}
      >
        <div className="flex flex-col items-center gap-3 py-16 text-sm text-muted-foreground">
          <span>{t('plugins.workspaceLoadFailed')}</span>
          {loadError && <span className="max-w-lg break-all text-xs">{loadError}</span>}
          <div className="flex gap-2">
            <Button variant="outline" size="sm" onClick={() => void load()}>
              {t('plugins.workspaceRetry')}
            </Button>
            <Button variant="ghost" size="sm" onClick={() => navigate('/plugins?tab=workspace')}>
              {t('plugins.workspaceDetailBack')}
            </Button>
          </div>
        </div>
      </DetailPageShell>
    );
  }

  const current = detail.workspace.id === currentWorkspaceId;
  const installed = detail.workspace.installed;
  const canInstall = !installing && missing.length === 0;

  return (
    <DetailPageShell
      title={t('plugins.workspaceDetailTitle')}
      backTo="/plugins?tab=workspace"
      backLabel={t('plugins.workspaceDetailBack')}
    >
      <DetailHeaderCard
        icon={
          <WorkspaceIcon
            id={detail.workspace.id}
            emoji={detail.workspace.iconEmoji}
            version={detail.workspace.iconVersion}
            className="size-10"
          />
        }
        title={detail.workspace.name}
        badges={
          <>
            <Badge variant="outline" className="font-normal">
              {t('plugins.workspaceTab')}
            </Badge>
            <Badge variant={installed ? 'secondary' : 'outline'} className="font-normal">
              {installed ? t('plugins.workspaceInstalled') : t('plugins.detailNotInstalled')}
            </Badge>
            {current && (
              <Badge variant="secondary" className="font-normal">
                {t('plugins.workspaceCurrent')}
              </Badge>
            )}
          </>
        }
        description={detail.workspace.description}
        meta={
          <p className="text-[11px] text-muted-foreground/70">
            {t('plugins.workspaceCount', {
              skills: detail.workspace.skillCount,
              mcps: detail.workspace.mcpCount,
            })}
          </p>
        }
        actions={
          installed ? (
            <>
              <Button
                variant="outline"
                size="sm"
                className="h-8 gap-1"
                disabled={!canInstall}
                onClick={() => void install()}
              >
                {installing ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <Download className="size-3.5" />
                )}
                {t('plugins.workspaceReinstall')}
              </Button>
              {current ? (
                <Button size="sm" className="h-8" disabled>
                  {t('plugins.workspaceCurrent')}
                </Button>
              ) : (
                <Button size="sm" className="h-8 gap-1" onClick={useWorkspace}>
                  <Play className="size-3.5" />
                  {t('plugins.workspaceUse')}
                </Button>
              )}
            </>
          ) : (
            <Button
              size="sm"
              className="h-8 gap-1"
              disabled={!canInstall}
              onClick={() => void install()}
            >
              {installing ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Download className="size-3.5" />
              )}
              {installing ? t('plugins.marketInstalling') : t('plugins.workspaceInstall')}
            </Button>
          )
        }
      />

      <DetailSectionCard>
        <Tabs defaultValue="skills" className="gap-3">
          <TabsList>
            <TabsTrigger value="skills">
              {t('plugins.workspaceSkills')} ({detail.skills.length})
            </TabsTrigger>
            <TabsTrigger value="mcps">
              {t('plugins.workspaceMcps')} ({detail.mcps.length})
            </TabsTrigger>
          </TabsList>

          <TabsContent value="skills" className="flex flex-col gap-2">
            {detail.skills.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                {t('plugins.workspaceNoSkills')}
              </p>
            ) : (
              detail.skills.map((skill) => (
                <div
                  key={skill.name}
                  className="flex items-start gap-3 rounded-md border border-border px-3 py-2"
                >
                  <PluginIcon
                    src={skill.iconUrl}
                    fallback={
                      <span className="text-sm font-medium text-muted-foreground">
                        {skill.title.slice(0, 1)}
                      </span>
                    }
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <h3 className="truncate text-sm font-medium text-foreground">
                        {skill.title}
                      </h3>
                      <Badge variant="outline" className="font-normal">
                        {skill.source === 'local'
                          ? t('plugins.workspaceSourceLocal')
                          : t('plugins.workspaceSourceMarket')}
                      </Badge>
                      {skill.installed && (
                        <Badge variant="secondary" className="font-normal">
                          {t('plugins.workspaceInstalled')}
                        </Badge>
                      )}
                    </div>
                    <p className="text-xs text-muted-foreground">
                      {skill.description || skill.name}
                    </p>
                  </div>
                  <span className="shrink-0 font-mono text-[11px] text-muted-foreground/70">
                    {skill.name}
                  </span>
                </div>
              ))
            )}
          </TabsContent>

          <TabsContent value="mcps" className="flex flex-col gap-2">
            {detail.mcps.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">
                {t('plugins.workspaceNoMcps')}
              </p>
            ) : (
              detail.mcps.map(renderMcp)
            )}
          </TabsContent>
        </Tabs>
      </DetailSectionCard>

      {results && results.length > 0 && (
        <DetailSectionCard className="gap-2">
          <h2 className="text-sm font-medium text-foreground">
            {t('plugins.workspaceInstallResult')}
          </h2>
          <div className="flex flex-col gap-1.5">
            {results.map((item) => {
              const messageKey = item.message ? RESULT_MESSAGE_KEYS[item.message] : undefined;
              return (
                <div key={`${item.kind}:${item.name}`} className="flex items-start gap-2 text-xs">
                  {item.ok ? (
                    <CheckCircle2 className="mt-0.5 size-3.5 shrink-0 text-success" />
                  ) : (
                    <XCircle className="mt-0.5 size-3.5 shrink-0 text-destructive" />
                  )}
                  <span className="shrink-0 font-mono">{item.name}</span>
                  <span className="min-w-0 flex-1 break-all text-muted-foreground">
                    {messageKey
                      ? t(messageKey)
                      : (item.message ??
                        (item.ok
                          ? t('plugins.workspaceInstalled')
                          : t('plugins.workspaceInstallFailed')))}
                  </span>
                </div>
              );
            })}
          </div>
        </DetailSectionCard>
      )}

      {missing.length > 0 && (
        <div className="rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {t('plugins.workspaceMissingCredentials')}：{missing.join(', ')}
        </div>
      )}
      {installError && (
        <div className="break-all rounded-md border border-destructive/40 bg-destructive/5 px-3 py-2 text-xs text-destructive">
          {installError}
        </div>
      )}
    </DetailPageShell>
  );
}
