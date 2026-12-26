// UI/WebUI/src/components/side-chat/CloseSideChatModal.tsx
// 关闭侧边对话确认弹窗：复用项目既有 Dialog；文案、按钮顺序、焦点与禁止关闭方式严格按 PRD。

import { useEffect } from 'react';

import { useStore } from '../../store';
import { Button } from '../ui/Button';
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '../ui/Dialog';

export function CloseSideChatModal() {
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
    <Dialog open={open}>
      <DialogContent
        size="sm"
        className="h-auto max-h-[90dvh]"
        data-testid="close-side-chat-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="close-side-chat-modal-title"
        onEscapeKeyDown={(e) => e.preventDefault()}
        onPointerDownOutside={(e) => e.preventDefault()}
        onInteractOutside={(e) => e.preventDefault()}
      >
        <DialogHeader showCloseButton={false}>
          <DialogTitle id="close-side-chat-modal-title">是否保留对话记录</DialogTitle>
        </DialogHeader>
        <DialogFooter className="flex-col">
          <Button type="button" autoFocus data-testid="keep-button" onClick={handleKeep}>
            保留
          </Button>
          <Button
            type="button"
            variant="outline"
            data-testid="discard-button"
            onClick={handleDiscard}
          >
            不保留
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
