// UI/TUI/src/session-modes.ts
import type { SessionModeSpec } from './view/contracts/channel-display';
export type { SessionModeSpec } from './view/contracts/channel-display';
/**
 * 可配置的 Shift+Tab 会话模式（`modes` MOSS 插件配置）：
 * 每个模式是一组具名的可选 MOSS 平面开关——plan 模式（moss-plan-mode `/plan`）、
 * 沙箱模式（moss-sandbox-policy `sandbox/mode` 会话事件）、
 * 审批策略（moss-user-approval `approval/policy` 事件），
 * 或持久的权限预设标识。缺失的原子意味着“此模式不触碰该平面”；
 * `permission` 可与 `plan` 组合，但不可与 `sandbox` 或 `approval` 组合。
 */
import { t } from './i18n';
import { permissionPresetLabel } from './permission-preset-labels';

/** TUI 视为规范内置项的预设名称。它们已被默认循环的静态模式覆盖，
 *  因此绝不会作为动态条目进入循环；只要部署的预设表保留默认名称，
 *  `/permission` 就会以它们为目标。 */
const CANONICAL_PERMISSION_PRESETS: ReadonlySet<string> = new Set([
  'read-only',
  'workspace-write',
  'danger-full-access',
]);

/** 保留的身份名称，绝不视为可切换预设。 */
const RESERVED_PERMISSION_PRESETS: ReadonlySet<string> = new Set(['custom', 'status']);

/** 显示名称的优先级：动态运行时预设的标签（对 TUI 自有的预设在渲染时
 *  本地化，因此 `/lang` 无需重建名册即可生效） > 显式 `label` >
 *  内置 i18n（这些 id 对应 `mode-default`/`mode-plan`/`mode-full`）> 原始 id。 */
export function modeDisplayName(spec: SessionModeSpec): string {
  if (
    spec.permission !== undefined &&
    spec.label !== undefined &&
    spec.id === `permission:${spec.permission}`
  ) {
    return permissionPresetLabel({ value: spec.permission, name: spec.label });
  }
  if (spec.label !== undefined) return spec.label;
  if (spec.id === 'default') return t('mode-default');
  if (spec.id === 'plan') return t('mode-plan');
  if (spec.id === 'full') return t('mode-full');
  return spec.id;
}
