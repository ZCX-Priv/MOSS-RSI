// UI/TUI/src/preset-prefs.ts
// Agent preset 偏好：MOSS 用 /api/agents 管理 Agent，没有 MOSS 的 preset 预设包，
// 保留 Chat 引用的读写门面（恒返回空，相关 UI 自动隐藏）。
interface PresetPref {
  readonly preset?: string;
}

/** 环境变量覆盖（MOSS 无）。 */
export function presetOverrideFromEnv(_env?: NodeJS.ProcessEnv): string | undefined {
  return undefined;
}

/** 读取记忆的 preset（恒无）。 */
export function readPresetPref(): PresetPref {
  return {};
}
