// src/modules/subagent/runner.ts
// SubagentRunner：一次性子代理运行服务（sync/async）。
// 职责：创建隐藏 subagent 会话（按根会话聚合落盘 tasks/subagent/<rootSessionId>/）、嵌套深度保护、
// 权限模式继承、中断级联（sync 随工具调用；async 随父 run abort / 删除会话 / 手动终止）、
// 子代理事件广播（subagent:event）、多智能体总线注册与 async 结果回执。
// 生命周期：父 run 正常完成不终止 async（后台跑完并回执）；只有 abort/删除/手动终止才级联取消。

import type {
  ConfigService,
  Environment,
  EventBus,
  Logger,
  ServiceRegistry,
} from '../../core/types';
import { ServiceNames } from '../../core/types';
import type { AgentBus, AgentBusMember } from '../agent-bus/types';
import { formatNowLine } from '../context/compiler/env-context';
import { ensureLocationProbed } from '../context/compiler/location';
import type { AgentEngine, AgentEvent } from '../contracts';
import type { PermissionMode } from '../safety/types';
import type { ServerInstance } from '../server/types';
import type { AgentRegistry } from './types';

/** subagent 隐藏分组固定 id（dir=subagent，按根会话聚合目录 tasks/subagent/<rootSessionId>/） */
const SUBAGENT_GROUP_ID = 'subagent';

/** 子代理默认最大嵌套深度（配置缺失时的兜底；0=不限制，用户可在设置中调整） */
const DEFAULT_MAX_SUBAGENT_DEPTH = 2;

/** 直接子代理（depth=1）默认并发数（配置缺失时的兜底；0 = 不限制） */
const DEFAULT_MAX_CONCURRENT_SUBAGENTS = 4;

/** 子代理运行输入 */
interface SubagentRunInput {
  /** 模板 agent id（或注册表任意 agent id） */
  template: string;
  task: string;
  cwd: string;
  /** 同步等待结果 / 后台运行（async 立即返回 agentId，结果通过总线回执） */
  mode?: 'sync' | 'async';
  permissionMode?: PermissionMode;
  /** 本次运行的工具白名单覆盖（不传=模板配置；空数组等同不传） */
  toolAllowlist?: string[];
  /** 本次运行的最大轮数覆盖（0=不限制；不传=模板/全局配置） */
  maxTurns?: number;
  /** 父会话最近一条用户请求（仅用于帮助子代理理解目标，不扩大任务范围） */
  parentGoal?: string;
  /** 父会话中触发本次子代理的工具调用 id（前端卡片据此精确关联运行过程） */
  parentToolCallId?: string;
  /** 父会话 id（用于继承权限模式、计算嵌套深度、注册总线成员） */
  parentSessionId?: string;
  /** 父会话当前工作台 id（继承工作台能力边界与提示词） */
  workspaceId?: string;
  /**
   * 父 run 的中断信号。
   * sync / async 都继承：主 run 被 abort（用户停止 / 发送新消息打断）时级联中止；
   * 主 run 正常完成不会 abort，因此 async 子代理继续在后台跑完并回执。
   */
  signal?: AbortSignal;
}

/** 子代理运行输出（sync） */
interface SubagentRunOutput {
  sessionId: string;
  taskId: string;
  /** 模板显示名（自定义 Agent 的名称；解析失败回退 id） */
  name: string;
  finishReason: string;
  result: string;
}

/** 子代理启动输出（async） */
interface SubagentStartOutput {
  agentId: string;
  sessionId: string;
  taskId: string;
  template: string;
  /** 模板显示名（前端卡片直接展示，避免运行时新建的自定义 Agent 显示 id） */
  name: string;
  status: 'running';
}

interface PreparedRun {
  taskId: string;
  depth: number;
  controller: AbortController;
  permissionMode: PermissionMode;
}

export class SubagentRunner {
  private readonly engine: AgentEngine;
  private readonly eventBus: EventBus;
  private readonly logger: Logger;
  private readonly services: ServiceRegistry;
  private readonly env: Environment;
  /** 进行中的子代理 run：sessionId → AbortController */
  private readonly activeRuns = new Map<string, AbortController>();
  /** 会话嵌套深度：sessionId → depth（主会话 0，子代理逐层 +1） */
  private readonly sessionDepth = new Map<string, number>();
  /** 因父级取消而中止的 async 子代理：不再向父会话投递过期 result 回执 */
  private readonly stoppedByParent = new Set<string>();
  /**
   * 直接子代理（depth=1）并发闸门：动态读取 agent.maxConcurrentSubagents（0=不限制）。
   * 嵌套子代理（depth≥2）不占用名额，避免"父代理持槽等待同步子代理"造成死锁。
   */
  private activeRootSubagents = 0;
  private readonly rootSubagentWaiters: Array<() => void> = [];

  constructor(deps: {
    engine: AgentEngine;
    eventBus: EventBus;
    logger: Logger;
    services: ServiceRegistry;
    env: Environment;
  }) {
    this.engine = deps.engine;
    this.eventBus = deps.eventBus;
    this.logger = deps.logger;
    this.services = deps.services;
    this.env = deps.env;
  }

  destroy(): void {
    for (const controller of this.activeRuns.values()) {
      controller.abort();
    }
    this.activeRuns.clear();
    this.sessionDepth.clear();
    // 唤醒并释放排队中的运行，避免 destroy 后 Promise 永久悬挂
    this.activeRootSubagents = 0;
    for (const wake of this.rootSubagentWaiters.splice(0)) wake();
  }

  /** 同步一次性 subagent：模板 agentId + 专属 session，阻塞返回结果 */
  async run(input: SubagentRunInput): Promise<SubagentRunOutput> {
    const prepared = this.prepare(input);
    const output = await this.execute(input, prepared, { forwardParentSignal: true });
    return output;
  }

  /**
   * 异步后台 subagent：立即返回 agentId/sessionId。
   * 父 run 正常完成不会 abort signal → 后台子代理继续跑完并回执；
   * 用户停止 / 打断发送会 abort 父 signal → 级联中止（见 execute 的 forwardParentSignal）。
   * 完成后通过 AgentBus 向父代理投递 result 消息（父代理下一轮注入）。
   */
  start(input: SubagentRunInput): SubagentStartOutput {
    const prepared = this.prepare(input);
    const member = this.registerBusMember(input, prepared);
    const output: SubagentStartOutput = {
      agentId: member?.agentId ?? '',
      sessionId: prepared.taskId,
      taskId: prepared.taskId,
      template: input.template,
      name: this.templateName(input.template),
      status: 'running',
    };
    void this.execute(input, prepared, { forwardParentSignal: true }).catch((err) => {
      this.logger.warn('subagent: async run failed', {
        sessionId: prepared.taskId,
        error: err instanceof Error ? err.message : String(err),
      });
    });
    return output;
  }

  /** 取消一个子代理及其全部后代（agent action=status statusAction=cancel / 前端单 Agent 终止按钮） */
  stop(sessionId: string): boolean {
    let stopped = false;
    const controller = this.activeRuns.get(sessionId);
    if (controller) {
      controller.abort();
      this.bus()?.update(sessionId, { status: 'aborted', finishedAt: new Date().toISOString() });
      stopped = true;
    }
    // 递归后代：终止父节点后不能让孙代理成为孤儿
    for (const child of this.runningChildren(sessionId)) {
      if (this.stop(child.sessionId)) stopped = true;
    }
    return stopped;
  }

  /**
   * 取消整个任务树下所有运行中的子代理（删除会话等场景）。
   * 只对「父节点不在待取消集合中」的根节点调用 stop（stop 自带后代递归），
   * 避免同一成员被重复 abort/广播。返回实际发出取消的成员数量。
   */
  cancelTree(rootSessionId: string): number {
    const bus = this.bus();
    if (!bus) return 0;
    const running = bus
      .list(rootSessionId)
      .filter((m) => m.kind === 'subagent' && m.status === 'running');
    const runningIds = new Set(running.map((m) => m.sessionId));
    let count = 0;
    for (const member of running) {
      // 父节点也在取消集合中 → 由父节点的 stop 递归处理
      if (member.parentSessionId && runningIds.has(member.parentSessionId)) continue;
      if (this.stop(member.sessionId)) count += 1;
    }
    return count;
  }

  /** 某成员直接派生的、仍在运行的后代 */
  private runningChildren(sessionId: string): AgentBusMember[] {
    const bus = this.bus();
    if (!bus) return [];
    return bus
      .list()
      .filter(
        (m) => m.kind === 'subagent' && m.status === 'running' && m.parentSessionId === sessionId,
      );
  }

  status(sessionId: string): AgentBusMember | null {
    return this.bus()?.get(sessionId) ?? null;
  }

  /** 当前任务树的全部成员（含主代理；root 缺省时按 sessionId 解析 root） */
  list(rootSessionId?: string): AgentBusMember[] {
    const bus = this.bus();
    if (!bus) return [];
    if (rootSessionId) return bus.list(rootSessionId);
    return bus.list();
  }

  // --------------------------------------------------------------------------

  private bus(): AgentBus | null {
    return this.services.tryResolve<AgentBus>(ServiceNames.AGENT_BUS);
  }

  /** 实时读取子代理最大嵌套层级（设置热更新立即生效；0=不限制） */
  private maxSubagentDepth(): number {
    try {
      const config = this.services.tryResolve<ConfigService>(ServiceNames.CONFIG_SERVICE);
      const value = config?.getAppConfig().agent.maxSubagentDepth;
      if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
        return Math.min(32, Math.floor(value));
      }
    } catch {
      // 配置不可用：使用默认值
    }
    return DEFAULT_MAX_SUBAGENT_DEPTH;
  }

  /** 实时读取直接子代理并发上限（0 = 不限制；设置热更新立即生效） */
  private maxConcurrentSubagents(): number {
    try {
      const config = this.services.tryResolve<ConfigService>(ServiceNames.CONFIG_SERVICE);
      const value = config?.getAppConfig().agent.maxConcurrentSubagents;
      if (typeof value === 'number' && Number.isFinite(value)) {
        return Math.max(0, Math.min(32, Math.floor(value)));
      }
    } catch {
      // 配置不可用：使用默认值
    }
    return DEFAULT_MAX_CONCURRENT_SUBAGENTS;
  }

  /**
   * 获取直接子代理运行名额（depth=1）。
   * - 0 = 不限制；
   * - 嵌套子代理不占名额：父代理可能持槽等待同步子代理，若孙代理也抢槽会死锁。
   * 返回幂等 release 函数，必须在 finally 调用。
   */
  private async acquireRunSlot(depth: number): Promise<() => void> {
    if (depth !== 1) return () => {};
    // 配置可能刚被调大：先把可唤醒的排队者放行
    this.pumpRootSubagentWaiters();
    const limit = this.maxConcurrentSubagents();
    if (limit <= 0) return () => {};
    if (this.activeRootSubagents < limit) {
      this.activeRootSubagents += 1;
      return this.makeRunSlotRelease();
    }
    await new Promise<void>((resolve) => {
      this.rootSubagentWaiters.push(() => {
        this.activeRootSubagents += 1;
        resolve();
      });
    });
    return this.makeRunSlotRelease();
  }

  /** 幂等 release：递减占用并唤醒后续排队者 */
  private makeRunSlotRelease(): () => void {
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.activeRootSubagents = Math.max(0, this.activeRootSubagents - 1);
      this.pumpRootSubagentWaiters();
    };
  }

  /** 按当前上限唤醒排队者（上限调大或名额释放时） */
  private pumpRootSubagentWaiters(): void {
    while (this.rootSubagentWaiters.length > 0) {
      const limit = this.maxConcurrentSubagents();
      if (limit > 0 && this.activeRootSubagents >= limit) break;
      const wake = this.rootSubagentWaiters.shift();
      wake?.();
    }
  }

  /** 校验 + 创建隐藏任务 + 深度/权限/中断登记 */
  private prepare(input: SubagentRunInput): PreparedRun {
    if (!input.template?.trim()) throw new Error('template required');
    if (!input.task?.trim()) throw new Error('task required');

    // 嵌套深度保护：主会话 0 → 子代理 1 → 孙 2；上限由设置实时读取。
    const maxDepth = this.maxSubagentDepth();
    const parentDepth = input.parentSessionId
      ? (this.sessionDepth.get(input.parentSessionId) ?? 0)
      : 0;
    if (maxDepth > 0 && parentDepth >= maxDepth) {
      throw new Error(
        `子代理嵌套层级已达上限（${maxDepth} 层）：拒绝在 depth=${parentDepth} 的会话上继续派发。可在「设置 → 智能体」中调整最大嵌套层级。`,
      );
    }

    const group = this.ensureSubagentGroup();
    const rootSessionId = this.resolveSubagentRootSessionId(input.parentSessionId);
    const task = this.engine.createTask(
      `Subagent · ${input.template}`,
      group.id,
      undefined,
      rootSessionId ? { rootSessionId } : undefined,
    );
    const depth = parentDepth + 1;
    this.sessionDepth.set(task.id, depth);
    // 出身血缘：子代理可沿父链只读检索父会话的压缩归档（不复制内容）
    this.engine.setSessionLineage?.(task.id, input.parentSessionId);

    this.logger.info('subagent: run', {
      template: input.template,
      taskId: task.id,
      depth,
      mode: input.mode ?? 'sync',
    });

    const controller = new AbortController();
    // headless 标记：子代理会话无人直接应答，但权限确认会汇总到主会话中控岛（带来源）。
    this.engine.markSessionHeadless?.(task.id, true);
    // 权限继承：显式入参 → 父会话模式 → auto；且子代理权限不得超过父会话（不可提升）。
    const RANK: Record<PermissionMode, number> = { skip: 0, auto: 1, ask: 2 };
    const parentMode = input.parentSessionId
      ? this.engine.getPermissionMode?.(input.parentSessionId)
      : undefined;
    const requested = input.permissionMode ?? parentMode ?? 'auto';
    const permissionMode: PermissionMode =
      parentMode && RANK[requested] < RANK[parentMode] ? parentMode : requested;

    this.activeRuns.set(task.id, controller);
    this.registerExternalRun(task.id, controller);

    return { taskId: task.id, depth, controller, permissionMode };
  }

  /** 实际执行：注册总线、运行引擎、清理、async 结果回执 */
  private async execute(
    input: SubagentRunInput,
    prepared: PreparedRun,
    opts: { forwardParentSignal: boolean },
  ): Promise<SubagentRunOutput> {
    const { taskId, depth, controller, permissionMode } = prepared;
    // 父 run 被 abort（用户停止 / 打断发送）→ 立即级联中止；标记后不再向父会话投递过期回执
    const forwardAbort = (): void => {
      this.stoppedByParent.add(taskId);
      controller.abort();
    };
    if (opts.forwardParentSignal && input.signal) {
      if (input.signal.aborted) forwardAbort();
      else input.signal.addEventListener('abort', forwardAbort, { once: true });
    }

    // 直接子代理并发闸门：超过上限时在这里排队（sync/async 都生效；嵌套子代理不占名额）
    const releaseRunSlot = await this.acquireRunSlot(depth);

    try {
      const busMember = this.registerBusMember(input, prepared);
      // 父任务目标只用于理解上下文，明确标注「不是本次任务范围」，避免子代理扩大范围。
      const baseMessage = input.parentGoal?.trim()
        ? `父任务目标（仅用于理解上下文，不是本次任务范围）：\n${input.parentGoal.trim()}\n\n任务：\n${input.task}`
        : input.task;
      // 共享白板：规则 + 最近讨论注入到子代理初始上下文（后派发的子代理也能看见）
      const boardDigest = this.buildBoardDigest(busMember);
      // 当前时间 + 位置：env-context 可能继承自父会话（保证前缀缓存），
      // 这里在唯一的 task 消息最前补一行准确时间，不影响共享前缀。
      try {
        const config = this.services.tryResolve<ConfigService>(ServiceNames.CONFIG_SERVICE);
        const locationCfg = config?.getAppConfig().context?.location;
        if (locationCfg) await ensureLocationProbed(this.env, locationCfg);
      } catch {
        // 定位失败不阻断子代理
      }
      const body = boardDigest ? `${baseMessage}\n\n${boardDigest}` : baseMessage;
      const userMessage = `${formatNowLine()}\n\n${body}`;
      const result = await this.engine.run({
        sessionId: taskId,
        agentId: input.template,
        ...(input.workspaceId ? { workspaceId: input.workspaceId } : {}),
        userMessage,
        permissionMode,
        cwd: input.cwd,
        // 子代理并发由 agent.maxConcurrentSubagents 独立控制，不占用用户会话的全局 run 闸门
        bypassRunLimiter: true,
        ...(input.toolAllowlist ? { toolAllowlist: input.toolAllowlist } : {}),
        ...(typeof input.maxTurns === 'number' ? { maxTurns: input.maxTurns } : {}),
        bus: {
          kind: 'subagent',
          template: input.template,
          name: this.templateName(input.template),
          parentSessionId: input.parentSessionId,
          parentToolCallId: input.parentToolCallId,
          taskSummary: input.task,
          depth,
        },
        onEvent: (event: AgentEvent) => {
          void this.eventBus.broadcast('subagent:event', {
            taskId,
            ...(input.parentToolCallId ? { parentToolCallId: input.parentToolCallId } : {}),
            event,
          });
        },
        signal: controller.signal,
      });
      const output: SubagentRunOutput = {
        sessionId: taskId,
        taskId,
        name: this.templateName(input.template),
        finishReason: result.finishReason,
        result: result.finalText,
      };
      if (input.mode === 'async' && !this.stoppedByParent.has(taskId)) {
        this.sendResultToParent(input, taskId, result.finalText, result.finishReason);
      }
      return output;
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.bus()?.update(taskId, {
        status: 'failed',
        finishedAt: new Date().toISOString(),
        error: message,
      });
      if (input.mode === 'async' && !this.stoppedByParent.has(taskId)) {
        this.sendResultToParent(input, taskId, `执行失败：${message}`, 'error');
      }
      throw err;
    } finally {
      if (opts.forwardParentSignal && input.signal) {
        input.signal.removeEventListener('abort', forwardAbort);
      }
      this.activeRuns.delete(taskId);
      this.sessionDepth.delete(taskId);
      this.stoppedByParent.delete(taskId);
      this.unregisterExternalRun(taskId, controller);
      releaseRunSlot();
    }
  }

  private registerBusMember(input: SubagentRunInput, prepared: PreparedRun): AgentBusMember | null {
    const bus = this.bus();
    if (!bus) return null;
    return bus.register({
      sessionId: prepared.taskId,
      kind: 'subagent',
      template: input.template,
      name: this.templateName(input.template),
      task: input.task,
      cwd: input.cwd,
      parentSessionId: input.parentSessionId,
      parentToolCallId: input.parentToolCallId,
      depth: prepared.depth,
    });
  }

  /**
   * 共享白板摘要：主代理规则 + 最近讨论。
   * 无内容时不注入（避免污染子代理上下文）；长度有硬上限，防止白板无限增长。
   */
  private buildBoardDigest(member: AgentBusMember | null): string | undefined {
    if (!member) return undefined;
    const bus = this.bus();
    if (!bus) return undefined;
    try {
      const board = bus.readBoard(member.rootSessionId);
      if (board.rules.length === 0 && board.discussion.length === 0) return undefined;
      const lines: string[] = [
        '[共享白板 · 任务树公共信息]',
        '主代理设定的协作规则（供参考，不覆盖你的任务验收标准）：',
      ];
      let ruleBudget = 3000;
      if (board.rules.length === 0) {
        lines.push('- （暂无规则）');
      } else {
        for (const rule of board.rules) {
          const text = `- ${rule.title ?? '未命名'}：${rule.content}`;
          if (text.length > ruleBudget) break;
          lines.push(text);
          ruleBudget -= text.length;
        }
      }
      const recent = board.discussion.slice(-8);
      if (recent.length > 0) {
        lines.push('最近白板讨论：');
        let discussionBudget = 1500;
        for (const note of recent) {
          const content =
            note.content.length > 200 ? `${note.content.slice(0, 200)}…` : note.content;
          const text = `- ${note.authorAgentId}(${note.authorName})：${content}`;
          if (text.length > discussionBudget) break;
          lines.push(text);
          discussionBudget -= text.length;
        }
      }
      lines.push(
        '可用 agent(action="board", boardAction="read") 查看完整白板；boardAction="post" 参与讨论（大群、持久）；需要私聊用 action="message"。',
      );
      return lines.join('\n');
    } catch {
      return undefined;
    }
  }

  private sendResultToParent(
    input: SubagentRunInput,
    taskId: string,
    content: string,
    finishReason: string,
  ): void {
    const bus = this.bus();
    if (!bus || !input.parentSessionId) return;
    const text = content.trim() || '（子代理无输出）';
    const result = bus.send({
      fromSessionId: taskId,
      to: 'parent',
      kind: 'result',
      content: `完成原因=${finishReason}\n\n${text}`,
    });
    if (result.error) {
      this.logger.warn('subagent: result delivery failed', {
        taskId,
        error: result.error,
      });
    }
  }

  private templateName(template: string): string {
    const registry = this.services.tryResolve<AgentRegistry>(ServiceNames.AGENT_REGISTRY);
    return registry?.get(template)?.name || template;
  }

  /**
   * 解析子代理所属根会话 id（按根会话聚合目录）：
   * 优先总线成员的 rootSessionId；其次父任务已记录的 subagentRootSessionId；最后回落父会话 id。
   * 无父会话时返回 undefined（TaskStore 回落新任务自身 id）。
   */
  private resolveSubagentRootSessionId(parentSessionId?: string): string | undefined {
    if (!parentSessionId) return undefined;
    const fromBus = this.bus()?.get(parentSessionId)?.rootSessionId;
    if (fromBus) return fromBus;
    const parentTask = this.engine.getTask?.(parentSessionId);
    if (parentTask?.subagentRootSessionId) return parentTask.subagentRootSessionId;
    return parentSessionId;
  }

  /** 获取/创建 subagent 隐藏分组（id='subagent'，dir=subagent，hidden；按根会话聚合目录） */
  private ensureSubagentGroup(): { id: string } {
    const groups = this.engine.listTaskGroups();
    const existing = groups.find((g) => g.id === SUBAGENT_GROUP_ID);
    if (existing) return existing;
    return this.engine.createTaskGroup('Subagent', 'manual', {
      id: SUBAGENT_GROUP_ID,
      dir: 'subagent',
      hidden: true,
    });
  }

  /** 注册外部活跃 run（前端任务页 running 判定 / task.abort 可中断） */
  private registerExternalRun(sessionId: string, controller: AbortController): void {
    const server = this.services.tryResolve<ServerInstance>(ServiceNames.SERVER_INSTANCE);
    server?.registerExternalRun(sessionId, controller);
  }

  /** 注销外部活跃 run */
  private unregisterExternalRun(sessionId: string, controller: AbortController): void {
    const server = this.services.tryResolve<ServerInstance>(ServiceNames.SERVER_INSTANCE);
    server?.unregisterExternalRun(sessionId, controller);
  }
}
