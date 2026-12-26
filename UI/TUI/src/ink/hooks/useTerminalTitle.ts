// UI/TUI/src/ink/hooks/useTerminalTitle.ts
import { useContext, useEffect, useSyncExternalStore } from 'react';
import stripAnsi from 'strip-ansi';

import { getJumpBackState, type JumpBackState, subscribeJumpBack } from '../jumpback-state';
import { OSC, osc } from '../termio/osc';
import { TerminalWriteContext } from '../useTerminalNotification';

/**
 * 向跳回辅助器标识此窗格的窗格标题后缀；当标记不应出现时
 * 返回 ''——已禁用、尚未生成，或非 Windows
 * （没有其他宿主能解析它）。
 * @param state - 已发布的跳回状态。
 * @param platform - 宿主平台；可注入以便验证。
 * @returns 当标记应出现在标题中时返回 `' [moss-tui:<16 hex>]'`。
 */
function jumpBackTitleSuffix(
  state: JumpBackState,
  platform: NodeJS.Platform = process.platform,
): string {
  if (platform !== 'win32' || !state.enabled || state.marker === null) return '';
  return ` [moss-tui:${state.marker}]`;
}

/**
 * 声明式设置终端标签页/窗口标题。
 *
 * 传入字符串设置标题。ANSI 转义序列会自动
 * 剥离，因此调用方无需了解终端编码。
 * 传入 `null` 可退出——hook 变为空操作，不触碰
 * 终端标题。
 *
 * 在 Windows 上使用 `process.title`（经典 conhost 不支持 OSC）。
 * 其他地方通过 Ink 的 stdout 写入 OSC 0（设置标题+图标）。
 *
 * 在 Windows 上启用 jump-back 时，会在
 * ANSI 剥离后追加窗格标记。该 hook 订阅 jump-back 状态，因此切换
 * 该设置会立即重写标题，且追加的标记与
 * 激活 URI 携带的是同一个已发布值。
 * @param title - 要设置的标题，或 null 退出。
 */
export function useTerminalTitle(title: string | null): void {
  const writeRaw = useContext(TerminalWriteContext);
  const jumpBack = useSyncExternalStore(subscribeJumpBack, getJumpBackState);

  useEffect(() => {
    if (title === null || !writeRaw) return;

    const clean = stripAnsi(title) + jumpBackTitleSuffix(jumpBack);

    if (process.platform === 'win32') {
      process.title = clean;
    } else {
      writeRaw(osc(OSC.SET_TITLE_AND_ICON, clean));
    }
  }, [title, writeRaw, jumpBack]);
}
