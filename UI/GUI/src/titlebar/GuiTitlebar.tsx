// UI/GUI/src/titlebar/GuiTitlebar.tsx
// GUI 窗口自定义顶栏：
// - 左侧 HTML 自绘菜单栏（文件 / 编辑 / 查看 / 帮助），右侧由原生 titleBarOverlay 提供窗口控制按钮；
// - 颜色全部取自界面语义变量（--sidebar / --sidebar-foreground / --sidebar-accent-hover / --popover）；
// - 主题切换时同步原生窗口按钮颜色（syncGuiWindowChrome），即时无延迟。

import './titlebar.css';

import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';

import type { GuiAction } from '../bridge/gui';
import {
  getGuiBridge,
  getGuiPlatform,
  handleGuiThemeTransition,
  runMainGuiAction,
  syncGuiWindowChrome,
} from '../bridge/gui-bridge';
import {
  GUI_MENUS,
  type GuiActionableItem,
  type GuiMenuId,
  isActionableItem,
  isRendererGuiAction,
} from './menus';
import { parseShortcutLabel } from './shortcuts';

export interface GuiTitlebarProps {
  /** 渲染进程自行执行的菜单/快捷键动作（新建任务、打开文件夹、设置、关于） */
  onRendererAction: (action: GuiAction) => void;
  className?: string;
}

function renderShortcutTokens(label: string, isMac: boolean): ReactNode {
  const tokens = parseShortcutLabel(label, isMac);
  return tokens.map((token, index) => (
    <Fragment key={`${token}-${index}`}>
      {index > 0 && <span className="text-muted-foreground/70">+</span>}
      <kbd className="inline-flex h-[18px] min-w-[18px] items-center justify-center rounded-[4px] border border-border bg-muted/60 px-1 font-sans text-[11px] leading-none text-muted-foreground">
        {token}
      </kbd>
    </Fragment>
  ));
}

export function GuiTitlebar({ onRendererAction, className }: GuiTitlebarProps) {
  const { t } = useTranslation();
  const [openMenu, setOpenMenu] = useState<GuiMenuId | null>(null);
  const [activeIndex, setActiveIndex] = useState(-1);
  const headerRef = useRef<HTMLElement | null>(null);
  const triggerRefs = useRef<Record<GuiMenuId, HTMLButtonElement | null>>({
    file: null,
    edit: null,
    view: null,
    help: null,
  });

  const platform = useMemo(() => getGuiPlatform(), []);
  const isMac = platform === 'darwin';

  const executeAction = useCallback(
    (action: GuiAction) => {
      setOpenMenu(null);
      setActiveIndex(-1);
      if (isRendererGuiAction(action)) {
        onRendererAction(action);
        return;
      }
      runMainGuiAction(action);
    },
    [onRendererAction],
  );

  // 主题/外观变化 → 同步原生窗口按钮颜色与窗口底色（主题过渡期间按同一时长平滑补间）
  useEffect(() => {
    document.documentElement.dataset.guiReady = 'true';
    let raf = 0;
    const scheduleSync = (): void => {
      if (raf) return;
      raf = window.requestAnimationFrame(() => {
        raf = 0;
        syncGuiWindowChrome();
      });
    };
    const onThemeTransition = (event: Event): void => {
      handleGuiThemeTransition((event as CustomEvent<unknown>).detail);
    };
    scheduleSync();
    window.addEventListener('moss:appearance-changed', scheduleSync);
    window.addEventListener('moss:theme-transition', onThemeTransition);
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    mql.addEventListener('change', scheduleSync);
    const observer = new MutationObserver(scheduleSync);
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style'],
    });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
      window.removeEventListener('moss:appearance-changed', scheduleSync);
      window.removeEventListener('moss:theme-transition', onThemeTransition);
      mql.removeEventListener('change', scheduleSync);
      observer.disconnect();
      delete document.documentElement.dataset.guiReady;
    };
  }, []);

  // 主进程快捷键触发的渲染端动作（新建任务 / 打开文件夹 / 设置 / 关于）
  useEffect(() => {
    const bridge = getGuiBridge();
    if (!bridge?.onMenuAction) return;
    return bridge.onMenuAction((action) => {
      if (isRendererGuiAction(action)) onRendererAction(action);
    });
  }, [onRendererAction]);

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

  // 菜单打开时的键盘导航：上下选择、左右切换菜单、Enter 执行、Esc 关闭
  useEffect(() => {
    if (!openMenu) return;
    const definition = GUI_MENUS.find((menu) => menu.id === openMenu);
    if (!definition) return;
    const actionable = definition.items.filter(isActionableItem);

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
        const index = GUI_MENUS.findIndex((menu) => menu.id === openMenu);
        const delta = event.key === 'ArrowRight' ? 1 : -1;
        const next = GUI_MENUS[(index + delta + GUI_MENUS.length) % GUI_MENUS.length];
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

  const bridge = getGuiBridge();
  if (!bridge) return null;

  const openMenuAt = (id: GuiMenuId): void => {
    setOpenMenu(id);
    setActiveIndex(-1);
  };

  const toggleMenu = (id: GuiMenuId): void => {
    if (openMenu === id) {
      setOpenMenu(null);
      setActiveIndex(-1);
    } else {
      openMenuAt(id);
    }
  };

  const renderPanel = (menuId: GuiMenuId): ReactNode => {
    const definition = GUI_MENUS.find((menu) => menu.id === menuId);
    if (!definition) return null;
    const actionable = definition.items.filter(isActionableItem);
    let actionIndex = -1;

    return (
      <div
        role="menu"
        aria-label={t(definition.labelKey)}
        className="gui-menu-panel absolute left-0 top-full z-[120] min-w-[220px] rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-[0_8px_24px_rgba(0,0,0,0.28)]"
      >
        {definition.items.map((item) => {
          if (!isActionableItem(item)) {
            return <div key={item.id} role="separator" className="my-1 h-px bg-border" />;
          }
          actionIndex += 1;
          const currentIndex = actionIndex;
          const active = currentIndex === activeIndex;
          return (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              onClick={() => executeAction(item.action)}
              onMouseEnter={() => setActiveIndex(currentIndex)}
              className={`flex h-8 w-full items-center justify-between gap-6 rounded-md px-2.5 text-left text-[13px] leading-none outline-none transition-colors ${
                active
                  ? 'bg-sidebar-accent-hover text-popover-foreground'
                  : 'text-popover-foreground hover:bg-sidebar-accent-hover'
              }`}
            >
              <span className="whitespace-nowrap">{t(item.labelKey)}</span>
              {item.shortcut && (
                <span className="flex shrink-0 items-center gap-1 text-[11px] text-muted-foreground">
                  {renderShortcutTokens(item.shortcut, isMac)}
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
      data-gui-titlebar
      className={`gui-titlebar relative z-[110] flex w-full shrink-0 select-none bg-sidebar text-sidebar-foreground${
        isMac ? ' gui-titlebar--mac' : ''
      }${className ? ` ${className}` : ''}`}
    >
      <div className="gui-titlebar-inner flex h-full items-stretch">
        <nav
          role="menubar"
          aria-label={t('gui.menuBarLabel')}
          className="flex h-full items-stretch pl-1"
        >
          {GUI_MENUS.map((menu) => {
            const open = openMenu === menu.id;
            return (
              <div key={menu.id} className="relative flex items-stretch">
                <button
                  ref={(node) => {
                    triggerRefs.current[menu.id] = node;
                  }}
                  type="button"
                  role="menuitem"
                  aria-haspopup="menu"
                  aria-expanded={open}
                  onClick={() => toggleMenu(menu.id)}
                  onMouseEnter={() => {
                    if (openMenu && openMenu !== menu.id) openMenuAt(menu.id);
                  }}
                  className={`gui-menu-trigger flex h-full items-center px-2.5 text-[12px] leading-none outline-none transition-colors ${
                    open
                      ? 'bg-sidebar-accent text-sidebar-foreground'
                      : 'text-sidebar-foreground/75 hover:bg-sidebar-accent-hover hover:text-sidebar-foreground focus-visible:bg-sidebar-accent-hover focus-visible:text-sidebar-foreground'
                  }`}
                >
                  {t(menu.labelKey)}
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

export type { GuiActionableItem };
