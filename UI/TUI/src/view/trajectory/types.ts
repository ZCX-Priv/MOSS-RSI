// UI/TUI/src/view/trajectory/types.ts
/**
 * 轨迹投影——适配器侧折叠与 UI 侧场景共享的数据契约
 * （issue #80 演进）。
 *
 * 两条规则塑造了这里的每个类型，二者都存在是因为该投影
 * 供给一个每次按键都会重绘的终端：
 *
 * 1. **节点携带引用，绝不携带派生副本。** 节点的 `detail` 是
 *    日志中原样的原始事件字符串——JS 字符串不可变且共享，保留一个只花一个
 *    指针，而在折叠时展平或截断会为会话中的每个工具参数分配第二份副本，
 *    并且固化一个终端尚未选择的宽度。视图对即将绘制的约 15 行调用
 *    {@link previewText}；其余内容保持不动。
 * 2. **完整内容根本不保留。** `seq`/`endSeq` 指向所属事件，
 *    检查器按需从会话自身不可变快照重新读取它们。
 *    投影是索引，不是镜像。
 */

/** 轨迹节点可携带的行类型。 */
export type TrajKind =
  | 'turn'
  | 'step'
  | 'user'
  | 'assistant'
  | 'thinking'
  | 'tool'
  | 'subtool'
  | 'retry'
  | 'approval'
  | 'compaction'
  | 'system'
  | 'context'
  | 'todo';

/** 区间结果；未闭合的区间在闭合者到达前保持 `running`。 */
export type TrajStatus = 'running' | 'ok' | 'error';

/** 每条消息的 token 统计，仅当适配器报告时存在。 */
export interface TrajTokens {
  readonly input: number;
  readonly output: number;
  readonly think: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
}

/**
 * 连续同名调用折叠为一行账本。
 *
 * 折叠用一个携带此 burst 的*合成*节点替换该连续段；`members` 保存原始节点，
 * 它们仍存活，且仍是括号配对映射在其闭合到达时修改的对象。因此总计在读取时派生
 * （{@link burstDurationMs}、{@link burstErrors}）而非增量维护——折叠后闭合的成员
 * 无需簿记，也不存在会绊倒遍历器的头/成员自引用。
 */
export interface TrajBurst {
  /** 所有成员共用的工具名。 */
  readonly name: string;
  /** 所有折叠后的调用，按日志顺序。 */
  readonly members: readonly TrajNode[];
}

/** 括号已闭合的突发成员的自身时长总和。 */
export function burstDurationMs(burst: TrajBurst): number {
  let total = 0;
  for (const member of burst.members) total += member.durationMs ?? 0;
  return total;
}

/** 失败的突发成员数量。 */
export function burstErrors(burst: TrajBurst): number {
  let count = 0;
  for (const member of burst.members) if (member.status === 'error') count += 1;
  return count;
}

/** 任一突发成员仍在运行时为 true。 */
export function burstRunning(burst: TrajBurst): boolean {
  return burst.members.some((member) => member.status === 'running');
}

/**
 * 轨迹账本中的一行。
 *
 * 在消费起始事件时填充的字段为 `readonly`；由之后的关闭事件补全的字段
 * （`endSeq`、`durationMs`、`status`……）可变，与折叠的就地括号配对一致。
 */
export interface TrajNode {
  /** 起始事件的 Seq —— 检查器的查找键。 */
  readonly seq: number;
  /** 起始事件的 Epoch 毫秒时间戳。 */
  readonly time: number;
  readonly kind: TrajKind;
  /** 所属轮次；对首个 `turn/start` 之前的事件为 0。 */
  readonly turn: number;
  /** 所属步骤（若事件携带）。 */
  readonly step?: number;
  /**
   * 简短且已有界的标签：工具名、`turn 3`、重试码。可安全
   * 原样渲染——它从不包含用户或模型的散文。
   */
  readonly label: string;
  /** 原始单行预览来源（参数、消息文本）。绝不展平。 */
  readonly detail?: string;
  /** 在 `→` 之后渲染的原始结果预览源。永不展平。 */
  outcome?: string;
  /** 结束事件的 Seq（一旦落定）。 */
  endSeq?: number;
  /** 自身的挂钟时长，在括号闭合时填入。 */
  durationMs?: number;
  status?: TrajStatus;
  /** 消息级 token 统计（仅助手行）。 */
  tokens?: TrajTokens;
  /** 工具调用身份，用于 `tool/call` ↔ `tool/result` 配对。 */
  readonly callId?: string;
  /** 代码运行器子调用身份（0.1.5 之前为 `tool/code-dispatch*`，之后为 `tool/ptc-dispatch*`）。 */
  readonly subCallId?: string;
  /** 当 `status === 'error'` 时的失败标识（例如 `RATE_LIMIT`）。 */
  errorCode?: string;
  /** `retry` 行的尝试次数（每个重试序列一行）。 */
  attempts?: number;
  /**
   * 设置在用替身表示折叠的同名调用序列的合成节点上。
   * 该节点本身不属于这些成员。
   */
  readonly burst?: TrajBurst;
  /**
   * 当此节点属于种子历史时为 true——即从恢复/分叉的
   * 日志重放的事件，而非本生命周期产生的事件。场景
   * 会将其变暗，使恢复会话继承的过去在视觉上有所区分。
   * 可变，因为只有最后一个 `session/end-seed` 界定继承
   * 范围，因此重新播种的日志会重新标记其之前折叠的行。
   */
  seed?: boolean;
  /**
   * `subagent/descriptor` 行所指的子代理——下钻锚点。
   * 仅当发射源知道该 id 时才存在（中性 AgentEvent 折叠）；MOSS 描述符载荷
   * 早于该字段，其行不携带任何值。
   */
  readonly agentId?: string;
}

/** 折叠为 {@link TrajBurst} 的最小运行长度。 */
export const BURST_MIN = 3;

/**
 * 一条轨迹下钻泳道。ports 模块拥有这套词汇
 * （与 {@link RawTrajEvent} 相同的分层）；
 * 在此重新导出，使 trajectory barrel 仍是 UI 的唯一导入入口。
 */
export type { TrajectoryLane } from '../contracts/channel-view';

/** 节点在波浪带中贡献的时间线通道。 */
export type WaveChannel = 'input' | 'model' | 'tool';

/** 波浪带的一列。 */
export interface WaveBucket {
  /** 归一化前此列的总权重。 */
  weight: number;
  /**
   * 此列中的行数，不计代价。
   *
   * 与 `weight` 分开，因为结构行（回合/步骤）有意
   * 不贡献代价——它们的跨度属于其子节点——但包含
   * 一个结构行的列并非空列。将两者混为一谈会把这类列渲染为间隙，
   * 在状态行尺度下让条带看起来像坏了而不是安静。
   */
  count: number;
  /** 各通道权重；主导通道决定该列的颜色。 */
  readonly channels: { input: number; model: number; tool: number };
  /** 任一成员失败。 */
  error: boolean;
  /** 任一成员是 `llm/retry`。 */
  retry: boolean;
  /** 任一成员仍在运行。 */
  running: boolean;
  /** 此列中第一个节点的账本索引，用于点击定位。 */
  firstIndex: number;
}

/** 在特定列数下投影出的波形带。 */
export interface WaveBand {
  readonly buckets: readonly WaveBucket[];
  /**
   * 映射到最高字形的权重——非空列的第 95 百分位，
   * 而非最大值。高于它的列钳制为完整方块。
   */
  readonly peak: number;
  /**
   * 最低的非空桶权重。字形级别在此值与 {@link peak}
   * 之间归一化，而非从零开始：典型桶已经接近
   * `log1p(peak)` 的一半，因此以零为基准的刻度会让
   * 字形渐变的下半段永远闲置，整条带看起来像一片平坦的涂抹。
   */
  readonly floor: number;
  /** 作为 `[turn, bucketIndex]` 的轮次边界标记，用于标尺行。 */
  readonly turns: readonly (readonly [number, number])[];
}

/** 波形带如何将节点映射到列。 */
export type WaveProjection =
  /** 节点索引范围每个等分切片对应一列。 */
  | 'sequence'
  /** 与挂钟成比例的列数，包含空闲间隙。 */
  | 'time'
  /** 与墙钟时间成比例的列，空闲间隙已被压缩掉。 */
  | 'compressed';

/** `m` 键的有序循环。 */
export const WAVE_PROJECTIONS: readonly WaveProjection[] = ['sequence', 'time', 'compressed'];

/** 热点视图的一行：一个具名成本桶。 */
export interface HotspotRow {
  readonly label: string;
  /** 所有成员的挂钟时间总和。 */
  readonly totalMs: number;
  readonly count: number;
  /** 该组带记账时的 token 总和。 */
  readonly tokens: number;
  /** 对表示失败代价（重试退避）的行返回 true。 */
  readonly error?: boolean;
  /** 组第一个成员的账本索引，供 `Enter` 定位。 */
  readonly firstIndex: number;
}

/** 热点视图的三个分区加上会话总计。 */
export interface TrajAggregate {
  /** 按工具名，以 `totalMs` 降序排列。 */
  readonly tools: readonly HotspotRow[];
  /** 模型侧代价：解码、首 token 时间、重试退避。 */
  readonly model: readonly HotspotRow[];
  /** 按轮次，以 `totalMs` 降序排列。 */
  readonly turns: readonly HotspotRow[];
  readonly totals: TrajTotals;
}

/** 在场景标题和状态徽标中显示的会话级计数器。 */
export interface TrajTotals {
  readonly turns: number;
  readonly steps: number;
  /** 突发折叠后的账本行。 */
  readonly rows: number;
  /** 突发折叠前的工具 + 子工具调用计数。 */
  readonly calls: number;
  readonly errors: number;
  readonly retries: number;
  /** 从首个到末个事件的挂钟时间。 */
  readonly spanMs: number;
  /** 汇总的工具自身耗时。 */
  readonly toolMs: number;
  /** 助手解码总时长（首 token → 完成）。 */
  readonly decodeMs: number;
  /** 汇总的首 token 时间。 */
  readonly ttftMs: number;
  /** 贡献了 TTFT 样本的步骤数。 */
  readonly ttftSamples: number;
  /** 汇总的重试退避。 */
  readonly retryMs: number;
  readonly tokens: TrajTokens;
}

/** 热点排序键，通过 `t` 键循环切换。 */
export type HotspotSort = 'duration' | 'count' | 'tokens';

/** `t` 键的有序循环。 */
export const HOTSPOT_SORTS: readonly HotspotSort[] = ['duration', 'count', 'tokens'];

/**
 * 折叠空白并限制原始 detail 字符串的长度，用于单行显示。
 *
 * 扫描是有界的：只检查前 `limit * 4 + 16` 个代码单元，因此 200 KB 的工具结果
 * 与 200 字节的开销相同。这是原始 detail 变成显示字符串的唯一位置，
 * 且它按绘制行执行，从不按存储节点执行。
 *
 * @param raw - 不可信的消息、参数或结果文本。
 * @param limit - 返回的最大字符数，不含省略号。
 * @returns 展平的预览，源文本更长时以 `…` 结尾。
 */
export function previewText(raw: string, limit: number): string {
  if (limit <= 0) return '';
  // 有界窗口：留出足够余量，使折叠连续空白后仍
  // 在最坏的真实情况下产出 `limit` 个可见字符。
  const window = raw.slice(0, limit * 4 + 16);
  const flat = window.replace(/\s+/g, ' ').trim();
  if (flat.length <= limit) {
    // 仅当窗口覆盖整个源时才权威；一个源
    // 即使窗口塌缩，长于窗口的内容仍会被截断
    // 低于限制。
    return raw.length <= window.length ? flat : `${flat}...`;
  }
  return `${flat.slice(0, limit)}...`;
}
