// webui/src/components/shared/PluginDetailLayout.tsx
// 插件/工作台详情页共用布局：页面壳、头部卡、内容卡、加载态、未找到态。

import type { ReactNode } from 'react';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export function DetailPageShell({
  title,
  backTo,
  backLabel,
  children,
}: {
  title: string;
  backTo: string;
  backLabel: string;
  children: ReactNode;
}) {
  const navigate = useNavigate();
  return (
    <div className="flex flex-1 flex-col overflow-hidden">
      <div className="hidden items-center justify-between gap-4 px-6 py-4 md:flex">
        <div className="flex flex-col gap-1">
          <Button
            variant="ghost"
            size="xs"
            className="-ml-1.5 w-fit gap-1 px-1.5 text-xs text-muted-foreground"
            onClick={() => navigate(backTo)}
          >
            <ArrowLeft className="size-3" />
            {backLabel}
          </Button>
          <h1 className="text-xl font-semibold text-foreground">{title}</h1>
        </div>
      </div>

      <div className="flex-1 overflow-auto px-6 pb-8 pt-2 md:pt-0">
        <div className="flex flex-col gap-4">{children}</div>
      </div>
    </div>
  );
}

export function DetailHeaderCard({
  icon,
  title,
  badges,
  description,
  meta,
  actions,
  children,
}: {
  icon: ReactNode;
  title: string;
  badges?: ReactNode;
  description?: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  children?: ReactNode;
}) {
  return (
    <Card className="flex flex-col gap-4 p-4">
      <div className="flex flex-wrap items-start gap-3">
        {icon}
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-base font-semibold text-foreground">{title}</h2>
            {badges}
          </div>
          {description !== undefined && description !== null && description !== '' && (
            <p className="text-sm text-muted-foreground">{description}</p>
          )}
          {meta}
        </div>
        {actions && <div className="flex shrink-0 items-center gap-2">{actions}</div>}
      </div>
      {children}
    </Card>
  );
}

export function DetailSectionCard({
  children,
  className,
}: {
  children: ReactNode;
  className?: string;
}) {
  return <Card className={cn('flex flex-col gap-3 p-4', className)}>{children}</Card>;
}

export function DetailLoading() {
  return (
    <div className="flex justify-center py-16">
      <Loader2 className="size-5 animate-spin text-muted-foreground" />
    </div>
  );
}

export function DetailNotFound({ backTo }: { backTo: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-sm text-muted-foreground">
      <span>{t('plugins.detailNotFound')}</span>
      <Button variant="outline" size="sm" onClick={() => navigate(backTo)}>
        {t('plugins.detailBack')}
      </Button>
    </div>
  );
}
