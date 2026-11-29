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
// 过程段摘要动态化：思考中 →「思考中 · 思考时长」；纯思考结束 →「已完成思考 · 思考时长」；
// 一旦聚合内含工具 → 直接显示工具操作汇总。简洁/标准挡不显示思考预览。
// 自动开合：思考流式时展开过程行（内部思考正文同步展开）；思考结束/调工具时收起。

import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { ReactNode } from 'react';
import { ChevronRight, Circle, CircleCheck, CircleX, Loader2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { usePersistentState } from '../../lib/ui-state';
import {
  hasStats,
  type CompactRound,
  type ProcessRun,
  type StepOpStats,
  type StepStatus,
  type TodoStep,
} from '../../lib/task-steps';
import { formatThinkingSeconds } from '../../lib/thinking-preview';
import type { StepDisplayLevel } from '../../store';
import type { TaskMessage } from '../../types/api';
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
  renderChild: (message: TaskMessage, mode: StepRenderMode) => ReactNode;
  className?: string;
}

/** todo 折叠行：左箭头 + 状态图标 + 加粗标题；展开后按顺序渲染 todo 内的正文与过程段 */
export function TodoFoldRow({
  todo,
  sessionId,
  level,
  foldable,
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

  return (
    <div className={cn('flex min-w-0 flex-col', className)}>
      {foldable ? (
        <button
          type="button"
          aria-expanded={open}
          title={open ? t('task.step.collapse') : t('task.step.expand')}
          onClick={toggleOpen}
          className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 py-1 text-left"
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
        <div className="flex w-full min-w-0 items-center gap-1.5 py-1">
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
        <div className="mt-0.5 ml-[7px] flex min-w-0 flex-col gap-1 border-l border-border/60 pl-3">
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
  /** 是否显示步骤级整步总时长（待办节点内部传 false，只展示思考专属时长） */
  showTotalTimer?: boolean;
  renderChild: (message: TaskMessage, mode: StepRenderMode) => ReactNode;
  className?: string;
}

/**
 * 连续过程段：工具栏式摘要行（左箭头 + 图标 + 灰色统计 + 内联计时）。
 * 思考流式时摘要为「思考中 · 思考时长」；纯思考结束为「已完成思考 · 思考时长」；
 * 含工具时直接显示工具操作汇总 + 步骤总时长（仅步骤层级行）。
 * 自动开合：思考流式时展开；思考结束/开始调工具时收起；下一次思考再展开。
 */
export function ProcessFoldRow({
  run,
  sessionId,
  level,
  foldable,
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
  // 纯思考行展示思考专属时长；含工具行展示步骤总时长（且仅步骤层级行展示）
  const showThinkingDuration = !hasToolStats && run.hasThinking;
  const label = thinkingStreaming
    ? t('task.thinkingStreaming')
    : hasToolStats
      ? summary
      : run.hasThinking
        ? t('task.thinkingDone')
        : summary;

  // 自动开合：思考流式时展开；思考结束/开始调工具（true→false）时收起。
  // ref 记上一次状态：历史已完成行挂载时保持用户持久化的展开状态。
  const prevThinkingStreamingRef = useRef(thinkingStreaming);
  useEffect(() => {
    if (thinkingStreaming) setOpen(true);
    else if (prevThinkingStreamingRef.current) setOpen(false);
    prevThinkingStreamingRef.current = thinkingStreaming;
  }, [thinkingStreaming, setOpen]);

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
        onClick={() => setOpen(!open)}
        className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 py-0.5 text-left"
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
          {thinkingStreaming || showThinkingDuration ? (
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

  return (
    <div className={cn('flex min-w-0 flex-col gap-2', className)}>
      {round.hasFold && (
        <button
          type="button"
          aria-expanded={open}
          title={open ? t('task.step.collapse') : t('task.step.expand')}
          onClick={() => setOpen(!open)}
          className="flex w-full min-w-0 cursor-pointer items-center gap-1.5 py-0.5 text-left"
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
            {thinkingStreaming || showThinkingDuration ? (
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
  );
}
