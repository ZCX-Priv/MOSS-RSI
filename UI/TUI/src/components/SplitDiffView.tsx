// UI/TUI/src/components/SplitDiffView.tsx
import { extname } from 'node:path';

import * as JsDiff from 'diff';
import React from 'react';

import { stringWidth } from '../ink/string-width';
import type { Color } from '../ink/styles';
import { type CliHighlight, getCliHighlightPromise } from '../terminal-utils/cli-highlight';
import {
  highlightLines,
  type SyntaxRun,
  syntaxThemeSignature,
} from '../terminal-utils/syntax-runs';
import { Box, Text } from '../ui';
import type { ToolFileDiff } from '../view/runtime';
// 向后兼容的重新导出：复现脚本从
// 此模块的旧归属。
export { chalkFromToken } from '../terminal-utils/syntax-theme';
export { parseAnsiRuns, highlightLines } from '../terminal-utils/syntax-runs';
import { t } from '../i18n';
import { getGraphemeSegmenter } from '../lib/intl';
import { primaryComboString } from '../lib/keymap';
import { getTheme } from '../theme';
import type { ToolBackground } from '../tui-display-prefs';
import { useTheme } from './design-system/ThemeProvider';
import {
  isPatchDiff,
  type ParsedPatch,
  parseFilePatch,
  patchHeader,
  patchHeaderText,
  type PatchLine,
} from './diff-patch';
import { type RevealKey, revealLinesOf } from './smooth-reveal';

/**
 * Edit/Write 工具卡片的并排（双栏）差异视图。
 *
 * 结构化的 ToolFileDiff 差异块（oldText/newText）通过 jsdiff 重新对齐：
 * 未变行在两个栏中都渲染，仅删除行填充左（旧）栏，仅新增行填充右（新）栏，
 * 差异中相邻的删除+新增对成为带词级高亮的改动行对。不相等的替换块通过
 * 大小写不敏感的 LCS 配对，使编辑行上方插入的行不会导致配对错位。
 *
 * old/new ToolFileDiff 的差异块偏移量是可选的：当后端知道文本是整文件
 * 映像时，它会设置 oldStart/newStart，由统一卡片为其差异块编号。本视图
 * 不消费这些偏移量，因此显示状态边栏（- / + / 空格）而非行号——编造的
 * 数字比没有更糟（issue #250，P2-3）。patch 型 ToolFileDiff（统一差异块，
 * `diffPatch.ts`）确实携带它们：每个栏用真实的旧/新行号为其行编号，差异块
 * 之间以 `⋯` 分隔，文件头行携带其 `(+N -M)` 统计。
 *
 * 代码使用 cli-highlight 在整段差异块文本上进行语法高亮（绝不逐行——多行
 * 注释和字符串需要词法分析器状态），颜色取自主题的 syntax* 令牌。改动词
 * 始终优先于语法颜色——差异语义高于装饰。
 *
 * 对齐契约是“逻辑行在两个栏中从同一屏幕行开始”；两种模式用不同方式
 * 维持它：
 *
 * - 折叠：一条源码行 = 一个终端行，溢出由渲染器的 `truncate` 裁剪。此处
 *   换行会让卡片高度依赖窗口宽度，而所属卡片的行预算及其折叠提示按源码
 *   行计数——因此视图报告它裁剪了多少字符，把读取其余部分留给展开状态。
 *   所以折叠高度随宽度变化的只是该提示行是否出现：最多 `maxRows + 2` 行，
 *   即行折叠提示和字符折叠提示。
 * - 展开（`verbose`）：每个栏按该栏文本预算将行预换行为所需数量的可视行，
 *   两个栏都绘制 `max(left, right)` 行（较短一侧用空行填充）。下一条逻辑
 *   行在两个栏中仍从同一行开始，折叠所裁剪的内容此时也可读取。
 *
 * 制表符变为 3 个空格，以保证列计算成立。
 */

/** 面板行内的一段样式化文本。 */
interface Segment {
  readonly text: string;
  /** 词级 diff 变更：使用明亮词色板加粗渲染。 */
  readonly changed: boolean;
  /** 语法颜色（原始主题值）；undefined = 默认文本颜色。 */
  readonly color?: string;
}

/** 跨两个窗格的一行对齐（仅文本——样式在
 *  渲染时对可见切片处理）。 */
interface DiffRow {
  readonly kind: 'context' | 'del' | 'add' | 'change';
  /** 该行属于哪个 ToolFileDiff（用于语法文本查找）。 */
  readonly fileIndex: number;
  /** 文件旧/新文本内的行索引（语法运行查找）。 */
  readonly oldIndex?: number;
  readonly newIndex?: number;
  readonly oldWords?: readonly Segment[];
  readonly newWords?: readonly Segment[];
  /** 真实文件行号（仅 patch diff；缺省 = 状态栏槽位）。 */
  readonly oldNo?: number;
  readonly newNo?: number;
}

/** 替换制表符以保持宽度计算和对齐。 */
const expandTabs = (text: string): string => text.replaceAll('\t', '   ');

/**
 * 在同一字符串上合并语法片段与词级 diff 变更标记：两者
 * 都对其分区，因此偏移扫描产生的片段同时携带语法颜色和
 * 变更标记。渲染层让 `changed` 覆盖颜色。
 */
function mergeRuns(syntax: readonly SyntaxRun[], words: readonly Segment[]): Segment[] {
  const out: Segment[] = [];
  let si = 0;
  let wi = 0;
  let sOff = 0;
  let wOff = 0;
  while (si < syntax.length && wi < words.length) {
    const s = syntax[si]!;
    const w = words[wi]!;
    const sLen = s.text.length - sOff;
    const wLen = w.text.length - wOff;
    const take = Math.min(sLen, wLen);
    if (take > 0) {
      out.push({
        text: w.text.slice(wOff, wOff + take),
        changed: w.changed,
        color: w.changed ? undefined : s.color,
      });
    }
    sOff += take;
    wOff += take;
    if (sOff >= s.text.length) {
      si++;
      sOff = 0;
    }
    if (wOff >= w.text.length) {
      wi++;
      wOff = 0;
    }
  }
  return out;
}

// --- 词级差异 --------------------------------------------------------

/** 在词级差异比较前去除共享的前导空白：否则
 *  整个缩进会被读成一个变更块。 */
function wordSegments(oldLine: string, newLine: string): { old: Segment[]; new: Segment[] } {
  const oldIndent = /^\s*/.exec(oldLine)?.[0] ?? '';
  const newIndent = /^\s*/.exec(newLine)?.[0] ?? '';
  const sharedIndent = oldIndent === newIndent ? oldIndent : '';
  const parts = JsDiff.diffWords(
    oldLine.slice(sharedIndent.length),
    newLine.slice(sharedIndent.length),
  );
  const oldSegments: Segment[] =
    sharedIndent === '' ? [] : [{ text: sharedIndent, changed: false }];
  const newSegments: Segment[] =
    sharedIndent === '' ? [] : [{ text: sharedIndent, changed: false }];
  for (const part of parts) {
    if (part.added) newSegments.push({ text: part.value, changed: true });
    else if (part.removed) oldSegments.push({ text: part.value, changed: true });
    else {
      oldSegments.push({ text: part.value, changed: false });
      newSegments.push({ text: part.value, changed: false });
    }
  }
  return { old: oldSegments, new: newSegments };
}

const plainSegments = (line: string): readonly Segment[] => [{ text: line, changed: false }];

// --- hunk 对齐 ---------------------------------------------------------

/**
 * 通过不区分大小写的 LCS 配对不相等的删除+新增块中的行：
 * 忽略大小写后相等的行对齐为变更对，第一个匹配之前的
 * 所有内容保持块顺序。因此，在已编辑行上方插入一行
 * （`foo,bar` → `insert,FOO,bar`）会得到仅新增的 `insert`，然后是
 * `foo ↔ FOO`，而不是按索引拉链造成的错位（issue #250，P2-4）。
 */
function lcsPairs(oldLines: readonly string[], newLines: readonly string[]): [number, number][] {
  const m = oldLines.length;
  const n = newLines.length;
  // dp[i][j] = oldLines[i:] 与 newLines[j:] 的 LCS 长度。
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0));
  const eq = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i]![j] = eq(oldLines[i]!, newLines[j]!)
        ? dp[i + 1]![j + 1]! + 1
        : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const pairs: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < m && j < n) {
    if (eq(oldLines[i]!, newLines[j]!)) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      i++;
    } else {
      j++;
    }
  }
  return pairs;
}

/** 将一个文件的各个 hunk 对齐成行（纯文本 + 单词标志；
 *  样式是渲染时对可见切片的关注点）。 */
function alignFileDiff(fileIndex: number, oldText: string | null, newText: string): DiffRow[] {
  const rows: DiffRow[] = [];
  const parts = JsDiff.diffLines(expandTabs(oldText ?? ''), expandTabs(newText));
  let oldIndex = 0;
  let newIndex = 0;
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i]!;
    const lines = part.value.replace(/\n$/, '').split('\n');
    if (!part.added && !part.removed) {
      for (const line of lines) {
        rows.push({
          kind: 'context',
          fileIndex,
          oldIndex: oldIndex++,
          newIndex: newIndex++,
          oldWords: plainSegments(line),
          newWords: plainSegments(line),
        });
      }
      continue;
    }
    if (part.removed) {
      const addedPart = parts[i + 1]?.added === true ? parts[i + 1] : undefined;
      const addedLines =
        addedPart === undefined ? [] : addedPart.value.replace(/\n$/, '').split('\n');
      // 等长替换块按索引逐项配对（常见的
      // 编辑情况）；不等块通过 ci-LCS 配对，使插入
      // 行不会偏移对齐（issue #250，P2-4）。
      const pairs: [number, number][] =
        lines.length === addedLines.length
          ? lines.map((_, index) => [index, index] as [number, number])
          : lcsPairs(lines, addedLines);
      // 块顺序：遍历两个列表；未配对条目原位输出，配对
      // 在两个位置中较晚的那个发出。
      const events: { kind: 'del' | 'add' | 'change'; o?: number; a?: number }[] = [];
      let oi = 0;
      let ai = 0;
      for (const [o, a] of pairs) {
        while (oi < o) events.push({ kind: 'del', o: oi++ });
        while (ai < a) events.push({ kind: 'add', a: ai++ });
        events.push({ kind: 'change', o: oi++, a: ai++ });
      }
      while (oi < lines.length) events.push({ kind: 'del', o: oi++ });
      while (ai < addedLines.length) events.push({ kind: 'add', a: ai++ });
      for (const event of events) {
        if (event.kind === 'change') {
          const segments = wordSegments(lines[event.o!]!, addedLines[event.a!]!);
          rows.push({
            kind: 'change',
            fileIndex,
            oldIndex: oldIndex++,
            newIndex: newIndex++,
            oldWords: segments.old,
            newWords: segments.new,
          });
        } else if (event.kind === 'del') {
          rows.push({
            kind: 'del',
            fileIndex,
            oldIndex: oldIndex++,
            oldWords: plainSegments(lines[event.o!]!),
          });
        } else {
          rows.push({
            kind: 'add',
            fileIndex,
            newIndex: newIndex++,
            newWords: plainSegments(addedLines[event.a!]!),
          });
        }
      }
      if (addedPart !== undefined) i++;
      continue;
    }
    for (const line of lines) {
      rows.push({ kind: 'add', fileIndex, newIndex: newIndex++, newWords: plainSegments(line) });
    }
  }
  return rows;
}

/** 补丁文件的各个 hunk 对齐成的行（与
 *  {@link alignFileDiff} 相同的配对规则，应用于每个 hunk 的删除+新增块），
 *  以及行所索引的旧/新两侧文本（语法高亮
 *  会像读取整份文件文本那样读取它们）。没有可读 hunk 的补丁
 *  按其标记对齐其原始行，且不编号。 */
function alignPatchFile(
  fileIndex: number,
  parsed: ParsedPatch,
): { rows: (DiffRow | { readonly separator: string })[]; oldSide: string[]; newSide: string[] } {
  const rows: (DiffRow | { readonly separator: string })[] = [];
  const oldSide: string[] = [];
  const newSide: string[] = [];
  const hunks: readonly (readonly PatchLine[])[] =
    parsed.raw === undefined
      ? parsed.hunks.map((hunk) => hunk.lines)
      : [
          parsed.raw.map((line): PatchLine =>
            line.startsWith('-')
              ? { kind: 'del', text: line.slice(1) }
              : line.startsWith('+')
                ? { kind: 'add', text: line.slice(1) }
                : { kind: 'context', text: line },
          ),
        ];
  hunks.forEach((lines, hunkIndex) => {
    if (hunkIndex > 0) rows.push({ separator: '...' });
    let at = 0;
    while (at < lines.length) {
      const line = lines[at]!;
      if (line.kind === 'context') {
        const text = expandTabs(line.text);
        rows.push({
          kind: 'context',
          fileIndex,
          oldIndex: oldSide.push(text) - 1,
          newIndex: newSide.push(text) - 1,
          oldWords: plainSegments(text),
          newWords: plainSegments(text),
          ...(line.oldNo === undefined ? {} : { oldNo: line.oldNo }),
          ...(line.newNo === undefined ? {} : { newNo: line.newNo }),
        });
        at += 1;
        continue;
      }
      const removed: PatchLine[] = [];
      while (at < lines.length && lines[at]!.kind === 'del') removed.push(lines[at++]!);
      const added: PatchLine[] = [];
      while (at < lines.length && lines[at]!.kind === 'add') added.push(lines[at++]!);
      const oldTexts = removed.map((item) => expandTabs(item.text));
      const newTexts = added.map((item) => expandTabs(item.text));
      const pairs: [number, number][] =
        oldTexts.length === newTexts.length
          ? oldTexts.map((_, index) => [index, index] as [number, number])
          : lcsPairs(oldTexts, newTexts);
      const events: { kind: 'del' | 'add' | 'change'; o?: number; a?: number }[] = [];
      let oi = 0;
      let ai = 0;
      for (const [o, a] of pairs) {
        while (oi < o) events.push({ kind: 'del', o: oi++ });
        while (ai < a) events.push({ kind: 'add', a: ai++ });
        events.push({ kind: 'change', o: oi++, a: ai++ });
      }
      while (oi < oldTexts.length) events.push({ kind: 'del', o: oi++ });
      while (ai < newTexts.length) events.push({ kind: 'add', a: ai++ });
      for (const event of events) {
        const oldNo = event.o === undefined ? undefined : removed[event.o]!.oldNo;
        const newNo = event.a === undefined ? undefined : added[event.a]!.newNo;
        const numbers = {
          ...(oldNo === undefined ? {} : { oldNo }),
          ...(newNo === undefined ? {} : { newNo }),
        };
        if (event.kind === 'change') {
          const segments = wordSegments(oldTexts[event.o!]!, newTexts[event.a!]!);
          rows.push({
            kind: 'change',
            fileIndex,
            oldIndex: oldSide.push(oldTexts[event.o!]!) - 1,
            newIndex: newSide.push(newTexts[event.a!]!) - 1,
            oldWords: segments.old,
            newWords: segments.new,
            ...numbers,
          });
        } else if (event.kind === 'del') {
          rows.push({
            kind: 'del',
            fileIndex,
            oldIndex: oldSide.push(oldTexts[event.o!]!) - 1,
            oldWords: plainSegments(oldTexts[event.o!]!),
            ...numbers,
          });
        } else {
          rows.push({
            kind: 'add',
            fileIndex,
            newIndex: newSide.push(newTexts[event.a!]!) - 1,
            newWords: plainSegments(newTexts[event.a!]!),
            ...numbers,
          });
        }
      }
    }
  });
  return { rows, oldSide, newSide };
}

// --- 可视行 ------------------------------------------------------------

/** 展开的正文遍历一个有界的 VISUAL 行窗口——统一正文
 *  400 行窗口的双窗格对应物。它限制的是 PAINTED 行，而不是工作量：
 *  每个显示行在每帧仍会换行（每次渲染 O(body)）。跨越
 *  窗口边缘的行会在该处截断，因此绘制的正文永远不会
 *  超出窗口；该边缘之上的行完整绘制。 */
const VERBOSE_VISUAL_ROW_WINDOW = 400;

/** 一个带样式的字素：换行可在其间切割的最小单位。 */
interface StyledGrapheme {
  readonly text: string;
  readonly changed: boolean;
  readonly color?: string;
}

/** 将带样式的 run 展平为带样式的字素，对拼接后的整行进行分段。
 *
 *  按码元切分 run 会拆散代理对或组合序列，
 *  因此换行改为按字素遍历。单独对每个 run 分段也不够：
 *  词级 diff 按码点切分非拉丁文本（jsdiff 的
 *  `extendedWordChars` 只覆盖 Latin-1 / Latin Extended），
 *  因此被修改的家族 emoji 或被编辑的组合标记会留下
 *  在单个字素簇内部结束的 run——ZWJ 或重音落在下一个 run 中。
 *  对展平后的文本分段可重新合并该簇；每个字素保留
 *  其首个码元所属 run 的样式。 */
function graphemes(segments: readonly Segment[]): StyledGrapheme[] {
  if (segments.length === 0) return [];
  const text = segments.map((segment) => segment.text).join('');
  // 每个 UTF-16 码元一个样式槽：Intl.Segmenter 报告的是码元
  // 索引，因此这将簇映射回它起始于的文本段。
  const styles = new Array<Segment>(text.length);
  let at = 0;
  for (const segment of segments) {
    for (let index = 0; index < segment.text.length; index++) styles[at + index] = segment;
    at += segment.text.length;
  }
  const out: StyledGrapheme[] = [];
  for (const { segment, index } of getGraphemeSegmenter().segment(text)) {
    const style = styles[index]!;
    out.push({ text: segment, changed: style.changed, color: style.color });
  }
  return out;
}

/** 将字素重新拼接为连续段，合并共享样式的相邻项，使
 *  换行后的行绘制出与未换行时相同的连续段。 */
function toSegments(line: readonly StyledGrapheme[]): Segment[] {
  const out: Segment[] = [];
  for (const grapheme of line) {
    const last = out[out.length - 1];
    if (last !== undefined && last.changed === grapheme.changed && last.color === grapheme.color) {
      out[out.length - 1] = {
        text: last.text + grapheme.text,
        changed: last.changed,
        color: last.color,
      };
    } else {
      out.push({ text: grapheme.text, changed: grapheme.changed, color: grapheme.color });
    }
  }
  return out;
}

/**
 * 将一条逻辑行拆分为宽度不超过 `budget` 显示
 * 单元的视觉行。一行优先在能放下的最后一个空格处结束，
 * 因此普通文本在单词间换行，只有不可断开的
 * 连续串（URL、压缩后的行）才会在单词中间截断。换行处的空格保留在
 * 其结束行的末尾，因此连接各行可精确还原输入。
 *
 * 空源文本仍占用一行；只有缺失的一侧才没有行。
 */
function wrapSegments(segments: readonly Segment[], budget: number): Segment[][] {
  const all = graphemes(segments);
  const rows: Segment[][] = [];
  let start = 0;
  while (start < all.length) {
    let width = 0;
    let end = start;
    /** 恰好越过本行能容纳的最后一个空格的排他索引。 */
    let breakAt = -1;
    while (end < all.length) {
      const grapheme = all[end]!;
      const graphemeWidth = stringWidth(grapheme.text);
      // 单个字素比整个预算还宽时仍必须落地
      // 某处：它保留自己的一行，而不是消失。
      if (width + graphemeWidth > budget && end > start) break;
      width += graphemeWidth;
      end += 1;
      if (/^\s+$/u.test(grapheme.text) && end < all.length) breakAt = end;
    }
    if (end < all.length && breakAt > start) end = breakAt;
    rows.push(toSegments(all.slice(start, end)));
    start = end;
  }
  return rows.length > 0 ? rows : [[]];
}

/** 渲染器的 `truncate` 会丢弃窗格行的多少个字素。它只截断
 *  宽度超过所给列数的行（`src/ink/wrap-text.ts`
 *  在文本能放下时原样返回）；一旦确实截断，它会用其中一列
 *  放置 `…`，并保留 `budget - 1` 个单元的文本。这个 "-1" 是
 *  渲染器的，不是本文件的——因此完整放进预算的行
 *  不会丢失任何内容。 */
function clippedGraphemes(segments: readonly Segment[] | undefined, budget: number): number {
  if (segments === undefined) return 0;
  const all = graphemes(segments);
  const widths = all.map((grapheme) => stringWidth(grapheme.text));
  if (widths.reduce((total, width) => total + width, 0) <= budget) return 0;
  const fits = budget - 1;
  let width = 0;
  let visible = 0;
  while (visible < all.length) {
    const next = width + widths[visible]!;
    if (next > fits) break;
    width = next;
    visible += 1;
  }
  return all.length - visible;
}

/** 一组绘制的终端行：一个分隔符，或一个逻辑行以及
 *  两个窗格为其绘制的可视行（`height` = 较高的窗格，因此
 *  两者都不会超前）。 */
type PaintPlan =
  | { readonly separator: string }
  | {
      readonly singleSide: 'old' | 'new' | undefined;
      readonly paneWidth: number;
      readonly leftPrefix: string;
      readonly rightPrefix: string;
      readonly leftRows: readonly (readonly Segment[])[];
      readonly rightRows: readonly (readonly Segment[])[];
      readonly leftKind: DiffRow['kind'];
      readonly rightKind: DiffRow['kind'];
      readonly height: number;
    };

// --- 渲染 --------------------------------------------------------------

/** 一个已绘制行的边栏文本：只有状态标记，或
 *  右对齐的真实行号加上标记（补丁 diff）。新侧窗格保留
 *  旧侧窗格空置的前导单元格，使两列文本
 *  距离各自分隔线的起点相同；边栏与文本之间的
 *  单格间隙由调用方负责。 */
function gutterText(
  kind: DiffRow['kind'],
  tone: 'old' | 'new',
  lineNo: number | undefined,
  hasContent: boolean,
  lineNoWidth: number,
): string {
  // 使用状态槽位而不是行号：此视图不消费
  // 可选的 oldStart/newStart 偏移，而虚构的数字会误导
  // （issue #250, P2-3）。
  const marker = kind === 'context' ? ' ' : tone === 'old' ? '-' : '+';
  const numbered =
    lineNoWidth > 0
      ? `${(lineNo === undefined || !hasContent ? '' : String(lineNo)).padStart(lineNoWidth)} ${marker}`
      : marker;
  return tone === 'new' ? ` ${numbered}` : numbered;
}

/** 一个终端行中的一个窗格。`prefix` 是已填充到
 *  最终宽度的边栏 —— 折行行的续行用空格重复该宽度，
 *  使其文本与上一行对齐。当此窗格在此处无内容可绘制时
 *  （空白侧，或折行较短），`segments` 为 undefined。 */
function PaneLine({
  segments,
  prefix,
  kind,
  width,
  tone,
  toolBackground,
  paneId,
  padding,
  continuation,
}: {
  readonly padding: boolean;
  readonly paneId: string;
  readonly continuation?: number;
  readonly segments: readonly Segment[] | undefined;
  readonly prefix: string;
  readonly kind: DiffRow['kind'];
  readonly width: number;
  readonly tone: 'old' | 'new';
  readonly toolBackground: ToolBackground;
}): React.ReactNode {
  const ordinaryBackground =
    toolBackground === 'subtle'
      ? 'toolCardBackgroundDim'
      : toolBackground === 'strong'
        ? 'toolCardBackground'
        : undefined;
  // 新增/删除保留其语义色调；未变更和空面板
  // 继承已配置的普通工具卡片表面。
  const backgroundColor =
    kind === 'context'
      ? ordinaryBackground
      : tone === 'old'
        ? 'diffRemovedDimmed'
        : 'diffAddedDimmed';
  const wordColor = tone === 'old' ? 'diffRemovedWord' : 'diffAddedWord';
  return (
    <Box
      width={width}
      flexShrink={0}
      backgroundColor={backgroundColor}
      selectionPane={paneId}
      noSelect={padding}
      softWrapContinuation={continuation}
    >
      <Box noSelect>
        <Text dimColor backgroundColor={backgroundColor}>
          {prefix}
        </Text>
      </Box>
      {segments === undefined ? (
        <Text backgroundColor={backgroundColor}> </Text>
      ) : (
        // 每个绘制的行都预先按窗格的文本预算测量，因此
        // 此截断从不触发——它只保证该行保持单
        // 如果预算与渲染器不一致，终端行。
        <Text wrap="truncate" backgroundColor={backgroundColor}>
          {segments.map((segment, index) =>
            segment.changed ? (
              <Text key={index} color={wordColor} bold backgroundColor={backgroundColor}>
                {segment.text}
              </Text>
            ) : (
              <Text
                key={index}
                color={segment.color as Color | undefined}
                backgroundColor={backgroundColor}
              >
                {segment.text}
              </Text>
            ),
          )}
        </Text>
      )}
    </Box>
  );
}

export function SplitDiffView({
  diffs,
  width,
  maxRows,
  verbose,
  toolBackground = 'none',
  reveal,
}: {
  readonly diffs: readonly ToolFileDiff[];
  /** 整个双窗格块可用的内容宽度（含分隔线）。 */
  readonly width: number;
  /** 非详细模式下的行预算；溢出折叠为一行提示。 */
  readonly maxRows: number;
  readonly verbose: boolean;
  readonly toolBackground?: ToolBackground;
  /**
   * 平滑流式参与（拥有此视图的卡片负责计算
   * 资格）：存在时，受限的行列表会按共享的约 30fps 节奏
   * 逐行显现，而不是作为一个块绘制。`+N
   * lines` 折叠提示始终渲染 —— 它描述的是上限，
   * 而非显现过程。
   */
  readonly reveal?: { readonly key: RevealKey };
}): React.ReactNode {
  const paneId = React.useId();
  const [hl, setHl] = React.useState<CliHighlight | null>(null);
  React.useEffect(() => {
    let mounted = true;
    void getCliHighlightPromise().then((loaded) => {
      if (mounted) setHl(loaded);
    });
    return () => {
      mounted = false;
    };
  }, []);

  const [themeName] = useTheme();
  // 已解析调色板签名：覆盖 dark→light、light→dark，以及
  // 名称从不变化处 `auto` 基线翻转（issue #250，P1-2）。
  // 按当次渲染的色板身份读，**不按名字 memo**：名字不变而色板换掉（auto 翻转、
  // 运行时同名重注册）时，按名字缓存会让签名一直算出旧值。
  const syntaxTheme = getTheme(themeName);
  const themeSig = React.useMemo(() => syntaxThemeSignature(syntaxTheme), [syntaxTheme]);

  // 对齐仅基于文本并在样式处理之前封顶：高亮器和
  // 词级 diff 工作只落在可见切片上（issue #250、P2-8）。
  const rows: (DiffRow | { readonly separator: string })[] = [];
  /** Patch 文件：其两侧文本（语法查找）及行号栏宽度。 */
  const patchFiles = new Map<
    number,
    { readonly old: string; readonly next: string; readonly lineNoWidth: number }
  >();
  let prevPath: string | undefined;
  diffs.forEach((diff, fileIndex) => {
    if (isPatchDiff(diff)) {
      const parsed = parseFilePatch(diff);
      rows.push({ separator: patchHeaderText(patchHeader(diff, parsed, diffs.length > 1)) });
      const aligned = alignPatchFile(fileIndex, parsed);
      rows.push(...aligned.rows);
      patchFiles.set(fileIndex, {
        old: aligned.oldSide.join('\n'),
        next: aligned.newSide.join('\n'),
        lineNoWidth: parsed.raw === undefined ? String(parsed.maxLineNo).length : 0,
      });
      prevPath = diff.path;
      return;
    }
    if (diffs.length > 1) {
      if (diff.path !== prevPath) rows.push({ separator: diff.path });
      else rows.push({ separator: '...' });
    }
    prevPath = diff.path;
    rows.push(...alignFileDiff(fileIndex, diff.oldText, diff.newText));
  });

  // 在折叠之前，根据每个文件的完整对齐确定其两侧
  // 或平滑显示可能隐藏对侧并让布局跳动。
  const oldFiles = new Set<number>();
  const newFiles = new Set<number>();
  for (const row of rows) {
    if ('separator' in row) continue;
    if (row.oldIndex !== undefined) oldFiles.add(row.fileIndex);
    if (row.newIndex !== undefined) newFiles.add(row.fileIndex);
  }

  const totalRows = rows.length;
  const capped = verbose || totalRows <= maxRows || totalRows - maxRows === 1;
  const visible = capped ? rows : rows.slice(0, maxRows);
  const hidden = totalRows - visible.length;
  // 平滑揭示读取发生在渲染期间（所属卡片订阅
  // 调度器的版本，因此它的重新渲染也会驱动此视图）。
  const revealedRows =
    reveal !== undefined
      ? revealLinesOf(reveal.key, visible.length, { enabled: true, active: true })
      : visible.length;
  const shown = revealedRows >= visible.length ? visible : visible.slice(0, revealedRows);

  const paneWidth = Math.max(20, Math.floor((width - 1) / 2));
  const blockWidth = Math.max(width, paneWidth * 2 + 1);

  // 每个文件的整 hunk 高亮（保留多行词法状态）；
  // 只有可见行会在下方将语法运行与词标志合并。
  const fileSyntax = diffs.map((diff, fileIndex) => {
    const language =
      extname(isPatchDiff(diff) ? (diff.movePath ?? diff.path) : diff.path).replace(/^\./, '') ||
      undefined;
    const patch = patchFiles.get(fileIndex);
    if (patch !== undefined) {
      // 侧边文本已展开制表符（alignPatchFile）。
      return {
        old: highlightLines(patch.old, language, hl, syntaxTheme, themeSig),
        next: highlightLines(patch.next, language, hl, syntaxTheme, themeSig),
      };
    }
    if (isPatchDiff(diff)) return { old: undefined, next: undefined };
    return {
      old: highlightLines(expandTabs(diff.oldText ?? ''), language, hl, syntaxTheme, themeSig),
      next: highlightLines(expandTabs(diff.newText), language, hl, syntaxTheme, themeSig),
    };
  });

  // 将显示的行解析为绘制计划。折叠模式每个逻辑行绘制一个终端行
  // （#245 的高度契约）；展开模式预换行每个窗格并
  // 两个窗格都绘制较高列的行数。
  const windowLimit = verbose ? VERBOSE_VISUAL_ROW_WINDOW : Number.POSITIVE_INFINITY;
  const paint: PaintPlan[] = [];
  /** 折叠状态：渲染器在两个窗格已绘制的行上裁剪掉的
   *  字素数（0 = 未裁剪，因此无提示）。 */
  let clippedChars = 0;
  let paintedRows = 0;
  /** 整个已显示主体需要的可视行数——即窗口报告的值。 */
  let totalVisualRows = 0;

  for (const row of shown) {
    if ('separator' in row) {
      totalVisualRows += 1;
      if (paintedRows < windowLimit) {
        paint.push({ separator: row.separator });
        paintedRows += 1;
      }
      continue;
    }
    const syntax = fileSyntax[row.fileIndex];
    const oldRuns = row.oldIndex !== undefined ? syntax?.old?.[row.oldIndex] : undefined;
    const newRuns = row.newIndex !== undefined ? syntax?.next?.[row.newIndex] : undefined;
    const oldSegments =
      row.oldWords === undefined
        ? undefined
        : oldRuns !== undefined
          ? mergeRuns(oldRuns, row.oldWords)
          : row.oldWords;
    const newSegments =
      row.newWords === undefined
        ? undefined
        : newRuns !== undefined
          ? mergeRuns(newRuns, row.newWords)
          : row.newWords;
    const lineNoWidth = patchFiles.get(row.fileIndex)?.lineNoWidth ?? 0;
    // 新增行会让旧侧面板留空，反之亦然，因此空白一侧
    // 在那里绘制 "context" 色调——且由于为空，没有行号。
    const leftKind = row.kind === 'add' ? 'context' : row.kind;
    const rightKind = row.kind === 'del' ? 'context' : row.kind;
    const leftPrefix = `${gutterText(leftKind, 'old', row.oldNo, oldSegments !== undefined, lineNoWidth)} `;
    const rightPrefix = `${gutterText(rightKind, 'new', row.newNo, newSegments !== undefined, lineNoWidth)} `;
    const singleSide =
      oldFiles.has(row.fileIndex) === newFiles.has(row.fileIndex)
        ? undefined
        : oldFiles.has(row.fileIndex)
          ? 'old'
          : 'new';
    const rowPaneWidth = singleSide === undefined ? paneWidth : blockWidth;
    const leftBudget = rowPaneWidth - stringWidth(leftPrefix);
    const rightBudget = rowPaneWidth - stringWidth(rightPrefix);
    if (!verbose) {
      clippedChars += clippedGraphemes(oldSegments, leftBudget);
      clippedChars += clippedGraphemes(newSegments, rightBudget);
    }
    const leftRows =
      oldSegments === undefined
        ? []
        : verbose
          ? wrapSegments(oldSegments, leftBudget)
          : [oldSegments];
    const rightRows =
      newSegments === undefined
        ? []
        : verbose
          ? wrapSegments(newSegments, rightBudget)
          : [newSegments];
    // 两个窗格都不能抢先：下一个逻辑行开始于
    // 更高的列。两侧都没有内容的行仍会绘制一行。
    const height = Math.max(leftRows.length, rightRows.length, 1);
    totalVisualRows += height;
    if (paintedRows < windowLimit) {
      // 一个逻辑行自身没有高度限制（单个 40k 单元格
      // 会折成约 740 行），因此跨越窗口边缘的那一行是
      // 裁剪为其中剩余的行。只有最后一行会被裁剪；留下
      // paintedRows 少于 totalVisualRows 即显示窗口提示。
      const take = Math.min(height, windowLimit - paintedRows);
      paint.push({
        singleSide,
        paneWidth: rowPaneWidth,
        leftPrefix,
        rightPrefix,
        leftRows: take < height ? leftRows.slice(0, take) : leftRows,
        rightRows: take < height ? rightRows.slice(0, take) : rightRows,
        leftKind,
        rightKind,
        height: take,
      });
      paintedRows += take;
    }
  }

  return (
    <Box flexDirection="column" width={blockWidth}>
      {paint.map((plan, index) => {
        if ('separator' in plan) {
          return (
            <Box key={index} width={blockWidth}>
              <Text dimColor wrap="truncate">
                {plan.separator === '...' ? '...' : `  ${plan.separator}`}
              </Text>
            </Box>
          );
        }
        const leftPad = ' '.repeat(stringWidth(plan.leftPrefix));
        const rightPad = ' '.repeat(stringWidth(plan.rightPrefix));
        return Array.from({ length: plan.height }, (_, visual) => (
          <Box key={`${index}-${visual}`} flexDirection="row">
            {plan.singleSide !== 'new' && (
              <PaneLine
                padding={plan.leftRows[visual] === undefined}
                paneId={paneId + '-old'}
                continuation={
                  visual > 0 && plan.leftRows[visual] !== undefined
                    ? stringWidth(plan.leftPrefix) +
                      stringWidth(plan.leftRows[visual - 1]!.map((s) => s.text).join(''))
                    : undefined
                }
                segments={plan.leftRows[visual]}
                prefix={visual === 0 ? plan.leftPrefix : leftPad}
                kind={plan.leftKind}
                tone="old"
                width={plan.paneWidth}
                toolBackground={toolBackground}
              />
            )}
            {plan.singleSide === undefined && (
              <Box width={1} flexShrink={0} noSelect>
                <Text dimColor>│</Text>
              </Box>
            )}
            {plan.singleSide !== 'old' && (
              <PaneLine
                padding={plan.rightRows[visual] === undefined}
                paneId={paneId + '-new'}
                continuation={
                  visual > 0 && plan.rightRows[visual] !== undefined
                    ? stringWidth(plan.rightPrefix) +
                      stringWidth(plan.rightRows[visual - 1]!.map((s) => s.text).join(''))
                    : undefined
                }
                segments={plan.rightRows[visual]}
                prefix={visual === 0 ? plan.rightPrefix : rightPad}
                kind={plan.rightKind}
                tone="new"
                width={plan.paneWidth}
                toolBackground={toolBackground}
              />
            )}
          </Box>
        ));
      })}
      {hidden > 0 && (
        <Text dimColor>
          {t('lines-folded-expand', { n: hidden, key: primaryComboString('transcript') })}
        </Text>
      )}
      {clippedChars > 0 && (
        <Text dimColor>
          {t('tool-card-lines-hidden', {
            parts: t('tool-card-chars-unit', { n: clippedChars }),
            key: primaryComboString('transcript'),
          })}
        </Text>
      )}
      {paintedRows < totalVisualRows && (
        <Text dimColor>
          {t('tool-card-window-shown-wrapped', { shown: paintedRows, total: totalVisualRows })}
        </Text>
      )}
    </Box>
  );
}
