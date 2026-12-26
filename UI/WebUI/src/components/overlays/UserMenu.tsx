// UI/WebUI/src/components/overlays/UserMenu.tsx
import { Settings } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router-dom';

import { SidebarMenuButton, useSidebar } from '../ui/Sidebar';

export function UserMenu() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { isMobile, setOpenMobile } = useSidebar();

  return (
    <SidebarMenuButton
      size="lg"
      className="gap-2"
      tooltip={t('userMenu.settings')}
      onClick={() => {
        if (isMobile) setOpenMobile(false);
        navigate('/settings');
      }}
    >
      <Settings className="size-4" />
      <div className="flex min-w-0 flex-col gap-0 leading-none group-data-[collapsible=icon]:hidden">
        <span className="truncate text-sm font-medium">{t('userMenu.settings')}</span>
      </div>
    </SidebarMenuButton>
  );
}
