// UI/TUI/src/ink/focus.ts
import type { DOMElement } from './dom';
import { FocusEvent } from './events/focus-event';

const MAX_FOCUS_STACK = 32;

/**
 * Ink 终端 UI 的类 DOM 焦点管理器。
 *
 * 纯状态 —— 跟踪 activeElement 和一个焦点栈。不持有对
 * 树的引用；需要遍历树时由调用方传入根。
 *
 * 存储在根 DOMElement 上，使任何节点都能通过遍历
 * parentNode 到达它（类似浏览器的 `node.ownerDocument`）。
 */
export class FocusManager {
  /** 当前拥有焦点的元素，无聚焦时为 null。 */
  activeElement: DOMElement | null = null;
  private dispatchFocusEvent: (target: DOMElement, event: FocusEvent) => boolean;
  private enabled = true;
  private focusStack: DOMElement[] = [];

  constructor(dispatchFocusEvent: (target: DOMElement, event: FocusEvent) => boolean) {
    this.dispatchFocusEvent = dispatchFocusEvent;
  }

  /**
   * 将焦点移到节点。
   * @param node - 要聚焦的元素。
   */
  focus(node: DOMElement): void {
    if (node === this.activeElement) return;
    if (!this.enabled) return;

    const previous = this.activeElement;
    if (previous) {
      // 压入前先去重，防止 Tab 循环导致无界增长
      const idx = this.focusStack.indexOf(previous);
      if (idx !== -1) this.focusStack.splice(idx, 1);
      this.focusStack.push(previous);
      if (this.focusStack.length > MAX_FOCUS_STACK) this.focusStack.shift();
      this.dispatchFocusEvent(previous, new FocusEvent('blur', node));
    }
    this.activeElement = node;
    this.dispatchFocusEvent(node, new FocusEvent('focus', previous));
  }

  /** 从活动元素移除焦点，并派发 blur 事件。 */
  blur(): void {
    if (!this.activeElement) return;

    const previous = this.activeElement;
    this.activeElement = null;
    this.dispatchFocusEvent(previous, new FocusEvent('blur', null));
  }

  /**
   * 当节点从树中移除时由协调器调用。
   * 同时处理该节点本身以及被移除子树内任何拥有焦点的后代。
   * 派发 blur 并从栈中恢复焦点。
   * @param node - 被移除的元素。
   * @param root - 用于检测元素是否仍已挂载的树根。
   */
  handleNodeRemoved(node: DOMElement, root: DOMElement): void {
    // 从栈中移除该节点及其所有后代
    this.focusStack = this.focusStack.filter((n) => n !== node && isInTree(n, root));

    // 检查 activeElement 是已移除节点还是其后代
    if (!this.activeElement) return;
    if (this.activeElement !== node && isInTree(this.activeElement, root)) {
      return;
    }

    const removed = this.activeElement;
    this.activeElement = null;
    this.dispatchFocusEvent(removed, new FocusEvent('blur', null));

    // 将焦点恢复到最近一个仍挂载的元素
    while (this.focusStack.length > 0) {
      const candidate = this.focusStack.pop()!;
      if (isInTree(candidate, root)) {
        this.activeElement = candidate;
        this.dispatchFocusEvent(candidate, new FocusEvent('focus', removed));
        return;
      }
    }
  }

  /**
   * 节点挂载时若请求自动聚焦则聚焦它。
   * @param node - 要聚焦的元素。
   */
  handleAutoFocus(node: DOMElement): void {
    this.focus(node);
  }

  /**
   * 当节点被点击且带有数值型 `tabIndex` 时聚焦它。
   * @param node - 被点击的元素。
   */
  handleClickFocus(node: DOMElement): void {
    const tabIndex = node.attributes['tabIndex'];
    if (typeof tabIndex !== 'number') return;
    this.focus(node);
  }

  /** 禁用后重新启用焦点跟踪。 */
  enable(): void {
    this.enabled = true;
  }

  /** 禁用焦点跟踪：焦点请求在重新启用前会被忽略。 */
  disable(): void {
    this.enabled = false;
  }

  /**
   * 将焦点移到树中下一个可 Tab 聚焦的元素。
   * @param root - 循环其可 Tab 聚焦元素的树根。
   */
  focusNext(root: DOMElement): void {
    this.moveFocus(1, root);
  }

  /**
   * 将焦点移到树中的上一个可 Tab 聚焦元素。
   * @param root - 在其可 Tab 聚焦元素间循环的树根。
   */
  focusPrevious(root: DOMElement): void {
    this.moveFocus(-1, root);
  }

  private moveFocus(direction: 1 | -1, root: DOMElement): void {
    if (!this.enabled) return;

    const tabbable = collectTabbable(root);
    if (tabbable.length === 0) return;

    const currentIndex = this.activeElement ? tabbable.indexOf(this.activeElement) : -1;

    const nextIndex =
      currentIndex === -1
        ? direction === 1
          ? 0
          : tabbable.length - 1
        : (currentIndex + direction + tabbable.length) % tabbable.length;

    const next = tabbable[nextIndex];
    if (next) {
      this.focus(next);
    }
  }
}

function collectTabbable(root: DOMElement): DOMElement[] {
  const result: DOMElement[] = [];
  walkTree(root, result);
  return result;
}

function walkTree(node: DOMElement, result: DOMElement[]): void {
  const tabIndex = node.attributes['tabIndex'];
  if (typeof tabIndex === 'number' && tabIndex >= 0) {
    result.push(node);
  }

  for (const child of node.childNodes) {
    if (child.nodeName !== '#text') {
      walkTree(child, result);
    }
  }
}

function isInTree(node: DOMElement, root: DOMElement): boolean {
  let current: DOMElement | undefined = node;
  while (current) {
    if (current === root) return true;
    current = current.parentNode;
  }
  return false;
}

/**
 * 向上遍历到根节点并返回它。根节点是持有
 * FocusManager 的节点——类似浏览器的 `node.getRootNode()`。
 * @param node - 起始向上遍历的节点。
 * @returns 持有 FocusManager 的最近祖先。
 */
export function getRootNode(node: DOMElement): DOMElement {
  let current: DOMElement | undefined = node;
  while (current) {
    if (current.focusManager) return current;
    current = current.parentNode;
  }
  throw new Error('Node is not in a tree with a FocusManager');
}

/**
 * 向上遍历到根节点并返回其 FocusManager。
 * 类似浏览器的 `node.ownerDocument`——焦点属于根节点。
 * @param node - 起始向上遍历的节点。
 * @returns 根节点的 FocusManager。
 */
export function getFocusManager(node: DOMElement): FocusManager {
  return getRootNode(node).focusManager!;
}
