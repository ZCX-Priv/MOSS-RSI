// webui/src/components/shared/WorkspaceIcon.tsx
// 工作台图标：优先加载 /api/workspaces/:id/icon（3D PNG），失败回退 emoji。
// 圆形裁切，统一用于市场卡片、安装页、输入框徽标与 @ token。

import { useState } from 'react';
import { cn } from '@/lib/utils';
import { workspaceIconUrl } from '../../api/http';

export function WorkspaceIcon({
  id,
  emoji,
  version,
  className,
}: {
  id: string;
  emoji?: string;
  version?: number;
  className?: string;
}) {
  const src = workspaceIconUrl(id, version);
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const failed = !src || failedSrc === src;

  return (
    <div
      className={cn(
        'relative flex shrink-0 items-center justify-center overflow-hidden rounded-full border border-border bg-gradient-to-br from-muted to-muted/30',
        className ?? 'size-11',
      )}
    >
      {failed ? (
        <span className="select-none text-xl leading-none">{emoji || '🗂️'}</span>
      ) : (
        <img
          src={src}
          alt=""
          decoding="async"
          className="absolute inset-0 size-full object-cover"
          onError={() => setFailedSrc(src)}
        />
      )}
    </div>
  );
}
