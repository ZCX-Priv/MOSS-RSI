// UI/ServerUI/src/hooks/useTheme.ts
import { useCallback, useEffect, useRef, useState } from 'react';

import { runThemeTransition, type ThemeTransitionOrigin } from '../lib/theme-transition';

export type ThemeMode = 'light' | 'dark' | 'system';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'moss.serverui.theme';

function isThemeMode(value: unknown): value is ThemeMode {
  return value === 'light' || value === 'dark' || value === 'system';
}

function readStoredMode(): ThemeMode {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return isThemeMode(raw) ? raw : 'light';
  } catch {
    return 'light';
  }
}

function resolveTheme(mode: ThemeMode): ResolvedTheme {
  if (mode === 'system') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return mode;
}

export function useTheme(): {
  mode: ThemeMode;
  resolved: ResolvedTheme;
  setMode: (mode: ThemeMode, origin?: ThemeTransitionOrigin) => void;
  toggle: (origin?: ThemeTransitionOrigin) => void;
} {
  const [mode, setModeState] = useState<ThemeMode>(readStoredMode);
  const [resolved, setResolved] = useState<ResolvedTheme>(() => resolveTheme(readStoredMode()));
  const originRef = useRef<ThemeTransitionOrigin | undefined>(undefined);
  const lastResolvedRef = useRef<ResolvedTheme>(resolved);

  useEffect(() => {
    const next = resolveTheme(mode);
    if (next === lastResolvedRef.current) {
      // 同色切换（如 system→light 且系统本就是浅色）：无需动画，直接同步
      setResolved(next);
      document.documentElement.dataset.theme = next;
      originRef.current = undefined;
    } else {
      lastResolvedRef.current = next;
      const origin = originRef.current;
      originRef.current = undefined;
      runThemeTransition(() => {
        setResolved(next);
        document.documentElement.dataset.theme = next;
      }, origin);
    }
    try {
      window.localStorage.setItem(STORAGE_KEY, mode);
    } catch {
      // 本地存储不可用时忽略
    }
    if (mode !== 'system') return;
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const onChange = (): void => {
      const systemNext: ResolvedTheme = media.matches ? 'dark' : 'light';
      if (systemNext === lastResolvedRef.current) return;
      lastResolvedRef.current = systemNext;
      runThemeTransition(() => {
        setResolved(systemNext);
        document.documentElement.dataset.theme = systemNext;
      });
    };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, [mode]);

  const setMode = useCallback((next: ThemeMode, origin?: ThemeTransitionOrigin) => {
    originRef.current = origin;
    setModeState(next);
  }, []);

  const toggle = useCallback(
    (origin?: ThemeTransitionOrigin) => {
      const current = resolveTheme(mode);
      setMode(current === 'dark' ? 'light' : 'dark', origin);
    },
    [mode, setMode],
  );

  return { mode, resolved, setMode, toggle };
}
