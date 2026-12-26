// UI/TUI/src/components/team-roster.ts
/**
 * agents 界面中的 Agent Teams（issue #1241，阶段 2）：将会话的 `TeamView`
 * 及其子代理行折叠为仪表板所渲染的内容。两种上游形态都以相同的 `TeamView` 到达：
 * 旧版 roster wire 的持久成员，或 `0.2.2-rc.2` selection wire 中在
 * `team-roster.ts` 里组合的 Lead 加具名子代理。队友是 Lead 的可续接子代理，
 * 其行 id 即成员 id，因此两者按 id 连接；任何一方都不覆盖另一方的状态
 * （见 `teamMemberStatus`）。纯函数：无 I/O，无后端导入。
 */
import type { TeamMember, TeamTask, TeamView } from '../view/contracts/channel-view';
import type { SubagentState } from '../view/subagents';

/** 成员显示的状态：先取持久的 `phase`，再取 run。`active`
 *  表示处于活动状态但本会话看不到其 run 的成员（队友自己的
 *  subagent 行从不包含其兄弟成员）。 */
export type TeamMemberStatus = 'provisioning' | 'running' | 'idle' | 'active' | 'failed';

/** 一个队友，在宿主宣布后附带其子代理行。 */
export interface TeamMemberRow {
  readonly member: TeamMember;
  readonly subagent?: SubagentState;
  readonly status: TeamMemberStatus;
}

interface TeamDashboardModel {
  readonly lead?: TeamMember;
  /** 屏幕上的会话是否为 Lead（其子代理行即队友）。 */
  readonly viewedFromLead: boolean;
  readonly teammates: readonly TeamMemberRow[];
  /** 非团队成员的子代理行（workflow / ralph 派生的）。 */
  readonly others: readonly SubagentState[];
}

/**
 * 成员的显示状态。失败的 `phase` 是持久的且优先；provisioning 尚无运行。
 * 活动成员仅在其行运行时才在运行：已结束的轮次使成员存活并等待
 * （消息会唤醒它），因此已完成——或失败、或缺失——的运行读作空闲，绝非完成。
 * @param member - 名册行。
 * @param subagent - 成员的子代理行（若有）。
 * @param runKnown - 子代理行是否属于 Lead（默认）。
 * @returns 要渲染的状态。
 */
function teamMemberStatus(
  member: TeamMember,
  subagent: SubagentState | undefined,
  runKnown = true,
): TeamMemberStatus {
  if (member.phase === 'failed') return 'failed';
  if (member.phase === 'provisioning') return 'provisioning';
  if (!runKnown) return 'active';
  return subagent?.status === 'running' || subagent?.status === 'starting' ? 'running' : 'idle';
}

/**
 * 将名册与 subagent 行合并。
 * @param team - 会话的团队。
 * @param subagents - 会话的 subagent 行。
 * @param sessionId - 当前屏幕上的会话；位于某个队友内部时，其行是
 *   它自己的子级，绝不与名册合并。
 * @returns Lead、按名册顺序排列的队友，以及其余行。
 */
export function teamDashboardModel(
  team: TeamView,
  subagents: readonly SubagentState[],
  sessionId?: string,
): TeamDashboardModel {
  const viewedFromLead = sessionId === undefined || sessionId === team.leadSessionId;
  const byId = new Map<string, SubagentState>();
  if (viewedFromLead) for (const row of subagents) byId.set(row.agentId, row);
  const teammates: TeamMemberRow[] = [];
  const memberIds = new Set<string>();
  for (const member of team.members) {
    if (member.role !== 'teammate') continue;
    const subagent = byId.get(member.id);
    if (subagent !== undefined) memberIds.add(member.id);
    teammates.push({
      member,
      status: teamMemberStatus(member, subagent, viewedFromLead),
      ...(subagent === undefined ? {} : { subagent }),
    });
  }
  const lead = team.members.find((member) => member.role === 'lead');
  return {
    ...(lead === undefined ? {} : { lead }),
    viewedFromLead,
    teammates,
    others: subagents.filter((row) => !memberIds.has(row.agentId)),
  };
}

/**
 * 名单上的队友：已知正在运行或正在准备的队友，以及
 * 可能正在运行的队友。在队友内部看不到兄弟队友的
 * 运行情况，因此活跃的兄弟队友属于 `unseen`；屏幕上的队友
 * 本身不计入任何一类。
 * @param team - 会话的团队。
 * @param subagents - 会话的 subagent 行。
 * @param sessionId - 屏幕上的会话。
 * @returns 三个计数。
 */
export function teamMemberCounts(
  team: TeamView,
  subagents: readonly SubagentState[],
  sessionId?: string,
): { readonly total: number; readonly active: number; readonly unseen: number } {
  const { teammates } = teamDashboardModel(team, subagents, sessionId);
  const counted = teammates.filter((row) => row.member.id !== sessionId);
  return {
    total: teammates.length,
    active: counted.filter((row) => row.status === 'running' || row.status === 'provisioning')
      .length,
    unseen: counted.filter((row) => row.status === 'active').length,
  };
}

/** 任务板的已完成 / 总数。 */
export function teamTaskProgress(tasks: readonly TeamTask[]): {
  readonly completed: number;
  readonly total: number;
} {
  return {
    completed: tasks.filter((task) => task.status === 'completed').length,
    total: tasks.length,
  };
}

/** 仍被某个阻塞项阻挡的待处理任务。 */
export function isTeamTaskBlocked(task: TeamTask): boolean {
  return task.status === 'pending' && !task.ready;
}
