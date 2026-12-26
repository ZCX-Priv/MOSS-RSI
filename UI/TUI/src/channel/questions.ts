// UI/TUI/src/channel/questions.ts
/**
 * 向用户提问 store，是每个结构化提问在 UI 侧的一半：MOSS 用户交互接缝
 * （`ctx.userQuestions`，面向模型的 `ask_user_question` 工具）、本地向导
 * （如 `/provider`）以及非 MOSS 会话的 `question.request` 事件
 * （`AskUserQuestion`、`ExitPlanMode`）都停靠于此。该 store 一次向
 * TUI 问卷呈现一个问题，并在用户回答、取消或提问方的中止信号触发时，
 * 结算提问方的 promise。
 *
 * 队列语义：实践中提问一次到达一个
 * （工具会阻塞直到得到回答），但来自子代理的并发提问按 FIFO 排空。
 *
 * 该 store 只负责交互。已回答问卷的对话记录归属于投影：它由持久化的工具结果
 * 折叠而来（`channel/question-record.ts`，issue #1009），从不从这里推送，
 * 因此能在 `/resume`、回退和重放中保留。
 *
 * 后端中立（`verify:boundary`）：请求/回答形状是 store 自己的（结构上与
 * MOSS 协议一致，因此 `src/view/` 直接传入其官方类型），中断错误
 * 则是注入的：MOSS store 以协议的 `UserQuestionError` 拒绝
 * （`src/view/questions.ts`），moss-plan-mode 据此做判断。
 */

/**
 * MOSS 迁移说明：原实现从 adapter/kernel/runtime 取插件能力影子策略。
 * MOSS 没有插件运行时，这里用等价的本地最小定义，问题面板行为不变。
 */
interface AdapterRuntimeOptions {
  readonly mode: string;
  readonly slices?: Readonly<Record<string, unknown>>;
}

function defaultAdapterRuntime(): AdapterRuntimeOptions {
  return { mode: 'moss' };
}

function assertCapabilityShadowPolicy(
  _name: string,
  _mode: string,
  _slices?: Readonly<Record<string, unknown>>,
): void {
  // MOSS 不存在插件能力影子，永远放行。
}

import type { PlanReviewIntentView } from '../view/contracts/events';

/** 问题的一个选项。 */
interface QuestionOption {
  readonly label: string;
  readonly description?: string;
}

/**
 * 面板可据此分支的展示意图。`plan-review` 打开决策卡片；`approval` 是
 * 上游 ask-user 协议在 0.2.2 中新增的阻塞式权限决策（其选项标签由调用方
 * 命名，因此用普通问题布局渲染）。
 */
export type QuestionIntentView =
  | (PlanReviewIntentView & { readonly callId?: string })
  | {
      readonly kind: 'approval';
      /** 授予调用方所述范围的选项标签。 */
      readonly approve: string;
      /** 拒绝所请求访问的选项标签。 */
      readonly reject: string;
      /** 可选持久授权，仅在调用方支持时提供。 */
      readonly always?: string;
      readonly callId?: string;
    };

/** 面板渲染的一个问题。 */
export interface QuestionItem {
  readonly id: string;
  readonly question: string;
  /** 显式认证目的；缺省表示普通提问。 */
  readonly purpose?: 'auth';
  readonly detail?: string;
  readonly header?: string;
  readonly options?: readonly QuestionOption[];
  readonly multiSelect?: boolean;
  /** 展示意图：`plan-review` 切换到决策卡片。 */
  readonly intent?: QuestionIntentView;
  /** 为纯选项问题（向导）隐藏末尾的自由文本行。 */
  readonly hideCustomInput?: boolean;
  /** 预勾选的选项标签 / 默认聚焦的选项。 */
  readonly defaultSelected?: readonly string[];
  /** 问题所涉及的 URL：在其下方显示为链接（终端支持
   *  超链接时用 OSC 8）。 */
  readonly link?: string;
  /** 秘密回答：自由文本行在输入时用 `•` 遮蔽
   *  （回答本身原样提交）。 */
  readonly secret?: boolean;
}

/** 一次询问：一批问题及其取消生命周期。 */
export interface QuestionRequest {
  readonly questions: readonly QuestionItem[];
  readonly signal?: AbortSignal;
  /** 发起提问的子代理（当提问在其内部运行时）。 */
  readonly agentId?: string;
}

/** 一个已提交的答案。 */
interface QuestionAnswerItem {
  id: string;
  selected: string[];
  custom?: string;
}

/** 一次提问的回答，每个问题一个。 */
export interface QuestionAnswer {
  answers: QuestionAnswerItem[];
}

/** 面板提交的一个已回答问题：选中的选项标签
 *  加可选自由文本（协议的 "Other" 回答）。 */
export interface QuestionSelection {
  readonly selected: string[];
  readonly custom?: string;
}

/**
 * 在问题之间导航时保留的进行中回答状态。草稿
 * 故意与已提交回答分离：离开一个问题
 * 应保留用户输入的内容，而不让它算作已回答。
 */
export type QuestionDraft = QuestionSelection;

/** 询问被拒绝的原因：用户关闭了它，或它被中断。 */
type QuestionInterruption = 'ASK_CANCELLED' | 'ASK_ABORTED';

/** 默认的中断错误（宿主可注入其协议自己的错误）。 */
class QuestionInterruptedError extends Error {
  readonly code: QuestionInterruption;
  constructor(message: string, code: QuestionInterruption) {
    super(message);
    this.name = 'QuestionInterruptedError';
    this.code = code;
  }
}

/** `error` 是否为被用户或中止拒绝的询问（两个
 *  store 的中断错误都携带该代码）。 */
export function isQuestionInterruption(error: unknown): boolean {
  const code =
    typeof error === 'object' && error !== null ? (error as { code?: unknown }).code : undefined;
  return code === 'ASK_CANCELLED' || code === 'ASK_ABORTED';
}

/** 通道和向导驱动的提问界面。 */
export interface QuestionStoreLike {
  ask(request: QuestionRequest, options?: { redact?: boolean }): Promise<QuestionAnswer>;
}

/** 一个排队中或活跃的提问及其运行中的回答。 */
interface PendingQuestion {
  readonly request: QuestionRequest;
  /** 批次的稳定标识（面板重新挂载键）。 */
  readonly batchId: number;
  /** 当前显示的问题索引（从 0 开始）。 */
  index: number;
  /** 按问题索引提交的答案；空槽表示未回答。 */
  readonly answers: Array<QuestionAnswerItem | undefined>;
  /** 按问题索引的未提交面板状态，返回导航时使用。 */
  readonly drafts: Array<QuestionDraft | undefined>;
  /**
   * 在已作答问卷的转录记录中隐去答案文本（例如
   * 询问 API key 的向导）：记录行显示 `••••••` 而不是
   * 原始文本，使机密永远不会进入转录本或 `/export`
   * 导出。仅 LOCAL 向导会设置它 —— 模型侧的提问不携带此标志。
   */
  readonly redact?: boolean;
  resolve: (answer: QuestionAnswer) => void;
  reject: (error: unknown) => void;
  onAbort: () => void;
}

/** 问题待处理期间 TUI 渲染的内容。 */
interface QuestionSnapshot {
  /** 稳定键，使面板按问题重新挂载（获得全新选择状态）。 */
  readonly key: string;
  readonly question: QuestionItem;
  /** 批次内的位置（从 1 开始）。 */
  readonly position: number;
  /** 批次中的问题总数。 */
  readonly total: number;
  /** 当前问题之前已回答的问题。 */
  readonly answered: number;
  /** 当前问题先前保存的答案或草稿。 */
  readonly draft?: QuestionDraft;
  /** Esc / ← 是否应导航到上一个问题。 */
  readonly canGoBack: boolean;
  /** → 是否应导航到下一个问题而不提交。 */
  readonly canGoForward: boolean;
}

/** {@link QuestionStore} 的构造选项。 */
interface QuestionStoreOptions {
  readonly runtime?: AdapterRuntimeOptions;
  /** 被中断的询问拒绝时使用的错误（默认 {@link QuestionInterruptedError}）。 */
  readonly interruption?: (message: string, code: QuestionInterruption) => Error;
}

function isDefined<T>(value: T | undefined): value is T {
  return value !== undefined;
}

function copyDraft(draft: QuestionDraft): QuestionDraft {
  return {
    selected: [...draft.selected],
    ...(draft.custom !== undefined ? { custom: draft.custom } : {}),
  };
}

function selectionFromAnswer(answer: QuestionAnswerItem): QuestionDraft {
  return copyDraft(answer);
}

/**
 * 用户提问存储：停放 ask、每次向 TUI 呈现一个问题，并在用户回答或批次被
 * 中断时结算每个 ask。TUI 订阅以重新渲染，并通过
 * {@link QuestionStore.answerCurrent} 回答。
 */
export class QuestionStore implements QuestionStoreLike {
  /** 评估 shadow-policy 防护所依据的适配器运行时。 */
  protected readonly runtime: AdapterRuntimeOptions;
  private readonly interruption: (message: string, code: QuestionInterruption) => Error;

  constructor(options: QuestionStoreOptions = {}) {
    this.runtime = options.runtime ?? defaultAdapterRuntime();
    this.interruption =
      options.interruption ?? ((message, code) => new QuestionInterruptedError(message, code));
  }
  private readonly queue: PendingQuestion[] = [];
  private active: PendingQuestion | undefined;
  private readonly listeners = new Set<() => void>();
  private batchSeq = 0;
  /**
   * 缓存的快照：在没有任何变化时 useSyncExternalStore 需要稳定引用
   * （每次调用都返回新对象会导致重渲染循环）。
   */
  private snapshotCache: QuestionSnapshot | null = null;
  /** 每次提问的观察者（见 {@link setOnAsk}）；undefined = 无观察者。 */
  private onAsk: ((request: QuestionRequest) => void) | undefined;

  /**
   * 订阅存储变更（useSyncExternalStore 契约）。
   * @param listener - 每次改变快照的变更后调用。
   * @returns 移除该监听器的取消订阅函数。
   */
  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * TUI 当前应渲染的问题，空闲时为 null。
   * @returns 缓存的快照；在两次变更之间引用保持稳定。
   */
  getSnapshot(): QuestionSnapshot | null {
    return this.snapshotCache;
  }

  /**
   * 有停放的提问（活动加排队）的代理 id，按提问
   * 顺序去重——代理视图的“等待回答问题”信号。
   * @returns 每个提问代理一个 id；没有代理 id 的提问会被跳过。
   */
  pendingAgentIds(): readonly string[] {
    const ids: string[] = [];
    const seen = new Set<string>();
    for (const pending of [...(this.active === undefined ? [] : [this.active]), ...this.queue]) {
      const id = pending.request.agentId;
      if (id === undefined || seen.has(id)) continue;
      seen.add(id);
      ids.push(id);
    }
    return ids;
  }

  /**
   * 面板回调是否仍属于其渲染时对应的问题。
   * 一个 stdin 批次可能将 → 和随后的 Enter 都送达
   * 为第一个键挂载的面板，而此时存储已经移动。
   */
  stillCurrent(key: string): boolean {
    return this.snapshotCache?.key === key;
  }

  /**
   * 这个确切的 ask 是否仍在等待中（当前屏幕上的批次或排在其后的批次）。
   * 在原生传输分发之前排队的通知会用它来丢弃一个 toast，如果对应问题
   * 在此期间已被回答或取消；
   * 对象身份是存储层保留的唯一逐 ask 身份标识。
   * @param request - 传给 {@link ask} 的请求对象。
   * @returns 当批次仍在等待回答时返回 true。
   */
  hasPendingRequest(request: QuestionRequest): boolean {
    for (const pending of this.active === undefined ? this.queue : [this.active, ...this.queue]) {
      if (pending.request === request) return true;
    }
    return false;
  }

  /**
   * 监听每个 ask（例如在问题需要用户处理时发出通知）。每个 ask 批次
   * 调用一次，包括已排队的批次（每个仍需要回答）；回答或中断绝不会调用它。
   * 未设置（默认）时保持存储的行为不变。
   */
  setOnAsk(callback: ((request: QuestionRequest) => void) | undefined): void {
    this.onAsk = callback;
  }

  private emit(): void {
    for (const listener of this.listeners) listener();
  }

  /** 在对 active/index 进行任何修改后重建缓存快照。 */
  private rebuildSnapshot(): void {
    const pending = this.active;
    if (pending === undefined) {
      this.snapshotCache = null;
      return;
    }
    const question = pending.request.questions[pending.index];
    const savedDraft = pending.drafts[pending.index];
    const savedAnswer = pending.answers[pending.index];
    this.snapshotCache =
      question === undefined
        ? null
        : {
            key: `${pending.batchId}-${pending.index}`,
            question,
            position: pending.index + 1,
            total: pending.request.questions.length,
            answered: pending.index,
            ...(savedDraft !== undefined
              ? { draft: savedDraft }
              : savedAnswer !== undefined
                ? { draft: selectionFromAnswer(savedAnswer) }
                : {}),
            canGoBack: pending.index > 0,
            canGoForward: pending.index + 1 < pending.request.questions.length,
          };
  }

  /**
   * MOSS `ask_user_question` provider、本地向导（例如 `/provider`）
   * 以及通道后端问题桥的 Asker 入口点。
   * @param request - 询问请求：问题加可选的中止信号。
   * @param options - `redact` 从已回答问卷的 transcript 记录中隐藏答案文本
   *   （用于收集 API 密钥等机密的批次）。
   * @returns 用户提交批次时以收集到的答案兑现、询问被中断时拒绝的 promise。
   */
  ask(request: QuestionRequest, options?: { redact?: boolean }): Promise<QuestionAnswer> {
    assertCapabilityShadowPolicy('host.presentation.ask', this.runtime.mode, this.runtime.slices);
    return new Promise<QuestionAnswer>((resolve, reject) => {
      const pending: PendingQuestion = {
        request,
        batchId: ++this.batchSeq,
        index: 0,
        answers: new Array<QuestionAnswerItem | undefined>(request.questions.length),
        drafts: new Array<QuestionDraft | undefined>(request.questions.length),
        ...(options?.redact ? { redact: true } : {}),
        resolve,
        reject,
        onAbort: () => {
          if (this.active === pending) {
            this.active = undefined;
            this.rebuildSnapshot();
            this.fail(pending);
            this.startNext();
            this.emit();
            return;
          }
          const at = this.queue.indexOf(pending);
          if (at >= 0) this.queue.splice(at, 1);
          this.fail(pending);
          if (at >= 0) this.emit();
        },
      };
      request.signal?.addEventListener('abort', pending.onAbort, { once: true });
      const queued = this.active !== undefined;
      this.queue.push(pending);
      this.startNext();
      if (queued) this.emit();
      this.notifyAsk(request);
    });
  }

  /** 前进到下一个排队的询问（如有）。 */
  private startNext(): void {
    if (this.active !== undefined || this.queue.length === 0) return;
    this.active = this.queue.shift();
    this.rebuildSnapshot();
    this.emit();
  }

  /**
   * 用户提交了当前问题的答案；替换该位置上任何
   * 先前的答案，前进到下一个未回答的
   * 问题，并在所有问题都回答后结算该批次。
   * @param selection - 选中的选项标签加可选的自定义文本。
   */
  answerCurrent(selection: QuestionSelection): void {
    const pending = this.active;
    const question = pending?.request.questions[pending.index];
    if (pending === undefined || question === undefined) return;
    const answer: QuestionAnswerItem = {
      id: question.id,
      selected: [...selection.selected],
      ...(selection.custom !== undefined && selection.custom !== ''
        ? { custom: selection.custom }
        : {}),
    };
    pending.answers[pending.index] = answer;
    pending.drafts[pending.index] = copyDraft(selection);
    // 在每个问题提交之前答案数组是稀疏的。`every`
    // 跳过空洞，因此预读答案看起来完整并结算
    // 提前。显式读取每个索引。
    const complete = pending.request.questions.every(
      (_, index) => pending.answers[index] !== undefined,
    );
    if (complete) {
      // 批次完成：结算提问者的 promise 并排空下一个排队的
      // 如有则询问。a → peek 后填补最后一个空缺计入——用户
      // 不应仅仅为了提交而遍历到已作答的尾部。
      // 记录内容条目不是在此写入的——它是从……投影的
      // 持久化的工具结果（issue #1009），因此它能挺过 `/resume`，
      // 回退以及每次重放。
      const answers = pending.answers.filter(isDefined);
      this.active = undefined;
      pending.resolve({ answers });
      this.startNext();
    } else {
      const after = pending.request.questions.findIndex(
        (_, index) => index > pending.index && pending.answers[index] === undefined,
      );
      const firstGap = pending.request.questions.findIndex(
        (_, index) => pending.answers[index] === undefined,
      );
      pending.index = after >= 0 ? after : firstGap;
    }
    this.rebuildSnapshot();
    this.emit();
  }

  /**
   * 导航到下一个问题而不提交当前问题。调用方
   * 提供面板的草稿，使向前预览不会丢弃
   * 正在输入中的文本。在最后一个问题上为空操作——Enter 仍负责提交。
   */
  forwardCurrent(draft?: QuestionDraft): void {
    const pending = this.active;
    if (pending === undefined || pending.index + 1 >= pending.request.questions.length) return;
    if (draft !== undefined) {
      pending.drafts[pending.index] = copyDraft(draft);
    }
    pending.index += 1;
    this.rebuildSnapshot();
    this.emit();
  }

  /**
   * 导航到上一个问题而不取消整批。调用方
   * 提供面板当前的草稿，以便用户返回时
   * 恢复部分已输入的文本。
   */
  backCurrent(draft?: QuestionDraft): void {
    const pending = this.active;
    if (pending === undefined || pending.index <= 0) return;
    if (draft !== undefined) {
      pending.drafts[pending.index] = copyDraft(draft);
    }
    pending.index -= 1;
    this.rebuildSnapshot();
    this.emit();
  }

  /** 用户中断了问卷（Esc / Ctrl+C）。 */
  cancelCurrent(): void {
    const pending = this.active;
    if (pending === undefined) return;
    this.active = undefined;
    this.rebuildSnapshot();
    this.cancel(pending);
    this.startNext();
    this.emit();
  }

  /** 拒绝当前活动及所有排队的询问（插件拆除）。 */
  rejectAll(): void {
    const active = this.active;
    this.active = undefined;
    this.rebuildSnapshot();
    if (active !== undefined) this.fail(active);
    for (const pending of this.queue.splice(0)) this.fail(pending);
    this.emit();
  }

  /**
   * 抛出异常的通知回调不得卡住问题队列：
   * 提问保持排队，通知直接丢失，就像
   * 抛异常的 settle 回调一样。
   */
  private notifyAsk(request: QuestionRequest): void {
    const callback = this.onAsk;
    if (callback === undefined) return;
    try {
      callback(request);
    } catch {
      // A failed notification must never block the question.
    }
  }

  /** 用户发起的取消——提问者得知用户想要发言。 */
  private cancel(pending: PendingQuestion): void {
    pending.reject(this.interruption('the user cancelled ask_user_question', 'ASK_CANCELLED'));
  }

  /** 提问方侧中断：中止信号触发或插件拆除。 */
  private fail(pending: PendingQuestion): void {
    pending.reject(
      this.interruption(
        'ask_user_question was interrupted before the user answered',
        'ASK_ABORTED',
      ),
    );
  }
}
