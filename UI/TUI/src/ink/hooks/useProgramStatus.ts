// UI/TUI/src/ink/hooks/useProgramStatus.ts
import { useContext, useEffect, useRef } from 'react';

import { type ProgramBlockedKind, type ProgramState, programStatus } from '../termio/osc7501';
import { TerminalWriteContext } from '../useTerminalNotification';

/** 终端用于分组/过滤记录的稳定程序 id。 */
const PROGRAM_STATUS_APP = 'moss-tui';

/**
 * 阻塞会话的待处理提示。两个 store 暴露相同的
 * 结构，因此调用方将其快照映射到此窄视图。
 */
export type ProgramBlockedPrompt = {
  /** `permission` 拦截工具；`question` 等待回答；`auth` 等待登录。 */
  kind: ProgramBlockedKind;
  /** 在终端自身 UI 中显示给用户的单行描述。 */
  message: string;
};

/**
 * 该 hook 所报告的通道事实，作为单个对象传入，以便由 hook（而非调用方）
 * 决定哪个字段承载哪项事实。`TuiRuntime` 在结构上满足该类型；回归测试
 * 会把真实投影及其实时批处理路由器一起驱动到真实挂载中。
 */
type ProgramStatusChannel = {
  /** 后端在其回放行定型后仍可继续运行。 */
  status: 'starting' | 'idle' | 'running' | 'disposed';
  /** 轮次正在运行。 */
  working: boolean;
  /**
   * 最近结束的回合如何关闭，每次回合结束时从
   * `turn.end.reason` 投影。有意不取用量账本上的
   * 结果：没有测量到任何内容的回合不写账本，因此改读
   * 账本会在首次失败时报告 idle，并在成功回合之后
   * 将之前的 `completed` 报告为新的 `done`。
   */
  turnOutcome: 'completed' | 'interrupted' | 'error' | 'stopped' | undefined;
  /** 来自 channel 路由器的实时结束，包括在重放中开始的回合。 */
  liveTurnEnds: number;
  /** 即使后端保持相同 session id，重新绑定时也会变化。 */
  agentBindingGeneration: number;
  /** 用作记录标题的简短会话标签。 */
  sessionTitle: string;
  /**
   * 这些事实所描述会话的身份标识。在同一进程中切换会话不会重新挂载组件树，
   * 因此靠它告知下方的下降沿锁存器：投影结果现在属于另一个会话的过去。
   */
  sessionId: string;
};

/** 调用方在 channel 自身投影之外知道的内容。 */
type ProgramStatusInput = {
  /** 该通道，或其任何结构相等的快照。 */
  channel: ProgramStatusChannel;
  /** 待处理的询问（如有）；优先于 `working`（回合停驻于此）。 */
  blocked: ProgramBlockedPrompt | null;
  /** 退出选项，以及硬性 TTY 要求。 */
  enabled: boolean;
};

/**
 * 通过 OSC 7501（Program Status Protocol）向终端报告此 TUI 的生命周期，
 * 使终端和代理收件箱知道 MOSS 何时在工作、等待用户或已完成。
 *
 * 优先级与 UI 一致：停靠的提示为 `blocked`，运行中的轮次为
 * `working`，刚结束的轮次为 `done`/`error`，否则为 `idle`。
 * 报告在同一活动轮次内去重，因此重渲染不会刷屏终端，也不会隐藏
 * 另一个具有相同结果的轮次。
 *
 * 两处刻意省略，均来自规范并由已发布的实现（Gradle、Tuist、opentui、
 * Reasonix）确认：
 *
 * - 不做能力检测：行为良好的终端会忽略未知 OSC，因此盲目发送报告。
 * - 退出时不清除：终端在进程退出或下一个 shell 提示符时已经丢弃
 *   `working`/`blocked`，而 `done`/`error` 必须保留供用户查看。
 *   清除恰好会抹掉这一信息。
 *
 * @param input - channel 加上 channel 无法知道的询问/退出选择。
 */
export function useProgramStatus(input: ProgramStatusInput): void {
  const writeRaw = useContext(TerminalWriteContext);
  // 未变化的渲染不写入任何内容；新的实时 end 仍会得到报告。
  const lastReportRef = useRef<{ sequence: string; liveTurnEnds: number } | undefined>(undefined);
  // 自采用当前会话以来是否观察到回合在运行，
  // 标记其所属的会话。投影结果会被 PERSISTED
  // 状态：恢复的会话仍可能携带其上一回合的结果，而
  // 将其报告为新的 `done` 会声称有用户尚未看到的工作。
  // 因此终态需要实时回合的证据。该标签很重要，因为
  // 因为在一个进程中切换会话会
  // 不会重新挂载此树，且切换会重放目标会话自己的
  // 历史——从其最后一个 turn.end 重新填充结果。若锁存器留
  // 从上一个会话遗留，会将其报告为全新的 `done`。
  const latchRef = useRef<{ sessionId: string; generation: number; sawWorking: boolean }>({
    sessionId: input.channel.sessionId,
    generation: input.channel.agentBindingGeneration,
    sawWorking: false,
  });

  const { channel, blocked, enabled } = input;
  const {
    status,
    working,
    turnOutcome,
    liveTurnEnds,
    agentBindingGeneration,
    sessionTitle,
    sessionId,
  } = channel;

  useEffect(() => {
    if (!enabled || !writeRaw) return;

    // 采用不同会话会启动新的锁存；投影的
    // 该结果现在描述的是那个会话的过去，而非本会话观察到的工作。
    if (
      latchRef.current.sessionId !== sessionId ||
      latchRef.current.generation !== agentBindingGeneration
    ) {
      latchRef.current = { sessionId, generation: agentBindingGeneration, sawWorking: false };
      lastReportRef.current = undefined;
    }
    // 同步的 start/end 批次或恢复运行的轮次可能已完成
    // 在 `working=true` 渲染之前；实时结束仍与历史不同。
    if (working || liveTurnEnds > 0) latchRef.current.sawWorking = true;

    const derive = (): { state: ProgramState; kind?: ProgramBlockedKind; msg?: string } => {
      if (blocked !== null) return { state: 'blocked', kind: blocked.kind, msg: blocked.message };
      // 当前后端活动不授权历史结果。
      if (working || status === 'running') return { state: 'working' };
      if (!latchRef.current.sawWorking) return { state: 'idle' };
      switch (turnOutcome) {
        case 'error':
          return { state: 'error' };
        case 'interrupted':
        case 'stopped':
          // 用户取消或后端释放了会话：回到
          // 静止，依据规范的"用户中断时报告空闲"。
          return { state: 'idle' };
        case 'completed':
          return { state: 'done' };
        default:
          return { state: 'idle' };
      }
    };

    const { state, kind, msg } = derive();
    const sequence = programStatus({
      state,
      app: PROGRAM_STATUS_APP,
      // 每次报告都会替换其记录，因此 app/title 每次都随之携带。
      title: sessionTitle,
      ...(kind === undefined ? {} : { kind }),
      ...(msg === undefined ? {} : { msg }),
    });
    const lastReport = lastReportRef.current;
    if (
      sequence === '' ||
      (sequence === lastReport?.sequence && liveTurnEnds === lastReport?.liveTurnEnds)
    )
      return;
    lastReportRef.current = { sequence, liveTurnEnds };
    writeRaw(sequence);
  }, [
    enabled,
    status,
    working,
    turnOutcome,
    liveTurnEnds,
    agentBindingGeneration,
    blocked,
    sessionTitle,
    writeRaw,
    sessionId,
  ]);
}
