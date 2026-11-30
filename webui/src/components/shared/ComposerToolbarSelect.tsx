// webui/src/components/shared/ComposerToolbarSelect.tsx
// 发送框底部工具条统一选择器：权限切换、文件夹切换、工作台切换共用。
// 触发器与下拉菜单规格保持一致，避免各入口维护独立样式。

import type { ReactNode } from 'react';
import { ChevronDown } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';

export function ComposerToolbarSelect({
  icon,
  label,
  title,
  fullLabel = true,
  children,
  contentClassName,
}: {
  icon: ReactNode;
  label: string;
  title: string;
  fullLabel?: boolean;
  children: ReactNode;
  contentClassName?: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Badge
          variant="secondary"
          className="min-w-0 shrink cursor-pointer gap-1 h-7 rounded-[min(var(--radius-md),12px)] border border-border bg-transparent px-3 py-1 font-normal [&>svg]:size-3.5"
          title={title}
        >
          {icon}
          <span
            className={cn(
              'min-w-0 flex-1 truncate whitespace-nowrap',
              !fullLabel && 'hidden sm:inline',
            )}
          >
            {label}
          </span>
          <ChevronDown className="size-3 shrink-0 opacity-70" />
        </Badge>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        sideOffset={6}
        collisionPadding={8}
        className={cn('min-w-[18rem] p-1', contentClassName)}
      >
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
