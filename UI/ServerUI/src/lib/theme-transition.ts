// UI/ServerUI/src/lib/theme-transition.ts
// 主题切换过渡：与 WebUI 相同的 View Transitions API 圆形扩散揭示（500ms ease-in-out）。
// 事件契约与 WebUI lib/themeTransition.ts 一致：moss:theme-transition（start/reveal/end），
// ServerUI 顶栏据此同步原生窗口按钮颜色补间与符号色延迟切换。

export interface ThemeTransitionOrigin {
  x: number;
  y: number;
}

export const THEME_TRANSITION_EVENT = 'moss:theme-transition';
export const THEME_TRANSITION_DURATION_MS = 500;

export interface ThemeTransitionEventDetail {
  phase: 'start' | 'reveal' | 'end';
  id: number;
  durationMs: number;
  origin?: ThemeTransitionOrigin;
  radius?: number;
}

let transitionSequence = 0;

function normalizeOrigin(origin?: ThemeTransitionOrigin): ThemeTransitionOrigin {
  const width = window.innerWidth;
  const height = window.innerHeight;
  const clamp = (value: number | undefined, fallback: number, max: number): number => {
    if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
    return Math.min(max, Math.max(0, value));
  };
  return {
    x: clamp(origin?.x, width / 2, width),
    y: clamp(origin?.y, height / 2, height),
  };
}

function dispatchThemeTransition(detail: ThemeTransitionEventDetail): void {
  try {
    window.dispatchEvent(
      new CustomEvent<ThemeTransitionEventDetail>(THEME_TRANSITION_EVENT, { detail }),
    );
  } catch {
    // 环境不支持 CustomEvent 时跳过
  }
}

/**
 * 以圆形扩散过渡执行主题变更；不支持 View Transitions 或用户偏好减弱动效时直接切换。
 */
export function runThemeTransition(applyTheme: () => void, origin?: ThemeTransitionOrigin): void {
  if (
    typeof document === 'undefined' ||
    !document.startViewTransition ||
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  ) {
    applyTheme();
    return;
  }

  const { x, y } = normalizeOrigin(origin);
  const radius = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y),
  );
  const id = ++transitionSequence;
  const durationMs = THEME_TRANSITION_DURATION_MS;

  let ended = false;
  let fallbackTimer: ReturnType<typeof setTimeout> | null = null;
  const finish = (): void => {
    if (ended) return;
    ended = true;
    if (fallbackTimer !== null) {
      clearTimeout(fallbackTimer);
      fallbackTimer = null;
    }
    dispatchThemeTransition({ phase: 'end', id, durationMs });
  };

  dispatchThemeTransition({ phase: 'start', id, durationMs });
  fallbackTimer = setTimeout(finish, durationMs + 400);

  const transition = document.startViewTransition(applyTheme);
  transition.ready
    .then(() => {
      const animation = document.documentElement.animate(
        {
          clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`],
        },
        {
          duration: durationMs,
          easing: 'ease-in-out',
          pseudoElement: '::view-transition-new(root)',
        },
      );
      dispatchThemeTransition({ phase: 'reveal', id, durationMs, origin: { x, y }, radius });
      animation.finished.then(finish, finish);
    })
    .catch(finish);
}
