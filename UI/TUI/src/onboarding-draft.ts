// UI/TUI/src/onboarding-draft.ts
/**
 * 首次运行指南的进程内进度，位于模块作用域。
 *
 * 这不是持久化偏好，也刻意不属于 `onboardingPrefs`（那个文件负责一次性
 * 记账，而一个在指南中途死亡的进程绝不能烧掉本次安装唯一的一次首运行）。
 * 这个 store 存在是出于一个机械原因：
 *
 *   问题和审批面板与所有全屏表面共享中断通道——当面板待处理时屏幕会被
 *   卸载，并在答案落定后重新挂载（`Chat.tsx` 中的
 *   `interruptPanel && screenOpen` 分支；`screenOpen` 包含 `onboardingOpen`）。
 *   因此，打开面板的访问步骤（API key 录入、OAuth 设备码或授权 URL）会在
 *   流程恰好有东西要回报的那一刻丢失其全部 React 状态。
 *
 * 所以指南把机械事实放在这里：用户所在的步骤和行、动作之前取得的目录快照
 * （`onboardingProviderPlan` 的差异基线）、进行中的动作，以及要恢复的一行
 * 通知。其他一切留在组件状态中。
 *
 * 生命周期：变化时写入，挂载时读取，指南以任一方式关闭（完成或跳过）时清除
 * ——过期草稿绝不能操纵下一次 `/setup`。该槽位仅限进程内：没有任何序列化，
 * 因此没有存储形状需要解析或规范化，新进程从步骤 0 开始。
 *
 * @module @moss/tui/onboardingDraft
 */
import type { ProviderModelRef } from './components/onboarding-provider-plan';

/**
 * 指南正在等待结果的访问操作。
 *
 * `id` 使完成无歧义：关闭指南会清除草稿但无法取消 provider 流程，
 * 因此残留的 promise 可能在用户重新打开 `/setup` 并开始新操作后完成。
 * 没有 id 时，那个迟到回调会用自身的 `completed` 记录覆盖新的 `pending` 记录——
 * 指南会结算已放弃的操作，而实时操作会丢失其结果。
 */
export interface OnboardingPendingAction {
  /** 动作开始时分配的单调 id（见 {@link nextOnboardingActionId}）。 */
  readonly id: number;
  readonly kind: 'sign-in' | 'add-provider';
  /** `sign-in` 的提供商 id；添加提供商向导中不存在。 */
  readonly provider?: string | undefined;
}

/**
 * 进行中的访问动作如何结束。这是引导界面消费的
 * 中性词汇；适配器更丰富的结果联合类型会在写入
 * 处映射到它之上。`changed` 表示一个按意图完成但未新增任何内容的流程
 * （例如退出登录、编辑或删除路由），因此引导界面不得将其报告为
 * 一次没有带来任何内容的新增。
 */
type OnboardingCompletionStatus = 'added' | 'changed' | 'cancelled' | 'failed';

/** 已完成动作的结果，由运行它的人写入。 */
interface OnboardingCompletion extends OnboardingPendingAction {
  readonly status: OnboardingCompletionStatus;
  /**
   * 自操作开始以来该流程的最新通知——失败原因，或某项变更做了什么。
   * 流程只通过通知栏报告，而全屏引导会遮住通知栏，因此引导会重复显示它。
   */
  readonly notice?: string | undefined;
}

/** 机械引导进度（其存在原因见模块文档）。 */
interface OnboardingDraft {
  /** 从零开始的步骤索引，已由调用方钳制。 */
  readonly step: number;
  /** 当前步骤/层内的焦点行。 */
  readonly focus: number;
  /**
   * 第 1 步动作列表的稳定焦点标识（`'signin' | 'add' | …`）。
   * 列表异步增长，因此仅凭索引会恢复到错误的动作：一旦登录/添加项出现，
   * 相同索引就指向不同的行。
   */
  readonly focusId: string | undefined;
  /**
   * 在进行的操作之前取得的目录快照；作为 diff 基线。没有操作运行时为空，
   * 这会使首次 diff 变成“一切都是新的”——只有调用方在无操作时读取计划才会
   * 到达此情形，而调用方从不这样做。
   */
  readonly baseline: readonly ProviderModelRef[];
  /**
   * 进行中的动作。在整个运行期间都保持设置 —— 问题面板可能在
   * 两个问题之间关闭（模型发现、配置写入）并重新挂载
   * 引导界面，而流程仍在工作，此时结算会读取
   * 尚未变化的目录并丢弃结果。
   */
  readonly pending: OnboardingPendingAction | undefined;
  /**
   * 由运行器在动作结束时设置。稳定过程依赖它：
   * 运行中途发生的重新挂载必须等待它，且迟到的完成仍须
   * 能够到达屏幕上的实例。
   */
  readonly completed: OnboardingCompletion | undefined;
  /** 重新挂载后要恢复的通知行。 */
  readonly notice: OnboardingNotice | undefined;
}

/**
 * 引导的单行提示。语气随文本一起传递：重新挂载后恢复的
 * 失败或取消提示不得以成功
 * 颜色重新出现。
 */
export interface OnboardingNotice {
  readonly text: string;
  readonly tone: 'success' | 'warning' | 'error';
}

/** 没有进行中内容时 `readOnboardingDraft` 的返回值。 */
const EMPTY_ONBOARDING_DRAFT: OnboardingDraft = {
  step: 0,
  focus: 0,
  focusId: undefined,
  baseline: [],
  pending: undefined,
  completed: undefined,
  notice: undefined,
};

let current: OnboardingDraft | undefined;
let actionSeq = 0;
const listeners = new Set<() => void>();

/**
 * 为开始的动作分配 id。
 *
 * @returns 正的、严格递增的 id（从 1 开始）。
 */
export function nextOnboardingActionId(): number {
  actionSeq += 1;
  return actionSeq;
}

function emit(): void {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // A listener must never break the write that notified it.
    }
  }
}

/**
 * 观察草稿写入。引导界面订阅它，使在它挂载期间
 * （或重新挂载之后）落地的完成能在此处结算，而不是
 * 丢失在发起动作的实例中。
 *
 * @param listener - 每次写入和清除后调用。
 * @returns 取消订阅函数。
 */
export function subscribeOnboardingDraft(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * 读取进行中的草稿。
 *
 * @returns 已存储的草稿；当引导没有可恢复的进度时
 *   （首次挂载，或 {@link clearOnboardingDraft} 之后）为 `undefined`。
 */
export function readOnboardingDraft(): OnboardingDraft | undefined {
  return current;
}

/**
 * 将补丁合并到草稿中，首次写入时创建草稿。
 *
 * @param patch - 要替换的字段。
 * @returns 写入后存储的草稿。
 */
export function writeOnboardingDraft(patch: Partial<OnboardingDraft>): OnboardingDraft {
  current = { ...(current ?? EMPTY_ONBOARDING_DRAFT), ...patch };
  emit();
  return current;
}

/** 丢弃草稿；在两种引导退出（完成和跳过）时调用。 */
export function clearOnboardingDraft(): void {
  current = undefined;
  emit();
}
