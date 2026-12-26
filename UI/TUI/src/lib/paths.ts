// UI/TUI/src/lib/paths.ts
/**
 * MOSS 配置的数据目录路径。所有偏好与历史都位于 `~/.moss/tui` 下。
 *
 * 编译后的副本（lib/types/utils/paths.js）也被 bin 启动器导入，
 * 与 shellQuote 的先例一致。
 */

import { homedir } from 'node:os';
import { join } from 'node:path';

/**
 * 用户的主目录。优先 `os.homedir()`；USERPROFILE/HOME
 * 这两种拼写是精简环境下的最后兜底。
 * @returns 绝对主目录路径。
 */
export function homeDir(): string {
  return homedir() || process.env.USERPROFILE || process.env.HOME || '';
}

/** 所有 TUI 偏好/历史所在的数据目录（`~/.moss/tui`）。 */
export const DATA_DIR = join(homeDir(), '.moss', 'tui');
