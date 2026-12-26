// UI/TUI/src/ink/hit-test.ts
import { logError } from '../lib/log';
import type { DOMElement } from './dom';
import { ClickEvent } from './events/click-event';
import { ContextMenuEvent } from './events/context-menu-event';
import type { DragEvent } from './events/drag-event';
import type { EventHandlerProps } from './events/event-handlers';
import { PointerEvent } from './events/pointer-event';
import { WheelEvent } from './events/wheel-event';
import { nodeCache } from './node-cache';
import { dispatcher } from './reconciler';
import { getAbsoluteHitList } from './render-node-to-output';

/**
 * 找到渲染矩形包含 (col, row) 的最深 DOM 元素。
 *
 * 使用 renderNodeToOutput 填充的 nodeCache——矩形处于屏幕坐标，所有偏移
 * （包括 scrollTop 平移）都已施加。子节点按逆序遍历，因此较后的兄弟（绘制
 * 在上层）优先。不在 nodeCache 中的节点（本帧未渲染，或缺少 yogaNode）连同
 * 其子树一起跳过。
 *
 * 不要求祖先包含：未裁剪节点的子节点可以在父矩形之外绘制（并接收命中）——
 * 负边距（PageMargin 出血行：转录边栏导轨位于终端边缘，而它的祖先止于内容
 * 列）和普通溢出。在这样的节点处剪枝会让溢出区域对鼠标失效。只有被裁剪的
 * 节点（overflow hidden/scroll）才约束其子树并剪枝。每个节点仍以自己的矩形
 * 为门禁，因此只要点落在被裁剪的子树内（转录 ScrollBox 会剪掉其下的一切），
 * 遍历就保持廉价。
 *
 * 即使命中的节点没有 onClick 也会返回——dispatchClick 会沿 parentNode 向上
 * 查找处理函数。
 * @param node - 要测试的子树根。
 * @param col - 要测试的屏幕列。
 * @param row - 要测试的屏幕行。
 * @returns 矩形包含 (col, row) 的最深元素，或 null。
 */
function hitTest(node: DOMElement, col: number, row: number): DOMElement | null {
  const rect = nodeCache.get(node);
  if (!rect) return null;
  const inside =
    col >= rect.x && col < rect.x + rect.width && row >= rect.y && row < rect.y + rect.height;
  if (!inside) {
    const style = node.style;
    const overflowX = style.overflowX ?? style.overflow;
    const overflowY = style.overflowY ?? style.overflow;
    const clipped =
      overflowX === 'hidden' ||
      overflowX === 'scroll' ||
      overflowY === 'hidden' ||
      overflowY === 'scroll';
    // 被裁剪的节点限制其子树：没有子节点能位于某个点
    // 在裁剪区域之外。未裁剪节点不会——仍然向下遍历并让
    // 由每个子节点自身的矩形决定（见上面的溢出说明）。
    if (clipped) return null;
  }
  // 后面的同级绘制在上层；逆序遍历返回最顶层的命中。
  for (let i = node.childNodes.length - 1; i >= 0; i--) {
    const child = node.childNodes[i]!;
    if (child.nodeName === '#text') continue;
    const hit = hitTest(child, col, row);
    if (hit) return hit;
  }
  return inside ? node : null;
}

// 全树命中测试调用计数器。回归测试（verify-hover-coalesce）
// 重置它并断言无关注快速路径确实跳过了工作。良性
// 在生产环境中 — 单调计数器，绝不在热路径读取。
let hitTestWithOverlaysCount = 0;

/**
 * 与 hitTest 相同，但感知浮层：绝对定位的节点可以绘制在
 * 每个祖先矩形之外（OverlayAbove 的 `bottom:'100%'` 选择器
 * 浮在对话记录之上），因此普通的包含递归永远到不了它们——
 * 对选择器的点击反而落在 ScrollBox 的行中。先检查
 * 当前帧的绝对命中列表，按绘制顺序反向（越晚 = 视觉上
 * 越靠上），然后再回退到流内树。
 * @param root - 用于流内回退的树根。
 * @param col - 要测试的屏幕列。
 * @param row - 要测试的屏幕行。
 * @returns (col, row) 处最深的元素，或 null。
 */
function hitTestWithOverlays(root: DOMElement, col: number, row: number): DOMElement | null {
  hitTestWithOverlaysCount++;
  const overlays = getAbsoluteHitList();
  for (let i = overlays.length - 1; i >= 0; i--) {
    const { node, rect } = overlays[i]!;
    if (col >= rect.x && col < rect.x + rect.width && row >= rect.y && row < rect.y + rect.height) {
      // hitTest 通过 nodeCache 重新检查包含关系并正常下降；
      // 更深处嵌套的绝对定位元素本身也在列表中，并已
      // 已提供（更晚的绘制顺序）的在上方。
      const hit = hitTest(node, col, row);
      if (hit) return hit;
    }
  }
  return hitTest(root, col, row);
}

/** 查找最近的可点击处理器所有者，而不是其命中的文本子节点。 */
export function findClickTarget(root: DOMElement, col: number, row: number): DOMElement | null {
  let node: DOMElement | undefined = hitTestWithOverlays(root, col, row) ?? undefined;
  while (node) {
    if (node._eventHandlers?.onClick) return node;
    node = node.parentNode;
  }
  return null;
}

/**
 * 在 (col, row) 处对根节点做命中测试，并从最深的包含节点
 * 沿 parentNode 向上冒泡 ClickEvent。只有带有 onClick 处理器的
 * 节点会触发。当处理器调用 stopImmediatePropagation() 时停止。
 * 若至少触发了一个 onClick 处理器则返回 true。
 *
 * 每次处理器调用相互隔离：抛出异常的处理器会被记录，
 * 冒泡继续，因此一个损坏的 onClick 无法吞掉来自
 * 其祖先或输入批次其余部分的点击。
 *
 * @param root - 要命中测试的树根。
 * @param col - 点击位置的屏幕列。
 * @param row - 点击位置的屏幕行。
 * @param cellIsBlank - 被点击的单元格是否为空白，随事件报告。
 * @param button - 原始 SGR 释放字节（携带 shift/alt/ctrl 修饰键位）。
 * @returns 至少触发一个 onClick 处理器时返回 true。
 */
export function dispatchClick(
  root: DOMElement,
  col: number,
  row: number,
  cellIsBlank = false,
  button = 0,
): boolean {
  let target: DOMElement | undefined = hitTestWithOverlays(root, col, row) ?? undefined;
  if (!target) return false;

  // 点击聚焦：找到最近的可聚焦祖先并聚焦它。
  // 根始终是 ink-root，它拥有 FocusManager。
  if (root.focusManager) {
    let focusTarget: DOMElement | undefined = target;
    while (focusTarget) {
      if (typeof focusTarget.attributes['tabIndex'] === 'number') {
        root.focusManager.handleClickFocus(focusTarget);
        break;
      }
      focusTarget = focusTarget.parentNode;
    }
  }
  const event = new ClickEvent(col, row, cellIsBlank, { button });
  let handled = false;
  while (target) {
    const handler = target._eventHandlers?.onClick as ((event: ClickEvent) => void) | undefined;
    if (handler) {
      handled = true;
      const rect = nodeCache.get(target);
      if (rect) {
        event.localCol = col - rect.x;
        event.localRow = row - rect.y;
      } else {
        event.localCol = 0;
        event.localRow = 0;
      }
      try {
        handler(event);
      } catch (error) {
        logError(error);
      }
      if (event.didStopImmediatePropagation()) return true;
    }
    target = target.parentNode;
  }
  return handled;
}

/**
 * 在 (col, row) 处对根节点做命中测试，并从最深的包含节点
 * 沿 parentNode 向上冒泡 ContextMenuEvent。只有带有
 * onContextMenu 处理器的节点会触发。当处理器调用
 * stopImmediatePropagation() 时停止。若至少触发了一个 onContextMenu
 * 处理器则返回 true。
 *
 * 与 dispatchClick 不同，此函数不会移动焦点：菜单是按压时的
 * 交互，由目标自身的处理器决定焦点是否跟随。
 * 处理器隔离与 dispatchClick 一致——抛出异常的处理器会被记录，
 * 冒泡继续。
 *
 * @param root - 要命中测试的树根。
 * @param col - 按压位置的屏幕列。
 * @param row - 按压位置的屏幕行。
 * @param button - 原始 SGR 按压字节（低位 2 = 右键，携带
 *   shift/alt/ctrl 修饰键位）。
 * @returns 至少触发一个 onContextMenu 处理器时返回 true。
 */
export function dispatchContextMenu(
  root: DOMElement,
  col: number,
  row: number,
  button = 0,
): boolean {
  const target = hitTestWithOverlays(root, col, row);
  if (!target) return false;
  const event = new ContextMenuEvent(col, row, { button });
  let node: DOMElement | undefined = target;
  let handled = false;
  while (node) {
    const handler = node._eventHandlers?.onContextMenu as
      ((event: ContextMenuEvent) => void) | undefined;
    if (handler) {
      handled = true;
      const rect = nodeCache.get(node);
      if (rect) {
        event.localCol = col - rect.x;
        event.localRow = row - rect.y;
      } else {
        event.localCol = 0;
        event.localRow = 0;
      }
      try {
        handler(event);
      } catch (error) {
        logError(error);
      }
      if (event.didStopImmediatePropagation()) return true;
    }
    node = node.parentNode;
  }
  return handled;
}

/**
 * 查找 (col, row) 处的拖拽目标：对根做命中测试（浮层感知，
 * 与 dispatchClick 一致），然后从最深的命中节点沿祖先链
 * 向上遍历，返回第一个携带 onDragStart 处理器的节点。
 * 该节点被捕获为拖拽会话目标——即使指针离开其矩形，
 * 后续 dragmove/dragend 事件仍从它冒泡。
 *
 * @param root - 要命中测试的树根。
 * @param col - 按下时的屏幕列。
 * @param row - 按下时的屏幕行。
 * @returns 带 onDragStart 处理器的最深节点；命中节点的祖先中
 *   没有拖拽目标时为 null。
 */
export function findDragTarget(root: DOMElement, col: number, row: number): DOMElement | null {
  let node: DOMElement | undefined = hitTestWithOverlays(root, col, row) ?? undefined;
  while (node) {
    if (node._eventHandlers?.onDragStart) return node;
    node = node.parentNode;
  }
  return null;
}

/**
 * 将拖拽事件（dragstart/dragmove/dragend）从捕获的拖拽会话
 * 目标沿 parentNode 向上冒泡。处理器 prop 按事件类型
 * 查找（onDragStart/onDragMove/onDragEnd）。当某个
 * 处理器调用 stopImmediatePropagation() 时停止。处理器隔离与
 * dispatchClick 一致——抛异常的处理器会被记录日志，冒泡
 * 继续。
 *
 * 与 dispatchClick 不同，目标来自按下时捕获的拖拽会话，
 * 而不是重新做命中测试：如同 DOM 元素捕获，
 * 拖拽源在整个手势期间持续接收事件。
 *
 * @param target - 捕获的拖拽会话目标节点。
 * @param event - 要分派的拖拽事件。
 */
export function dispatchDragEvent(target: DOMElement, event: DragEvent): void {
  // 使用共享分发器，以便 target/currentTarget/eventPhase、
  // stopPropagation、异常隔离和 React 更新优先级与
  // 终端事件模型的其余部分。移动是连续的；生命周期边界
  // 是离散的用户操作。
  if (event.type === 'dragmove') dispatcher.dispatchContinuous(target, event);
  else dispatcher.dispatchDiscrete(target, event);
}

/**
 * 对每个被追踪的悬停节点触发 onMouseLeave，然后清空集合。
 *
 * 指针状态重置（切换备用屏幕、终端尺寸变化）会丢弃悬停
 * 集合，因为计算它所依据的几何信息已不存在。但这些节点
 * 背后的 React 组件仍保持 `hovered=true` 状态：仅 `set.clear()`
 * 从不告诉它们指针“离开”了，于是重置前经过的每一行
 * 都会永久保留高亮——下一次移动事件只会在新行上触发
 * enter（旧节点已不在集合中，因此不会有 diff 产生它们的
 * leave）。先触发 leave 才能让这次重置对这些行不可见。
 *
 * @param hovered - 被追踪的悬停集合；原地清空。
 * @param col - 合成 leave 事件的指针列（-1 = 未知）。
 * @param row - 合成 leave 事件的指针行。
 */
export function clearHovered(hovered: Set<DOMElement>, col = -1, row = -1): void {
  for (const node of hovered) {
    hovered.delete(node);
    // 已分离的节点（屏幕已在我们脚下被换走）不能
    // 不再重新渲染——跳过它们；它们的组件状态随
    // 无论如何都是子树。
    if (!node.parentNode) continue;
    const handler = (node._eventHandlers as EventHandlerProps | undefined)?.onMouseLeave;
    if (handler) {
      try {
        handler(new PointerEvent('hover', col, row, { action: 'move' }));
      } catch (error) {
        logError(error);
      }
    }
  }
}

/**
 * 将滚轮事件路由到指针下的 ScrollBox（或任意 onWheel 处理器）。
 * 通过共享 Dispatcher 以 continuous 优先级分派，
 * 使事件从最深的命中节点冒泡，React 也能在正确的
 * lane 中调度状态更新。
 *
 * @param root - 要命中测试的树根。
 * @param col - 滚轮事件的屏幕列。
 * @param row - 滚轮事件的屏幕行。
 * @param deltaY - 要滚动的行数（正数 = 向下滚动）。
 * @param deltaX - 要滚动的列数（正数 = 向右；仅供参考）。
 * @param button - 原始 SGR 字节（携带修饰键位）。
 * @returns 指针下存在 onWheel 处理器时为 true。
 */
export function dispatchWheel(
  root: DOMElement,
  col: number,
  row: number,
  deltaY: number,
  deltaX = 0,
  button = 0,
): boolean {
  const target = hitTestWithOverlays(root, col, row);
  if (!target) return false;
  // 是否有任何祖先（含目标）携带 onWheel 处理程序？
  let node: DOMElement | undefined = target;
  let hasHandler = false;
  while (node && !hasHandler) {
    hasHandler = Boolean(node._eventHandlers?.onWheel);
    node = node.parentNode;
  }
  if (!hasHandler) return false;
  const event = new WheelEvent(col, row, deltaY, deltaX, { button });
  dispatcher.dispatchContinuous(target, event);
  return true;
}

// ── 无兴趣矩形快速路径（悬停性能） ─────────────────────────────────────────────────
// 当悬停命中确认其祖先链惰性且命中为
// 无重叠关注兄弟/绝对层的叶子区域时，该
// 节点的矩形缓存于此。
// 矩形内后续的移动事件跳过全树命中测试：
// hover 是状态差异，且惰性区域无法产生 enter/leave，因此
// 在矩形有效期间结果完全相同。该缓存严格
// 每帧：invalidateNoInterestRect() 在每次 React 提交时运行
// （ink.tsx onComputeLayout——处理器在重渲染期间附加/分离）以及
// 在每次渲染流程的顶部（renderer.ts——滚动排空及其他
// 几何变化而不发生提交）。指针状态重置（resize、
// 备用屏切换）也会使其失效。矩形之外的点会重新进入
// 立即走正常命中测试，因此离开区域绝不会错过一次
// 处理器。
type NoInterestRect = { x: number; y: number; width: number; height: number };
// 按根隔离：多个 Ink 实例可在测试/嵌入方中共存，且必须
// 绝不复用另一棵树的几何信息。
let noInterestRects = new WeakMap<DOMElement, NoInterestRect>();

/**
 * 可选的悬停兴趣探测函数，在判断某区域是否对悬停无响应时调用。
 * 提示框系统在此注册一个谓词，使带提示框的节点永远不会被
 * “无兴趣”快速路径跳过。为 null（默认）时表示只考虑 React 的
 * enter/leave 处理器。
 */
let hoverInterestProbe: ((node: DOMElement) => boolean) | null = null;

/**
 * 丢弃缓存的无关注矩形。在每次渲染提交时以及每次渲染
 * 过程开始时调用（参见上方的缓存文档）；也在
 * 指针状态重置时调用。幂等且实际上无开销。
 */
export function invalidateNoInterestRect(): void {
  noInterestRects = new WeakMap();
}

/** 节点是否参与悬停语义（处理器或 tooltip 探测）。 */
function hasHoverInterest(node: DOMElement): boolean {
  const h = node._eventHandlers as EventHandlerProps | undefined;
  if (h?.onMouseEnter || h?.onMouseLeave) return true;
  return hoverInterestProbe?.(node) === true;
}

/**
 * 对重叠的兄弟/绝对定位候选做快速失败的子树扫描。
 * 像 hitTest 一样跳过文本子节点。
 */
function subtreeHasHoverInterest(node: DOMElement): boolean {
  for (const childNode of node.childNodes) {
    if (childNode.nodeName === '#text') continue;
    const child = childNode as DOMElement;
    if (hasHoverInterest(child) || subtreeHasHoverInterest(child)) return true;
  }
  return false;
}

function hasElementChildren(node: DOMElement): boolean {
  return node.childNodes.some((child) => child.nodeName !== '#text');
}

function rectsOverlap(left: NoInterestRect, right: NoInterestRect): boolean {
  return !(
    right.x >= left.x + left.width ||
    right.x + right.width <= left.x ||
    right.y >= left.y + left.height ||
    right.y + right.height <= left.y
  );
}

/** 候选项内部是否存在可胜出的、关注悬停的常规流兄弟节点。 */
function overlappingSiblingHasHoverInterest(hit: DOMElement, rect: NoInterestRect): boolean {
  let branch: DOMElement = hit;
  for (let parent = hit.parentNode; parent; parent = parent.parentNode) {
    for (const siblingNode of parent.childNodes) {
      if (siblingNode === branch || siblingNode.nodeName === '#text') continue;
      const sibling = siblingNode as DOMElement;
      const siblingRect = nodeCache.get(sibling);
      if (
        siblingRect &&
        rectsOverlap(rect, siblingRect) &&
        (hasHoverInterest(sibling) || subtreeHasHoverInterest(sibling))
      ) {
        return true;
      }
    }
    branch = parent;
  }
  return false;
}

/** 关注悬停的绝对定位层是否与候选惰性矩形重叠。 */
function overlappingAbsoluteHasHoverInterest(rect: NoInterestRect): boolean {
  for (const entry of getAbsoluteHitList()) {
    const overlay = entry.rect;
    if (!rectsOverlap(rect, overlay)) continue;
    if (subtreeHasHoverInterest(entry.node)) return true;
    for (let node: DOMElement | undefined = entry.node; node; node = node.parentNode) {
      if (hasHoverInterest(node)) return true;
    }
  }
  return false;
}

/**
 * 指针移动时触发 onMouseEnter/onMouseLeave。类似 DOM 的
 * mouseenter/mouseleave：*不*冒泡——在子节点间移动不会在父节点上
 * 重新触发。从命中节点向上遍历，收集每个带悬停处理器的祖先；
 * 与之前的悬停集合做差异比较；对退出的节点触发 leave，
 * 对进入的节点触发 enter。
 *
 * 处理器接收带指针位置的 PointerEvent（'hover'）；
 * 现有的 `() => void` 处理器直接忽略该参数。每次调用相互隔离，
 * 因此一个抛异常的处理器不会破坏其余差异处理。
 *
 * 原地修改 `hovered`，使调用方（App 实例）可跨调用持有它。
 * 当命中为 null 时清空集合（光标移入未渲染的间隙或移出根矩形）。
 * @param root - 要命中测试的树根。
 * @param col - 指针的屏幕列。
 * @param row - 指针的屏幕行。
 * @param hovered - 之前的悬停元素集合；原地更新。
 */
export function dispatchHover(
  root: DOMElement,
  col: number,
  row: number,
  hovered: Set<DOMElement>,
): void {
  const next = new Set<DOMElement>();
  const cached = noInterestRects.get(root);
  if (
    cached &&
    col >= cached.x &&
    col < cached.x + cached.width &&
    row >= cached.y &&
    row < cached.y + cached.height
  ) {
    // Pointer still inside the last confirmed hover-inert rect: skip the
    // full-tree hit-test. `next` stays empty — exactly what a real
    // hit-test would produce while the rect is valid (the handler topology
    // is frozen between commits and every commit/frame invalidates the
    // cache). The diff below still runs, firing any pending leaves
    // defensively (hovered is empty here by construction — the rect is
    // only cached right after the diff emptied it).
  } else {
    let hit: DOMElement | undefined = hitTestWithOverlays(root, col, row) ?? undefined;
    // 链遍历收集 enter/leave 集合，并决定缓存
    // 资格：仅当命中链中没有节点……时才信任该 rect
    // 有任何悬停兴趣。
    let chainInert = true;
    for (let node = hit; node; node = node.parentNode) {
      const h = node._eventHandlers as EventHandlerProps | undefined;
      if (h?.onMouseEnter || h?.onMouseLeave) {
        next.add(node);
        chainInert = false;
      } else if (hasHoverInterest(node)) {
        // 没有 enter/leave 处理程序的 Tooltip 兴趣：保持该区域
        // 移出无关注缓存，而不加入悬停集合。
        chainInert = false;
      }
    }
    if (chainInert && hit) {
      const rect = nodeCache.get(hit);
      // 只缓存叶子命中区域。带有元素……的空容器
      // 后代可能覆盖巨大区域；递归扫描该子树
      // 每次移动都是 O(tree)，而缓存它可能隐藏后代。
      // 重叠的相关同级/绝对定位层也会取消
      // 矩形，因为它们可能成为其内部其他位置的最顶层命中。
      if (
        rect &&
        rect.width > 0 &&
        rect.height > 0 &&
        !hasElementChildren(hit) &&
        !overlappingSiblingHasHoverInterest(hit, rect) &&
        !overlappingAbsoluteHasHoverInterest(rect)
      ) {
        // 复制字段——nodeCache 条目每帧替换，且
        // 缓存在帧边界无论如何都会失效，但绝不要别名。
        noInterestRects.set(root, {
          x: rect.x,
          y: rect.y,
          width: rect.width,
          height: rect.height,
        });
      }
    }
  }
  for (const old of hovered) {
    if (!next.has(old)) {
      hovered.delete(old);
      // 跳过已分离节点上的处理程序（在鼠标事件之间被移除）
      if (old.parentNode) {
        const handler = (old._eventHandlers as EventHandlerProps | undefined)?.onMouseLeave;
        if (handler) {
          try {
            handler(new PointerEvent('hover', col, row, { action: 'move' }));
          } catch (error) {
            logError(error);
          }
        }
      }
    }
  }
  for (const n of next) {
    if (!hovered.has(n)) {
      hovered.add(n);
      const handler = (n._eventHandlers as EventHandlerProps | undefined)?.onMouseEnter;
      if (handler) {
        try {
          handler(new PointerEvent('hover', col, row, { action: 'move' }));
        } catch (error) {
          logError(error);
        }
      }
    }
  }
}
