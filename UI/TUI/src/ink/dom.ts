// UI/TUI/src/ink/dom.ts
import type { FocusManager } from './focus';
import { createLayoutNode } from './layout/engine';
import type { LayoutNode } from './layout/node';
import { LayoutDisplay, LayoutMeasureMode } from './layout/node';
import { lineWidth } from './line-width-cache';
import { measureText } from './measure-text';
import { addPendingClear, nodeCache, textPaintCache } from './node-cache';
import { noteMeasureCompute } from './render-stats';
import { squashTextNodes } from './squash-text-nodes';
import type { Styles, TextDecoration, TextStyles } from './styles';
import { expandTabs } from './tabstops';
import { decoratedWrapBudget, wrapDecoratedLine } from './text-decoration';
import { wrapText } from './wrap-text';

type InkNode = {
  parentNode: DOMElement | undefined;
  yogaNode?: LayoutNode;
  style: Styles;
};

/**
 * ink DOM 中文本节点的节点名称。
 */
type TextName = '#text';
/**
 * ink DOM 支持的元素节点种类名称。
 */
export type ElementNames =
  | 'ink-root'
  | 'ink-box'
  | 'ink-text'
  | 'ink-virtual-text'
  | 'ink-link'
  | 'ink-progress'
  | 'ink-image'
  | 'ink-raw-ansi';

/**
 * ink DOM 中所有节点名的联合：元素名加上 `#text`。
 */
type NodeNames = ElementNames | TextName;

/**
 * ink DOM 中的元素节点：一个具名、带样式的容器，持有子
 * 节点、属性、布局状态和渲染钩子。
 */
export type DOMElement = {
  nodeName: ElementNames;
  attributes: Record<string, DOMNodeAttribute>;
  childNodes: DOMNode[];
  textStyles?: TextStyles;

  // 内部属性
  onComputeLayout?: () => void;
  onRender?: () => void;
  onImmediateRender?: () => void;
  // 用于在测试模式下跳过 React 19 effect 双重调用期间的空渲染
  hasRenderedContent?: boolean;

  // 为 true 时，此节点需要重新渲染
  dirty: boolean;
  // 由 reconciler 的 hideInstance/unhideInstance 设置；在样式更新后保留。
  isHidden?: boolean;
  // reconciler 为捕获/冒泡分发器设置的事件处理器。
  // 与 attributes 分开存储，以便处理函数身份变化不会
  // 标记为脏，破坏 blit 优化。
  _eventHandlers?: Record<string, unknown>;

  // overflow: 'scroll' 盒子的滚动状态。scrollTop 是
  // 内容向下滚动的行数。scrollHeight/scrollViewportHeight
  // 在渲染时计算并存储以供命令式访问。stickyScroll
  // 内容增长时自动将 scrollTop 固定到底部。
  scrollTop?: number;
  // 尚未应用到 scrollTop 的累计滚动增量。渲染器
  // 以 SCROLL_MAX_PER_FRAME 行/帧排空此内容，以便快速滑动显示
  // 中间帧，而不是一次大跳跃。方向反转
  // 自然抵消（纯累加器，无目标跟踪）。
  pendingScrollDelta?: number;
  // 虚拟滚动的渲染时钳制边界。useVirtualScroll 写入
  // 当前已挂载子节点的覆盖跨度；render-node-to-output
  // 将 scrollTop 钳制在其内。防止……时出现空白屏幕
  // scrollTo 的直接写入会抢先于 React 的异步重新渲染——相反
  // 绘制间隔项（空白）时，渲染器停在已挂载
  // 内容直到 React 追上（下一次提交更新这些边界并
  // 钳制释放时）。undefined = 无钳制（粘性滚动、冷启动）。
  scrollClampMin?: number;
  scrollClampMax?: number;
  scrollHeight?: number;
  scrollViewportHeight?: number;
  scrollViewportTop?: number;
  // ScrollBox 自身的最后一个绝对屏幕行（内边距之前），用于
  // 以区分盒移动与视口边缘调整大小。
  scrollBoxY?: number;
  // 选区跟随进度基线，通常为最后一次绘制的 scrollTop。
  // 显式跳转重置它；同一批次的滚轮从跳转目标开始，
  // 即使该目标仍在挂载钳制之后，因此追赶
  // 跳转本身绝不会成为选择跟随债务。
  scrollPaintedTop?: number;
  // 一次与跟随/选区相关的滚动移动正在进行，但绘制
  // 在本帧被钳制。保持设置直到绘制位置赶上
  // 以便选择恰好一次接收到延迟增量。
  scrollFollowPending?: boolean;
  // 最近一次 TRUSTED（非收缩）帧的 maxScroll。虚拟化
  // 可能暂时缩小 scrollHeight；基于位置的到底检查必须
  // 不要与此类伪影帧计算出的 maxScroll 比较，
  // 否则滚动中的位置会被误判为“在底部”并被拽到
  // 底部/顶部。收缩帧保留上一个可信值；真正的增长（或
  // 稳定测量结果）会刷新它。ScrollBox.anchorBy 会随之
  // 几何修正，使位置检查保持在同一坐标系中。
  scrollPrevMax?: number;
  stickyScroll?: boolean;
  // 渲染器 → React 通知通道，由 ScrollBox 设置为其
  // 订阅者通知。当渲染器在……时恢复 stickyScroll 时调用
  // 自己的（基于位置的底部重新固定）——命令式滚动已经
  // 通过 scrollMutated 通知，但渲染器侧的恢复否则会
  // 使 useSyncExternalStore 快照过期（新消息胶囊
  // 永不清除）。
  onStickyRestore?: () => void;
  // 手动滚轮排空在无粘性恢复的情况下到达最终位置。
  // 订阅者必须重新读取最终的 scrollTop / 待处理增量，即使
  // 没有父级动画或新输入会产生另一次 React 提交。
  onScrollDrainEnd?: () => void;
  // 渲染器 → React 通知通道，由 ScrollBox 设置为其
  // 订阅者通知。仅在滚动视口的高度
  // 两次布局过程之间变化——渲染器刚刚覆盖了
  // scrollViewportHeight 与上一遍不同的值
  // 写入的。读取几何的订阅者（滚动条滑块、时间线轨道、
  // MessageList 虚拟窗口）基于句柄缓存的边界绘制，
  // 由渲染器拥有：任何调整视口尺寸的 React 提交
  // （底部外壳挂载/卸载、终端行 resize）绘制旧
  // 边界，而落定新边界的处理否则是静默的（没有
  // 滚动增量，不翻转 sticky）。故意不在首帧触发
  // 写入（先前高度为 undefined——尚无任何东西观察到变化）
  // 而不在 scrollTop / scrollViewportTop 移动时：粘性重新固定
  // 每个流式帧都会重写 scrollTop，在那里通知会
  // 每帧增加一次 React commit。宽度不在范围内（选区已经
  // 消费渲染器每帧的 viewportResizes）。
  onViewportHeightChange?: () => void;
  // 由 ScrollBox.scrollToElement 设置；render-node-to-output 读取
  // el.yogaNode.getComputedTop()（新鲜——与 scrollHeight 同一次 Yoga 计算）
  // 并设置 scrollTop = top + offset，然后清除它。与……不同
  // 命令式 scrollTo(N) 会固化一个已过期的数字，到
  // 每次节流渲染触发时，元素 ref 延迟位置
  // 读取到绘制的时间。一次性。
  scrollAnchor?: { el: DOMElement; offset: number };
  // 仅在 ink-root 上设置。文档拥有焦点 — 任何节点都可以
  // 通过遍历 parentNode 到达它，类似浏览器的 getRootNode()。
  focusManager?: FocusManager;
  // 在 createInstance 时捕获的 React 组件栈（reconciler.ts），
  // 例如 ['JobCard', 'MessageList', 'Chat']。仅在……时填充
  // 设置了 MOSS_TUI_DEBUG_REPAINTS。由 findOwnerChainAtRow 用于
  // 将 scrollback-diff 全量重置归因到造成它们的组件。
  debugOwnerChain?: string[];
} & InkNode;

/**
 * ink DOM 中持有单个字符串值的文本叶子节点。
 */
export type TextNode = {
  nodeName: TextName;
  nodeValue: string;
} & InkNode;

/**
 * ink DOM 节点的可辨识联合，将携带节点名的类型
 * 对 `#text` 解析为 TextNode，否则解析为 DOMElement。
 */
export type DOMNode<T = { nodeName: NodeNames }> = T extends {
  nodeName: infer U;
}
  ? U extends '#text'
    ? TextNode
    : DOMElement
  : never;

/**
 * 可存储在 ink DOM 元素上的属性值。
 */
export type DOMNodeAttribute = boolean | string | number | Uint8Array | undefined;

/**
 * 创建给定类型的元素节点，并分配其 yoga 布局节点，
 * 除非该类型无需布局即可渲染（`ink-virtual-text`、`ink-link`、
 * `ink-progress`）。
 * @param nodeName - 要创建的元素类型。
 * @returns 新的元素节点。
 */
export const createNode = (nodeName: ElementNames): DOMElement => {
  const needsYogaNode =
    nodeName !== 'ink-virtual-text' && nodeName !== 'ink-link' && nodeName !== 'ink-progress';
  const node: DOMElement = {
    nodeName,
    style: {},
    attributes: {},
    childNodes: [],
    parentNode: undefined,
    yogaNode: needsYogaNode ? createLayoutNode() : undefined,
    dirty: false,
  };

  if (nodeName === 'ink-text') {
    node.yogaNode?.setMeasureFunc(measureTextNode.bind(null, node));
  } else if (nodeName === 'ink-raw-ansi') {
    node.yogaNode?.setMeasureFunc(measureRawAnsiNode.bind(null, node));
  }

  return node;
};

/**
 * 将子元素追加到父元素，若它已有当前父元素则先移出，
 * 并保持 yoga 树同步。
 * @param node - 父元素。
 * @param childNode - 要追加的元素。
 */
export const appendChildNode = (node: DOMElement, childNode: DOMElement): void => {
  if (childNode.parentNode) {
    removeChildNode(childNode.parentNode, childNode);
  }

  childNode.parentNode = node;
  node.childNodes.push(childNode);

  if (childNode.yogaNode) {
    node.yogaNode?.insertChild(childNode.yogaNode, node.yogaNode.getChildCount());
  }

  markDirty(node);
};

/**
 * 将子节点插入到现有兄弟节点之前，若它有当前父节点则
 * 先移出，并保持 yoga 树同步。没有 yoga
 * 节点的节点不影响 yoga 索引。
 * @param node - 父元素。
 * @param newChildNode - 要插入的节点。
 * @param beforeChildNode - 新节点插入其前的兄弟节点；
 *   当它不在父节点中时，新节点会被追加。
 */
export const insertBeforeNode = (
  node: DOMElement,
  newChildNode: DOMNode,
  beforeChildNode: DOMNode,
): void => {
  if (newChildNode.parentNode) {
    removeChildNode(newChildNode.parentNode, newChildNode);
  }

  newChildNode.parentNode = node;

  const index = node.childNodes.indexOf(beforeChildNode);

  if (index >= 0) {
    // 在修改 childNodes 之前计算 yoga 索引。
    // 我们不能直接使用 DOM 索引，因为某些子节点（如 ink-progress、
    // ink-link、ink-virtual-text）没有 yogaNodes，因此 DOM 索引不
    // 匹配 yoga 索引。
    let yogaIndex = 0;
    if (newChildNode.yogaNode && node.yogaNode) {
      for (let i = 0; i < index; i++) {
        if (node.childNodes[i]?.yogaNode) {
          yogaIndex++;
        }
      }
    }

    node.childNodes.splice(index, 0, newChildNode);

    if (newChildNode.yogaNode && node.yogaNode) {
      node.yogaNode.insertChild(newChildNode.yogaNode, yogaIndex);
    }

    markDirty(node);
    return;
  }

  node.childNodes.push(newChildNode);

  if (newChildNode.yogaNode) {
    node.yogaNode?.insertChild(newChildNode.yogaNode, node.yogaNode.getChildCount());
  }

  markDirty(node);
};

/**
 * 从父节点移除子节点，同时清除其 yoga 节点、缓存矩形
 * 和父引用。
 * @param node - 父元素。
 * @param removeNode - 要移除的子节点。
 */
export const removeChildNode = (node: DOMElement, removeNode: DOMNode): void => {
  if (removeNode.yogaNode) {
    removeNode.parentNode?.yogaNode?.removeChild(removeNode.yogaNode);
  }

  // 收集已移除子树中缓存的矩形，以便可以清除它们
  collectRemovedRects(node, removeNode);

  removeNode.parentNode = undefined;

  const index = node.childNodes.indexOf(removeNode);
  if (index >= 0) {
    node.childNodes.splice(index, 1);
  }

  markDirty(node);
};

function collectRemovedRects(parent: DOMElement, removed: DOMNode, underAbsolute = false): void {
  if (removed.nodeName === '#text') return;
  const elem = removed;
  // 如果此节点或被移除子树中的任何祖先是绝对定位的，
  // 其绘制的像素可能与非同级重叠——标记为全局 blit
  // 禁用。正常流移除只影响直接兄弟节点，它们
  // hasRemovedChild 已处理。
  const isAbsolute = underAbsolute || elem.style.position === 'absolute';
  const cached = nodeCache.get(elem);
  if (cached) {
    addPendingClear(parent, cached, isAbsolute);
    nodeCache.delete(elem);
  }
  for (const child of elem.childNodes) {
    collectRemovedRects(parent, child, isAbsolute);
  }
}

/**
 * 在元素上设置属性，跳过 `children` 与未变化的值，使无关的渲染不会
 * 将该节点标记为脏。
 * @param node - 要更新的元素。
 * @param key - 属性名。
 * @param value - 属性值。
 */
export const setAttribute = (node: DOMElement, key: string, value: DOMNodeAttribute): void => {
  // 跳过 'children'——React 通过 appendChild/removeChild 处理 children，
  // 而不是属性。React 总是传入新的 children 引用，因此
  // 将其作为属性跟踪会让每次渲染都把一切标记为脏。
  if (key === 'children') {
    return;
  }
  // 若未变化则跳过
  if (node.attributes[key] === value) {
    return;
  }
  node.attributes[key] = value;
  markDirty(node);
};

/**
 * 替换元素的样式；当新样式与当前样式浅相等时
 * 跳过写入，以避免不必要的脏标记。
 * @param node - 要更新的节点。
 * @param style - 新的样式对象。
 */
export const setStyle = (node: DOMNode, style: Styles): void => {
  // 比较样式属性以避免不必要地标记为脏。
  // React 每次渲染都会创建新的 style 对象，即使未变化。
  if (stylesEqual(node.style, style)) {
    return;
  }
  node.style = style;
  markDirty(node);
};

/**
 * 替换元素的文本样式；当新样式与当前样式浅相等时跳过写入，
 * 以避免不必要的脏标记。
 * @param node - 要更新的元素。
 * @param textStyles - 新的文本样式。
 */
export const setTextStyles = (node: DOMElement, textStyles: TextStyles): void => {
  // 与 setStyle 相同的脏检查守卫：React（以及 Text.tsx 中的 buildTextStyles）
  // 每次渲染都分配新的 textStyles 对象，即使值
  // 未变化，因此按值比较，避免 markDirty -> yoga 重新测量
  // 在每次 Text 重渲染时。
  if (shallowEqual(node.textStyles, textStyles)) {
    return;
  }
  node.textStyles = textStyles;
  markDirty(node);
};

function stylesEqual(a: Styles, b: Styles): boolean {
  return shallowEqual(a, b);
}

function shallowEqual<T extends object>(a: T | undefined, b: T | undefined): boolean {
  // 快速路径：同一对象引用（或两者均为 undefined）
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;

  // 获取两个对象的所有键
  const aKeys = Object.keys(a) as (keyof T)[];
  const bKeys = Object.keys(b) as (keyof T)[];

  // 属性数量不同
  if (aKeys.length !== bKeys.length) return false;

  // 比较每个属性
  for (const key of aKeys) {
    if (a[key] !== b[key]) return false;
  }

  return true;
}

/**
 * 创建持有给定字符串的文本节点。
 * @param text - 文本内容。
 * @returns 新的文本节点。
 */
export const createTextNode = (text: string): TextNode => {
  const node: TextNode = {
    nodeName: '#text',
    nodeValue: text,
    yogaNode: undefined,
    parentNode: undefined,
    style: {},
  };

  setTextNodeValue(node, text);

  return node;
};

type TextMeasureCache = {
  rawText: string;
  text: string;
  wrap: NonNullable<Styles['textWrap']>;
  /** 装饰对象的标识参与键计算：生产者会 memo 该
   *  对象，因此装饰变化会重建，复用时命中缓存。 */
  decoration: TextDecoration | undefined;
  entries: Array<{
    width: number;
    widthMode: LayoutMeasureMode;
    result: { width: number; height: number };
  }>;
};
const textMeasureCache = new WeakMap<DOMNode, TextMeasureCache>();
// Yoga 在一次布局中会反复探测多种宽度/模式。仅保留
// 当前文本的结果，使流式更新不会累积旧快照。
const TEXT_MEASURE_CACHE_SIZE = 8;

const measureTextNode = function (
  node: DOMNode,
  width: number,
  widthMode: LayoutMeasureMode,
): { width: number; height: number } {
  const rawText = node.nodeName === '#text' ? node.nodeValue : squashTextNodes(node);

  const textWrap = node.style.textWrap ?? 'wrap';
  const decoration = node.style.decoration;
  let cache = textMeasureCache.get(node);
  if (
    cache === undefined ||
    cache.rawText !== rawText ||
    cache.wrap !== textWrap ||
    cache.decoration !== decoration
  ) {
    // 制表符使用与未缓存路径相同的测量展开。
    cache = {
      rawText,
      text: expandTabs(rawText),
      wrap: textWrap,
      decoration,
      entries: [],
    };
    textMeasureCache.set(node, cache);
  }
  for (const entry of cache.entries) {
    if (Object.is(entry.width, width) && entry.widthMode === widthMode) return entry.result;
  }

  // 先做上方检查，再让 measureText 遍历每一行，即使命中换行缓存。
  noteMeasureCompute();
  const result =
    decoration !== undefined
      ? measureDecoratedText(cache.text, rawText, width, textWrap, decoration)
      : measureTextDimensions(cache.text, width, widthMode, textWrap);
  if (cache.entries.length === TEXT_MEASURE_CACHE_SIZE) cache.entries.shift();
  cache.entries.push({ width, widthMode, result });
  return result;
};

/**
 * 装饰感知的测量，与 measureTextDimensions 对应：当没有行
 * 超出预算时，每行占一行；否则每一行都换行
 * （wrapDecoratedLine，与绘制时相同的调用），并统计换行后的
 * 行数。换行所有行而不是只换行那些看起来过宽的行很重要，
 * 因为 wrap-ansi 和 stringWidth 在某些文种上不一致，
 * 而绘制会换行所有行。
 *
 * header 增加一行，prefix 会加宽所报告的宽度，所报告的
 * 宽度是最宽的换行片段，这样受限探测
 * 无法虚增节点尺寸。header 也计入宽度，最多到
 * 探测宽度（绘制会截断比节点更宽的 header）。
 */
function measureDecoratedText(
  text: string,
  rawText: string,
  width: number,
  textWrap: NonNullable<Styles['textWrap']>,
  decoration: TextDecoration,
): { width: number; height: number } {
  const prefixWidth = decoration.prefix?.width ?? 0;
  const headerRows = decoration.header !== undefined ? 1 : 0;
  const headerWidth = decoration.header !== undefined ? lineWidth(decoration.header) : 0;
  const contentWidth = (w: number): number =>
    Math.max(w, Number.isFinite(width) ? Math.min(headerWidth, width) : headerWidth);
  // 仅标题：绘制只写入标题行。
  if (rawText === '') {
    return { width: contentWidth(prefixWidth), height: headerRows };
  }
  const lines = text.split('\n');
  const wraps = textWrap === 'wrap' || textWrap === 'wrap-trim';
  // 固有、截断或小数收缩探测：每行一行。
  const noWrap = !wraps || !Number.isFinite(width) || width < 1;
  const budget = decoratedWrapBudget(decoration, width);
  let widest = 0;
  let overflows = false;
  for (const line of lines) {
    const w = lineWidth(line);
    if (w > widest) widest = w;
    if (w > budget) overflows = true;
  }
  if (noWrap || !overflows) {
    return { width: contentWidth(widest + prefixWidth), height: lines.length + headerRows };
  }
  // 悬挂缩进从原始（未展开）行解析，与绘制一致。
  const rawLines = rawText.split('\n');
  const wrap = (t: string, w: number): string => wrapText(t, w, textWrap);
  let height = 0;
  widest = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const pieces = wrapDecoratedLine(line, rawLines[i] ?? line, width, decoration, wrap);
    height += pieces.length;
    for (const piece of pieces) {
      const w = lineWidth(piece);
      if (w > widest) widest = w;
    }
  }
  return { width: contentWidth(widest + prefixWidth), height: height + headerRows };
}

function measureTextDimensions(
  text: string,
  width: number,
  widthMode: LayoutMeasureMode,
  textWrap: NonNullable<Styles['textWrap']>,
): { width: number; height: number } {
  const dimensions = measureText(text, width);

  // 文本适合容器，无需换行
  if (dimensions.width <= width) {
    return dimensions;
  }

  // 当 <Box> 正在收缩子节点且布局请求……时会发生
  // 如果能让该文本节点放入 <1px 空间。截断文本绝不换行：
  // 低于一列时绘制路径会切掉整个字符串——换行
  // 包含在内——归零，使节点恰好绘制一行。`dimensions`
  // 在上方测量的是未截断文本的换行后计数（一个 `~`
  // 在 0.16 列处测量报告高度为 7），以及一个保持该
  // 高度绘制一行加六行空白——窄页脚的空白带
  // （#1883/#1926）。Width 仍报告自然范围，以便父级仍能
  // 看到“放不下”并继续收缩。
  if (textWrap.startsWith('truncate') && dimensions.width >= 1 && width > 0 && width < 1) {
    return { width: dimensions.width, height: 1 };
  }
  // 换行模式必须传到下方的 wrapText：绘制仍在此处换行
  // 分数宽度（每行一个字素），因此折行计数
  // 未截断的文本不是该节点占据的高度（#1933）。

  // 对于内嵌换行的文本（预换行内容），避免再次换行
  // 当布局请求固有尺寸（Undefined 模式）时，使用测量宽度。
  // 这防止 min/max 尺寸检查期间高度膨胀。
  //
  // 然而，当布局提供实际约束时（Exactly 或 AtMost 模式），
  // 我们必须遵守它并在该宽度下测量。否则，如果实际
  // 渲染宽度小于自然宽度时，文本会换行到
  // 行数超过布局预期，导致内容被截断。
  if (text.includes('\n') && widthMode === LayoutMeasureMode.Undefined) {
    const effectiveWidth = Math.max(width, dimensions.width);
    return measureText(text, effectiveWidth);
  }

  const wrappedText = wrapText(text, width, textWrap);
  // 包装器已选择了物理行。重新应用基于宽度的
  // 在分数宽度下，此处的行计数会重复计算尾随空格。
  return measureText(wrappedText, Infinity);
}

// ink-raw-ansi 节点持有已预渲染且尺寸已知的 ANSI 字符串。
// 无 stringWidth、无换行、无制表符展开——由生产者（如 ColorDiff）负责
// 已换行到目标宽度，且每一行恰好是一个终端行。
const measureRawAnsiNode = function (node: DOMElement): {
  width: number;
  height: number;
} {
  return {
    width: node.attributes['rawWidth'] as number,
    height: node.attributes['rawHeight'] as number,
  };
};

/**
 * 将节点及其所有祖先标记为脏以重新渲染。
 * 若为文本节点，还会将 yoga 标记为脏以重新测量文本。
 * @param node - 要标记其脏链的节点；为 undefined 时为空操作。
 */
export const markDirty = (node?: DOMNode): void => {
  let current: DOMNode | undefined = node;
  let markedYoga = false;

  while (current) {
    if (current.nodeName !== '#text') {
      current.dirty = true;
      // 剔除可能清除绘制脏位而不准备已变化的文本。
      // 在变更时失效，以便重入不会复用陈旧内容。
      textPaintCache.delete(current);
      // 仅在具有测量函数的叶节点上将 yoga 标记为脏
      if (
        !markedYoga &&
        (current.nodeName === 'ink-text' || current.nodeName === 'ink-raw-ansi') &&
        current.yogaNode
      ) {
        current.yogaNode.markDirty();
        markedYoga = true;
      }
    }
    current = current.parentNode;
  }
};

/**
 * 使整个子树的缓存布局失效——这是对视口变化的响应。
 *
 * {@link markDirty} 从内容发生变化的单个节点*向上*遍历，
 * 这对所有普通变更都是正确形态：一个节点是新的，
 * 其祖先需要知道。而尺寸调整是相反形态。树中没有任何
 * 节点变化，但其中的每个测量都是针对一个已不存在的宽度
 * 得出的——因此失效必须反向运行，一直下到叶子节点，
 * 否则从未被触碰的节点会继续用它们为旧终端计算出的尺寸
 * 作答。
 *
 * @param node - 子树根；为 undefined 时无操作。
 */
export const markTreeDirty = (node?: DOMNode): void => {
  const stack: DOMNode[] = node === undefined ? [] : [node];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.nodeName === '#text') continue;
    const element = current as DOMElement;
    element.dirty = true;
    textPaintCache.delete(element);
    // markDirty() 仅对带有测量函数的 yoga 节点合法；
    // 那些正好是两种文本节点类型（见 createNode）。
    if (
      (current.nodeName === 'ink-text' || current.nodeName === 'ink-raw-ansi') &&
      current.yogaNode
    ) {
      current.yogaNode.markDirty();
    }
    for (const child of element.childNodes) stack.push(child);
  }
};

/**
 * 丢弃 `node` 下所有缓存的文本绘制结果，且不触碰 yoga 的脏标记。
 * 用于强制全量重绘（resetFramesForAltScreen / forceRedraw），
 * 确保重新推导的帧不会复用上一帧已准备好的文本。
 * @param node - 子树根；为 undefined 时不做任何操作。
 */
export const clearTextPaintCache = (node?: DOMNode): void => {
  if (node === undefined) return;
  const stack: DOMNode[] = [node];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.nodeName === '#text') continue;
    textPaintCache.delete(current as DOMElement);
    for (const child of current.childNodes) stack.push(child);
  }
};

/**
 * 走到根节点并调用其 onRender（节流的 scheduleRender）。
 * 用于应触发 Ink 帧而不经过 React 协调器的
 * DOM 级变更（scrollTop 变化）。与 markDirty()
 * 配合，使渲染器知道要重新求值哪个子树。
 * @param node - 从其向上走的节点；为 undefined 时无操作。
 */
export const scheduleRenderFrom = (node?: DOMNode): void => {
  let cur: DOMNode | undefined = node;
  while (cur?.parentNode) cur = cur.parentNode;
  if (cur && cur.nodeName !== '#text') cur.onRender?.();
};

/**
 * 替换文本节点的值；未变化时跳过写入，
 * 否则将该节点标记为脏。
 * @param node - 要更新的文本节点。
 * @param text - 新的文本值；非字符串会被转为字符串。
 */
export const setTextNodeValue = (node: TextNode, text: string): void => {
  if (typeof text !== 'string') {
    text = String(text);
  }

  // 若未变化则跳过
  if (node.nodeValue === text) {
    return;
  }

  node.nodeValue = text;
  markDirty(node);
};

function isDOMElement(node: DOMElement | TextNode): node is DOMElement {
  return node.nodeName !== '#text';
}

/**
 * 在释放前清除节点及其整个子树上的 yogaNode 引用。
 * freeRecursive() 会释放该节点及其所有子节点，因此必须清除每个引用
 * 以防止悬空指针。
 * @param node - 要清除其子树的节点。
 */
export const clearYogaNodeReferences = (node: DOMElement | TextNode): void => {
  if ('childNodes' in node) {
    for (const child of node.childNodes) {
      clearYogaNodeReferences(child);
    }
  }
  node.yogaNode = undefined;
};

/**
 * 查找负责屏幕行 `y` 处内容的 React 组件栈。
 *
 * 对 DOM 树做 DFS 并累加 yoga 偏移。返回包围盒
 * 包含 `y` 的最深节点的 debugOwnerChain。在 log-update
 * 触发完整重置时由 ink.tsx 调用，以将闪烁归因到其源头。
 *
 * 仅在设置了 MOSS_TUI_DEBUG_REPAINTS 时有用（否则链为
 * undefined，本函数返回 []）。
 * @param root - 要搜索的 ink-root 元素。
 * @param y - 要定位的屏幕行。
 * @returns 包含 `y` 的最深节点的 debugOwnerChain；无记录时
 *   返回空数组。
 */
export function findOwnerChainAtRow(root: DOMElement, y: number): string[] {
  let best: string[] = [];
  walk(root, 0);
  return best;

  function walk(node: DOMElement, offsetY: number): void {
    const yoga = node.yogaNode;
    if (!yoga || yoga.getDisplay() === LayoutDisplay.None) return;

    const top = offsetY + yoga.getComputedTop();
    const height = yoga.getComputedHeight();
    if (y < top || y >= top + height) return;

    if (node.debugOwnerChain) best = node.debugOwnerChain;

    for (const child of node.childNodes) {
      if (isDOMElement(child)) walk(child, top);
    }
  }
}
