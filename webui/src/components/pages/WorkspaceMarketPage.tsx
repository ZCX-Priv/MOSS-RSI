// webui/src/components/pages/WorkspaceMarketPage.tsx
// 插件库 · 工作台市场：已安装工作台显示「使用」，未安装显示「安装」。
// 卡片点击进入安装页；当前工作台在按钮区显示为不可点击的「当前工作台」。

import { useMemo } from 'react';
import { Download, Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { useStore } from '../../store';
import { WorkspaceIcon } from '../shared/WorkspaceIcon';

export function WorkspaceMarketPage({ keyword }: { keyword: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const workspaces = useStore((s) => s.workspaces);
  const currentWorkspaceId = useStore((s) => s.currentWorkspaceId);
  const setCurrentWorkspace = useStore((s) => s.setCurrentWorkspace);

  const items = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return workspaces.filter(
      (workspace) =>
        !query ||
        workspace.name.toLowerCase().includes(query) ||
        workspace.description.toLowerCase().includes(query),
    );
  }, [workspaces, keyword]);

  const switchTo = (id: string, name: string): void => {
    if (id === currentWorkspaceId) return;
    setCurrentWorkspace(id);
    toast.success(t('taskInput.workspaceSwitched', { name }));
    navigate('/task');
  };

  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="flex-1 overflow-auto px-6 pb-6">
        {items.length === 0 ? (
          <div className="py-12 text-center text-sm text-muted-foreground">
            {t('plugins.workspaceEmpty')}
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
            {items.map((workspace) => {
              const current = workspace.id === currentWorkspaceId;
              return (
                <div
                  key={workspace.id}
                  role="button"
                  tabIndex={0}
                  className="flex cursor-pointer items-center gap-3 rounded-xl p-3 text-left transition-colors hover:bg-muted/40"
                  onClick={() => {
                    if (workspace.installed && !current) switchTo(workspace.id, workspace.name);
                    else navigate(`/plugins/workspace/${workspace.id}`);
                  }}
                  onKeyDown={(event) => {
                    if (event.key !== 'Enter' && event.key !== ' ') return;
                    event.preventDefault();
                    if (workspace.installed && !current) switchTo(workspace.id, workspace.name);
                    else navigate(`/plugins/workspace/${workspace.id}`);
                  }}
                >
                  <WorkspaceIcon
                    id={workspace.id}
                    emoji={workspace.iconEmoji}
                    version={workspace.iconVersion}
                    className="size-12"
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <h3 className="truncate text-sm font-semibold text-foreground">
                      {workspace.name}
                    </h3>
                    <p className="line-clamp-2 text-xs leading-snug text-muted-foreground">
                      {workspace.description}
                    </p>
                    <p className="truncate text-[11px] text-muted-foreground/80">
                      {t('plugins.workspaceCount', {
                        skills: workspace.skillCount,
                        mcps: workspace.mcpCount,
                      })}
                    </p>
                  </div>
                  <div
                    className="flex shrink-0 items-center gap-1"
                    onClick={(event) => event.stopPropagation()}
                  >
                    {current ? (
                      <Badge variant="secondary" className="font-normal">
                        {t('plugins.workspaceCurrent')}
                      </Badge>
                    ) : workspace.installed ? (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => switchTo(workspace.id, workspace.name)}
                      >
                        {t('plugins.workspaceUse')}
                      </Button>
                    ) : (
                      <Button
                        variant="outline"
                        size="sm"
                        className="gap-1"
                        onClick={() => navigate(`/plugins/workspace/${workspace.id}`)}
                      >
                        <Download className="size-3.5" />
                        {t('plugins.workspaceInstall')}
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      title={t('plugins.workspaceDetail')}
                      aria-label={t('plugins.workspaceDetail')}
                      onClick={() => navigate(`/plugins/workspace/${workspace.id}`)}
                    >
                      <Info className="size-4" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
