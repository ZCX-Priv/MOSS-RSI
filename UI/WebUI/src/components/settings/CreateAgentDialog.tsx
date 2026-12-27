// UI/WebUI/src/components/settings/CreateAgentDialog.tsx
// 创建/编辑 Agent 对话话框：头像/名称/描述/系统提示词/模型。
// 创建走 useAgents().createAgent；编辑走 updateAgent（传入 agent 时为编辑模式）。

import { Loader2, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { api } from '../../api/http';
import { agentAvatarSeed, generateAgentAvatarSeed } from '../../lib/agent-avatars';
import type { AgentDetail } from '../../types/api';
import { HumationAvatar } from '../subagent/HumationAvatar';
import { Button } from '../ui/Button';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../ui/Dialog';
import { Input } from '../ui/Input';
import { Label } from '../ui/Label';
import { Textarea } from '../ui/Textarea';

interface CreateAgentDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 传入时为编辑模式 */
  editing?: AgentDetail | null;
  onSaved: () => void;
}

export function CreateAgentDialog({
  open,
  onOpenChange,
  editing,
  onSaved,
}: CreateAgentDialogProps) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [systemPrompt, setSystemPrompt] = useState('');
  const [model, setModel] = useState('');
  const [toolsInput, setToolsInput] = useState('');
  /** 头像种子（Humation 头像；新建时随机生成，可手动刷新） */
  const [avatarSeed, setAvatarSeed] = useState('');
  /** 编辑模式：是否手动刷新过头像（未刷新不写回，保持旧数据原样） */
  const [avatarDirty, setAvatarDirty] = useState(false);
  const [models, setModels] = useState<string[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const isEdit = Boolean(editing);

  // 打开时初始化表单 + 拉取可选模型列表
  useEffect(() => {
    if (!open) return;
    setName(editing?.name ?? '');
    setDescription(editing?.description ?? '');
    setSystemPrompt(editing?.systemPrompt ?? '');
    setModel(editing?.model ?? '');
    setToolsInput(editing?.tools?.join(', ') ?? '');
    // 新建：每次打开随机生成一个头像；编辑：展示该智能体当前头像
    setAvatarSeed(editing ? agentAvatarSeed(editing) : generateAgentAvatarSeed());
    setAvatarDirty(false);
    setSubmitting(false);
    void (async () => {
      try {
        const res = await api.listProviders();
        const list: string[] = [];
        for (const p of res.providers ?? []) {
          for (const m of p.models ?? []) {
            list.push(m.id);
          }
        }
        setModels(list);
      } catch {
        setModels([]);
      }
    })();
  }, [open, editing]);

  const regenerateAvatar = () => {
    setAvatarSeed(generateAgentAvatarSeed());
    setAvatarDirty(true);
  };

  const submit = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      toast.error(t('settings.agent.nameRequired'));
      return;
    }
    setSubmitting(true);
    try {
      const payload = {
        name: trimmedName,
        description: description.trim() || undefined,
        systemPrompt: systemPrompt.trim() || undefined,
        model: model.trim() || undefined,
        tools:
          toolsInput
            .split(',')
            .map((name) => name.trim())
            .filter((name) => name !== '') || undefined,
        // 新建总是带头像种子；编辑仅在刷新过头像时写回
        ...(isEdit ? (avatarDirty ? { avatarSeed } : {}) : { avatarSeed }),
      };
      if (isEdit && editing) {
        await api.updateAgent(editing.id, payload);
        toast.success(t('settings.agent.updated'));
      } else {
        await api.createAgent(payload);
        toast.success(t('settings.agent.created'));
      }
      onOpenChange(false);
      onSaved();
    } catch (err) {
      toast.error(isEdit ? t('settings.agent.updateFailed') : t('settings.agent.createFailed'), {
        description: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            {isEdit ? t('settings.agent.editAgent') : t('settings.agent.createAgent')}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto">
          {/* 头像预览 + 刷新：换一个随机头像 */}
          <div className="flex items-center gap-3">
            <HumationAvatar seed={avatarSeed} size={56} />
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={submitting}
              onClick={regenerateAvatar}
            >
              <RefreshCw />
              <span>{t('settings.agent.regenerateAvatar')}</span>
            </Button>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-name">{t('settings.agent.name')}</Label>
            <Input
              id="agent-name"
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={t('settings.agent.name')}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-desc">{t('settings.agent.description')}</Label>
            <Input
              id="agent-desc"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder={t('settings.agent.description')}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-model">{t('settings.agent.model')}</Label>
            <Input
              id="agent-model"
              value={model}
              onChange={(e) => setModel(e.target.value)}
              placeholder={t('settings.agent.modelPlaceholder')}
              list="agent-model-list"
            />
            <datalist id="agent-model-list">
              {models.map((m) => (
                <option key={m} value={m} />
              ))}
            </datalist>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-tools">{t('settings.agent.tools')}</Label>
            <Input
              id="agent-tools"
              value={toolsInput}
              onChange={(e) => setToolsInput(e.target.value)}
              placeholder={t('settings.agent.toolsPlaceholder')}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="agent-prompt">{t('settings.agent.systemPrompt')}</Label>
            <Textarea
              id="agent-prompt"
              value={systemPrompt}
              onChange={(e) => setSystemPrompt(e.target.value)}
              rows={8}
              placeholder={t('settings.agent.systemPromptPlaceholder')}
              className="font-mono text-xs"
            />
          </div>
        </DialogBody>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            {t('common.cancel')}
          </Button>
          <Button onClick={submit} disabled={submitting}>
            {submitting && <Loader2 className="size-4 animate-spin" />}
            {isEdit ? t('common.save') : t('common.create')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
