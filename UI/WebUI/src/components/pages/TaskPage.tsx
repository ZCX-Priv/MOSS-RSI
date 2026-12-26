// UI/WebUI/src/components/pages/TaskPage.tsx
// 任务页：主对话始终在主区域（MainTaskPanel）；侧边对话在右侧边栏标签中呈现
// （由 MainTaskPanel 的右侧边栏渲染 SideChatPanel，不再切换主任务区内容）。
// 关闭确认弹窗在所有任务页路由下保持挂载。

import { useParams } from 'react-router-dom';

import type { OverlayType } from '../../types';
import { CloseSideChatModal } from '../side-chat/CloseSideChatModal';
import { MainTaskPanel } from './MainTaskPanel';

interface TaskPageProps {
  onOpenOverlay?: (overlay: OverlayType) => void;
}

export function TaskPage({ onOpenOverlay }: TaskPageProps) {
  const { taskId = '' } = useParams<{ taskId: string }>();
  return (
    <>
      <MainTaskPanel sessionId={taskId} onOpenOverlay={onOpenOverlay} />
      <CloseSideChatModal />
    </>
  );
}
