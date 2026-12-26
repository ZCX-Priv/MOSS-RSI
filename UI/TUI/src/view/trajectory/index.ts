// UI/TUI/src/view/trajectory/index.ts
/**
 * 轨迹投影——适配器侧的聚合导出入口。
 *
 * 此目录是轨迹功能中唯一允许导入
 * 官方私有包 的部分（由 `verify-adapter-boundary` 强制执行）。场景、
 * 账本、波形带和热点视图都是基于此处重新导出的类型和
 * 函数的纯 UI；它们从不直接接触会话事件。
 *
 * @module @moss/tui/trajectory
 */

export {
  buildTrajectory,
  emptyTrajectory,
  extendTrajectory,
  type StepTiming,
  type TrajBuild,
} from './projection';

export { aggregate, forEachCall, sortRows } from './aggregate';

export { inspectNode, type InspectDetail, type InspectSection } from './inspect';

export type { RawTrajEvent } from './guards';

export { channelOf, columnOfIndex, dominantChannel, projectWave } from './wave';

export { createAgentTrajectorySource, type AgentTrajectorySource } from './agent-source';

export {
  BURST_MIN,
  burstDurationMs,
  burstErrors,
  burstRunning,
  HOTSPOT_SORTS,
  previewText,
  WAVE_PROJECTIONS,
  type HotspotRow,
  type HotspotSort,
  type TrajAggregate,
  type TrajBurst,
  type TrajKind,
  type TrajNode,
  type TrajStatus,
  type TrajTokens,
  type TrajTotals,
  type TrajectoryLane,
  type WaveBand,
  type WaveBucket,
  type WaveChannel,
  type WaveProjection,
} from './types';
