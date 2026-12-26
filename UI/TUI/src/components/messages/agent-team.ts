// UI/TUI/src/components/messages/agent-team.ts
/**
 * UI 侧的代理团队辅助函数。消息领域类型位于通道端口
 * （`view/contracts/channel-view.ts`）并重导出给 UI；本模块添加 Agent View
 * 的来源栈、compose 目标解析以及工作台的父/兄弟关系计算。
 */
import type { SubagentState } from '../../view/subagents';

export type {
  AgentIdentity,
  AgentMessageControl,
  AgentMessageState,
  AgentMessageSubmitInput,
  AgentMessageSubmitResult,
  AgentMessageView,
  AgentMessageVia,
} from '../../view/contracts/channel-view';

/** Agent View 的打开来源，即按 Esc 返回的位置。可选的 `panel` 标记表示
 *  入口来自侧边栏的代理界面，因此退出时返回该面板（保留路由），
 *  而不是同一屏幕的全屏形式。 */
export type AgentViewSource =
  | { readonly kind: 'chat'; readonly returnFocus: 'prompt' | 'transcript' }
  | { readonly kind: 'agents-dashboard'; readonly panel?: true }
  | { readonly kind: 'agent-detail'; readonly agentId: string; readonly panel?: true }
  | { readonly kind: 'transcript-card'; readonly rowId: number };

/** 输入框的目标，由名册解析得出：唯一的名称按名称寻址，
 *  重复的名称按稳定 id 寻址（仍可提交），而完全没有名称时
 *  不可提交，只显示提示。 */
export interface AgentComposeTarget {
  readonly agentId: string;
  /** 在名册中唯一 → 按名称寻址。 */
  readonly name?: string;
  /** 名称在代理间重复 → 通过稳定 id 寻址。 */
  readonly ambiguous?: true;
}

/** 根据名册的标签（描述）解析撰写目标：
 *  唯一标签按名称寻址，重复标签带有 `ambiguous`（
 *  编辑器显示稳定 id），完全无标签则保持无名。 */
export function agentComposeTargetOf(
  agentId: string,
  labels: ReadonlyMap<string, string>,
): AgentComposeTarget {
  const name = labels.get(agentId);
  if (name === undefined || name === '') return { agentId };
  let duplicates = 0;
  for (const other of labels.values()) if (other === name) duplicates += 1;
  return duplicates > 1 ? { agentId, name, ambiguous: true } : { agentId, name };
}

// ── 工作台父子/兄弟计算 ───────────────────────────────────────────

/** 谁生成了某个 agent，仅限数据能够证明的程度。'main' =
 *  会话的主循环（depth 1，SDK 的生成深度定义）。
 *  'agent' = 具名的父 agent。'unknown' = 没有父 id 的 depth >= 2
 *  （旧元数据）：绝不归并到 'main' 或同一深度的
 *  agent 中。 */
export type AgentParentFact =
  | { readonly kind: 'main' }
  | { readonly kind: 'agent'; readonly agentId: string }
  | { readonly kind: 'unknown' };

/** 根据名册自身字段得出的单个名册行的父级信息。 */
function agentParentFactOf(agent: Pick<SubagentState, 'parentAgentId' | 'depth'>): AgentParentFact {
  if (agent.parentAgentId !== undefined) return { kind: 'agent', agentId: agent.parentAgentId };
  if (agent.depth === 1) return { kind: 'main' };
  return { kind: 'unknown' };
}

/** VIEWED 代理的父级事实，让已加载转录的
 *  显式父级覆盖名册中的父级（磁盘副本是持久
 *  真相；仍在加载或缺失的转录保留名册事实）。
 *  transcriptParent 遵循 SubagentTranscriptPage.parentAgentId：null =
 *  深度 1 或旧格式，因此它只有与深度 1 一起才能证明是 'main'。 */
function viewedAgentParentFact(
  agent: SubagentState,
  transcriptParent: string | null | undefined,
): AgentParentFact {
  if (transcriptParent !== undefined && transcriptParent !== null)
    return { kind: 'agent', agentId: transcriptParent };
  if (transcriptParent === null && agent.depth === 1) return { kind: 'main' };
  return agentParentFactOf(agent);
}

/** 所查看代理的可切换邻域：其父级及其
 *  兄弟，即具有相同已知父级的名册代理。仅深度相同
 *  绝不构成兄弟；父级未知时不产生任何兄弟。 */
export function agentNeighbourhood(
  self: SubagentState,
  roster: readonly SubagentState[],
  transcriptParent: string | null | undefined,
): { readonly parent: AgentParentFact; readonly siblings: readonly SubagentState[] } {
  const parent = viewedAgentParentFact(self, transcriptParent);
  const parentOf = (other: SubagentState): AgentParentFact => agentParentFactOf(other);
  const sameParent = (other: SubagentState): boolean => {
    if (parent.kind === 'main') return parentOf(other).kind === 'main';
    if (parent.kind === 'agent') {
      const otherParent = parentOf(other);
      return otherParent.kind === 'agent' && otherParent.agentId === parent.agentId;
    }
    return false;
  };
  const siblings =
    parent.kind === 'unknown'
      ? []
      : roster.filter((other) => other.agentId !== self.agentId && sameParent(other));
  return { parent, siblings };
}
