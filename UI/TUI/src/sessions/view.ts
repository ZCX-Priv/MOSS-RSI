// UI/TUI/src/sessions/view.ts
/**
 * 会话浏览器的视图模型。
 *
 * 关于*哪些*会话显示在屏幕上以及顺序如何的每个决策都在
 * 这里，体现为一个从完整列表加当前过滤器到扁平
 * 行列表的纯函数。这样设计有两个原因：
 *
 * - 过滤正是此功能出过 bug 的地方。保持纯函数意味着
 *   真值表——子 agent 运行被隐藏、无关的 rewind 分支不隐藏、
 *   启动产物被隐藏但计数——无需渲染任何东西即可检查。
 * - 行是扁平的而非嵌套的。可变高度分组的分窗列表
 *   必须猜测每组需要多少空间；单行行的扁平列表
 *   则通过算术分窗，组标题只需随其会话一起移动。
 *
 * @module @moss/tui/sessions/view
 */
import type { SessionSummary } from '../view/sessions';

/** 浏览器列表中的一行。 */
type BrowserRow =
  | { readonly kind: 'project'; readonly project: string; readonly count: number }
  /** 固定组的头部；始终是视图中的前几行。 */
  | { readonly kind: 'pin'; readonly count: number }
  | { readonly kind: 'session'; readonly session: SessionSummary; readonly depth: number };

/** 恢复浏览器中一个可选的工作目录桶。 */
export interface WorkspaceGroup {
  /** 在单次列表中稳定；`current` 保留给实时工作区。 */
  readonly id: string;
  /** 目录列表中显示并用作会话作用域的代表性 cwd。 */
  readonly cwd: string;
  /** 此目录分桶中可恢复的顶层对话。 */
  readonly count: number;
  /** 最近的可恢复对话活动，当前桶为空时为 0。 */
  readonly updatedAt: number;
  /** 以实时会话 cwd 为锚点的兼容性分桶。 */
  readonly current: boolean;
}

/** 规范化精确的历史 cwd 键，不把祖先视为相等。 */
export function normalizeWorkspaceCwd(cwd: string): string {
  const slashed = cwd.replace(/\\/g, '/');
  const normalized = /^\/+$/u.test(slashed) ? '/' : slashed.replace(/\/+$/, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

/** 共享的空 pin 集合：不带 pin 的 `buildView` 不分配任何东西。 */
const EMPTY_PINS: ReadonlySet<string> = new Set();
