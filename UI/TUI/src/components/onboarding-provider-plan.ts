// UI/TUI/src/components/onboarding-provider-plan.ts
/**
 * 首次运行指南“账户与模型”步骤的纯推导：登录或写入提供商实际产生了什么，
 * 以及这对默认模型意味着什么。
 *
 * 指南的第一步过去是只读凭据检查，结果只给用户留下一个环境变量而无可行动。
 * 配置界面已经存在（`/provider`、`moss-auth` 的订阅登录）；
 * 缺失的是捕获其*结果*的那一部分。该结果可观测：`moss-auth` 的目录受凭据门控
 * （`view/oauth/index.ts`、`CredentialGatedAdapter`），因此没有存储
 * 凭据的提供商不会列出任何模型——登录或密钥写入一落地，其模型就出现在
 * `channel.listModels()` 中。
 *
 * 这里的一切都是两个目录快照的纯函数，因此产品想要的三路决策——
 * 没有新内容、恰好一个模型还是多个——由 `scripts/verify-onboarding-provider-plan.ts`
 * 固定验证，无需终端、channel 或凭据存储。
 *
 * @module moss-tui/components/onboardingProviderPlan
 */
import type { LlmModelInfo } from '../view/contracts/channel-view';

/** 单个模型行，缩减为 diff 和选择器所需的标识。 */
export interface ProviderModelRef {
  readonly provider: string;
  readonly id: string;
  /** 显示名称；在调用处回退到 id，从不在此处。 */
  readonly name: string;
}

/**
 * 采用者对刚出现的模型应做什么。
 *
 *   - `none` — 没有新内容；调用方只报告操作结果。
 *   - `auto` — 恰好一个新模型；它成为默认而无需询问（产品规则：单个候选无需提问）。
 *   - `ask`  — 多个；调用方询问哪一个成为默认。无论哪种方式它们都可用
 *     （目录受凭证门控，而非受选择门控），因此没有什么需要采用或排除——只需挑选默认。
 */
type AdoptionDecision = 'none' | 'auto' | 'ask';

/** 单个操作目录增量的采纳计划。 */
export interface AdoptionPlan {
  /**
   * 该批次所属的 provider：当调用方知道其操作对象时
   * 取显式过滤器，否则取第一个有新模型的 provider。仅在
   * 没有任何新增时才缺失。
   */
  readonly provider: string | undefined;
  /** 新模型，按当前目录顺序，按 provider/id 去重。 */
  readonly added: readonly ProviderModelRef[];
  /** 当 `added` 跨越多个提供方时为 true（文案需要复数形式）。 */
  readonly multiProvider: boolean;
  readonly decision: AdoptionDecision;
  /**
   * `ask` 分支的预选项：当实时路由位于
   * 新模型中时选它（重新登录正在使用的提供商不得移动
   * 光标），否则选第一个新增的模型。`none` 时为 `undefined`。
   */
  readonly defaultPick: ProviderModelRef | undefined;
}

/** 单个目录行跨快照的稳定标识。 */
export function modelRefKey(ref: ProviderModelRef): string {
  return `${ref.provider}/${ref.id}`;
}

/**
 * 将通道目录归约为可 diff 的行。
 *
 * @param models - `channel.listModels()` 结果（保留建议顺序）。
 * @returns 每个模型一行，按目录列出的顺序排列。
 */
export function modelRefsOf(models: readonly LlmModelInfo[]): readonly ProviderModelRef[] {
  return models.map((model) => ({ provider: model.provider, id: model.id, name: model.name }));
}

/**
 * 现在存在而基线中不存在的模型。
 *
 * @param baseline - 动作之前采集的目录快照。
 * @param current - 动作之后采集的目录快照。
 * @param provider - 可选过滤器（动作所触及的提供方）。
 * @returns 按 `current` 顺序排列的新行，按 provider/id 去重。
 */
function addedModelRefs(
  baseline: readonly ProviderModelRef[],
  current: readonly ProviderModelRef[],
  provider?: string,
): readonly ProviderModelRef[] {
  const seen = new Set(baseline.map(modelRefKey));
  const added: ProviderModelRef[] = [];
  for (const row of current) {
    if (provider !== undefined && row.provider !== provider) continue;
    const key = modelRefKey(row);
    if (seen.has(key)) continue;
    seen.add(key);
    added.push(row);
  }
  return added;
}

/**
 * 一次调用完成整个步骤 1 决策。
 *
 * 以相同基线重复调用是幂等的（`added` 是集合差），这正是让问题面板之后的
 * 重新挂载能重跑同一计划而不会两次询问相同模型的原因——基线存放在
 * `src/onboardingDraft.ts` 而非 React 状态中，正是为了该重新挂载。
 *
 * @param input - 基线与当前目录，可选 provider 过滤器和用于预选 `ask` 分支的实时路由。
 * @returns {@link AdoptionPlan} 描述的计划。
 */
export function planModelAdoption(input: {
  readonly baseline: readonly ProviderModelRef[];
  readonly current: readonly ProviderModelRef[];
  readonly provider?: string | undefined;
  readonly currentRoute?: { readonly provider: string; readonly id: string } | undefined;
}): AdoptionPlan {
  const added = addedModelRefs(input.baseline, input.current, input.provider);
  const providers = new Set(added.map((row) => row.provider));
  const provider = input.provider ?? (added[0] === undefined ? undefined : added[0].provider);
  const live =
    input.currentRoute === undefined
      ? undefined
      : added.find(
          (row) =>
            row.provider === input.currentRoute!.provider && row.id === input.currentRoute!.id,
        );
  return {
    provider,
    added,
    multiProvider: providers.size > 1,
    decision: added.length === 0 ? 'none' : added.length === 1 ? 'auto' : 'ask',
    defaultPick: added.length === 0 ? undefined : (live ?? added[0]),
  };
}

/**
 * 按首次出现顺序排列的 provider id——采纳层的分组顺序，使批次按照
 * 目录产出的顺序呈现，而不是再做一次任意排序。
 *
 * @param added - 计划中的 `added` 行。
 * @returns 去重后的 provider id。
 */
export function addedProviderOrder(added: readonly ProviderModelRef[]): readonly string[] {
  const order: string[] = [];
  for (const row of added) if (!order.includes(row.provider)) order.push(row.provider);
  return order;
}
