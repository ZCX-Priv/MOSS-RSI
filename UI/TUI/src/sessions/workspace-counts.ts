// UI/TUI/src/sessions/workspace-counts.ts
import type { SessionSummary } from '../view/contracts/channel-session';
import { normalizeWorkspaceCwd } from './view';

/** 工作区监视器显示的会话数，包含实时末端。 */
export function visibleWorkspaceSessions(
  sessions: readonly SessionSummary[],
  currentId: string,
): readonly SessionSummary[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const ancestors = new Set<string>();
  let cursor = byId.get(currentId);
  while (cursor?.kind.kind === 'fork') {
    const parent = cursor.kind.parent;
    if (parent === undefined || ancestors.has(parent)) break;
    ancestors.add(parent);
    cursor = byId.get(parent);
  }
  return sessions.filter(
    (session) =>
      !session.archived &&
      session.hasPrompt &&
      session.kind.kind !== 'subagent' &&
      !ancestors.has(session.id),
  );
}

/** 按精确规范化后的工作目录统计已过滤的列表。 */
export function workspaceSessionCounts(
  sessions: readonly SessionSummary[],
): ReadonlyMap<string, number> {
  const counts = new Map<string, number>();
  for (const session of sessions) {
    const key = normalizeWorkspaceCwd(session.cwd);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}
