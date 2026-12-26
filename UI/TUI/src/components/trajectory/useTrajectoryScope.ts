// UI/TUI/src/components/trajectory/useTrajectoryScope.ts
/**
 * 轨迹场景与侧边栏共享的 scope 状态及带范围的数据平面。
 *
 * 该 hook 负责三件否则两个界面会产生分歧的事：
 *
 * - 通道名单，宽容地读取（trajectoryLanes 是可选
 *   能力——没有通道归属的源不提供过滤器）；
 * - 带范围的节点列表 + 事件快照，所有下游区域
 *   （查询、波形、账本、检查器、热点）都由此渲染——唯一的
 *   替换点，因此带范围的视图绝不会在通道的账本上
 *   显示会话的波形；
 * - 通道折叠本身，按 scope 保持增量，正如 Chat
 *   维护主折叠那样：渲染期间依据通道快照的前缀身份
 *   扩展，scope 切换时从头重新折叠。
 */

import React from 'react';

import type { TuiRuntime } from '../../view/contracts/ui-policy';
import {
  emptyTrajectory,
  extendTrajectory,
  type RawTrajEvent,
  type TrajBuild,
  type TrajectoryLane,
} from '../../view/trajectory';
import type { TrajNode } from '../../view/types';
import { drillScopeFrom, nextScope, type TrajScope } from './scope';

const NO_EVENTS: readonly RawTrajEvent[] = [];
const NO_LANES: readonly TrajectoryLane[] = [];

/** 单个作用域数据平面：要渲染的行以及要检查的日志。 */
interface ScopedTrajectory {
  readonly nodes: readonly TrajNode[];
  readonly events: readonly RawTrajEvent[];
  /**
   * 聚合器所读取的作用域构建结果。对于 lane 作用域，是 lane 自身的增量构建；
   * 对于 parent-turn，是主构建上的派生视图（节点被过滤，时间槽共享）；
   * 对于 session，是主构建本身，不做改动。
   */
  readonly build: TrajBuild;
}

export function useTrajectoryScope(
  channel: TuiRuntime | undefined,
  build: TrajBuild,
): {
  readonly scope: TrajScope;
  readonly lanes: readonly TrajectoryLane[];
  readonly scoped: ScopedTrajectory;
  /** 下钻键 / chip 点击：从聚焦行下钻，或循环切换。 */
  drill(node: TrajNode | undefined): void;
  /** Esc 的第一层：当非会话作用域消费了该按键时为 true。 */
  popScope(): boolean;
} {
  const [scope, setScope] = React.useState<TrajScope>({ kind: 'session' });
  // 当主构建增长时重建名册（lane 在……时注册
  // subagent.start，它会追加到主日志）——相同的陈旧
  // 其他每次渲染读取都遵循的契约。
  const lanes = React.useMemo(
    // oxlint-disable-next-line react-hooks/exhaustive-deps
    () =>
      channel !== undefined && typeof channel.trajectoryLanes === 'function'
        ? channel.trajectoryLanes()
        : NO_LANES,
    [channel, build],
  );
  /** 泳道折叠，按作用域键控，以便切换时从头重新折叠。 */
  const laneBuildRef = React.useRef<{ readonly key: string; build: TrajBuild | null }>({
    key: '',
    build: null,
  });

  // 父轮次视图派生自主构建；已记忆化，以便
  // 动画 tick 不会重新过滤账本并使每个
  // 以作用域构建为键的聚合。
  const parentTurn = scope.kind === 'parent-turn' ? scope.turn : undefined;
  const parentTurnBuild = React.useMemo((): TrajBuild | undefined => {
    if (parentTurn === undefined) return undefined;
    const filtered = build.nodes.filter((node) => node.turn === parentTurn);
    return {
      source: build.source,
      nodes: filtered,
      timing: build.timing,
      counts: build.counts,
      state: build.state,
    };
  }, [build, parentTurn]);

  let nodes: readonly TrajNode[] = build.nodes;
  let events: readonly RawTrajEvent[] = NO_EVENTS;
  let scopedBuild: TrajBuild = build;
  if (scope.kind === 'agent' || scope.kind === 'descendants') {
    const descendants = scope.kind === 'descendants';
    const key = scope.agentId + ':' + (descendants ? 'd' : 'a');
    if (laneBuildRef.current.key !== key) laneBuildRef.current = { key, build: null };
    // 每次渲染增量扩展（泳道的事件增长而无需
    // 主构建变化——以主构建为键的 memo 永远看不到
    // 尾部；Chat 自身的主折叠遵循相同的渲染期模式）。
    const snapshot =
      channel !== undefined && typeof channel.trajectoryLaneEvents === 'function'
        ? (channel.trajectoryLaneEvents(scope.agentId, descendants) as readonly RawTrajEvent[])
        : NO_EVENTS;
    laneBuildRef.current.build = extendTrajectory(laneBuildRef.current.build, snapshot);
    scopedBuild = laneBuildRef.current.build ?? emptyTrajectory();
    nodes = scopedBuild.nodes;
    events = snapshot;
  } else if (parentTurnBuild !== undefined) {
    // 委派轮次中主 lane 的行：一个派生视图（该
    // 时间槽保持主构建的——以 turn:step 为键，它们回应
    // 本轮 TTFT/解码问题完全一致）。
    nodes = parentTurnBuild.nodes;
    events = (channel?.traceEvents?.() ?? NO_EVENTS) as readonly RawTrajEvent[];
    scopedBuild = parentTurnBuild;
  } else {
    events = (channel?.traceEvents?.() ?? NO_EVENTS) as readonly RawTrajEvent[];
  }

  const drill = React.useCallback(
    (node: TrajNode | undefined): void => {
      setScope((previous) => {
        if (previous.kind === 'session') return drillScopeFrom(node, lanes) ?? previous;
        return nextScope(previous, lanes, build.nodes);
      });
    },
    [lanes, build],
  );

  const popScope = React.useCallback((): boolean => {
    if (scope.kind === 'session') return false;
    setScope({ kind: 'session' });
    return true;
  }, [scope]);

  return { scope, lanes, scoped: { nodes, events, build: scopedBuild }, drill, popScope };
}
