// UI/WebUI/src/components/side-chat/SideChatSubList.tsx
// 左侧主对话展开后的子条目列表：按 createdAt 升序、缩进 + 左侧层级线体现从属。

import { useLocation } from 'react-router-dom';

import { cn } from '../../lib/utils';
import { useStore } from '../../store';
import type { SideChatMeta } from '../../types/api';

interface SideChatSubListProps {
  sideChats: SideChatMeta[];
  /** 所属父对话（任务）id：用于判定右侧面板当前激活的侧边对话 */
  parentId: string;
  onOpen: (sideChat: SideChatMeta) => void;
}

export function SideChatSubList({ sideChats, parentId, onOpen }: SideChatSubListProps) {
  const { pathname } = useLocation();
  const mainFocusParentId = useStore((s) => s.sidebarMainFocusParentId);
  // 右侧面板当前激活的侧边对话 id（面板关闭 / 激活其它标签时为 null）
  const activeSideChatId = useStore((s) => {
    if (s.sidebarMainFocusParentId === parentId) return null;
    if (!s.rightPanelOpenBySession[parentId]) return null;
    const tabs = s.sidebarTabsBySession[parentId];
    if (!tabs) return null;
    const active = tabs.tabs.find((tab) => tab.id === tabs.activeId);
    return active?.type === 'sidechat' && active.sideChatDraft !== true
      ? (active.sideChatId ?? null)
      : null;
  });
  const sorted = [...(Array.isArray(sideChats) ? sideChats : [])].sort(
    (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
  );
  const onParentRoute = pathname === `/task/${parentId}`;
  return (
    <ul className="ml-3 mt-0.5 flex flex-col gap-0.5 border-l border-border pl-3">
      {sorted.map((sideChat) => {
        const isActive =
          onParentRoute && mainFocusParentId !== parentId && sideChat.id === activeSideChatId;
        return (
          <li key={sideChat.id}>
            <button
              type="button"
              data-testid={`side-chat-subitem-${sideChat.id}`}
              data-active={isActive || undefined}
              aria-current={isActive ? 'true' : undefined}
              onClick={() => onOpen(sideChat)}
              className={cn(
                'flex h-7 w-full min-w-0 items-center rounded-md px-2 text-left text-xs transition-colors',
                isActive
                  ? 'bg-sidebar-accent font-medium text-sidebar-accent-foreground hover:bg-sidebar-accent'
                  : 'text-muted-foreground hover:bg-sidebar-accent-hover hover:text-sidebar-accent-foreground',
              )}
              title={sideChat.title || '侧边对话'}
            >
              <span className="truncate">{sideChat.title || '侧边对话'}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}
