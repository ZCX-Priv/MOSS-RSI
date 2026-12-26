// UI/TUI/src/ink/timeline-rail.ts
/**
 * Timeline rail — the pure geometry model behind the fullscreen
 * transcript's turn navigator.
 *
 * The rail is a 2-column gutter REPLACING the classic scrollbar: one tick
 * per user turn, where tick position encodes CONVERSATION ORDER, not
 * scroll proportion. Geometry is computed into a single frozen structure
 * consumed by both the renderer and mouse hit-testing, so what you see is
 * always what you can click ("看得到但点不中" impossible by construction).
 *
 * Viewport semantics, derived from one shared turn-top list:
 *
 *  - active: the LAST turn whose prompt top is at-or-above the viewport
 *    top (the turn whose content owns the top row — "the turn being
 *    read"). When pre-turn content (logo / loaded-context panel) owns the
 *    top, the FIRST turn stands in. Never the newest-turn clamp: its
 *    one-step-off-bottom highlight leap is exactly what this rule avoids.
 *  - up target: the last turn STRICTLY above the viewport top. From
 *    mid-turn it first aligns the current turn's own prompt, and it can
 *    never name a trailing turn no scroll could bring to the top
 *    (the stuck-▲ bug).
 *  - down target: the FIRST turn whose prompt top is strictly below the
 *    viewport top AND reachable (top ≤ maxScroll — the renderer clamps
 *    scrollTop to maxScroll, so a turn below it could never own the top
 *    row; naming it would make ▼ repeat itself forever).
 *
 */

import { stringWidth } from './string-width';

/** 轨道预留的列数（最宽 tick 字形）。 */
export const RAIL_WIDTH = 2;

/** 窄于此宽度的终端隐藏轨道（转录需要这些列）。 */
export const RAIL_MIN_TERMINAL_WIDTH = 60;

/** 轮次少于此值时轨道就是噪音。 */
const RAIL_MIN_TURNS = 2;

/** 存储的预览上限（字符）。渲染路径会按卡片宽度重新截断。 */
const PREVIEW_MAX_CHARS = 120;

/** 轨道所见的单个用户 turn。身份是行 id——绝不是
 *  数组索引（删除 / 回退 / loadOlder 会定位错）。 */
export interface TimelineTurn {
  /** 用户消息的 ChatRow id（用于跳转或预览）。 */
  id: number;
  /** 提示文本在内容空间中的顶部（scrollTo(target) 将其固定到
   *  视口顶部）。 */
  top: number;
  /** 第一条非空 prompt 行，按字符截断（参见 clipPreview）。 */
  preview: string;
  /**
   * 当该行位于折叠窗口之前（早于最近 RENDERED_ROW_CAP 行）时为 true：
   * 其顶部未知（自折叠之前起未挂载；`top` 携带 −1），点击刻度必须
   * 先揭示折叠的历史（Chat：showAll + force-mount + seek），而不是
   * scrollTo(−1)。为它渲染刻度仍然正确——该回合
   * 确实存在且可导航，只是当前被折叠了
   * （只绘制窗口内的回合会让人觉得“轨道只覆盖 2-3 个节点”，
   * 在工具密集的会话中 300 行 ≈ 少数几个回合）。
   */
  folded?: boolean;
}

/** MessageList 报告的每次提交快照，供轨道与粘性
 *  头部消费——单一来源，两者永不会不一致。 */
export interface TimelineSnapshot {
  /** 按对话顺序排列的轮次。 */
  turns: ReadonlyArray<TimelineTurn>;
  /** 拥有视口顶行的回合；回合前内容占据顶部时为第一个回合；
   *  仅在没有任何回合时为 null。 */
  activeId: number | null;
  /** 生成吸顶标题名称：当活动轮次的提示已滚出视口顶部（或被折叠收起）时，
   *  返回该轮次；当该提示或轮次前内容（如 logo）仍位于首行时返回 null，
   *  因为此时命名只会重复屏幕上已有的文本。 */
  pinnedId: number | null;
  /** ▲ 目标（严格位于顶部之上），第一轮时为 null。 */
  upId: number | null;
  /** ▼ 目标（位于顶部之下且可达），末尾为 null。 */
  downId: number | null;
}

/** 每次渲染的轨道几何信息：刻度与尖括号落点。 */
interface RailGeometry {
  /** 以刻度显示的轮次索引窗口：[windowStart, windowEnd)。 */
  windowStart: number;
  windowEnd: number;
  /** ▲ 箭头的行（块内局部，位于轨道列内）。 */
  upRow: number;
  /** 第一个刻度的行。 */
  tickTop: number;
  /** ▼ 尖角符号的行。 */
  downRow: number;
}

/** 单一资格策略：设置、终端宽度、回合数和
 *  几何可行性集中在一处。 */
export function railEligible(opts: {
  turnCount: number;
  terminalWidth: number;
  viewportRows: number;
  /** 内容适配视口（内联模式 / 新会话）时为 false：
   *  没有可导航的内容，滚轮由终端自身的回滚缓冲区
   *  掌管。 */
  scrollable: boolean;
}): boolean {
  return (
    opts.scrollable &&
    opts.turnCount >= RAIL_MIN_TURNS &&
    opts.terminalWidth >= RAIL_MIN_TERMINAL_WIDTH &&
    opts.viewportRows >= 3
  );
}

/**
 * 计算轨道几何结构；轨道不应渲染时返回 null。
 *
 * 窗口化：当回合数超过刻度行数（viewport − 2 个尖角符号）时，
 * 围绕 ACTIVE 回合滑动窗口；在底部时优先保留尾部，使
 * 最新刻度保持可见——但绝不能排除活动回合，否则
 * 没有刻度会高亮。尖角符号+刻度块在
 * 轨道列中垂直居中。
 */
export function computeRailGeometry(
  turnCount: number,
  viewportRows: number,
  activeIndex: number | null,
  atBottom: boolean,
): RailGeometry | null {
  if (turnCount < RAIL_MIN_TURNS) return null;
  const maxTicks = viewportRows - 2;
  if (maxTicks < 1) return null;

  let start = 0;
  if (turnCount > maxTicks) {
    const tailStart = turnCount - maxTicks;
    const anchor = activeIndex ?? turnCount - 1;
    start = atBottom
      ? Math.min(anchor, tailStart)
      : Math.min(Math.max(0, anchor - Math.floor(maxTicks / 2)), tailStart);
  }
  const shown = Math.min(turnCount, maxTicks);
  // 将 ▲ + 刻度 + ▼ 垂直居中，与网页版轨道一致。
  const blockTop = Math.max(0, Math.floor((viewportRows - (shown + 2)) / 2));
  return {
    windowStart: start,
    windowEnd: start + shown,
    upRow: blockTop,
    tickTop: blockTop + 1,
    downRow: blockTop + 1 + shown,
  };
}

/**
 * 第一个非空行，按字符数截断并带 `…` 标记。有界工作：
 * 扫描在第一个非空行停止并在上限处切片，因此巨大的
 * 单行提示花费 O(cap)，而非 O(行长)。有意使用字符上限
 * （而非显示宽度）——这限制存储的快照；悬停卡片
 * 重新换行到自身宽度（wrapPreviewLines）。
 */
export function clipPreview(text: string, maxChars = PREVIEW_MAX_CHARS): string {
  let line = '';
  let rest = text;
  while (rest.length > 0) {
    const nl = rest.indexOf('\n');
    const head = nl === -1 ? rest : rest.slice(0, nl);
    rest = nl === -1 ? '' : rest.slice(nl + 1);
    const trimmed = head.trim();
    if (trimmed.length > 0) {
      line = trimmed;
      break;
    }
  }
  if (line.length <= maxChars) return line;
  // 上限要包含省略号标记。截取
  // 按码点，而不是 UTF-16 单元——代理对在中间拆分
  // 会向终端输出孤立代理项。
  return `${[...line].slice(0, maxChars - 1).join('')}...`;
}

/**
 * 按显示宽度将预览换行为最多 2 行（感知 CJK ——
 * 是终端单元格列预算，而非字符数）。有剩余内容时
 * 最后一行加省略号。逐字符累积通过绝不在低位代理项处
 * 拆分，保持代理对与（尽力而为）组合序列
 * 完整。
 */
export function wrapPreviewLines(preview: string, maxWidth: number): string[] {
  const widthOf = stringWidth;
  const lines: string[] = [];
  let current = '';
  let currentW = 0;
  for (const ch of preview) {
    const w = widthOf(ch);
    if (w <= 0) {
      // 零宽（组合标记、ZWJ）：免费附加。
      current += ch;
      continue;
    }
    if (currentW + w > maxWidth) {
      if (lines.length === 1) {
        // 第二行满 → 原地省略并停止。
        return [lines[0]!, ellipsize(current, maxWidth)];
      }
      lines.push(current);
      current = ch;
      currentW = w;
      continue;
    }
    current += ch;
    currentW += w;
  }
  if (current.length > 0 || lines.length === 0) lines.push(current);
  if (lines.length > 2) {
    // 不会发生（我们在第二个之后停止），保留以穷尽处理。
    return [lines[0]!, ellipsize(lines[1]!, maxWidth)];
  }
  return lines.slice(0, 2);
}

function ellipsize(line: string, maxWidth: number): string {
  // 为 '…' 留出空间（1 列），然后按显示宽度硬截断。
  let out = '';
  let w = 0;
  for (const ch of line) {
    const cw = stringWidth(ch);
    if (cw > 0 && w + cw > maxWidth - 1) break;
    out += ch;
    w += cw;
  }
  return `${out}...`;
}
