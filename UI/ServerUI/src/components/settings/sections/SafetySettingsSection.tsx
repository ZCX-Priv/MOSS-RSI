// UI/ServerUI/src/components/settings/sections/SafetySettingsSection.tsx
import { FileWarning, ShieldAlert, ShieldCheck } from 'lucide-react';
import { useMemo } from 'react';

import { useSectionDraft } from '../../../hooks/useSectionDraft';
import { splitLines } from '../../../lib/format';
import type { AppConfig, ConfigPatch, SafetyConfig, SafetyReviewConfig } from '../../../types/api';
import { Card } from '../../ui/Card';
import { Input } from '../../ui/Input';
import { Textarea } from '../../ui/Input';
import { NumberInput } from '../../ui/NumberInput';
import { Select } from '../../ui/Select';
import { SettingRow } from '../../ui/SettingRow';
import { Switch } from '../../ui/Switch';
import { SectionHeader } from '../SectionHeader';
import type { SettingsSectionProps } from '../types';

interface SafetyDraft {
  defaultMode: 'ask' | 'auto' | 'skip';
  confirmTimeoutMinutes: number;
  blockDangerousCommands: boolean;
  cautionPolicy: 'ask' | 'deny';
  protectedPathsText: string;
  allowText: string;
  denyText: string;
  askText: string;
  review: SafetyReviewConfig;
}

const DEFAULT_REVIEW: SafetyReviewConfig = {
  enabled: true,
  model: '',
  reasoningEffort: 'off',
  sensitivity: 'medium',
  timeoutMs: 30000,
  onReviewFailure: 'ask',
  cacheTtlMs: 60000,
  maxIntentChars: 4000,
};

const DEFAULT_SAFETY: SafetyConfig = {
  defaultMode: 'ask',
  confirmTimeoutMinutes: 5,
  blockDangerousCommands: true,
  cautionPolicy: 'ask',
  rules: { allow: [], deny: [], ask: [] },
  protectedPaths: ['~/.ssh', '~/.gnupg', '~/.aws'],
  review: DEFAULT_REVIEW,
};

function buildSource(config: AppConfig): SafetyDraft {
  const safety = config.safety ?? DEFAULT_SAFETY;
  return {
    defaultMode: safety.defaultMode,
    confirmTimeoutMinutes: safety.confirmTimeoutMinutes,
    blockDangerousCommands: safety.blockDangerousCommands,
    cautionPolicy: safety.cautionPolicy,
    protectedPathsText: safety.protectedPaths.join('\n'),
    allowText: safety.rules.allow.join('\n'),
    denyText: safety.rules.deny.join('\n'),
    askText: safety.rules.ask.join('\n'),
    review: { ...DEFAULT_REVIEW, ...(safety.review ?? {}) },
  };
}

export function SafetySettingsSection({ config, savePatch, onDirtyChange }: SettingsSectionProps) {
  const source = useMemo(() => buildSource(config), [config]);

  const buildPatch = (draft: SafetyDraft): ConfigPatch => {
    if (
      !Number.isInteger(draft.confirmTimeoutMinutes) ||
      draft.confirmTimeoutMinutes < 0 ||
      draft.confirmTimeoutMinutes > 1440
    ) {
      throw new Error('确认超时必须是 0-1440 分钟的整数');
    }
    if (
      !Number.isInteger(draft.review.timeoutMs) ||
      draft.review.timeoutMs < 1000 ||
      draft.review.timeoutMs > 300000
    ) {
      throw new Error('审查超时必须在 1000-300000 毫秒之间');
    }
    if (
      !Number.isInteger(draft.review.cacheTtlMs) ||
      draft.review.cacheTtlMs < 0 ||
      draft.review.cacheTtlMs > 3600000
    ) {
      throw new Error('审查缓存 TTL 必须在 0-3600000 毫秒之间');
    }
    if (
      !Number.isInteger(draft.review.maxIntentChars) ||
      draft.review.maxIntentChars < 200 ||
      draft.review.maxIntentChars > 20000
    ) {
      throw new Error('审查意图最大字符数必须在 200-20000 之间');
    }
    return {
      safety: {
        defaultMode: draft.defaultMode,
        confirmTimeoutMinutes: draft.confirmTimeoutMinutes,
        blockDangerousCommands: draft.blockDangerousCommands,
        cautionPolicy: draft.cautionPolicy,
        protectedPaths: splitLines(draft.protectedPathsText),
        rules: {
          allow: splitLines(draft.allowText),
          deny: splitLines(draft.denyText),
          ask: splitLines(draft.askText),
        },
        review: { ...draft.review },
      },
    };
  };

  const { draft, setDraft, dirty, saving, save, reset } = useSectionDraft(
    source,
    buildPatch,
    savePatch,
    { onDirtyChange },
  );

  const updateReview = (patch: Partial<SafetyReviewConfig>): void => {
    setDraft((prev) => ({ ...prev, review: { ...prev.review, ...patch } }));
  };

  return (
    <div className="settings-section">
      <SectionHeader
        title="安全策略"
        description="工具调用权限模式、危险命令拦截、保护路径、规则列表与自动审查"
        dirty={dirty}
        saving={saving}
        onSave={() => void save()}
        onReset={reset}
      />

      <Card
        title={
          <>
            <ShieldCheck />
            权限决策
          </>
        }
        subtitle="统一权限决策的默认行为"
      >
        <div className="settings-card-body">
          <SettingRow
            label="默认权限模式"
            description="ask 每次询问；auto 自动放行低风险操作；skip 跳过确认（高风险）"
            control={
              <Select
                aria-label="默认权限模式"
                value={draft.defaultMode}
                options={[
                  { value: 'ask', label: 'ask（逐次确认）' },
                  { value: 'auto', label: 'auto（自动审查）' },
                  { value: 'skip', label: 'skip（跳过确认）' },
                ]}
                onChange={(value) =>
                  setDraft((prev) => ({
                    ...prev,
                    defaultMode: value as SafetyDraft['defaultMode'],
                  }))
                }
              />
            }
          />
          <SettingRow
            label="确认超时（分钟）"
            description="等待用户确认的最长时间，0 表示不超时（0-1440）"
            control={
              <NumberInput
                aria-label="确认超时"
                value={draft.confirmTimeoutMinutes}
                min={0}
                max={1440}
                onChange={(value) =>
                  setDraft((prev) => ({
                    ...prev,
                    confirmTimeoutMinutes: value === undefined ? Number.NaN : value,
                  }))
                }
              />
            }
          />
          <SettingRow
            label="拦截危险命令"
            description="拦截明显破坏性的终端命令（如格式化磁盘、删除系统目录）"
            control={
              <Switch
                label="拦截危险命令"
                checked={draft.blockDangerousCommands}
                onChange={(checked) =>
                  setDraft((prev) => ({ ...prev, blockDangerousCommands: checked }))
                }
              />
            }
          />
          <SettingRow
            label="谨慎操作策略"
            description="对需要谨慎处理的命令是询问用户还是直接拒绝"
            control={
              <Select
                aria-label="谨慎操作策略"
                value={draft.cautionPolicy}
                options={[
                  { value: 'ask', label: 'ask（询问）' },
                  { value: 'deny', label: 'deny（拒绝）' },
                ]}
                onChange={(value) =>
                  setDraft((prev) => ({
                    ...prev,
                    cautionPolicy: value as SafetyDraft['cautionPolicy'],
                  }))
                }
              />
            }
          />
        </div>
      </Card>

      <Card
        title={
          <>
            <FileWarning />
            保护路径与规则
          </>
        }
        subtitle="每行一条；支持 ~ 展开与通配符规则"
      >
        <div className="settings-card-body">
          <SettingRow
            label="受保护路径"
            description="这些路径下的读写/删除操作会触发额外确认或拒绝，每行一条"
            control={
              <Textarea
                aria-label="受保护路径"
                rows={4}
                value={draft.protectedPathsText}
                placeholder={'~/.ssh\n~/.gnupg\n~/.aws'}
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, protectedPathsText: event.target.value }))
                }
              />
            }
            stacked
          />
          <SettingRow
            label="始终允许规则"
            description="匹配的命令/操作直接放行，每行一条"
            control={
              <Textarea
                aria-label="始终允许规则"
                rows={3}
                value={draft.allowText}
                placeholder="每行一条规则"
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, allowText: event.target.value }))
                }
              />
            }
            stacked
          />
          <SettingRow
            label="始终拒绝规则"
            description="匹配的命令/操作直接拒绝，每行一条"
            control={
              <Textarea
                aria-label="始终拒绝规则"
                rows={3}
                value={draft.denyText}
                placeholder="每行一条规则"
                onChange={(event) =>
                  setDraft((prev) => ({ ...prev, denyText: event.target.value }))
                }
              />
            }
            stacked
          />
          <SettingRow
            label="始终询问规则"
            description="匹配的命令/操作总是询问用户，每行一条"
            control={
              <Textarea
                aria-label="始终询问规则"
                rows={3}
                value={draft.askText}
                placeholder="每行一条规则"
                onChange={(event) => setDraft((prev) => ({ ...prev, askText: event.target.value }))}
              />
            }
            stacked
          />
        </div>
      </Card>

      <Card
        title={
          <>
            <ShieldAlert />
            自动审查
          </>
        }
        subtitle="auto 模式下的第二模型安全审查"
      >
        <div className="settings-card-body">
          <SettingRow
            label="启用自动审查"
            description="在 auto 模式下使用审查模型评估工具调用风险"
            control={
              <Switch
                label="启用自动审查"
                checked={draft.review.enabled}
                onChange={(checked) => updateReview({ enabled: checked })}
              />
            }
          />
          <SettingRow
            label="审查模型"
            description="留空表示继承主模型"
            control={
              <Input
                aria-label="审查模型"
                value={draft.review.model}
                placeholder="模型 ID（留空继承主模型）"
                onChange={(event) => updateReview({ model: event.target.value })}
              />
            }
            wide
          />
          <SettingRow
            label="审查推理挡位"
            description="off/none 关闭思考，其余值透传给服务商"
            control={
              <Input
                aria-label="审查推理挡位"
                value={draft.review.reasoningEffort}
                placeholder="off"
                onChange={(event) => updateReview({ reasoningEffort: event.target.value })}
              />
            }
          />
          <SettingRow
            label="审查灵敏度"
            description="越高越倾向于拦截可疑操作"
            control={
              <Select
                aria-label="审查灵敏度"
                value={draft.review.sensitivity}
                options={[
                  { value: 'low', label: '低（low）' },
                  { value: 'medium', label: '中（medium）' },
                  { value: 'high', label: '高（high）' },
                ]}
                onChange={(value) =>
                  updateReview({ sensitivity: value as SafetyReviewConfig['sensitivity'] })
                }
              />
            }
          />
          <SettingRow
            label="审查超时（毫秒）"
            description="审查模型响应超时（1000-300000）"
            control={
              <NumberInput
                aria-label="审查超时"
                value={draft.review.timeoutMs}
                min={1000}
                max={300000}
                step={1000}
                onChange={(value) =>
                  updateReview({ timeoutMs: value === undefined ? Number.NaN : value })
                }
              />
            }
          />
          <SettingRow
            label="审查失败策略"
            description="审查模型超时或失败时的处理方式"
            control={
              <Select
                aria-label="审查失败策略"
                value={draft.review.onReviewFailure}
                options={[
                  { value: 'ask', label: 'ask（转人工询问）' },
                  { value: 'deny', label: 'deny（直接拒绝）' },
                ]}
                onChange={(value) =>
                  updateReview({ onReviewFailure: value as SafetyReviewConfig['onReviewFailure'] })
                }
              />
            }
          />
          <SettingRow
            label="审查缓存 TTL（毫秒）"
            description="相同调用审查结果缓存时长（0-3600000）"
            control={
              <NumberInput
                aria-label="审查缓存 TTL"
                value={draft.review.cacheTtlMs}
                min={0}
                max={3600000}
                step={1000}
                onChange={(value) =>
                  updateReview({ cacheTtlMs: value === undefined ? Number.NaN : value })
                }
              />
            }
          />
          <SettingRow
            label="最大意图字符数"
            description="送入审查模型的意图文本长度上限（200-20000）"
            control={
              <NumberInput
                aria-label="最大意图字符数"
                value={draft.review.maxIntentChars}
                min={200}
                max={20000}
                step={100}
                onChange={(value) =>
                  updateReview({ maxIntentChars: value === undefined ? Number.NaN : value })
                }
              />
            }
          />
        </div>
      </Card>
    </div>
  );
}
