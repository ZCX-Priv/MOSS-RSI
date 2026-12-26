// UI/TUI/src/model-groups.ts
/**
 * 用于 `/model` 提供方标签页的纯推导，最前面固定一个
 * “最近使用”伪提供方。不依赖 React/通道/i18n 状态，使
 * `scripts/verify-model-picker-groups.mjs` 能以无头方式驱动它。渲染器
 * 从其提供方键派生本地化的“最近”标签。
 *
 * @module moss-tui/modelGroups
 */

import type { LlmModelInfo, LlmProviderInfo } from './view/contracts/channel-view';

/**
 * 固定的“最近使用”分组的伪 provider 键。Provider
 * 路由 id 不能包含下划线（`PROVIDER_ROUTE_ID`），因此它
 * 永远不会与真实路由冲突。
 */
export const RECENTS_GROUP_PROVIDER = '__recents__';

/** 纯分组数据的占位符；UI 按提供方键标记最近项。 */
const RECENTS_LABEL_PLACEHOLDER = '__recent__';

/** 一条最近模型引用（与 modelRecents 持久化的 ref 形状相同）。 */
export interface ModelRef {
  readonly provider: string;
  readonly id: string;
}

/** 一个提供商标签页及其面向选择器的标识。 */
export interface ModelGroupRow {
  /** 路由键（也是基于 `LlmModelInfo.provider` 的分组键）。 */
  readonly provider: string;
  /** 显示标签——注册表的 provider 名称，回退到路由键。 */
  readonly label: string;
  /** 所列模型中有多少属于此提供商。 */
  readonly count: number;
}

/**
 * 当前目录仍列出的最近 ref，最新的在前 ——
 * 即“最近”标签页的模型列表。模型已从目录中消失的
 * ref（提供方被移除，或 OAuth 提供方登出并
 * 因凭证限制而不可用）会在这里被剔除，因此该分组绝不会提供
 * 选择器无法切换到的行。
 */
export function recentCatalogModels(
  recents: readonly ModelRef[],
  models: readonly LlmModelInfo[],
): readonly LlmModelInfo[] {
  const listed: LlmModelInfo[] = [];
  for (const ref of recents) {
    const found = models.find((model) => model.provider === ref.provider && model.id === ref.id);
    if (found === undefined) continue;
    if (listed.some((seen) => seen.provider === found.provider && seen.id === found.id)) continue;
    listed.push(found);
    if (listed.length >= 10) break;
  }
  return listed;
}

/**
 * 将扁平的模型目录按 provider 分组，保持首次出现顺序（即注册表自身的
 * 列出顺序），标签通过 `providerInfos` 解析，缺失时回退到路由键。
 * 提供 recent 引用会在顶部固定一个额外的伪分组（即使其标签页为空也如此）。
 */
export function deriveModelGroups(
  models: readonly LlmModelInfo[],
  providerInfos: readonly LlmProviderInfo[],
  recents?: readonly ModelRef[],
): readonly ModelGroupRow[] {
  const order: string[] = [];
  const counts = new Map<string, number>();
  for (const model of models) {
    if (!counts.has(model.provider)) {
      order.push(model.provider);
      counts.set(model.provider, 0);
    }
    counts.set(model.provider, counts.get(model.provider)! + 1);
  }
  const groups: ModelGroupRow[] = order.map((provider) => ({
    provider,
    label: providerInfos.find((info) => info.id === provider)?.name ?? provider,
    count: counts.get(provider)!,
  }));
  if (recents !== undefined) {
    const recentCount = recentCatalogModels(recents, models).length;
    groups.unshift({
      provider: RECENTS_GROUP_PROVIDER,
      label: RECENTS_LABEL_PLACEHOLDER,
      count: recentCount,
    });
  }
  return groups;
}

/** `/model` 应打开的位置。 */
interface ModelPickerLanding {
  /** 当前活跃的提供方标签页；仅当目录为空且无最近项时为 undefined。 */
  readonly group: string | undefined;
  /** 该标签页模型列表中的焦点索引。 */
  readonly index: number;
}

/**
 * 存在最近使用标签页时，打开到第一个最近模型。否则
 * 打开当前提供商并聚焦其当前模型，当前路由缺失时
 * 回退到第一个提供商/模型。
 */
export function modelPickerLanding(
  models: readonly LlmModelInfo[],
  currentProvider: string | undefined,
  currentModel: string | undefined,
  recents?: readonly ModelRef[],
): ModelPickerLanding {
  if (recents !== undefined) return { group: RECENTS_GROUP_PROVIDER, index: 0 };
  const providers: string[] = [];
  for (const model of models) {
    if (!providers.includes(model.provider)) providers.push(model.provider);
  }
  if (providers.length === 0) return { group: undefined, index: 0 };
  const group = providers.includes(currentProvider ?? '') ? currentProvider! : providers[0]!;
  const index = models
    .filter((model) => model.provider === group)
    .findIndex((model) => model.id === currentModel && model.provider === currentProvider);
  return { group, index: Math.max(0, index) };
}
