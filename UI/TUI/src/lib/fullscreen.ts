// UI/TUI/src/lib/fullscreen.ts
import { isEnvTruthy } from './env-utils';

/**
 * 鼠标点击处理是否被禁用。MOSS 读取自己的环境
 * 标志（`MOSS_TUI_DISABLE_MOUSE`）来做此决定。
 * @returns 当 MOSS_TUI_DISABLE_MOUSE 设为真值时返回 true。
 */
export function isMouseClicksDisabled(): boolean {
  return isEnvTruthy(process.env.MOSS_TUI_DISABLE_MOUSE);
}
