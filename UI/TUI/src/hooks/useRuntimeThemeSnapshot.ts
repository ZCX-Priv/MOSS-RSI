// UI/TUI/src/hooks/useRuntimeThemeSnapshot.ts
import React from 'react';

import type { TuiThemeHost, TuiThemeRegistration } from '../view/themes';

const EMPTY_THEME_SNAPSHOT: readonly TuiThemeRegistration[] = Object.freeze([]);
const subscribeNoThemes =
  (_listener: () => void): (() => void) =>
  () => {};

/**
 * 订阅可选运行时主题宿主，并将其注册快照暴露给 React。
 * 由 ThemeProvider 和 ThemePicker 共享，使两者以相同的回退
 * 观察相同的注册：宿主缺失、`subscribe`/`getSnapshot` 抛异常
 * （结构化宿主、拆除竞态）会降级为空快照，
 * 而不是破坏渲染路径。
 */
export function useRuntimeThemeSnapshot(themeHost?: TuiThemeHost): readonly TuiThemeRegistration[] {
  const subscribeThemes = React.useCallback(
    (listener: () => void): (() => void) => {
      try {
        return themeHost?.subscribe(listener) ?? subscribeNoThemes(listener);
      } catch {
        return subscribeNoThemes(listener);
      }
    },
    [themeHost],
  );
  const getThemeSnapshot = React.useCallback((): readonly TuiThemeRegistration[] => {
    try {
      return themeHost?.getSnapshot() ?? EMPTY_THEME_SNAPSHOT;
    } catch {
      return EMPTY_THEME_SNAPSHOT;
    }
  }, [themeHost]);
  // 运行时注册可能在首次渲染后到达（也可能在
  // 在插件拆卸期间）；使用宿主的稳定快照重绘，而无需
  // 改变静态/无头路径。
  return React.useSyncExternalStore(subscribeThemes, getThemeSnapshot, getThemeSnapshot);
}
