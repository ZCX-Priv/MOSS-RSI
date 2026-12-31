// UI/WebUI/src/store/side-chat-ui.test.ts
// 侧边对话 UI 状态单测：首次关闭询问 / 已保留后静默关闭 / 左侧高亮覆盖与右栏联动
// 运行：bun test UI/WebUI/src/store/side-chat-ui.test.ts

import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test';

import type { SidebarTab, SideChatMeta, TaskItem } from '../types/api';

// store/ws 模块在导入期依赖浏览器全局；bun test 下先注入最小 window/document 桩
const browserGlobals = globalThis as unknown as {
  window?: {
    location: { protocol: string; host: string };
    addEventListener: () => void;
    removeEventListener: () => void;
  };
  document?: {
    visibilityState: string;
    addEventListener: () => void;
    removeEventListener: () => void;
  };
};
if (!browserGlobals.window) {
  browserGlobals.window = {
    location: { protocol: 'http:', host: '127.0.0.1:7766' },
    addEventListener: () => {},
    removeEventListener: () => {},
  };
}
if (!browserGlobals.document) {
  browserGlobals.document = {
    visibilityState: 'visible',
    addEventListener: () => {},
    removeEventListener: () => {},
  };
}

const { api } = await import('../api/http');
const { useStore } = await import('./index');

const PARENT_ID = 'parent-1';
const SC_ID = 'sc-1';

const TAB_START: SidebarTab = {
  id: 'tab-start',
  type: 'start',
  title: 'start.title',
  createdAt: 1,
};
const TAB_SC: SidebarTab = {
  id: 'tab-sc',
  type: 'sidechat',
  title: '侧边对话',
  sideChatId: SC_ID,
  createdAt: 2,
};
const TAB_TERMINAL: SidebarTab = {
  id: 'tab-terminal',
  type: 'terminal',
  title: 'terminal.title',
  createdAt: 3,
};

function makeMeta(overrides?: Partial<SideChatMeta>): SideChatMeta {
  return {
    id: SC_ID,
    parentConversationId: PARENT_ID,
    title: '侧边对话',
    status: 'open',
    keepConfirmed: false,
    createdAt: 1000,
    updatedAt: 1000,
    ...overrides,
  };
}

let updateSideChatSpy: ReturnType<typeof spyOn>;

function resetStore(meta: SideChatMeta = makeMeta()): void {
  const parent: TaskItem = {
    id: PARENT_ID,
    title: '主对话',
    groupId: 'default',
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    sideChats: [meta],
  };
  useStore.setState({
    tasks: [parent],
    taskGroups: [],
    activeTaskId: PARENT_ID,
    sideChatsByParent: { [PARENT_ID]: [meta] },
    expandedParentIds: new Set([PARENT_ID]),
    closeConfirmSideChatId: null,
    sidebarMainFocusParentId: null,
    sidebarTabsBySession: {
      [PARENT_ID]: {
        tabs: [TAB_START, TAB_SC, TAB_TERMINAL],
        activeId: TAB_SC.id,
      },
    },
    rightPanelOpenBySession: { [PARENT_ID]: true },
  });
}

beforeEach(() => {
  updateSideChatSpy = spyOn(api, 'updateSideChat').mockResolvedValue({ sideChat: makeMeta() });
  resetStore();
});

afterEach(() => {
  updateSideChatSpy.mockRestore();
});

describe('侧边对话首次关闭询问与 keepConfirmed', () => {
  it('首次关闭弹窗；选择保留后重开仍记住，再次关闭直接保留不弹窗', () => {
    const store = () => useStore.getState();
    store().requestCloseSideChat(SC_ID);
    expect(store().closeConfirmSideChatId).toBe(SC_ID);

    store().keepSideChat(SC_ID);
    expect(store().closeConfirmSideChatId).toBeNull();
    const closed = store().sideChatsByParent[PARENT_ID]?.[0];
    expect(closed?.status).toBe('closed');
    expect(closed?.keepConfirmed).toBe(true);
    expect(updateSideChatSpy).toHaveBeenCalledWith(SC_ID, { status: 'closed' });

    store().openSideChat(SC_ID);
    const reopened = store().sideChatsByParent[PARENT_ID]?.[0];
    expect(reopened?.status).toBe('open');
    // 已确认保留：重开后标记仍为 true
    expect(reopened?.keepConfirmed).toBe(true);
    expect(updateSideChatSpy).toHaveBeenCalledWith(SC_ID, { status: 'open' });

    const callsBefore = updateSideChatSpy.mock.calls.length;
    store().requestCloseSideChat(SC_ID);
    // 不弹窗，直接静默保留
    expect(store().closeConfirmSideChatId).toBeNull();
    const closedAgain = store().sideChatsByParent[PARENT_ID]?.[0];
    expect(closedAgain?.status).toBe('closed');
    expect(closedAgain?.keepConfirmed).toBe(true);
    expect(updateSideChatSpy.mock.calls.length).toBeGreaterThan(callsBefore);
  });

  it('首次关闭尚未确认保留时，重复请求不会覆盖弹窗目标', () => {
    const store = () => useStore.getState();
    resetStore(makeMeta({ id: SC_ID }));
    store().requestCloseSideChat(SC_ID);
    expect(store().closeConfirmSideChatId).toBe(SC_ID);
    store().requestCloseSideChat(SC_ID);
    expect(store().closeConfirmSideChatId).toBe(SC_ID);
  });
});

describe('左侧主条目高亮覆盖与右栏标签联动', () => {
  it('点击主条目设置覆盖；切换右栏标签或再次点击侧边条目清除覆盖', () => {
    const store = () => useStore.getState();

    store().focusMainConversation(PARENT_ID);
    expect(store().sidebarMainFocusParentId).toBe(PARENT_ID);

    // 再次点击当前激活的 sidechat 标签：清除覆盖，跟随即有右栏标签
    store().setActiveSidebarTab(PARENT_ID, TAB_SC.id);
    expect(store().sidebarMainFocusParentId).toBeNull();

    // 切到非 sidechat 标签：清除覆盖（组件推导为主条目高亮）
    store().focusMainConversation(PARENT_ID);
    store().setActiveSidebarTab(PARENT_ID, TAB_TERMINAL.id);
    expect(store().sidebarMainFocusParentId).toBeNull();
    expect(store().sidebarTabsBySession[PARENT_ID]?.activeId).toBe(TAB_TERMINAL.id);

    // 点击左侧侧边对话子条目：清除覆盖，高亮交给激活的 sidechat 子条目
    store().focusMainConversation(PARENT_ID);
    store().openSideChat(SC_ID);
    expect(store().sidebarMainFocusParentId).toBeNull();
    expect(store().sidebarTabsBySession[PARENT_ID]?.activeId).toBe(TAB_SC.id);
  });

  it('删除非激活标签保留覆盖；删除激活标签切换 active 时清除覆盖', () => {
    const store = () => useStore.getState();

    store().focusMainConversation(PARENT_ID);
    // 删除非激活的开始标签：active 仍是 sidechat，主条目覆盖保留
    store().removeSidebarTab(PARENT_ID, TAB_START.id);
    expect(store().sidebarMainFocusParentId).toBe(PARENT_ID);
    expect(store().sidebarTabsBySession[PARENT_ID]?.activeId).toBe(TAB_SC.id);

    // 删除当前激活的 sidechat 标签：active 切换，覆盖清除
    store().removeSidebarTab(PARENT_ID, TAB_SC.id);
    expect(store().sidebarMainFocusParentId).toBeNull();
    expect(store().sidebarTabsBySession[PARENT_ID]?.activeId).toBe(TAB_TERMINAL.id);
  });

  it('保留关闭标签导致 active 切换时清除主条目覆盖', () => {
    const store = () => useStore.getState();
    resetStore(makeMeta({ status: 'closed', keepConfirmed: true }));
    // 重新打开为 open 并确保 active 是 sidechat 标签
    store().openSideChat(SC_ID);
    store().focusMainConversation(PARENT_ID);
    expect(store().sidebarMainFocusParentId).toBe(PARENT_ID);

    store().keepSideChat(SC_ID);
    expect(store().sidebarMainFocusParentId).toBeNull();
    expect(store().closeConfirmSideChatId).toBeNull();
  });
});
