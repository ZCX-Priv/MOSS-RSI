// UI/ServerUI/src/components/settings/sections/McpSettingsSection.tsx
import { Plug, Server } from 'lucide-react';
import { useMemo } from 'react';

import { useSectionDraft } from '../../../hooks/useSectionDraft';
import { splitLines } from '../../../lib/format';
import type { AppConfig, ConfigPatch } from '../../../types/api';
import { Card } from '../../ui/Card';
import { Textarea } from '../../ui/Input';
import { NumberInput } from '../../ui/NumberInput';
import { Select } from '../../ui/Select';
import { SettingRow } from '../../ui/SettingRow';
import { Switch } from '../../ui/Switch';
import { SectionHeader } from '../SectionHeader';
import type { SettingsSectionProps } from '../types';

interface McpDraft {
  callTimeoutMs: number;
  allowSampling: boolean;
  serverEnabled: boolean;
  responseMode: 'sse' | 'json';
  exposeInternalTools: boolean;
  trackSummary: boolean;
  allowedToolsText: string;
}

function buildSource(config: AppConfig): McpDraft {
  const mcp = config.mcp;
  const server = config.mcpServer;
  return {
    callTimeoutMs: mcp?.callTimeoutMs ?? 120000,
    allowSampling: mcp?.allowSampling ?? true,
    serverEnabled: server?.enabled ?? false,
    responseMode: server?.responseMode ?? 'sse',
    exposeInternalTools: server?.exposeInternalTools ?? false,
    trackSummary: server?.trackSummary ?? true,
    allowedToolsText: (server?.allowedTools ?? []).join('\n'),
  };
}

export function McpSettingsSection({ config, savePatch, onDirtyChange }: SettingsSectionProps) {
  const source = useMemo(() => buildSource(config), [config]);

  const buildPatch = (draft: McpDraft): ConfigPatch => {
    if (!Number.isInteger(draft.callTimeoutMs) || draft.callTimeoutMs < 1) {
      throw new Error('MCP 调用超时必须是大于 0 的整数毫秒');
    }
    return {
      mcp: {
        callTimeoutMs: draft.callTimeoutMs,
        allowSampling: draft.allowSampling,
      },
      mcpServer: {
        enabled: draft.serverEnabled,
        responseMode: draft.responseMode,
        exposeInternalTools: draft.exposeInternalTools,
        trackSummary: draft.trackSummary,
        allowedTools: splitLines(draft.allowedToolsText),
      },
    };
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
        title="MCP"
        description="MCP 客户端调用参数与对外 MCP Server（/mcp 端点）暴露策略"
        dirty={dirty}
        saving={saving}
        onSave={() => void save()}
        onReset={reset}
      />

      <Card
        title={
          <>
            <Plug />
            MCP 客户端
          </>
        }
        subtitle="调用外部 MCP 服务器时的通用参数"
      >
        <div className="settings-card-body">
          <SettingRow
            label="单次调用超时（毫秒）"
            description="调用 MCP 工具的最长等待时间，默认 120000"
            control={
              <NumberInput
                aria-label="MCP 调用超时"
                value={draft.callTimeoutMs}
                min={1}
                step={1000}
                onChange={(value) =>
                  setDraft((prev) => ({ ...prev, callTimeoutMs: value ?? Number.NaN }))
                }
              />
            }
          />
          <SettingRow
            label="允许 sampling"
            description="允许 MCP 服务器借用本地 LLM 进行采样"
            control={
              <Switch
                label="允许 MCP sampling"
                checked={draft.allowSampling}
                onChange={(checked) => setDraft((prev) => ({ ...prev, allowSampling: checked }))}
              />
            }
          />
        </div>
      </Card>

      <Card
        title={
          <>
            <Server />
            对外 MCP Server
          </>
        }
        subtitle="通过 /mcp 端点让其他 Agent 驱动 MOSS"
      >
        <div className="settings-card-body">
          <SettingRow
            label="启用对外 MCP Server"
            description="开启后 /mcp 端点对外暴露 MOSS 能力"
            control={
              <Switch
                label="启用对外 MCP Server"
                checked={draft.serverEnabled}
                onChange={(checked) => setDraft((prev) => ({ ...prev, serverEnabled: checked }))}
              />
            }
          />
          <SettingRow
            label="响应体模式"
            description="sse 为 Streamable HTTP 默认行为；json 为兼容模式（长任务可能被空闲超时断开）"
            control={
              <Select
                aria-label="MCP 响应体模式"
                value={draft.responseMode}
                options={[
                  { value: 'sse', label: 'SSE（推荐）' },
                  { value: 'json', label: 'JSON（兼容）' },
                ]}
                onChange={(value) =>
                  setDraft((prev) => ({ ...prev, responseMode: value as McpDraft['responseMode'] }))
                }
              />
            }
          />
          <SettingRow
            label="暴露内部工具"
            description="额外暴露 MOSS 内部工具（read/glob/grep/terminal/memory 等）；确认类/破坏性工具始终不暴露"
            control={
              <Switch
                label="暴露内部工具"
                checked={draft.exposeInternalTools}
                onChange={(checked) =>
                  setDraft((prev) => ({ ...prev, exposeInternalTools: checked }))
                }
              />
            }
          />
          <SettingRow
            label="任务轨迹摘要"
            description="moss_task_status 额外调用摘要模型生成当前轨迹摘要"
            control={
              <Switch
                label="任务轨迹摘要"
                checked={draft.trackSummary}
                onChange={(checked) => setDraft((prev) => ({ ...prev, trackSummary: checked }))}
              />
            }
          />
          <SettingRow
            label="工具白名单"
            description="每行一个工具名；留空表示全部内置工具（仅在开启「暴露内部工具」时生效）"
            control={
              <Textarea
                aria-label="MCP 工具白名单"
                rows={4}
                value={draft.allowedToolsText}
                placeholder="每行一个工具名"
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, allowedToolsText: event.target.value }))
                }
              />
            }
            stacked
          />
        </div>
      </Card>
    </div>
  );
}
