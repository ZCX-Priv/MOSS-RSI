// UI/TUI/src/activity-prefs.ts
/**
 * Working-activity indicator preference（MOSS 本地版）。
 *
 * 存 `~/.moss/tui/working-activity.json` 的 `{ frames }`；文件缺失/损坏/
 * 旧名字一律回落默认预设。MOSS 版依赖的 `moss-working-activity` 包已移除，
 * 只保留预设名的读写与归一化。
 */

import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { isPresetName, normalizeActivityPreset } from './components/activity-frames';
import { DATA_DIR } from './lib/paths';

const PREFS_DIR = DATA_DIR;

/**
 * 解析持久化的 `{ frames }` 值；其他任何内容都返回 undefined。
 * @param text - 原始文件内容。
 * @returns 有效时返回预设名称，否则返回 undefined。
 */
function parseActivityFrames(text: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const frames = (parsed as Record<string, unknown>).frames;
    return typeof frames === 'string' && isPresetName(frames)
      ? normalizeActivityPreset(frames)
      : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 持久化的指示器预设名称，未设置或无效时为 undefined。
 * @param dir - 偏好设置目录（可注入以便测试）。
 * @returns 持久化的预设名称（如有）。
 */
export function readActivityFrames(dir: string = PREFS_DIR): string | undefined {
  try {
    return parseActivityFrames(readFileSync(join(dir, 'working-activity.json'), 'utf8'));
  } catch {
    return undefined;
  }
}
