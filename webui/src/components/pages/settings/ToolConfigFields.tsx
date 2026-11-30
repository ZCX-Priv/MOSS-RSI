// webui/src/components/pages/settings/ToolConfigFields.tsx
// 通用工具参数渲染：按后端 configFields 声明渲染布尔/枚举/数字/文本，
// 供浏览器/电脑设置页的“更多参数”区复用（单字段即时保存）。

import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import type { ToolItem } from '@/types/api';

type ConfigField = NonNullable<ToolItem['configFields']>[number];

interface ToolConfigFieldsProps {
  toolName: string;
  fields: ConfigField[];
  values: Record<string, unknown>;
  exclude?: string[];
  save: (patch: Record<string, unknown>) => Promise<void>;
}

function humanizeFieldKey(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function ToolConfigFields({
  toolName,
  fields,
  values,
  exclude = [],
  save,
}: ToolConfigFieldsProps) {
  const { t } = useTranslation();
  const visible = fields.filter((field) => !exclude.includes(field.key));
  const [drafts, setDrafts] = useState<Record<string, string>>({});

  useEffect(() => {
    const next: Record<string, string> = {};
    for (const field of visible) {
      next[field.key] = String(values[field.key] ?? field.default ?? '');
    }
    setDrafts(next);
    // visible 由 fields/exclude 派生，父组件每次渲染都会产生新数组；只在字段集合变化时重置
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [toolName, fields.map((field) => field.key).join('|')]);

  if (visible.length === 0) return null;

  const commitNumber = (field: ConfigField, raw: string) => {
    const current = Number(values[field.key] ?? field.default ?? 0);
    const parsed = Math.round(Number(raw));
    if (!Number.isFinite(parsed)) {
      setDrafts((prev) => ({ ...prev, [field.key]: String(current) }));
      return;
    }
    const next = Math.min(field.max ?? Number.MAX_SAFE_INTEGER, Math.max(field.min ?? 0, parsed));
    setDrafts((prev) => ({ ...prev, [field.key]: String(next) }));
    if (next !== current) void save({ [field.key]: next }).catch(() => undefined);
  };

  return (
    <div className="flex flex-col divide-y divide-border">
      {visible.map((field) => {
        const label = field.label?.trim() || humanizeFieldKey(field.key);
        const value = values[field.key];
        return (
          <div key={field.key} className="flex items-center justify-between gap-4 py-2.5">
            <div className="flex min-w-0 flex-col gap-0.5">
              <Label className="text-sm font-normal text-foreground">
                {label}
                {field.unit ? (
                  <span className="ml-1 text-xs text-muted-foreground">({field.unit})</span>
                ) : null}
              </Label>
              {field.description ? (
                <span className="text-xs leading-relaxed text-muted-foreground">
                  {field.description}
                </span>
              ) : null}
              <span className="text-xs text-muted-foreground">
                {t('settings.tools.defaultValue', { value: String(field.default) })}
                {field.type === 'integer' && field.min !== undefined && field.max !== undefined
                  ? ` · ${t('settings.tools.rangeHint', { min: field.min, max: field.max })}`
                  : ''}
              </span>
            </div>
            <div className="shrink-0">
              {field.type === 'boolean' ? (
                <Switch
                  checked={Boolean(value)}
                  onCheckedChange={(checked) =>
                    void save({ [field.key]: checked }).catch(() => undefined)
                  }
                />
              ) : field.type === 'enum' ? (
                <Select
                  value={String(value ?? '')}
                  onValueChange={(next) =>
                    void save({ [field.key]: next }).catch(() => undefined)
                  }
                >
                  <SelectTrigger className="h-8 w-40 text-left">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {(field.options ?? []).map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : field.type === 'integer' ? (
                <Input
                  type="number"
                  className="h-8 w-28 text-right"
                  min={field.min}
                  max={field.max}
                  step={field.step}
                  value={drafts[field.key] ?? String(value ?? '')}
                  onChange={(event) =>
                    setDrafts((prev) => ({ ...prev, [field.key]: event.target.value }))
                  }
                  onBlur={() => commitNumber(field, drafts[field.key] ?? '')}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                  }}
                />
              ) : (
                <Input
                  type="text"
                  className="h-8 w-44"
                  value={drafts[field.key] ?? String(value ?? '')}
                  onChange={(event) =>
                    setDrafts((prev) => ({ ...prev, [field.key]: event.target.value }))
                  }
                  onBlur={() => {
                    const next = (drafts[field.key] ?? '').trim();
                    if (next !== String(value ?? '')) {
                      void save({ [field.key]: next }).catch(() => undefined);
                    }
                  }}
                  onKeyDown={(event) => {
                    if (event.key === 'Enter') event.currentTarget.blur();
                  }}
                />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
