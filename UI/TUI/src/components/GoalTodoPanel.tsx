// UI/TUI/src/components/GoalTodoPanel.tsx
import React from 'react';

import type { TuiRuntime as Channel } from '../view/contracts/ui-policy';
import { formatGoalBudget, formatGoalBudgetCompact } from '../channel/goal-command';
import { t } from '../i18n';
import type { DOMElement } from '../ink/dom';
import type { WheelEvent } from '../ink/events/wheel-event';
import { stringWidth } from '../ink/string-width';
import { wrapText, wrapTextLines } from '../ink/wrap-text';
import { primaryComboString } from '../lib/keymap';
import type { ChannelGoal, TodoPanelItem } from '../view/runtime';
import { Box, Text, useAnimationFrame } from '../ui';
import { useTooltip } from './Tooltip';

/** 溢出线之前显示的最大 todo 行数。 */
const MAX_TODOS = 8;

const PHASE_LABEL: Record<ChannelGoal['phase'], string> = {
  active: '* active',
  paused: '|| paused',
  blocked: '! blocked',
  complete: '+ complete',
};

/** 状态页脚 chip 的紧凑阶段标记。 */
const PHASE_GLYPH: Record<ChannelGoal['phase'], string> = {
  active: '*',
  paused: '||',
  blocked: '!',
  complete: '+',
};

function phaseColor(phase: ChannelGoal['phase']): 'success' | 'warning' | 'error' | undefined {
  if (phase === 'active') return 'success';
  if (phase === 'paused') return 'warning';
  if (phase === 'blocked') return 'error';
  return undefined;
}

/** 不足一分钟显示 `47s`，之后显示 `3m12s`——与子 agent 卡片一致。 */
function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m${seconds % 60}s`;
}

/**
 * 状态页脚中的紧凑目标标签：阶段字形 + 轮次（后端按 token 预算的目标
 * 则显示 已用 token / 预算），按阶段着色。`minimal` 会按极简模式的无 emoji
 * 约定将字形换成文本形式。
 */
export function GoalStatusChip({
  goal,
  minimal = false,
}: {
  goal: ChannelGoal;
  minimal?: boolean;
}): React.ReactNode {
  const progress =
    goal.budget === undefined
      ? `${goal.roundsStarted}/${goal.maxGoalRounds}`
      : formatGoalBudgetCompact(goal.budget);
  return (
    <Text color={phaseColor(goal.phase)} dimColor={goal.phase === 'complete'}>
      {minimal ? `goal ${progress}` : `${PHASE_GLYPH[goal.phase]} ${progress}`}
    </Text>
  );
}

function PhaseBadge({
  phase,
  roundsStarted,
  maxGoalRounds,
  budget,
  elapsed,
}: {
  phase: ChannelGoal['phase'];
  roundsStarted: number;
  maxGoalRounds: number;
  /** 后端报告的 token/时间预算：显示时替代轮次
   *  （其自身已用时间替代面板的挂钟时间）。 */
  budget?: ChannelGoal['budget'];
  /** 目标的挂钟时长，来自面板自己的计时器。 */
  elapsed?: string;
}): React.ReactNode {
  const color = phaseColor(phase);
  if (budget !== undefined) {
    return (
      <Text color={color} dimColor={phase === 'complete'} wrap="truncate">
        {PHASE_LABEL[phase]} | {formatGoalBudget(budget)}
      </Text>
    );
  }
  return (
    <Text color={color} dimColor={phase === 'complete'} wrap="truncate">
      {PHASE_LABEL[phase]} | {roundsStarted}/{maxGoalRounds}
      {elapsed !== undefined ? ` | ${elapsed}` : ''}
    </Text>
  );
}

function TodoGlyph({ status }: { status: TodoPanelItem['status'] }): React.ReactNode {
  switch (status) {
    case 'in_progress':
      return <Text color="suggestion">* </Text>;
    case 'completed':
      return <Text dimColor>+ </Text>;
    default:
      return <Text dimColor>o </Text>;
  }
}

/**
 * 思维导图风格的分支前缀：除最后一行外每行用 `├─`，
 * 最后一行以 `└─` 收尾。整个面板读起来像一棵树——goal 是
 * 根，每个 todo 都挂在它下面。
 */
function BranchPrefix({ last }: { last: boolean }): React.ReactNode {
  return <Text dimColor>{last ? '└─ ' : '├─ '}</Text>;
}

/** 目标首行前缀；display width 运行时算（emoji 宽度随终端数据源变化）。 */
const GOAL_GLYPH = '** ';
/** blocked 原因行前缀（与 §16 的树形装饰同宽）。 */
const BLOCKED_BAR = '│ ';

/**
 * 面板内容宽：面板宽减去左右 padding 各 1。所有折行/截断都以显示单元
 * 宽（stringWidth）为准，不用 JS 字符串长度。
 */
function goalPanelContentWidth(width: number): number {
  return Math.max(4, width - 2);
}

/** 目标折行宽：去掉首行 glyph 前缀，再留 1 格余量防 ink 二次折行。 */
function goalObjectiveWidth(contentWidth: number): number {
  return Math.max(4, contentWidth - stringWidth(GOAL_GLYPH) - 1);
}

/** blocked 原因折行宽：去掉竖线前缀，同样留 1 格余量。 */
function goalBlockedWidth(contentWidth: number): number {
  return Math.max(4, contentWidth - stringWidth(BLOCKED_BAR) - 1);
}

/** todo 折行：单条最多 2 行，超出部分拼回一行截断加省略号（现状语义）。 */
function wrapTodoLines(content: string, width: number): string[] {
  const wrapped = wrapTextLines(content, width).map((line) => line.text);
  if (wrapped.length <= 2) return wrapped;
  return [wrapped[0]!, wrapText(wrapped.slice(1).join(''), width, 'truncate')!];
}

/**
 * panel 形态的逐行模型：拍平成「每行恰好一个终端行」，渲染时只切可视
 * 窗口（D-5：不用 ScrollBox——内容平移会让折叠头的点击命中错位）。
 * 纯函数、无 React：回归直接断言同一份行模型，避免「渲染一套、断言另一套」。
 */
type GoalPanelRow =
  | {
      readonly kind: 'objective';
      readonly text: string;
      readonly first: boolean;
      readonly softWrapContinuation?: number;
    }
  | { readonly kind: 'status' }
  /** blocked 前的空行（与 default 形态的 marginTop 对应）。 */
  | { readonly kind: 'gap' }
  | { readonly kind: 'blocked'; readonly text: string; readonly softWrapContinuation?: number }
  /** ✓ done/total 折叠头（折叠时同一行带预览）。 */
  | { readonly kind: 'header' }
  | {
      readonly kind: 'todo';
      readonly text: string;
      readonly status: TodoPanelItem['status'];
      readonly first: boolean;
      readonly last: boolean;
    };

/**
 * panel 形态的行模型：目标/状态/blocked/折叠头/todo 全部拍平成逐行数据。
 * 面板可滚动，因此 todo 不再按高度截断（没有 `…N more`）——所有条目都
 * 进入模型，渲染时只挂载视口内的行。折叠时只保留固定行。
 */
function buildGoalPanelRows(input: {
  goal: ChannelGoal | undefined;
  todos: readonly TodoPanelItem[];
  showTodoSection: boolean;
  collapsed: boolean;
  contentWidth: number;
  todoWidth: number;
}): GoalPanelRow[] {
  const { goal, todos, showTodoSection, collapsed, contentWidth, todoWidth } = input;
  const rows: GoalPanelRow[] = [];
  if (goal !== undefined) {
    const objectiveWidth = goalObjectiveWidth(contentWidth);
    const objectiveLines = wrapTextLines(goal.objective, objectiveWidth);
    objectiveLines.forEach((line, index) => {
      rows.push({
        kind: 'objective',
        text: line.text,
        first: index === 0,
        // 带符号的内容结束列是渲染器的复制契约：
        // 负值会恢复在恰好填满时省略的分隔符。
        softWrapContinuation: line.continuation
          ? (line.gap ? -1 : 1) *
            (stringWidth(GOAL_GLYPH) + stringWidth(objectiveLines[index - 1]!.text))
          : undefined,
      });
    });
    rows.push({ kind: 'status' });
    if (goal.phase === 'blocked' && goal.blockedReason !== undefined) {
      rows.push({ kind: 'gap' });
      const blockedLines = wrapTextLines(
        goal.blockedReason.message,
        goalBlockedWidth(contentWidth),
      );
      blockedLines.forEach((line, index) => {
        rows.push({
          kind: 'blocked',
          text: line.text,
          softWrapContinuation: line.continuation
            ? (line.gap ? -1 : 1) *
              (stringWidth(BLOCKED_BAR) + stringWidth(blockedLines[index - 1]!.text))
            : undefined,
        });
      });
    }
  }
  if (showTodoSection) rows.push({ kind: 'header' });
  if (!showTodoSection || collapsed) return rows;

  // 全部 todo 进入模型（D-9 修订：可滚动后不再用 `…N more` 隐藏条目）。
  // 视口只挂载 slice 出来的行，列表再长也不会撑破盒高。
  todos.forEach((todo, index) => {
    const last = index === todos.length - 1;
    wrapTodoLines(todo.content, todoWidth).forEach((text, lineIndex) => {
      rows.push({
        kind: 'todo',
        text,
        status: todo.status,
        first: lineIndex === 0,
        last,
      });
    });
  });
  return rows;
}

/** panel 视口行数：height 含顶部 padding（height>1 时占 1 行；缺省不窗口化）。 */
function goalPanelViewportRows(height: number | undefined): number {
  return height === undefined
    ? Number.POSITIVE_INFINITY
    : Math.max(1, height - (height > 1 ? 1 : 0));
}

/** panel 形态的滚动句柄：adapter 只把键交进来，不复制折行/窗口。 */
export interface GoalTodoPanelScrollHandle {
  scrollBy(delta: number): void;
}

/**
 * 提示输入框上方的实时目标 + 待办面板。数据来自 channel：
 * `channel.goal` 由 `goal/change` 上下文事件折叠而来，
 * `channel.todos` 来自 `todo/write` 全量列表快照，因此每次模型
 * 更新都会实时重渲染此面板（无轮询）。两个槽位都为空时
 * 不渲染任何内容。
 *
 * 待办区域有两种折叠方式：agent 进入空闲后已完成行自动折叠
 * （标题行的 `✓ done/total` 计数保留汇总），
 * 而 `collapsed` 可随时把整个区域折叠为那一行标题——
 * 包括回合进行中，此时该行仍预览进行中的任务。
 * `onToggle` 是标题行的点击交互；Chat 中的 ctrl/cmd+q 热键
 * 驱动同一状态。
 *
 * 目标耗时是面板自己的挂钟（在目标 id 首次出现时开始计时，
 * 完成时冻结）——刻意不从会话事件时间戳推导。
 */
export function GoalTodoPanel({
  channel,
  collapsed = false,
  onToggle,
  idleDismissal = false,
  variant = 'default',
  visible = true,
  wrapWidth,
  width,
  height,
  scrollRef,
}: {
  channel: Channel;
  /** 将整个 todo 分区折叠到其摘要标题行。 */
  collapsed?: boolean;
  /** 切换折叠（点击 header 行；共享热键状态）。 */
  onToggle?: () => void;
  /** 宿主使用空闲开关来关闭此页脚，而不是折叠它。 */
  idleDismissal?: boolean;
  /** 'panel' = 侧栏 Todo Panel 形态：更紧凑（去外层 padding 与折叠
   *  提示行），计时走共享动画时钟（visible=false 时零订阅）。 */
  variant?: 'default' | 'panel';
  /** 侧栏 visible 契约：非 active Panel 时 false——暂停本地计时，
   *  store（channel.goal/todos）照常更新，重新打开直接读最新值。 */
  visible?: boolean;
  /** panel variant：todo 行按此宽度折行——单条最多 2 行，超出部分截断
   *  加省略号；全部条目都进入行模型，靠滚动查看。缺省（default 形态）
   *  不折行，保持单行 truncate 的 chat 页现状。 */
  wrapWidth?: number;
  /** panel variant：面板宽（含左右 padding）。缺省时按 wrapWidth 反推。 */
  width?: number;
  /** panel variant：面板高（含顶部 padding）。缺省时不窗口化（直接挂载）。 */
  height?: number;
  /** panel variant：滚动句柄（adapter 的 ↑/↓ 与滚轮走这里）。 */
  scrollRef?: React.Ref<GoalTodoPanelScrollHandle>;
}): React.ReactNode {
  const goal = channel.goal;
  const objectiveRef = React.useRef<DOMElement | null>(null);
  const goalTooltip = useTooltip(() => {
    // panel 形态目标完整可见、滚动就是全文入口——不挂 hover 全文（D-7）；
    // default 形态（chat 页底部 chrome）的 tooltip 原样保留。
    if (variant === 'panel') return '';
    const width = objectiveRef.current?.yogaNode?.getComputedWidth() ?? 0;
    if (goal === undefined || width <= 0) return '';
    return stringWidth(goal.objective) > width || goal.objective.includes('\n')
      ? goal.objective
      : '';
  });
  const allTodos = channel.todos ?? [];
  const doneCount = allTodos.filter((todo) => todo.status === 'completed').length;
  // 已完成行在回合运行期间是有用的进度，但会变成
  // agent 空闲后产生陈旧的页脚噪音。保持未完成工作可见；
  // 无论哪种情况，标题计数都携带完成摘要。
  // panel 形态不自动隐藏完成行：侧栏折叠头常驻显示 ✓ done/total，用户
  // 「点开」是显式展开动作——idle 时把完成行过滤光就是「明明有 9 个、
  // 点开一条都没有」（完成行以 dim 呈现，进度语义不丢）。default 形态
  // （chat 页底部 chrome）保留原 auto-fold。
  const todos =
    variant === 'panel'
      ? allTodos
      : channel.working
        ? allTodos
        : allTodos.filter((todo) => todo.status !== 'completed');

  // 本地目标计时器：记住此 goal id 首次渲染的时间。在
  // 渲染（幂等的惰性 ref 初始化），因此带有实时 goal 的全新挂载
  // 立即开始计数。
  const startRef = React.useRef<{ id: string; at: number } | undefined>(undefined);
  if (goal !== undefined && startRef.current?.id !== goal.id) {
    startRef.current = { id: goal.id, at: Date.now() };
  }
  const [now, setNow] = React.useState(() => Date.now());
  // 可点击 todo 折叠头的悬停色调（鼠标可操作提示）。
  const [headerHovered, setHeaderHovered] = React.useState(false);
  const goalOpen = goal !== undefined && goal.phase !== 'complete';
  // Panel 形态：计时挂在共享动画时钟上（ClockProvider 单一定时源，
  // 终端失焦自动降频），visible=false 时传 null——零订阅。时钟只负责
  // 驱动重渲染；读数仍按墙钟（Date.now()）算，隐藏期间计时冻结的只是
  // 显示，重新打开立刻显示真实经过时间（mountPolicy=enabled 下面板
  // 保持挂载，startRef 不会重置）。
  const [clockRef] = useAnimationFrame(variant === 'panel' && goalOpen && visible ? 1000 : null);
  React.useEffect(() => {
    // default 形态保留原来的本地 1s 计时（底部 chrome 的既有行为）。
    if (variant === 'panel') return;
    // 仅在 goal 打开时计时；完成的 goal 冻结最后的
    // 经过时间读数，而不是越过终点线后继续计数。
    if (goal === undefined || goal.phase === 'complete') return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [goal, variant]);
  const elapsed =
    goal !== undefined && startRef.current !== undefined
      ? formatDuration((variant === 'panel' ? Date.now() : now) - startRef.current.at)
      : undefined;

  // 全部完成且无 goal 的空闲快照：没有可叙述的内容——
  // 整个面板折叠收起（历史行为）。
  const anyUnfinished = allTodos.some((todo) => todo.status !== 'completed');
  const showTodoSection =
    allTodos.length > 0 &&
    (channel.working || anyUnfinished || goal !== undefined || variant === 'panel');

  // ── panel 几何 / 滚动（default 形态不读这些值） ─────────────────────────
  // 宽度、折行与视口全部按显示单元计；直接挂载（缺省 width/height）时退化
  // 为不窗口化，行为与旧面板一致，夹具可以直接断言行模型。
  const [scrollTop, setScrollTop] = React.useState(0);
  const panelWidth = width ?? (wrapWidth !== undefined ? wrapWidth + 8 : 80);
  const contentWidth = goalPanelContentWidth(panelWidth);
  const todoWidth =
    wrapWidth !== undefined && wrapWidth > 4 ? wrapWidth : Math.max(10, panelWidth - 8);
  const viewportRows = goalPanelViewportRows(height);
  const panelRows =
    variant === 'panel'
      ? buildGoalPanelRows({ goal, todos, showTodoSection, collapsed, contentWidth, todoWidth })
      : undefined;
  const maxScroll = panelRows === undefined ? 0 : Math.max(0, panelRows.length - viewportRows);
  // 渲染永远用 clamp 后的 top：state 短暂超过 maxScroll 也不会画出空白。
  const top = Math.min(scrollTop, maxScroll);
  const scrollBy = React.useCallback(
    (delta: number) => {
      // 折叠头可能被滚出视口，onMouseLeave 不再触发——这里主动清 hover 底色。
      setHeaderHovered(false);
      setScrollTop((current) => Math.max(0, Math.min(maxScroll, current + delta)));
    },
    [maxScroll],
  );
  React.useImperativeHandle(scrollRef, () => ({ scrollBy }), [scrollBy]);
  // 切换会话或 goal 复位；同 id 的 revision 更新保留滚动位置。
  React.useEffect(() => {
    setScrollTop(0);
    setHeaderHovered(false);
  }, [channel.sessionId, goal?.id]);
  // 内容变短 / 折叠 / resize：只收敛 offset，不强制归零。
  React.useEffect(() => {
    setScrollTop((current) => Math.min(current, maxScroll));
  }, [maxScroll]);

  if (goal === undefined && !showTodoSection) return null;

  // 折叠预览：有运行中的任务时显示它，否则显示下一个未完成行。
  const preview =
    allTodos.find((todo) => todo.status === 'in_progress') ??
    allTodos.find((todo) => todo.status !== 'completed');
  // 折叠头两种形态共用同一份结构/行为（点击、hover、▸/▾、✓ done/total、
  // 折叠预览），避免面板形态与 chat 页形态漂移。
  const foldHeader = (key?: React.Key): React.ReactNode => (
    <Box
      key={key}
      flexDirection="row"
      height={1}
      onClick={onToggle}
      onMouseEnter={() => setHeaderHovered(true)}
      onMouseLeave={() => setHeaderHovered(false)}
      backgroundColor={headerHovered ? 'userMessageBackgroundHover' : undefined}
    >
      <Text dimColor>{collapsed ? '>' : 'v'} </Text>
      <Text dimColor>
        + {doneCount}/{allTodos.length}
      </Text>
      {collapsed && preview !== undefined && (
        <Box flexGrow={1} flexShrink={1} marginLeft={1}>
          {preview.status === 'in_progress' ? (
            <Text wrap="truncate">
              <Text color="suggestion">* </Text>
              {preview.content}
            </Text>
          ) : (
            <Text wrap="truncate" dimColor>
              o {preview.content}
            </Text>
          )}
        </Box>
      )}
    </Box>
  );

  if (variant === 'panel' && panelRows !== undefined) {
    const objectiveIndent = ' '.repeat(stringWidth(GOAL_GLYPH));
    return (
      <Box
        ref={clockRef}
        flexDirection="column"
        width={width}
        height={height}
        paddingLeft={1}
        paddingRight={1}
        paddingTop={height !== undefined && height > 1 ? 1 : 0}
        overflow="hidden"
        onWheel={(event: WheelEvent) => {
          if (event.deltaY !== 0) scrollBy(event.deltaY > 0 ? 1 : -1);
        }}
      >
        {panelRows.slice(top, top + viewportRows).map((row, index) => {
          switch (row.kind) {
            case 'objective':
              // 折行是渲染前预算好的（wrapTextLines），每行显式 height={1}；
              // 续行用等宽空格对齐首行正文。前提是终端与 stringWidth 对 🎯 的
              // 宽度取法一致：终端把它记成 1 格时，首行正文会比续行左移一格
              // （宽度表差异，面板侧无法同时对齐两种终端）。
              return (
                <Box
                  key={index}
                  flexDirection="row"
                  height={1}
                  softWrapContinuation={row.softWrapContinuation}
                >
                  {/* Include the panel's left padding in the exclusion without
                      reaching into the sibling chat pane. Glyphs stay put. */}
                  <Box noSelect marginLeft={-1} paddingLeft={1}>
                    <Text color="suggestion">{row.first ? GOAL_GLYPH : objectiveIndent}</Text>
                  </Box>
                  <Text bold wrap="truncate">
                    {row.text}
                  </Text>
                </Box>
              );
            case 'status':
              // 状态独占一行，不再和目标争宽（窄面板下 truncate 兜底）。
              return (
                <Box key={index} flexDirection="row" height={1}>
                  <PhaseBadge
                    phase={goal!.phase}
                    roundsStarted={goal!.roundsStarted}
                    maxGoalRounds={goal!.maxGoalRounds}
                    budget={goal!.budget}
                    elapsed={elapsed}
                  />
                </Box>
              );
            case 'gap':
              return <Box key={index} height={1} />;
            case 'blocked':
              return (
                <Box
                  key={index}
                  flexDirection="row"
                  height={1}
                  softWrapContinuation={row.softWrapContinuation}
                >
                  <Box noSelect marginLeft={-1} paddingLeft={1}>
                    <Text dimColor>{BLOCKED_BAR}</Text>
                  </Box>
                  <Text color="error" wrap="truncate">
                    {row.text}
                  </Text>
                </Box>
              );
            case 'header':
              return foldHeader(index);
            case 'todo':
              return (
                <Box key={index} flexDirection="row" height={1}>
                  {row.first ? (
                    <>
                      <BranchPrefix last={row.last} />
                      <TodoGlyph status={row.status} />
                    </>
                  ) : (
                    // 续行前缀语义与 default 形态一致：非末条继续画干，末条
                    // 用 5 格空格（前缀 3 + glyph 2）与正文对齐。
                    <Text dimColor>{row.last ? '     ' : '\u2502    '}</Text>
                  )}
                  <Text wrap="truncate" dimColor={row.status === 'completed'}>
                    {row.text}
                  </Text>
                </Box>
              );
          }
        })}
      </Box>
    );
  }

  // ── default 形态的行预算（panel 形态渲染全部 todo，不走这段） ──
  const budget = MAX_TODOS;
  // 折行形态（宿主传 wrapWidth 时）：每条 todo 占 1~2 行，预算按「行」
  // 折算——放不下的整条让位给「…N more」，不撑破盒高。cap：折出 >2 行时
  // 保留第一行、其余拼回一行截断加省略号（wrapText truncate）。
  // 单行形态（chat 页现状）：与原 slice 语义逐字节一致。
  const display: Array<{ todo: (typeof todos)[number]; lines: string[] }> = [];
  if (wrapWidth !== undefined && wrapWidth > 4) {
    let used = 0;
    for (const todo of todos) {
      const lines = wrapTodoLines(todo.content, wrapWidth);
      if (display.length > 0 && used + lines.length > budget) break;
      display.push({ todo, lines });
      used += lines.length;
    }
  } else {
    for (const todo of todos.slice(0, budget)) display.push({ todo, lines: [todo.content] });
  }
  const visibleTodos = display;
  const hidden = todos.length - display.length;

  return (
    <Box flexDirection="column" paddingLeft={2} paddingRight={2} paddingTop={1}>
      {goal !== undefined && (
        <Box flexDirection="column">
          {/* 行盒显式 height={1}：窄屏下与截断文本同行的布局会被量出虚高
              （行内出现幽灵空行，实测窄终端里 🎯 行与折叠头之间多出空行），
              钉死单行高度可消除；本面板各行本就设计为单行（内容均
              truncate）。 */}
          <Box flexDirection="row" width="100%" height={1}>
            <Text color="suggestion">{GOAL_GLYPH}</Text>
            <Box ref={objectiveRef} flexGrow={1} flexShrink={1} {...goalTooltip}>
              <Text bold wrap="truncate">
                {goal.objective}
              </Text>
            </Box>
            <Box flexShrink={0} marginLeft={1}>
              <PhaseBadge
                phase={goal.phase}
                roundsStarted={goal.roundsStarted}
                maxGoalRounds={goal.maxGoalRounds}
                budget={goal.budget}
                elapsed={elapsed}
              />
            </Box>
          </Box>
          {goal.phase === 'blocked' && goal.blockedReason !== undefined && (
            <Box flexDirection="row" marginTop={1} height={1}>
              <Text dimColor>{BLOCKED_BAR}</Text>
              <Text color="error" wrap="truncate">
                {goal.blockedReason.message}
              </Text>
            </Box>
          )}
        </Box>
      )}
      {showTodoSection && (
        <Box flexDirection="column">
          {/* Fold header: done/total summary, clickable, doubles as the
              collapsed line (with the live-task preview). */}
          {foldHeader()}
          {!collapsed && (
            <Box flexDirection="column">
              {visibleTodos.map((item, index) => {
                const last = index === visibleTodos.length - 1 && hidden === 0;
                return item.lines.map((line, li) => (
                  <Box key={li} flexDirection="row" height={1}>
                    {li === 0 ? (
                      <>
                        <BranchPrefix last={last} />
                        <TodoGlyph status={item.todo.status} />
                      </>
                    ) : (
                      // 折行续行前缀按树形语义分支：'│' 对齐首行树形前缀的
                      // 干（col 0）——仅非末条（├─，下面还有兄弟，树干要继续
                      // 通下去）；末条（└─，树到此为止）续行用 5 格空格，
                      // 不得再挂干。后随格数与首行正文对齐（前缀 3 + glyph 2
                      // = 5 格）。todo 的折行是渲染前 wrapText 预算好的（不像
                      // jobs 由 ink 在列内部折、加不了前缀），逐行手写不会断。
                      <Text dimColor>{last ? '     ' : '\u2502    '}</Text>
                    )}
                    <Text wrap="truncate" dimColor={item.todo.status === 'completed'}>
                      {line}
                    </Text>
                  </Box>
                ));
              })}
              {hidden > 0 && (
                <Box flexDirection="row" height={1}>
                  <BranchPrefix last />
                  <Text dimColor>... {hidden} more</Text>
                </Box>
              )}
              {/* Fold affordance under the list — only while expanded; the
                  collapsed line already IS the folded state. The panel variant
                  renders its own rows and omits this hint (the sidebar's bottom
                  hint row documents the fold keys). */}
              <Text dimColor>
                {' '}
                {t(
                  idleDismissal && !channel.working ? 'goal-todo-hide-hint' : 'goal-todo-fold-hint',
                  { key: primaryComboString('todoFold') },
                )}
              </Text>
            </Box>
          )}
        </Box>
      )}
    </Box>
  );
}
