// UI/TUI/src/store/prefs.ts
// TUI 本地偏好：存放在 ~/.moss/tui/，与后端 config 分离
// （后端 config 管模型/工具/安全等产品级设置，这里只管终端呈现）。
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

import type { StatusBarConfig } from '../view/contracts/channel-display';

/** 数据根：MOSS_DATA_DIR 优先，默认 ~/.moss。 */
export function mossDataDir(): string {
  const override = process.env.MOSS_DATA_DIR?.trim();
  return override ? override : join(homedir(), '.moss');
}

/** TUI 偏好目录。 */
function tuiPrefsDir(): string {
  return join(mossDataDir(), 'tui');
}

/** 偏好文件路径。 */
function tuiPrefsPath(): string {
  return join(tuiPrefsDir(), 'prefs.json');
}

/** TUI 本地偏好（全部有默认值，缺字段自愈）。 */
export interface TuiPrefs {
  readonly theme?: string;
  readonly lang?: 'zh' | 'en';
  readonly splashFont?: string;
  readonly activityFrames?: string;
  readonly minimalUi?: boolean;
  /** 全屏（alt-screen）终端界面；缺省 true。 */
  readonly fullscreen?: boolean;
  readonly thinkingFold?: 'preview' | 'full';
  readonly diffLayout?: 'auto' | 'split' | 'unified';
  readonly scrollGutter?: 'timeline' | 'scrollbar' | 'none';
  readonly pageMargin?: string;
  readonly statusBar?: Partial<StatusBarConfig>;
  readonly sessionPins?: readonly string[];
  readonly lastModel?: { readonly providerId: string; readonly modelId: string };
  readonly lastCwd?: string;
}

/** 读取偏好；文件缺失/损坏时返回空对象（不阻塞启动）。 */
export function readTuiPrefs(): TuiPrefs {
  const path = tuiPrefsPath();
  if (!existsSync(path)) return {};
  try {
    const parsed = JSON.parse(readFileSync(path, 'utf8')) as unknown;
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as TuiPrefs;
  } catch {
    return {};
  }
}

/** 合并写回偏好（原子替换）。 */
export function writeTuiPrefs(patch: Partial<TuiPrefs>): TuiPrefs {
  const dir = tuiPrefsDir();
  mkdirSync(dir, { recursive: true });
  const next: TuiPrefs = { ...readTuiPrefs(), ...patch };
  const path = tuiPrefsPath();
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(next, null, 2), 'utf8');
  renameSync(tmp, path);
  return next;
}
