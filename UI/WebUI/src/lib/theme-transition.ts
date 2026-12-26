// UI/WebUI/src/lib/theme-transition.ts
// 主题切换过渡：基于 View Transitions API 的圆形扩散揭示。
//
// 原理：startViewTransition 对新旧主题各截一张快照，过渡发生在合成器层
//（两层纹理混合，成本与 DOM 规模无关）。相比对所有元素强制 0.3s 颜色过渡
//（background/box-shadow/color 均为 paint 属性，无法 GPU 合成，大 DOM 掉帧）
// 更高效，且能对渐变背景平滑过渡。
//
// 视觉：新主题从 origin（点击处，缺省视口中心）以圆形 clip-path 扩散铺满全屏。
// 尊重系统"减弱动态效果"偏好：命中 reduce 时直接执行 applyTheme 瞬切。
//
// 事件：动画路径下派发 window 事件 moss:theme-transition（start/reveal/end），
// GUI 顶栏据此同步顶栏色与图标符号色，并让揭示波前抵达控件区时切换符号色。

/** 圆形扩散的原点（视口坐标） */
export interface ThemeTransitionOrigin {
  x: number;
  y: number;
}

/** 主题过渡事件名：GUI 顶栏监听以驱动原生窗口控制栏颜色补间 */
export const THEME_TRANSITION_EVENT = 'moss:theme-transition';

/** 扩散动画时长：原生窗口控制栏颜色补间与页面圆形揭示共用 */
export const THEME_TRANSITION_DURATION_MS = 500;

/** 主题过渡事件负载：start（开始）→ reveal（揭示动画真正开始）→ end（结束） */
export interface ThemeTransitionEventDetail {
  phase: 'start' | 'reveal' | 'end';
  id: number;
  durationMs: number;
  /** 圆形揭示圆心（仅 reveal 携带；GUI 用于计算原生控件符号色切换时机） */
  origin?: ThemeTransitionOrigin;
  /** 圆形揭示终态半径（仅 reveal 携带，视口 CSS px） */
  radius?: number;
}

/** 过渡自增 id：快速连续切换时用于区分新旧过渡的 start/end */
let transitionSequence = 0;

/** 校验并钳制圆心坐标：非法或缺失时回退视口中心 */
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
 * 以圆形扩散过渡执行主题变更。
 * @param applyTheme 实际切换主题的回调（改 data-theme / store 状态与外观变量），
 *                   必须在回调内同步完成变更，才能被捕获进"新主题"快照
 * @param origin 扩散原点，缺省为视口中心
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
  // 终态半径 = 原点到视口最远角的距离，保证圆形恰好铺满整个视口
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
  // 兜底：异常情况下（ready/finished 均未触发）也要结束过渡，避免 GUI 顶栏停留在补间状态；
  // 预留过渡 ready 首帧与动画收尾的时间，正常路径由 animation.finished 触发 end
  fallbackTimer = setTimeout(finish, durationMs + 400);

  const transition = document.startViewTransition(applyTheme);
  transition.ready
    .then(() => {
      // 对"新主题"快照伪元素做 clip-path 圆形揭示；旧快照静止垫底
      //（默认交叉淡化已在 global.css 中关闭，动画由此处全权驱动）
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
      // 快照就绪、揭示动画真正开始的同一时刻通知 GUI：原生窗口控制栏颜色补间从此处起跑，
      // 避免提前（点击瞬间）或滞后（快照捕获阻塞主线程）导致与页面动画不同步
      dispatchThemeTransition({ phase: 'reveal', id, durationMs, origin: { x, y }, radius });
      animation.finished.then(finish, finish);
    })
    // 连续快速切换时上一轮过渡被 skip，ready 会 reject，属正常流程
    .catch(finish);
}
