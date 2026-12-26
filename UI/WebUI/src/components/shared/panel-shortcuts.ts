// UI/WebUI/src/components/shared/panel-shortcuts.ts
// 右侧竖栏（TabShortcutRail）与右侧面板「开始」页（StartPanel）共用的入口配置。
// 唯一事实来源：两者按同一分组、同一顺序渲染，分组之间渲染分隔线，避免顺序再次漂移。

import type { LucideIcon } from 'lucide-react';
import {
  Bot,
  FileDiff,
  Folder,
  List,
  MessageCircleMore,
  SquareMousePointer,
  Terminal,
} from 'lucide-react';

import type { SidebarTabType } from '../../types/api';

/** 可通过右侧竖栏 / 开始页打开或触发的入口类型（不含 start / file） */
export type PanelShortcutType = Exclude<SidebarTabType, 'start' | 'file'>;

export interface PanelShortcutItem {
  type: PanelShortcutType;
  /** 标题 i18n key；设置了 fixedLabel 时不使用 */
  titleKey?: string;
  /** 固定文案（不参与 i18n；侧边对话按 PRD 锁定「侧边对话」） */
  fixedLabel?: string;
  /** 开始页描述文案 i18n key */
  descKey: string;
  Icon: LucideIcon;
}

/**
 * 统一分组顺序（用户确认）：
 * 任务摘要 → 侧边对话 ┃ 文件 → 终端 → 电脑 ┃ 智能体 → 文件变更
 */
export const PANEL_SHORTCUT_GROUPS: readonly (readonly PanelShortcutItem[])[] = [
  [
    {
      type: 'summary',
      titleKey: 'task.taskSummary',
      descKey: 'start.summaryDesc',
      Icon: List,
    },
    {
      type: 'sidechat',
      fixedLabel: '侧边对话',
      descKey: 'start.sideChatDesc',
      Icon: MessageCircleMore,
    },
  ],
  [
    {
      type: 'files',
      titleKey: 'task.files',
      descKey: 'start.filesDesc',
      Icon: Folder,
    },
    {
      type: 'terminal',
      titleKey: 'terminal.title',
      descKey: 'start.terminalDesc',
      Icon: Terminal,
    },
    {
      type: 'computer',
      titleKey: 'computer.title',
      descKey: 'start.computerDesc',
      Icon: SquareMousePointer,
    },
  ],
  [
    {
      type: 'agents',
      titleKey: 'task.agents',
      descKey: 'start.agentsDesc',
      Icon: Bot,
    },
    {
      type: 'changes',
      titleKey: 'task.fileChanges',
      descKey: 'start.changesDesc',
      Icon: FileDiff,
    },
  ],
];
