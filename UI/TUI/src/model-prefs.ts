// UI/TUI/src/model-prefs.ts
/**
 * 持久化的模型路由偏好（`/model` 选择器的选择），保存在
 * `~/.moss/tui/model.json`（`provider` + `model` 键）中，使选择在重启后
 * 依然保留——与 agent-preset.json 相同的模式。该文件尽力而为：
 * 文件缺失/损坏或路由不完整时直接回退到
 * 部署默认值。此偏好是用户的长期选择，优先于
 * 配置文件 中显式的 `provider`/`model` 键（后者是首次运行的
 * 部署默认值）——但仅作为完整的一对生效，因此配置路由
 * 绝不会与本文件的一半合并；原子解析
 * 本身位于 modelRoute.ts（issue #67）。
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { DATA_DIR } from './lib/paths';

const PREFS_DIR = DATA_DIR;

/** 一个持久化的模型路由：提供者路由加上其模型 id。 */
interface ModelPref {
  provider: string;
  model: string;
}

/**
 * 解析持久化的 `{ provider, model }` 值；其他任何内容产生
 * undefined。
 * @param text - 原始文件内容。
 * @returns 两半均为非空字符串时返回路由，否则为 undefined。
 */
function parseModelPref(text: string): ModelPref | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) return undefined;
    const { provider, model } = parsed as Record<string, unknown>;
    if (typeof provider !== 'string' || provider === '') return undefined;
    if (typeof model !== 'string' || model === '') return undefined;
    return { provider, model };
  } catch {
    return undefined;
  }
}

/**
 * 持久化的模型路由，未设置或无效时为 undefined。
 * @param dir - 偏好设置目录（可注入以便测试）。
 * @returns 持久化的路由（如有）。
 */
export function readModelPref(dir: string = PREFS_DIR): ModelPref | undefined {
  try {
    return parseModelPref(readFileSync(join(dir, 'model.json'), 'utf8'));
  } catch {
    return undefined;
  }
}
