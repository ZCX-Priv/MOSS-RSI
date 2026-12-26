// UI/TUI/src/components/trajectory/scope.ts
/**
 * 轨迹范围——跨 agent 的下钻选择器（当前 agent /
 * 委派回合 / 全部后代）。
 *
 * scope 是一个纯值，描述轨迹界面渲染哪个通道的行。
 * `session` 是默认值，也是引入 scope 之前的行为；
 * 其余三种都以某一个下钻目标 agent 为锚点：
 *
 *  - `agent`        该 agent 自己的通道日志（其工具、其消息）；
 *  - `parent-turn`  委派回合中主通道的行——
 *                   即派生发生时的上下文；
 *  - `descendants`  该 agent 的整个子树按发出顺序合并。
 *
 * 只有纯逻辑（无 React、无 i18n）：各界面通过
 * {@link scopeChipParts} 构建芯片文本，并通过 {@link drillScopeFrom}
 * / {@link nextScope} 驱动循环切换。
 */

import type { TrajectoryLane } from '../../view/trajectory';
import type { TrajNode } from '../../view/types';

/** 轨迹界面渲染哪条通道的行。 */
export type TrajScope =
  | { readonly kind: 'session' }
  | { readonly kind: 'agent'; readonly agentId: string; readonly label: string }
  | {
      readonly kind: 'parent-turn';
      readonly agentId: string;
      readonly label: string;
      readonly turn: number;
    }
  | { readonly kind: 'descendants'; readonly agentId: string; readonly label: string };

/** 泳道的显示标签：其 description，否则 model，否则 id 开头。 */
function laneLabelOf(lane: TrajectoryLane): string {
  if (lane.label !== undefined && lane.label !== '') return lane.label;
  if (lane.model !== undefined && lane.model !== '') return lane.model;
  return lane.agentId.slice(0, 8);
}

/**
 * 账本行可下钻的通道：`subagent` 描述符行直接命名
 * 其代理（中立来源盖上 `agentId`）；
 * 委派工具行通过其 `callId` 锚定一个代理。
 */
function laneOfNode(
  node: TrajNode | undefined,
  lanes: readonly TrajectoryLane[],
): TrajectoryLane | undefined {
  if (node === undefined) return undefined;
  if (node.agentId !== undefined) return lanes.find((lane) => lane.agentId === node.agentId);
  if (node.callId !== undefined) return lanes.find((lane) => lane.callId === node.callId);
  return undefined;
}

/**
 * The MAIN-lane turn a lane's delegating call landed in — the 父回合 a
 * drilldown can jump back to. `undefined` when the anchor call never
 * folded into the main ledger (or the lane registered without a call).
 */
function parentTurnOf(lane: TrajectoryLane, mainNodes: readonly TrajNode[]): number | undefined {
  if (lane.callId === undefined) return undefined;
  for (const node of mainNodes) {
    if (node.callId === lane.callId && (node.kind === 'tool' || node.kind === 'subtool'))
      return node.turn;
  }
  return undefined;
}

/** 深入聚焦行所指名的泳道；`undefined` = 不可深入。 */
export function drillScopeFrom(
  node: TrajNode | undefined,
  lanes: readonly TrajectoryLane[],
): TrajScope | undefined {
  const lane = laneOfNode(node, lanes);
  return lane === undefined
    ? undefined
    : { kind: 'agent', agentId: lane.agentId, label: laneLabelOf(lane) };
}

/**
 * The drill key's cycle: 当前 Agent → 父回合 → 全部后代 → 会话. The parent
 * turn is skipped when it cannot be resolved; a scope whose lane vanished
 * (a reset) falls straight back to the session.
 */
export function nextScope(
  scope: TrajScope,
  lanes: readonly TrajectoryLane[],
  mainNodes: readonly TrajNode[],
): TrajScope {
  if (scope.kind === 'session') return scope;
  const lane = lanes.find((entry) => entry.agentId === scope.agentId);
  if (lane === undefined) return { kind: 'session' };
  if (scope.kind === 'agent') {
    const turn = parentTurnOf(lane, mainNodes);
    return turn === undefined
      ? { kind: 'descendants', agentId: lane.agentId, label: laneLabelOf(lane) }
      : { kind: 'parent-turn', agentId: lane.agentId, label: laneLabelOf(lane), turn };
  }
  if (scope.kind === 'parent-turn')
    return { kind: 'descendants', agentId: lane.agentId, label: laneLabelOf(lane) };
  return { kind: 'session' };
}

/** 作用域标签的 i18n key 与插值参数（`undefined` = 隐藏）。 */
export function scopeChipParts(scope: TrajScope):
  | {
      readonly key:
        'trajectory-view-agent' | 'trajectory-view-parent' | 'trajectory-view-descendants';
      readonly params: Readonly<Record<string, string | number>>;
    }
  | undefined {
  switch (scope.kind) {
    case 'agent':
      return { key: 'trajectory-view-agent', params: { label: scope.label } };
    case 'parent-turn':
      return { key: 'trajectory-view-parent', params: { turn: scope.turn } };
    case 'descendants':
      return { key: 'trajectory-view-descendants', params: { label: scope.label } };
    default:
      return undefined;
  }
}
