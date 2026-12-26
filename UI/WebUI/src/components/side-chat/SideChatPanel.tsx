// UI/WebUI/src/components/side-chat/SideChatPanel.tsx
// 侧边对话面板（右侧边栏 sidechat 标签内容）：直接 import 并渲染主任务区同一个 MainTaskPanel（禁止平行实现）。
// 自身按 sideChatId 订阅元数据，不依赖外层订阅/传递消息，避免与主对话互相级联重渲。
// - 草稿态（draft=true，未发送首条消息）：MainTaskPanel 空白态（sessionId="" + composerKey=预分配 id，
//   输入草稿按 id 隔离；不落库、不写左侧列表）；首条消息发送时 ensure 创建 → commitSideChat → sendMessage(activate:false)。
// - 正式态：MainTaskPanel 渲染 sessionId=sideChatId 的会话（与主对话共享同一套消息/流式/工具/输入能力）。

import { memo, useCallback, useRef } from 'react';

import { useTask } from '../../hooks/useTask';
import { deleteSideChatRemote, ensureSideChatCreated } from '../../lib/side-chat';
import { useStore } from '../../store';
import type { OverlayType } from '../../types';
import { MainTaskPanel } from '../pages/MainTaskPanel';

const DEFAULT_SIDE_CHAT_TITLE = '侧边对话';

interface SideChatPanelProps {
  /** 所属主对话 id（右侧边栏按该会话隔离标签） */
  parentId: string;
  /** 侧边对话 id（草稿态为预分配 id，尚未落库） */
  sideChatId: string;
  /** 是否草稿态（未发送首条消息） */
  draft: boolean;
  onOpenOverlay?: (overlay: OverlayType) => void;
}

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

export const SideChatPanel = memo(function SideChatPanel({
  parentId,
  sideChatId,
  draft,
  onOpenOverlay,
}: SideChatPanelProps) {
  // 仅订阅本侧边对话元数据（消息/生成态由内部 MainTaskPanel 按 sessionId 自行订阅）
  const meta = useStore((s) => {
    const list =
      s.sideChatsByParent[parentId] ?? s.tasks.find((task) => task.id === parentId)?.sideChats;
    return list?.find((sc) => sc.id === sideChatId) ?? null;
  });
  const commitSideChat = useStore((s) => s.commitSideChat);
  const setSending = useStore((s) => s.setSending);
  const { sendMessage } = useTask();
  const draftBusyRef = useRef(false);

  /** 草稿态发送：先确保后端隐藏任务/会话存在（幂等）→ 本地落库 meta → 以非活跃会话方式发送 */
  const handleDraftSend = useCallback(
    async (text: string, attachments?: string[]) => {
      if (draftBusyRef.current) return;
      draftBusyRef.current = true;
      // 与 TaskInput 的 isSending 对齐（空白页 key=''）：创建期间禁用重复发送并显示发送态
      setSending('', true);
      try {
        try {
          await ensureSideChatCreated(parentId, sideChatId);
        } catch (err) {
          // 后端暂不可达：不丢弃用户输入，继续本地落库与乐观发送（同新任务失败降级策略）
          console.warn('side chat create failed:', errorMessage(err));
        }
        // 创建在途期间用户可能已关闭草稿标签：此时不落库、不发送，并清理已创建的后端隐藏任务（防孤儿）
        const stillOpen = useStore
          .getState()
          .sidebarTabsBySession[parentId]?.tabs.some(
            (tab) => tab.type === 'sidechat' && tab.sideChatId === sideChatId,
          );
        if (!stillOpen) {
          deleteSideChatRemote(sideChatId);
          return;
        }
        commitSideChat(parentId, sideChatId);
        await sendMessage(text, {
          taskId: sideChatId,
          sessionId: sideChatId,
          activate: false,
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
        });
      } catch (err) {
        console.warn('side chat draft send failed:', errorMessage(err));
      } finally {
        setSending('', false);
        draftBusyRef.current = false;
      }
    },
    [parentId, sideChatId, commitSideChat, sendMessage, setSending],
  );

  /** 正式态发送：若页面刷新后内存持久化标记为空则兜底幂等创建，再发送（不抢占主对话全局活跃指针） */
  const handleFormalSend = useCallback(
    async (text: string, attachments?: string[]) => {
      try {
        try {
          await ensureSideChatCreated(parentId, sideChatId);
        } catch (err) {
          console.warn('side chat ensure failed:', errorMessage(err));
        }
        await sendMessage(text, {
          taskId: sideChatId,
          sessionId: sideChatId,
          activate: false,
          ...(attachments && attachments.length > 0 ? { attachments } : {}),
        });
      } catch (err) {
        console.warn('side chat send failed:', errorMessage(err));
      }
    },
    [parentId, sideChatId, sendMessage],
  );

  const isDraft = draft || !meta;
  const title = meta && meta.title.trim() ? meta.title : DEFAULT_SIDE_CHAT_TITLE;

  return (
    <div
      data-testid="side-chat-panel"
      className="flex min-h-0 flex-1 overflow-hidden bg-background"
    >
      {isDraft ? (
        <MainTaskPanel
          embedded
          sessionId=""
          composerKey={sideChatId}
          parentSessionId={parentId}
          titleOverride={DEFAULT_SIDE_CHAT_TITLE}
          onSendMessageOverride={handleDraftSend}
          onOpenOverlay={onOpenOverlay}
        />
      ) : (
        <MainTaskPanel
          embedded
          sessionId={sideChatId}
          parentSessionId={parentId}
          titleOverride={title}
          onSendMessageOverride={handleFormalSend}
          onOpenOverlay={onOpenOverlay}
        />
      )}
    </div>
  );
});
