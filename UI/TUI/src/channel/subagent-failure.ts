// UI/TUI/src/channel/subagent-failure.ts
/**
 * 委派子项的通道级失败计数。
 *
 * 失败子项自身的错误文本保留在后端放置的位置；本模块只统计 provider 应答了多少次
 * 运行以及其中多少次失败，这样单个损坏的通道不会被读作“所有子代理都坏了”。
 * 它从不凭空给出诊断：product provider 发出的逐项 `product/stage/category` 句子
 * 作为工具结果到达 transcript，而不是作为 `SubagentState.error`，
 * 因此在此解析它等于解析一个从不携带该内容的字段。
 */
import type { SubagentStatus } from '../view/contracts/channel-view';

interface ChannelFailureSummary {
  readonly provider: string;
  readonly failed: number;
  /** 提供方给出答复的 run：`failed + completed`。用户取消的
   *  子任务没有获得答复，因此取消不得稀释决定
   *  是否显示横幅的比率。 */
  readonly settled: number;
}

/**
 * 由该 provider 应答的子项，按所属 provider 分组。`provider` 在从持久化
 * 目录发现且没有 provider 名称的行上缺失；`''` 则来自报告了空名称的
 * 宿主注册表。这两种情况都会被跳过，而不会归入猜测的桶中。
 *
 * 这只是单纯的计数——由调用方决定哪些值得展示。携带 `settledRuns`
 * 的行按该历史计数：可继续的子项会复用一个 `agentId`，并在开启下一次
 * 运行时重置为 `running`，因此仅凭实时行最多只能报告一次失败，无论
 * 同一个子项失败过多少次。实时行只是没有历史记录的调用方
 * （较旧的投影、聚焦测试）的回退。
 */
export function summarizeChannelFailures(
  rows: readonly {
    readonly provider?: string | undefined;
    readonly status: SubagentStatus;
    readonly settledRuns?: readonly {
      readonly provider?: string | undefined;
      readonly status: SubagentStatus;
    }[];
  }[],
): ChannelFailureSummary[] {
  const buckets = new Map<string, { failed: number; settled: number }>();
  for (const row of rows) {
    const runs =
      row.settledRuns !== undefined && row.settledRuns.length > 0 ? row.settledRuns : [row];
    for (const run of runs) {
      const provider =
        run.provider === undefined || run.provider === '' ? row.provider : run.provider;
      if (provider === undefined || provider === '') continue;
      if (run.status !== 'failed' && run.status !== 'completed') continue;
      const bucket = buckets.get(provider) ?? { failed: 0, settled: 0 };
      bucket.settled += 1;
      if (run.status === 'failed') bucket.failed += 1;
      buckets.set(provider, bucket);
    }
  }
  return Array.from(buckets, ([provider, bucket]) => ({ provider, ...bucket }))
    .filter((summary) => summary.failed > 0)
    .sort(
      (left, right) => right.failed - left.failed || left.provider.localeCompare(right.provider),
    );
}

/**
 * 用户实际可切换 provider 的产品委托路由：即随附的
 * `tool-subagent-*` 预设行（面向 MOSS 和 MOSS 产品）中的
 * `provider:` 值。
 *
 * 其余一切均有意排除。内置 `subagent` 默认值、
 * 工作流成员通道（`subagent-projection.ts` 写入 `provider:
 * 'workflow'`），以及 MOSS 后端按子项区分的 `subagent_type`（`Explore`、
 * `general-purpose`、…）都不是可切换路由，因此提供
 * “切换 provider” 的横幅将是无人能执行的建议。这是肯定列表，
 * 而非排除列表：发明新 provider 名称的新后端必须
 * 主动加入，而不是默认就开始弹横幅。
 */
const SWITCHABLE_PRODUCT_PROVIDERS = new Set<string>();

/**
 * 摘要是否值得显示横幅：可切换的产品路由、至少两次失败，
 * 且失败数至少占有结果运行数的一半。一个子代理失败属于常态；
 * 通道运行的大部分都失败则不是。
 */
export function isDegradedChannel(summary: ChannelFailureSummary): boolean {
  if (!SWITCHABLE_PRODUCT_PROVIDERS.has(summary.provider)) return false;
  return summary.failed >= 2 && summary.failed * 2 >= summary.settled;
}
