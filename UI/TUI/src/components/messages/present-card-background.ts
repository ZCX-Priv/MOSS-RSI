// UI/TUI/src/components/messages/present-card-background.ts
/**
 * `present` 交付卡片自身的表面。交付物是结果，因此即使用户
 * 关闭了工具卡片背景，它们仍保留外观：
 *
 *  - `none`   — 调色板中的暖色交付 token（混色会在蓝灰底上
 *               发褐，因此这是 token，不是混合色）；
 *  - `subtle` / `strong` — 调色板的交付色调叠加在 dim/strong
 *    卡片表面上。深色调色板使用 20/26% 的深紫，使表面
 *    更紫而不变亮；浅色调色板保持 18/24% 的柔和
 *    薰衣草色。
 *
 * 悬停时同色相向白色提亮，而不是切换到
 * `toolCardBackground`，否则色调会在指针下消失。
 */
import { colorLuma, lightenColor, mixColor } from '../../lib/color-mix';
import type { Theme } from '../../theme';
import type { ToolBackground } from '../../view/contracts/channel-display';

/** 色调强度：暗色调色板需要更重、更深的紫色。 */
const DARK_SUBTLE_AMOUNT = 0.2;
const DARK_STRONG_AMOUNT = 0.26;
const LIGHT_SUBTLE_AMOUNT = 0.18;
const LIGHT_STRONG_AMOUNT = 0.24;
const HOVER_LIFT = 0.06;

/** 一张卡片的静止与悬停外观。 */
interface PresentCardSurface {
  readonly background: string;
  readonly hover: string;
}

/**
 * 根据用户的工具背景设置解析交付外观。
 * @param mode - 全局 `toolBackground` 选项。
 * @param theme - 当前调色板。
 */
export function presentCardSurface(mode: ToolBackground, theme: Theme): PresentCardSurface {
  // 浅色文本意味着深色调色板；无法被……的 ANSI 文本颜色
  // 解析结果也会回退到深色方案。
  const darkPalette = (colorLuma(theme.text) ?? 255) >= 140;
  const background =
    mode === 'none'
      ? theme.presentCardWarm
      : mixColor(
          mode === 'subtle' ? theme.toolCardBackgroundDim : theme.toolCardBackground,
          theme.presentCardTint,
          darkPalette
            ? mode === 'subtle'
              ? DARK_SUBTLE_AMOUNT
              : DARK_STRONG_AMOUNT
            : mode === 'subtle'
              ? LIGHT_SUBTLE_AMOUNT
              : LIGHT_STRONG_AMOUNT,
        );
  return { background, hover: lightenColor(background, HOVER_LIFT) };
}
