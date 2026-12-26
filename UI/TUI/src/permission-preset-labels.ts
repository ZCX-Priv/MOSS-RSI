// UI/TUI/src/permission-preset-labels.ts
/**
 * 权限预设名册条目的显示文本。三个内置预设
 * 和 MOSS 的实验性 `auto` 预设在此本地化；注册表
 * 以裸保留名交出 `auto` 且不带描述，因此 TUI
 * 像拥有内置预设标签一样拥有它的标签。其他每个预设保留
 * 注册表自身的名称/描述。后端中立：仅 i18n。
 */
import { type I18nKey, t } from './i18n';

/** MOSS 保留的、仅限会话的实验性预设（moss-experimental-auto-review）。 */
export const PERMISSION_PRESET_AUTO = 'auto';

interface PresetOptionLike {
  readonly value: string;
  readonly name: string;
  readonly description?: string;
  readonly useRegistryText?: true;
}

const LOCALIZED: Readonly<Record<string, { label: I18nKey; description: I18nKey }>> = {
  'read-only': {
    label: 'permission-preset-readonly',
    description: 'permission-preset-readonly-desc',
  },
  'workspace-write': {
    label: 'permission-preset-workspace-write',
    description: 'permission-preset-workspace-write-desc',
  },
  'danger-full-access': {
    label: 'permission-preset-full-access',
    description: 'permission-preset-full-access-desc',
  },
  [PERMISSION_PRESET_AUTO]: {
    label: 'permission-preset-auto',
    description: 'permission-preset-auto-desc',
  },
};

/** 一个选项的 i18n 键，注册表的文本保持不变时为 undefined。
 *  仅当注册表仍以裸名命名 `auto` 时才本地化它。 */
function permissionPresetKeys(
  option: PresetOptionLike,
): { label: I18nKey; description: I18nKey } | undefined {
  if (option.useRegistryText || !Object.hasOwn(LOCALIZED, option.value)) return undefined;
  if (option.value === PERMISSION_PRESET_AUTO && option.name !== PERMISSION_PRESET_AUTO)
    return undefined;
  return LOCALIZED[option.value];
}

export function permissionPresetLabel(option: PresetOptionLike): string {
  const keys = permissionPresetKeys(option);
  return keys === undefined ? option.name : t(keys.label);
}

export function permissionPresetDescription(option: PresetOptionLike): string {
  const keys = permissionPresetKeys(option);
  return keys === undefined ? (option.description ?? option.name) : t(keys.description);
}
