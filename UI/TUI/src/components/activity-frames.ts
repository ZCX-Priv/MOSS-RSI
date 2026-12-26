// UI/TUI/src/components/activity-frames.ts
/**
 * Working-activity indicator presets（MOSS 本地实现）。
 *
 * MOSS 版从 `moss-working-activity` 包取 35 套预设；MOSS 没有这个依赖，
 * 这里内置一套精炼预设（帧序列 + 帧间隔），`/activity` 选择器与状态行
 * 行为不变。默认档随字形档切换：富字形用 `braille`，ASCII 档（Windows
 * 默认）用 `ascii`——emoji 月亮在 Windows Terminal 里通常也是 2 格宽，
 * 既豆腐又把整行推歪，所以 `moon8` 只保留为用户显式选择。
 * @module moss-tui/components/activityFrames
 */

import { RICH_GLYPHS } from '../terminal-utils/figures';

/** 一套活动指示器预设。 */
export interface FramePreset {
  /** 轮流播放的帧（单个字符或短串）。 */
  readonly frames: readonly string[];
  /** 每帧停留毫秒。 */
  readonly intervalMs: number;
}

export const DEFAULT_PRESET = RICH_GLYPHS ? 'braille' : 'ascii';

/** 归一化历史偏好里的旧名字。 */
export function normalizeActivityPreset(name: string | undefined): string | undefined {
  return name;
}

/** 已废弃：字符集统一后不再有"仅富字形可用"的档，保留空集以便旧代码路径继续成立。 */
const NON_ASCII_PRESETS: ReadonlySet<string> = new Set();

/**
 * 动画帧一律 ASCII（或白名单里的块元素）。emoji / 盲文点阵 / 东亚歧义宽度的
 * dingbat 在 CJK 终端字体下会被画成 2 格宽的字身，把后面那一格盖住。
 */
export const FRAME_PRESETS: Record<string, FramePreset> = {
  moon8: { frames: ['*', 'o', 'O', '#', 'O', 'o'], intervalMs: 120 },
  dots: { frames: ['.', ':', '*', ':'], intervalMs: 160 },
  braille: { frames: ['|', '/', '-', '\\'], intervalMs: 80 },
  pulse: { frames: ['▁', '▃', '▅', '▇', '▅', '▃'], intervalMs: 110 },
  stars: { frames: ['+', 'x', '*', 'x'], intervalMs: 100 },
  orbit: { frames: ['o', 'O', 'o', '.'], intervalMs: 140 },
  wave: { frames: ['▏', '▎', '▍', '▌', '▋', '▊', '▉', '▊', '▋', '▌', '▍', '▎'], intervalMs: 90 },
  arrow: { frames: ['<', 'v', '>', '^'], intervalMs: 110 },
  ascii: { frames: ['-', '\\', '|', '/'], intervalMs: 120 },
};

export const PRESET_NAMES: readonly string[] = ['random', ...Object.keys(FRAME_PRESETS)];

export function isPresetName(name: string): boolean {
  const current = normalizeActivityPreset(name);
  return current === 'random' || (current !== undefined && Object.hasOwn(FRAME_PRESETS, current));
}

export function resolvePreset(name: string | undefined): FramePreset {
  const current = normalizeActivityPreset(name);
  const names = Object.keys(FRAME_PRESETS);
  const chosen = current === 'random' ? names[Math.floor(Math.random() * names.length)] : current;
  // ASCII 档下选中 emoji/dingbat 档会直接豆腐：回退默认档。
  const safe =
    !RICH_GLYPHS && chosen !== undefined && NON_ASCII_PRESETS.has(chosen) ? undefined : chosen;
  return (safe !== undefined ? FRAME_PRESETS[safe] : undefined) ?? FRAME_PRESETS[DEFAULT_PRESET]!;
}
