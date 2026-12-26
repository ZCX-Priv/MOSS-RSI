// UI/ServerUI/src/components/layout/Titlebar.tsx
// ServerUI 自绘顶栏（与 GUI 同款 32px 窗口顶栏）：左侧 HTML 菜单（文件/编辑/查看），
// 右侧由原生 titleBarOverlay 提供最小化/最大化/关闭按钮；主题切换时同步原生窗口按钮颜色。
// 仅在 Electron ServerUI 窗口（window.mossServerUi 存在）渲染；浏览器访问 /server-ui/ 不显示。

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { type ServerUiAction, serverUiBridge } from '../../bridge/server-ui-bridge';
import { startServerUiChromeSync } from '../../lib/window-chrome';

type ServerUiMenuId = 'file' | 'edit' | 'view';

interface ServerUiMenuItem {
  id: string;
  separator?: false;
  label: string;
  shortcut?: string;
  action: ServerUiAction;
}

interface ServerUiSeparator {
  id: string;
  separator: true;
}

type ServerUiMenuEntry = ServerUiMenuItem | ServerUiSeparator;

interface ServerUiMenuDefinition {
  id: ServerUiMenuId;
  label: string;
  items: ServerUiMenuEntry[];
}

const MENUS: ServerUiMenuDefinition[] = [
  {
    id: 'file',
    label: '文件(F)',
    items: [
      { id: 'open-data-dir', label: '打开数据目录', action: 'open-data-dir' },
      { id: 'open-logs', label: '打开日志目录', action: 'open-logs' },
      { id: 'sep-file-1', separator: true },
      { id: 'quit', label: '退出', shortcut: 'Ctrl+Q', action: 'quit' },
    ],
  },
  {
    id: 'edit',
    label: '编辑(E)',
    items: [
      { id: 'undo', label: '撤销', shortcut: 'Ctrl+Z', action: 'edit-undo' },
      { id: 'redo', label: '恢复', shortcut: 'Ctrl+Y', action: 'edit-redo' },
      { id: 'sep-edit-1', separator: true },
      { id: 'cut', label: '剪切', shortcut: 'Ctrl+X', action: 'edit-cut' },
      { id: 'copy', label: '复制', shortcut: 'Ctrl+C', action: 'edit-copy' },
      { id: 'paste', label: '粘贴', shortcut: 'Ctrl+V', action: 'edit-paste' },
    ],
  },
  {
    id: 'view',
    label: '查看(V)',
    items: [
      { id: 'fullscreen', label: '全屏', shortcut: 'F11', action: 'view-fullscreen' },
      { id: 'sep-view-1', separator: true },
      { id: 'zoom-in', label: '放大', shortcut: 'Ctrl+=', action: 'view-zoom-in' },
      { id: 'zoom-out', label: '缩小', shortcut: 'Ctrl+-', action: 'view-zoom-out' },
      { id: 'zoom-reset', label: '重置缩放', shortcut: 'Ctrl+0', action: 'view-zoom-reset' },
      { id: 'sep-view-2', separator: true },
      {
        id: 'toggle-devtools',
        label: '切换开发人员工具',
        shortcut: 'Ctrl+Shift+I',
        action: 'toggle-devtools',
      },
    ],
  },
];

function isActionable(entry: ServerUiMenuEntry): entry is ServerUiMenuItem {
  return entry.separator !== true;
}

function shortcutTokens(label: string, isMac: boolean): ReactNode {
  const normalized = isMac
    ? label.replace('Ctrl', '⌘').replace('Shift', '⇧').replace('Alt', '⌥')
    : label;
  const tokens = normalized.split('+').filter(Boolean);
  return tokens.map((token, index) => (
    <span key={`${token}-${index}`} className="serverui-kbd-wrap">
      {index > 0 && <span className="serverui-kbd-plus">+</span>}
      <kbd className="serverui-kbd">{token}</kbd>
    </span>
  ));
}

export function Titlebar() {
  const [openMenu, setOpenMenu] = useState<ServerUiMenuId | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const headerRef = useRef<HTMLElement | null>(null);
  const isMac = useMemo(() => {
    try {
      return serverUiBridge?.getInfo().platform === 'darwin';
    } catch {
      return false;
    }
  }, []);

  useEffect(() => {
    if (!serverUiBridge) return;
    const stopSync = startServerUiChromeSync();
    return () => stopSync();
  }, []);

  const executeAction = useCallback((action: ServerUiAction) => {
    setOpenMenu(null);
    setActiveIndex(-1);
    serverUiBridge?.runAction(action);
  }, []);

  // 点击菜单外部 / 窗口失焦 → 关闭菜单
  useEffect(() => {
    if (!openMenu) return;
    const onPointerDown = (event: PointerEvent): void => {
      const header = headerRef.current;
      if (header && event.target instanceof Node && header.contains(event.target)) return;
      setOpenMenu(null);
      setActiveIndex(-1);
    };
    const onWindowBlur = (): void => {
      setOpenMenu(null);
      setActiveIndex(-1);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [openMenu]);

  // 菜单打开时的键盘导航
  useEffect(() => {
    if (!openMenu) return;
    const definition = MENUS.find((menu) => menu.id === openMenu);
    if (!definition) return;
    const actionable = definition.items.filter(isActionable);
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setOpenMenu(null);
        setActiveIndex(-1);
        return;
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        if (actionable.length === 0) return;
        event.preventDefault();
        setActiveIndex((prev) => {
          const delta = event.key === 'ArrowDown' ? 1 : -1;
          if (prev < 0) return event.key === 'ArrowDown' ? 0 : actionable.length - 1;
          return (prev + delta + actionable.length) % actionable.length;
        });
        return;
      }
      if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
        event.preventDefault();
        const index = MENUS.findIndex((menu) => menu.id === openMenu);
        const delta = event.key === 'ArrowRight' ? 1 : -1;
        const next = MENUS[(index + delta + MENUS.length) % MENUS.length];
        if (next) {
          setOpenMenu(next.id);
          setActiveIndex(0);
        }
        return;
      }
      if (event.key === 'Enter') {
        const item = actionable[activeIndex];
        if (item) {
          event.preventDefault();
          executeAction(item.action);
        }
      }
    };
    document.addEventListener('keydown', onKeyDown, true);
    return () => document.removeEventListener('keydown', onKeyDown, true);
  }, [openMenu, activeIndex, executeAction]);

  if (!serverUiBridge) return null;

  const openMenuAt = (id: ServerUiMenuId): void => {
    setOpenMenu(id);
    setActiveIndex(-1);
  };
  const toggleMenu = (id: ServerUiMenuId): void => {
    if (openMenu === id) {
      setOpenMenu(null);
      setActiveIndex(-1);
    } else {
      openMenuAt(id);
    }
  };

  const renderPanel = (menuId: ServerUiMenuId): ReactNode => {
    const definition = MENUS.find((menu) => menu.id === menuId);
    if (!definition) return null;
    const actionable = definition.items.filter(isActionable);
    let actionIndex = -1;
    return (
      <div role="menu" aria-label={definition.label} className="serverui-menu-panel">
        {definition.items.map((entry) => {
          if (!isActionable(entry)) {
            return <div key={entry.id} role="separator" className="serverui-menu-separator" />;
          }
          actionIndex += 1;
          const currentIndex = actionIndex;
          const active = currentIndex === activeIndex;
          return (
            <button
              key={entry.id}
              type="button"
              role="menuitem"
              onClick={() => executeAction(entry.action)}
              onMouseEnter={() => setActiveIndex(currentIndex)}
              className={`serverui-menu-item${active ? ' active' : ''}`}
            >
              <span className="serverui-menu-label">{entry.label}</span>
              {entry.shortcut && (
                <span className="serverui-menu-shortcut">
                  {shortcutTokens(entry.shortcut, isMac)}
                </span>
              )}
            </button>
          );
        })}
      </div>
    );
  };

  return (
    <header
      ref={headerRef}
      data-serverui-titlebar
      className={`serverui-titlebar${isMac ? ' serverui-titlebar--mac' : ''}`}
    >
      <div className="serverui-titlebar-inner">
        <nav role="menubar" aria-label="应用菜单" className="serverui-menubar">
          {MENUS.map((menu) => {
            const open = openMenu === menu.id;
            return (
              <div key={menu.id} className="serverui-menu-root">
                <button
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={open}
                  onClick={() => toggleMenu(menu.id)}
                  onMouseEnter={() => {
                    if (openMenu && openMenu !== menu.id) openMenuAt(menu.id);
                  }}
                  className={`serverui-menu-trigger${open ? ' open' : ''}`}
                >
                  {menu.label}
                </button>
                {open && renderPanel(menu.id)}
              </div>
            );
          })}
        </nav>
      </div>
    </header>
  );
}
