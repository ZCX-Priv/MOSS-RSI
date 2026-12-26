// UI/WebUI/src/components/side-chat/SideChatSubList.tsx
// 左侧主对话展开后的子条目列表：按 createdAt 升序、缩进 + 左侧层级线体现从属。

import type { SideChatMeta } from '../../types/api';

interface SideChatSubListProps {
  sideChats: SideChatMeta[];
  onOpen: (sideChat: SideChatMeta) => void;
}

export function SideChatSubList({ sideChats, onOpen }: SideChatSubListProps) {
  const sorted = [...(Array.isArray(sideChats) ? sideChats : [])].sort(
    (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
  );
  return (
    <ul className="ml-3 mt-0.5 flex flex-col gap-0.5 border-l border-border pl-3">
      {sorted.map((sideChat) => (
        <li key={sideChat.id}>
          <button
            type="button"
            data-testid={`side-chat-subitem-${sideChat.id}`}
            onClick={() => onOpen(sideChat)}
            className="flex h-7 w-full min-w-0 items-center rounded-md px-2 text-left text-xs text-muted-foreground transition-colors hover:bg-sidebar-accent-hover hover:text-sidebar-accent-foreground"
            title={sideChat.title || '侧边对话'}
          >
            <span className="truncate">{sideChat.title || '侧边对话'}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
