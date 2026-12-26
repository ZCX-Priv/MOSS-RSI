// UI/TUI/src/view/trajectory/wave.ts
/**
 * 波形带投影——整个会话压缩到一行字形上。
 *
 * 这条带无需读一个字就能回答：本会话有多长、哪里密集、哪里空闲、
 * 哪里失败，以及我现在正在看哪里。它是轨迹的粗粒度导航轴——
 * 几次按键即可跨越在账本中需要几十次滚动才能走过的会话。
 *
 * ## 三种投影，一种形状
 *
 * `sequence` 给每行相等宽度——最适合扫视*发生了什么*。
 * `time` 映射真实挂钟时间，因此五分钟的工具调用肉眼可见为五分钟，
 * 空闲间隔肉眼可见为空闲。`compressed` 保留挂钟比例，但限制每行之间的
 * 间隔，适合在两段工作爆发之间整夜空闲的会话。
 *
 * ## 纯度与成本
 *
 * {@link projectWave} 是纯函数，复杂度 O(nodes + columns)。仅在
 * 节点数、列数或投影变化时重新计算——调用方恰好按这三者记忆化，
 * 因此这里不设缓存。
 */

import {
  burstErrors,
  type TrajNode,
  type WaveBand,
  type WaveBucket,
  type WaveChannel,
  type WaveProjection,
} from './types';

/**
 * `compressed` 投影保留的最长行间间隔。超过此值时
 * 间隔贡献固定宽度，因此整夜暂停读作“一段暂停”，
 * 而不是把整个会话压平为一列。
 */
const GAP_CAP_MS = 2_000;

/** 一行将其权重贡献到哪个带通道。 */
export function channelOf(kind: TrajNode['kind']): WaveChannel {
  switch (kind) {
    case 'user':
    case 'context':
    case 'todo':
      return 'input';
    case 'tool':
    case 'subtool':
    case 'approval':
    case 'compaction':
      return 'tool';
    default:
      // turn / step / assistant / thinking / retry / system
      return 'model';
  }
}

/**
 * 不包含实际时间跨度的行的名义开销（一条消息、一次模式
 * 切换）。没有它，一段纯对话会被读作空闲。
 */
const NOMINAL_MS = 120;

/**
 * 一行对其列贡献的成本，单位为毫秒。
 *
 * **高度是时间，而非计数。** 早期版本每行累加一个单位，
 * 这使带状图在序列投影中完全平坦——那里每个桶按构造
 * 持有相同数量的行，因此高度唯一能表达的就是它所依据的常数。
 * 改为累加自身持续时间后，每种投影都有了真实的读数：
 * 沿事件轴，高意味着“这些步骤很昂贵”；沿挂钟轴，高意味着
 * “这段时间很忙”（占用率），而空闲间隙确实会被压平。
 *
 * 结构性行（turn/step）不贡献任何值：它们的持续时间是其
 * 子项之和，两者都计会使每个跨度翻倍。
 */
function costOf(node: TrajNode): number {
  if (node.kind === 'turn' || node.kind === 'step') return 0;
  if (node.burst !== undefined) {
    let total = 0;
    for (const member of node.burst.members) total += (member.durationMs ?? 0) + NOMINAL_MS;
    return total;
  }
  return (node.durationMs ?? 0) + NOMINAL_MS;
}

/** 每行在投影水平域 [0, 1] 上的位置。 */
function positions(nodes: readonly TrajNode[], projection: WaveProjection): number[] {
  const count = nodes.length;
  if (count === 0) return [];
  if (count === 1) return [0];

  /** 等距分布——当时间域会除以零时的回退方案。 */
  const even = (): number[] => Array.from({ length: count }, (_, index) => index / (count - 1));

  if (projection === 'sequence') return even();

  if (projection === 'time') {
    const first = nodes[0]!.time;
    const span = nodes[count - 1]!.time - first;
    // 零跨度（每行都在同一毫秒内）没有有意义的
    // 时间轴；回退到等间距而不是除以零。
    if (span <= 0) return even();
    return Array.from({ length: count }, (_, index) => (nodes[index]!.time - first) / span);
  }

  // 压缩：累加行间间隙，每个都有上限。
  let accumulated = 0;
  const cumulative = Array.from({ length: count }, (_, index) => {
    if (index > 0) {
      const gap = nodes[index]!.time - nodes[index - 1]!.time;
      accumulated += Math.min(Math.max(0, gap), GAP_CAP_MS);
    }
    return accumulated;
  });
  if (accumulated <= 0) return even();
  return cumulative.map((value) => value / accumulated);
}

/**
 * 将账本投影到固定数量的列上。
 *
 * @param nodes - 折叠后的账本，按日志顺序排列。
 * @param columns - 列数；通常是条带的渲染宽度。
 * @param projection - 水平域（参见模块注释）。
 * @returns 条带，包含用于字形缩放的 `peak` 以及用于标尺行的
 *   回合标记。空账本产生零个桶且 `peak` 为 0。
 */
export function projectWave(
  nodes: readonly TrajNode[],
  columns: number,
  projection: WaveProjection = 'sequence',
): WaveBand {
  const width = Math.max(0, Math.floor(columns));
  if (width === 0 || nodes.length === 0) return { buckets: [], peak: 0, floor: 0, turns: [] };

  const buckets: WaveBucket[] = Array.from({ length: width }, () => ({
    weight: 0,
    count: 0,
    channels: { input: 0, model: 0, tool: 0 },
    error: false,
    retry: false,
    running: false,
    firstIndex: -1,
  }));

  const pos = positions(nodes, projection);
  const turns: (readonly [number, number])[] = [];

  for (let index = 0; index < nodes.length; index++) {
    const node = nodes[index]!;
    // `pos` 在 [0, 1] 内；最后一行必须落在最后一列内。
    const column = Math.min(width - 1, Math.floor(pos[index]! * width));
    const slot = buckets[column]!;
    const weight = costOf(node);
    slot.count += 1;
    slot.weight += weight;
    slot.channels[channelOf(node.kind)] += weight;
    if (slot.firstIndex === -1) slot.firstIndex = index;
    if (node.status === 'error' || (node.burst !== undefined && burstErrors(node.burst) > 0)) {
      slot.error = true;
    }
    if (node.kind === 'retry') slot.retry = true;
    if (node.status === 'running') slot.running = true;
    if (node.kind === 'turn') turns.push([node.turn, column]);
  }

  // 空列继承前一列的跳转目标，因此点击或
  // 扫过空闲区间会落在开启该区间的行上，而不是
  // 而非在空无一物上。
  let carry = 0;
  for (const slot of buckets) {
    if (slot.firstIndex === -1) slot.firstIndex = carry;
    else carry = slot.firstIndex;
  }

  // 对峰值取对数，而非对桶：一个会话若包含一次三分钟的
  // 调用与数百毫秒的调用相邻时，否则会渲染为
  // 平坦线条上的单个尖峰。视图将 log1p(weight) 除以
  // log1p(peak)，因此四个数量级仍能容纳于八个字形级别中。
  // 在最小非空列与第 95 百分位之间缩放
  // 而不是最大值。数百次调用中一次三分钟的调用
  // 毫秒级的是真正的离群值，让它占据
  // 缩放会把其他一切压平为两个字形级别；钳制顶部
  // 少数几列到完整块可保持会话其余部分可读，这
  // 是每个火焰图和延迟直方图都会做的同样取舍。
  const weights = buckets
    .map((slot) => slot.weight)
    .filter((weight) => weight > 0)
    .sort((a, b) => a - b);
  const floor = weights[0] ?? 0;
  const peak =
    weights.length === 0
      ? 0
      : weights[Math.min(weights.length - 1, Math.floor(weights.length * 0.95))]!;

  return { buckets, peak, floor, turns };
}

/** 列的主导通道，空列为 `undefined`。 */
export function dominantChannel(bucket: WaveBucket): WaveChannel | undefined {
  const { input, model, tool } = bucket.channels;
  if (input === 0 && model === 0 && tool === 0) return undefined;
  if (tool >= model && tool >= input) return 'tool';
  if (model >= input) return 'model';
  return 'input';
}

/**
 * 将账本索引映射回其列——用于在带下方绘制
 * 视口括号的逆映射。
 *
 * @returns 列索引，钳制在范围内；空带时为 0。
 */
export function columnOfIndex(band: WaveBand, ledgerIndex: number): number {
  if (band.buckets.length === 0) return 0;
  // 在进位阶段之后桶按 `firstIndex` 单调，因此线性
  // 从右扫描可在一次遍历中找到所属列，无需
  // 并行索引数组。
  for (let column = band.buckets.length - 1; column >= 0; column--) {
    if (band.buckets[column]!.firstIndex <= ledgerIndex) return column;
  }
  return 0;
}
