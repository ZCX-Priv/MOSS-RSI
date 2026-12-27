// UI/WebUI/src/components/side-chat/CloseSideChatModal.tsx
// 关闭侧边对话确认弹窗：复用 AlertDialog 视觉结构（与 ConfirmDialog 一致）；
// 文案、按钮顺序、焦点与禁止关闭方式严格按 PRD。

import { InfoIcon } from 'lucide-react';
import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';

import { useStore } from '../../store';
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../ui/AlertDialog';
import { Button } from '../ui/Button';

export function CloseSideChatModal() {
  const { t } = useTranslation();
  const closeConfirmSideChatId = useStore((s) => s.closeConfirmSideChatId);
  const sideChatsByParent = useStore((s) => s.sideChatsByParent);
  const tasks = useStore((s) => s.tasks);
  const keepSideChat = useStore((s) => s.keepSideChat);
  const deleteSideChat = useStore((s) => s.deleteSideChat);

  let targetOpen = false;
  if (closeConfirmSideChatId) {
    let found = false;
    for (const list of Object.values(sideChatsByParent)) {
      const target = list.find((sc) => sc.id === closeConfirmSideChatId);
      if (target) {
        found = true;
        targetOpen = target.status === 'open';
        break;
      }
    }
    if (!found) {
      for (const task of tasks) {
        const target = (task.sideChats ?? []).find((sc) => sc.id === closeConfirmSideChatId);
        if (target) {
          targetOpen = target.status === 'open';
          break;
        }
      }
    }
  }
  const open = Boolean(closeConfirmSideChatId && targetOpen);

  // 打开时焦点置于「保留」按钮（Radix 焦点域 + 显式聚焦双保险）
  useEffect(() => {
    if (!open) return;
    const raf = requestAnimationFrame(() => {
      const btn = document.querySelector<HTMLButtonElement>('[data-testid="keep-button"]');
      btn?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [open]);

  const handleKeep = () => {
    if (!closeConfirmSideChatId) return;
    keepSideChat(closeConfirmSideChatId);
  };
  const handleDiscard = () => {
    if (!closeConfirmSideChatId) return;
    deleteSideChat(closeConfirmSideChatId);
  };

  return (
    <AlertDialog open={open} onOpenChange={() => {}}>
      <AlertDialogContent
        size="md"
        data-testid="close-side-chat-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="close-side-chat-modal-title"
        onEscapeKeyDown={(e) => e.preventDefault()}
      >
        <AlertDialogHeader>
          <div className="flex items-start gap-3">
            <InfoIcon className="size-5 shrink-0 translate-y-0.5 text-primary-strong" />
            <div className="flex min-w-0 flex-1 flex-col gap-1">
              <AlertDialogTitle id="close-side-chat-modal-title">
                {t('sideChat.keepTitle')}
              </AlertDialogTitle>
              <AlertDialogDescription>{t('sideChat.keepDescription')}</AlertDialogDescription>
            </div>
          </div>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <Button type="button" autoFocus data-testid="keep-button" onClick={handleKeep}>
            {t('sideChat.keep')}
          </Button>
          <Button
            type="button"
            variant="outline"
            data-testid="discard-button"
            onClick={handleDiscard}
          >
            {t('sideChat.discard')}
          </Button>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
