// UI/TUI/src/components/diff-patch.ts
/**
 * {@link ToolFileDiff} 的 `patch` 分支（N5）：一个文件的 unified diff
 * hunk，由仅有 patch 的后端按原样报告（MOSS
 * `fileChange`：`@@ -1,3 +1,3 @@\n one\n-two\n+TWO\n three\n`，无文件
 * 头）。两个 diff 渲染器——统一卡片主体和双栏
 * SplitDiffView——都从这里读取解析后的形式，因此它们对行号
 * 和 `(+N -M)` 统计保持一致。
 *
 * 解析使用 jsdiff 的 `parsePatch`（当文本没有文件头时合成文件头）。
 * hunk 的行数与头部不一致会使 `parsePatch` 抛出；此类 patch，以及
 * jsdiff 无法安置的无头 patch，会按相同规则回退到宽松的逐行遍历。
 * 文本中完全不含 hunk 的 `add` / `delete` 变更就是文件的原始
 * 内容（MOSS 以这种方式报告新文件），会变成一个全新增 /
 * 全删除的 hunk。仍然没有 hunk 的任何内容保留其原始行
 * （`raw`），因此后端发送的内容不会被静默丢弃。
 *
 * 结果按 patch 文本缓存（有界）：运行中的卡片每秒重渲染，
 * 同一 patch 不应每次重新解析。
 */
import * as JsDiff from 'diff';

import { t } from '../i18n';
import type { ToolFileDiff } from '../view/runtime';

/** 联合中的 `patch` 成员。 */
export type ToolPatchDiff = Extract<ToolFileDiff, { readonly patch: string }>;

/** 文件 diff 是否携带统一补丁（相对于旧/新文本）。 */
export const isPatchDiff = (diff: ToolFileDiff): diff is ToolPatchDiff => 'patch' in diff;

/** 带真实文件行号的 hunk 中的一行。 */
export interface PatchLine {
  readonly kind: 'context' | 'del' | 'add';
  readonly text: string;
  /** 旧文件中的行号（上下文行和移除行）。 */
  readonly oldNo?: number;
  /** 新文件中的行号（上下文行和新增行）。 */
  readonly newNo?: number;
}

/** 一个解析后的 hunk。 */
interface PatchHunk {
  readonly oldStart: number;
  readonly newStart: number;
  readonly lines: readonly PatchLine[];
}

/** 单个文件解析后的补丁。 */
export interface ParsedPatch {
  readonly hunks: readonly PatchHunk[];
  /** 所有 hunk 的新增 / 删除行数（即 `(+N -M)` 统计）。 */
  readonly added: number;
  readonly removed: number;
  /** 任一 hunk 显示的最宽行号（行号槽宽度）。 */
  readonly maxLineNo: number;
  /** 无法读取任何 hunk：原样显示 patch 自身的行。 */
  readonly raw?: readonly string[];
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;

/** 根据起始行号为单个 hunk 的行编号。 */
function numberHunk(oldStart: number, newStart: number, rawLines: readonly string[]): PatchHunk {
  const lines: PatchLine[] = [];
  let oldNo = oldStart;
  let newNo = newStart;
  for (const raw of rawLines) {
    const marker = raw[0];
    const text = raw.slice(1);
    if (marker === ' ') lines.push({ kind: 'context', text, oldNo: oldNo++, newNo: newNo++ });
    else if (marker === '-') lines.push({ kind: 'del', text, oldNo: oldNo++ });
    else if (marker === '+') lines.push({ kind: 'add', text, newNo: newNo++ });
    // `\ No newline at end of file` 和游离行不携带内容。
  }
  return { oldStart, newStart, lines };
}

/** 头部所声明的起始行：`-0,0`（该侧无内容）仍将
 *  其本应容纳的第一行编号为 1。 */
const startOf = (start: number, count: number | undefined): number =>
  count === 0 && start === 0 ? 1 : start;

/** 宽松遍历：每个 `@@` 头开启一个 hunk；` `/`-`/`+` 行
 *  在下一个头之前都属于它，不管其计数如何声称。 */
function lenientHunks(text: string): PatchHunk[] {
  const hunks: PatchHunk[] = [];
  let current: { oldStart: number; newStart: number; lines: string[] } | undefined;
  const close = (): void => {
    if (current !== undefined)
      hunks.push(numberHunk(current.oldStart, current.newStart, current.lines));
  };
  for (const line of text.split('\n')) {
    const header = HUNK_HEADER.exec(line);
    if (header !== null) {
      close();
      current = {
        oldStart: startOf(
          Number(header[1]),
          header[2] === undefined ? undefined : Number(header[2]),
        ),
        newStart: startOf(
          Number(header[3]),
          header[4] === undefined ? undefined : Number(header[4]),
        ),
        lines: [],
      };
    } else if (
      current !== undefined &&
      (line.startsWith(' ') ||
        line.startsWith('-') ||
        line.startsWith('+') ||
        line.startsWith('\\'))
    ) {
      current.lines.push(line);
    }
  }
  close();
  return hunks;
}

/** jsdiff 对该补丁的解读；它拒绝时为 undefined。 */
function jsdiffHunks(text: string, path: string): PatchHunk[] | undefined {
  // 在第一个 hunk 之前合成 jsdiff 期望的文件头。
  const first = text.search(/^@@ /mu);
  const preamble = first === -1 ? text : text.slice(0, first);
  const withHeaders = /^--- /mu.test(preamble) ? text : `--- a/${path}\n+++ b/${path}\n${text}`;
  try {
    const files = JsDiff.parsePatch(withHeaders);
    return files.flatMap((file) =>
      file.hunks.map((hunk) => numberHunk(hunk.oldStart, hunk.newStart, hunk.lines)),
    );
  } catch {
    return undefined;
  }
}

/** 原始内容新增/删除作为新增/移除行的单个 hunk。 */
function contentHunk(text: string, kind: 'add' | 'delete'): PatchHunk {
  const body = text.endsWith('\n') ? text.slice(0, -1) : text;
  const marker = kind === 'add' ? '+' : '-';
  return numberHunk(1, 1, body === '' ? [] : body.split('\n').map((line) => `${marker}${line}`));
}

const CACHE_LIMIT = 64;
const cache = new Map<string, ParsedPatch>();

/** 解析单个文件的补丁（按文本、路径和变更类型缓存）。 */
export function parseFilePatch(diff: ToolPatchDiff): ParsedPatch {
  const key = `${diff.change ?? ''}\u0000${diff.path}\u0000${diff.patch}`;
  const known = cache.get(key);
  if (known !== undefined) return known;
  let hunks = /^@@ -\d/mu.test(diff.patch)
    ? (jsdiffHunks(diff.patch, diff.path) ?? lenientHunks(diff.patch))
    : [];
  if (
    hunks.length === 0 &&
    (diff.change === 'add' || diff.change === 'delete') &&
    diff.patch !== ''
  )
    hunks = [contentHunk(diff.patch, diff.change)];
  let added = 0;
  let removed = 0;
  let maxLineNo = 0;
  for (const hunk of hunks) {
    for (const line of hunk.lines) {
      if (line.kind === 'add') added += 1;
      else if (line.kind === 'del') removed += 1;
      maxLineNo = Math.max(maxLineNo, line.oldNo ?? 0, line.newNo ?? 0);
    }
  }
  const raw =
    hunks.length === 0 && diff.patch.trim() !== ''
      ? diff.patch.replace(/\n$/u, '').split('\n')
      : undefined;
  const parsed: ParsedPatch = {
    hunks,
    added,
    removed,
    maxLineNo,
    ...(raw === undefined ? {} : { raw }),
  };
  if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value!);
  cache.set(key, parsed);
  return parsed;
}

/** 被移动文件的目标路径（未移动时不存在）。 */
const movedTo = (diff: ToolPatchDiff): string | undefined =>
  diff.movePath === undefined || diff.movePath === diff.path ? undefined : diff.movePath;

/** 新增 / 删除文件的变更类型词。 */
const changeLabel = (diff: ToolPatchDiff): string | undefined =>
  diff.change === 'add'
    ? t('diff-patch-added')
    : diff.change === 'delete'
      ? t('diff-patch-deleted')
      : undefined;

/**
 * 补丁文件在其块上方渲染的头部。在多文件卡片中，
 * 每个文件得到路径行（`path` / `path → moved`，可点击，打开
 * `target`），后跟暗淡的 `suffix`（` · new file (+3 -0)`）。单个文件
 * 的路径已在卡片标题中，因此只得到暗淡的统计
 * 行（`(+1 -1)`、`new file (+3 -0)`、`→ moved.ts (+1 -1)`）。
 */
type PatchHeader =
  | {
      readonly kind: 'path';
      readonly path: string;
      readonly target: string;
      readonly suffix: string;
    }
  | { readonly kind: 'stat'; readonly text: string };

export function patchHeader(
  diff: ToolPatchDiff,
  parsed: ParsedPatch,
  multiFile: boolean,
): PatchHeader {
  const moved = movedTo(diff);
  const label = changeLabel(diff);
  const stat = `(+${parsed.added} -${parsed.removed})`;
  if (multiFile) {
    return {
      kind: 'path',
      path: moved === undefined ? diff.path : `${diff.path} > ${moved}`,
      target: moved ?? diff.path,
      suffix: `${label === undefined ? '' : ` | ${label}`} ${stat}`,
    };
  }
  return {
    kind: 'stat',
    text: [moved === undefined ? undefined : `> ${moved}`, label, stat]
      .filter((part): part is string => part !== undefined)
      .join(' '),
  };
}

/** 标题的纯文本（分栏视图分隔符、测试）。 */
export const patchHeaderText = (header: PatchHeader): string =>
  header.kind === 'path' ? `${header.path}${header.suffix}` : header.text;
