// UI/WebUI/src/components/shared/TabShortcutRail.tsx
// 右侧快捷工具栏：竖直图标栏，一键展开右侧面板并打开/切换对应标签页，或触发侧边对话入口。
// 顺序/分组与右侧面板「开始」页共用 panel-shortcuts.ts（分组间渲染分隔线）；移动端不渲染（右侧面板走 Sheet）。

import { Fragment } from 'react';
import { useTranslation } from 'react-i18next';

import { cn } from '../../lib/utils';
import type { SidebarTabType } from '../../types/api';
import { PANEL_SHORTCUT_GROUPS, type PanelShortcutType } from './panel-shortcuts';

interface TabShortcutRailProps {
  /** 当前活跃标签类型（用于高亮对应图标；file / start 不匹配任何图标，侧边对话激活时高亮侧边对话图标） */
  activeType?: SidebarTabType;
  /** 点击图标：面板类打开或切换到对应类型标签；侧边对话由宿主执行新建/聚焦草稿逻辑 */
  onOpen: (type: PanelShortcutType, titleKey: string) => void;
}

export function TabShortcutRail({ activeType, onOpen }: TabShortcutRailProps) {
  const { t } = useTranslation();
  return (
    <nav
      aria-label={t('task.tabShortcuts')}
      className="flex flex-col items-center gap-0.5 rounded-2xl border border-border bg-card/60 p-1 shadow-sm"
    >
      {PANEL_SHORTCUT_GROUPS.map((group, groupIndex) => (
        <Fragment key={groupIndex}>
          {group.map(({ type, titleKey, fixedLabel, Icon }) => {
            const active = activeType === type;
            const label = fixedLabel ?? (titleKey ? t(titleKey) : type);
            return (
              <button
                key={type}
                type="button"
                title={label}
                aria-label={label}
                aria-current={active ? 'true' : undefined}
                data-testid={type === 'sidechat' ? 'side-chat-entry-button' : undefined}
                onClick={() => onOpen(type, titleKey ?? fixedLabel ?? '')}
                className={cn(
                  'flex size-9 cursor-pointer items-center justify-center rounded-xl transition-colors',
                  active
                    ? 'bg-muted text-foreground'
                    : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground',
                )}
              >
                <Icon className="size-[18px]" strokeWidth={1.75} />
              </button>
            );
          })}
          {groupIndex < PANEL_SHORTCUT_GROUPS.length - 1 && (
            <div
              role="separator"
              aria-orientation="horizontal"
              className="my-0.5 h-px w-5 shrink-0 bg-border"
            />
          )}
        </Fragment>
      ))}
    </nav>
  );
}
