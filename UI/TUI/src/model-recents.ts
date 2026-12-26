// UI/TUI/src/model-recents.ts
/**
 * Persisted recently-used models (`/model` picker's 最近使用 group), kept at
 * `~/.moss/tui/model-recents.json` so the list survives restarts — same
 * best-effort pattern as agent-preset.json: a missing/corrupt file simply
 * reads as empty, and a failed write never blocks the switch that caused it.
 * Entries are `{ provider, id }` refs, most-recent-first, deduped, capped at
 * {@link MODEL_RECENTS_LIMIT}.
 *
 * The list is per backend: a MOSS session keeps `model-recents.json` exactly
 * as before, any other backend `backends/<id>/model-recents.json` — its
 * model ids are not MOSS routes, and sharing one capped list would let one
 * backend's picks evict the other's.
 *
 * @module moss-tui/modelRecents
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { DATA_DIR } from './lib/paths';

const PREFS_DIR = DATA_DIR;

/** 文件和选择器分组保留多少条最近条目。 */
const MODEL_RECENTS_LIMIT = 10;

/** 一条持久化的最近模型引用。 */
export interface ModelRecentsRef {
  readonly provider: string;
  readonly id: string;
}

/** 收窄一个解析后的数组元素，或拒绝整个文件条目。 */
function asRef(value: unknown): ModelRecentsRef | undefined {
  if (typeof value !== 'object' || value === null) return undefined;
  const record = value as Record<string, unknown>;
  return typeof record['provider'] === 'string' &&
    record['provider'] !== '' &&
    typeof record['id'] === 'string' &&
    record['id'] !== ''
    ? { provider: record['provider'], id: record['id'] }
    : undefined;
}

/** 某个后端的最近文件，相对于 prefs 目录。 */
function modelRecentsFile(backendId?: string): string {
  if (backendId === undefined || backendId === '' || backendId === 'moss')
    return 'model-recents.json';
  return join('backends', backendId.replace(/[^a-z0-9-]/giu, '_'), 'model-recents.json');
}

/**
 * 解析持久化的 `{ models: [...] }` 文档；无效形状产生
 * 空列表（下次记录时会重写该文件）。
 * @param text - 原始文件内容。
 * @returns 按文件顺序的有效 ref，去重并设上限。
 */
function parseModelRecents(text: string): readonly ModelRecentsRef[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return [];
  const models = (parsed as Record<string, unknown>).models;
  if (!Array.isArray(models)) return [];
  const refs: ModelRecentsRef[] = [];
  for (const entry of models) {
    const ref = asRef(entry);
    if (ref === undefined) continue;
    if (refs.some((seen) => seen.provider === ref.provider && seen.id === ref.id)) continue;
    refs.push(ref);
    if (refs.length >= MODEL_RECENTS_LIMIT) break;
  }
  return refs;
}

/**
 * 持久化的最近模型引用，最近优先。
 * @param dir - 偏好设置目录（测试可注入）。
 */
export function readModelRecents(
  dir: string = PREFS_DIR,
  backendId?: string,
): readonly ModelRecentsRef[] {
  try {
    return parseModelRecents(readFileSync(join(dir, modelRecentsFile(backendId)), 'utf8'));
  } catch {
    return [];
  }
}

/**
 * 记录一次使用：移到最前并去重，上限为 {@link MODEL_RECENTS_LIMIT}，
 * 尽力持久化。绝不抛出异常——写入失败不得阻塞
 * 触发它的模型切换。
 * @param ref - 刚刚切换到的 provider/model。
 * @param dir - 偏好设置目录（可注入以便测试）。
 * @param backendId - 会话的后端（缺省 / `moss` = MOSS 列表）。
 * @returns 新列表（成功时后续读取也会返回它）。
 */
export function recordModelUse(
  ref: ModelRecentsRef,
  dir: string = PREFS_DIR,
  backendId?: string,
): readonly ModelRecentsRef[] {
  const next: ModelRecentsRef[] = [ref];
  for (const seen of readModelRecents(dir, backendId)) {
    if (seen.provider === ref.provider && seen.id === ref.id) continue;
    next.push(seen);
    if (next.length >= MODEL_RECENTS_LIMIT) break;
  }
  try {
    const file = join(dir, modelRecentsFile(backendId));
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ models: next }, null, 2)}\n`);
  } catch {
    // Best-effort like every other pref: the in-memory list still serves
    // this session; the next successful write re-persists.
  }
  return next;
}
