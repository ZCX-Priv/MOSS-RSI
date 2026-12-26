// UI/TUI/src/lib/file-suggestions.ts
import type {
  FileCandidate,
  MentionCandidate,
  ProvidedMentionCandidate,
} from '../view/contracts/channel-catalog';
export type {
  FileCandidate,
  FileCandidateKind,
  MentionCandidate,
  ProvidedMentionCandidate,
  WorkspaceMentionCandidate,
} from '../view/contracts/channel-catalog';

function fuzzySubsequenceScore(query: string, candidate: string): number | undefined {
  const needle = query.toLocaleLowerCase();
  const haystack = candidate.toLocaleLowerCase();
  if (!needle) return 0;
  let cursor = 0;
  let first = -1;
  let gaps = 0;
  for (const char of needle) {
    const found = haystack.indexOf(char, cursor);
    if (found === -1) return undefined;
    if (first === -1) first = found;
    gaps += found - cursor;
    cursor = found + 1;
  }
  const prefixBonus = first === 0 ? 20 : 0;
  const boundaryBonus = first > 0 && /[\\/_. -]/.test(haystack[first - 1] ?? '') ? 8 : 0;
  return needle.length * 10 + prefixBonus + boundaryBonus - gaps - haystack.length / 100;
}

/**
 * 将插件提供者行（tuiMentions）合并进已排序的文件列表。文件
 * 保持原有顺序；提供者行使用相同的模糊评分器对其标签评分，
 * 并放在第一个被它超过的文件之前（平局时文件优先），
 * 而标签不匹配 `query` 的行则按提供者顺序排在后面。
 * 没有可合并内容时返回 `files` 本身，因此没有
 * 提供者的宿主会原样渲染仅文件列表。
 */
export function mergeMentionCandidates(
  files: readonly FileCandidate[],
  provided: readonly ProvidedMentionCandidate[],
  query: string,
): readonly MentionCandidate[] {
  if (provided.length === 0) return files;
  const scored = provided.map((candidate, order) => ({
    candidate,
    order,
    score: fuzzySubsequenceScore(query, candidate.label) ?? -Infinity,
  }));
  const matched = scored
    .filter((entry) => Number.isFinite(entry.score))
    .sort((a, b) => b.score - a.score || a.order - b.order);
  const merged: MentionCandidate[] = [];
  let next = 0;
  for (const file of files) {
    while (next < matched.length && matched[next]!.score > file.score)
      merged.push(matched[next++]!.candidate);
    merged.push(file);
  }
  while (next < matched.length) merged.push(matched[next++]!.candidate);
  for (const entry of scored) if (!Number.isFinite(entry.score)) merged.push(entry.candidate);
  return merged;
}

export function preserveSelection<T extends { readonly id: string }>(
  previous: T | undefined,
  next: readonly T[],
  fallback = 0,
): number {
  if (previous) {
    const index = next.findIndex((candidate) => candidate.id === previous.id);
    if (index >= 0) return index;
  }
  return next.length === 0 ? 0 : Math.min(Math.max(0, fallback), next.length - 1);
}
