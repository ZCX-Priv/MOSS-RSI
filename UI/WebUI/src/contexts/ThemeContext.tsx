// UI/WebUI/src/contexts/ThemeContext.tsx
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from 'react';

import { applyAppearanceToDom } from '../lib/appearance';
import { idbGetSync, idbSet } from '../lib/idb';
import { runThemeTransition, type ThemeTransitionOrigin } from '../lib/theme-transition';
import { useStore } from '../store';

type ThemeMode = 'light' | 'dark' | 'system';
type ResolvedTheme = 'light' | 'dark';

interface ThemeContextValue {
  mode: ThemeMode;
  resolvedTheme: ResolvedTheme;
  setMode: (mode: ThemeMode, origin?: ThemeTransitionOrigin) => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

const STORAGE_KEY = 'moss-theme';
/** localStorage 快照 key：供 index.html boot 骨架首帧同步判定主题（IndexedDB 是异步的，boot 阶段读不到） */
const THEME_SNAPSHOT_KEY = 'moss-theme-fast';

function getSystemTheme(): ResolvedTheme {
  return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
}

function getInitialMode(): ThemeMode {
  const stored = idbGetSync<ThemeMode>(STORAGE_KEY);
  if (stored === 'light' || stored === 'dark' || stored === 'system') {
    return stored;
  }
  return 'system';
}

function resolveTheme(mode: ThemeMode): ResolvedTheme {
  return mode === 'system' ? getSystemTheme() : mode;
}

/**
 * 同步应用实际亮暗模式到 DOM：
 * 1) 切 <html> 的 dark class；
 * 2) 立即按目标模式重算 --palette-* 等外观变量。
 * 必须在 View Transition 捕获新快照前同步完成，否则新快照仍是旧模式色卡，
 * 动画结束后 React 副作用补写变量时会二次跳色（过渡不连贯）。
 */
function applyResolvedThemeToDom(resolved: ResolvedTheme): void {
  document.documentElement.classList.toggle('dark', resolved === 'dark');
  applyAppearanceToDom(useStore.getState(), resolved);
}

export function ThemeProvider({ children }: { children: ReactNode }) {
  const [mode, setModeState] = useState<ThemeMode>(getInitialMode);
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    resolveTheme(getInitialMode()),
  );
  // 最近一次手动切换的扩散圆心（点击坐标）；系统自动切换无需设置
  const originRef = useRef<ThemeTransitionOrigin | undefined>(undefined);
  // 上一次实际应用的主题色，用于判断是否同色切换（同色时跳过动画）
  const lastResolvedRef = useRef<ResolvedTheme>(resolvedTheme);

  // 当 mode 变化时，同步 DOM 与 resolvedTheme（圆形扩散揭示动画）
  useEffect(() => {
    const resolved = resolveTheme(mode);
    if (resolved === lastResolvedRef.current) {
      // 同色切换（如 system→light 且系统本就是浅色）：无需动画，直接同步
      setResolvedTheme(resolved);
      applyResolvedThemeToDom(resolved);
      originRef.current = undefined;
      return;
    }
    lastResolvedRef.current = resolved;
    const origin = originRef.current;
    // 圆心仅对本次切换生效，消费后清空避免残留
    originRef.current = undefined;
    runThemeTransition(() => {
      setResolvedTheme(resolved);
      applyResolvedThemeToDom(resolved);
    }, origin);
  }, [mode]);

  // 跟随系统模式：监听系统主题变化
  useEffect(() => {
    if (mode !== 'system') return;
    const mql = window.matchMedia('(prefers-color-scheme: dark)');
    const handler = (e: MediaQueryListEvent) => {
      const resolved: ResolvedTheme = e.matches ? 'dark' : 'light';
      lastResolvedRef.current = resolved;
      runThemeTransition(() => {
        setResolvedTheme(resolved);
        applyResolvedThemeToDom(resolved);
      });
    };
    mql.addEventListener('change', handler);
    return () => mql.removeEventListener('change', handler);
  }, [mode]);

  const setMode = useCallback((newMode: ThemeMode, origin?: ThemeTransitionOrigin) => {
    originRef.current = origin;
    setModeState(newMode);
    void idbSet(STORAGE_KEY, newMode);
    // 同步写 localStorage 快照：供下次启动时 boot 骨架首帧判定主题
    try {
      localStorage.setItem(THEME_SNAPSHOT_KEY, newMode);
    } catch {
      // 快照写失败不影响主题切换
    }
  }, []);

  return (
    <ThemeContext.Provider value={{ mode, resolvedTheme, setMode }}>
      {children}
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const ctx = useContext(ThemeContext);
  if (!ctx) {
    throw new Error('useTheme must be used within ThemeProvider');
  }
  return ctx;
}
