// UI/ServerUI/src/components/settings/sections/ToolsSettingsSection.tsx
import { ChevronDown, ChevronRight, RefreshCw, Search, Wrench } from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';

import { api } from '../../../api/client';
import type { ToolConfigField, ToolItem } from '../../../types/api';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Card } from '../../ui/Card';
import { EmptyState } from '../../ui/EmptyState';
import { Input } from '../../ui/Input';
import { NumberInput } from '../../ui/NumberInput';
import { Select } from '../../ui/Select';
import { Switch } from '../../ui/Switch';
import { useToast } from '../../ui/Toast';
import type { SettingsSectionProps } from '../types';

function asBoolean(value: unknown): boolean {
  return value === true;
}

function asString(value: unknown): string {
  return typeof value === 'string'
    ? value
    : value === undefined || value === null
      ? ''
      : String(value);
}

function asNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function ToolsSettingsSection({ serviceReady }: SettingsSectionProps) {
  const toast = useToast();
  const [tools, setTools] = useState<ToolItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [expandedName, setExpandedName] = useState<string | null>(null);
  const [draftValues, setDraftValues] = useState<Record<string, unknown>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);

  const loadTools = useCallback(async (): Promise<void> => {
    setLoading(true);
    try {
      const result = await api.getTools();
      setTools(result.tools);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载工具列表失败');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!serviceReady) return;
    void loadTools();
  }, [loadTools, serviceReady]);

  const filteredTools = useMemo(() => {
    const keyword = query.trim().toLowerCase();
    if (!keyword) return tools;
    return tools.filter(
      (tool) =>
        tool.name.toLowerCase().includes(keyword) ||
        tool.description.toLowerCase().includes(keyword),
    );
  }, [query, tools]);

  const toggleExpanded = (tool: ToolItem): void => {
    if (expandedName === tool.name) {
      setExpandedName(null);
      setDraftValues({});
      return;
    }
    setExpandedName(tool.name);
    setDraftValues({ ...tool.configValues });
  };

  const patchTool = async (
    name: string,
    patch: Record<string, unknown>,
    key: string,
    okMessage: string,
  ): Promise<void> => {
    if (savingKey) return;
    setSavingKey(key);
    try {
      await api.updateTool(name, { config: patch });
      toast.success(okMessage);
      await loadTools();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '更新工具配置失败');
    } finally {
      setSavingKey(null);
    }
  };

  const renderFieldControl = (field: ToolConfigField): ReactNode => {
    const value = draftValues[field.key] ?? field.default;
    const label = field.label ?? field.key;
    const update = (next: unknown): void =>
      setDraftValues((prev) => ({ ...prev, [field.key]: next }));
    if (field.type === 'boolean') {
      return <Switch label={label} checked={asBoolean(value)} onChange={update} />;
    }
    if (field.type === 'enum') {
      const options = (field.options ?? []).map((option) => ({
        value: option.value,
        label: option.label || option.value,
      }));
      return (
        <Select aria-label={label} value={asString(value)} options={options} onChange={update} />
      );
    }
    if (field.type === 'integer') {
      return (
        <NumberInput
          aria-label={label}
          value={asNumber(value)}
          min={field.min}
          max={field.max}
          step={field.step ?? 1}
          onChange={update}
        />
      );
    }
    return (
      <Input
        aria-label={label}
        value={asString(value)}
        onChange={(event) => update(event.target.value)}
      />
    );
  };

  const saveExpandedTool = async (tool: ToolItem): Promise<void> => {
    const patch: Record<string, unknown> = {};
    for (const field of tool.configFields) {
      const value = draftValues[field.key] ?? field.default;
      if (field.type === 'integer') {
        const numeric = asNumber(value);
        if (numeric === undefined || !Number.isInteger(numeric)) {
          toast.error(`字段「${field.label ?? field.key}」必须是整数`);
          return;
        }
        if (field.min !== undefined && numeric < field.min) {
          toast.error(`字段「${field.label ?? field.key}」不能小于 ${field.min}`);
          return;
        }
        if (field.max !== undefined && numeric > field.max) {
          toast.error(`字段「${field.label ?? field.key}」不能大于 ${field.max}`);
          return;
        }
        patch[field.key] = numeric;
      } else if (field.type === 'boolean') {
        patch[field.key] = asBoolean(value);
      } else {
        patch[field.key] = asString(value);
      }
    }
    if (typeof draftValues.requireConfirmation === 'boolean') {
      patch.requireConfirmation = draftValues.requireConfirmation;
    }
    if (Object.keys(patch).length === 0) {
      toast.info('该工具没有可保存的配置项');
      return;
    }
    await patchTool(tool.name, patch, `${tool.name}:save`, `已保存工具 ${tool.name} 配置`);
  };

  if (!serviceReady) {
    return (
      <div className="settings-section">
        <div className="offline-banner">
          <Wrench />
          <span>MOSS 服务未运行，启动服务后才能管理工具。</span>
        </div>
      </div>
    );
  }

  return (
    <div className="settings-section">
      <div className="settings-section-header">
        <div>
          <h2 className="settings-section-title">工具</h2>
          <p className="settings-section-desc">
            内置与自定义工具的启停、确认策略与工具级参数（修改后热生效）
          </p>
        </div>
        <Button
          variant="outline"
          size="sm"
          icon={<RefreshCw />}
          loading={loading}
          onClick={() => void loadTools()}
        >
          刷新工具
        </Button>
      </div>

      {error && <div className="error-banner">{error}</div>}

      <Card
        title={
          <>
            <Wrench />
            工具列表
          </>
        }
        subtitle={`共 ${tools.length} 个工具`}
        actions={
          <div className="search-box" style={{ width: 220 }}>
            <Search />
            <input
              value={query}
              placeholder="搜索工具名称 / 描述"
              aria-label="搜索工具"
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
        }
        flush
      >
        {loading && tools.length === 0 ? (
          <EmptyState icon={<Wrench />} title="正在加载工具列表…" />
        ) : filteredTools.length === 0 ? (
          <EmptyState icon={<Wrench />} title={query ? '没有匹配的工具' : '暂无可用工具'} />
        ) : (
          <div className="tool-list">
            {filteredTools.map((tool) => {
              const expanded = expandedName === tool.name;
              const hasRequireConfirmation =
                typeof tool.configValues.requireConfirmation === 'boolean';
              const configurable = tool.configFields.length > 0 || hasRequireConfirmation;
              return (
                <div key={tool.name} className="tool-item">
                  <div className="tool-row">
                    <div className="tool-main">
                      <div className="tool-name-row">
                        <span className="tool-name">{tool.name}</span>
                        {tool.source && tool.source !== 'builtin' && (
                          <Badge tone="info">{tool.source}</Badge>
                        )}
                        {tool.annotations?.destructiveHint === true && (
                          <Badge tone="warning">破坏性操作</Badge>
                        )}
                      </div>
                      <span className="tool-desc" title={tool.description}>
                        {tool.description || '—'}
                      </span>
                    </div>
                    <div className="tool-actions">
                      {hasRequireConfirmation && (
                        <label className="checkbox-row" title="执行前要求确认">
                          <input
                            type="checkbox"
                            checked={asBoolean(tool.configValues.requireConfirmation)}
                            disabled={savingKey !== null}
                            onChange={(event) =>
                              void patchTool(
                                tool.name,
                                { requireConfirmation: event.target.checked },
                                `${tool.name}:confirm`,
                                event.target.checked
                                  ? `已开启 ${tool.name} 执行确认`
                                  : `已关闭 ${tool.name} 执行确认`,
                              )
                            }
                          />
                          执行确认
                        </label>
                      )}
                      <Switch
                        label={`${tool.name} 启用开关`}
                        checked={tool.enabled}
                        disabled={savingKey !== null}
                        onChange={(checked) =>
                          void patchTool(
                            tool.name,
                            { enabled: checked },
                            `${tool.name}:enabled`,
                            checked ? `已启用工具 ${tool.name}` : `已禁用工具 ${tool.name}`,
                          )
                        }
                      />
                      <Button
                        variant="ghost"
                        size="sm"
                        className="btn-icon"
                        icon={expanded ? <ChevronDown /> : <ChevronRight />}
                        aria-label={expanded ? '收起工具配置' : '展开工具配置'}
                        disabled={!configurable}
                        onClick={() => toggleExpanded(tool)}
                      />
                    </div>
                  </div>
                  {expanded && configurable && (
                    <div className="tool-config">
                      {tool.configFields.length > 0 ? (
                        <div className="field-grid" style={{ padding: 0, borderBottom: 'none' }}>
                          {tool.configFields.map((field) => (
                            <div key={field.key} className="field">
                              <label className="field-label">
                                {field.label ?? field.key}
                                {field.unit ? `（${field.unit}）` : ''}
                              </label>
                              {renderFieldControl(field)}
                              {field.description && (
                                <span className="field-hint">{field.description}</span>
                              )}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <span className="muted">该工具仅支持启用/确认开关</span>
                      )}
                      <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8 }}>
                        <Button
                          variant="secondary"
                          size="sm"
                          onClick={() => {
                            setExpandedName(null);
                            setDraftValues({});
                          }}
                        >
                          取消
                        </Button>
                        <Button
                          variant="primary"
                          size="sm"
                          loading={savingKey === `${tool.name}:save`}
                          onClick={() => void saveExpandedTool(tool)}
                        >
                          保存工具配置
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
}
