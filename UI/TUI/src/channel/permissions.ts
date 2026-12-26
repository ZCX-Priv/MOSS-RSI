// UI/TUI/src/channel/permissions.ts
/**
 * 共享的权限提示界面：审批面板为每个后端渲染的同一种视图形状、
 * Chat 驱动它所经由的小接口，以及 `PermissionStore`——非 MOSS 会话的
 * `permission.request` 事件停靠的 FIFO store。
 *
 * 队列语义与 MOSS `ApprovalStore` 一致：并行工具调用可能在得到任何回答前
 * 提出多个提示，因此它们先进先出地排空，面板上恰好一个。每个提示恰好结算一次：
 *  - `decide`——用户在面板上选择了选项（allow once / allow
 *    always / reject，reject 可选携带用户原因）；
 *  - `withdraw`——后端收回提示（其自身的取消：
 *    中断、轮次结束、进程退出）→ `cancelled`；
 *  - `withdrawSession` / `settleAll`——会话离开绑定或
 *    宿主拆除 → `cancelled`。
 * 只有用户决定会到达后端：被撤回的提示在后端侧已经得到回答，再次回答
 * 会产生第二个冲突裁决。
 *
 * 后端中立：无厂商类型，无 MOSS 导入（`verify:boundary`）。
 */
import type { PermissionDecision } from '../view/contracts/capabilities';
import type {
  PermissionOptionView,
  PermissionOutcome,
  PermissionRequestView,
} from '../view/contracts/events';

/** 审批面板为活动提示渲染的内容。 */
export interface PermissionPanelSnapshot {
  /** 稳定的 key，使面板按提示重新挂载（全新的焦点状态）。 */
  readonly key: string;
  /** 该提示所门控的工具（或其短显示名）。 */
  readonly toolName: string;
  /**
   * 发起询问的会话 id。来自非所附加会话的提示
   * （agent 视图中的 MOSS 后台会话）会被如此标注。
   */
  readonly agentId: string;
  /** 完整的提示语句（当后端渲染时）。 */
  readonly title?: string;
  /** 受门控动作（命令、文件、URL）的单行渲染。 */
  readonly command?: string;
  /** 后端询问的原因。 */
  readonly reason?: string;
  /** 授权会允许的内容。 */
  readonly description?: string;
  /** 触发询问的允许目录之外的路径。 */
  readonly blockedPath?: string;
  /** 发起询问的子 agent（所附加会话内的委托 agent）。 */
  readonly subagentId?: string;
  /** MOSS 来源徽标：该请求未锚定到实时工具调用。 */
  readonly external?: true;
  /** 选项，按后端顺序；缺省 = 允许一次 / 拒绝。 */
  readonly options?: readonly PermissionOptionView[];
  /** 先拒绝，且没有单次按键可以批准。 */
  readonly defaultToNo?: boolean;
  /** 不得显示持久化的 "don't ask again" 选项。 */
  readonly suppressAlwaysAllow?: boolean;
  /** 用户提问规则强制了此提示（也没有“不再询问”选项）。 */
  readonly matchedAskRule?: boolean;
  /** 在面板上输入可撰写随拒绝一起发回的理由。 */
  readonly feedback?: boolean;
}

/** 面板的结果词汇表（MOSS 协议的两个加上 allow-always）。 */
export type PermissionPanelOutcome = 'allowed-once' | 'allowed-always' | 'rejected';

/** 用户选择的选项，以及拒绝时输入的原因。 */
export interface PermissionPanelDecision {
  readonly optionId: string;
  readonly kind: PermissionOptionView['kind'];
  readonly feedback?: string;
  /**
   * 做出决定的那个面板的快照键。存储会忽略键不是其当前活动
   * 提示词的决定：刚刚撤下的面板仍处理的一次按键
   * 绝不能回答替换它的提示词。
   */
  readonly key?: string;
}

/**
 * 审批面板宿主（Chat、会话监督器）所驱动的 store 接口：
 * MOSS 的 `ApprovalStore` 和 `PermissionStore` 都实现它，
 * 因此同一个面板可渲染两者。
 */
export interface PermissionPanelSource {
  subscribe(listener: () => void): () => void;
  getSnapshot(): PermissionPanelSnapshot | null;
  /** 用用户的选择结算当前提示。 */
  decide(outcome: PermissionPanelOutcome, decision?: PermissionPanelDecision): void;
}

/** 每个没有后端选项的提示都会提供的两个选择。 */
const DEFAULT_PERMISSION_OPTIONS: readonly PermissionOptionView[] = Object.freeze([
  Object.freeze({ id: 'allow-once', kind: 'allow-once' as const }),
  Object.freeze({ id: 'reject', kind: 'reject' as const }),
]);

/** 某种选项类型的面板结果。 */
export function panelOutcomeOf(kind: PermissionOptionView['kind']): PermissionPanelOutcome {
  return kind === 'allow-once'
    ? 'allowed-once'
    : kind === 'allow-always'
      ? 'allowed-always'
      : 'rejected';
}

/**
 * 面板可为单个提示显示的选项，按显示顺序排列：当提示禁止某选项时
 * （被抑制，或被 ask 规则强制），会丢弃“始终允许”选项（后端本已省略它，
 * 此处是第二道防护）；`defaultToNo` 会把拒绝类选项移到最前面。
 */
export function visiblePermissionOptions(
  snapshot: Pick<
    PermissionPanelSnapshot,
    'options' | 'defaultToNo' | 'suppressAlwaysAllow' | 'matchedAskRule'
  >,
): readonly PermissionOptionView[] {
  const all = snapshot.options ?? DEFAULT_PERMISSION_OPTIONS;
  const allowed =
    snapshot.suppressAlwaysAllow === true || snapshot.matchedAskRule === true
      ? all.filter((option) => option.kind !== 'allow-always')
      : all;
  if (snapshot.defaultToNo !== true) return allowed;
  return [
    ...allowed.filter((option) => option.kind === 'reject'),
    ...allowed.filter((option) => option.kind !== 'reject'),
  ];
}

/** 一个停放的提示：后端视图加上其结算的报告方式。 */
interface PermissionAsk {
  /** 发起它的会话（`AgentSessionRef.sessionId`）。 */
  readonly sessionId: string;
  readonly request: PermissionRequestView;
  /**
   * 恰好调用一次。`decision` 仅在用户做出决定时存在
   * （allow-once / allow-always / rejected）；`cancelled` 不携带它。
   */
  settle(outcome: PermissionOutcome, decision?: PermissionDecision): void;
}

interface Parked {
  readonly key: string;
  readonly ask: PermissionAsk;
}

/** 复合标识：request id 仅在单个会话内唯一。 */
const idOf = (sessionId: string, requestId: string): string => `${sessionId}\u0000${requestId}`;

/**
 * 后端会话的 FIFO 权限存储（审批流程的共享部分）。
 * Chat 通过审批面板渲染 `getSnapshot()`；
 * 通道随会话事件的到达停放和撤回。
 */
export class PermissionStore implements PermissionPanelSource {
  private readonly queue: Parked[] = [];
  private active: Parked | undefined;
  private readonly listeners = new Set<() => void>();
  private seq = 0;
  /** 变更之间保持稳定引用（useSyncExternalStore 契约）。 */
  private snapshotCache: PermissionPanelSnapshot | null = null;
  /** 每个停放的观察者（见 {@link setOnPark}）；undefined = 无观察者。 */
  private onPark: ((request: PermissionRequestView) => void) | undefined;

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  getSnapshot(): PermissionPanelSnapshot | null {
    return this.snapshotCache;
  }

  /** 所有挂起的提示（活动项在前），采用后端自身的结构。 */
  pending(): readonly PermissionRequestView[] {
    return this.all().map((parked) => parked.ask.request);
  }

  /** 带有挂起提示的会话 id，已去重，按挂起顺序排列。 */
  pendingAgentIds(): readonly string[] {
    return [...new Set(this.all().map((parked) => parked.ask.sessionId))];
  }

  /** 单个会话中第一个停放提示的摘要。 */
  pendingAgentDetail(
    sessionId: string,
  ):
    { readonly toolName: string; readonly reason?: string; readonly command?: string } | undefined {
    const parked = this.all().find((entry) => entry.ask.sessionId === sessionId);
    if (parked === undefined) return undefined;
    const { toolName, reason, command } = parked.ask.request;
    return {
      toolName,
      ...(reason === undefined ? {} : { reason }),
      ...(command === undefined ? {} : { command }),
    };
  }

  /**
   * 观察每一次停靠 —— 是非 MOSS 的审批请求
   * 监听器的对应物。每个停靠的提示调用一次，包括已排队的
   * （每个仍需要决策）；结算或撤回从不调用它。未设置
   * （默认）时存储的行为保持不变。
   */
  setOnPark(callback: ((request: PermissionRequestView) => void) | undefined): void {
    this.onPark = callback;
  }

  /** 停放一个提示；在每个更早的提示落定后它才浮现。重复项
   *  （相同会话与请求 id）以 cancelled 拒绝。 */
  park(ask: PermissionAsk): void {
    const id = idOf(ask.sessionId, ask.request.requestId);
    if (this.find(id) !== undefined) {
      ask.settle('cancelled');
      return;
    }
    this.queue.push({ key: String(++this.seq), ask });
    this.startNext();
    this.notifyParked(ask.request);
  }

  /**
   * 用户已对当前提示作出决定。提供 `decision` 时结果选项取自它
   * （它指明哪个“始终允许”选项并携带拒绝原因）；裸结果则选取其类型中的
   * 第一个选项。
   */
  decide(outcome: PermissionPanelOutcome, decision?: PermissionPanelDecision): void {
    const parked = this.active;
    if (parked === undefined) return;
    if (decision?.key !== undefined && decision.key !== parked.key) return;
    const kind =
      decision?.kind ??
      (outcome === 'allowed-once'
        ? 'allow-once'
        : outcome === 'allowed-always'
          ? 'allow-always'
          : 'reject');
    const options = parked.ask.request.options;
    // 提示从未提供的选择会被拒绝（故障关闭）：只有
    // 拒绝始终可用。
    const offered =
      kind === 'reject' ||
      options.some(
        (option) =>
          option.kind === kind && (decision === undefined || option.id === decision.optionId),
      );
    const verdict: PermissionDecision =
      !offered || kind === 'reject'
        ? {
            kind: 'reject',
            ...(decision?.feedback === undefined || decision.feedback.trim() === ''
              ? {}
              : { message: decision.feedback.trim() }),
          }
        : kind === 'allow-always'
          ? {
              kind: 'allow-always',
              ...(decision === undefined ? {} : { optionId: decision.optionId }),
            }
          : { kind: 'allow-once' };
    this.active = undefined;
    this.rebuild();
    this.settle(
      parked,
      verdict.kind === 'allow-once'
        ? 'allow-once'
        : verdict.kind === 'allow-always'
          ? 'allow-always'
          : 'rejected',
      verdict,
    );
    this.startNext();
    this.emit();
  }

  /** 后端撤回了一个提示（其自身的取消）。 */
  withdraw(sessionId: string, requestId: string): boolean {
    const parked = this.find(idOf(sessionId, requestId));
    if (parked === undefined) return false;
    this.remove(parked);
    this.settle(parked, 'cancelled');
    return true;
  }

  /** 会话离开绑定时：撤回它停放的所有提示。 */
  withdrawSession(sessionId: string): void {
    for (const parked of this.all().filter((entry) => entry.ask.sessionId === sessionId)) {
      this.remove(parked);
      this.settle(parked, 'cancelled');
    }
  }

  /** 撤回一切（宿主拆卸）。 */
  settleAll(): void {
    const parked = this.all();
    this.active = undefined;
    this.queue.length = 0;
    this.rebuild();
    for (const entry of parked) this.settle(entry, 'cancelled');
    this.emit();
  }

  private all(): Parked[] {
    return [...(this.active === undefined ? [] : [this.active]), ...this.queue];
  }

  private find(id: string): Parked | undefined {
    return this.all().find(
      (entry) => idOf(entry.ask.sessionId, entry.ask.request.requestId) === id,
    );
  }

  private remove(parked: Parked): void {
    if (this.active === parked) {
      this.active = undefined;
      this.rebuild();
      this.startNext();
      this.emit();
      return;
    }
    const at = this.queue.indexOf(parked);
    if (at >= 0) this.queue.splice(at, 1);
  }

  /**
   * 抛出异常的通知回调不得卡住审批队列：
   * 提示保持停放状态，通知直接丢失，就像
   * 抛异常的 settle 回调一样。
   */
  private notifyParked(request: PermissionRequestView): void {
    const callback = this.onPark;
    if (callback === undefined) return;
    try {
      callback(request);
    } catch {
      // A failed notification must never block the approval.
    }
  }

  /** 抛出异常的 settle 回调不得卡住队列。 */
  private settle(parked: Parked, outcome: PermissionOutcome, decision?: PermissionDecision): void {
    try {
      parked.ask.settle(outcome, decision);
    } catch {
      // The panel already moved on; the owner reports its own failure.
    }
  }

  private startNext(): void {
    if (this.active !== undefined || this.queue.length === 0) return;
    this.active = this.queue.shift();
    this.rebuild();
    this.emit();
  }

  private rebuild(): void {
    const parked = this.active;
    if (parked === undefined) {
      this.snapshotCache = null;
      return;
    }
    const request = parked.ask.request;
    this.snapshotCache = {
      key: parked.key,
      toolName: request.displayName ?? request.toolName,
      agentId: parked.ask.sessionId,
      options: request.options,
      ...(request.title === undefined ? {} : { title: request.title }),
      ...(request.command === undefined ? {} : { command: request.command }),
      ...(request.reason === undefined ? {} : { reason: request.reason }),
      ...(request.description === undefined ? {} : { description: request.description }),
      ...(request.blockedPath === undefined ? {} : { blockedPath: request.blockedPath }),
      ...(request.agentId === undefined ? {} : { subagentId: request.agentId }),
      ...(request.defaultToNo === true ? { defaultToNo: true } : {}),
      ...(request.suppressAlwaysAllow === true ? { suppressAlwaysAllow: true } : {}),
      ...(request.matchedAskRule === undefined ? {} : { matchedAskRule: true }),
      ...(request.feedback === true ? { feedback: true } : {}),
    };
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}
