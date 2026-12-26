// UI/TUI/src/trajectory-prefs.ts
/**
 * 持久化的“用户已看过 trajectory”标志，位于
 * `~/.moss/tui/trajectory.json`。
 *
 * 它的存在是为了让状态行唤醒提示旁的按键提示能够自行退场。
 * 永远每帧都打印 `ctrl+t` 正是“提示不携带自身含义”的
 * 典型症状——它只被读一次，之后就变成家具。仅在
 * 该功能真正被打开之前显示它，把教学留在该教学的地方
 * （第一分钟），并让稳态保持干净。
 *
 * 与这里其他偏好项一样尽力而为：文件缺失、不可读或损坏
 * 都只意味着“尚未看过”，失败方向偏向于显示提示。
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DATA_DIR } from './lib/paths';

const FILE = 'trajectory.json';

/**
 * 解析持久化的 `{ seen }` 值。
 *
 * @param text - 原始文件内容。
 * @returns 仅对显式的 `seen: true` 返回 true。
 */
function parseTrajectorySeen(text: string): boolean {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
    return (parsed as Record<string, unknown>).seen === true;
  } catch {
    return false;
  }
}

/**
 * 轨迹场景是否曾在本机打开过。
 *
 * @param dir - 偏好设置目录（可注入以便测试）。
 * @returns 标志已设置时为 true。
 */
export function readTrajectorySeen(dir: string = DATA_DIR): boolean {
  try {
    return parseTrajectorySeen(readFileSync(join(dir, FILE), 'utf8'));
  } catch {
    return false;
  }
}

/**
 * 记录轨迹已被打开（尽力而为）。
 *
 * @param dir - 偏好设置目录（可注入以便测试）。
 * @returns 文件已写入时为 true。
 */
export function writeTrajectorySeen(dir: string = DATA_DIR): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, FILE), JSON.stringify({ seen: true }, null, 2));
    return true;
  } catch {
    return false;
  }
}
