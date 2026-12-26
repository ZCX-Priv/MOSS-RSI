// UI/TUI/src/components/side-panel/useSidePanel.ts
/**
 * useSidePanel：用一个 hook 实现整个侧边面板控制器（设计文档
 * §16.5——Chat.tsx 只增加一次 hook 调用、一行键盘委托
 * 和一个 runCommand 分支）。
 *
 * 状态划分：
 * - splitEnabled / open / ratio / panels 位于模块级实时
 *   store（tuiDisplayPrefs）中，使 /settings、配置文件 和按键开关都
 *   写入同一处，且布局在 channel 版本递增之前重渲染；
 * - focus / zoom / activePanelId 是 Chat 会话的 React state（它们从不
 *   持久化：重启后打开第一个启用的面板，焦点在 chat）。
 *
 * 键盘优先级（v2.1 约定）：Chat 的模态守卫（approval /
 * question / dialog / fullscreen 场景）最先运行，然后是该控制器的
 * 全局快捷键（sidePanel、sidePanelZoom——两者都聚焦），接着——当
 * 焦点位于右列时——活动面板自己的按键（Phase 3
 * 派发器），最后是下方的主机回退（面板切换、缩放、
 * resize、Esc）。普通 Ctrl 组合键穿透给 Chat，使 interrupt /
 * exit / redraw 在面板中仍可用；编辑面板优先拒绝修饰键，粘贴属于
 * 可见的面板列。
 */
import React from 'react';

import { actionMatches } from '../../lib/keymap';
import {
  applySidePanelOpen,
  applySidePanelRatio,
  getHiddenTemporarySidePanels,
  getSidePanelOpen,
  getSidePanelPanels,
  getSidePanelRatio,
  getSidePanelSplitEnabled,
  resolveSidePanelIds,
  SIDE_PANEL_ID_PATTERN,
  subscribeHiddenTemporarySidePanels,
  subscribeSidePanelOpen,
  subscribeSidePanelPanels,
  subscribeSidePanelRatio,
  subscribeSidePanelSplitEnabled,
} from '../../tui-display-prefs';
import {
  canSplit,
  nudgeRatio,
  RESIZE_STEP_COLUMNS,
  resolveSidePanelGeometry,
  resolveSplit,
  type SidePanelSplit,
} from './dimensions';
import { panelBridgeRequests, panelBridgeState } from './panel-bridge';
import { panelStore } from './panel-store';
import type { SidePanelKeyFlags, SidePanelRuntime } from './types';

export type { SidePanelKeyFlags } from './types';

export type SidePanelFocus = 'chat' | 'panel';

interface UseSidePanelOptions {
  /** PageMargin 之后的内容宽度（即 Chat 的 useTerminalSize 所报告的）。 */
  readonly columns: number;
  readonly fullscreen: boolean;
  /** 全屏草稿编辑器覆盖整页：强制折叠。 */
  readonly editorOpen: boolean;
}

interface SidePanelKeyEventLike {
  stopImmediatePropagation?: () => void;
}

export interface SidePanelController {
  /** 解析后的分栏，或聊天占满全宽时为 null。 */
  readonly geometry: SidePanelSplit | null;
  readonly split: boolean;
  readonly chatColumns: number;
  readonly panelColumns: number;
  /** 分割当前是否可能渲染（设置 + 宽度 + 模式）。 */
  readonly splitAvailable: boolean;
  readonly open: boolean;
  readonly zoom: boolean;
  readonly focus: SidePanelFocus;
  readonly activePanelId: string | undefined;
  readonly enabledPanelIds: readonly string[];
  /** 键盘分发与 Panel 注册的接缝（PanelHost / usePanelInput 用）。 */
  readonly runtime: SidePanelRuntime;
  focusChat: () => void;
  focusPanel: () => void;
  /** Ctrl+B 智能三态：关闭 → 打开+聚焦；聊天 → 面板；面板 → 关闭。 */
  toggleSmart: () => void;
  /** /panel 开关：普通的打开/关闭（关闭时焦点返回聊天）。 */
  toggleOpen: () => void;
  toggleZoom: () => void;
  nudge: (deltaColumns: number) => void;
  /** 以单元格设置可见聊天宽度，不影响缩放并保留焦点。 */
  resize: (chatColumns: number) => void;
  openPanel: (id: string, opts?: { readonly focus?: boolean }) => void;
  /** /panel 命令分发器；false = 未知参数。 */
  command: (raw: string) => boolean;
  /** 键盘入口（见文件头部的优先级约定）。 */
  handleKey: (input: string, key: SidePanelKeyFlags, event?: SidePanelKeyEventLike) => boolean;
}

function useLive<T>(subscribe: (listener: () => void) => () => void, get: () => T): T {
  return React.useSyncExternalStore(subscribe, get);
}

export function useSidePanel(options: UseSidePanelOptions): SidePanelController {
  const { columns, fullscreen, editorOpen } = options;
  const splitEnabled = useLive(subscribeSidePanelSplitEnabled, getSidePanelSplitEnabled);
  const openSetting = useLive(subscribeSidePanelOpen, getSidePanelOpen);
  const ratio = useLive(subscribeSidePanelRatio, getSidePanelRatio);
  const panelsCsv = useLive(subscribeSidePanelPanels, getSidePanelPanels);
  // 启用集合中属于注册表的那一半（`sidePanel.panels: '*'`）。订阅
  // 到 panelStore，而是暴露 id 字符串快照：徽章/提示事件也会
  // 重建 store 的数组标识，而每次增量的 Chat 重渲染会
  // 纯属浪费——拼接后的字符串只在面板注册或
  // 取消注册。
  const registeredCsv = React.useSyncExternalStore(panelStore.subscribe, () =>
    panelStore
      .list()
      .map((entry) => entry.definition.id)
      .join(','),
  );
  // 本次运行隐藏的临时面板（`/settings` 在那里切换它们，
  // 不在存储值中）：一个冻结数组，其引用只在
  // 集合如此，因此它是有效快照。
  const hiddenTemporaryIds = React.useSyncExternalStore(
    subscribeHiddenTemporarySidePanels,
    getHiddenTemporarySidePanels,
  );
  const [focus, setFocus] = React.useState<SidePanelFocus>('chat');
  const [zoom, setZoom] = React.useState(false);
  const [activeIdState, setActiveIdState] = React.useState<string | undefined>(undefined);

  // Panel 键盘分发器（v2.1：活动 Panel 的业务键先吃，宿主回退键兜底）。
  // 稳定引用：注册表本身放 ref，runtime 对象在整个会话期不变。
  const inputHandlersRef = React.useRef(
    new Map<
      string,
      {
        handler: Parameters<SidePanelRuntime['registerInput']>[1];
        enabled: boolean;
        editsText: boolean | (() => boolean);
      }
    >(),
  );
  const runtime = React.useMemo<SidePanelRuntime>(
    () => ({
      registerInput: (panelId, handler, enabled, editsText = false) => {
        inputHandlersRef.current.set(panelId, { handler, enabled, editsText });
        return () => {
          if (inputHandlersRef.current.get(panelId)?.handler === handler) {
            inputHandlersRef.current.delete(panelId);
          }
        };
      },
      dispatchKey: (panelId, input, key, editingOnly = false) => {
        const entry = inputHandlersRef.current.get(panelId);
        if (entry === undefined || !entry.enabled) return false;
        if (
          editingOnly &&
          !(typeof entry.editsText === 'function' ? entry.editsText() : entry.editsText)
        )
          return false;
        return entry.handler(input, key) === true;
      },
    }),
    [],
  );

  // 启用集合的单一推导，供 PanelBar、/panel、
  // 数字键、桥接准入和 /settings：存储值加上
  // 活动注册表（issue #1662）。
  const enabledPanelIds = React.useMemo(
    () =>
      resolveSidePanelIds(
        panelsCsv,
        registeredCsv === '' ? [] : registeredCsv.split(','),
        hiddenTemporaryIds,
      ),
    [panelsCsv, registeredCsv, hiddenTemporaryIds],
  );
  // 稳定的回调（桥接订阅仅挂载一次）读取
  // 通过此 ref 获取最新的启用集合，而不是捕获它。
  const enabledIdsRef = React.useRef(enabledPanelIds);
  enabledIdsRef.current = enabledPanelIds;
  const activePanelId =
    activeIdState !== undefined && enabledPanelIds.includes(activeIdState)
      ? activeIdState
      : enabledPanelIds[0];

  const splitAvailable = fullscreen && !editorOpen && splitEnabled && canSplit(columns);
  const open = openSetting && splitAvailable;
  const geometry = React.useMemo(
    () => resolveSidePanelGeometry({ columns, open, zoom, ratio }),
    [columns, open, zoom, ratio],
  );
  const split = geometry !== null;
  const chatColumns = geometry?.chat ?? columns;
  const panelColumns = geometry?.panel ?? 0;

  const focusChat = React.useCallback(() => setFocus('chat'), []);
  const focusPanel = React.useCallback(() => setFocus('panel'), []);

  const toggleSmart = React.useCallback(() => {
    if (!splitAvailable) return;
    if (!getSidePanelOpen()) {
      applySidePanelOpen(true);
      setFocus('panel');
      return;
    }
    if (focus === 'chat') {
      setFocus('panel');
      return;
    }
    applySidePanelOpen(false);
    setFocus('chat');
  }, [splitAvailable, focus]);

  const toggleOpen = React.useCallback(() => {
    const next = !getSidePanelOpen();
    applySidePanelOpen(next);
    if (!next) setFocus('chat');
  }, []);

  const toggleZoom = React.useCallback(() => {
    setZoom((previous) => !previous);
  }, []);

  const nudge = React.useCallback(
    (deltaColumns: number) => {
      applySidePanelRatio(nudgeRatio(columns, getSidePanelRatio(), deltaColumns));
    },
    [columns],
  );

  const resize = React.useCallback(
    (chatWidth: number) => {
      if (!split) return;
      // 编码单元格的中点，使 resolveSplit 的下限不会丢失
      // 列因浮点取整，包括在任一下限处。
      const next = resolveSplit(columns, (chatWidth + 0.5) / columns);
      applySidePanelRatio((next.chat + 0.5) / columns);
      setZoom(false);
    },
    [columns, split],
  );

  const openPanel = React.useCallback((id: string, opts?: { readonly focus?: boolean }) => {
    if (!enabledIdsRef.current.includes(id)) return;
    setActiveIdState(id);
    applySidePanelOpen(true);
    if (opts?.focus !== false) setFocus('panel');
  }, []);

  const cyclePanel = React.useCallback(
    (delta: number) => {
      const ids = enabledIdsRef.current;
      if (ids.length === 0) return;
      const current =
        activeIdState !== undefined && ids.includes(activeIdState) ? activeIdState : ids[0]!;
      const index = ids.indexOf(current);
      const next = ids[(index + delta + ids.length) % ids.length]!;
      setActiveIdState(next);
    },
    [activeIdState],
  );

  const command = React.useCallback(
    (raw: string): boolean => {
      const arg = raw.trim().toLowerCase();
      if (arg === '') {
        if (!splitAvailable) return false;
        applySidePanelOpen(true);
        setFocus('panel');
        return true;
      }
      if (arg === 'toggle') {
        toggleOpen();
        return true;
      }
      if (arg === 'focus') {
        if (!splitAvailable) return false;
        applySidePanelOpen(true);
        setFocus('panel');
        return true;
      }
      if (arg === 'zoom') {
        if (!splitAvailable) return false;
        applySidePanelOpen(true);
        setZoom((previous) => !previous);
        return true;
      }
      if (SIDE_PANEL_ID_PATTERN.test(arg) && enabledIdsRef.current.includes(arg)) {
        if (!splitAvailable) return false;
        setActiveIdState(arg);
        applySidePanelOpen(true);
        setFocus('panel');
        return true;
      }
      return false;
    },
    [splitAvailable, toggleOpen],
  );

  const handleKey = React.useCallback(
    (input: string, key: SidePanelKeyFlags, event?: SidePanelKeyEventLike): boolean => {
      const stop = () => event?.stopImmediatePropagation?.();
      if (actionMatches('sidePanel', input, key)) {
        if (!splitAvailable) return false;
        toggleSmart();
        stop();
        return true;
      }
      if (actionMatches('sidePanelZoom', input, key)) {
        if (!split) return false;
        toggleZoom();
        stop();
        return true;
      }
      if (focus !== 'panel') return false;
      // 分栏渲染时粘贴先给活动 Panel（btw composer 能接），它不接也必须吞掉——否则键继续
      // 漏给仍处于 active 的主输入框（issue #1767）。分栏没渲染时（编辑器
      // 展开 / 窄屏）不拦：PanelHost 已卸载、dispatchKey 必然落空，可见的
      // 输入框只有主输入框/全屏编辑器。
      if (split && actionMatches('paste', input, key)) {
        if (activePanelId !== undefined) runtime.dispatchKey(activePanelId, input, key);
        stop();
        return true;
      }
      // 仅可见文本编辑器可在 Chat 的……之前消费修饰键
      // 全局处理器。其未处理的中断/退出/重绘键仍会透传。
      const modified =
        key.ctrl === true || key.super === true || (key.meta === true && key.escape !== true);
      if (
        split &&
        modified &&
        activePanelId !== undefined &&
        runtime.dispatchKey(activePanelId, input, key, true)
      ) {
        stop();
        return true;
      }
      // 面板聚焦时的按键。Ctrl/Alt 组合键透传给 Chat
      // （中断、退出、重绘和其他全局操作继续工作
      // 来自面板）；普通按键是面板表面自身的。Esc 是
      // 例外：此 ink 将孤立的 ESC 报告为 { escape, meta }，因此
      // meta 透传不得认领它——Esc 属于面板
      // 首先（Detail → Dashboard），然后到宿主回退（→ chat）。
      if (key.ctrl === true || (key.meta === true && key.escape !== true)) return false;
      // v2.1 第一棒：活动 Panel 的业务键优先（Subagent Detail 的 ←/→ 翻页、
      // Esc 返回 Dashboard 都先由它自己决定）；它没吃才轮到宿主回退键。
      if (activePanelId !== undefined && runtime.dispatchKey(activePanelId, input, key)) {
        stop();
        return true;
      }
      if (key.escape === true) {
        setFocus('chat');
        stop();
        return true;
      }
      if (key.leftArrow === true || input === '[') {
        cyclePanel(-1);
        stop();
        return true;
      }
      if (key.rightArrow === true || input === ']') {
        cyclePanel(1);
        stop();
        return true;
      }
      if (input === 'z') {
        toggleZoom();
        stop();
        return true;
      }
      if (input === '+' || input === '=') {
        nudge(-RESIZE_STEP_COLUMNS);
        stop();
        return true;
      }
      if (input === '-' || input === '_') {
        nudge(RESIZE_STEP_COLUMNS);
        stop();
        return true;
      }
      if (input >= '1' && input <= '9') {
        const ids = enabledIdsRef.current;
        const target = ids[Number.parseInt(input, 10) - 1];
        if (target !== undefined) setActiveIdState(target);
        stop();
        return true;
      }
      // 其他所有普通按键：被吞掉 — 右列拥有
      // 聚焦时的键盘输入（Phase 3 会先分发给活动面板）。
      stop();
      return true;
    },
    [
      splitAvailable,
      split,
      focus,
      activePanelId,
      runtime,
      toggleSmart,
      toggleZoom,
      cyclePanel,
      nudge,
    ],
  );

  // ctx.tuiPanels 的 UI 通道（设计文档 §18.2）：bridge 只在 Chat 挂载期间
  // 有消费者（open() 无消费者时向插件返回 false）；请求在本地启用集合里
  // 裁决，state 回写供服务侧 close()/focus() 判断当前 active。
  React.useEffect(() => {
    panelBridgeRequests.attach();
    return () => {
      panelBridgeRequests.detach();
    };
  }, []);
  const bridgeViewRef = React.useRef({
    open,
    activePanelId,
    enabledPanelIds,
    splitAvailable,
    openPanel,
  });
  bridgeViewRef.current = { open, activePanelId, enabledPanelIds, splitAvailable, openPanel };
  React.useEffect(
    () =>
      panelBridgeRequests.subscribe((request) => {
        const view = bridgeViewRef.current;
        if (request.kind === 'open') {
          // 未启用的 Panel（含已撤下的注册）直接忽略——open() 的布尔返回
          // 只承诺请求已送达活的 Chat 控制器。
          if (!view.enabledPanelIds.includes(request.id)) return;
          if (!view.splitAvailable) return;
          view.openPanel(request.id, { focus: true });
          return;
        }
        if (request.kind === 'focus') {
          if (view.open && view.activePanelId === request.id) setFocus('panel');
          return;
        }
        if (view.activePanelId === request.id) {
          applySidePanelOpen(false);
          setFocus('chat');
        }
      }),
    [],
  );
  React.useEffect(() => {
    panelBridgeState.set({ open, activePanelId, focus });
  }, [open, activePanelId, focus]);

  return {
    geometry,
    split,
    chatColumns,
    panelColumns,
    splitAvailable,
    open,
    zoom,
    focus,
    activePanelId,
    enabledPanelIds,
    runtime,
    focusChat,
    focusPanel,
    toggleSmart,
    toggleOpen,
    toggleZoom,
    nudge,
    resize,
    openPanel,
    command,
    handleKey,
  };
}
