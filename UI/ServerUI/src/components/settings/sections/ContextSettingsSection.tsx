// UI/ServerUI/src/components/settings/sections/ContextSettingsSection.tsx
import { FileImage, HeartPulse, Layers, ShieldCheck, Wrench } from 'lucide-react';
import { useMemo } from 'react';

import { useSectionDraft } from '../../../hooks/useSectionDraft';
import type { AppConfig, ConfigPatch, ContextConfig } from '../../../types/api';
import { Card } from '../../ui/Card';
import { Input } from '../../ui/Input';
import { NumberInput } from '../../ui/NumberInput';
import { Select } from '../../ui/Select';
import { SettingRow } from '../../ui/SettingRow';
import { Switch } from '../../ui/Switch';
import { SectionHeader } from '../SectionHeader';
import type { SettingsSectionProps } from '../types';

const DEFAULT_CONTEXT: ContextConfig = {
  compaction: {
    enabled: true,
    compactRatio: 0.8,
    tailKeepRatio: 0.16,
    summaryMaxTokens: 8192,
    summaryTimeoutMs: 120000,
    minFoldTokens: 400,
    summaryModel: 'inherit',
    maxShrinkRatio: 0.5,
    minCompactMessages: 4,
    cooldownMs: 60000,
    maxContextRatio: 0.75,
    emergencyRatio: 0.95,
    nudgeEnabled: true,
    toolResultMaxBytes: 204800,
  },
  healer: { enabled: true, toolNameFuzzy: true, schemaFix: true },
  telemetry: { enabled: true },
  imageOptimization: {
    enabled: true,
    maxEdgePx: 1568,
    quality: 82,
    format: 'auto',
    lossless: false,
  },
  pressureReminder: { enabled: true, ratio: 0.5, growthTokens: 8000 },
  toolResultSummary: { enabled: false, model: '', minChars: 400 },
  maxRequestBytes: 8388608,
};

function buildSource(config: AppConfig): ContextConfig {
  const ctx = config.context;
  if (!ctx) return DEFAULT_CONTEXT;
  return {
    compaction: { ...DEFAULT_CONTEXT.compaction, ...(ctx.compaction ?? {}) },
    healer: { ...DEFAULT_CONTEXT.healer, ...(ctx.healer ?? {}) },
    telemetry: { ...DEFAULT_CONTEXT.telemetry, ...(ctx.telemetry ?? {}) },
    imageOptimization: { ...DEFAULT_CONTEXT.imageOptimization, ...(ctx.imageOptimization ?? {}) },
    pressureReminder: { ...DEFAULT_CONTEXT.pressureReminder, ...(ctx.pressureReminder ?? {}) },
    toolResultSummary: { ...DEFAULT_CONTEXT.toolResultSummary, ...(ctx.toolResultSummary ?? {}) },
    maxRequestBytes: ctx.maxRequestBytes ?? DEFAULT_CONTEXT.maxRequestBytes,
  };
}

function assertRange(label: string, value: number | undefined, min: number, max: number): void {
  if (value === undefined || !Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label}必须在 ${min}-${max} 之间`);
  }
}

export function ContextSettingsSection({ config, savePatch, onDirtyChange }: SettingsSectionProps) {
  const source = useMemo(() => buildSource(config), [config]);

  const buildPatch = (draft: ContextConfig): ConfigPatch => {
    const c = draft.compaction;
    assertRange('压缩触发比例', c.compactRatio, 0.5, 0.95);
    assertRange('尾部保留比例', c.tailKeepRatio, 0.05, 0.5);
    assertRange('摘要最大 Token', c.summaryMaxTokens, 1, 1000000);
    assertRange('摘要超时', c.summaryTimeoutMs, 5000, 600000);
    assertRange('最小折叠 Token', c.minFoldTokens, 1, 1000000);
    assertRange('最大压缩比例', c.maxShrinkRatio, 0.1, 0.95);
    assertRange('最小压缩消息数', c.minCompactMessages, 2, 100);
    assertRange('压缩冷却时间', c.cooldownMs, 0, 3600000);
    assertRange('最大上下文比例', c.maxContextRatio, 0.3, 0.95);
    assertRange('紧急压缩比例', c.emergencyRatio, 0.5, 1);
    assertRange('工具结果最大字节', c.toolResultMaxBytes, 16384, 2097152);
    assertRange('图片最大边长', draft.imageOptimization.maxEdgePx, 256, 8192);
    assertRange('图片质量', draft.imageOptimization.quality, 1, 100);
    assertRange('压力提醒比例', draft.pressureReminder.ratio, 0.1, 0.95);
    assertRange('压力提醒增长 Token', draft.pressureReminder.growthTokens, 0, 10000000);
    assertRange('工具结果摘要最小字符', draft.toolResultSummary.minChars, 0, 100000);
    assertRange('请求体上限', draft.maxRequestBytes, 262144, 67108864);
    return { context: { ...draft } };
  };

  const { draft, setDraft, dirty, saving, save, reset } = useSectionDraft(
    source,
    buildPatch,
    savePatch,
    { onDirtyChange },
  );

  const updateCompaction = (patch: Partial<ContextConfig['compaction']>): void => {
    setDraft((prev) => ({ ...prev, compaction: { ...prev.compaction, ...patch } }));
  };
  const updateHealer = (patch: Partial<ContextConfig['healer']>): void => {
    setDraft((prev) => ({ ...prev, healer: { ...prev.healer, ...patch } }));
  };
  const updateImage = (patch: Partial<ContextConfig['imageOptimization']>): void => {
    setDraft((prev) => ({ ...prev, imageOptimization: { ...prev.imageOptimization, ...patch } }));
  };
  const updatePressure = (patch: Partial<ContextConfig['pressureReminder']>): void => {
    setDraft((prev) => ({ ...prev, pressureReminder: { ...prev.pressureReminder, ...patch } }));
  };
  const updateSummary = (patch: Partial<ContextConfig['toolResultSummary']>): void => {
    setDraft((prev) => ({ ...prev, toolResultSummary: { ...prev.toolResultSummary, ...patch } }));
  };

  return (
    <div className="settings-section">
      <SectionHeader
        title="上下文引擎"
        description="上下文压缩、自愈、遥测、图片优化、压力提醒与工具结果摘要"
        dirty={dirty}
        saving={saving}
        onSave={() => void save()}
        onReset={reset}
      />

      <Card
        title={
          <>
            <Layers />
            上下文压缩
          </>
        }
        subtitle="达到阈值时自动折叠历史消息并生成摘要"
      >
        <div className="settings-card-body">
          <SettingRow
            label="启用自动压缩"
            description="上下文接近上限时自动压缩历史消息"
            control={
              <Switch
                label="启用自动压缩"
                checked={draft.compaction.enabled}
                onChange={(checked) => updateCompaction({ enabled: checked })}
              />
            }
          />
          <SettingRow
            label="压缩触发比例"
            description="上下文占用达到该比例时触发压缩（0.5-0.95）"
            control={
              <NumberInput
                aria-label="压缩触发比例"
                value={draft.compaction.compactRatio}
                min={0.5}
                max={0.95}
                step={0.01}
                onChange={(value) => updateCompaction({ compactRatio: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="尾部保留比例"
            description="压缩时保留最近消息的比例（0.05-0.5）"
            control={
              <NumberInput
                aria-label="尾部保留比例"
                value={draft.compaction.tailKeepRatio}
                min={0.05}
                max={0.5}
                step={0.01}
                onChange={(value) => updateCompaction({ tailKeepRatio: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="摘要最大 Token"
            description="压缩摘要允许的最大输出 token"
            control={
              <NumberInput
                aria-label="摘要最大 Token"
                value={draft.compaction.summaryMaxTokens}
                min={1}
                onChange={(value) => updateCompaction({ summaryMaxTokens: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="摘要模型"
            description="inherit 表示继承主模型，也可填写模型 ID"
            control={
              <Input
                aria-label="摘要模型"
                value={draft.compaction.summaryModel}
                placeholder="inherit"
                onChange={(event) => updateCompaction({ summaryModel: event.target.value })}
              />
            }
          />
          <SettingRow
            label="摘要超时（毫秒）"
            description="生成摘要的超时时间（5000-600000）"
            control={
              <NumberInput
                aria-label="摘要超时"
                value={draft.compaction.summaryTimeoutMs ?? 120000}
                min={5000}
                max={600000}
                step={1000}
                onChange={(value) => updateCompaction({ summaryTimeoutMs: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="最小折叠 Token"
            description="待折叠内容少于该值时跳过压缩"
            control={
              <NumberInput
                aria-label="最小折叠 Token"
                value={draft.compaction.minFoldTokens}
                min={1}
                onChange={(value) => updateCompaction({ minFoldTokens: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="最大压缩比例"
            description="摘要相对原文的最大保留比例（0.1-0.95）"
            control={
              <NumberInput
                aria-label="最大压缩比例"
                value={draft.compaction.maxShrinkRatio}
                min={0.1}
                max={0.95}
                step={0.01}
                onChange={(value) => updateCompaction({ maxShrinkRatio: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="最小压缩消息数"
            description="待压缩区间少于该消息数时不触发（2-100）"
            control={
              <NumberInput
                aria-label="最小压缩消息数"
                value={draft.compaction.minCompactMessages}
                min={2}
                max={100}
                onChange={(value) => updateCompaction({ minCompactMessages: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="压缩冷却（毫秒）"
            description="两次压缩之间的最小间隔"
            control={
              <NumberInput
                aria-label="压缩冷却"
                value={draft.compaction.cooldownMs}
                min={0}
                step={1000}
                onChange={(value) => updateCompaction({ cooldownMs: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="最大上下文比例"
            description="超过该比例时触发主动压缩（0.3-0.95）"
            control={
              <NumberInput
                aria-label="最大上下文比例"
                value={draft.compaction.maxContextRatio}
                min={0.3}
                max={0.95}
                step={0.01}
                onChange={(value) => updateCompaction({ maxContextRatio: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="紧急压缩比例"
            description="接近上限时强制执行压缩（0.5-1）"
            control={
              <NumberInput
                aria-label="紧急压缩比例"
                value={draft.compaction.emergencyRatio}
                min={0.5}
                max={1}
                step={0.01}
                onChange={(value) => updateCompaction({ emergencyRatio: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="启用压缩提醒"
            description="上下文接近上限时向模型注入提醒"
            control={
              <Switch
                label="启用压缩提醒"
                checked={draft.compaction.nudgeEnabled}
                onChange={(checked) => updateCompaction({ nudgeEnabled: checked })}
              />
            }
          />
          <SettingRow
            label="工具结果最大字节"
            description="超过该值的工具结果会被折叠（16384-2097152）"
            control={
              <NumberInput
                aria-label="工具结果最大字节"
                value={draft.compaction.toolResultMaxBytes}
                min={16384}
                max={2097152}
                step={1024}
                onChange={(value) => updateCompaction({ toolResultMaxBytes: value ?? Number.NaN })}
              />
            }
          />
        </div>
      </Card>

      <Card
        title={
          <>
            <Wrench />
            自愈与遥测
          </>
        }
        subtitle="工具调用自愈与匿名遥测"
      >
        <div className="settings-card-body">
          <SettingRow
            label="启用自愈"
            description="工具调用失败时自动纠正工具名或参数结构"
            control={
              <Switch
                label="启用自愈"
                checked={draft.healer.enabled}
                onChange={(checked) => updateHealer({ enabled: checked })}
              />
            }
          />
          <SettingRow
            label="工具名模糊匹配"
            description="允许将相近工具名纠正为已注册工具"
            control={
              <Switch
                label="工具名模糊匹配"
                checked={draft.healer.toolNameFuzzy}
                onChange={(checked) => updateHealer({ toolNameFuzzy: checked })}
              />
            }
          />
          <SettingRow
            label="参数结构修复"
            description="自动修复不符合 schema 的工具参数"
            control={
              <Switch
                label="参数结构修复"
                checked={draft.healer.schemaFix}
                onChange={(checked) => updateHealer({ schemaFix: checked })}
              />
            }
          />
          <SettingRow
            label="启用遥测"
            description="允许记录上下文引擎的本地遥测指标"
            control={
              <Switch
                label="启用遥测"
                checked={draft.telemetry.enabled}
                onChange={(checked) =>
                  setDraft((prev) => ({ ...prev, telemetry: { enabled: checked } }))
                }
              />
            }
          />
        </div>
      </Card>

      <Card
        title={
          <>
            <FileImage />
            图片优化
          </>
        }
        subtitle="发送给模型的图片自动压缩参数"
      >
        <div className="settings-card-body">
          <SettingRow
            label="启用图片优化"
            description="发送前自动缩放与压缩图片"
            control={
              <Switch
                label="启用图片优化"
                checked={draft.imageOptimization.enabled}
                onChange={(checked) => updateImage({ enabled: checked })}
              />
            }
          />
          <SettingRow
            label="最大边长（像素）"
            description="图片最长边超过该值时等比缩放（256-8192）"
            control={
              <NumberInput
                aria-label="图片最大边长"
                value={draft.imageOptimization.maxEdgePx}
                min={256}
                max={8192}
                step={64}
                onChange={(value) => updateImage({ maxEdgePx: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="压缩质量"
            description="JPEG/WebP 有损压缩质量（1-100）"
            control={
              <NumberInput
                aria-label="图片压缩质量"
                value={draft.imageOptimization.quality}
                min={1}
                max={100}
                onChange={(value) => updateImage({ quality: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="输出格式"
            description="auto 自动选择；也可固定为 PNG / JPEG / WebP"
            control={
              <Select
                aria-label="图片输出格式"
                value={draft.imageOptimization.format}
                options={[
                  { value: 'auto', label: '自动（auto）' },
                  { value: 'png', label: 'PNG' },
                  { value: 'jpeg', label: 'JPEG' },
                  { value: 'webp', label: 'WebP' },
                ]}
                onChange={(value) =>
                  updateImage({ format: value as ContextConfig['imageOptimization']['format'] })
                }
              />
            }
          />
          <SettingRow
            label="无损压缩"
            description="启用后尽量保持原始像素质量（可能增大体积）"
            control={
              <Switch
                label="无损压缩"
                checked={draft.imageOptimization.lossless}
                onChange={(checked) => updateImage({ lossless: checked })}
              />
            }
          />
        </div>
      </Card>

      <Card
        title={
          <>
            <HeartPulse />
            压力提醒与工具结果摘要
          </>
        }
        subtitle="上下文压力提示与工具结果预摘要"
      >
        <div className="settings-card-body">
          <SettingRow
            label="启用压力提醒"
            description="上下文占用增长到阈值时注入提醒"
            control={
              <Switch
                label="启用压力提醒"
                checked={draft.pressureReminder.enabled}
                onChange={(checked) => updatePressure({ enabled: checked })}
              />
            }
          />
          <SettingRow
            label="提醒触发比例"
            description="上下文占用达到该比例时提醒（0.1-0.95）"
            control={
              <NumberInput
                aria-label="压力提醒比例"
                value={draft.pressureReminder.ratio}
                min={0.1}
                max={0.95}
                step={0.05}
                onChange={(value) => updatePressure({ ratio: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="提醒增长 Token"
            description="占用增长达到该值后再次提醒"
            control={
              <NumberInput
                aria-label="压力提醒增长 Token"
                value={draft.pressureReminder.growthTokens}
                min={0}
                step={500}
                onChange={(value) => updatePressure({ growthTokens: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="启用工具结果摘要"
            description="开启后工具结果先由摘要模型压缩，再写入会话"
            control={
              <Switch
                label="启用工具结果摘要"
                checked={draft.toolResultSummary.enabled}
                onChange={(checked) => updateSummary({ enabled: checked })}
              />
            }
          />
          <SettingRow
            label="摘要模型"
            description="留空表示继承主模型"
            control={
              <Input
                aria-label="工具结果摘要模型"
                value={draft.toolResultSummary.model}
                placeholder="模型 ID（留空继承主模型）"
                onChange={(event) => updateSummary({ model: event.target.value })}
              />
            }
            wide
          />
          <SettingRow
            label="最小摘要字符数"
            description="结果短于该值时不做摘要（0-100000）"
            control={
              <NumberInput
                aria-label="工具结果摘要最小字符数"
                value={draft.toolResultSummary.minChars}
                min={0}
                max={100000}
                step={100}
                onChange={(value) => updateSummary({ minChars: value ?? Number.NaN })}
              />
            }
          />
        </div>
      </Card>

      <Card
        title={
          <>
            <ShieldCheck />
            请求体上限
          </>
        }
        subtitle="单个 HTTP 请求体最大字节数"
      >
        <div className="settings-card-body">
          <SettingRow
            label="最大请求体字节数"
            description="超过该值的请求会被拒绝（262144-67108864，默认 8MB）"
            control={
              <NumberInput
                aria-label="最大请求体字节数"
                value={draft.maxRequestBytes}
                min={262144}
                max={67108864}
                step={1048576}
                onChange={(value) =>
                  setDraft((prev) => ({ ...prev, maxRequestBytes: value ?? Number.NaN }))
                }
              />
            }
          />
        </div>
      </Card>
    </div>
  );
}
