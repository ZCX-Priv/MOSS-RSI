// UI/TUI/src/components/design-system/ThemeProvider.tsx
import React, { createContext, useContext, useEffect, useState, useSyncExternalStore } from 'react';

import { brandThemeFor, getActiveBrand, subscribeActiveBrand } from '../../branding';
import { resolveCustomTheme } from '../../custom-theme';
import { useRuntimeThemeSnapshot } from '../../hooks/useRuntimeThemeSnapshot';
import { useApp } from '../../ink/hooks/useApp';
import { useStdin } from '../../ink/hooks/useStdin';
import { instances } from '../../ink/instances';
import { oscColor } from '../../ink/terminal-querier';
import { parseOscColor } from '../../ink/termio/osc';
import { logForDebugging } from '../../lib/debug';
import {
  AUTO_THEME_NAME,
  getAutoThemeBase,
  getTheme,
  isLightThemeActive,
  isThemeAvailable,
  registerCustomThemeResolver,
  setActiveThemeName,
  setAutoThemeBase,
  THEME_NAMES,
} from '../../theme';
import { readThemePref, writeThemePref } from '../../theme-prefs';
import type { TuiThemeHost } from '../../view/themes';

/**
 * 带终端背景自动检测的主题提供者。在没有显式 `theme` prop、没有
 * MOSS_TUI_THEME 覆盖且没有持久化选择（~/.moss/tui/theme.json）时，它会在
 * 首次绘制前查询终端背景色（OSC 11），并在浅色背景上选择 Gentle Mist Blue
 * 的 `light` 调色板，否则选 `dark`。优先级：显式 `theme` prop >
 * MOSS_TUI_THEME（内置、静态或运行时插件名）> 持久化的 `/theme` 选择 >
 * OSC 11 检测。无效的强制名称会告警并跳过，因此检测仍会运行。子节点只在
 * 主题确定后渲染，使第一帧就已携带最终调色板——没有暗→亮闪烁。检测绝不
 * 阻塞启动：忽略 OSC 11 的终端（或 400ms 停滞）回退到 `dark`。解析出的
 * 名称通过 setActiveThemeName() 镜像，供非 React 渲染（markdown 内联代码）
 * 使用。
 *
 * `auto` 伪主题把那次一次性启动检测变成常驻选择：`auto` 在任何主题名
 * 有效的地方都有效（MOSS_TUI_THEME、theme.json、/theme），像未强制路径
 * 一样将首次绘制推迟到检测落定，并在每次运行时切换到 `auto` 时重新查询
 * OSC 11——检测到的基准（light/dark）通过 setAutoThemeBase() 镜像，使
 * getTheme('auto') 能为每个消费者解析它。OSC 11 在跟随系统主题的终端中会
 * 追踪系统主题，因此 `auto` 实际上跟随系统的浅色/深色模式。
 *
 * 该上下文还为运行时 `/theme` 选择器暴露 setTheme()：它校验静态或插件名，
 * 将选择持久化到 ~/.moss/tui/theme.json，并立即热替换调色板（以及模块级
 * 镜像）。消失的插件主题会安全回退，而不会抹掉该请求。
 */

// 静态用户主题（~/.moss/tui/themes/<name>.json）通过此注册表解析，
// 共同服务每个主题化组件及非 React 渲染。
registerCustomThemeResolver(resolveCustomTheme);

type ThemeContextValue = {
  /** 当前主题名称：内置主题、静态 JSON 或运行时插件主题。 */
  theme: string;
  /**
   * `auto` 当前解析到的调色板。它是 context 值的一部分，
   * 因此即使主题名仍为 `auto`，检测到的底色翻转也会重新渲染
   * 消费者（它们通过 getTheme(theme) 重新解析调色板）。
   */
  autoBase: 'light' | 'dark';
  /**
   * 在运行时切换主题。持久化到 ~/.moss/tui/theme.json 并热
   * 替换调色板；名称未知或无法持久化时返回 false。
   */
  setTheme: (name: string) => boolean;
  /**
   * 终端在 UI 背后实际显示的颜色，格式为 `#rrggbb`：
   * 当终端给出响应时取 OSC 11 的答复，否则根据
   * 渲染调色板的明度取白色/黑色。终端图像放置需要它作为
   * 不透明衬底（Sixel 没有 alpha——透明像素必须
   * 合成到某个背景上），它也是背景遮罩
   * 淡入的目标颜色。
   */
  terminalBackground: `#${string}`;
};

const ThemeContext = createContext<ThemeContextValue>({
  theme: 'dark',
  autoBase: 'dark',
  setTheme: () => false,
  terminalBackground: '#000000',
});

/**
 * MOSS_TUI_THEME 跳过终端检测（用于测试、调试）。接受
 * 内置主题、静态 JSON 或运行时插件主题名；无效
 * 值会由调用方发出警告并忽略，回退到检测。
 * 为 /reload 导出，它必须尊重环境变量覆盖的优先级。
 */
export function envThemeOverride(): string | undefined {
  const v = process.env.MOSS_TUI_THEME;
  return v === undefined || v === '' ? undefined : v;
}

/** 本地检测往返通常约 10ms；这仅用于限制病态停滞。 */
const DETECT_TIMEOUT_MS = 400;

/**
 * sRGB 亮度（Rec. 601）。阈值偏向深色：深色终端上的浅色
 * 调色板远不如反向可读，而深色调色板
 * 是检测前的现状。
 */
function isLightBackground(r: number, g: number, b: number): boolean {
  return 0.299 * r + 0.587 * g + 0.114 * b > 140;
}

export function ThemeProvider({
  children,
  theme,
  themeHost,
}: {
  children: React.ReactNode;
  theme?: string;
  /** 可选的运行时主题宿主；在无头/静态嵌入中不存在。 */
  themeHost?: TuiThemeHost;
}): React.ReactNode {
  const runtimeThemeSnapshot = useRuntimeThemeSnapshot(themeHost);
  // 解析在挂载时发生一次：强制链（prop > env >
  // 已持久化）或 null，后者会启用 OSC 11 检测。
  const [forced] = useState<string | undefined>(
    () => theme ?? envThemeOverride() ?? readThemePref(),
  );
  const [forcedValid] = useState<boolean>(() => {
    if (forced === undefined) return false;
    if (isThemeAvailable(forced)) return true;
    console.warn(
      `[moss-tui] theme "${forced}" not found (built-ins: ${AUTO_THEME_NAME}, ${THEME_NAMES.join(', ')}; static ~/.moss/tui/themes/*.json; runtime plugin themes); falling back to auto-detection`,
    );
    return false;
  });
  // `auto`（与未强制路径一样）保持 null 直到检测定型，因此
  // 第一帧已携带检测到的调色板。
  const [active, setActive] = useState<string | null>(
    forcedValid && forced !== AUTO_THEME_NAME ? (forced ?? null) : null,
  );
  // 使用户请求的名称与渲染的回退独立。如果
  // 插件主题消失时，这允许后续注册恢复它，同时
  // 持久化的偏好保持不变。
  const requestedThemeRef = React.useRef<string | undefined>(forced);
  const { internal_querier, isRawModeSupported } = useStdin();
  const { stdout } = useApp();
  /**
   * OSC 11 报告的终端背景色（若有）。它是
   * 背景遮罩将显式颜色淡化趋近的颜色（参见 StylePool.withDim）；
   * 没有它时遮罩按主题明度回退到黑/白。
   */
  const [detectedBackground, setDetectedBackground] = useState<{
    r: number;
    g: number;
    b: number;
  } | null>(null);

  /**
   * `auto` 解析到的调色板，作为 React 状态保存，
   * 使翻转通过 context 值重新渲染消费者。与 theme.ts 中的
   * 模块级镜像保持同步（非 React 渲染读取后者）。
   */
  const [autoBase, setAutoBase] = useState<'light' | 'dark'>(() => getAutoThemeBase());
  const applyAutoBase = React.useCallback((base: 'light' | 'dark'): void => {
    setAutoThemeBase(base);
    setAutoBase(base);
  }, []);

  useEffect(() => {
    if (forcedValid && forced !== AUTO_THEME_NAME) return;
    const querier = internal_querier;
    // 定型到检测出的 base：具体的强制/未强制名称会激活
    // 直接；`auto` 记录基准并作为 `auto` 激活。
    const settle = (name: 'light' | 'dark', why: string): void => {
      logForDebugging(`theme: ${name} (${why})`);
      const requested = requestedThemeRef.current;
      if (forced !== AUTO_THEME_NAME && requested !== undefined && isThemeAvailable(requested)) {
        setActive(requested);
      } else if (forced === AUTO_THEME_NAME) {
        applyAutoBase(name);
        setActive(AUTO_THEME_NAME);
      } else {
        setActive(name);
      }
    };
    // 只有在 raw 模式持有可读监听器时 Stdin 响应才会流动；
    // 没有查询器（或原始模式支持）时无法检测。
    if (querier === null || !isRawModeSupported) {
      settle('dark', 'detection unavailable (no querier/raw mode)');
      return;
    }
    let settled = false;
    const finish = (name: 'light' | 'dark', why: string): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      settle(name, why);
    };
    const timer = setTimeout(() => {
      finish('dark', 'detection timeout');
    }, DETECT_TIMEOUT_MS);
    void Promise.all([querier.send(oscColor(11)), querier.flush()]).then(([r]) => {
      const color = r ? parseOscColor(r.data) : null;
      if (color === null || color.type !== 'rgb') {
        finish('dark', 'no OSC 11 reply');
      } else {
        setDetectedBackground({ r: color.r, g: color.g, b: color.b });
        finish(
          isLightBackground(color.r, color.g, color.b) ? 'light' : 'dark',
          `OSC 11 bg rgb(${color.r},${color.g},${color.b})`,
        );
      }
    });
    return () => {
      settled = true;
      clearTimeout(timer);
    };
  }, []);

  /**
   * 在应用运行期间重新查询终端背景色（运行时切换到 `auto`）。
   * 此处 stdin 已处于原始模式——与上面的启动路径不同——因此无需切换原始模式。
   * 尽力而为：不响应的终端保持当前基准色。
   */
  const redetectAutoBase = React.useCallback((): void => {
    const querier = internal_querier;
    if (querier === null || !isRawModeSupported) {
      logForDebugging('theme: auto re-detection unavailable, keeping current base');
      return;
    }
    void Promise.all([querier.send(oscColor(11)), querier.flush()]).then(([r]) => {
      const color = r ? parseOscColor(r.data) : null;
      if (color === null || color.type !== 'rgb') return;
      setDetectedBackground({ r: color.r, g: color.g, b: color.b });
      const base = isLightBackground(color.r, color.g, color.b) ? 'light' : 'dark';
      logForDebugging(`theme: auto base ${base} (OSC 11 bg rgb(${color.r},${color.g},${color.b}))`);
      applyAutoBase(base);
    });
  }, [internal_querier, isRawModeSupported, applyAutoBase]);

  /**
   * 运行时主题切换（/theme 选择器或直接命令）。验证
   * 名称，先持久化（无法保存的选择绝不会静默
   * 消失），然后热替换调色板。切换到 `auto` 会立即应用
   * 最后检测到的 base，并在后台重新查询 OSC 11，
   * 从而拾取自启动以来的主题变化。
   */
  const setTheme = React.useCallback(
    (name: string): boolean => {
      if (!isThemeAvailable(name)) {
        console.warn(`[moss-tui] theme "${name}" not found`);
        return false;
      }
      if (!writeThemePref(name)) {
        console.warn('[moss-tui] failed to write ~/.moss/tui/theme.json');
        return false;
      }
      requestedThemeRef.current = name;
      // /theme 手选是明确意愿：品牌默认档从此让位（见 renderedTheme 的锁定判定）。
      brandThemeLockRef.current = true;
      setActive(name);
      if (name === AUTO_THEME_NAME) redetectAutoBase();
      return true;
    },
    [redetectAutoBase],
  );

  useEffect(() => {
    if (active !== null && !isThemeAvailable(active)) {
      // 运行时插件可能会消失，而其名称仍被持久化。不要
      // 不会在过时名称下渲染 getTheme(name) 的深色回退；保留
      // ref 中请求的名称，并改用安全的自动调色板。
      setActive(AUTO_THEME_NAME);
      redetectAutoBase();
      return;
    }
    const requested = requestedThemeRef.current;
    if (
      requested !== undefined &&
      requested !== AUTO_THEME_NAME &&
      requested !== active &&
      isThemeAvailable(requested)
    ) {
      // 插件主题在启动期间不可用（或短暂卸载），
      // 但已再次注册。恢复持久化/请求的选择。
      setActive(requested);
    }
  }, [active, redetectAutoBase, runtimeThemeSnapshot]);

  // ── 品牌默认档（branding.ts）───────────────────────────────────────────
  // MOSS 只有一个品牌档：深色默认 moss-night、浅色默认 moss-day，按解析档
  // 深浅自动落位。锁定判定（用户表达过明确意愿时不覆盖）：
  // - 显式 `theme` prop / `MOSS_TUI_THEME`：锁；
  // - 会话内 `/theme` 手选：锁（setTheme 置位）；
  // - 启动时读到的 `~/.moss/tui/theme.json` 持久化偏好：**不锁**——那是切换
  //   品档联动之前的历史选择，压住「选了后端整个主题就变」的联动就再也
  //   切不过去；想固定外观走 `/theme` 重选或设置项 `moss-tui.brand`。
  // 品牌经 useSyncExternalStore 订阅：`/settings` 切品牌 → Chat 调
  // setActiveBrand → 这里即时换档，不重挂组件。
  const brand = useSyncExternalStore(subscribeActiveBrand, getActiveBrand);
  const brandThemeLockRef = React.useRef<boolean>(
    theme !== undefined || envThemeOverride() !== undefined,
  );
  const renderedTheme = (() => {
    const resolved = active === null ? 'dark' : isThemeAvailable(active) ? active : AUTO_THEME_NAME;
    if (brandThemeLockRef.current) return resolved;
    // 品牌双主题按**解析后色板**的深浅落位：浅色（含 `pink-day` 这类浅底内置名、
    // 浅色自定义主题，以及浅色终端下的 `auto`）→ 浅色版，深色 → 深色版——两套
    // 共用同一强调色，切明暗不丢品牌识别（MOSS 陶土橙、MOSS 薰衣草紫）。
    return brandThemeFor(brand, resolved) ?? resolved;
  })();
  // 模块级镜像必须**在渲染期**写入（不是 effect）：markdown 把主题色烤进
  // ANSI 字符串（链接 accent、行内代码 permission…），而它正是被这次 context
  // 更新触发重渲染的——放进 effect 会让它读到上一帧的主题名，于是换主题后
  // 链接颜色要等重启才更新。镜像只服务非 React 渲染（markdown/hyperlink）。
  // 当前色板的**身份**：运行时主题在同一批里释放并重注册时名字不变，但 resolver
  // 已经换了一个新色板对象（themes.ts 每次注册都新建并冻结）。context value 必须
  // 跟着它换，否则消费者（含按色板身份 memo 的 Markdown）完全不重渲染，屏幕停在
  // 旧色——切走再切回才刷新。放进 value 依赖即可：内置/静态主题的身份稳定，
  // 不会因此多渲染。
  const renderedPalette = getTheme(renderedTheme);
  setActiveThemeName(renderedTheme);
  const value = React.useMemo(
    () => ({
      theme: renderedTheme,
      autoBase,
      setTheme,
      // 与下面 setShadeTarget 用同一个口径（OSC 11 的回答，缺失时按明暗取
      // 白/黑）——terminal 图像的不透明衬底就合成到这个颜色上。
      // 只在与主题明暗**一致**时才采信 OSC 11 的回答：透明背景/背景图形态
      // 的终端会报一个跟画面对不上的颜色，那时宁可用纯白（浅色主题）或
      // 纯黑（深色主题）——深色终端上糊一块白底最突兀。
      terminalBackground: hexRgb(imageBackingColor(detectedBackground, renderedTheme)),
    }),
    [renderedTheme, renderedPalette, autoBase, setTheme, detectedBackground],
  );
  // 背景阴影目标：检测到的终端背景，当 OSC 11
  // 已应答，否则按渲染主题的明度取黑/白。`autoBase`
  // 是一个依赖，因为 `auto` 通过它解析。
  useEffect(() => {
    if (active === null) return;
    const ink = instances.get(stdout);
    if (ink === undefined) return;
    ink.setShadeTarget(
      detectedBackground ??
        (isLightThemeActive(renderedTheme) ? { r: 255, g: 255, b: 255 } : { r: 0, g: 0, b: 0 }),
    );
  }, [active, renderedTheme, autoBase, detectedBackground, stdout]);

  if (active === null) return null;
  return <ThemeContext.Provider value={value}>{children}</ThemeContext.Provider>;
}

/**
 * 解析活动主题名称和运行时设置器。返回
 * `[themeName, setTheme]`。
 */
export function useTheme(): [string, (name: string) => boolean] {
  const { theme, setTheme } = useContext(ThemeContext);
  return [theme, setTheme];
}

/** 将 `{r,g,b}` 转为样式层接受的 `#rrggbb` 颜色字符串。 */
function hexRgb(color: { r: number; g: number; b: number }): `#${string}` {
  const part = (value: number): string =>
    Math.max(0, Math.min(255, Math.round(value)))
      .toString(16)
      .padStart(2, '0');
  return `#${part(color.r)}${part(color.g)}${part(color.b)}`;
}

/**
 * 终端图像合成其上的不透明颜色：当 OSC 11 的回答与
 * 渲染调色板的明暗一致时使用该回答，否则为纯白（浅色
 * 调色板）/纯黑（深色调色板）。浅色终端绝不能得到
 * 深色底板，深色终端也绝不能得到白色底板。
 */
function imageBackingColor(
  detected: { r: number; g: number; b: number } | null,
  themeName: string,
): { r: number; g: number; b: number } {
  const light = isLightThemeActive(themeName);
  const fallback = light ? { r: 255, g: 255, b: 255 } : { r: 0, g: 0, b: 0 };
  if (detected === null) return fallback;
  // Rec. 601 亮度：> 0.5 计为浅色背景。
  const luma = (0.299 * detected.r + 0.587 * detected.g + 0.114 * detected.b) / 255;
  return luma > 0.5 === light ? detected : fallback;
}

/**
 * 终端在 UI 后方显示的颜色（`#rrggbb`）：可用时为 OSC 11
 * 的应答，否则按调色板明度取白/黑。终端
 * 图片放置将其用作不透明 Sixel 底衬。
 */
export function useTerminalBackground(): `#${string}` {
  return useContext(ThemeContext).terminalBackground;
}
