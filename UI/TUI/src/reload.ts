// UI/TUI/src/reload.ts
// 偏好热重载计划：MOSS 的 TUI 偏好集中在 ~/.moss/tui/prefs.json，
// 本模块把「当前值 vs 文件值」的差异整理成 Chat 可展示的应用/未变/跳过清单。

/** 可重载的偏好类别。 */
export type ReloadKind = 'theme' | 'lang' | 'preset' | 'model' | 'activity' | 'prefs' | 'all';

/** 已应用的变更。 */
interface ReloadApplied {
  readonly kind: 'theme' | 'lang' | 'preset' | 'model' | 'activity';
  readonly from: string;
  readonly to: string;
  readonly route?: { readonly provider: string; readonly model: string };
}

/** 被跳过的变更原因。 */
type ReloadSkipReason = 'env-wins' | 'config-wins' | 'invalid';

/** 重载计划。 */
interface ReloadPlan {
  readonly apply: readonly ReloadApplied[];
  readonly unchanged: readonly ReloadKind[];
  readonly skipped: readonly { readonly kind: ReloadKind; readonly reason: ReloadSkipReason }[];
}

/** 计算重载计划：MOSS 没有需要合并的外部配置源，恒为空计划。 */
export function planReload(_input?: unknown): ReloadPlan {
  return { apply: [], unchanged: [], skipped: [] };
}
