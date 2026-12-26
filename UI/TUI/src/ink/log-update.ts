// UI/TUI/src/ink/log-update.ts
import { type AnsiCode, ansiCodesToString } from '@alcalzone/ansi-tokenize';

import { logForDebugging } from '../lib/debug';
import type { Diff, FlickerReason, Frame } from './frame';
import type { Point } from './layout/geometry';
import { unionRect } from './layout/geometry';
import {
  type Cell,
  cellAt,
  CellWidth,
  charInCellAt,
  diffEach,
  type Hyperlink,
  isEmptyCellAt,
  type Screen,
  shiftRows,
  type StylePool,
  transitionAnsiCodes,
  visibleCellAtIndex,
} from './screen';
import { zeroWidthSteps } from './string-width';
import { isJetBrainsIdeTerminal } from './terminal';
import {
  CURSOR_HOME,
  cursorDown,
  cursorUp,
  eraseToEndOfScreen,
  RESET_SCROLL_REGION,
  scrollDown as csiScrollDown,
  scrollUp as csiScrollUp,
  setScrollRegion,
  SGR_RESET,
} from './termio/csi';
import { link as oscLink, LINK_END } from './termio/osc';

type State = {
  previousOutput: string;
  /** 一次性：下一个主屏幕帧从物理光标位置重绘整个视口，
   *  而不是做差异比较。见
   *  requestViewportReanchor。 */
  reanchorPending: boolean;
  /** 当前帧中实时副本位于终端滚动缓冲区中的行（由 shrinkAnchoredRepaint
   *  设置）：diff 循环的 viewportY 必须跳过它们，且每个基于高度的偏移都要
   *  向下移动该数量。调整大小的重置会清除它（重新对齐）。 */
  anchoredPad: number;
};

type Options = {
  isTTY: boolean;
  stylePool: StylePool;
};

const CARRIAGE_RETURN = { type: 'carriageReturn' } as const;
const NEWLINE = { type: 'stdout', content: '\n' } as const;

function transitionHyperlink(diff: Diff, current: Hyperlink, target: Hyperlink): Hyperlink {
  if (current !== target) {
    diff.push({ type: 'hyperlink', uri: target ?? '' });
    return target;
  }
  return current;
}

function transitionStyle(
  diff: Diff,
  stylePool: StylePool,
  currentId: number,
  targetId: number,
): number {
  const str = stylePool.transition(currentId, targetId);
  if (str.length > 0) {
    diff.push({ type: 'styleStr', str });
  }
  return targetId;
}

function fullResetSequence_CAUSES_FLICKER(
  frame: Frame,
  reason: FlickerReason,
  stylePool: StylePool,
  debug?: { triggerY: number; prevLine: string; nextLine: string },
): Diff {
  // clearTerminal 之后视口为空，光标位于 (0, 0)，因此
  // 这会从顶部向下绘制——因此必须只绘制
  // 适配。此处的每一行都以 CR+LF 结尾，视口底部行保留
  // 用于光标停放，因此最多 viewportHeight-1 行内容可以
  // 落在其上方。无论怎样绘制整帧，一旦
  // 帧与视口等高：末尾的 CR+LF 在
  // 底行，终端就会滚动，而帧的最后一行——状态
  // 提示，始终是主屏幕的最后一行——被带出底部。
  // 变窄的尺寸调整才会使帧达到全高（内容换行
  // 到更多行而总行数不变），这就是为什么该方向
  // 丢失了底部行，而加宽从未如此。
  //
  // 改为绘制帧尾部，可保持与就地绘制相同的最终状态
  // 视口重绘文档所述——帧行 [H-contentRows, H) 在屏幕上，带
  // 光标停放在它们最后一行的下一行——因此下一帧的
  // 簿记无需为经过重置而做特殊处理。
  const height = frame.screen.height;
  const contentRows = Math.min(height, Math.max(1, frame.viewport.height - 1));
  const startY = height - contentRows;
  // 比视口矮的帧锚定在底部，而非顶部：
  // 填充其上方的行，使其尾部结束于光标停驻行。将其绘制
  // 从视口顶部开始会把编辑器/状态块搁在上半部分
  // 并在下方留空行，帧能容纳时没有任何东西重新锚定它（
  // 稳态 diff 此时不发出 LF）—— issue #1919。
  const blankBand = Math.max(0, frame.viewport.height - 1 - contentRows);
  const anchor: Diff = blankBand > 0 ? [{ type: 'stdout', content: cursorDown(blankBand) }] : [];
  const screen = new VirtualScreen({ x: 0, y: startY }, frame.viewport.width);
  renderFrameSlice(screen, frame, startY, height, stylePool, false);
  return [{ type: 'clearTerminal', reason, debug }, ...anchor, ...screen.diff];
}

/**
 * 收缩适配帧的锚定尾部重绘——修复重复开屏标题/重复对话记录这一家族问题。
 * 当增长把帧行推入终端回滚缓冲区，随后收缩又把帧拉回视口下方时，
 * 从视口顶部重绘整个（较短的）帧会重新打印那些原件已在回滚缓冲区中的行——
 * 用户向上滚动就会看到每个收缩前的行出现两次。
 *
 * 两种布局，由内容决定：
 *  - 新帧的顶部行与上一帧相比未变（常见的小幅收缩——折叠、spinner 卸载）：
 *    这些行已经存在于回滚缓冲区并保留原件。原地擦除视口（不用 2J——不改历史），
 *    并仅重绘发生变化的尾部，从视口顶部开始，使其第一行紧接在回滚缓冲区最深行
 *    之下，帧无缝延续对话记录。留在回滚缓冲区中的 `skip` 行被记录为
 *    `anchoredPad`，使后续帧的 viewportY 计算跳过它们，相对寻址保持一致。
 *  - 帧的顶部内容发生变化（面板折叠，38 行 → 2）：回滚缓冲区中没有任何内容
 *    代表新帧——将整个短帧底部锚定重绘，与全新渲染一致（collapse-shrink 的
 *    约定），pad 为 0。
 */
function shrinkAnchoredRepaint(
  prev: Frame,
  next: Frame,
  stylePool: StylePool,
  scrollbackRows: number,
): { patches: Diff; anchoredPad: number } {
  // 接缝检查，而不是前缀相等：回滚区最深的一行（旧行
  // skip-1）正好位于我们即将绘制的区域上方——如果它
  // 等于新帧同索引处的行，则该帧的谱系是
  // 完好（收缩从底部区域移除了行），且
  // 回滚区原始内容保持权威。易变的顶部行（
  // 状态头的滴答计数器）无关紧要——只有接缝重要。
  // 向下调整 skip 直到接缝匹配；0 表示帧的顶部
  // 内容变化（塌缩的面板）且整个短帧获得一个
  // 改为底部锚定的重绘。
  const width = Math.min(prev.screen.width, next.screen.width);
  const rowsDiffer = (y: number): boolean => {
    if (y >= prev.screen.height || y >= next.screen.height) return true;
    const po = y * prev.screen.width * 2;
    const no = y * next.screen.width * 2;
    for (let x = 0; x < width * 2; x++) {
      if (prev.screen.cells[po + x] !== next.screen.cells[no + x]) return true;
    }
    return false;
  };
  let skip = Math.min(scrollbackRows, next.screen.height);
  while (skip > 0 && rowsDiffer(skip - 1)) skip -= 1;

  const viewportHeight = prev.viewport.height;
  const height = next.screen.height;
  if (skip <= 0) {
    // 锚定在视口底部的整帧重绘——全新渲染的
    // 适合的帧的布局。填充前导行可让短帧
    // 在驻留行上，而不是把它滞留在视口顶部（#1919）。
    const contentRows = Math.min(height, Math.max(1, viewportHeight - 1));
    const startY = height - contentRows;
    const blankBand = Math.max(0, viewportHeight - 1 - contentRows);
    const anchor =
      CURSOR_HOME + eraseToEndOfScreen() + (blankBand > 0 ? cursorDown(blankBand) : '');
    const screen = new VirtualScreen({ x: 0, y: startY }, next.viewport.width);
    renderFrameSlice(screen, next, startY, height, stylePool, false);
    return { patches: [{ type: 'stdout', content: anchor }, ...screen.diff], anchoredPad: 0 };
  }

  const rowsToPaint = Math.max(1, Math.min(height, viewportHeight - 1, height - skip));
  const startY = height - rowsToPaint;
  // 将尾部紧贴视口顶部绘制：帧行 `skip`（第一个
  // 没有 scrollback 原始行的行）直接落在 scrollback 的
  // 最深的行。改为将尾部底部对齐会制造一条空白带
  // 它们之间，这就是窄尺寸调整间隙：一个适合
  // 视口没有行滞留在回滚缓冲区中，因此该带完全是空洞
  // 位于记录内容与固定在附近的最后一行（状态提示）之间
  // 视口底部。仍溢出的帧会绘制完整
  // 无论哪种方式都是视口，因此这只决定适配情况。
  const anchor = CURSOR_HOME + eraseToEndOfScreen();
  const screen = new VirtualScreen({ x: 0, y: startY }, next.viewport.width);
  renderFrameSlice(screen, next, startY, height, stylePool, false);
  return {
    patches: [{ type: 'stdout', content: anchor }, ...screen.diff],
    // 上限为 height-1：匹配非常短帧每一行的接缝
    // 不得将整个帧标记为回滚区——最后一行（
    // 输入区域）保持活动且可重绘。
    anchoredPad: Math.min(skip, height - 1),
  };
}

/**
 * 原地重绘可见视口——主屏收缩恢复，替代 fullResetSequence 的 clearTerminal +
 * 整帧重印。
 *
 * 前置条件（由调用方保证）：光标停在物理底行（渲染器在每个主屏帧都固定
 * cursor.y = screen.height），因此视口顶部恰好在上方 viewportHeight-1 行处。
 * 走到那里，擦除到屏幕末尾，然后把帧的尾部直接重绘进视口。没有任何滚动：
 * 没有行被推入（WT 语义）或剪出（xterm.js 语义）终端回滚，因此每个回合都会
 * 触发的收缩帧——思考折叠、回合结束时卸载的 spinner/esc 提示行、流式
 * markdown 重排——不再每回合向用户的滚动历史沉积一份完整的过期 UI 副本
 * （issues #38 #39 #19）。
 *
 * 帧行记账保持稳态公式：重绘在视口上留下帧行 [H-min(H,V-1), H)，光标位于
 * 物理底行的帧行 H 处——正是 viewportY 推导的映射（当 H >= V 时视口顶部 =
 * H-V+1），因此下一帧无需特殊处理。代价是每个收缩帧一次 O(viewport) 单元格，
 * 远低于它所替代的 fullReset 路径（整帧 + 10000 行滚动）。
 *
 * 也被视口重新锚定（requestViewportReanchor）复用，此时光标可能并不恰好
 * 停在驻留行——第三方写入把它留在了底部区域的某处。CR + cursorUp(V-1) 仍
 * 会落到视口顶部，因为 CUU 在顶部边距处钳制，所以重绘能从任何底部区域的
 * 起点重新同步映射。（在旧版 conhost 上钳制反而可能拖拽视口——见
 * hasCursorUpViewportYankBug——但仅在光标起始于底行之上时发生，而没有任何
 * 已知写入者会产生这种情况。）
 */
function repaintViewportInPlace(prev: Frame, next: Frame, stylePool: StylePool): Diff {
  return viewportRepaintPatches(prev, next, stylePool, false, 'viewport-bottom');
}

/**
 * 原地重写可见视口、然后自上而下绘制帧尾的补丁。
 * 布局原理见 repaintViewportInPlace。
 *
 * 当这些补丁被追加到增量 diff（而非作为整帧）时，
 * 增量写入可能留下未闭合的 SGR 样式和/或
 * OSC 8 超链接；此时 `resetPrefix` 会前置 SGR_RESET + link('')
 * 使 ED0 BCE 填充和切片的样式/超链接过渡从
 * 干净状态开始。在该路径中物理光标位于帧末，因此
 * 短帧只需上移其可见行数。上移 V-1 行
 * 会在终端顶部被截断，擦除应用程序上方的 shell 历史，
 * 并把应用程序搬到视口顶部。
 */
function viewportRepaintPatches(
  prev: Frame,
  next: Frame,
  stylePool: StylePool,
  resetPrefix: boolean,
  origin: 'viewport-bottom' | 'frame-end',
): Diff {
  const viewportHeight = prev.viewport.height;
  const height = next.screen.height;
  // 视口底部行保留给光标停驻；内容
  // 在其上方最多占据 viewportHeight-1 行（与……相同的拆分
  // 稳态，此时停放 LF 会在帧下方一行实体化）。
  const contentRows = Math.min(height, viewportHeight - 1);
  const startY = height - contentRows;
  // 视口恢复会将短帧底部锚定：填充前导行，以便
  // 帧尾部落在光标停放行（issue #1919）。从
  // 视口顶部会让 composer/状态块滞留在上方
  // 一半，下方是空白行，且之后的帧不会重新锚定它。
  // 追加帧的重绘则从其自身末尾开始；此处的填充
  // 会把应用从它前面的 shell 行移开。
  const blankBand =
    origin === 'viewport-bottom' ? Math.max(0, viewportHeight - 1 - contentRows) : 0;
  // 视口恢复使用 CSI H 锚定，而不是相对
  // 光标上移遍历。相对形式假设物理光标位于
  // 正好在驻留行上——这个假设在终端……之后会失效
  // 重排（宽度变化会重新折行回滚缓冲区，使缓冲区/游标的
  // 记账偏移一两行）。过冲的光标上移会落在上方，即
  // 视口顶部，随后的擦除+重绘会写入一份完整的 UI 副本
  // 到回滚缓冲区中（重复历史报告）。CSI H 具有绝对
  // 语义——它总是落在当前视口的左上角——因此
  // 重绘无论光标如何漂移都绝不会越过进入回滚缓冲区。
  // 从那里向下擦除（BCE 填充——SGR 重置保证默认
  // 背景）。擦除还会置空停放行，因此没有过期
  // 提示符/状态像素在短内容下方保留。
  // 追加的 JediTerm 重写具有已知的帧尾光标，且只拥有
  // 应用的各行。按 contentRows 回退可保留 shell 输出
  // 短帧上方；CSI H + ED0 会擦除那些无关的行。
  const position = origin === 'frame-end' ? '\r' + cursorUp(contentRows) : CURSOR_HOME;
  const anchor =
    (resetPrefix ? SGR_RESET + LINK_END : '') +
    position +
    eraseToEndOfScreen() +
    (blankBand > 0 ? cursorDown(blankBand) : '');
  const screen = new VirtualScreen({ x: 0, y: startY }, next.viewport.width);
  renderFrameSlice(screen, next, startY, height, stylePool, false);
  return [{ type: 'stdout', content: anchor }, ...screen.diff];
}

/**
 * 渲染帧屏幕的一段行。
 * 每行渲染后跟一个换行。光标结束于 (0, endY)。
 */
function renderFrameSlice(
  screen: VirtualScreen,
  frame: Frame,
  startY: number,
  endY: number,
  stylePool: StylePool,
  /**
   * 为 false 时（重绘 / 完整重置路径），用 CR + cursor-down
   * 而非裸 LF 前进行。重绘恰好从视口顶部开始绘制一视口的行；
   * 在底行上多余的 LF 会滚动终端，把刚绘制的行的一份
   * 副本推入回滚区，而光标簿记从未考虑这一点——
   * 之后每次相对移动都会偏移落位，把内容写入历史
   * （向上滚动时出现重复的对话记录行）。cursor-down
   * 在底部边距处钳制而不会滚动，因此物理光标
   * 恰好停留在模型预期的位置。
   */
  allowScroll = true,
): VirtualScreen {
  let currentStyleId = stylePool.none;
  let currentHyperlink: Hyperlink = undefined;
  // 跟踪本行最后一个已渲染单元格的 styleId（无则为 -1）。
  // 传给 visibleCellAtIndex 以启用仅前景色的空格优化。
  let lastRenderedStyleId = -1;

  const riskyRows = riskyRowCapacity(frame.screen);
  const { width: screenWidth, cells, charPool, hyperlinkPool } = frame.screen;

  let index = startY * screenWidth;
  for (let y = startY; y < endY; y += 1) {
    // 将光标推进到该行。启用 allowScroll 时，使用 LF（而非 CSI CUD /
    // 光标下移）：CSI CUD 停在视口底部边距，无法
    // 滚动，但 LF 会滚动视口以创建新行。没有它，
    // 当光标位于视口底部时，moveCursorTo 的
    // cursor-down 静默失败，造成永久的差一
    // 在虚拟光标与真实终端光标之间。
    if (screen.cursor.y < y) {
      const rowsToAdvance = y - screen.cursor.y;
      if (allowScroll) {
        screen.txn((prev) => {
          const patches: Diff = new Array<Diff[number]>(1 + rowsToAdvance);
          patches[0] = CARRIAGE_RETURN;
          for (let i = 0; i < rowsToAdvance; i++) {
            patches[1 + i] = NEWLINE;
          }
          return [patches, { dx: -prev.x, dy: rowsToAdvance }];
        });
      } else {
        screen.txn((prev) => [
          [CARRIAGE_RETURN, { type: 'cursorMove', x: 0, y: rowsToAdvance }],
          { dx: -prev.x, dy: rowsToAdvance },
        ]);
      }
    }
    // 每行开始时重置 —— 尚未渲染任何单元格
    lastRenderedStyleId = -1;

    const riskyCapacity = riskyRows.get(y);
    if (riskyCapacity !== undefined) {
      // 含零宽/组合簇的行：ConPTY 行内坐标整体偏移，改成从第 0 列顺序输出到容量上限。
      moveCursorTo(screen, 0, y);
      const state = paintRiskyRow(
        screen,
        frame,
        y,
        riskyCapacity,
        stylePool,
        currentStyleId,
        currentHyperlink,
        false,
      );
      currentStyleId = state.styleId;
      currentHyperlink = state.hyperlink;
      index += screenWidth;
    } else {
      for (let x = 0; x < screenWidth; x += 1, index += 1) {
        // 跳过间隔、无样式空单元格，以及仅前景色样式的空格，这些
        // 匹配最后渲染的样式（因为 cursor-forward 产生相同的
        // 视觉结果）。visibleCellAtIndex 在内部处理该优化
        // 以避免为跳过的单元格分配 Cell 对象。
        const cell = visibleCellAtIndex(cells, charPool, hyperlinkPool, index, lastRenderedStyleId);
        if (!cell) {
          continue;
        }

        moveCursorTo(screen, x, y);

        // 处理超链接
        const targetHyperlink = cell.hyperlink;
        currentHyperlink = transitionHyperlink(screen.diff, currentHyperlink, targetHyperlink);

        // 样式转换——缓存字符串，预热后零分配
        const styleStr = stylePool.transition(currentStyleId, cell.styleId);
        if (writeCellWithStyleStr(screen, cell, styleStr)) {
          currentStyleId = cell.styleId;
          lastRenderedStyleId = cell.styleId;
        }
      }
    }
    // 在换行前重置样式/超链接，以免背景色
    // 在终端滚动时渗入下一行。旧代码
    // 通过写入尾随无样式空格隐式重置；既然我们
    // 跳过空单元格，我们必须显式重置。
    currentStyleId = transitionStyle(screen.diff, stylePool, currentStyleId, stylePool.none);
    currentHyperlink = transitionHyperlink(screen.diff, currentHyperlink, undefined);
    // 行末使用 CR+LF（非滚动切片使用 CR+光标下移）——
    // \r 重置到第 0 列。没有 \r，终端光标会停在
    // 内容结束的任意列（由于我们跳过尾随空格，这
    // 可能位于行中）。
    if (allowScroll) {
      screen.txn((prev) => [[CARRIAGE_RETURN, NEWLINE], { dx: -prev.x, dy: 1 }]);
    } else {
      screen.txn((prev) => [
        [CARRIAGE_RETURN, { type: 'cursorMove', x: 0, y: 1 }],
        { dx: -prev.x, dy: 1 },
      ]);
    }
  }

  // 在切片末尾重置任何打开的样式/超链接
  transitionStyle(screen.diff, stylePool, currentStyleId, stylePool.none);
  transitionHyperlink(screen.diff, currentHyperlink, undefined);

  return screen;
}

type Delta = { dx: number; dy: number };

/**
 * 使用预序列化的样式转换字符串（来自 StylePool.transition）写入一个单元。
 * 内联 txn 逻辑以避免对每个单元进行闭包/元组/增量分配。
 *
 * 如果单元已写入则返回 true，若跳过则返回 false（视口边缘的宽字符）。
 * 调用方必须以此作为 currentStyleId 更新的门控——跳过时 styleStr 从未被推入，
 * 终端样式状态不变。否则更新虚拟跟踪器会使其与终端失步，
 * 下一个转换将基于幻影状态计算。
 */
function writeCellWithStyleStr(screen: VirtualScreen, cell: Cell, styleStr: string): boolean {
  const cellWidth = cell.width === CellWidth.Wide ? 2 : 1;
  const px = screen.cursor.x;
  const vw = screen.viewportWidth;

  const diff = screen.diff;

  // 跨越视口边缘的宽字符无法绘制。清除这些单元格
  // 该字形本应占据的位置，而不是留下陈旧内容来自
  // 将上一帧留在后面，并保持虚拟光标一致。
  if (cellWidth === 2 && px < vw) {
    const threshold = cell.char.length > 2 ? vw : vw + 1;
    if (px + 2 >= threshold) {
      const clearWidth = Math.min(2, vw - px);
      if (styleStr.length > 0) {
        diff.push({ type: 'styleStr', str: styleStr });
      }
      diff.push({ type: 'stdout', content: clearWidth === 2 ? '  ' : ' ' });
      screen.cursor.x = px + clearWidth;
      return true;
    }
  }

  if (styleStr.length > 0) {
    diff.push({ type: 'styleStr', str: styleStr });
  }

  const needsCompensation = cellWidth === 2 && needsWidthCompensation(cell.char);

  // 在旧 wcwidth 表的终端上，补偿后的 emoji 只会推进
  // 光标 1 列，因此下方的 CHA 跳过列 x+1 而不绘制
  // 它。先在那里写入一个带样式的空格——在正常的终端上，emoji
  // 字形（宽度 2）会无害地覆盖它；在旧终端上它会填充
  // 填补与 emoji 背景之间的空隙。同时清除 x+1 处的任何过期内容。
  // CHA 是 1 起始的，因此列 px+1（0 起始）是 CHA 目标 px+2。
  if (needsCompensation && px + 1 < vw) {
    diff.push({ type: 'cursorTo', col: px + 2 });
    diff.push({ type: 'stdout', content: ' ' });
    diff.push({ type: 'cursorTo', col: px + 1 });
  }

  diff.push({ type: 'stdout', content: cell.char });

  // 在 emoji 之后将终端光标强制移到正确列。
  if (needsCompensation) {
    diff.push({ type: 'cursorTo', col: px + cellWidth + 1 });
  }

  // 更新光标 —— 原地修改以避免分配 Point
  if (px >= vw) {
    screen.cursor.x = cellWidth;
    screen.cursor.y++;
  } else {
    screen.cursor.x = px + cellWidth;
  }
  return true;
}

function moveCursorTo(screen: VirtualScreen, targetX: number, targetY: number) {
  screen.txn((prev) => {
    const dx = targetX - prev.x;
    const dy = targetY - prev.y;
    const inPendingWrap = prev.x >= screen.viewportWidth;

    // 已经在那里（且不在待换行状态）：无需输出。没有这个
    // 对于零长度移动会返回下面的补丁，这是一个非空
    // 差异——它会在每个仅重新停放光标的帧上产生一次无内容写入
    // 光标（正是内联空闲尾部现在所做的，见 #995），并且它
    // 会破坏对最终 stdout 块做断言的测试夹具。
    if (!inPendingWrap && dx === 0 && dy === 0) return [[], { dx: 0, dy: 0 }];

    // 如果我们处于待换行状态（cursor.x >= width），使用 CR
    // 在当前行重置到第 0 列而不前进
    // 到下一行，然后发出光标移动。
    if (inPendingWrap) {
      return [[CARRIAGE_RETURN, { type: 'cursorMove', x: targetX, y: dy }], { dx, dy }];
    }

    // 移动到其他行时，使用回车符（\r）将列位置重置到
    // 先第 0 列，然后移动光标。
    if (dy !== 0) {
      return [[CARRIAGE_RETURN, { type: 'cursorMove', x: targetX, y: dy }], { dx, dy }];
    }

    // 标准同行光标移动
    return [[{ type: 'cursorMove', x: dx, y: dy }], { dx, dy }];
  });
}

/**
 * 识别终端 wcwidth 可能与 Unicode 不一致的 emoji。
 * 在字符表正确的终端上，我们发出的 CHA 是无害的空操作。
 *
 * 两类情况：
 * 1. 终端 wcwidth 表中缺失的较新 emoji（Unicode 12.0+）。
 * 2. 默认为文本形态的 emoji + VS16 (U+FE0F)：基础码点在 wcwidth 中宽度为 1，
 *    但 VS16 会触发 emoji 呈现，使其宽度变为 2。
 *    例如：⚔️ (U+2694), ☠️ (U+2620), ❤️ (U+2764)。
 */
function needsWidthCompensation(char: string): boolean {
  const cp = char.codePointAt(0);
  if (cp === undefined) return false;
  // U+1FA70-U+1FAFF：符号与象形文字扩展-A（Unicode 12.0-15.0）
  // U+1FB00-U+1FBFF：Symbols for Legacy Computing（Unicode 13.0）
  if ((cp >= 0x1fa70 && cp <= 0x1faff) || (cp >= 0x1fb00 && cp <= 0x1fbff)) {
    return true;
  }
  // 默认文本样式的 emoji 带 VS16：在多码点中扫描 U+FE0F
  // 字素。单个 BMP 字符（长度 1）以及不带 VS16 的代理对
  // 跳过此检查。VS16 (0xFE0F) 不会与代理项 (0xD800-0xDFFF) 冲突。
  if (char.length >= 2) {
    for (let i = 0; i < char.length; i++) {
      if (char.charCodeAt(i) === 0xfe0f) return true;
    }
  }
  return false;
}

class VirtualScreen {
  // 公开以便 writeCellWithStyleStr 直接修改（避免事务开销）。
  // 文件私有类 —— 不暴露到 log-update.ts 之外。
  cursor: Point;
  diff: Diff = [];

  constructor(
    origin: Point,
    readonly viewportWidth: number,
  ) {
    this.cursor = { ...origin };
  }

  txn(fn: (prev: Point) => [patches: Diff, next: Delta]): void {
    const [patches, next] = fn(this.cursor);
    for (const patch of patches) {
      this.diff.push(patch);
    }
    this.cursor.x += next.dx;
    this.cursor.y += next.dy;
  }
}

/**
 * 含零宽/组合码点簇的“risky 行”容量表：Windows ConPTY 对这类行每个码点算一列
 * 步数（屏幕单元折叠零宽符），可写单元数 = width − Σ zeroWidthSteps(cell)，行内
 * 光标坐标整体左偏。返回 row → capacity；普通帧返回空表。
 */
function riskyRowCapacity(screen: Screen): Map<number, number> {
  const risky = new Map<number, number>();
  const { width, height } = screen;
  if (width <= 0 || height <= 0) return risky;
  for (let y = 0; y < height; y++) {
    let extra = 0;
    for (let x = 0; x < width; x++) {
      const ch = charInCellAt(screen, x, y);
      if (ch !== undefined && ch.length > 1) extra += zeroWidthSteps(ch);
    }
    if (extra > 0) risky.set(y, Math.max(0, width - extra));
  }
  return risky;
}

/** 该行在两帧之间是否有差异（按打包后的 charId/样式/宽度原字比较整行）。 */
function riskyRowChanged(prev: Screen, next: Screen, y: number): boolean {
  if (y >= prev.height) return true;
  const span = Math.min(prev.width, next.width);
  const pc = prev.cells;
  const nc = next.cells;
  let pi = (y * prev.width) << 1;
  let ni = (y * next.width) << 1;
  for (let x = 0; x < span; x++, pi += 2, ni += 2) {
    if (pc[pi] !== nc[ni] || pc[pi + 1] !== nc[ni + 1]) return true;
  }
  return false;
}

/**
 * 顺序重绘一条 risky 行（调用方已把光标定位到 (0, y)）：可选先整行擦除
 * (`CSI 2K`，在 risky 行可安全清掉末列且不换行)，再从第 0 列逐格写到
 * capacity 上限；行内不插入任何 cursorMove（ConPTY 该行坐标整体偏移）。
 * @returns 更新后的样式 / 超链接跟踪值。
 */
function paintRiskyRow(
  screen: VirtualScreen,
  frame: Frame,
  y: number,
  capacity: number,
  stylePool: StylePool,
  initialStyleId: number,
  initialHyperlink: Hyperlink,
  erase: boolean,
): { styleId: number; hyperlink: Hyperlink } {
  let currentStyleId = initialStyleId;
  let currentHyperlink = initialHyperlink;
  if (erase) {
    currentStyleId = transitionStyle(screen.diff, stylePool, currentStyleId, stylePool.none);
    currentHyperlink = transitionHyperlink(screen.diff, currentHyperlink, undefined);
    screen.diff.push({ type: 'stdout', content: '\x1b[2K' });
  }
  let lastPaint = -1;
  for (let x = capacity - 1; x >= 0; x--) {
    if (!isEmptyCellAt(frame.screen, x, y)) {
      lastPaint = x;
      break;
    }
  }
  let painted = 0;
  for (let x = 0; x <= lastPaint; x++) {
    const cell = cellAt(frame.screen, x, y);
    if (cell === undefined) continue;
    if (cell.width === CellWidth.SpacerTail) continue;
    const cellWidth = cell.width === CellWidth.Wide ? 2 : 1;
    if (x + cellWidth > capacity) break;
    currentHyperlink = transitionHyperlink(screen.diff, currentHyperlink, cell.hyperlink);
    const styleStr = stylePool.transition(currentStyleId, cell.styleId);
    if (styleStr.length > 0) {
      screen.diff.push({ type: 'styleStr', str: styleStr });
      currentStyleId = cell.styleId;
    }
    screen.diff.push({ type: 'stdout', content: cell.char });
    painted = x + cellWidth;
  }
  screen.cursor.x = painted;
  screen.cursor.y = y;
  return { styleId: currentStyleId, hyperlink: currentHyperlink };
}

export class LogUpdate {
  private state: State;

  constructor(private readonly options: Options) {
    this.state = {
      previousOutput: '',
      reanchorPending: false,
      anchoredPad: 0,
    };
  }

  /**
   * 请求在下一个主屏幕帧进行一次性的视口重锚定。
   *
   * 主屏幕 diff 引擎纯粹相对于它留下光标的位置来寻址行——它没有绝对锚点，
   * 也无法察觉第三方何时移动了光标。直接写入 tty 的子进程（MCP 服务器的
   * stderr、游离的原生日志行——issue #17）会推进光标并滚动终端；此后每次
   * diff 都会偏移 N 行，使 UI 乱码（标签缺失、行移位——issue #16），
   * 直到恰好运行某次完整重绘。事后没有什么可检测的（以换行结尾的写入会把
   * 光标停回底部第 0 列，正是引擎期望的位置），因此恢复方式是盲目、幂等的
   * 重绘：从物理光标位置重建视口，无论虚拟↔物理映射漂移了多远都能重新同步。
   * 它连接到 stdin 间隔重新断言（>5s 空闲后按键）——与 tmux attach / ssh
   * 重连后重新断言 DEC 模式的触发相同。
   */
  requestViewportReanchor(): void {
    this.state.reanchorPending = true;
  }

  /**
   * 为已结束的运行渲染终端状态，用于不再支持字符串输出的流。
   * @param prevFrame - 先前渲染的帧。
   * @returns 将终端恢复到上一帧状态的补丁。
   */
  renderPreviousOutput_DEPRECATED(prevFrame: Frame): Diff {
    if (!this.options.isTTY) {
      // 不再支持非 TTY 输出（字符串输出已移除）
      return [NEWLINE];
    }
    return this.getRenderOpsForDone(prevFrame);
  }

  // 进程从挂起恢复（SIGCONT）时调用，以防覆盖终端内容
  /** 进程从挂起恢复（SIGCONT）后丢弃先前输出状态，以免终端内容被覆盖。 */
  reset(): void {
    this.state.previousOutput = '';
    // 任何锚定填充偏移均无效：下一帧从……重绘
    // 没有它时的物理光标（SIGCONT 恢复、repaint()、forceRedraw、
    // 和 alt-screen 进入都落在这里——如果不清除，……的行
    // 刚在视口顶部绘制的重绘内容会一直标记为不可达）。
    this.state.anchoredPad = 0;
  }

  private renderFullFrame(frame: Frame): Diff {
    const { screen } = frame;
    const lines: string[] = [];
    let currentStyles: AnsiCode[] = [];
    let currentHyperlink: Hyperlink = undefined;
    for (let y = 0; y < screen.height; y++) {
      let line = '';
      for (let x = 0; x < screen.width; x++) {
        const cell = cellAt(screen, x, y);
        if (cell && cell.width !== CellWidth.SpacerTail) {
          // 处理超链接转换
          if (cell.hyperlink !== currentHyperlink) {
            if (currentHyperlink !== undefined) {
              line += LINK_END;
            }
            if (cell.hyperlink !== undefined) {
              line += oscLink(cell.hyperlink);
            }
            currentHyperlink = cell.hyperlink;
          }
          const cellStyles = this.options.stylePool.get(cell.styleId);
          const styleDiff = transitionAnsiCodes(currentStyles, cellStyles);
          if (styleDiff.length > 0) {
            line += ansiCodesToString(styleDiff);
            currentStyles = cellStyles;
          }
          line += cell.char;
        }
      }
      // 在重置样式前关闭任何打开的超链接
      if (currentHyperlink !== undefined) {
        line += LINK_END;
        currentHyperlink = undefined;
      }
      // 在行尾重置样式，以免 trimEnd 留下悬空代码
      const resetCodes = transitionAnsiCodes(currentStyles, []);
      if (resetCodes.length > 0) {
        line += ansiCodesToString(resetCodes);
        currentStyles = [];
      }
      lines.push(line.trimEnd());
    }

    if (lines.length === 0) {
      return [];
    }
    return [{ type: 'stdout', content: lines.join('\n') }];
  }

  private getRenderOpsForDone(prev: Frame): Diff {
    this.state.previousOutput = '';

    if (!prev.cursor.visible) {
      return [{ type: 'cursorShow' }];
    }
    return [];
  }

  /**
   * 对比上一帧和下一帧，并生成将终端从一帧更新到
   * 另一帧的补丁。
   * @param prev - 之前渲染的帧。
   * @param next - 要渲染的帧。
   * @param altScreen - 该帧是否渲染到备用屏幕。
   * @param decstbmSafe - DECSTBM 滚动序列是否能以原子方式执行（DEC 2026 / BSU/ESU）。
   * @returns 终端写入补丁。
   */
  render(prev: Frame, next: Frame, altScreen = false, decstbmSafe = true): Diff {
    if (!this.options.isTTY) {
      return this.renderFullFrame(next);
    }

    const startTime = performance.now();
    const stylePool = this.options.stylePool;

    // 视口重绘保留一个单独的光标停放行。一个活跃的
    // 请求排队后 resize 可能移除该行；丢弃它
    // 使用本帧的尺寸，包括在 resize 提前返回之前。
    if (next.viewport.height <= 1) this.state.reanchorPending = false;

    // 由于我们假定光标位于屏幕底部，我们只需要
    // 在视口变短时清除（即光标位置漂移）
    // 或变得更窄时（且文本换行）。我们_可以_想办法
    // 不在此重置，但那会涉及预测当前布局
    // 在视口变化之后，这意味着要计算文本换行。
    // 调整大小是足够罕见的事件，实际上并不是大问题。
    if (
      next.viewport.height !== prev.viewport.height ||
      (prev.viewport.width !== 0 && next.viewport.width !== prev.viewport.width)
    ) {
      // resize 会重新对齐整个终端（重排会重绕回滚缓冲区）：
      // 上次收缩重绘的任何 anchored-pad 偏移都作废。
      // 仅高度增长也包含在内：下方的收缩分支会
      // 否则会在其几何中混合新旧视口高度。
      this.state.anchoredPad = 0;
      return fullResetSequence_CAUSES_FLICKER(next, 'resize', stylePool);
    }

    // 一次性视口重新锚定（参见 requestViewportReanchor）：重绘
    // 从物理光标位置开始整个可见窗口，对……视而不见
    // 第三方 tty 写入对它所做的任何改动。仅主屏幕——
    // 备用屏幕路径每帧已用 CSI H 自愈。检查
    // 在 resize 重置之后（后者取代它；该标志存活到
    // 下一帧（如果它有停放行），并在 DECSTBM 路径之前
    // （仅备用屏幕，因此本来就互斥）。
    if (this.state.reanchorPending && !altScreen) {
      this.state.reanchorPending = false;
      // 普通原地视口重绘，以及锚定布局（若有）
      // 被取代：pad 0。较早的修订将 pad>0 的帧路由
      // 经由 shrinkAnchoredRepaint 以保留锚定布局
      // ——经验上这偶尔会在 alt-screen 之后什么都不绘制
      // 退出时（verify-trace-scene 的 settle-gap 检查，约 15% 不稳定），而
      // 普通路径已验证稳定；带填充的重新锚定很少见
      // （稳定收缩后紧接的空闲间隙），其代价是一帧陈旧的
      // 回滚缓冲区副本，而不是丢失的绘制。
      this.state.anchoredPad = 0;
      return repaintViewportInPlace(prev, next, stylePool);
    }

    // DECSTBM 滚动优化：当 ScrollBox 的 scrollTop 变化时，
    // 用硬件滚动移动内容（CSI top;bot r + CSI n S/T）
    // 而不是重写整个滚动区域。……上的 shiftRows
    // prev.screen 模拟该偏移，使下方的 diff 循环自然
    // 只找到作为差异滚入的行。prev.screen 是
    // 即将成为 backFrame（下次渲染复用），因此修改是安全的。
    // RESET_SCROLL_REGION 后的 CURSOR_HOME 是防御性的——DECSTBM 重置
    // 按规范将光标归位，但终端实现各不相同。
    //
    // decstbmSafe：当 DECSTBM→diff 序列……时调用方传 false
    // 无法实现原子性（没有 DEC 2026 / BSU/ESU）。没有原子性，
    // 外部终端渲染中间状态——区域已滚动、
    // 边缘行尚未绘制——每帧都会出现可见的垂直跳动
    // 当 scrollTop 移动时。回退到 diff 循环会写入所有
    // 移动行：更多字节，无中间状态。next.screen 来自
    // render-node-to-output 的 blit+shift 两种方式都正确。
    let scrollPatch: Diff = [];
    if (altScreen && next.scrollHint && decstbmSafe) {
      const { top, bottom, delta } = next.scrollHint;
      if (top >= 0 && bottom < prev.screen.height && bottom < next.screen.height) {
        shiftRows(prev.screen, top, bottom, delta);
        // 硬件滚动的空白填充使用终端的当前
        // 背景（BCE）；每个帧缓冲区头部的 SGR 重置
        // （writeDiffToTerminal）在此保证默认背景，即使
        // 在截断的上一帧留下卡住的彩色 SGR 之后。
        scrollPatch = [
          {
            type: 'stdout',
            content:
              setScrollRegion(top + 1, bottom + 1) +
              (delta > 0 ? csiScrollUp(delta) : csiScrollDown(-delta)) +
              RESET_SCROLL_REGION +
              CURSOR_HOME,
          },
        ];
      }
    }

    // 我们必须使用纯相对操作来移动光标，因为
    // 我们不知道它的起点。
    //
    // 当内容高度 >= 视口高度且光标位于底部时，
    // 上一帧末尾的光标恢复导致了终端滚动。
    // viewportY 告诉我们因内容溢出而在回滚缓冲中的行数。
    // 此外，光标恢复滚动会再向回滚缓冲推入 1 行。
    // 如果任何改动涉及现在位于 scrollback 中的行，就需要 fullReset。
    //
    // 这个提前全重置检查仅适用于“稳态”（非增长）。
    // 对于增长，下方的 viewportY 计算（配合 cursorRestoreScroll
    // 改为在差异循环中捕获不可达的回滚行。
    const cursorAtBottom = prev.cursor.y >= prev.screen.height;
    const isGrowing = next.screen.height > prev.screen.height;
    // 当内容恰好填满视口（height == viewport）且
    // 光标位于底部，末尾的光标恢复 LF
    // 上一帧滚动了 1 行进入回滚缓冲区。使用 >= 来捕获这一点。
    const prevHadScrollback = cursorAtBottom && prev.screen.height >= prev.viewport.height;
    const isShrinking = next.screen.height < prev.screen.height;
    const nextFitsViewport = next.screen.height <= prev.viewport.height;

    // 当从高于视口缩小到等于或低于视口时，那些行
    // 在增长期间滚入回滚缓冲区的行会回到实时
    // 帧，因此它们的回滚快照现在是重复的（表现为
    // 第一轮之后重复的开屏标题）。使用清空终端
    // 重置，而不是原地重绘：此时 UI 的回滚缓冲区
    // 占位最多一个视口高（prev 最多超出一行
    // 视口），这正是清除序列所清空的——
    // 就地重绘保留了两份副本（快照 + 实时）。之前的全量
    // 这里的重置曾被改为原地重绘，以阻止
    // 每次收缩的过期副本沉积（#38 #39 #19），但该修复换来了
    // 另一种重复：重绘的视口重叠
    // 其增长快照仍在回滚缓冲区中的行。
    // 使用 <=（而非 <），因为即使下一高度等于视口高度，
    // 上一次渲染的回滚深度与全新的
    // 渲染。
    if (!altScreen && prevHadScrollback && nextFitsViewport && isShrinking) {
      // 锚定尾部重绘（参见 shrinkAnchoredRepaint）：已在
      // 回滚缓冲区保留原始内容；仅变更的尾部
      // 重绘。这里之前的完全重置会重新打印整个短
      // 从视口顶部开始的帧——重复每个收缩前的行，
      // 用户向上滚动到（开屏标题 / 重复转录
      // 报告）。
      const scrollbackRows = Math.max(
        this.state.anchoredPad,
        Math.max(prev.screen.height, next.screen.height) -
          next.viewport.height +
          (prevHadScrollback ? 1 : 0),
      );
      const { patches, anchoredPad } = shrinkAnchoredRepaint(prev, next, stylePool, scrollbackRows);
      this.state.anchoredPad = anchoredPad;
      logForDebugging(
        `Anchored shrink repaint (shrink->below): prevHeight=${prev.screen.height}, nextHeight=${next.screen.height}, viewport=${prev.viewport.height}, skip=${anchoredPad}`,
      );
      return patches;
    }

    // 已移除稳态回滚检查：视口上方的行过去
    // 在它们变化时强制完全重置（ESC[2J+ESC[3J），这
    // 清空终端回滚缓冲区并将视口吸附到顶部——触发
    // 每个流式暂停帧上。下方的 diff 循环现在会跳过那些
    // 改为（处理）这些行（y < viewportY → 跳过），当它们……时重绘
    // 滚回视野。下方的收缩和尺寸调整重置保留。

    const screen = new VirtualScreen(prev.cursor, next.viewport.width);

    // 将空屏幕视为高度 1，以避免首次渲染时的虚假调整
    const heightDelta = Math.max(next.screen.height, 1) - Math.max(prev.screen.height, 1);
    const shrinking = heightDelta < 0;
    const growing = heightDelta > 0;

    // 处理收缩：从底部清除行
    // 当 prevHadScrollback 时，为发生滚动的恢复光标 LF 加 1
    // 上一帧末尾多出一行在视野之外。
    const cursorRestoreScroll = prevHadScrollback ? 1 : 0;
    if (shrinking) {
      const linesToClear = prev.screen.height - next.screen.height;

      // 主屏幕模式 + 内容高于视口：终端
      // 内容收缩时视口不会跟随内容底部——
      // diff 循环路径会按陈旧的物理偏移写入行。两条
      // 子情况：
      //
      // 1. 帧缩小但仍 >= 视口高度：走普通的
      //    diff 循环。其 viewportY 记录（收缩公式加上
      //    下方的 cursorRestoreScroll）通过停放的光标
      //    光标正确，而 diff 只触及实际发生变化的少数几行
      //    。这里的视口重绘会重新绘制整个
      //    从视口顶部开始的窗口，而帧顶部位于几行
      //    在其上方（帧高于窗口）——增长帧
      //    在收缩周围将这些重叠行冻结进回滚缓冲区
      //    作为快照，而这些行在窗口中仍保持活动，这
      //    用户向上滚动时看到的是重复的转录行。
      // 2. 帧收缩到视口以下（内容现在放得下）：这些行
      //    在增长期间滚入回滚缓冲区的行回到
      //    实时帧，因此它们的回滚区快照现在是重复的
      //    （表现为第一轮之后重复的开屏标题）。使用一个
      //    此处是清除终端的重置，而非原地重绘：在此
      //    此时 UI 的回滚足迹最多一个视口高，
      //    这正是清除序列所置空的内容，而
      //    原地重绘会保留两个副本。仅在……早期触发
      //    会话（frame ~= viewport）；一旦 transcript 超出
      //    视口，情况 1 处理所有收缩。
      if (
        !altScreen &&
        prev.screen.height > prev.viewport.height &&
        next.screen.height < next.viewport.height
      ) {
        // 与上方 shrink->below 分支相同的锚定尾部重绘 —
        // 已在回滚缓冲区中的行保留原始内容；仅
        // 非回滚尾部会被重绘。先前的完全重置
        // 重新打印了整个帧，重复了回滚行
        // （开屏标题 / 重复 transcript 报告）。
        const scrollbackRows = Math.max(
          this.state.anchoredPad,
          prev.screen.height - prev.viewport.height + cursorRestoreScroll,
        );
        const { patches, anchoredPad } = shrinkAnchoredRepaint(
          prev,
          next,
          this.options.stylePool,
          scrollbackRows,
        );
        this.state.anchoredPad = anchoredPad;
        logForDebugging(
          `Anchored shrink repaint (shrink to fit): prevHeight=${prev.screen.height}, nextHeight=${next.screen.height}, viewport=${prev.viewport.height}, skip=${anchoredPad}`,
        );
        return patches;
      }

      // eraseLines 只在视口内有效——它无法清除回滚区。
      // 如果我们需要清除比视口容纳更多的行，有些在
      // 回滚缓冲区，因此需要完全重置。
      if (linesToClear > prev.viewport.height) {
        // 重置会建立全新的视口对齐，就像 resize 一样。
        this.state.anchoredPad = 0;
        return fullResetSequence_CAUSES_FLICKER(next, 'offscreen', this.options.stylePool);
      }

      // 记录此次收缩搁浅的回滚行。终端的
      // 回滚缓冲区不能随内容收缩：曾经位于
      // 收缩前在视口中的行在收缩后仍在那里，但高度
      // 下方公式（height - viewport + cursorRestoreScroll）重新计算
      // 来自较小下一高度的回滚缓冲区，在每个后续帧中并且
      // 按收缩增量少算。那些帧随后将
      // 已滚走的行视为可达，上移光标的操作会钳制在
      // 视口顶部，整个相对写入链会低一行落地——
      // 陈旧重复行和撕裂的前导单元格，后续任何稀疏
      // 差异曾修复（verify-trace-scene 的稳定间隙偶发失败）。
      // 上方的 shrink-to-below-viewport 分支已通过……记录了这一点
      // shrinkAnchoredRepaint；这个普通 diff 缩小路径必须记录它
      // 也一样。viewportY 取 max(anchoredPad, heights formula)，因此该填充
      // 一旦增长将间隙滚走，就会自然交还给该公式。
      if (!altScreen) {
        const strandedScrollback =
          Math.max(0, prev.screen.height - prev.viewport.height) + cursorRestoreScroll;
        if (strandedScrollback > this.state.anchoredPad) {
          this.state.anchoredPad = strandedScrollback;
        }
      }

      // clear(N) 将光标上移 N-1 行并移到第 0 列
      // 这会让我们位于行 prev.screen.height - N = next.screen.height
      // 但我们希望位于 next.screen.height - 1（新屏幕底部）
      screen.txn((prev2) => [
        [
          { type: 'clear', count: linesToClear },
          { type: 'cursorMove', x: 0, y: -1 },
        ],
        { dx: -prev2.x, dy: -linesToClear },
      ]);
    }

    // viewportY = 回滚缓冲区中的行数（在终端上不可见）。
    // 收缩时：使用 max(prev, next)，因为终端清除不会滚动。
    // 对于增长：使用 prev 状态，因为新行尚未滚动旧行。
    // 当 prevHadScrollback 时，为发生滚动的恢复光标 LF 加 1
    // 在上一帧末尾额外多出一行在视野之外。没有
    // 因此 diff 循环把该行视为可达——但光标会钳制
    // 在视口顶部，导致写入偏差 1 行并使输出乱码。
    // 不可达的帧行 = 终端回滚缓冲区。两个贡献者，取
    // 取最大值，绝不相加：在锚定缩小重绘之后，填充行
    // 就是回滚区（当 H < V 时高度会低估）；一旦增长
    // 滚出这些行时，高度公式接管（汇总
    // 会多算并跳过可达的视口行——其中的变化
    // 视口永远不会绘制，在帧中扰乱布局
    // 编辑，如 Ctrl+O 展开）。
    const viewportY = Math.max(
      this.state.anchoredPad,
      growing
        ? Math.max(0, prev.screen.height - prev.viewport.height + cursorRestoreScroll)
        : Math.max(prev.screen.height, next.screen.height) -
            next.viewport.height +
            cursorRestoreScroll,
    );

    // viewportY 之上的行位于终端 scrollback 中，会被
    // diff 循环（见下文）。将损坏区域裁剪到可见区域，以便该
    // 循环不会每帧逐单元格扫描 scrollback 行——当有很高的
    // 对话，那是每帧 O(全屏) 的开销并拖慢渲染。
    // prev.damage 参与 diffEach 的区域并集，因此也要裁剪它
    // （blit 不读取 damage——renderer.ts 仅在注释中使用它）。
    if (viewportY > 0) {
      for (const src of [next.screen, prev.screen]) {
        const dmg = src.damage;
        if (dmg && dmg.y < viewportY) {
          const overhang = viewportY - dmg.y;
          src.damage = {
            x: dmg.x,
            y: viewportY,
            width: dmg.width,
            height: Math.max(0, dmg.height - overhang),
          };
        }
      }
    }

    // 内容消失的格子（上一帧有、本帧没写）不在任何一帧的 damage 里，diffEach
    // 只扫 damage 区域就会永远漏掉它们，终端上留下上一帧的旧字符（LOGO 行乱飘
    // 的「台 / w / A」、状态栏孤立字符等都属这一类）。把比较区域扩到整个可见
    // 视口（scrollback 行仍由下方 y < viewportY 的跳过逻辑保护），逐格整数比较
    // 成本约 行×列，远低于一次重排。
    const visibleDamage = {
      x: 0,
      y: viewportY,
      width: next.screen.width,
      height: Math.max(0, next.screen.height - viewportY),
    };
    next.screen.damage =
      next.screen.damage === undefined
        ? visibleDamage
        : unionRect(next.screen.damage, visibleDamage);

    let currentStyleId = stylePool.none;
    let currentHyperlink: Hyperlink = undefined;
    // 含零宽/组合簇的行需要整行顺序重绘（见 riskyRowCapacity），不参与 cell 级 diff。
    const riskyRows = riskyRowCapacity(next.screen);

    // 第一遍：渲染对现有行的更改（rows < prev.screen.height）
    diffEach(prev.screen, next.screen, (x, y, removed, added) => {
      // 跳过新行 —— 我们将在之后直接渲染它们
      if (growing && y >= prev.screen.height) {
        return;
      }
      // 有风险的行会在下面整体重绘：逐单元格移动光标会偏向
      // 在 ConPTY 包含零宽簇的行上（且最后一列会换行）。
      if (riskyRows.has(y)) {
        return;
      }

      // 渲染时跳过间隔行，因为终端会自动
      // 在我们写入宽字符本身时前进 2 列。
      // SpacerTail：宽字符的第二个单元格
      // SpacerHead：标记宽字符换行到下一行时的行尾位置
      if (added && added.width === CellWidth.SpacerTail) {
        return;
      }
      if (added && added.width === CellWidth.SpacerHead) {
        // 在行尾丢弃的宽字符会替换一个可能
        // 上一帧曾持有可见字形：仅当存在……时才跳过
        // 没有可见内容需要擦除（否则继续向下执行并写入
        // 空白 SpacerHead 单元格以清除陈旧内容）。
        if (
          !removed ||
          removed.width === CellWidth.SpacerTail ||
          removed.width === CellWidth.SpacerHead
        ) {
          return;
        }
      } else if (
        removed &&
        (removed.width === CellWidth.SpacerTail || removed.width === CellWidth.SpacerHead) &&
        !added
      ) {
        return;
      }

      // 跳过不需要覆盖现有内容的空单元格。
      // 这可以避免写入会导致不必要……的尾随空格
      // 在屏幕边缘处的换行。
      // 使用 isEmptyCellAt 检查两个打包字是否都为零（空单元格）。
      if (added && isEmptyCellAt(next.screen, x, y) && !removed) {
        return;
      }

      // 视口上方的行位于终端回滚区——光标
      // 无法到达它们，重绘它们的唯一方式是完全重置
      // （ESC[2J+ESC[3J），这会清空回滚缓冲区并将终端跳转
      // 将视口拉回顶部（用户向上滚动 → 会跳到最
      // 第一行）。跳过更新它们；当它们……时会正常重绘
      // 滚回视口。聊天历史是静态内容，因此
      // 让回滚缓冲区行保持陈旧不会丢失任何可见内容。
      if (y < viewportY) {
        return;
      }

      moveCursorTo(screen, x, y);

      if (added) {
        const targetHyperlink = added.hyperlink;
        currentHyperlink = transitionHyperlink(screen.diff, currentHyperlink, targetHyperlink);
        const styleStr = stylePool.transition(currentStyleId, added.styleId);
        if (writeCellWithStyleStr(screen, added, styleStr)) {
          currentStyleId = added.styleId;
        }
      } else if (removed) {
        // 单元格被移除 —— 用空格清除它
        // （这处理内容收缩）
        // 先重置任何活跃样式/超链接，避免泄漏到被清除的单元格中
        const styleIdToReset = currentStyleId;
        const hyperlinkToReset = currentHyperlink;
        currentStyleId = stylePool.none;
        currentHyperlink = undefined;

        screen.txn(() => {
          const patches: Diff = [];
          transitionStyle(patches, stylePool, styleIdToReset, stylePool.none);
          transitionHyperlink(patches, hyperlinkToReset, undefined);
          patches.push({ type: 'stdout', content: ' ' });
          return [patches, { dx: 1, dy: 0 }];
        });
      }
    });

    // 风险行：擦除该行并从第 0 列开始顺序重绘到
    // 该行的可写容量（无行内光标移动，不写最后一列）。
    if (riskyRows.size > 0) {
      for (const [y, capacity] of riskyRows) {
        if (y < viewportY) continue;
        if (growing && y >= prev.screen.height) continue;
        if (!riskyRowChanged(prev.screen, next.screen, y)) continue;
        moveCursorTo(screen, 0, y);
        const state = paintRiskyRow(
          screen,
          next,
          y,
          capacity,
          stylePool,
          currentStyleId,
          currentHyperlink,
          true,
        );
        currentStyleId = state.styleId;
        currentHyperlink = state.hyperlink;
      }
    }

    // 在渲染新行之前重置样式（它们会设置自己的样式）
    currentStyleId = transitionStyle(screen.diff, stylePool, currentStyleId, stylePool.none);
    currentHyperlink = transitionHyperlink(screen.diff, currentHyperlink, undefined);

    // 处理增长：直接渲染新行（它们会自然地滚动终端）
    if (growing) {
      renderFrameSlice(screen, next, prev.screen.height, next.screen.height, stylePool);
    }

    // 恢复光标。在 alt-screen 中跳过：光标是隐藏的，其
    // 位置只作为下一帧……的起点才有意义
    // 相对移动，而在备用屏幕中下一帧总是以
    // CSI H（见 ink.tsx onRender）开始，无论如何都会重置到 (0,0)。这
    // 每帧节省一次 CR + cursorMove 往返（约 6-10 字节）。
    //
    // 主屏幕：如果光标需要位于内容最后一行之后
    // （典型情况：cursor.y = screen.height），发出 \n 来创建该行
    // 因为光标移动无法创建新行。
    //
    // LF 仅用于创建行：越过视口底部时它们会滚动
    // 行滚入回滚缓冲区，这正是让记录内容增长的方式。目标行
    // 仍在屏幕上的（cursor.y < viewport.height）可通过
    // 普通光标移动到达，而用 LF 到它反而会滚动终端
    // 每个 LF 一行，却没有任何内容收益——空闲重绘的无效消耗：一个已稳定的
    // 仅有 header 动画的会话每帧写入 9-22 个 LF（5 帧/秒，
    // 实测约 73 LF/s），而屏幕没有任何可见变化，几秒内就
    // 用重复视口重新填满 1000 行的手机 scrollback 窗口。
    // 同一目标、无滚动：落到 moveCursorTo。
    // 第一个 inline 帧可以从终端的物理底行开始。
    // 在 JediTerm 重写回退之前，先具现化其驻留行。
    // 相对光标下移会在那里被钳制，并擦除前面的 shell 行。
    const jediTermInline = !altScreen && prev.viewport.height > 1 && isJetBrainsIdeTerminal();
    const firstFramePark =
      jediTermInline && prev.screen.height === 0 && next.cursor.y === next.screen.height;
    if (altScreen) {
      // no-op; next frame's CSI H anchors cursor
    } else if (next.cursor.y >= next.viewport.height || firstFramePark) {
      // 目标行位于可见视口下方：只有 LF 能创建它。
      // 移到当前行的第 0 列，然后发出换行符以到达目标行
      screen.txn((prev) => {
        const rowsToCreate = next.cursor.y - prev.y;
        if (rowsToCreate > 0) {
          // 使用 CR 解决挂起的换行（若有）而不前进
          // 到下一行，然后用 LF 创建每个新行。
          const patches: Diff = new Array<Diff[number]>(1 + rowsToCreate);
          patches[0] = CARRIAGE_RETURN;
          for (let i = 0; i < rowsToCreate; i++) {
            patches[1 + i] = NEWLINE;
          }
          return [patches, { dx: -prev.x, dy: rowsToCreate }];
        }
        // 位于或越过目标行——需要将光标移到正确位置
        const dy = next.cursor.y - prev.y;
        if (dy !== 0 || prev.x !== next.cursor.x) {
          // 使用 CR 清除挂起的换行（若有），然后移动光标
          const patches: Diff = [CARRIAGE_RETURN];
          patches.push({ type: 'cursorMove', x: next.cursor.x, y: dy });
          return [patches, { dx: next.cursor.x - prev.x, dy }];
        }
        return [[], { dx: 0, dy: 0 }];
      });
    } else {
      moveCursorTo(screen, next.cursor.x, next.cursor.y);
    }

    const elapsed = performance.now() - startTime;
    if (elapsed > 50) {
      const damage = next.screen.damage;
      const damageInfo = damage
        ? `${damage.width}x${damage.height} at (${damage.x},${damage.y})`
        : 'none';
      logForDebugging(
        `Slow render: ${elapsed.toFixed(1)}ms, screen: ${next.screen.height}x${next.screen.width}, damage: ${damageInfo}, changes: ${screen.diff.length}`,
      );
    }

    let result = scrollPatch.length > 0 ? [...scrollPatch, ...screen.diff] : screen.diff;

    // 主屏幕（内联）模式下的 JetBrains IDE 终端（JediTerm）：
    // 向增量 diff 追加可见帧重写。
    //
    // JediTerm 重构后的块渲染器（JetBrains 中的默认终端
    // IDE 2025.2+）仅当视图行的模型单元格变化时才重绘它，
    // 且它在写入之间重新渲染。上方的增量 diff 只写入
    // 自上一帧以来发生变化的单元格——因此一行
    // 块渲染器在帧中途错误渲染（部分重排）永远不会
    // 被再次触及，垃圾内容会持续存在并累积，随着
    // 记录内容流式输出并滚动时："在 VS Code 中正常，但会慢慢乱码
    // 在 JetBrains 中的症状。xterm.js 系列终端（VS Code）重绘
    // 每次写入时的固定网格，因此相同的字节流可以干净地
    // 那里；两者的模型级状态完全相同（已通过……验证
    // 通过 IDE 捆绑的 JediTerm 重放捕获的帧字节
    // 模拟器对照 xterm.js 验证）— 差异纯粹在视图
    // 层的增量重绘。
    //
    // 重写发生在增量写入之后，而不是取代
    // 它们：增长路径的 CR+LF 写入正是将滚出的
    // 行进入终端原生回滚区（内联模式的全部
    // 点）。纯全量重绘模式永远不会发出这些滚动，
    // 视口上方的转录就会消失。追加一次重绘
    // 锚定在可见帧起始处（CR + CUU(visibleRows) + ED0 +
    // 帧尾部）覆盖每个应用单元格，迫使块
    // 渲染器到正确的完全重绘，而不触及回滚缓冲区或
    // 短帧上方的 shell 输出。追加的片段会落在其
    // 行尾 CR+LF 在视口内，以便不会产生额外滚动。
    // 锚点添加 SGR_RESET + link('') 前缀，使 ED0 的 BCE 填充使用
    // 默认背景以及增量写入遗留的任何未闭合超链接
    // 先关闭。走全量重置路径的帧已经重绘了
    // 所有内容并被跳过。单行视口没有单独的停驻
    // 行，因此它保留原有的增量输出。Alt-screen 是
    // 不受影响：其每帧的 CSI H 锚点 + BSU/ESU 原子帧已经
    // 保持块渲染器一致。
    if (jediTermInline && !result.some((patch) => patch.type === 'clearTerminal')) {
      logForDebugging(
        `JetBrains inline frame: append viewport repaint (height=${next.screen.height}, viewport=${prev.viewport.height})`,
      );
      result = [...result, ...viewportRepaintPatches(prev, next, stylePool, true, 'frame-end')];
    }

    return result;
  }
}
