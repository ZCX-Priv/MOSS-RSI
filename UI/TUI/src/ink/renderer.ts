// UI/TUI/src/ink/renderer.ts
import { logForDebugging } from '../lib/debug';
import { type DOMElement, markDirty, scheduleRenderFrom } from './dom';
import type { Frame } from './frame';
import { invalidateNoInterestRect } from './hit-test';
import { consumeAbsoluteRemovedFlag } from './node-cache';
import { Output } from './output';
import {
  getOcclusionMismatchNodes,
  getScrollDrainNode,
  getScrollHint,
  hasOverlayVacatedCells,
  renderNodeToOutput,
  resetLayoutShifted,
  resetScrollDrainNode,
  resetScrollHint,
} from './render-node-to-output';
import { charInCellAt, clearCellAt, createScreen, type Screen, type StylePool } from './screen';
import { zeroWidthSteps } from './string-width';
import type { TerminalImagePlacement } from './terminal-image';

/** 控制对 DOM 树一次渲染过程的选项。 */
type RenderOptions = {
  frontFrame: Frame;
  backFrame: Frame;
  isTTY: boolean;
  terminalWidth: number;
  terminalRows: number;
  altScreen: boolean;
  /** 此次绘制过程中终端图形是否激活。 */
  terminalImages?: boolean;
  imageReady?: (placement: TerminalImagePlacement) => boolean;
  imageRasterBytes?: (placement: TerminalImagePlacement) => number;
  /**
   * 当光栅图覆盖单元格网格绘制（Sixel）时为 true：图像拥有的单元格
   * 携带表面背景而不是终端默认空白。参见
   * Output 的 `opaqueImageBacking`。
   */
  opaqueImageBacking?: boolean;
  // 当上一帧的屏幕缓冲区在渲染后被修改时为 true
  // （选区覆盖层），重置为空白（进入备用屏/resize/SIGCONT），
  // 或重置为 0×0（forceRedraw）。从这样的 prevScreen 拷贝会
  // 复制到过期的反转单元格、空白或什么都没有。为 false 时，blit 是安全的。
  prevFrameContaminated: boolean;
};

/** 按给定选项将 DOM 树渲染为一帧。 */
export type Renderer = (options: RenderOptions) => Frame;

/**
 * Windows ConPTY 按每个码点收取一个列步，同时将零宽标记折叠进前一个单元：
 * 包含多码点簇（组合标记、VS16、ZWJ、乱码残留）的行只能容纳
 * `width - Σ zeroWidthSteps` 个可写单元，写入其最后一列会折到下一行。
 * 在模型中清除不可写的右带，使 diff/painter 永不尝试写入那里，从而模型 == 终端。
 * @param screen - 刚渲染的屏幕缓冲区（原地修改）。
 */
function clipZeroWidthRows(screen: Screen): void {
  const { width, height } = screen;
  if (width <= 0 || height <= 0) return;
  for (let y = 0; y < height; y++) {
    let extra = 0;
    for (let x = 0; x < width; x++) {
      const ch = charInCellAt(screen, x, y);
      if (ch !== undefined && ch.length > 1) extra += zeroWidthSteps(ch);
    }
    if (extra <= 0) continue;
    const capacity = Math.max(0, width - extra);
    for (let x = capacity; x < width; x++) clearCellAt(screen, x, y);
  }
}

/**
 * 为根 DOM 节点创建渲染器函数。返回的渲染器
 * 跨帧复用同一个 Output，使其字符缓存得以保留。
 * @param node - 要渲染的根 DOM 节点。
 * @param stylePool - 所有帧使用的样式池。
 * @returns 一个根据给定选项渲染一帧的函数。
 */
export function createRenderer(node: DOMElement, stylePool: StylePool): Renderer {
  // 跨帧复用 Output，以便 charCache（分词 + 字素聚类）
  // 持久保留 —— 大多数行在渲染之间不变。
  let output: Output | undefined;
  return (options) => {
    const { frontFrame, backFrame, isTTY, terminalWidth, terminalRows } = options;
    // 无兴趣悬停矩形（hit-test.ts）严格按帧：丢弃
    // 它在每次渲染过程的开头，以便滚动 drain、blit 及任何
    // 没有 React 提交的其他几何变化会重新武装命中测试。
    // 放在下方无效尺寸提前返回之前，这样即使
    // 空帧无法提供过时的矩形。
    invalidateNoInterestRect();
    const prevScreen = frontFrame.screen;
    const backScreen = backFrame.screen;
    // 从后缓冲区的 screen 读取池——池可能被替换
    // 帧之间（代际重置），因此无法在闭包中捕获它们
    const charPool = backScreen.charPool;
    const hyperlinkPool = backScreen.hyperlinkPool;

    // 如果 yoga 节点不存在或布局尚未计算，则返回空帧。
    // 在调用 calculateLayout() 之前 getComputedHeight() 返回 NaN。
    // 同时检查会导致 RangeError 的无效尺寸（负数、Infinity）
    // 创建数组时。
    const computedHeight = node.yogaNode?.getComputedHeight();
    const computedWidth = node.yogaNode?.getComputedWidth();
    const hasInvalidHeight =
      computedHeight === undefined || !Number.isFinite(computedHeight) || computedHeight < 0;
    const hasInvalidWidth =
      computedWidth === undefined || !Number.isFinite(computedWidth) || computedWidth < 0;

    if (!node.yogaNode || hasInvalidHeight || hasInvalidWidth) {
      // 记录日志以帮助诊断根本原因（使用 --debug 标志可见）
      if (node.yogaNode && (hasInvalidHeight || hasInvalidWidth)) {
        logForDebugging(
          `Invalid yoga dimensions: width=${computedWidth}, height=${computedHeight}, ` +
            `childNodes=${node.childNodes.length}, terminalWidth=${terminalWidth}, terminalRows=${terminalRows}`,
        );
      }
      return {
        screen: createScreen(terminalWidth, 0, stylePool, charPool, hyperlinkPool),
        viewport: { width: terminalWidth, height: terminalRows },
        cursor: { x: 0, y: 0, visible: true },
      };
    }

    const width = Math.floor(node.yogaNode.getComputedWidth());
    const yogaHeight = Math.floor(node.yogaNode.getComputedHeight());
    // Alt-screen：screen 缓冲区就是 alt 缓冲区——始终恰好
    // terminalRows 高。<AlternateScreen> 将子节点包裹在 <Box
    // height={rows} flexShrink={0}>，因此 yogaHeight 应等于
    // terminalRows。但如果某个东西渲染为该 Box 的兄弟节点
    // （缺陷：MessageSelector 在 <FullscreenLayout> 之外），yogaHeight
    // 超出 rows 以及下方的每个假设（viewport +1 hack、cursor.y
    // 钳制、log-update 的 heightDelta===0 快速路径）会失效，使……失步
    // 虚拟/物理光标。在此钳制强制该不变量：
    // 溢出写入落在 y >= screen.height，而 setCellAt 会丢弃
    // 它们。兄弟节点不可见（明显、容易找到），而不是
    // 破坏整个终端。
    const height = options.altScreen ? terminalRows : yogaHeight;
    if (options.altScreen && yogaHeight > terminalRows) {
      logForDebugging(
        `alt-screen: yoga height ${yogaHeight} > terminalRows ${terminalRows} - ` +
          `something is rendering outside <AlternateScreen>. Overflow clipped.`,
        { level: 'warn' },
      );
    }
    const screen = backScreen ?? createScreen(width, height, stylePool, charPool, hyperlinkPool);
    if (output) {
      output.reset(
        width,
        height,
        screen,
        options.terminalImages,
        frontFrame.images,
        options.imageReady,
        options.opaqueImageBacking ?? false,
        options.imageRasterBytes,
      );
    } else {
      output = new Output({
        width,
        height,
        stylePool,
        screen,
        terminalImages: options.terminalImages,
        previousImages: frontFrame.images,
        imageReady: options.imageReady,
        imageRasterBytes: options.imageRasterBytes,
        opaqueImageBacking: options.opaqueImageBacking ?? false,
      });
    }

    resetLayoutShifted();
    resetScrollHint();
    resetScrollDrainNode();

    // prevFrameContaminated：选区覆盖层修改了返回的屏幕
    // 渲染后的缓冲区（在 ink.tsx 中），resetFramesForAltScreen() 替换了它
    // 用空白填充，或者 forceRedraw() 将其重置为 0×0。在下一帧拷贝
    // 会复制过期的反转单元格 / 空白 / 无内容。干净时，拷贝
    // 为稳态帧恢复 O(unchanged) 快速路径（spinner
    // 刻度，文本流）。
    // 移除绝对定位节点会毒化 prevScreen：它可能
    // 绘制到了非兄弟节点之上（例如覆盖在 ScrollBox 上的 overlay
    // 在树顺序中更早），因此它们的 blit 会恢复已移除的
    // 节点的像素。hasRemovedChild 只保护直接兄弟节点。
    // 正常流移除不会跨子树绘制，因此没问题。
    const absoluteRemoved = consumeAbsoluteRemovedFlag();
    renderNodeToOutput(node, output, {
      prevScreen: absoluteRemoved || options.prevFrameContaminated ? undefined : prevScreen,
    });

    const renderedScreen = output.get();
    // ConPTY 行列防御：含零宽/组合簇的行按实测规则裁剪右侧不可写单元，
    // 否则写末列会在 ConPTY 中换行并把后续增量 diff 永久带偏（见 zeroWidthSteps）。
    clipZeroWidthRows(renderedScreen);

    // 一个绝对定位覆盖层本帧收缩/移动：其腾空的单元格
    // 从 prevScreen 拷贝（过期的覆盖层像素），因为底层
    // 干净子树从未重新渲染。将下一帧标记为已污染
    // 使其不带 prevScreen 渲染，并从……重新推导那些单元格
    // 树（参见 hasOverlayVacatedCells）。当前帧的 diff 是一个
    // 在这些单元格上无操作（那里 output == prevScreen），因此没有陈旧内容
    // 到达终端；被毒化的帧会写入修正。
    const overlayVacated = hasOverlayVacatedCells();

    // 排空延续：渲染清除了 scrollbox.dirty，因此下一帧的
    // 根 blit 会跳过该子树。markDirty 遍历祖先，因此
    // 下一帧下降。在渲染之后执行，以便末尾的清除脏标记
    // renderNodeToOutput 不会覆盖此内容。
    const drainNode = getScrollDrainNode();
    if (drainNode) markDirty(drainNode);

    // 遮挡表面（occlusionColor），其记录的覆盖决策是
    // 对照本帧图像放置已过期——表面绘制
    // 在顺序更晚的图像注册之前，或干净子树 blit
    // 跳过了它，而背后的图像出现、移动或被移除。
    // 重新遍历表面并立即调度该帧：覆盖必须跟随
    // 即使没有待处理的 React 提交，图像也会变化（参见
    // getOcclusionMismatchNodes）。
    const occlusionStale = getOcclusionMismatchNodes(output);
    for (const surface of occlusionStale) markDirty(surface);
    if (occlusionStale.length > 0) scheduleRenderFrom(occlusionStale[0]!);

    return {
      // 无效的上一帧对 blit 和硬件……都不安全
      // 滚动：DECSTBM 会移动选区叠加层单元格或来自……的像素
      // 刚被移除的绝对定位节点。
      scrollHint:
        options.altScreen && !absoluteRemoved && !options.prevFrameContaminated
          ? getScrollHint()
          : null,
      scrollDrainPending: drainNode !== null,
      poisonNextFrame: overlayVacated,
      images: output.getImages(),
      screen: renderedScreen,
      viewport: {
        width: terminalWidth,
        // 备用屏幕：伪造 viewport.height = rows + 1，以便
        // shouldClearScreen() 的 `screen.height >= viewport.height` 检查
        // （它将恰好填满的内容视为 "overflows"，用于
        // 回滚用途）永远不会触发。替代屏幕内容始终
        // 恰好 `rows` 高（通过 <Box height={rows}>），但绝不
        // 滚动 — 下方的 cursor.y 钳制保持光标恢复
        // 发出 LF。使用标准差异路径，每一帧
        // 是增量的；没有 fullResetSequence_CAUSES_FLICKER。
        height: options.altScreen ? terminalRows + 1 : terminalRows,
      },
      cursor: {
        x: 0,
        // 在替代屏幕中，将光标保持在视口内。当
        // screen.height === terminalRows 恰好相等（内容填满替代
        // 屏幕），cursor.y = screen.height 会触发 log-update 的
        // 最后一行的光标恢复 LF，会将顶部一行滚出
        // 替代缓冲区并让差异的光标模型失同步。
        // 这是 diff 锚点；ink.tsx 单独停驻原生光标。
        y: options.altScreen
          ? Math.max(0, Math.min(screen.height, terminalRows) - 1)
          : screen.height,
        // 逻辑锚点可见性；ink.tsx 管理物理光标。
        visible: !isTTY || screen.height === 0,
      },
    };
  };
}
