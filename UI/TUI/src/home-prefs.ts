// UI/TUI/src/home-prefs.ts
/**
 * TUI 工作区主页的落地屏偏好。
 *
 * `~/.moss/tui/home.json` 下的单键偏好，刻意*不*是 配置文件
 * 配置值：“此安装是否已在全新启动时向用户展示过工作区主页”是每台机器的 UI
 * 状态，如同旁边的 lang 和 tray 偏好——而不是 配置文件 行应当拥有的
 * 部署选项。
 *
 * 它启用的规则是一次性的：*首次*普通启动（无显式
 * `--resume`、无工作区目标）落在工作区主页而不是空白对话，
 * 因为那次启动时“我在哪个项目上工作”尚无答案。此后聊天屏幕
 * 再次成为落地界面，而主页仍作为屏幕可达。
 *
 * 无法读取或写入的偏好文件从不致命：最坏结果是多一次主页屏幕，
 * 或本应显示主页却显示聊天屏幕。两者都可用一次按键恢复。
 *
 * @module @moss/tui/homePrefs
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { DATA_DIR } from './lib/paths';

const PREFS_FILE = join(DATA_DIR, 'home.json');

interface HomePrefs {
  /** 工作区主页作为落地屏显示过之后为 true。 */
  seen?: boolean;
}

/** 读取持久化的落地偏好；无法读取的文件视为未设置。 */
function readHomePrefs(): HomePrefs {
  try {
    const parsed: unknown = JSON.parse(readFileSync(PREFS_FILE, 'utf8'));
    if (typeof parsed !== 'object' || parsed === null) return {};
    const seen = (parsed as { seen?: unknown }).seen;
    return typeof seen === 'boolean' ? { seen } : {};
  } catch {
    return {};
  }
}

/**
 * 记录工作区主页已展示。
 *
 * @returns 当偏好已持久写入时为 true；当数据
 *   目录不可写时为 false（调用方保持静默——参见模块说明）。
 */
export function markHomeSeen(): boolean {
  try {
    mkdirSync(DATA_DIR, { recursive: true });
    writeFileSync(
      PREFS_FILE,
      `${JSON.stringify({ ...readHomePrefs(), seen: true }, null, 2)}\n`,
      'utf8',
    );
    return true;
  } catch {
    return false;
  }
}
