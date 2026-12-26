// UI/TUI/src/ink/reconciler.ts
import { appendFileSync } from 'node:fs';

import createReconciler from 'react-reconciler';

import { isEnvTruthy } from '../lib/env-utils';
import { getYogaCounters } from '../native-ts/yoga-layout';
import {
  appendChildNode,
  clearYogaNodeReferences,
  createNode,
  createTextNode,
  type DOMElement,
  type DOMNodeAttribute,
  type ElementNames,
  insertBeforeNode,
  markDirty,
  removeChildNode,
  setAttribute,
  setStyle,
  setTextNodeValue,
  setTextStyles,
  type TextNode,
} from './dom';
import { Dispatcher } from './events/dispatcher';
import { EVENT_HANDLER_PROPS } from './events/event-handlers';
import { getFocusManager, getRootNode } from './focus';
import { LayoutDisplay } from './layout/node';
import { type Styles, styles as applyStyles, type TextStyles } from './styles';

// 我们需要有条件地执行 devtools 连接，以避免
// 意外破坏其他第三方代码。
// See https://github.com/vadimdemedes/ink/issues/384
if (process.env.NODE_ENV === 'development') {
  try {
    void import('./devtools');
  } catch (error: unknown) {
    if (error instanceof Error && 'code' in error && error.code === 'ERR_MODULE_NOT_FOUND') {
      console.warn(
        `
The environment variable DEV is set to true, so Ink tried to import \`react-devtools-core\`,
but this failed as it was not installed. Debugging with React Devtools requires it.

To install use this command:

$ npm install --save-dev react-devtools-core
        `.trim() + '\n',
      );
    } else {
      throw error;
    }
  }
}

// --

type AnyObject = Record<string, unknown>;

const diff = (before: AnyObject, after: AnyObject): AnyObject | undefined => {
  if (before === after) {
    return;
  }

  if (!before) {
    return after;
  }

  const changed: AnyObject = {};
  let isChanged = false;

  for (const key of Object.keys(before)) {
    const isDeleted = after ? !Object.hasOwn(after, key) : true;

    if (isDeleted) {
      changed[key] = undefined;
      isChanged = true;
    }
  }

  if (after) {
    for (const key of Object.keys(after)) {
      if (after[key] !== before[key]) {
        changed[key] = after[key];
        isChanged = true;
      }
    }
  }

  return isChanged ? changed : undefined;
};

const cleanupYogaNode = (node: DOMElement | TextNode): void => {
  const yogaNode = node.yogaNode;
  if (yogaNode) {
    yogaNode.unsetMeasureFunc();
    // 在释放之前清除所有引用，以防其他代码
    // 并发操作期间访问已释放的 WASM 内存
    clearYogaNodeReferences(node);
    yogaNode.freeRecursive();
  }
};

// --

type Props = Record<string, unknown>;

type HostContext = {
  isInsideText: boolean;
};

function setEventHandler(node: DOMElement, key: string, value: unknown): void {
  if (!node._eventHandlers) {
    node._eventHandlers = {};
  }
  node._eventHandlers[key] = value;
}

function applyProp(node: DOMElement, key: string, value: unknown): void {
  if (key === 'children') return;

  if (key === 'style') {
    setStyle(node, value as Styles);
    if (node.yogaNode) {
      applyStyles(node.yogaNode, value as Styles);
    }
    return;
  }

  if (key === 'textStyles') {
    node.textStyles = value as TextStyles;
    return;
  }

  if (EVENT_HANDLER_PROPS.has(key)) {
    setEventHandler(node, key, value);
    return;
  }

  setAttribute(node, key, value as DOMNodeAttribute);
}

// --

// react-reconciler 的 Fiber 形状——仅包含我们遍历的字段。第 5 个参数传给
// createInstance 就是 Fiber（react-reconciler.dev.js 中的 `workInProgress`）。
// _debugOwner 是渲染此元素的组件（仅开发构建）；
// 返回值是父 fiber（总是存在）。我们优先使用 _debugOwner，因为它
// 跳过 Box/Text 包装器到实际的具名组件。
type FiberLike = {
  elementType?: { displayName?: string; name?: string } | string | null;
  _debugOwner?: FiberLike | null;
  return?: FiberLike | null;
};

/**
 * 遍历 fiber 的 owner 链并返回渲染它的组件名称，
 * 跳过宿主元素。
 * @param fiber - 要遍历其 owner 链的 fiber。
 * @returns 组件显示名称，最外层在前。
 */
function getOwnerChain(fiber: unknown): string[] {
  const chain: string[] = [];
  const seen = new Set<unknown>();
  let cur = fiber as FiberLike | null | undefined;
  for (let i = 0; cur && i < 50; i++) {
    if (seen.has(cur)) break;
    seen.add(cur);
    const t = cur.elementType;
    const name =
      typeof t === 'function'
        ? (t as { displayName?: string; name?: string }).displayName ||
          (t as { displayName?: string; name?: string }).name
        : typeof t === 'string'
          ? undefined // 宿主元素（ink-box 等）—— 跳过
          : t?.displayName || t?.name;
    if (name && name !== chain[chain.length - 1]) chain.push(name);
    cur = cur._debugOwner ?? cur.return;
  }
  return chain;
}

let debugRepaints: boolean | undefined;
/**
 * 读取一次 MOSS_TUI_DEBUG_REPAINTS 标志并缓存。
 * @returns 是否启用重绘调试。
 */
export function isDebugRepaintsEnabled(): boolean {
  if (debugRepaints === undefined) {
    debugRepaints = isEnvTruthy(process.env.MOSS_TUI_DEBUG_REPAINTS);
  }
  return debugRepaints;
}

/** 将输入事件路由到已注册处理器的终端事件调度器。 */
export const dispatcher = new Dispatcher();

// --- COMMIT 插桩（临时调试） ---
// 调试插桩，只读一次即可
const COMMIT_LOG = process.env.MOSS_TUI_COMMIT_LOG;
let _commits = 0;
let _lastLog = 0;
let _lastCommitAt = 0;
let _maxGapMs = 0;
let _createCount = 0;
let _prepareAt = 0;
// --- END ---

// --- 滚动性能剖析（bench/scroll-e2e.sh 通过 getLastYogaMs 读取）---
// 由 ink.tsx 中的 onComputeLayout 包装器设置；onRender 读取它用于分阶段。
let _lastYogaMs = 0;
let _lastCommitMs = 0;
let _commitStart = 0;
/**
 * 记录当前提交的 yoga 布局耗时。
 * @param ms - 布局耗时（毫秒）。
 */
export function recordYogaMs(ms: number): void {
  _lastYogaMs = ms;
}
/**
 * 由 recordYogaMs 记录的 yoga 布局耗时。
 * @returns 布局耗时（毫秒）。
 */
export function getLastYogaMs(): number {
  return _lastYogaMs;
}
/** 标记当前 commit 的开始，用于 commit 时长剖析。 */
export function markCommitStart(): void {
  _commitStart = performance.now();
}
/**
 * 最后一次提交的耗时，从 markCommitStart 到 resetAfterCommit。
 * @returns 提交耗时（毫秒）。
 */
export function getLastCommitMs(): number {
  return _lastCommitMs;
}
/** 将所有提交和布局分析计数器重置为零。 */
export function resetProfileCounters(): void {
  _lastYogaMs = 0;
  _lastCommitMs = 0;
  _commitStart = 0;
}
// --- END ---

/**
 * 将 React 元素渲染到 Ink DOM 树的 react-reconciler 实例，
 * 并为更新优先级接入事件分发器。
 */
const reconciler = createReconciler<
  ElementNames,
  Props,
  DOMElement,
  DOMElement,
  TextNode,
  DOMElement,
  unknown,
  unknown,
  DOMElement,
  HostContext,
  null, // UpdatePayload —— React 19 中未使用
  NodeJS.Timeout,
  -1,
  null
>({
  getRootHostContext: () => ({ isInsideText: false }),
  prepareForCommit: () => {
    if (COMMIT_LOG) _prepareAt = performance.now();
    return null;
  },
  preparePortalMount: () => null,
  clearContainer: () => false,
  resetAfterCommit(rootNode) {
    _lastCommitMs = _commitStart > 0 ? performance.now() - _commitStart : 0;
    _commitStart = 0;
    if (COMMIT_LOG) {
      const now = performance.now();
      _commits++;
      const gap = _lastCommitAt > 0 ? now - _lastCommitAt : 0;
      if (gap > _maxGapMs) _maxGapMs = gap;
      _lastCommitAt = now;
      const reconcileMs = _prepareAt > 0 ? now - _prepareAt : 0;
      if (gap > 30 || reconcileMs > 20 || _createCount > 50) {
        // 调试插桩
        appendFileSync(
          COMMIT_LOG,
          `${now.toFixed(1)} gap=${gap.toFixed(1)}ms reconcile=${reconcileMs.toFixed(1)}ms creates=${_createCount}\n`,
        );
      }
      _createCount = 0;
      if (now - _lastLog > 1000) {
        // 调试插桩
        appendFileSync(
          COMMIT_LOG,
          `${now.toFixed(1)} commits=${_commits}/s maxGap=${_maxGapMs.toFixed(1)}ms\n`,
        );
        _commits = 0;
        _maxGapMs = 0;
        _lastLog = now;
      }
    }
    const _t0 = COMMIT_LOG ? performance.now() : 0;
    if (typeof rootNode.onComputeLayout === 'function') {
      rootNode.onComputeLayout();
    }
    if (COMMIT_LOG) {
      const layoutMs = performance.now() - _t0;
      if (layoutMs > 20) {
        const c = getYogaCounters();
        // 调试插桩
        appendFileSync(
          COMMIT_LOG,
          `${_t0.toFixed(1)} SLOW_YOGA ${layoutMs.toFixed(1)}ms visited=${c.visited} measured=${c.measured} hits=${c.cacheHits} live=${c.live}\n`,
        );
      }
    }

    if (process.env.NODE_ENV === 'test') {
      if (rootNode.childNodes.length === 0 && rootNode.hasRenderedContent) {
        return;
      }
      if (rootNode.childNodes.length > 0) {
        rootNode.hasRenderedContent = true;
      }
      rootNode.onImmediateRender?.();
      return;
    }

    const _tr = COMMIT_LOG ? performance.now() : 0;
    rootNode.onRender?.();
    if (COMMIT_LOG) {
      const renderMs = performance.now() - _tr;
      if (renderMs > 10) {
        // 调试插桩
        appendFileSync(COMMIT_LOG, `${_tr.toFixed(1)} SLOW_PAINT ${renderMs.toFixed(1)}ms\n`);
      }
    }
  },
  getChildHostContext(parentHostContext: HostContext, type: ElementNames): HostContext {
    const previousIsInsideText = parentHostContext.isInsideText;
    const isInsideText = type === 'ink-text' || type === 'ink-virtual-text' || type === 'ink-link';

    if (previousIsInsideText === isInsideText) {
      return parentHostContext;
    }

    return { isInsideText };
  },
  shouldSetTextContent: () => false,
  createInstance(
    originalType: ElementNames,
    newProps: Props,
    _root: DOMElement,
    hostContext: HostContext,
    internalHandle?: unknown,
  ): DOMElement {
    if (hostContext.isInsideText && (originalType === 'ink-box' || originalType === 'ink-image')) {
      throw new Error(
        `<${originalType === 'ink-image' ? 'Image' : 'Box'}> can't be nested inside <Text> component`,
      );
    }

    const type =
      originalType === 'ink-text' && hostContext.isInsideText ? 'ink-virtual-text' : originalType;

    const node = createNode(type);
    if (COMMIT_LOG) _createCount++;

    for (const [key, value] of Object.entries(newProps)) {
      applyProp(node, key, value);
    }

    if (isDebugRepaintsEnabled()) {
      node.debugOwnerChain = getOwnerChain(internalHandle);
    }

    return node;
  },
  createTextInstance(text: string, _root: DOMElement, hostContext: HostContext): TextNode {
    if (!hostContext.isInsideText) {
      throw new Error(`Text string "${text}" must be rendered inside <Text> component`);
    }

    return createTextNode(text);
  },
  resetTextContent() {},
  hideTextInstance(node) {
    setTextNodeValue(node, '');
  },
  unhideTextInstance(node, text) {
    setTextNodeValue(node, text);
  },
  getPublicInstance: (instance): DOMElement => instance as DOMElement,
  hideInstance(node) {
    node.isHidden = true;
    node.yogaNode?.setDisplay(LayoutDisplay.None);
    markDirty(node);
  },
  unhideInstance(node) {
    node.isHidden = false;
    node.yogaNode?.setDisplay(LayoutDisplay.Flex);
    markDirty(node);
  },
  appendInitialChild: appendChildNode,
  appendChild: appendChildNode,
  insertBefore: insertBeforeNode,
  finalizeInitialChildren(_node: DOMElement, _type: ElementNames, props: Props): boolean {
    return props['autoFocus'] === true;
  },
  commitMount(node: DOMElement): void {
    getFocusManager(node).handleAutoFocus(node);
  },
  isPrimaryRenderer: true,
  supportsMutation: true,
  supportsPersistence: false,
  supportsHydration: false,
  scheduleTimeout: setTimeout,
  cancelTimeout: clearTimeout,
  noTimeout: -1,
  getCurrentUpdatePriority: () => dispatcher.currentUpdatePriority,
  beforeActiveInstanceBlur() {},
  afterActiveInstanceBlur() {},
  detachDeletedInstance() {},
  getInstanceFromNode: () => null,
  prepareScopeUpdate() {},
  getInstanceFromScope: () => null,
  appendChildToContainer: appendChildNode,
  insertInContainerBefore: insertBeforeNode,
  removeChildFromContainer(node: DOMElement, removeNode: DOMElement): void {
    removeChildNode(node, removeNode);
    cleanupYogaNode(removeNode);
    getFocusManager(node).handleNodeRemoved(removeNode, node);
  },
  // React 19 的 commitUpdate 直接接收新旧 props，而非 updatePayload
  commitUpdate(node: DOMElement, _type: ElementNames, oldProps: Props, newProps: Props): void {
    const props = diff(oldProps, newProps);
    const style = diff(oldProps['style'] as Styles, newProps['style'] as Styles);

    if (props) {
      for (const [key, value] of Object.entries(props)) {
        if (key === 'style') {
          setStyle(node, value as Styles);
          continue;
        }

        if (key === 'textStyles') {
          setTextStyles(node, value as TextStyles);
          continue;
        }

        if (EVENT_HANDLER_PROPS.has(key)) {
          setEventHandler(node, key, value);
          continue;
        }

        setAttribute(node, key, value as DOMNodeAttribute);
      }
    }

    if (style && node.yogaNode) {
      applyStyles(node.yogaNode, style, newProps['style'] as Styles);
    }
  },
  commitTextUpdate(node: TextNode, _oldText: string, newText: string): void {
    setTextNodeValue(node, newText);
  },
  removeChild(node, removeNode) {
    removeChildNode(node, removeNode);
    cleanupYogaNode(removeNode);
    if (removeNode.nodeName !== '#text') {
      const root = getRootNode(node);
      root.focusManager!.handleNodeRemoved(removeNode, root);
    }
  },
  // React 19 必需的方法
  maySuspendCommit(): boolean {
    return false;
  },
  preloadInstance(): boolean {
    return true;
  },
  startSuspendingCommit(): void {},
  suspendInstance(): void {},
  // react-reconciler 0.34 会从 completeRootWhenReady 对每个
  // 在过渡、重试或空闲通道上提交，无论是否
  // ViewTransition 存在；没有它，在 Suspense 之后恢复的提交
  // 抛出 "is not a function"。此渲染器没有 ViewTransition，因此
  // 空操作与没有活动过渡的 react-dom 一致。
  // @types/react-reconciler (0.33) 尚未列出它；去掉
  // 一旦如此就会报预期错误。
  // @ts-expect-error suspendOnActiveViewTransition 在 react-reconciler 0.34 HostConfig 类型中缺失
  suspendOnActiveViewTransition(): void {},
  waitForCommitToBeReady(): null {
    return null;
  },
  NotPendingTransition: null,
  HostTransitionContext: {
    $$typeof: Symbol.for('react.context'),
    _currentValue: null,
  } as never,
  setCurrentUpdatePriority(newPriority: number): void {
    dispatcher.currentUpdatePriority = newPriority;
  },
  resolveUpdatePriority(): number {
    return dispatcher.resolveEventPriority();
  },
  resetFormInstance(): void {},
  requestPostPaintCallback(): void {},
  shouldAttemptEagerTransition(): boolean {
    return false;
  },
  trackSchedulerEvent(): void {},
  resolveEventType(): string | null {
    return dispatcher.currentEvent?.type ?? null;
  },
  resolveEventTimeStamp(): number {
    return dispatcher.currentEvent?.timeStamp ?? -1.1;
  },
});

// 将 reconciler 的 discreteUpdates 接入分发器。
// 这打破了导入循环：dispatcher.ts 不导入 reconciler.ts。
dispatcher.discreteUpdates = reconciler.discreteUpdates.bind(reconciler);

export { reconciler };
