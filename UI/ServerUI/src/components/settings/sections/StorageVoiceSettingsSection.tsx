// UI/ServerUI/src/components/settings/sections/StorageVoiceSettingsSection.tsx
import { Database, FileClock, Mic } from 'lucide-react';
import { useMemo } from 'react';

import { useSectionDraft } from '../../../hooks/useSectionDraft';
import type {
  AppConfig,
  ConfigPatch,
  FileHistoryConfig,
  FilesysConfig,
  TerminalWatchConfig,
  VoiceConfig,
} from '../../../types/api';
import { Card } from '../../ui/Card';
import { Input } from '../../ui/Input';
import { NumberInput } from '../../ui/NumberInput';
import { Select } from '../../ui/Select';
import { SettingRow } from '../../ui/SettingRow';
import { Switch } from '../../ui/Switch';
import { SectionHeader } from '../SectionHeader';
import type { SettingsSectionProps } from '../types';

interface StorageVoiceDraft {
  fileHistory: FileHistoryConfig;
  filesys: {
    cacheMaxBytes: number;
    cacheMaxEntries: number;
    cacheMaxFileBytes: number;
    terminalWatch: TerminalWatchConfig;
  };
  voice: VoiceConfig;
}

const DEFAULT_FILE_HISTORY: FileHistoryConfig = {
  enabled: true,
  maxBackupsPerFile: 20,
  transcriptEnabled: true,
  backupRetentionDays: 30,
};

const DEFAULT_TERMINAL_WATCH: TerminalWatchConfig = {
  enabled: true,
  maxFiles: 4000,
  timeoutMs: 3000,
  totalTimeoutMs: 600,
};

const DEFAULT_VOICE: VoiceConfig = {
  enabled: false,
  localModel: '',
  language: 'auto',
};

function buildSource(config: AppConfig): StorageVoiceDraft {
  const fileHistory = config.fileHistory ?? DEFAULT_FILE_HISTORY;
  const filesys = config.filesys;
  const voice = config.voice ?? DEFAULT_VOICE;
  return {
    fileHistory: { ...DEFAULT_FILE_HISTORY, ...fileHistory },
    filesys: {
      cacheMaxBytes: filesys?.cacheMaxBytes ?? 64 * 1024 * 1024,
      cacheMaxEntries: filesys?.cacheMaxEntries ?? 2048,
      cacheMaxFileBytes: filesys?.cacheMaxFileBytes ?? 4 * 1024 * 1024,
      terminalWatch: { ...DEFAULT_TERMINAL_WATCH, ...(filesys?.terminalWatch ?? {}) },
    },
    voice: { ...DEFAULT_VOICE, ...voice },
  };
}

function assertRange(label: string, value: number, min: number, max: number): void {
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new Error(`${label}必须在 ${min}-${max} 之间`);
  }
}

export function StorageVoiceSettingsSection({
  config,
  savePatch,
  onDirtyChange,
}: SettingsSectionProps) {
  const source = useMemo(() => buildSource(config), [config]);

  const buildPatch = (draft: StorageVoiceDraft): ConfigPatch => {
    assertRange('单文件最大备份数', draft.fileHistory.maxBackupsPerFile, 1, 100);
    assertRange('备份保留天数', draft.fileHistory.backupRetentionDays, 0, 365);
    assertRange(
      '文件缓存上限（字节）',
      draft.filesys.cacheMaxBytes,
      1024 * 1024,
      1024 * 1024 * 1024,
    );
    assertRange('缓存条目上限', draft.filesys.cacheMaxEntries, 1, 1000000);
    assertRange(
      '单文件缓存上限（字节）',
      draft.filesys.cacheMaxFileBytes,
      1024 * 1024,
      1024 * 1024 * 1024,
    );
    assertRange('终端快照最大文件数', draft.filesys.terminalWatch.maxFiles, 1, 1000000);
    assertRange('终端快照超时（毫秒）', draft.filesys.terminalWatch.timeoutMs, 100, 60000);
    assertRange('终端快照总超时（毫秒）', draft.filesys.terminalWatch.totalTimeoutMs, 100, 60000);
    return {
      fileHistory: { ...draft.fileHistory },
      filesys: {
        cacheMaxBytes: draft.filesys.cacheMaxBytes,
        cacheMaxEntries: draft.filesys.cacheMaxEntries,
        cacheMaxFileBytes: draft.filesys.cacheMaxFileBytes,
        terminalWatch: { ...draft.filesys.terminalWatch },
      },
      voice: { ...draft.voice },
    };
  };

  const { draft, setDraft, dirty, saving, save, reset } = useSectionDraft(
    source,
    buildPatch,
    savePatch,
    { onDirtyChange },
  );

  const updateHistory = (patch: Partial<FileHistoryConfig>): void => {
    setDraft((prev) => ({ ...prev, fileHistory: { ...prev.fileHistory, ...patch } }));
  };
  const updateFilesys = (patch: Partial<StorageVoiceDraft['filesys']>): void => {
    setDraft((prev) => ({ ...prev, filesys: { ...prev.filesys, ...patch } }));
  };
  const updateTerminalWatch = (patch: Partial<TerminalWatchConfig>): void => {
    setDraft((prev) => ({
      ...prev,
      filesys: { ...prev.filesys, terminalWatch: { ...prev.filesys.terminalWatch, ...patch } },
    }));
  };
  const updateVoice = (patch: Partial<VoiceConfig>): void => {
    setDraft((prev) => ({ ...prev, voice: { ...prev.voice, ...patch } }));
  };

  return (
    <div className="settings-section">
      <SectionHeader
        title="存储与语音"
        description="文件历史备份、文件系统缓存/终端快照检测与本地语音输入"
        dirty={dirty}
        saving={saving}
        onSave={() => void save()}
        onReset={reset}
      />

      <Card
        title={
          <>
            <FileClock />
            文件历史
          </>
        }
        subtitle="工具修改文件前的快照备份与撤销/恢复"
      >
        <div className="settings-card-body">
          <SettingRow
            label="启用文件历史"
            description="记录文件修改前快照，支持撤销与恢复"
            control={
              <Switch
                label="启用文件历史"
                checked={draft.fileHistory.enabled}
                onChange={(checked) => updateHistory({ enabled: checked })}
              />
            }
          />
          <SettingRow
            label="单文件最大备份数"
            description="同一文件保留的历史快照数量（1-100）"
            control={
              <NumberInput
                aria-label="单文件最大备份数"
                value={draft.fileHistory.maxBackupsPerFile}
                min={1}
                max={100}
                onChange={(value) => updateHistory({ maxBackupsPerFile: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="记录转录"
            description="在文件历史中保存修改转录信息"
            control={
              <Switch
                label="记录转录"
                checked={draft.fileHistory.transcriptEnabled}
                onChange={(checked) => updateHistory({ transcriptEnabled: checked })}
              />
            }
          />
          <SettingRow
            label="备份保留天数"
            description="超过天数的历史快照自动清理，0 表示不自动清理（0-365）"
            control={
              <NumberInput
                aria-label="备份保留天数"
                value={draft.fileHistory.backupRetentionDays}
                min={0}
                max={365}
                onChange={(value) => updateHistory({ backupRetentionDays: value ?? Number.NaN })}
              />
            }
          />
        </div>
      </Card>

      <Card
        title={
          <>
            <Database />
            文件系统与终端快照
          </>
        }
        subtitle="虚拟文件系统读缓存与终端命令快照检测"
      >
        <div className="settings-card-body">
          <SettingRow
            label="读缓存总上限（字节）"
            description="虚拟文件系统内存缓存上限，默认 64MB"
            control={
              <NumberInput
                aria-label="文件缓存总上限"
                value={draft.filesys.cacheMaxBytes}
                min={1024 * 1024}
                max={1024 * 1024 * 1024}
                step={1024 * 1024}
                onChange={(value) => updateFilesys({ cacheMaxBytes: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="缓存条目上限"
            description="内存缓存最多保留的文件条目数"
            control={
              <NumberInput
                aria-label="缓存条目上限"
                value={draft.filesys.cacheMaxEntries}
                min={1}
                max={1000000}
                onChange={(value) => updateFilesys({ cacheMaxEntries: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="单文件缓存上限（字节）"
            description="超过该大小的文件不进入内存缓存，默认 4MB"
            control={
              <NumberInput
                aria-label="单文件缓存上限"
                value={draft.filesys.cacheMaxFileBytes}
                min={1024 * 1024}
                max={1024 * 1024 * 1024}
                step={1024 * 1024}
                onChange={(value) => updateFilesys({ cacheMaxFileBytes: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="启用终端快照检测"
            description="终端命令可能修改文件时触发文件快照检测"
            control={
              <Switch
                label="启用终端快照检测"
                checked={draft.filesys.terminalWatch.enabled}
                onChange={(checked) => updateTerminalWatch({ enabled: checked })}
              />
            }
          />
          <SettingRow
            label="快照检测最大文件数"
            description="单次检测扫描的文件上限"
            control={
              <NumberInput
                aria-label="快照检测最大文件数"
                value={draft.filesys.terminalWatch.maxFiles}
                min={1}
                max={1000000}
                onChange={(value) => updateTerminalWatch({ maxFiles: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="单次检测超时（毫秒）"
            description="单个目录扫描的超时时间（100-60000）"
            control={
              <NumberInput
                aria-label="单次检测超时"
                value={draft.filesys.terminalWatch.timeoutMs}
                min={100}
                max={60000}
                step={100}
                onChange={(value) => updateTerminalWatch({ timeoutMs: value ?? Number.NaN })}
              />
            }
          />
          <SettingRow
            label="检测总超时（毫秒）"
            description="整次快照检测的总超时时间（100-60000）"
            control={
              <NumberInput
                aria-label="检测总超时"
                value={draft.filesys.terminalWatch.totalTimeoutMs}
                min={100}
                max={60000}
                step={100}
                onChange={(value) => updateTerminalWatch({ totalTimeoutMs: value ?? Number.NaN })}
              />
            }
          />
        </div>
      </Card>

      <Card
        title={
          <>
            <Mic />
            语音输入
          </>
        }
        subtitle="本地 sherpa-onnx 语音识别"
      >
        <div className="settings-card-body">
          <SettingRow
            label="启用语音输入"
            description="开启后 WebUI 输入框显示麦克风按钮"
            control={
              <Switch
                label="启用语音输入"
                checked={draft.voice.enabled}
                onChange={(checked) => updateVoice({ enabled: checked })}
              />
            }
          />
          <SettingRow
            label="识别语言"
            description="语音识别语言提示，auto 自动检测"
            control={
              <Select
                aria-label="语音识别语言"
                value={draft.voice.language}
                options={[
                  { value: 'auto', label: '自动检测（auto）' },
                  { value: 'zh', label: '中文（zh）' },
                  { value: 'en', label: 'English（en）' },
                ]}
                onChange={(value) => updateVoice({ language: value })}
              />
            }
          />
          <SettingRow
            label="本地模型 ID"
            description="留空使用推荐默认模型"
            control={
              <Input
                aria-label="本地语音模型 ID"
                value={draft.voice.localModel}
                placeholder="留空使用推荐默认模型"
                onChange={(event) => updateVoice({ localModel: event.target.value })}
              />
            }
            wide
          />
        </div>
      </Card>
    </div>
  );
}
