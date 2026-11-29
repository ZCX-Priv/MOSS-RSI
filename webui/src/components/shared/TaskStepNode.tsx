// webui/src/components/shared/TaskStepNode.tsx
// 对话流折叠行组件集合（上一版工具栏样式：左箭头 + 图标 + 文本，无卡片容器）：
// - TodoFoldRow：todo 折叠行。todo 执行中即可手动收起；完成/阻塞时自动折叠
//   「从该 todo 开始到结束之间的所有内容」（含正文与过程段）；
// - ProcessFoldRow：连续过程段（think / tool）摘要行；
// - RoundFoldNode：简洁挡「一轮回复」折叠节点。
//
// 折叠语义：
// - 标准：todo 完成即整段收起；过程段恒定折叠为一行摘要，点开才看逐条卡片；
// - 简洁：每轮一行摘要，只有「真正的最终正文」显示在摘要行下方；
// - 详细：todo 行静态、过程不折叠；思考行仍默认收起；
// - 原始内容：无 todo 行（todo 以原始工具卡展示），过程不折叠。
//
// 计时：仅步骤层级行（待办节点 / 一轮回复 / 无待办时的顶层过程行）显示整步墙钟总时长；
// 待办节点内部的过程行不再显示每次调用时长。所有计时紧跟标题内联展示（不再贴最右）。
// 过程段摘要动态化：思考中 →「思考中 · 思考时长 · 最新片段」；纯思考结束 →「已完成思考 · 思考时长」；
// 一旦聚合内含工具 → 直接显示工具操作汇总。流式预览仅聚合行展示，消息级思考行不展示。
// 开合策略：不再自动展开（思考开始不会拉开收起中的聚合行；后续轮次也不自动展开）。
// - 手动展开聚合行：运行中联动展开内部思考正文；运行结束后手动展开不自动展开内容；
// - 手动收起聚合行：联动收起内部思考正文；
// - 自动收起：思考结束收起思考正文；聚合运行结束收起聚合行 + 思考正文。
// 阶梯吸顶：待办栏吸附滚动区顶部；内部过程栏通过 --todo-fold-header-h 吸附在待办栏下方；
// 一轮回复栏吸附顶部。内容滚完后随内容一起滚走。

import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { CSSProperties, ReactNode } from 'react';
import { ChevronRight, Circle, CircleCheck, CircleX, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { getUiState, setUiState, usePersistentState } from '../../lib/ui-state';
import {
  hasStats,
  type CompactRound,
  type ProcessRun,
  type StepOpStats,
  type StepStatus,
  type TodoStep,
} from '../../lib/task-steps';
import { formatThinkingSeconds, thinkingPreview } from '../../lib/thinking-preview';
import {
  thinkingManualClosedStateKey,
  thinkingOpenStateKey,
} from '../../lib/thinking-ui';
import type { StepDisplayLevel } from '../../store';
import type { TaskMessage } from '../../types/api';
import { ThinkingPreview } from './ThinkingPreview';
import { TodoProgressCard } from './TodoProgressCard';

/** 子消息渲染模式：all = 完整消息；body = 仅正文；thinking = 仅思考；tools = 仅工具卡 */
export type StepRenderMode = 'all' | 'body' | 'thinking' | 'tools';

/**
 * 操作汇总文案（过程段摘要行）。
 * 顺序与参考视觉一致：创建 → 编辑 → 读取 → 搜索 → 命令 → 提问 → 子智能体 → 浏览器/电脑/…
 */
export function buildStepSummary(t: TFunction, stats: StepOpStats, hasThinking: boolean): string {
  const parts: string[] = [];
  if (stats.created > 0) parts.push(t('task.stepOps.created', { count: stats.created }));
  if (stats.edited > 0) parts.push(t('task.stepOps.edited', { count: stats.edited }));
  if (stats.read > 0) parts.push(t('task.stepOps.read', { count: stats.read }));
  if (stats.searched > 0) parts.push(t('task.stepOps.searched', { count: stats.searched }));
  if (stats.commands > 0) parts.push(t('task.stepOps.commands', { count: stats.commands }));
  if (stats.asked > 0) parts.push(t('task.stepOps.asked'));
  if (stats.subagents > 0) parts.push(t('task.stepOps.subagents', { count: stats.subagents }));
  if (stats.browser > 0) parts.push(t('task.stepOps.browser', { count: stats.browser }));
  if (stats.computer > 0) parts.push(t('task.stepOps.computer', { count: stats.computer }));
  if (stats.mcp > 0) parts.push(t('task.stepOps.mcp', { count: stats.mcp }));
  if (stats.code > 0) parts.push(t('task.stepOps.code', { count: stats.code }));
  if (stats.docs > 0) parts.push(t('task.stepOps.docs', { count: stats.docs }));
  if (stats.other > 0) parts.push(t('task.stepOps.other', { count: stats.other }));
  if (parts.length > 0) return parts.join(t('task.stepOps.separator'));
  return hasThinking ? t('task.step.thinking') : t('task.step.process');
}

/** 折叠行实时计时：running 时每秒刷新一次当前时刻 */
function useStepNow(running: boolean): number {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [running]);
  return nowMs;
}

/** 测量吸顶标题栏实际高度（阶梯置顶偏移用；换行/缩放时随 ResizeObserver 更新） */
function useElementHeight(ref: { current: HTMLElement | null }, enabled: boolean): number {
  const [height, setHeight] = useState(0);
  useLayoutEffect(() => {
    if (!enabled) {
      setHeight(0);
      return;
    }
    const el = ref.current;
    if (!el) {
      setHeight(0);
      return;
    }
    const update = (): void => setHeight(el.getBoundingClientRect().height);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref, enabled]);
  return height;
}

/** 整步墙钟耗时（毫秒）：运行中用当前时刻，结束后用冻结终止时刻；缺数据返回 null */
function stepElapsedMs(
  startedAtMs: number | undefined,
  endedAtMs: number | undefined,
  running: boolean,
  nowMs: number,
): number | null {
  if (startedAtMs === undefined) return null;
  const end = running ? nowMs : endedAtMs;
  if (end === undefined) return null;
  return Math.max(0, end - startedAtMs);
}

/** 内联耗时（`· 12s`）：紧跟标题展示，不贴行尾；无数据时不渲染 */
function InlineElapsed({ ms, className }: { ms: number | null; className?: string }) {
  const { t } = useTranslation();
  if (ms === null) return null;
  return (
    <span className={cn('flex shrink-0 items-center gap-1', className)}>
      <span className="shrink-0">·</span>
      <span className="shrink-0 tabular-nums">
        {t('task.thinkingElapsed', { sec: formatThinkingSeconds(ms) })}
      </span>
    </span>
  );
}

/** 步骤层级行的整步总时长（`· 12s`） */
function StepElapsed({
  startedAtMs,
  endedAtMs,
  running,
  nowMs,
  className,
}: {
  startedAtMs?: number;
  endedAtMs?: number;
  running: boolean;
  nowMs: number;
  className?: string;
}) {
  return (
    <InlineElapsed
      ms={stepElapsedMs(startedAtMs, endedAtMs, running, nowMs)}
      className={className}
    />
  );
}

/** 聚合内是否存在正在流式输出的思考 */
function isThinkingStreaming(messages: readonly TaskMessage[]): boolean {
  return messages.some(
    (message) => (message.thinking ?? '').trim().length > 0 && message.thinkingStreaming === true,
  );
}

/** 单条消息的思考专属时长（毫秒）：优先后端 thinkingMs，其次本地起止时刻 */
function thinkingMessageMs(message: TaskMessage, nowMs: number): number | null {
  if (message.thinkingMs != null) return Math.max(0, message.thinkingMs);
  if (!message.thinkingStartedAt) return null;
  const started = Date.parse(message.thinkingStartedAt);
  if (!Number.isFinite(started)) return null;
  if (message.thinkingStreaming) return Math.max(0, nowMs - started);
  if (message.thinkingEndedAt) {
    const ended = Date.parse(message.thinkingEndedAt);
    if (Number.isFinite(ended)) return Math.max(0, ended - started);
  }
  return null;
}

/** 聚合内所有思考片段的专属时长之和（流式片段用实时值） */
function thinkingDurationMs(messages: readonly TaskMessage[], nowMs: number): number | null {
  let total: number | null = null;
  for (const message of messages) {
    if (!(message.thinking ?? '').trim()) continue;
    const ms = thinkingMessageMs(message, nowMs);
    if (ms !== null) total = (total ?? 0) + ms;
  }
  return total;
}

/** 聚合内最后一条流式思考消息的尾部预览 */
function latestStreamingThinkingPreview(messages: readonly TaskMessage[]): string {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const message = messages[i];
    if ((message.thinking ?? '').trim() && message.thinkingStreaming) {
      return thinkingPreview(message.thinking);
    }
  }
  return '';
}

/** 收起聚合内的思考正文（不修改手动收起标记） */
function collapseInnerThinking(
  sessionId: string,
  level: StepDisplayLevel,
  messages: readonly TaskMessage[],
): void {
  for (const message of messages) {
    setUiState(thinkingOpenStateKey(sessionId, message.id, level), false);
  }
}

/**
 * 聚合行手动展开时联动展开思考正文：
 * - 仅当该聚合仍在运行中才展开；运行结束后手动展开不自动展开内容；
 * - 跳过用户手动收起过的行（会话内保留用户意图）。
 */
function expandInnerThinking(
  sessionId: string,
  level: StepDisplayLevel,
  messages: readonly TaskMessage[],
  running: boolean,
): void {
  if (!running) return;
  for (const message of messages) {
    if (getUiState(thinkingManualClosedStateKey(sessionId, message.id, level), false)) continue;
    setUiState(thinkingOpenStateKey(sessionId, message.id, level), true);
  }
}

function StatusIcon({ status }: { status: StepStatus }) {
  const { t } = useTranslation();
  switch (status) {
    case 'completed':
      return (
        <CircleCheck
          className="size-3.5 shrink-0 text-success"
          aria-label={t('task.step.statusCompleted')}
        />
      );
    case 'blocked':
      return (
        <CircleX className="size-3.5 shrink-0 text-danger" aria-label={t('task.step.statusBlocked')} />
      );
    case 'pending':
      return (
        <Circle
          className="size-3.5 shrink-0 text-muted-foreground"
          aria-label={t('task.step.statusPending')}
        />
      );
    default:
      return (
        <Loader2
          className="size-3.5 shrink-0 animate-spin text-primary-strong"
          aria-label={t('task.step.statusRunning')}
        />
      );
  }
}

export interface TodoFoldRowProps {
  todo: TodoStep;
  sessionId: string;
  level: StepDisplayLevel;
  /** false = 详细挡：静态行、始终展开、内容不折叠 */
  foldable: boolean;
  /** 是否为视口顶部当前活动条目：仅活动条目吸顶（虚拟列表多条 sticky 会叠字） */
  sticky?: boolean;
  renderChild: (message: TaskMessage, mode: StepRenderMode) => ReactNode;
  className?: string;
}

/** todo 折叠行：左箭头 + 状态图标 + 加粗标题；展开后按顺序渲染 todo 内的正文与过程段 */
export function TodoFoldRow({
  todo,
  sessionId,
  level,
  foldable,
  sticky = true,
  renderChild,
  className,
}: TodoFoldRowProps) {
  const { t } = useTranslation();
  const terminal = todo.status === 'completed' || todo.status === 'blocked';
  const [open, setOpen] = usePersistentState(
    `${sessionId}:${todo.key}:${level}`,
    todo.status === 'in_progress',
  );
  // 用户手动操作过本行 → 完成/阻塞时不再自动收起（尊重用户展开意图）。
  // 该标记也要持久化：快速滚动会让折叠行卸载重挂，ref 会丢失。
  const [manualTouched, setManualTouched] = usePersistentState(
    `${sessionId}:${todo.key}:${level}:touched`,
    false,
  );
  const toggleOpen = (): void => {
    setManualTouched(true);
    setOpen(!open);
  };
  // todo 完成/阻塞瞬间自动收起一次（折叠其间的全部内容）；用户手动展开的行保持展开
  const prevTerminalRef = useRef(terminal);
  useEffect(() => {
    if (terminal && !prevTerminalRef.current && !manualTouched) setOpen(false);
    prevTerminalRef.current = terminal;
  }, [terminal, setOpen, manualTouched]);

  const expanded = foldable ? open : true;
  // 不用 flex-1：计时紧跟标题（`标题 · 12s`），不再被推到最右
  const titleClassName = cn(
    'min-w-0 break-words text-xs font-semibold',
    terminal ? 'text-foreground/70' : 'text-foreground',
    todo.status === 'blocked' && 'line-through',
  );
  // 墙钟计时：进行中实时递增，完成后冻结
  const running = todo.status === 'in_progress';
  const nowMs = useStepNow(running);
  // 吸顶标题栏高度：作为内部过程栏的阶梯置顶偏移
  const headerRef = useRef<HTMLButtonElement | null>(null);
  const headerHeight = useElementHeight(headerRef, foldable && sticky);

  return (
    <div
      className={cn('flex min-w-0 flex-col', className)}
      style={
        sticky && headerHeight > 0
          ? ({ '--todo-fold-header-h': `${headerHeight}px` } as CSSProperties)
          : undefined
      }
    >
      {foldable ? (
        <button
          ref={headerRef}
          type="button"
          aria-expanded={open}
          title={open ? t('task.step.collapse') : t('task.step.expand')}
          onClick={toggleOpen}
          className={cn(
            'flex w-full min-w-0 cursor-pointer items-center gap-1.5 bg-background pt-1 pb-1.5 text-left',
            // 待办栏层级高于内部过程栏：即使过程栏高度测量滞后，也不会盖住待办标题
            sticky && 'sticky top-0 z-20',
          )}
        >
          <ChevronRight
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform',
              open && 'rotate-90',
            )}
          />
          <StatusIcon status={todo.status} />
          <span className={titleClassName}>{todo.title}</span>
          <StepElapsed
            startedAtMs={todo.startedAtMs}
            endedAtMs={todo.endedAtMs}
            running={running}
            nowMs={nowMs}
            className="text-[11px] text-muted-foreground/80"
          />
        </button>
      ) : (
        <div
          className={cn(
            'flex w-full min-w-0 items-center gap-1.5 bg-background py-1',
            sticky && 'sticky top-0 z-20',
          )}
        >
          <StatusIcon status={todo.status} />
          <span className={titleClassName}>{todo.title}</span>
          <StepElapsed
            startedAtMs={todo.startedAtMs}
            endedAtMs={todo.endedAtMs}
            running={running}
            nowMs={nowMs}
            className="text-[11px] text-muted-foreground/80"
          />
        </div>
      )}

      {expanded && todo.blocks.length > 0 && (
        <div className="ml-[7px] flex min-w-0 flex-col gap-1 border-l border-border/60 pl-3">
          {todo.blocks.map((block) => {
            if (block.kind === 'body') {
              return (
                <div key={block.key} className="min-w-0">
                  {renderChild(block.message, 'body')}
                </div>
              );
            }
            if (block.kind === 'todoCard') {
              return (
                <div key={block.key} className="min-w-0">
                  <TodoProgressCard todos={block.todos} variant="inline" />
                </div>
              );
            }
            return (
              <ProcessFoldRow
                key={block.key}
                run={block.run}
                sessionId={sessionId}
                level={level}
                foldable={foldable}
                sticky={sticky}
                // 待办节点内部不显示整步总计时（总时长由外层待办节点承担）
                showTotalTimer={false}
                renderChild={renderChild}
              />
            );
          })}
        </div>
      )}
    </div>
  );
}

export interface ProcessFoldRowProps {
  run: ProcessRun;
  sessionId: string;
  level: StepDisplayLevel;
  /** false = 详细 / 原始内容：不折叠，直接逐条渲染 */
  foldable: boolean;
  /** 是否为视口顶部当前活动条目：仅活动条目吸顶（虚拟列表多条 sticky 会叠字） */
  sticky?: boolean;
  /** 是否显示步骤级整步总时长（待办节点内部传 false，只展示思考专属时长） */
  showTotalTimer?: boolean;
  renderChild: (message: TaskMessage, mode: StepRenderMode) => ReactNode;
  className?: string;
}

/**
 * 连续过程段：工具栏式摘要行（左箭头 + 图标 + 灰色统计 + 内联计时）。
 * 思考流式时摘要为「思考中 · 思考时长 · 最新片段」；纯思考结束为「已完成思考 · 思考时长」；
 * 含工具时直接显示工具操作汇总 + 步骤总时长（仅步骤层级行）。
 * 不自动展开：思考开始不会拉开收起中的聚合行；手动开合联动内部思考正文。
 * 自动收起：思考结束收起思考正文；聚合运行结束收起聚合行与思考正文。
 */
export function ProcessFoldRow({
  run,
  sessionId,
  level,
  foldable,
  sticky = true,
  showTotalTimer = true,
  renderChild,
  className,
}: ProcessFoldRowProps) {
  const { t } = useTranslation();
  const [open, setOpen] = usePersistentState(`${sessionId}:${run.key}:${level}`, false);
  const summary = buildStepSummary(t, run.stats, run.hasThinking);
  const hasToolStats = hasStats(run.stats);
  const thinkingMessages = run.parts
    .filter((part) => part.part === 'thinking')
    .map((part) => part.message);
  const thinkingStreaming = isThinkingStreaming(thinkingMessages);
  const nowMs = useStepNow(run.running || thinkingStreaming);
  const thinkMs = thinkingDurationMs(thinkingMessages, nowMs);
  const thinkingPreviewText = thinkingStreaming
    ? latestStreamingThinkingPreview(thinkingMessages)
    : '';
  // 纯思考行展示思考专属时长；含工具行展示步骤总时长（且仅步骤层级行展示）
  const showThinkingDuration = !hasToolStats && run.hasThinking;
  const label = thinkingStreaming
    ? t('task.thinkingStreaming')
    : hasToolStats
      ? summary
      : run.hasThinking
        ? t('task.thinkingDone')
        : summary;

  // 思考结束（开始调工具/正文）：收起已完成的思考正文（聚合行保持）
  const prevThinkingStreamingRef = useRef(thinkingStreaming);
  useEffect(() => {
    if (prevThinkingStreamingRef.current && !thinkingStreaming) {
      collapseInnerThinking(sessionId, level, thinkingMessages);
    }
    prevThinkingStreamingRef.current = thinkingStreaming;
  }, [thinkingStreaming, sessionId, level, thinkingMessages]);

  // 聚合运行结束：自动收起聚合行 + 内部思考正文（ref 避免历史已完成行挂载时误收）
  const prevRunningRef = useRef(run.running);
  useEffect(() => {
    if (prevRunningRef.current && !run.running) {
      setOpen(false);
      collapseInnerThinking(sessionId, level, thinkingMessages);
    }
    prevRunningRef.current = run.running;
  }, [run.running, setOpen, sessionId, level, thinkingMessages]);

  const handleToggle = (): void => {
    const next = !open;
    setOpen(next);
    if (next) expandInnerThinking(sessionId, level, thinkingMessages, run.running);
    else collapseInnerThinking(sessionId, level, thinkingMessages);
  };

  // 逐条渲染片段：只在需要显示时构造 React 元素（收起态不为隐藏内容做无效工作）
  const renderParts = (): ReactNode =>
    run.parts.map((part) => (
      <div key={`${part.message.id}:${part.part}`} className="min-w-0">
        {renderChild(part.message, part.part)}
      </div>
    ));

  if (!foldable) {
    return <div className={cn('flex min-w-0 flex-col gap-1', className)}>{renderParts()}</div>;
  }

  return (
    <div className={cn('min-w-0', className)}>
      <button
        type="button"
        aria-expanded={open}
        title={open ? t('task.step.collapse') : t('task.step.expand')}
        onClick={handleToggle}
        style={sticky ? { top: 'var(--todo-fold-header-h, 0px)' } : undefined}
        className={cn(
          'flex w-full min-w-0 cursor-pointer items-center gap-1.5 bg-background py-0.5 text-left',
          sticky && 'sticky z-10',
        )}
      >
        <ChevronRight
          className={cn(
            'size-3.5 shrink-0 text-muted-foreground transition-transform',
            open && 'rotate-90',
          )}
        />
        {run.running ? (
          <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
        ) : (
          <CircleCheck className="size-3.5 shrink-0 text-muted-foreground/70" />
        )}
        <span className="flex min-w-0 flex-1 items-center gap-1 text-xs text-muted-foreground">
          <span className="min-w-0 shrink truncate" title={label}>
            {label}
          </span>
          {thinkingStreaming ? (
            <>
              <InlineElapsed ms={thinkMs} />
              {/* 流式思考预览仅聚合行展示；结束后预览消失 */}
              <ThinkingPreview text={thinkingPreviewText} className="text-xs" />
            </>
          ) : showThinkingDuration ? (
            <InlineElapsed ms={thinkMs} />
          ) : showTotalTimer ? (
            <StepElapsed
              startedAtMs={run.startedAtMs}
              endedAtMs={run.endedAtMs}
              running={run.running}
              nowMs={nowMs}
            />
          ) : null}
        </span>
      </button>
      {open && <div className="ml-5 flex flex-col gap-1">{renderParts()}</div>}
    </div>
  );
}

export interface RoundFoldNodeProps {
  round: CompactRound;
  sessionId: string;
  level: StepDisplayLevel;
  /** 是否为视口顶部当前活动条目：仅活动条目吸顶（虚拟列表多条 sticky 会叠字） */
  sticky?: boolean;
  renderChild: (message: TaskMessage, mode: StepRenderMode) => ReactNode;
  className?: string;
}

/**
 * 简洁挡：一轮回复折叠为一行工具栏式摘要；
 * - 该轮最后一条消息有正文且无工具 → 收起时仅显示这一条正文；
 * - 否则只显示摘要行（如 think+tool+content+tool+think）；
 * - 点摘要行按时间顺序展开整轮（思考 + 正文 + 工具卡）。
 */
export function RoundFoldNode({
  round,
  sessionId,
  level,
  sticky = true,
  renderChild,
  className,
}: RoundFoldNodeProps) {
  const { t } = useTranslation();
  const [open, setOpen] = usePersistentState(`${sessionId}:${round.key}:${level}`, false);
  const summary = buildStepSummary(t, round.stats, round.hasThinking);
  const hasToolStats = hasStats(round.stats);
  const thinkingStreaming = isThinkingStreaming(round.messages);
  const nowMs = useStepNow(round.running || thinkingStreaming);
  const thinkMs = thinkingDurationMs(round.messages, nowMs);
  const thinkingPreviewText = thinkingStreaming
    ? latestStreamingThinkingPreview(round.messages)
    : '';
  // 纯思考行展示思考专属时长；含工具行展示本轮总时长
  const showThinkingDuration = !hasToolStats && round.hasThinking;
  const label = thinkingStreaming
    ? t('task.thinkingStreaming')
    : hasToolStats
      ? summary
      : round.hasThinking
        ? t('task.thinkingDone')
        : summary;
  const finalBody = round.finalBodyId
    ? round.messages.find((message) => message.id === round.finalBodyId)
    : undefined;
  // 一轮回复不参与自动开合：仅手动开合 + 联动内部思考正文
  const handleToggle = (): void => {
    const next = !open;
    setOpen(next);
    if (next) expandInnerThinking(sessionId, level, round.messages, round.running);
    else collapseInnerThinking(sessionId, level, round.messages);
  };

  return (
    <div className={cn('flex min-w-0 flex-col', className)}>
      {round.hasFold && (
        <button
          type="button"
          aria-expanded={open}
          title={open ? t('task.step.collapse') : t('task.step.expand')}
          onClick={handleToggle}
          className={cn(
            'flex w-full min-w-0 cursor-pointer items-center gap-1.5 bg-background pt-0.5 pb-2 text-left',
            sticky && 'sticky top-0 z-10',
          )}
        >
          <ChevronRight
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform',
              open && 'rotate-90',
            )}
          />
          {round.running ? (
            <Loader2 className="size-3.5 shrink-0 animate-spin text-muted-foreground" />
          ) : (
            <CircleCheck className="size-3.5 shrink-0 text-muted-foreground/70" />
          )}
          <span className="flex min-w-0 flex-1 items-center gap-1 text-xs text-muted-foreground">
            <span className="min-w-0 shrink truncate" title={label}>
              {label}
            </span>
            {thinkingStreaming ? (
              <>
                <InlineElapsed ms={thinkMs} />
                {/* 流式思考预览仅聚合行展示；结束后预览消失 */}
                <ThinkingPreview text={thinkingPreviewText} className="text-xs" />
              </>
            ) : showThinkingDuration ? (
              <InlineElapsed ms={thinkMs} />
            ) : (
              <StepElapsed
                startedAtMs={round.startedAtMs}
                endedAtMs={round.endedAtMs}
                running={round.running}
                nowMs={nowMs}
              />
            )}
          </span>
        </button>
      )}
      <div className="flex min-w-0 flex-col gap-2">
        {open
          ? round.blocks.map((block) =>
              block.kind === 'message' ? (
                <div key={block.key} className="min-w-0">
                  {renderChild(block.message, 'all')}
                </div>
              ) : (
                <div key={block.key} className="min-w-0">
                  <TodoProgressCard todos={block.todos} variant="inline" />
                </div>
              ),
            )
          : finalBody && (
              <div className="min-w-0">{renderChild(finalBody, 'body')}</div>
            )}
      </div>
    </div>
  );
}
