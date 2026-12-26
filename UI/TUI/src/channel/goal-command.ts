// UI/TUI/src/channel/goal-command.ts
/**
 * 后端无关的 `/goal`（N6）：面向通过类型化 `goals` 能力提供目标的
 * 会话的语法（MOSS 保留自己的 `moss-command-goal` 注册表行，
 * 从不走这里）、它打印的状态，以及所有目标界面共享的预算读数。
 *
 * 语法（MOSS 命令的控制词，外加一个 token 预算）：
 *
 *   /goal                          当前目标（或用法）
 *   /goal <objective>              设置或替换目标
 *   /goal --budget 50k <objective> … 在 token 预算内（50000、50k、1.5m）
 *   /goal edit <objective>         替换目标（与设置相同）
 *   /goal pause | resume | clear   仅当该词是全部输入时生效
 *
 * 纯函数：只做解析和格式化；channel 核心的 `backendGoals`
 * 宿主执行能力调用。
 */
import type { ChannelGoal } from '../view/contracts/channel-view';
import { t } from '../i18n';
import { formatDuration, formatTokens } from '../terminal-utils/format';

/** 一行 `/goal` 请求的内容。 */
type GoalCommand =
  | { readonly kind: 'status' }
  | { readonly kind: 'set'; readonly objective: string; readonly tokenBudget?: number }
  | { readonly kind: 'pause' }
  | { readonly kind: 'resume' }
  | { readonly kind: 'clear' }
  | { readonly kind: 'invalid'; readonly reason: string };

const BUDGET_FLAG = /^--(?:budget|tokens)(?:=(\S+))?$/u;
const BUDGET_VALUE = /^(\d+(?:\.\d+)?)([km])?$/iu;

/** 输入形式的 token 预算（`50000`、`50k`、`1.5m`）；无效时为 undefined。 */
function parseTokenBudget(text: string): number | undefined {
  const match = BUDGET_VALUE.exec(text.replaceAll('_', '').replaceAll(',', ''));
  if (match === null) return undefined;
  const scale =
    match[2]?.toLowerCase() === 'm' ? 1_000_000 : match[2]?.toLowerCase() === 'k' ? 1000 : 1;
  const value = Math.round(Number(match[1]) * scale);
  return Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/** 解析 `/goal` 之后的文本。 */
export function parseGoalCommand(rawInput: string): GoalCommand {
  const input = rawInput.trim();
  if (input === '') return { kind: 'status' };
  if (input === 'pause' || input === 'resume' || input === 'clear') return { kind: input };
  let rest = input;
  let tokenBudget: number | undefined;
  const words = rest.split(/\s+/u);
  const flag = BUDGET_FLAG.exec(words[0]!);
  if (flag !== null) {
    const value = flag[1] ?? words[1];
    tokenBudget = value === undefined ? undefined : parseTokenBudget(value);
    if (tokenBudget === undefined)
      return { kind: 'invalid', reason: t('goal-backend-bad-budget', { value: value ?? '' }) };
    rest = words.slice(flag[1] === undefined ? 2 : 1).join(' ');
  }
  if (/^edit(?:\s|$)/u.test(rest)) rest = rest.slice(4);
  const objective = rest.trim();
  if (objective === '') return { kind: 'invalid', reason: t('goal-backend-missing-objective') };
  return { kind: 'set', objective, ...(tokenBudget === undefined ? {} : { tokenBudget }) };
}

type GoalBudget = NonNullable<ChannelGoal['budget']>;

/** `Used 12.3k / 50k tokens · 4m`（无上限：`Used 12.3k tokens · 4m`）。 */
export function formatGoalBudget(budget: GoalBudget): string {
  const time = formatDuration(Math.max(0, budget.timeUsedSeconds) * 1000, {
    mostSignificantOnly: true,
  });
  const used = formatTokens(Math.max(0, budget.tokensUsed));
  return budget.tokenBudget === null
    ? t('goal-budget-used-open', { used, time })
    : t('goal-budget-used', { used, budget: formatTokens(budget.tokenBudget), time });
}

/** 状态页脚标签的紧凑预算：`12.3k/50k`（无上限：`12.3k`）。 */
export function formatGoalBudgetCompact(budget: GoalBudget): string {
  const used = formatTokens(Math.max(0, budget.tokensUsed));
  return budget.tokenBudget === null ? used : `${used}/${formatTokens(budget.tokenBudget)}`;
}

const PHASE_KEYS = {
  active: 'goal-phase-active',
  paused: 'goal-phase-paused',
  blocked: 'goal-phase-blocked',
  complete: 'goal-phase-complete',
} as const;

/** `/goal` 状态行：目标、其阶段、其预算（或轮次）、
 *  被阻塞的原因；没有目标时显示用法。 */
export function goalStatusLines(goal: ChannelGoal | undefined): string[] {
  if (goal === undefined) return [t('goal-backend-none'), t('goal-backend-usage')];
  return [
    t('goal-backend-objective', { objective: goal.objective }),
    t('goal-backend-phase', { phase: t(PHASE_KEYS[goal.phase]) }),
    goal.budget === undefined
      ? t('goal-backend-rounds', { started: goal.roundsStarted, max: goal.maxGoalRounds })
      : formatGoalBudget(goal.budget),
    ...(goal.phase === 'blocked' && goal.blockedReason !== undefined
      ? [t('goal-backend-blocked', { message: goal.blockedReason.message })]
      : []),
    t('goal-backend-usage'),
  ];
}
