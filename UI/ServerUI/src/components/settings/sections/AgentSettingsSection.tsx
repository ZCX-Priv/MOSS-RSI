// UI/ServerUI/src/components/settings/sections/AgentSettingsSection.tsx
import { Bot, Cpu, Gauge, Layers } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { api } from '../../../api/client';
import { useSectionDraft } from '../../../hooks/useSectionDraft';
import type {
  AgentConfig,
  AppConfig,
  CacheWarmupConfig,
  ConfigPatch,
  PtcConfig,
} from '../../../types/api';
import { Badge } from '../../ui/Badge';
import { Card } from '../../ui/Card';
import { Input } from '../../ui/Input';
import { NumberInput } from '../../ui/NumberInput';
import { Select } from '../../ui/Select';
import { SettingRow } from '../../ui/SettingRow';
import { Switch } from '../../ui/Switch';
import { SectionHeader } from '../SectionHeader';
import type { SettingsSectionProps } from '../types';

const DEFAULT_CACHE_WARMUP: CacheWarmupConfig = {
  enabled: true,
  timeoutMs: 8000,
  warmedTtlMs: 1800000,
  settleMs: 300,
};

const DEFAULT_PTC: PtcConfig = {
  enabled: true,
  uiEnabled: true,
  allowCdn: true,
  timeoutMs: 120000,
  maxCodeChars: 20000,
  maxParallelSubCalls: 10,
  fullAccess: false,
  maxNestedDepth: 2,
  maxConcurrentPrograms: 4,
};

function buildSource(config: AppConfig): AgentConfig {
  const agent = config.agent;
  return {
    defaultModel: agent.defaultModel,
    maxTokens: agent.maxTokens,
    maxTurns: agent.maxTurns,
    maxParallelTools: agent.maxParallelTools ?? 4,
    maxConcurrentRuns: agent.maxConcurrentRuns ?? 4,
    maxConcurrentSubagents: agent.maxConcurrentSubagents ?? 4,
    maxSubagentDepth: agent.maxSubagentDepth ?? 2,
    llmStreamIdleTimeoutMs: agent.llmStreamIdleTimeoutMs ?? 900000,
    workingDirectory: agent.workingDirectory,
    cacheWarmup: { ...DEFAULT_CACHE_WARMUP, ...(agent.cacheWarmup ?? {}) },
    ptc: { ...DEFAULT_PTC, ...(agent.ptc ?? {}) },
  };
}

function assertRange(label: string, value: number | undefined, min: number, max: number): void {
  if (value === undefined || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label}必须在 ${min}-${max} 之间`);
  }
}

export function AgentSettingsSection({ config, savePatch, onDirtyChange }: SettingsSectionProps) {
  const source = useMemo(() => buildSource(config), [config]);
  const [modelOptions, setModelOptions] = useState<Array<{ value: string; label: string }>>([]);

  useEffect(() => {
    let alive = true;
    api
      .getProviders()
      .then((result) => {
        if (!alive) return;
        const options = result.providers.flatMap((provider) =>
          provider.models.map((model) => ({
            value: model.id,
            label: `${provider.name} / ${model.name || model.model}`,
          })),
        );
        setModelOptions(options);
      })
      .catch(() => {
        if (alive) setModelOptions([]);
      });
    return () => {
      alive = false;
    };
  }, []);

  const buildPatch = (draft: AgentConfig): ConfigPatch => {
    if (!Number.isFinite(draft.maxTokens) || draft.maxTokens < 1) {
      throw new Error('maxTokens 必须是大于 0 的整数');
    }
    if (!Number.isInteger(draft.maxTurns) || draft.maxTurns < 0) {
      throw new Error('最大轮数必须是大于等于 0 的整数（0 表示不限）');
    }
    assertRange('最大并行工具数', draft.maxParallelTools, 1, 8);
    assertRange('最大并发运行数', draft.maxConcurrentRuns, 1, 16);
    assertRange('最大并发子代理数', draft.maxConcurrentSubagents, 0, 32);
    assertRange('子代理最大嵌套层级', draft.maxSubagentDepth, 0, 32);
    assertRange('SSE 流空闲超时', draft.llmStreamIdleTimeoutMs, 30000, 3600000);
    assertRange('缓存预热超时', draft.cacheWarmup.timeoutMs, 500, 60000);
    assertRange('缓存预热保留时长', draft.cacheWarmup.warmedTtlMs, 10000, 86400000);
    assertRange('缓存预热额外等待', draft.cacheWarmup.settleMs, 0, 10000);
    assertRange('PTC 超时', draft.ptc.timeoutMs, 1000, 600000);
    assertRange('PTC 最大代码字符数', draft.ptc.maxCodeChars, 1000, 200000);
    assertRange('PTC 最大并行子调用', draft.ptc.maxParallelSubCalls, 1, 32);
    assertRange('PTC 最大嵌套层数', draft.ptc.maxNestedDepth, 0, 32);
    assertRange('PTC 最大并发程序数', draft.ptc.maxConcurrentPrograms, 0, 32);
    return { agent: { ...draft } };
  };

  const { draft, setDraft, dirty, saving, save, reset } = useSectionDraft(
    source,
    buildPatch,
    savePatch,
    { onDirtyChange },
  );

  const modelSelectOptions = [
    { value: '', label: '未设置（留空）' },
    ...modelOptions,
    ...(draft.defaultModel && !modelOptions.some((item) => item.value === draft.defaultModel)
      ? [{ value: draft.defaultModel, label: `${draft.defaultModel}（当前）` }]
      : []),
  ];

  const updateAgent = (patch: Partial<AgentConfig>): void => {
    setDraft((prev) => ({ ...prev, ...patch }));
  };
  const updateCache = (patch: Partial<CacheWarmupConfig>): void => {
    setDraft((prev) => ({ ...prev, cacheWarmup: { ...prev.cacheWarmup, ...patch } }));
  };
  const updatePtc = (patch: Partial<PtcConfig>): void => {
    setDraft((prev) => ({ ...prev, ptc: { ...prev.ptc, ...patch } }));
  };

  return (
    <div className="settings-section">
      <SectionHeader
        title="智能体与 PTC"
        description="Agent 运行限额、并发与子代理、缓存预热以及 run_code（PTC）能力配置"
        dirty={dirty}
        saving={saving}
        onSave={() => void save()}
        onReset={reset}
      />

      <Card
        title={
          <>
            <Bot />
            基础运行
          </>
        }
        subtitle="模型、Token、轮数与流超时"
      >
        <div className="settings-card-body">
          <SettingRow
            label="默认模型"
            description="主代理默认使用的模型；留空表示使用系统默认模型"
            control={
              modelOptions.length > 0 ? (
                <Select
                  aria-label="默认模型"
                  value={draft.defaultModel}
                  options={modelSelectOptions}
                  onChange={(value) => updateAgent({ defaultModel: value })}
                />
              ) : (
                <Input
                  aria-label="默认模型"
                  value={draft.defaultModel}
                  placeholder="模型 ID（留空表示默认）"
                  onChange={(event) => updateAgent({ defaultModel: event.target.value })}
                />
              )
            }
            wide
          />
          <SettingRow
            label="最大输出 Token"
            description="单次模型响应允许的最大输出 token 数"
            control={
              <NumberInput
                aria-label="最大输出 Token"
                value={draft.maxTokens}
                min={1}
                onChange={(value) =>
                  updateAgent({ maxTokens: value === undefined ? Number.NaN : value })
                }
              />
            }
          />
          <SettingRow
            label="最大轮数"
            description="单次运行的最大工具调用轮数；0 表示不限制"
            control={
              <NumberInput
                aria-label="最大轮数"
                value={draft.maxTurns}
                min={0}
                onChange={(value) =>
                  updateAgent({ maxTurns: value === undefined ? Number.NaN : value })
                }
              />
            }
          />
          <SettingRow
            label="SSE 流空闲超时（毫秒）"
            description="推理模型长思考/长任务可适当放宽（30000-3600000）"
            control={
              <NumberInput
                aria-label="SSE 流空闲超时"
                value={draft.llmStreamIdleTimeoutMs}
                min={30000}
                max={3600000}
                step={1000}
                onChange={(value) => updateAgent({ llmStreamIdleTimeoutMs: value })}
              />
            }
          />
          <SettingRow
            label="默认工作目录"
            description="未指定工作目录时 Agent 工具使用的默认路径"
            control={
              <Input
                aria-label="默认工作目录"
                value={draft.workingDirectory}
                placeholder="留空表示使用进程当前目录"
                onChange={(event) => updateAgent({ workingDirectory: event.target.value })}
              />
            }
            wide
          />
        </div>
      </Card>

      <Card
        title={
          <>
            <Cpu />
            并发与子代理
          </>
        }
        subtitle="工具并行、运行并发与子代理层级"
      >
        <div className="settings-card-body">
          <SettingRow
            label="同轮并行工具数"
            description="同一轮只读工具的最大并行数（1-8；1 表示完全串行）"
            control={
              <NumberInput
                aria-label="同轮并行工具数"
                value={draft.maxParallelTools}
                min={1}
                max={8}
                onChange={(value) => updateAgent({ maxParallelTools: value })}
              />
            }
          />
          <SettingRow
            label="最大并发运行数"
            description="同时运行的 Agent run 上限（1-16）"
            control={
              <NumberInput
                aria-label="最大并发运行数"
                value={draft.maxConcurrentRuns}
                min={1}
                max={16}
                onChange={(value) => updateAgent({ maxConcurrentRuns: value })}
              />
            }
          />
          <SettingRow
            label="最大并发子代理数"
            description="同一轮并发执行 subagent 工具调用的上限（0-32；0 表示不限制）"
            control={
              <NumberInput
                aria-label="最大并发子代理数"
                value={draft.maxConcurrentSubagents}
                min={0}
                max={32}
                onChange={(value) => updateAgent({ maxConcurrentSubagents: value })}
              />
            }
          />
          <SettingRow
            label="子代理最大嵌套层级"
            description="0 不限制；1 只能派发一层；2 主→子→孙"
            control={
              <NumberInput
                aria-label="子代理最大嵌套层级"
                value={draft.maxSubagentDepth}
                min={0}
                max={32}
                onChange={(value) => updateAgent({ maxSubagentDepth: value })}
              />
            }
          />
        </div>
      </Card>

      <Card
        title={
          <>
            <Gauge />
            缓存预热
          </>
        }
        subtitle="同前缀首请求缓存预热屏障"
      >
        <div className="settings-card-body">
          <SettingRow
            label="启用缓存预热"
            description="并行同模板请求只让首个先发，其余等待缓存写入"
            control={
              <Switch
                label="启用缓存预热"
                checked={draft.cacheWarmup.enabled}
                onChange={(checked) => updateCache({ enabled: checked })}
              />
            }
          />
          <SettingRow
            label="预热超时（毫秒）"
            description="等待首个同前缀请求完成预热的超时（500-60000）"
            control={
              <NumberInput
                aria-label="预热超时"
                value={draft.cacheWarmup.timeoutMs}
                min={500}
                max={60000}
                step={100}
                onChange={(value) => updateCache({ timeoutMs: value })}
              />
            }
          />
          <SettingRow
            label="预热结果保留（毫秒）"
            description="预热成功的 key 保留时长（10000-86400000）"
            control={
              <NumberInput
                aria-label="预热结果保留时长"
                value={draft.cacheWarmup.warmedTtlMs}
                min={10000}
                max={86400000}
                step={1000}
                onChange={(value) => updateCache({ warmedTtlMs: value })}
              />
            }
          />
          <SettingRow
            label="首块后额外等待（毫秒）"
            description="首个流式块到达后额外等待时间（0-10000）"
            control={
              <NumberInput
                aria-label="首块后额外等待"
                value={draft.cacheWarmup.settleMs}
                min={0}
                max={10000}
                step={50}
                onChange={(value) => updateCache({ settleMs: value })}
              />
            }
          />
        </div>
      </Card>

      <Card
        title={
          <>
            <Layers />
            PTC 工具调用程序
          </>
        }
        subtitle="run_code 与 Intelligent UI 能力及限额"
      >
        <div className="settings-card-body">
          <SettingRow
            label="启用 PTC"
            description="允许模型通过 run_code 编写程序编排工具调用"
            control={
              <Switch
                label="启用 PTC"
                checked={draft.ptc.enabled}
                onChange={(checked) => updatePtc({ enabled: checked })}
              />
            }
          />
          <SettingRow
            label="启用 Intelligent UI"
            description="允许程序使用 ui.* 组件与内嵌页面构建交互界面"
            control={
              <Switch
                label="启用 Intelligent UI"
                checked={draft.ptc.uiEnabled}
                onChange={(checked) => updatePtc({ uiEnabled: checked })}
              />
            }
          />
          <SettingRow
            label="允许外部 CDN 资源"
            description="允许内嵌页面 / 智能界面引用外部 CDN 资源"
            control={
              <Switch
                label="允许外部 CDN 资源"
                checked={draft.ptc.allowCdn}
                onChange={(checked) => updatePtc({ allowCdn: checked })}
              />
            }
          />
          <SettingRow
            label="超级 PTC（完全体能力）"
            badge={<Badge tone="warning">高风险</Badge>}
            description="放开 import / fetch / 真实 env / Bun 等完全体能力，请谨慎开启"
            control={
              <Switch
                label="超级 PTC"
                checked={draft.ptc.fullAccess}
                onChange={(checked) => updatePtc({ fullAccess: checked })}
              />
            }
          />
          <SettingRow
            label="执行超时（毫秒）"
            description="单次 run_code 执行超时（1000-600000）"
            control={
              <NumberInput
                aria-label="PTC 执行超时"
                value={draft.ptc.timeoutMs}
                min={1000}
                max={600000}
                step={1000}
                onChange={(value) => updatePtc({ timeoutMs: value })}
              />
            }
          />
          <SettingRow
            label="最大代码字符数"
            description="run_code 提交代码的最大字符数（1000-200000）"
            control={
              <NumberInput
                aria-label="PTC 最大代码字符数"
                value={draft.ptc.maxCodeChars}
                min={1000}
                max={200000}
                step={1000}
                onChange={(value) => updatePtc({ maxCodeChars: value })}
              />
            }
          />
          <SettingRow
            label="最大并行子调用"
            description="单次程序内并行工具调用上限（1-32）"
            control={
              <NumberInput
                aria-label="PTC 最大并行子调用"
                value={draft.ptc.maxParallelSubCalls}
                min={1}
                max={32}
                onChange={(value) => updatePtc({ maxParallelSubCalls: value })}
              />
            }
          />
          <SettingRow
            label="最大嵌套层数"
            description="run_code 嵌套层数上限（0 表示不限制）"
            control={
              <NumberInput
                aria-label="PTC 最大嵌套层数"
                value={draft.ptc.maxNestedDepth}
                min={0}
                max={32}
                onChange={(value) => updatePtc({ maxNestedDepth: value })}
              />
            }
          />
          <SettingRow
            label="最大并发程序数"
            description="同时运行的 run_code 子进程上限（0 表示不限制）"
            control={
              <NumberInput
                aria-label="PTC 最大并发程序数"
                value={draft.ptc.maxConcurrentPrograms}
                min={0}
                max={32}
                onChange={(value) => updatePtc({ maxConcurrentPrograms: value })}
              />
            }
          />
        </div>
      </Card>
    </div>
  );
}
