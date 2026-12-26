// UI/TUI/src/components/prompt-draft-cache.ts
/**
 * 屏幕在离开时将 composer 草稿交给其所有者的载体。
 *
 * 每个*替换*对话的屏幕（`/resume` 的会话屏幕、会话树、`/settings`、
 * 任务面板、轨迹场景）都是 `Chat` 中的提前返回，因此用户离开时
 * `PromptInput` 被卸载，其文本、光标和暂存图像绑定存在于组件状态中。
 * 因此所有者持有一个此类型的槽位，composer 在卸载时填充它；
 * 返回时读取、检查并消费它。
 *
 * 刻意无依赖（不导入 `PromptInput`，否则会形成循环），因此组件和无头回归
 * 都能针对相同规则做断言。
 *
 * 快照形状、图像存活规则以及携带的编辑状态（折叠块、全屏编辑器、vim 模式）
 * 取自 PR #847（`promptDraftCache.ts`，分支 `fix/composer-draft-retention`）；
 * 此处的所有者检查额外加入 agent id，因为仅有 generation 无法区分两个
 * 具有固定 generation 的 channel。
 */

/** 一个 token → 暂存图像能力对，按可见顺序排列。 */
export type PromptDraftImage = readonly [token: string, stageId: string];

/**
 * 输入框将草稿精确还原为离开时状态所需的一切。
 *
 * 瞬态交互状态 —— 鼠标选区、拖拽锚点、建议菜单、
 * 历史位置、编辑器滚动、vim 撤销栈 —— 不在这里：
 * 它们描述的是曾经在屏幕上的输入框，而不是比它更长寿的草稿。
 */
interface PromptDraftSnapshot {
  /** 输入草稿的目标 agent；不同则意味着“不是此草稿”。 */
  readonly ownerAgentId: string;
  /** 捕获时的绑定代数；见 {@link resolveBindingGeneration}。 */
  readonly bindingGeneration: number;
  readonly value: string;
  readonly cursor: number;
  /**
   * 折叠块 [start, end) 渲染为单行 chip 的视图，或 null。属于编辑
   * 状态而非临时装饰：以展开状态返回会恰好丢失
   * 用户折叠的内容。
   */
  readonly foldBlock: { readonly start: number; readonly end: number } | null;
  /** 捕获时打开的全屏草稿编辑器。 */
  readonly expanded: boolean;
  /** vim 模式开启（`/vim`），以及是否处于 INSERT（而非 NORMAL）子模式。 */
  readonly vimEnabled: boolean;
  readonly vimInsert: boolean;
  /** 可见的 `[Image #N]` token → 暂存的 stageId，让图片在传递中保留。 */
  readonly images: readonly PromptDraftImage[];
}

/**
 * 所有者（目前是 `Chat`）为输入框草稿保留的单个槽位。
 *
 * 是一个可变、ref 形态的单元而非 React 状态：它由
 * 卸载清理函数写入，由挂载副作用读取，二者都不能触发
 * 渲染 —— 改变首帧的草稿会移动转录本
 * 恢复后的滚动位置。
 */
export interface PromptDraftCache {
  current: PromptDraftSnapshot | null;
}

/**
 * 当前绑定 generation，镜像通道表达式：agent 绑定 generation 在每次 agent 替换时推进
 * （`/resume` 到另一会话、`/new`、`/bg`、attach、rewind）并优先；
 * 没有它的简化或内嵌通道回退到暂存图像 generation，两者都无时为 0。
 * @param source - 通道，或任何携带相同两个成员的对象。
 * @returns 快照所围栏的 generation。
 */
export function resolveBindingGeneration(source: {
  readonly agentBindingGeneration?: number;
  readonly stagedImageGeneration?: () => number;
}): number {
  return source.agentBindingGeneration ?? source.stagedImageGeneration?.() ?? 0;
}

/**
 * 已存储的草稿是否属于当前面前的对话。
 *
 * 两部分都必需。generation 捕获被替换的绑定；agent id 捕获 generation 无法描述的
 * 情况——测试或内嵌通道的 generation 是常量，此时陈旧草稿否则会被另一个对话采用。
 * @param snapshot - 已存储的草稿（若有）。
 * @param ownerAgentId - 将恢复它的输入框的 Agent id。
 * @param generation - 当前绑定 generation。
 */
export function isUsableDraftSnapshot(
  snapshot: PromptDraftSnapshot | null | undefined,
  ownerAgentId: string,
  generation: number,
): snapshot is PromptDraftSnapshot {
  return (
    snapshot !== null &&
    snapshot !== undefined &&
    snapshot.ownerAgentId === ownerAgentId &&
    snapshot.bindingGeneration === generation
  );
}

/**
 * 丢弃能力已失效的图像绑定。
 *
 * 可见的 `[Image #N]` 只是一个标签；使其成为附件的是背后的 stageId。
 * 会话切换（或丢弃）会撤销该能力，标签不得通过从文本中回读数字而被重新绑定。
 * 未通过检查的条目会被静默丢弃，调用方将可见 token 保留为普通文本，
 * 这正是编辑操作已有的行为。
 * @param images - 已存储的配对。
 * @param hasStagedImage - 通道能力探测；缺省表示“无存活项”。
 */
export function filterLiveImageBindings(
  images: readonly PromptDraftImage[] | null | undefined,
  hasStagedImage?: (stageId: string) => boolean,
): readonly PromptDraftImage[] {
  if (images === null || images === undefined) return [];
  const live: PromptDraftImage[] = [];
  for (const entry of images) {
    if (!Array.isArray(entry) || entry.length !== 2) continue;
    const [token, stageId] = entry;
    if (typeof token !== 'string' || typeof stageId !== 'string') continue;
    if (hasStagedImage?.(stageId) !== true) continue;
    live.push([token, stageId]);
  }
  return live;
}
