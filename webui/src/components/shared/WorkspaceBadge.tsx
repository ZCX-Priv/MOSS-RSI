// webui/src/components/shared/WorkspaceBadge.tsx
// 输入框底部常驻工作台选择器：与权限、文件夹切换共用 ComposerToolbarSelect。
// 没有已安装工作台时隐藏；当前工作台缺失时显示「选择工作台」。

import { CheckCircle2, LayoutGrid, Settings2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';
import { toast } from 'sonner';
import {
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from '@/components/ui/dropdown-menu';
import { useStore } from '../../store';
import { findInstalledWorkspace } from '../../lib/workspace';
import { ComposerToolbarSelect } from './ComposerToolbarSelect';
import { WorkspaceIcon } from './WorkspaceIcon';

export function WorkspaceBadge({ fullLabel = false }: { fullLabel?: boolean }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const workspaces = useStore((s) => s.workspaces);
  const currentWorkspaceId = useStore((s) => s.currentWorkspaceId);
  const setCurrentWorkspace = useStore((s) => s.setCurrentWorkspace);

  const installedWorkspaces = workspaces.filter((workspace) => workspace.installed);
  const current = findInstalledWorkspace(workspaces, currentWorkspaceId);

  // 没有任何已安装工作台：隐藏菜单按钮，agent 按无工作台运行
  if (installedWorkspaces.length === 0) return null;

  const switchTo = (id: string, name: string): void => {
    if (id === currentWorkspaceId) return;
    setCurrentWorkspace(id);
    toast.success(t('taskInput.workspaceSwitched', { name }));
  };

  return (
    <ComposerToolbarSelect
      icon={
        current ? (
          <WorkspaceIcon
            id={current.id}
            emoji={current.iconEmoji}
            version={current.iconVersion}
            className="size-3.5 border-0"
          />
        ) : (
          <LayoutGrid className="size-3.5 shrink-0 text-muted-foreground" />
        )
      }
      label={current ? current.name : t('taskInput.selectWorkspace')}
      title={
        current
          ? `${t('taskInput.workspaceBadge')}：${current.name}`
          : t('taskInput.selectWorkspace')
      }
      fullLabel={fullLabel}
    >
      <DropdownMenuLabel className="px-2 py-1.5 text-xs font-medium text-muted-foreground">
        {t('taskInput.switchWorkspace')}
      </DropdownMenuLabel>
      <DropdownMenuSeparator />
      {installedWorkspaces.map((workspace) => (
        <DropdownMenuItem
          key={workspace.id}
          onSelect={() => switchTo(workspace.id, workspace.name)}
          className="gap-2.5 px-2 py-1.5 focus:text-inherit"
        >
          <WorkspaceIcon
            id={workspace.id}
            emoji={workspace.iconEmoji}
            version={workspace.iconVersion}
            className="size-4 border-0"
          />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-sm leading-tight">{workspace.name}</span>
            <span className="truncate text-[11px] leading-tight text-muted-foreground">
              {workspace.description}
            </span>
          </div>
          {workspace.id === currentWorkspaceId && (
            <CheckCircle2 className="ml-auto size-4 shrink-0 fill-primary text-primary-foreground" />
          )}
        </DropdownMenuItem>
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuItem
        onSelect={() => navigate('/plugins?tab=workspace')}
        className="gap-2.5 px-2 py-1.5 text-sm"
      >
        <Settings2 className="size-4 shrink-0 text-muted-foreground" />
        <span>{t('taskInput.manageWorkspaces')}</span>
      </DropdownMenuItem>
    </ComposerToolbarSelect>
  );
}
