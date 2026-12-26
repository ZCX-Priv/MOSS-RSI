// UI/TUI/src/sessions/format.ts
/**
 * 会话浏览器格式化。
 *
 * 仅用于展示，且有意放在适配器之外：这些是关于终端宽度和读者视觉的
 * 选择，而非会话日志的含义。
 *
 * @module @moss/tui/sessions/format
 */
import { isAbsolute, relative as pathRelative } from 'node:path';

import { sessionWorkingDirectory } from '../channel/working-directory';
import { t } from '../i18n';
import { stringWidth } from '../ink/string-width';
import { getGraphemeSegmenter } from '../lib/intl';
import type { SessionKind, TitleSource } from '../view/sessions';
import { BRANCH_MARK, FORK_MARK } from '../terminal-utils/figures';
import type { Theme } from '../theme';

/**
 * 截断到终端显示宽度，感知 CJK（宽字符占两列）。
 *
 * 用于切割必须精确的场合：Ink 自带的 `wrap="truncate"` 在内容与盒子等宽时
 * （而非更宽时）就会追加省略号，这会静默吃掉按自然宽度布局的一行的最后一个字符——
 * 而该行随后重排会把下面的每一行都往下推。
 *
 * @param text - 纯文本，无 ANSI。
 * @param maxWidth - 列预算，包含省略号。
 * @returns 放得下时返回 `text`，否则返回以 `…` 结尾的截断结果。
 */
export function truncateWidth(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (stringWidth(text) <= maxWidth) return text;
  let width = 0;
  let out = '';
  for (const char of text) {
    const charWidth = stringWidth(char);
    if (width + charWidth > maxWidth - 1) break;
    width += charWidth;
    out += char;
  }
  return `${out}...`;
}

/** 一行的布局为 `left`、空白列，然后是 `right`。 */
interface SpreadRow {
  /** 左侧片段，仅当其单独超过行宽时才裁剪。 */
  readonly left: string;
  /** 两段之间的空白列；至少一列。 */
  readonly gap: number;
  /** 右侧段，裁剪到左侧段留下的任何空间。 */
  readonly right: string;
}

/**
 * 布局一行，使其两端向两侧撑开。
 *
 * 以列（COLUMNS）为单位度量，这正是它是一个函数而不是调用处
 * 三行表达式的原因。它接收的每个字符串都已本地化，而中文里
 * 一个字符占两列——按 `.length` 做算术会把间隙高估出文本自身的
 * 宽度，于是行溢出，终端要么折行（把其下每个区域
 * 向下挤一行），要么裁剪（静默吃掉右侧片段）。
 * 这两种失败对仅英文测试都是不可见的。
 *
 * 回归测试穷尽检查的不变量：拼装后的行
 * 绝不宽于 `columns`。
 *
 * @param left - 固定在行首的文本。
 * @param right - 固定在行尾的文本，放不下时截断。
 * @param columns - 可用总宽度。
 */
export function spreadRow(left: string, right: string, columns: number): SpreadRow {
  if (columns <= 0) return { left: '', gap: 0, right: '' };
  // 始终保留一列分隔，因此两个段绝不会
  // 连在一起成为不可读的单个词——这意味着左段
  // 当行比它更窄时也会让出。
  const fittedLeft = truncateWidth(left, Math.max(0, columns - 1));
  const leftWidth = stringWidth(fittedLeft);
  const fittedRight = truncateWidth(right, Math.max(0, columns - leftWidth - 1));
  return {
    left: fittedLeft,
    gap: Math.max(1, columns - leftWidth - stringWidth(fittedRight)),
    right: fittedRight,
  };
}

/**
 * 将字符串的末尾保持在显示宽度内，感知 CJK。
 *
 * 单行编辑器的做法：光标位于末尾，因此那是值得显示的部分。用于用户正在输入的文本
 * 必须保持在一行内的场合——换行的输入行会从列表中偷走一行，并可能将下面的行
 * 推出屏幕底部。
 *
 * @param text - 纯文本，无 ANSI。
 * @param maxWidth - 列预算，包含前导省略号。
 * @returns 放得下时返回 `text`，否则返回 `…` 后跟其尾部。
 */
function tailWidth(text: string, maxWidth: number): string {
  if (maxWidth <= 0) return '';
  if (stringWidth(text) <= maxWidth) return text;
  const characters = [...text];
  let width = 0;
  let out = '';
  for (let at = characters.length - 1; at >= 0; at--) {
    const character = characters[at]!;
    const characterWidth = stringWidth(character);
    if (width + characterWidth > maxWidth - 1) break;
    width += characterWidth;
    out = character + out;
  }
  return `...${out}`;
}

/**
 * 按人们会说的方式表示经过的时间：`just now`、`9 hours ago`，一旦“ago”不再有用
 * 就给出绝对日期。
 *
 * 切换到绝对日期的界限是一周而非一个月，因为这大致是相对偏移不再能定位任何东西之处——
 * “23 days ago” 是一个需要解码的数字，`Mar 3` 是一段记忆。
 *
 * @param at - 所描述时刻的 Epoch 毫秒。
 * @param now - 当前时刻的 Epoch 毫秒，可注入以使格式化器为纯函数，
 *   其回归不依赖时钟。
 */
export function formatWhen(at: number, now: number): string {
  const seconds = Math.max(0, Math.round((now - at) / 1000));
  if (seconds < 45) return t('session-when-now');
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return t('session-when-minutes', { n: minutes });
  const hours = Math.round(minutes / 60);
  if (hours < 24) return t('session-when-hours', { n: hours });
  const days = Math.round(hours / 24);
  if (days <= 7) return t('session-when-days', { n: days });
  const date = new Date(at);
  return t('session-when-date', {
    month: String(date.getMonth() + 1),
    day: String(date.getDate()),
  });
}

/**
 * 绝对本地时间：`2026-09-01 14:30:22`。与
 * formatWhen 的相对表述配套——在悬停提示中区分三个
 * 外观相似的会话时给出精确答案。
 */
export function formatAbsolute(at: number): string {
  const date = new Date(at);
  const pad = (value: number): string => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * 按数值所需精度表示的字节大小：`812 B`、`142.9 KB`、
 * `4.2 MB`。从千字节起保留一位小数，因为该位数字能区分
 * 短交互与长交互，而第二位不能。
 */
export function formatBytes(bytes: number | undefined): string | undefined {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return undefined;
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/**
 * 行类型的标记；普通会话返回 undefined。
 *
 * 只标记例外类型。每行都加徽标会浪费一列宽度且毫无信息量——
 * 读者需要一眼看出的是哪些行*不是*他们要找的东西。
 */
export function kindMark(kind: SessionKind): { glyph: string; color: keyof Theme } | undefined {
  if (kind.kind === 'subagent') return { glyph: BRANCH_MARK, color: 'autoAccept' };
  if (kind.kind === 'fork') return { glyph: FORK_MARK, color: 'planMode' };
  return undefined;
}

/**
 * 换行到显示宽度，感知 CJK。
 *
 * 贪心策略：刚填满的行中若存在空格则在空格处断行，否则在字符中间断行——
 * 这是 CJK 的正确行为，因为没有空格可断，仅按词的换行器会输出一条巨大的不可断行。
 * 输入中的换行符会被尊重。
 *
 * @param text - 纯文本，无 ANSI。
 * @param width - 每行的列预算。
 * @returns 换行后的行，非空输入永不为空。
 */
export function wrapWidth(text: string, width: number): string[] {
  if (width <= 0) return [];
  const lines: string[] = [];
  for (const paragraph of text.split('\n')) {
    let line = '';
    let used = 0;
    for (const char of paragraph) {
      const charWidth = stringWidth(char);
      if (used + charWidth > width) {
        // 优先词边界，但仅当它不会丢弃大部分
        // 行的 — 单个长 token 仍必须取得进展。
        const breakAt = line.lastIndexOf(' ');
        if (breakAt > width / 2) {
          lines.push(line.slice(0, breakAt));
          line = line.slice(breakAt + 1);
          used = stringWidth(line);
        } else {
          lines.push(line);
          line = '';
          used = 0;
        }
      }
      line += char;
      used += charWidth;
    }
    lines.push(line);
  }
  return lines;
}

/** 对目录换行，同时不丢弃其空格也不拆分 Unicode 字素。 */
export function wrapPathWidth(path: string, width: number): string[] {
  if (width <= 0 || path === '') return [];
  const lines: string[] = [];
  let line = '';
  let used = 0;
  for (const { segment } of getGraphemeSegmenter().segment(path)) {
    const cells = stringWidth(segment);
    if (used + cells > width && line !== '') {
      lines.push(line);
      line = '';
      used = 0;
    }
    line += segment;
    used += cells;
  }
  if (line !== '') lines.push(line);
  return lines;
}

/** 会话类型的人类可读名称，用于预览窗格标题。 */
export function kindLabel(kind: SessionKind): string {
  if (kind.kind === 'subagent') return t('session-kind-subagent');
  if (kind.kind === 'fork') return t('session-kind-fork');
  return t('session-kind-root');
}

/**
 * 标题的颜色，取决于实际了解它的程度。
 *
 * 用户选择的标题直接呈现；模型生成的标题读起来
 * 相同，因为它是真正的标题；首条提示摘录更暗，因为
 * 它是会话在说话而非名称；目录基名
 * 最暗，因为它只说明“这里没有可读内容”。
 */
export function titleColor(source: TitleSource, focused: boolean): keyof Theme {
  // 选中是绿色（见 SessionListRow）：蓝色保留给指针
  // 悬停提示，因此光标下的行不可能看起来像……的行
  // 指针只是经过。
  if (focused) return 'success';
  if (source === 'fallback') return 'subtle';
  if (source === 'prompt') return 'inactive';
  return 'text';
}

/**
 * 分组标题的项目标签：工作目录，将 `$HOME`
 * 折叠为 `~`，让视线落在有差异的部分。
 */
export function formatProject(cwd: string, home: string): string {
  if (cwd.length === 0) return t('session-project-unknown');
  const normalize = (value: string): string => {
    const normalized = value.replace(/\\/g, '/');
    return normalized.length > 1 ? normalized.replace(/\/+$/, '') : normalized;
  };
  const normalized = normalize(cwd);
  const base = normalize(home);
  const comparableCwd = process.platform === 'win32' ? normalized.toLowerCase() : normalized;
  const comparableBase = process.platform === 'win32' ? base.toLowerCase() : base;
  const isBelowHome =
    comparableBase === '/'
      ? comparableCwd.startsWith('/')
      : comparableCwd.startsWith(`${comparableBase}/`);
  if (base.length > 0 && (comparableCwd === comparableBase || isBelowHome)) {
    const suffix = normalized.slice(base.length);
    return suffix.length === 0 ? '~' : `~${suffix.startsWith('/') ? suffix : `/${suffix}`}`;
  }
  return normalized;
}

/** 会话用于显示的当前目录：在会话离开其项目之前为宿主的
 *  `displayCwd`（MOSS `working-directory/change`），之后
 *  为它移动到的目录。 */
export function displayWorkingDirectory(channel: {
  readonly cwd: string;
  readonly displayCwd: string;
  readonly workingDirectory: string | undefined;
}): string {
  const current = sessionWorkingDirectory(channel);
  return current === channel.cwd ? channel.displayCwd : current;
}

/** 工作目录菜单用的紧凑最终路径段。 */
export function projectName(cwd: string): string {
  if (cwd.length === 0) return t('session-project-unknown');
  const slashed = cwd.replace(/\\/g, '/');
  const normalized = /^\/+$/u.test(slashed) ? '/' : slashed.replace(/\/+$/, '');
  const name = normalized.split('/').filter(Boolean).at(-1);
  return name ?? normalized;
}

/** 紧凑页脚的 cwd 面包屑：会话所属的项目，
 *  加上其移动后的位置。在会话实际移动前为 `undefined`，因此
 *  未移动的会话保持其一直显示的纯项目名。 */
interface CompactWorkingDirectory {
  /** 项目的最后一段路径——不能滚走的锚点：
   *  仅叶节点（`ink`、`try`）会丢失会话所属的项目信息，
   *  而两个 worktree 可能共享同一个叶节点。 */
  readonly anchor: string;
  /** 项目内移动用 `›`，移出项目用 `→`。 */
  readonly separator: '>' | '>';
  /** 内部为项目相对路径（过深时左侧截断），外部为
   *  折叠了 home 的绝对路径。 */
  readonly target: string;
}

/** 紧凑面包屑中相对部分的单元格预算。锚点保持完整，
 *  因此深层路径会舍弃其前导段，而不是让行的右边缘
 *  吞掉叶节点。 */
const COMPACT_RELATIVE_MAX_CELLS = 32;

/** 当 `target` 确实位于 `base` 之下时返回其相对 `base` 的路径，否则为 undefined。
 *  以 `path.relative` 为准：字符串前缀会把 `/a/bc` 当作
 *  `/a/b` 的子路径。非路径身份（远程工作区的显示 URI 与其
 *  主机别名）无法比较，回退为绝对形式。 */
function relativeInside(base: string, target: string): string | undefined {
  if (base === '' || target === '' || !isAbsolute(base) || !isAbsolute(target)) return undefined;
  const relative = pathRelative(base, target).replace(/\\/g, '/');
  if (relative === '' || relative === '..' || relative.startsWith('../') || isAbsolute(relative))
    return undefined;
  return relative;
}

/** 在前导 `…/` 之后保留预算内最深的完整路径段。
 *  单个组件宽于预算时保留其尾部：叶子命名
 *  该目录，其头部是预期可丢失的部分。 */
function truncateRelative(relative: string, maxCells: number): string {
  if (stringWidth(relative) <= maxCells) return relative;
  const segments = relative.split('/').filter((segment) => segment !== '');
  let tail = '';
  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const next = tail === '' ? segments[index]! : `${segments[index]}/${tail}`;
    if (stringWidth(`.../${next}`) > maxCells) break;
    tail = next;
  }
  return tail === '' ? tailWidth(relative, maxCells) : `.../${tail}`;
}

/**
 * 紧凑页脚中的 cwd 面包屑。在项目内移动时显示
 * `project›relative`，移动到项目外时显示 `project→path`；两者都保留 `project`
 * 锚点，以便执行 `cd` 后仍能看到会话的主目录。
 * 会话从未移动（或移回其
 * 项目）时返回 undefined，此时调用方显示纯项目名称。
 *
 * 仅用于展示：项目标识、会话归属和 `/export` 仍
 * 使用 `cwd`。
 */
export function compactWorkingDirectory(
  channel: {
    readonly cwd: string;
    readonly displayCwd: string;
    readonly workingDirectory: string | undefined;
  },
  home: string,
): CompactWorkingDirectory | undefined {
  const current = channel.workingDirectory;
  if (current === undefined || current === channel.cwd) return undefined;
  const anchor = projectName(channel.displayCwd === '' ? channel.cwd : channel.displayCwd);
  const inside = relativeInside(channel.cwd, current);
  return inside === undefined
    ? { anchor, separator: '>', target: formatProject(current, home) }
    : { anchor, separator: '>', target: truncateRelative(inside, COMPACT_RELATIVE_MAX_CELLS) };
}
