// UI/TUI/src/channel/timeline.ts
/**
 * 任务时间线的后端无关读模型（`TuiRuntime.timeline`）：侧面板、其页脚条
 * 和 transcript 卡片共享的加权进度、继承优先级、树顺序和回执卡片文本。
 *
 * 加权是 MOSS timeline 插件 `measureAll` / `prioritiesOf`
 * （`packages/experimental/timeline/src/tasks.ts`）的移植，因此这里的条
 * 与 Web 客户端的一致；插件本身从不被导入。
 *
 * @module
 */

import type {
  TimelineAnnotation,
  TimelinePriority,
  TimelineTask,
  TimelineTaskStatus,
  TimelineTree,
  TimelineView,
} from '../view/contracts/channel-view';
import type { I18nKey } from '../i18n';
import { t } from '../i18n';

/** 分段进度条显示的四个部分。 */
export type TimelineProgressPart = 'done' | 'active' | 'pending' | 'blocked';

/** 单个任务、分组的加权完成度，或（`null` 时）整棵树的完成度。 */
export interface TimelineMeasure {
  /** 0..1；未完成的组上限低于 1。 */
  readonly progress: number;
  readonly status: TimelineTaskStatus;
  /** 按部分的加权份额（总和为 1），基于请求它们的度量。 */
  readonly parts?: Readonly<Record<TimelineProgressPart, number>>;
}

interface MutableMeasure {
  progress: number;
  status: TimelineTaskStatus;
  parts?: Record<TimelineProgressPart, number>;
}

const PARTS: readonly TimelineProgressPart[] = ['done', 'active', 'pending', 'blocked'];

function emptyParts(): Record<TimelineProgressPart, number> {
  return { done: 0, active: 0, pending: 0, blocked: 0 };
}

/** 未完成份额的计入位置：暂停的工作视为待处理。 */
function remainderPart(status: TimelineTaskStatus): 'active' | 'pending' | 'blocked' {
  return status === 'active' || status === 'blocked' ? status : 'pending';
}

/**
 * 实时计划：未退役的任务按其父级分组，兄弟节点保持
 * agent 写入它们的顺序。只有根通过存活父级能到达的任务
 * 才在计划中——生产者的 `measureAll` 和 Web 客户端的
 * 任务树都从根开始遍历，因此位于已退役或缺失父级之下的
 * 存活任务（生产者的写入器拒绝创建这种情况）在这里
 * 既不显示、也不计数或测量。
 * @param tasks - 一棵树的任务。
 * @returns 每个父 id 的子节点（`null` = 顶层），以及按深度优先
 *   排列的可达任务及其深度。
 */
function livePlan(tasks: readonly TimelineTask[]): {
  readonly children: ReadonlyMap<string | null, readonly TimelineTask[]>;
  readonly reachable: readonly { readonly task: TimelineTask; readonly depth: number }[];
} {
  const children = new Map<string | null, TimelineTask[]>();
  for (const task of tasks) {
    if (task.status === 'retired') continue;
    const siblings = children.get(task.parent);
    if (siblings === undefined) children.set(task.parent, [task]);
    else siblings.push(task);
  }
  const reachable: { task: TimelineTask; depth: number }[] = [];
  // 环不可能来自生产者（生产者会拒绝）；损坏的值
  // 仍不能让渲染器挂起。
  const seen = new Set<string>();
  const walk = (parent: string | null, depth: number): void => {
    for (const task of children.get(parent) ?? []) {
      if (seen.has(task.id)) continue;
      seen.add(task.id);
      reachable.push({ task, depth });
      walk(task.id, depth + 1);
    }
  };
  walk(null, 0);
  return { children, reachable };
}

/**
 * 测量实时计划的每个任务（参见 {@link livePlan}）以及虚拟
 * 根（`null`），完全像生产者那样按兄弟节点的相对工作量
 * 加权。
 * @param tasks - 一棵树的任务。
 * @param withParts - 还计算分段条的份额。
 * @returns 每个任务 id 以及整棵树在 `null` 处的测量值。
 */
export function measureTimeline(
  tasks: readonly TimelineTask[],
  withParts = false,
): ReadonlyMap<string | null, TimelineMeasure> {
  // 从根访问恰好度量实时计划的可达任务。
  const { children } = livePlan(tasks);
  const result = new Map<string | null, TimelineMeasure>();
  const visiting = new Set<string | null>();
  const visit = (id: string | null): MutableMeasure | undefined => {
    const rows = children.get(id);
    // 循环不可能来自生产者（它会拒绝）；损坏的
    // 值仍不能让渲染器挂起。
    if (rows === undefined || visiting.has(id)) return undefined;
    visiting.add(id);
    const values = rows.map((task) => {
      const value: MutableMeasure = visit(task.id) ?? {
        progress: task.status === 'done' ? 1 : task.done[0] / task.done[1],
        status: task.status,
      };
      if (withParts && value.parts === undefined) {
        value.parts = emptyParts();
        value.parts.done = value.progress;
        value.parts[remainderPart(value.status)] += 1 - value.progress;
      }
      result.set(task.id, value);
      return { task, value };
    });
    visiting.delete(id);
    const largest = Math.max(...rows.map((task) => task.weight));
    const total = values.reduce((sum, { task }) => sum + task.weight / largest, 0);
    const states = values.map(({ value }) => value.status);
    const status: TimelineTaskStatus = states.every((state) => state === 'done')
      ? 'done'
      : states.includes('active')
        ? 'active'
        : states.includes('blocked')
          ? 'blocked'
          : states.includes('paused')
            ? 'paused'
            : 'pending';
    const value: MutableMeasure = {
      progress:
        status === 'done'
          ? 1
          : Math.min(
              0.9999,
              values.reduce(
                (sum, { task, value: item }) => sum + (task.weight / largest) * item.progress,
                0,
              ) / total,
            ),
      status,
    };
    if (withParts) {
      const parts = emptyParts();
      for (const { task, value: item } of values) {
        for (const part of PARTS)
          parts[part] += (task.weight / largest / total) * (item.parts?.[part] ?? 0);
      }
      // 保持完成上限，同时不丢失剩余工作的比例。
      parts.done = value.progress;
      const rest = parts.active + parts.pending + parts.blocked;
      for (const part of ['active', 'pending', 'blocked'] as const) {
        parts[part] = rest === 0 ? 0 : (parts[part] / rest) * (1 - value.progress);
      }
      if (rest === 0) parts[remainderPart(status)] = 1 - value.progress;
      value.parts = parts;
    }
    result.set(id, value);
    return value;
  };
  visit(null);
  return result;
}

/**
 * 有效优先级：没有自身优先级的任务继承其最近祖先的优先级。
 * @param tasks - 一棵树的任务。
 * @returns 每个任务的有效优先级（`null` = 无）。
 */
export function effectivePriorities(
  tasks: readonly TimelineTask[],
): ReadonlyMap<string, TimelinePriority | null> {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const result = new Map<string, TimelinePriority | null>();
  const visit = (task: TimelineTask, seen: Set<string>): TimelinePriority | null => {
    const known = result.get(task.id);
    if (known !== undefined || result.has(task.id)) return known ?? null;
    seen.add(task.id);
    const parent =
      task.parent === null || seen.has(task.parent) ? undefined : byId.get(task.parent);
    const priority = task.priority ?? (parent === undefined ? null : visit(parent, seen));
    result.set(task.id, priority);
    return priority;
  };
  for (const task of tasks) visit(task, new Set());
  return result;
}

/** 树计划的叶子计数（已废弃的工作不计入）。 */
interface TimelineCounts {
  readonly leaves: number;
  readonly done: number;
  readonly active: number;
  readonly blocked: number;
  readonly paused: number;
}

/**
 * 按状态统计实时计划的叶子（有活跃子任务的任务是
 * 分组；计划中包含什么参见 {@link livePlan}）。
 * @param tasks - 一棵树的任务。
 * @returns 叶子计数。
 */
export function timelineCounts(tasks: readonly TimelineTask[]): TimelineCounts {
  const { children, reachable } = livePlan(tasks);
  const leaves = reachable
    .map((row) => row.task)
    .filter((task) => (children.get(task.id)?.length ?? 0) === 0);
  const count = (status: TimelineTaskStatus): number =>
    leaves.filter((task) => task.status === status).length;
  return {
    leaves: leaves.length,
    done: count('done'),
    active: count('active'),
    blocked: count('blocked'),
    paused: count('paused'),
  };
}

/** 扁平化任务树的一个可见行。 */
interface TimelineTaskRow {
  readonly task: TimelineTask;
  readonly depth: number;
  /** 任务是否有活跃子任务（一个组）。 */
  readonly group: boolean;
}

/**
 * 实时计划的深度优先行，兄弟节点按 agent 编写的
 * 顺序排列。已退役的任务不在计划中，任何只能通过
 * 已退役或缺失父节点到达的内容也不在——与度量和
 * 计数规则相同（参见 {@link livePlan}），因此面板绘制的每一行都属于
 * 它展示的进度。
 * @param tasks - 一棵树的任务。
 * @returns 要渲染的行。
 */
export function flattenTimeline(tasks: readonly TimelineTask[]): readonly TimelineTaskRow[] {
  const { children, reachable } = livePlan(tasks);
  return reachable.map(({ task, depth }) => ({
    task,
    depth,
    group: (children.get(task.id)?.length ?? 0) > 0,
  }));
}

/**
 * 按阅读顺序排列的树：agent 的活动树在前，其余按创建顺序。
 * @param view - 时间线。
 * @returns 排好序的树。
 */
export function orderedTrees(view: TimelineView): readonly TimelineTree[] {
  const active = view.trees.find((tree) => tree.id === view.activeTreeId);
  return active === undefined
    ? view.trees
    : [active, ...view.trees.filter((tree) => tree !== active)];
}

/**
 * 时间线是否有可展示的内容（树、报告或失败信息）。
 * @param view - 时间线（当后端发布时）。
 * @returns 面板是否有内容。
 */
export function timelineHasContent(view: TimelineView | undefined): view is TimelineView {
  return (
    view !== undefined && (view.trees.length > 0 || view.reports.length > 0 || view.error !== null)
  );
}

/**
 * 恰好作用于该树或任务上的最新暂停/继续请求。
 * @param annotations - 会话的备注与请求。
 * @param tree - 树 id。
 * @param task - 任务 id；缺失 = 树本身。
 * @returns 请求（若存在）。
 */
export function latestTimelineControl(
  annotations: readonly TimelineAnnotation[],
  tree: string,
  task?: string,
): TimelineAnnotation | undefined {
  for (let index = annotations.length - 1; index >= 0; index -= 1) {
    const item = annotations[index]!;
    if (item.control === undefined || item.target.kind === 'report' || item.target.tree !== tree)
      continue;
    if (
      task === undefined
        ? item.target.kind === 'tree'
        : item.target.kind === 'task' && item.target.task === task
    )
      return item;
  }
  return undefined;
}

/** 单单元格状态字形（最小 UI 安全集合）。 */
/**
 * 生成方保存的最长注释（`annotationText`，位于
 * `packages/experimental/timeline/src/records.ts`：去除首尾空白，1..4000 个 UTF-16
 * 单元）。发送前检查，使长草稿不会在远端被拒绝。
 */
export const TIMELINE_NOTE_MAX_CHARS = 4000;

export const TIMELINE_STATUS_GLYPH: Readonly<Record<TimelineTaskStatus, string>> = {
  pending: 'o',
  active: '*',
  paused: '||',
  blocked: 'x',
  done: '+',
  retired: '-',
};

const STATUS_LABEL: Readonly<Record<TimelineTaskStatus, I18nKey>> = {
  pending: 'task-timeline-status-pending',
  active: 'task-timeline-status-active',
  paused: 'task-timeline-status-paused',
  blocked: 'task-timeline-status-blocked',
  done: 'task-timeline-status-done',
  retired: 'task-timeline-status-retired',
};

/**
 * 读者语言下的状态。
 * @param status - 任务状态。
 * @returns 其标签。
 */
export function timelineStatusLabel(status: TimelineTaskStatus): string {
  return t(STATUS_LABEL[status]);
}

/**
 * 以整数百分比表示进度；未完成的工作永不向上取整到 100%。
 * @param progress - 0..1。
 * @returns 例如 `58%`。
 */
export function formatTimelinePercent(progress: number): string {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(progress) ? progress : 0));
  return `${clamped >= 1 ? 100 : Math.min(99, Math.floor(clamped * 100))}%`;
}

/**
 * 按各部分份额将 `width` 个单元格的条形图拆分为整格分段。
 * 最大余数法分配剩余单元格，因此各格之和始终等于
 * `width`，未完成的计划绝不会被绘制为全部完成。
 * @param parts - 加权份额（总和为 1）。
 * @param width - 条形宽度（以单元格计）。
 * @returns 各部分的单元格数，按条形顺序排列。
 */
export function timelineBarCells(
  parts: Readonly<Record<TimelineProgressPart, number>>,
  width: number,
): readonly { readonly part: TimelineProgressPart; readonly cells: number }[] {
  const cells = Math.max(0, Math.floor(width));
  const exact = PARTS.map((part) => ({ part, value: Math.max(0, parts[part]) * cells }));
  const result = exact.map(({ part, value }) => ({
    part,
    cells: Math.floor(value),
    rest: value - Math.floor(value),
  }));
  let left = cells - result.reduce((sum, item) => sum + item.cells, 0);
  for (const item of [...result].sort((a, b) => b.rest - a.rest)) {
    if (left <= 0) break;
    if (item.part === 'done' && parts.done < 1 && item.cells + 1 >= cells) continue;
    item.cells += 1;
    left -= 1;
  }
  return result.map(({ part, cells: count }) => ({ part, cells: count }));
}
