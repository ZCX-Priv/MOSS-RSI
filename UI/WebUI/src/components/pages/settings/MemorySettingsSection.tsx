// UI/WebUI/src/components/pages/settings/MemorySettingsSection.tsx
// 记忆引擎设置分区（嵌入 /settings/context/memory Tab）：
// 配置区（启停/蒸馏模型/召回参数/L1）+ 宫殿浏览（wing/room 过滤）+ 记忆卡片列表 + 新建/编辑/删除/置顶。

import {
  ChevronDown,
  ChevronRight,
  Loader2,
  Pencil,
  Pin,
  PinOff,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Trash2,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { toast } from 'sonner';

import { api } from '../../../api/http';
import { useConfig } from '../../../hooks/useConfig';
import { useStore } from '../../../store';
import type {
  MemoryHall,
  MemoryItem,
  MemoryOrigin,
  MemoryPalaceTree,
  MemoryUpsertBody,
} from '../../../types/api';
import { ConfirmDialog } from '../../shared/ConfirmDialog';
import { Badge } from '../../ui/Badge';
import { Button } from '../../ui/Button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '../../ui/Collapsible';
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../ui/Dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '../../ui/DropdownMenu';
import { Input } from '../../ui/Input';
import { Label } from '../../ui/Label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/Select';
import { Switch } from '../../ui/Switch';
import { Tabs, TabsList, TabsTrigger } from '../../ui/Tabs';
import { Textarea } from '../../ui/Textarea';

const MEMORY_HALLS: MemoryHall[] = ['decision', 'event', 'discovery', 'preference', 'suggestion'];

const HALL_LABEL_KEYS: Record<MemoryHall, string> = {
  decision: 'settings.memory.hallDecision',
  event: 'settings.memory.hallEvent',
  discovery: 'settings.memory.hallDiscovery',
  preference: 'settings.memory.hallPreference',
  suggestion: 'settings.memory.hallSuggestion',
};

const ORIGIN_LABEL_KEYS: Record<MemoryOrigin, string> = {
  manual: 'settings.memory.originManual',
  active: 'settings.memory.originActive',
  auto: 'settings.memory.originAuto',
};

interface MemoryForm {
  wing: string;
  room: string;
  hall: MemoryHall;
  verbatim: string;
  insight: string;
  tagsText: string;
  importance: number;
}

const EMPTY_FORM: MemoryForm = {
  wing: '',
  room: '',
  hall: 'discovery',
  verbatim: '',
  insight: '',
  tagsText: '',
  importance: 0.5,
};

export function MemorySettingsSection() {
  const { t } = useTranslation();
  const { appConfig, apiConfig, updateAppConfig } = useConfig();
  const context = appConfig?.context;
  const memoryConfig = context?.memory ?? {
    enabled: true,
    distillModel: 'inherit',
    distillMinMessages: 6,
    recallTopK: 5,
    recallTokenBudget: 2000,
    l1ImportanceThreshold: 0.75,
    l1MaxEntries: 20,
    recallInsightWeight: 2.0,
    recallTagWeight: 1.5,
    recallVerbatimWeight: 1.0,
    recallRecencyHalfLifeDays: 30,
    recallPinnedBoost: 1.15,
    recallDedupThreshold: 0.8,
    recallMinScoreRatio: 0.25,
    recallMaxPerRoom: 0,
  };
  const models = apiConfig?.providers.flatMap((p) => p.models) ?? [];
  // 当前工作目录：记忆按任务 cwd 分项目落盘，列表/宫殿树需带 cwd 才能读到项目翼记忆
  const cwd = useStore((s) => s.workingDirectory);

  const [loading, setLoading] = useState(true);
  const [tree, setTree] = useState<MemoryPalaceTree | null>(null);
  const [items, setItems] = useState<MemoryItem[]>([]);

  const [query, setQuery] = useState('');
  const [scopeFilter, setScopeFilter] = useState<'all' | 'global' | 'project'>('all');
  const [originFilter, setOriginFilter] = useState<'all' | MemoryOrigin>('all');
  const [wingFilter, setWingFilter] = useState<string>('all');
  const [roomFilter, setRoomFilter] = useState<string>('all');

  const [dialogOpen, setDialogOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [form, setForm] = useState<MemoryForm>(EMPTY_FORM);
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<MemoryItem | null>(null);
  const [clearScope, setClearScope] = useState<'all' | 'global' | 'project' | null>(null);
  const [clearing, setClearing] = useState(false);
  /** 请求序号：过滤条件快速切换时只接受最新一次请求的结果，避免旧响应覆盖新列表 */
  const loadSeqRef = useRef(0);

  const load = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    try {
      const [treeResult, listResult] = await Promise.all([
        api.getMemoryTree(cwd),
        api.listMemory({
          cwd,
          ...(scopeFilter !== 'all' ? { scope: scopeFilter } : {}),
          ...(originFilter !== 'all' ? { origin: originFilter } : {}),
          ...(wingFilter !== 'all' ? { wing: wingFilter } : {}),
          ...(roomFilter !== 'all' ? { room: roomFilter } : {}),
          ...(query.trim() ? { q: query.trim() } : {}),
          limit: 200,
        }),
      ]);
      if (seq !== loadSeqRef.current) return;
      setTree(treeResult);
      setItems(listResult.items);
    } catch (err) {
      if (seq !== loadSeqRef.current) return;
      toast.error(err instanceof Error ? err.message : t('settings.memory.loadFailed'));
    } finally {
      if (seq === loadSeqRef.current) setLoading(false);
    }
  }, [scopeFilter, originFilter, wingFilter, roomFilter, query, t, cwd]);

  useEffect(() => {
    void load();
  }, [load]);

  const patchMemory = (patch: Partial<typeof memoryConfig>) => {
    if (!context) return;
    void updateAppConfig({ context: { ...context, memory: { ...memoryConfig, ...patch } } }).catch(
      () => {
        // toast 已在 useConfig 内处理
      },
    );
  };

  const openCreate = () => {
    setEditingId(null);
    setForm({ ...EMPTY_FORM, wing: wingFilter !== 'all' ? wingFilter : '' });
    setDialogOpen(true);
  };

  const openEdit = (m: MemoryItem) => {
    setEditingId(m.id);
    setForm({
      wing: m.wing,
      room: m.room,
      hall: m.hall,
      verbatim: m.verbatim,
      insight: m.insight,
      tagsText: m.tags.join(', '),
      importance: m.importance,
    });
    setDialogOpen(true);
  };

  const save = async () => {
    if (!form.room.trim() || !form.insight.trim() || saving) return;
    setSaving(true);
    try {
      const tags = form.tagsText
        .split(',')
        .map((t) => t.trim())
        .filter((t) => t !== '');
      const body: MemoryUpsertBody = {
        ...(form.wing.trim() ? { wing: form.wing.trim() } : {}),
        room: form.room.trim(),
        hall: form.hall,
        ...(form.verbatim.trim() ? { verbatim: form.verbatim } : {}),
        insight: form.insight.trim(),
        tags,
        importance: form.importance,
      };
      if (editingId) {
        await api.updateMemory(editingId, body);
        toast.success(t('settings.memory.updated'));
      } else {
        await api.createMemory(body);
        toast.success(t('settings.memory.created'));
      }
      setDialogOpen(false);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('settings.memory.saveFailed'));
    } finally {
      setSaving(false);
    }
  };

  const requestDelete = (m: MemoryItem) => {
    if (deleting) return;
    setDeleteTarget(m);
  };

  const confirmDelete = async () => {
    const m = deleteTarget;
    if (!m || deleting) return;
    setDeleting(m.id);
    try {
      await api.deleteMemory(m.id);
      toast.success(t('settings.memory.deleted'));
      setDeleteTarget(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('settings.memory.deleteFailed'));
      setDeleteTarget(null);
    } finally {
      setDeleting(null);
    }
  };

  const doClear = async () => {
    if (!clearScope || clearing) return;
    setClearing(true);
    try {
      const res = await api.clearMemory(clearScope, cwd);
      toast.success(t('settings.memory.cleared', { count: res.removed }));
      setClearScope(null);
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('settings.memory.clearFailed'));
      setClearScope(null);
    } finally {
      setClearing(false);
    }
  };

  const togglePinned = async (m: MemoryItem, pinned: boolean) => {
    try {
      await api.updateMemory(m.id, { pinned });
      await load();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : t('settings.memory.saveFailed'));
    }
  };

  const allWings = tree?.wings ?? [];
  const wings = allWings.filter((w) => scopeFilter === 'all' || w.scope === scopeFilter);
  const rooms = wings.find((w) => w.wing === wingFilter)?.rooms ?? [];
  const allRooms = [...new Set(wings.flatMap((w) => w.rooms.map((r) => r.room)))].sort();
  const globalCount = allWings.filter((w) => w.scope === 'global').reduce((s, w) => s + w.total, 0);
  const projectCount = allWings
    .filter((w) => w.scope === 'project')
    .reduce((s, w) => s + w.total, 0);
  const hasAnyMemory = globalCount + projectCount > 0;

  return (
    <div className="flex flex-col gap-6 p-6">
      {/* 引擎配置 */}
      <div className="flex flex-col gap-1">
        <div className="text-sm font-medium text-foreground">
          {t('settings.memory.engineTitle')}
        </div>
        <div className="text-xs text-muted-foreground">{t('settings.memory.engineDesc')}</div>
        <div className="mt-2 flex flex-col rounded-lg border border-border px-4">
          <div className="flex flex-col gap-2 border-b border-border/60 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('common.enable')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.memory.enabledDesc')}
              </span>
            </div>
            <Switch
              checked={memoryConfig.enabled}
              onCheckedChange={(v) => patchMemory({ enabled: v })}
            />
          </div>
          <div className="flex flex-col gap-2 border-b border-border/60 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.memory.distillModel')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.memory.distillModelDesc')}
              </span>
            </div>
            <Select
              value={memoryConfig.distillModel}
              onValueChange={(v) => patchMemory({ distillModel: v })}
            >
              <SelectTrigger className="w-52">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="inherit">{t('settings.memory.modelInherit')}</SelectItem>
                {models.map((m) => (
                  <SelectItem key={m.id} value={m.id}>
                    {m.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex flex-col gap-2 border-b border-border/60 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">
                {t('settings.memory.distillMinMessages')}
              </span>
              <span className="text-xs text-muted-foreground">
                {t('settings.memory.distillMinMessagesDesc')}
              </span>
            </div>
            <Input
              type="number"
              min={1}
              max={100}
              className="w-24"
              value={memoryConfig.distillMinMessages}
              onChange={(e) => patchMemory({ distillMinMessages: Number(e.target.value) || 6 })}
            />
          </div>
          <div className="flex flex-col gap-2 border-b border-border/60 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.memory.recallTopK')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.memory.recallTopKDesc')}
              </span>
            </div>
            <Input
              type="number"
              min={1}
              max={50}
              className="w-24"
              value={memoryConfig.recallTopK}
              onChange={(e) => patchMemory({ recallTopK: Number(e.target.value) || 5 })}
            />
          </div>
          <div className="flex flex-col gap-2 border-b border-border/60 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">
                {t('settings.memory.recallTokenBudget')}
              </span>
              <span className="text-xs text-muted-foreground">
                {t('settings.memory.recallTokenBudgetDesc')}
              </span>
            </div>
            <Input
              type="number"
              min={200}
              max={20000}
              className="w-28"
              value={memoryConfig.recallTokenBudget}
              onChange={(e) => patchMemory({ recallTokenBudget: Number(e.target.value) || 2000 })}
            />
          </div>
          <div className="flex flex-col gap-2 border-b border-border/60 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.memory.l1Threshold')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.memory.l1ThresholdDesc')}
              </span>
            </div>
            <div className="flex items-center gap-2">
              <input
                type="range"
                min={0}
                max={1}
                step={0.05}
                value={memoryConfig.l1ImportanceThreshold}
                onChange={(e) => patchMemory({ l1ImportanceThreshold: Number(e.target.value) })}
                className="w-32"
              />
              <span className="w-8 text-right text-xs tabular-nums text-muted-foreground">
                {memoryConfig.l1ImportanceThreshold.toFixed(2)}
              </span>
            </div>
          </div>
          <div className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 flex-col gap-0.5">
              <span className="text-sm text-foreground">{t('settings.memory.l1MaxEntries')}</span>
              <span className="text-xs text-muted-foreground">
                {t('settings.memory.l1MaxEntriesDesc')}
              </span>
            </div>
            <Input
              type="number"
              min={1}
              max={100}
              className="w-24"
              value={memoryConfig.l1MaxEntries}
              onChange={(e) => patchMemory({ l1MaxEntries: Number(e.target.value) || 20 })}
            />
          </div>

          {/* 召回调优（高级）：字段权重 / 时间衰减 / 去重 / 配额（默认折叠） */}
          <Collapsible defaultOpen={false}>
            <CollapsibleTrigger className="group flex w-full items-center gap-1.5 border-t border-border/60 py-3 text-left">
              <ChevronRight className="size-3.5 shrink-0 transition-transform group-data-[state=open]:rotate-90" />
              <span className="flex min-w-0 flex-col gap-0.5">
                <span className="text-sm font-medium text-foreground">
                  {t('settings.memory.recallTuning')}
                </span>
                <span className="text-xs text-muted-foreground">
                  {t('settings.memory.recallTuningDesc')}
                </span>
              </span>
            </CollapsibleTrigger>
            <CollapsibleContent>
              <div className="flex flex-col gap-2 border-b border-border/60 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm text-foreground">
                    {t('settings.memory.recallInsightWeight')}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {t('settings.memory.recallInsightWeightDesc')}
                  </span>
                </div>
                <Input
                  type="number"
                  min={0}
                  max={10}
                  step={0.1}
                  className="w-24"
                  value={memoryConfig.recallInsightWeight ?? 2.0}
                  onChange={(e) => patchMemory({ recallInsightWeight: Number(e.target.value) })}
                />
              </div>
              <div className="flex flex-col gap-2 border-b border-border/60 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm text-foreground">
                    {t('settings.memory.recallTagWeight')}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {t('settings.memory.recallTagWeightDesc')}
                  </span>
                </div>
                <Input
                  type="number"
                  min={0}
                  max={10}
                  step={0.1}
                  className="w-24"
                  value={memoryConfig.recallTagWeight ?? 1.5}
                  onChange={(e) => patchMemory({ recallTagWeight: Number(e.target.value) })}
                />
              </div>
              <div className="flex flex-col gap-2 border-b border-border/60 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm text-foreground">
                    {t('settings.memory.recallVerbatimWeight')}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {t('settings.memory.recallVerbatimWeightDesc')}
                  </span>
                </div>
                <Input
                  type="number"
                  min={0}
                  max={10}
                  step={0.1}
                  className="w-24"
                  value={memoryConfig.recallVerbatimWeight ?? 1.0}
                  onChange={(e) => patchMemory({ recallVerbatimWeight: Number(e.target.value) })}
                />
              </div>
              <div className="flex flex-col gap-2 border-b border-border/60 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm text-foreground">
                    {t('settings.memory.recallHalfLife')}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {t('settings.memory.recallHalfLifeDesc')}
                  </span>
                </div>
                <Input
                  type="number"
                  min={1}
                  max={3650}
                  className="w-24"
                  value={memoryConfig.recallRecencyHalfLifeDays ?? 30}
                  onChange={(e) =>
                    patchMemory({ recallRecencyHalfLifeDays: Number(e.target.value) || 30 })
                  }
                />
              </div>
              <div className="flex flex-col gap-2 border-b border-border/60 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm text-foreground">
                    {t('settings.memory.recallPinnedBoost')}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {t('settings.memory.recallPinnedBoostDesc')}
                  </span>
                </div>
                <Input
                  type="number"
                  min={1}
                  max={10}
                  step={0.05}
                  className="w-24"
                  value={memoryConfig.recallPinnedBoost ?? 1.15}
                  onChange={(e) =>
                    patchMemory({ recallPinnedBoost: Number(e.target.value) || 1.15 })
                  }
                />
              </div>
              <div className="flex flex-col gap-2 border-b border-border/60 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm text-foreground">
                    {t('settings.memory.recallDedup')}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {t('settings.memory.recallDedupDesc')}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={memoryConfig.recallDedupThreshold ?? 0.8}
                    onChange={(e) => patchMemory({ recallDedupThreshold: Number(e.target.value) })}
                    className="w-32"
                  />
                  <span className="w-8 text-right text-xs tabular-nums text-muted-foreground">
                    {(memoryConfig.recallDedupThreshold ?? 0.8).toFixed(2)}
                  </span>
                </div>
              </div>
              <div className="flex flex-col gap-2 border-b border-border/60 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm text-foreground">
                    {t('settings.memory.recallMinScore')}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {t('settings.memory.recallMinScoreDesc')}
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    type="range"
                    min={0}
                    max={1}
                    step={0.05}
                    value={memoryConfig.recallMinScoreRatio ?? 0.25}
                    onChange={(e) => patchMemory({ recallMinScoreRatio: Number(e.target.value) })}
                    className="w-32"
                  />
                  <span className="w-8 text-right text-xs tabular-nums text-muted-foreground">
                    {(memoryConfig.recallMinScoreRatio ?? 0.25).toFixed(2)}
                  </span>
                </div>
              </div>
              <div className="flex flex-col gap-2 py-3 sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-sm text-foreground">
                    {t('settings.memory.recallMaxPerRoom')}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {t('settings.memory.recallMaxPerRoomDesc')}
                  </span>
                </div>
                <Input
                  type="number"
                  min={0}
                  max={100}
                  className="w-24"
                  value={memoryConfig.recallMaxPerRoom ?? 0}
                  onChange={(e) =>
                    patchMemory({ recallMaxPerRoom: Math.max(0, Number(e.target.value) || 0) })
                  }
                />
              </div>
            </CollapsibleContent>
          </Collapsible>
        </div>
      </div>

      {/* 记忆列表 */}
      <div className="flex flex-col gap-2">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-sm font-medium text-foreground">
            {t('settings.memory.listTitle')}
          </div>
          <div className="flex items-center gap-1.5">
            <Button
              variant="ghost"
              size="icon-sm"
              title={t('common.refresh')}
              disabled={loading}
              onClick={() => void load()}
            >
              {loading ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <RefreshCw className="size-3.5" />
              )}
            </Button>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" className="gap-1.5">
                  <Settings2 className="size-3.5" />
                  {t('common.manage')}
                  <ChevronDown className="size-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="end"
                sideOffset={4}
                collisionPadding={8}
                className="min-w-40"
              >
                <DropdownMenuItem onSelect={openCreate}>
                  <Plus className="size-3.5" />
                  {t('settings.memory.create')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  disabled={globalCount === 0 || clearing}
                  onSelect={() => setClearScope('global')}
                >
                  {t('settings.memory.clearGlobal')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  disabled={projectCount === 0 || clearing}
                  onSelect={() => setClearScope('project')}
                >
                  {t('settings.memory.clearProject')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  variant="destructive"
                  disabled={!hasAnyMemory || clearing}
                  onSelect={() => setClearScope('all')}
                >
                  {t('settings.memory.clearAll')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* 作用域胶囊导航：全部 / 全局 / 项目 */}
        <Tabs
          value={scopeFilter}
          onValueChange={(v) => {
            setScopeFilter(v as 'all' | 'global' | 'project');
            setWingFilter('all');
            setRoomFilter('all');
          }}
        >
          <TabsList aria-label={t('settings.memory.listTitle')}>
            <TabsTrigger value="all">{t('settings.memory.scopeAll')}</TabsTrigger>
            <TabsTrigger value="global">{t('settings.memory.scopeGlobal')}</TabsTrigger>
            <TabsTrigger value="project">{t('settings.memory.scopeProject')}</TabsTrigger>
          </TabsList>
        </Tabs>

        {/* 过滤器：搜索 + 分类 + wing + room */}
        <div className="flex flex-col gap-2 sm:flex-row">
          <div className="relative flex-1">
            <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="text"
              placeholder={t('settings.memory.searchPlaceholder')}
              className="pl-8"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          <Select
            value={originFilter}
            onValueChange={(v) => setOriginFilter(v as 'all' | MemoryOrigin)}
          >
            <SelectTrigger className="w-full sm:w-36">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('settings.memory.originAll')}</SelectItem>
              <SelectItem value="manual">{t('settings.memory.originManual')}</SelectItem>
              <SelectItem value="active">{t('settings.memory.originActive')}</SelectItem>
              <SelectItem value="auto">{t('settings.memory.originAuto')}</SelectItem>
            </SelectContent>
          </Select>
          <Select
            value={wingFilter}
            onValueChange={(v) => {
              setWingFilter(v);
              setRoomFilter('all');
            }}
          >
            <SelectTrigger className="w-full sm:w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('settings.memory.allWings')}</SelectItem>
              {wings.map((w) => (
                <SelectItem key={w.wing} value={w.wing}>
                  {w.wing}（{w.total}）
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <Select value={roomFilter} onValueChange={setRoomFilter}>
            <SelectTrigger className="w-full sm:w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="all">{t('settings.memory.allRooms')}</SelectItem>
              {(wingFilter !== 'all' ? rooms.map((r) => r.room) : allRooms).map((room) => (
                <SelectItem key={room} value={room}>
                  {room}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {/* 重新加载时保留旧列表（避免整块闪屏）；仅首次加载显示全屏 spinner */}
        {loading && items.length === 0 ? (
          <div className="flex items-center justify-center py-10 text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
          </div>
        ) : items.length === 0 ? (
          <div className="rounded-lg border border-border px-4 py-8 text-center text-xs text-muted-foreground">
            {t('settings.memory.empty')}
          </div>
        ) : (
          <div
            className={
              loading ? 'flex flex-col gap-2 opacity-60 transition-opacity' : 'flex flex-col gap-2'
            }
          >
            {items.map((m) => (
              <div
                key={m.id}
                className="flex flex-col gap-2 rounded-lg border border-border px-4 py-3"
              >
                <div className="flex items-start gap-2">
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="secondary" className="text-[10px]">
                        {m.wing}/{m.room}
                      </Badge>
                      <Badge variant="outline" className="text-[10px]">
                        {t(HALL_LABEL_KEYS[m.hall])}
                      </Badge>
                      <Badge variant="outline" className="text-[10px] text-muted-foreground">
                        {t(ORIGIN_LABEL_KEYS[m.origin])}
                      </Badge>
                      <Badge variant="outline" className="text-[10px] tabular-nums">
                        ★{m.importance.toFixed(2)}
                      </Badge>
                      {typeof m.score === 'number' && (
                        <Badge className="bg-success/15 text-[10px] tabular-nums text-success">
                          {t('settings.memory.relevance')} {m.score.toFixed(2)}
                        </Badge>
                      )}
                      {m.tags.map((tag) => (
                        <Badge
                          key={tag}
                          variant="outline"
                          className="text-[10px] text-muted-foreground"
                        >
                          #{tag}
                        </Badge>
                      ))}
                    </div>
                    <span className="text-sm text-foreground">{m.insight}</span>
                    {m.verbatim ? (
                      <details className="text-xs text-muted-foreground">
                        <summary className="cursor-pointer select-none">
                          {t('settings.memory.verbatimToggle')}
                        </summary>
                        <p className="mt-1 whitespace-pre-wrap border-l-2 border-border pl-2">
                          {m.verbatim}
                        </p>
                      </details>
                    ) : null}
                    <span className="text-[11px] text-muted-foreground">
                      {t('settings.memory.sourceAt')}: {new Date(m.source.at).toLocaleString()}
                      {m.source.sessionId ? ` · session ${m.source.sessionId.slice(0, 8)}` : ''}
                      {` · ${t('settings.memory.accessCount')}: ${m.accessCount}`}
                    </span>
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      title={m.pinned ? t('settings.memory.unpin') : t('settings.memory.pin')}
                      onClick={() => void togglePinned(m, !m.pinned)}
                    >
                      {m.pinned ? (
                        <Pin className="size-3.5 text-primary" />
                      ) : (
                        <PinOff className="size-3.5" />
                      )}
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      title={t('common.edit')}
                      onClick={() => openEdit(m)}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      title={t('common.delete')}
                      disabled={deleting === m.id}
                      onClick={() => requestDelete(m)}
                    >
                      {deleting === m.id ? (
                        <Loader2 className="size-3.5 animate-spin" />
                      ) : (
                        <Trash2 className="size-3.5" />
                      )}
                    </Button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 新建/编辑弹窗 */}
      <Dialog open={dialogOpen} onOpenChange={(o) => !saving && setDialogOpen(o)}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>
              {editingId ? t('settings.memory.editTitle') : t('settings.memory.createTitle')}
            </DialogTitle>
            <DialogDescription>{t('settings.memory.formDesc')}</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <div className="flex flex-col gap-4">
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="mem-room">{t('settings.memory.roomLabel')}</Label>
                  <Input
                    id="mem-room"
                    value={form.room}
                    onChange={(e) => setForm((f) => ({ ...f, room: e.target.value }))}
                    placeholder={t('settings.memory.roomPlaceholder')}
                    className="font-mono text-xs"
                  />
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="mem-hall">{t('settings.memory.hallLabel')}</Label>
                  <Select
                    value={form.hall}
                    onValueChange={(v) => setForm((f) => ({ ...f, hall: v as MemoryHall }))}
                  >
                    <SelectTrigger id="mem-hall">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      {MEMORY_HALLS.map((h) => (
                        <SelectItem key={h} value={h}>
                          {t(HALL_LABEL_KEYS[h])}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </div>
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-2">
                  <Label htmlFor="mem-wing">{t('settings.memory.wingLabel')}</Label>
                  <Input
                    id="mem-wing"
                    value={form.wing}
                    onChange={(e) => setForm((f) => ({ ...f, wing: e.target.value }))}
                    placeholder={t('settings.memory.wingPlaceholder')}
                    className="font-mono text-xs"
                  />
                  <span className="text-xs text-muted-foreground">
                    {t('settings.memory.wingHint')}
                  </span>
                </div>
                <div className="flex flex-col gap-2">
                  <Label htmlFor="mem-importance">{t('settings.memory.importanceLabel')}</Label>
                  <div className="flex items-center gap-2 pt-2">
                    <input
                      id="mem-importance"
                      type="range"
                      min={0}
                      max={1}
                      step={0.05}
                      value={form.importance}
                      onChange={(e) =>
                        setForm((f) => ({ ...f, importance: Number(e.target.value) }))
                      }
                      className="flex-1"
                    />
                    <span className="w-8 text-right text-xs tabular-nums text-muted-foreground">
                      {form.importance.toFixed(2)}
                    </span>
                  </div>
                </div>
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="mem-insight">{t('settings.memory.insightLabel')}</Label>
                <Textarea
                  id="mem-insight"
                  rows={3}
                  value={form.insight}
                  onChange={(e) => setForm((f) => ({ ...f, insight: e.target.value }))}
                  placeholder={t('settings.memory.insightPlaceholder')}
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="mem-verbatim">{t('settings.memory.verbatimLabel')}</Label>
                <Textarea
                  id="mem-verbatim"
                  rows={3}
                  value={form.verbatim}
                  onChange={(e) => setForm((f) => ({ ...f, verbatim: e.target.value }))}
                  placeholder={t('settings.memory.verbatimPlaceholder')}
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="mem-tags">{t('settings.memory.tagsLabel')}</Label>
                <Input
                  id="mem-tags"
                  value={form.tagsText}
                  onChange={(e) => setForm((f) => ({ ...f, tagsText: e.target.value }))}
                  placeholder={t('settings.memory.tagsPlaceholder')}
                />
              </div>
            </div>
          </DialogBody>
          <DialogFooter>
            <Button variant="ghost" onClick={() => setDialogOpen(false)} disabled={saving}>
              {t('common.cancel')}
            </Button>
            <Button
              onClick={() => void save()}
              disabled={saving || !form.room.trim() || !form.insight.trim()}
            >
              {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
              {editingId ? t('common.save') : t('settings.memory.create')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* 删除单条记忆确认 */}
      <ConfirmDialog
        open={deleteTarget !== null}
        title={t('common.confirmDelete')}
        description={t('settings.memory.deleteConfirm')}
        destructive
        loading={deleting !== null}
        onConfirm={() => void confirmDelete()}
        onOpenChange={(o) => !o && !deleting && setDeleteTarget(null)}
      />

      {/* 清空记忆确认（全部 / 全局 / 项目） */}
      <ConfirmDialog
        open={clearScope !== null}
        title={t('settings.memory.clear')}
        description={
          clearScope === 'global'
            ? t('settings.memory.clearGlobalConfirm')
            : clearScope === 'project'
              ? t('settings.memory.clearProjectConfirm')
              : t('settings.memory.clearAllConfirm')
        }
        destructive
        loading={clearing}
        confirmText={t('settings.memory.clear')}
        onConfirm={() => void doClear()}
        onOpenChange={(o) => !o && !clearing && setClearScope(null)}
      />
    </div>
  );
}
