// UI/GUI/src/titlebar/menus.ts
// GUI 顶栏菜单定义（文件 / 编辑 / 查看 / 帮助）：文案走 i18n，动作名与主进程保持一致。

import type { GuiAction } from '../bridge/gui';

export type GuiMenuId = 'file' | 'edit' | 'view' | 'help';

export interface GuiActionableItem {
  id: string;
  separator?: false;
  labelKey: string;
  shortcut?: string;
  action: GuiAction;
}

interface GuiSeparatorItem {
  id: string;
  separator: true;
}

export type GuiMenuItem = GuiActionableItem | GuiSeparatorItem;

export interface GuiMenuDefinition {
  id: GuiMenuId;
  labelKey: string;
  items: GuiMenuItem[];
}

/** 渲染进程自行执行（页面路由/任务状态）的动作；其余动作经 IPC 由主进程执行。 */
export const GUI_RENDERER_ACTIONS: ReadonlySet<GuiAction> = new Set<GuiAction>([
  'new-task',
  'open-folder',
  'settings',
  'about',
]);

export function isRendererGuiAction(action: string): action is GuiAction {
  return GUI_RENDERER_ACTIONS.has(action as GuiAction);
}

export function isActionableItem(item: GuiMenuItem): item is GuiActionableItem {
  return item.separator !== true;
}

export const GUI_MENUS: GuiMenuDefinition[] = [
  {
    id: 'file',
    labelKey: 'gui.menus.file',
    items: [
      { id: 'new-task', labelKey: 'gui.items.newTask', shortcut: 'Ctrl+N', action: 'new-task' },
      {
        id: 'new-window',
        labelKey: 'gui.items.newWindow',
        shortcut: 'Ctrl+Shift+N',
        action: 'new-window',
      },
      {
        id: 'open-folder',
        labelKey: 'gui.items.openFolder',
        shortcut: 'Ctrl+O',
        action: 'open-folder',
      },
      { id: 'sep-file-1', separator: true },
      { id: 'open-data-dir', labelKey: 'gui.items.openDataDir', action: 'open-data-dir' },
      { id: 'open-logs', labelKey: 'gui.items.openLogs', action: 'open-logs' },
      { id: 'sep-file-2', separator: true },
      { id: 'settings', labelKey: 'gui.items.settings', shortcut: 'Ctrl+,', action: 'settings' },
      { id: 'sep-file-3', separator: true },
      {
        id: 'close-window',
        labelKey: 'gui.items.closeWindow',
        shortcut: 'Ctrl+W',
        action: 'close-window',
      },
      { id: 'quit', labelKey: 'gui.items.quit', shortcut: 'Ctrl+Q', action: 'quit' },
    ],
  },
  {
    id: 'edit',
    labelKey: 'gui.menus.edit',
    items: [
      { id: 'undo', labelKey: 'gui.items.undo', shortcut: 'Ctrl+Z', action: 'edit-undo' },
      { id: 'redo', labelKey: 'gui.items.redo', shortcut: 'Ctrl+Y', action: 'edit-redo' },
      { id: 'sep-edit-1', separator: true },
      { id: 'cut', labelKey: 'gui.items.cut', shortcut: 'Ctrl+X', action: 'edit-cut' },
      { id: 'copy', labelKey: 'gui.items.copy', shortcut: 'Ctrl+C', action: 'edit-copy' },
      { id: 'paste', labelKey: 'gui.items.paste', shortcut: 'Ctrl+V', action: 'edit-paste' },
    ],
  },
  {
    id: 'view',
    labelKey: 'gui.menus.view',
    items: [
      {
        id: 'fullscreen',
        labelKey: 'gui.items.fullscreen',
        shortcut: 'F11',
        action: 'view-fullscreen',
      },
      { id: 'sep-view-1', separator: true },
      { id: 'zoom-in', labelKey: 'gui.items.zoomIn', shortcut: 'Ctrl+=', action: 'view-zoom-in' },
      {
        id: 'zoom-out',
        labelKey: 'gui.items.zoomOut',
        shortcut: 'Ctrl+-',
        action: 'view-zoom-out',
      },
      {
        id: 'zoom-reset',
        labelKey: 'gui.items.zoomReset',
        shortcut: 'Ctrl+NumPad0',
        action: 'view-zoom-reset',
      },
    ],
  },
  {
    id: 'help',
    labelKey: 'gui.menus.help',
    items: [
      {
        id: 'toggle-devtools',
        labelKey: 'gui.items.toggleDevTools',
        shortcut: 'Ctrl+Shift+I',
        action: 'toggle-devtools',
      },
      { id: 'sep-help-1', separator: true },
      { id: 'about', labelKey: 'gui.items.about', action: 'about' },
    ],
  },
];
