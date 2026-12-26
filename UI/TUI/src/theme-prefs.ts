// UI/TUI/src/theme-prefs.ts
/**
 * 持久化的颜色主题偏好。`/theme` 选择（内置调色板
 * 或用户主题名称）会保存在 `~/.moss/tui/theme.json` 中并在重启后保留，仿照
 * 工作活动偏好（`~/.moss/tui/working-activity.json`）。该
 * 文件采用尽力而为策略：缺失或损坏的文件会回退到
 * 默认值（终端背景自动检测）。仅当 MOSS_TUI_THEME
 * 未设置时该偏好才生效——参见 ThemeProvider。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { isSafeThemeName } from './custom-theme';
import { DATA_DIR } from './lib/paths';

const PREFS_DIR = DATA_DIR;

/**
 * 解析持久化的 `{ theme }` 值；其他任何内容都返回 undefined。
 * @param text - 原始文件内容。
 * @returns 有效时返回主题名称，否则返回 undefined。
 */
function parseThemePref(text: string): string | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const theme = (parsed as Record<string, unknown>).theme;
    return typeof theme === 'string' && isSafeThemeName(theme) ? theme : undefined;
  } catch {
    return undefined;
  }
}

/**
 * 持久化的主题名称，未设置或无效时为 undefined。
 * @param dir - 偏好设置目录（可注入以便测试）。
 * @returns 持久化的主题名称（如有）。
 */
export function readThemePref(dir: string = PREFS_DIR): string | undefined {
  try {
    return parseThemePref(readFileSync(join(dir, 'theme.json'), 'utf8'));
  } catch {
    return undefined;
  }
}

/**
 * 持久化所选主题名称（尽力而为）。
 * @param name - 要持久化的主题名称。
 * @param dir - 偏好目录（可注入用于测试）。
 * @returns 文件已写入时为 true，失败时为 false。
 */
export function writeThemePref(name: string, dir: string = PREFS_DIR): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'theme.json'), JSON.stringify({ theme: name }, null, 2));
    return true;
  } catch {
    return false;
  }
}
