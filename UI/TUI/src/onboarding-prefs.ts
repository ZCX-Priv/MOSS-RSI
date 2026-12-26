// UI/TUI/src/onboarding-prefs.ts
/**
 * First-run onboarding state, at `~/.moss/tui/onboarding.json`.
 *
 * Deliberately NOT a 配置文件 config value: "has this installation already
 * walked the user through setup" is per-machine UI state, like the lang and
 * home preferences next to it — not a deployment choice a 配置文件 row
 * should own. A repo-wide pinned config would make the wizard either always
 * fire or never fire, and neither is what "first run" means.
 *
 * Two fields, and the split matters:
 *
 *   - `completed` — the user reached the end and pressed 完成. Written on the
 *     way OUT, never at boot: a process that dies before the first frame
 *     (a config error, a crash during render) must not burn the
 *     installation's only first run. Same rule as homePrefs' `seen`.
 *   - `version` — the wizard revision that was completed. A future wizard
 *     that adds a step can re-fire on installs sitting on an older revision
 *     without needing a second file. Absent/0 means "completed by a build
 *     that did not stamp one", which the caller reads as "completing, but
 *     worth re-offering if it ever grows a new step".
 *
 * Best effort, like every other pref here: a missing, unreadable or corrupt
 * file simply means "not done yet". The worst outcome of a broken pref file
 * is one extra wizard — recoverable with a single Esc.
 *
 * @module @moss/tui/onboardingPrefs
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DATA_DIR } from './lib/paths';

const FILE = 'onboarding.json';

/**
 * 此构建写入的向导修订号。当新增步骤时递增它（文案变化时
 * 不递增）：在旧修订号完成的安装会重新变为
 * 可用，这正是目的——新的领域值得再走一遍。
 */
const ONBOARDING_VERSION = 1;

/** 持久化的首次运行状态。 */
interface OnboardingPrefs {
  /** 向导在此安装上完整运行一次后为 true。 */
  completed: boolean;
  /** 已完成的向导修订号（较旧构建未打标时为 0）。 */
  version: number;
}

/** 尚未完成，每个不可读文件的答案。 */
const ONBOARDING_UNSEEN: OnboardingPrefs = { completed: false, version: 0 };

/**
 * 解析持久化的新手引导记录。纯函数，因此形状规则无需文件系统即可测试：
 * 任何不是带有字面量 `completed: true` 的对象的内容都视为未见过。
 *
 * @param text - 原始文件内容。
 * @returns 规范化后的记录。
 */
function parseOnboardingPrefs(text: string): OnboardingPrefs {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed))
      return ONBOARDING_UNSEEN;
    const raw = parsed as Record<string, unknown>;
    const version =
      typeof raw.version === 'number' && Number.isFinite(raw.version) && raw.version > 0
        ? Math.floor(raw.version)
        : 0;
    return { completed: raw.completed === true, version };
  } catch {
    return ONBOARDING_UNSEEN;
  }
}

/**
 * 记录向导已完成（尽力而为）。
 *
 * @param version - 正在标记的向导修订版本。
 * @param dir - 偏好设置目录（可注入以便测试）。
 * @returns 记录持久写入时为 true；数据目录
 *   不可写时为 false。调用方无论哪种情况都保持沉默——
 *   该偏好是便利项，而非承诺。
 */
export function markOnboardingDone(
  version: number = ONBOARDING_VERSION,
  dir: string = DATA_DIR,
): boolean {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, FILE),
      `${JSON.stringify({ completed: true, version }, null, 2)}\n`,
      'utf8',
    );
    return true;
  } catch {
    return false;
  }
}
