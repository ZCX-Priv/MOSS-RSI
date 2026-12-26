// UI/WebUI/src/components/pages/SkillMarketPage.tsx
// 插件库主页：SkillHub 技能市场
// 分类筛选 + 关键词搜索 + 分页加载 + 一键安装（后端下载 zip 写入本地并启用）
// 已安装技能显示“使用”：跳转任务页并把 /skill:<name> 填入输入框

import {
  ArrowRight,
  Cable,
  Download,
  LayoutGrid,
  Loader2,
  Search,
  SlidersHorizontal,
  WandSparkles,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { toast } from 'sonner';

import { api } from '../../api/http';
import { useSkills } from '../../hooks/useSkills';
import { useStore } from '../../store';
import type { MarketCategoryItem, MarketSkillItem } from '../../types/api';
import { PluginIcon } from '../shared/PluginIcon';
import { RunningBar } from '../shared/RunningBar';
import { Button } from '../ui/Button';
import { Card } from '../ui/Card';
import { Input } from '../ui/Input';
import { Tabs, TabsList, TabsTrigger } from '../ui/Tabs';
import { McpMarketPage } from './McpMarketPage';
import { WorkspaceMarketPage } from './WorkspaceMarketPage';

const PAGE_SIZE = 24;

/** 卡片图标：SkillHub iconUrl，缺失或加载失败/超时回退技能名首字符 */
function SkillIcon({ item }: { item: MarketSkillItem }) {
  return (
    <PluginIcon
      src={item.iconUrl}
      fallback={
        <span className="text-sm font-medium text-muted-foreground">{item.name.slice(0, 1)}</span>
      }
    />
  );
}

export function SkillMarketPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  // 插件库主页三 Tab：技能市场（默认）/ MCP 市场 / 工作台；用 ?tab= 支持外部入口跳转
  const tabParam = searchParams.get('tab');
  const tab: 'skills' | 'mcp' | 'workspace' =
    tabParam === 'mcp' ? 'mcp' : tabParam === 'workspace' ? 'workspace' : 'skills';
  const setTab = useCallback(
    (next: 'skills' | 'mcp' | 'workspace') => {
      const params = new URLSearchParams(searchParams);
      if (next === 'skills') params.delete('tab');
      else params.set('tab', next);
      setSearchParams(params, { replace: true });
    },
    [searchParams, setSearchParams],
  );
  const { skills, reload: reloadSkills } = useSkills();

  const [categories, setCategories] = useState<MarketCategoryItem[]>([]);
  const [category, setCategory] = useState('');
  const [keyword, setKeyword] = useState('');
  // MCP Tab 搜索词（与技能搜索词相互独立）
  const [mcpKeyword, setMcpKeyword] = useState('');
  // 工作台 Tab 搜索词（客户端过滤）
  const [workspaceKeyword, setWorkspaceKeyword] = useState('');
  const [debouncedKeyword, setDebouncedKeyword] = useState('');
  const [items, setItems] = useState<MarketSkillItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(false);
  const [installing, setInstalling] = useState<string | null>(null);
  // 安装成功后的本地乐观集合（WS 热重载刷新前也能立刻显示“使用”）
  const [installedLocal, setInstalledLocal] = useState<Set<string>>(new Set());
  /** 请求序号：筛选条件快速切换时丢弃过期响应 */
  const seqRef = useRef(0);
  /** 已展示的技能指纹（跨页去重交给后端过滤） */
  const excludeRef = useRef<Set<string>>(new Set());

  // 分类（失败静默：仍可只看“全部”）；MCP tab 下不请求技能数据
  useEffect(() => {
    if (tab !== 'skills') return;
    api
      .marketCategories()
      .then((res) => setCategories(res.categories))
      .catch(() => {});
  }, [tab]);

  // 搜索防抖
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedKeyword(keyword.trim()), 300);
    return () => clearTimeout(timer);
  }, [keyword]);

  const load = useCallback(
    async (nextPage: number): Promise<void> => {
      const seq = ++seqRef.current;
      // 新筛选条件从第一页开始：已展示名单同时重置
      if (nextPage === 1) excludeRef.current = new Set();
      setLoading(true);
      setError(false);
      try {
        const res = await api.marketSkills({
          page: nextPage,
          pageSize: PAGE_SIZE,
          keyword: debouncedKeyword,
          category: category,
          exclude: Array.from(excludeRef.current),
        });
        if (seq !== seqRef.current) return;
        for (const item of res.skills) excludeRef.current.add(item.dedupeKey);
        setItems((prev) => (nextPage === 1 ? res.skills : [...prev, ...res.skills]));
        setTotal(res.total);
        setPage(nextPage);
      } catch {
        if (seq === seqRef.current) setError(true);
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [debouncedKeyword, category],
  );

  // 分类/关键词变化 → 回到第一页重新加载（仅技能 tab）
  useEffect(() => {
    if (tab !== 'skills') return;
    void load(1);
  }, [load, tab]);

  /** 列表滚动容器：距底部 300px 内自动加载下一页 */
  const scrollRef = useRef<HTMLDivElement>(null);
  const handleScroll = useCallback((): void => {
    const el = scrollRef.current;
    if (!el || loading || items.length >= total) return;
    if (el.scrollHeight - el.scrollTop - el.clientHeight < 300) void load(page + 1);
  }, [loading, items.length, total, page, load]);

  // 内容不足一屏时自动补齐（否则无法滚动，也就无法触发下一页）
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || loading || items.length >= total) return;
    if (el.scrollHeight - el.clientHeight < 300) void load(page + 1);
  }, [items.length, loading, total, page, load]);

  const installedNames = useMemo(() => {
    const set = new Set(skills.map((s) => s.name));
    installedLocal.forEach((n) => set.add(n));
    return set;
  }, [skills, installedLocal]);

  const install = useCallback(
    async (item: MarketSkillItem): Promise<void> => {
      setInstalling(item.canonicalName);
      try {
        const res = await api.installMarketSkill({
          canonicalName: item.canonicalName,
          ...(item.iconUrl ? { iconUrl: item.iconUrl } : {}),
        });
        setInstalledLocal((prev) => new Set(prev).add(res.name));
        toast.success(t('plugins.marketInstallSuccess', { name: item.name }));
        void reloadSkills();
      } catch (err) {
        toast.error(
          `${t('plugins.marketInstallFailed')}${err instanceof Error ? `：${err.message}` : ''}`,
        );
      } finally {
        setInstalling(null);
      }
    },
    [reloadSkills, t],
  );

  const useSkill = useCallback(
    (item: MarketSkillItem): void => {
      // 直接注入 skill token（富文本 chip），不再依赖名单解析 → 不会退化成 /name 纯文本
      useStore
        .getState()
        .injectComposer(
          `/${item.installName}`,
          undefined,
          [{ kind: 'command', source: 'skill', name: item.installName }],
          '',
        );
      navigate('/task');
    },
    [navigate],
  );

  const openDetail = useCallback(
    (item: MarketSkillItem): void => {
      const params = new URLSearchParams({
        type: 'skill',
        from: 'market',
        id: item.canonicalName,
      });
      navigate(`/plugins/detail?${params.toString()}`, { state: { marketItem: item } });
    },
    [navigate],
  );

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      {/* 桌面标题区（移动端由全局 header 承载标题与管理入口） */}
      <div className="hidden items-center justify-between gap-4 px-6 py-4 md:flex">
        <div className="flex flex-col gap-1">
          <h1 className="text-xl font-semibold text-foreground">{t('plugins.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('plugins.marketSubtitle')}</p>
        </div>
        <Button
          variant="outline"
          size="sm"
          className="h-8 gap-1"
          onClick={() =>
            navigate(
              tab === 'mcp'
                ? '/plugins/mcp'
                : tab === 'workspace'
                  ? '/plugins/workspaces'
                  : '/plugins/skills',
            )
          }
        >
          <SlidersHorizontal className="size-3.5" />
          {t('plugins.manage')}
        </Button>
      </div>

      {/* 双 Tab + 搜索：技能市场 / MCP */}
      <div className="flex flex-col gap-3 px-6 pb-1 sm:flex-row sm:items-center sm:justify-between">
        <Tabs
          value={tab}
          onValueChange={(value) =>
            setTab(value === 'mcp' ? 'mcp' : value === 'workspace' ? 'workspace' : 'skills')
          }
        >
          <TabsList>
            <TabsTrigger value="skills" className="gap-1.5">
              <WandSparkles className="size-3.5" />
              {t('plugins.marketSkillsTab')}
            </TabsTrigger>
            <TabsTrigger value="mcp" className="gap-1.5">
              <Cable className="size-3.5" />
              {t('plugins.mcpMarketTab')}
            </TabsTrigger>
            <TabsTrigger value="workspace" className="gap-1.5">
              <LayoutGrid className="size-3.5" />
              {t('plugins.workspaceTab')}
            </TabsTrigger>
          </TabsList>
        </Tabs>
        <div className="relative w-full sm:w-80 sm:shrink-0">
          <Search className="absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            type="text"
            placeholder={
              tab === 'mcp'
                ? t('plugins.mcpMarketSearchPlaceholder')
                : tab === 'workspace'
                  ? t('plugins.workspaceSearchPlaceholder')
                  : t('plugins.marketSearchPlaceholder')
            }
            className="pl-8"
            value={tab === 'mcp' ? mcpKeyword : tab === 'workspace' ? workspaceKeyword : keyword}
            onChange={(e) => {
              if (tab === 'mcp') setMcpKeyword(e.target.value);
              else if (tab === 'workspace') setWorkspaceKeyword(e.target.value);
              else setKeyword(e.target.value);
            }}
          />
        </div>
      </div>

      {tab === 'mcp' ? (
        <McpMarketPage keyword={mcpKeyword} onKeywordChange={setMcpKeyword} />
      ) : tab === 'workspace' ? (
        <WorkspaceMarketPage keyword={workspaceKeyword} />
      ) : (
        <>
          {/* 分类 Chips（SkillHub 场景分类） */}
          <div className="flex flex-wrap items-center gap-2 px-6 pb-3 pt-2">
            <Button
              variant={category === '' ? 'secondary' : 'outline'}
              size="sm"
              className="h-7 rounded-lg px-2.5 text-xs"
              onClick={() => setCategory('')}
            >
              {t('plugins.marketAll')}
            </Button>
            {categories.map((c) => (
              <Button
                key={c.key}
                variant={category === c.key ? 'secondary' : 'outline'}
                size="sm"
                className="h-7 rounded-lg px-2.5 text-xs"
                onClick={() => setCategory(c.key)}
              >
                {c.name}
              </Button>
            ))}
          </div>

          {/* 列表（滚动到底自动加载下一页） */}
          <div ref={scrollRef} onScroll={handleScroll} className="flex-1 overflow-auto px-6 pb-6">
            {loading && items.length === 0 && (
              <div className="flex justify-center py-12">
                <Loader2 className="size-5 animate-spin text-muted-foreground" />
              </div>
            )}

            {error && items.length === 0 && (
              <div className="flex flex-col items-center gap-3 py-12 text-sm text-muted-foreground">
                <span>{t('plugins.marketLoadFailed')}</span>
                <Button variant="outline" size="sm" onClick={() => void load(1)}>
                  {t('plugins.marketRetry')}
                </Button>
              </div>
            )}

            {!loading && !error && items.length === 0 && (
              <div className="py-12 text-center text-sm text-muted-foreground">
                {t('plugins.marketEmpty')}
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
              {items.map((item) => {
                const installed = installedNames.has(item.installName);
                const busy = installing === item.canonicalName;
                return (
                  <Card
                    key={item.canonicalName}
                    role="button"
                    tabIndex={0}
                    className="flex cursor-pointer flex-row items-center gap-3 p-3 transition-colors hover:bg-muted/40"
                    onClick={() => openDetail(item)}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' && e.key !== ' ') return;
                      e.preventDefault();
                      openDetail(item);
                    }}
                  >
                    <SkillIcon item={item} />
                    <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <h3 className="truncate text-sm font-medium text-foreground">{item.name}</h3>
                      <p className="line-clamp-2 text-xs text-muted-foreground">
                        {item.description || item.subCategory}
                      </p>
                    </div>
                    <div onClick={(e) => e.stopPropagation()}>
                      {installed ? (
                        <Button
                          variant="outline"
                          size="sm"
                          className="shrink-0 gap-1"
                          onClick={() => useSkill(item)}
                        >
                          <ArrowRight className="size-3.5" />
                          {t('plugins.marketUse')}
                        </Button>
                      ) : (
                        <Button
                          variant="outline"
                          size="sm"
                          className="relative shrink-0 gap-1 overflow-hidden"
                          disabled={busy}
                          onClick={() => void install(item)}
                        >
                          {busy && <RunningBar />}
                          {busy ? (
                            <Loader2 className="size-3.5 animate-spin" />
                          ) : (
                            <Download className="size-3.5" />
                          )}
                          {busy ? t('plugins.marketInstalling') : t('plugins.marketInstall')}
                        </Button>
                      )}
                    </div>
                  </Card>
                );
              })}
            </div>

            {loading && items.length > 0 && (
              <div className="flex justify-center py-4">
                <Loader2 className="size-4 animate-spin text-muted-foreground" />
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
