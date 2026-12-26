// UI/TUI/src/preset-deprecation.ts
// Preset 弃用提示：MOSS 没有 preset 体系，恒无提示。
interface PresetDeprecationNotice {
  readonly id: string;
  readonly preset: string;
  readonly message: string;
  readonly resolved?: boolean;
}

/** 取走待展示的弃用提示（恒空）。 */
export function takePresetDeprecationNotices(): PresetDeprecationNotice[] {
  return [];
}

/** 单条弃用提示文案（恒空）。 */
export function presetDeprecationMessage(
  _preset: string | undefined,
  _resolved?: boolean,
): string | undefined {
  return undefined;
}
