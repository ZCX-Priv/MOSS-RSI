// electron/gui/ui-mode.ts
// Electron 启动意图解析：显式 --ui=gui|webui|tui 或图标入口（按默认 UI）。
// 纯函数，不依赖 Electron，供主进程与单测共用。

import {
  isUiKind,
  routeUiIntent,
  type UiCapabilities,
  type UiKind,
  type UiRouteResult,
} from '../../src/core/ui-environment';

export type GuiLaunchIntent = { source: 'explicit'; ui: UiKind } | { source: 'icon' };

/** 解析内部启动参数；未携带合法 --ui 时视为图标入口。 */
export function parseGuiLaunchIntent(argv: readonly string[]): GuiLaunchIntent {
  let explicit: UiKind | null = null;
  for (const arg of argv) {
    if (!arg.startsWith('--ui=')) continue;
    const value = arg.slice('--ui='.length);
    if (isUiKind(value)) explicit = value;
  }
  return explicit ? { source: 'explicit', ui: explicit } : { source: 'icon' };
}

/** 将启动意图映射为具体 UI 路由；显式不支持时返回 unsupported（禁止回退默认值）。 */
export function routeGuiLaunch(
  intent: GuiLaunchIntent,
  saved: UiKind | undefined,
  capabilities: UiCapabilities,
): UiRouteResult {
  if (intent.source === 'explicit') {
    return routeUiIntent({ explicit: intent.ui, saved, capabilities });
  }
  return routeUiIntent({ saved, capabilities });
}
