// UI/TUI/src/ink/node-cache.ts
import type { DOMElement } from './dom';
import type { Rectangle } from './layout/geometry';
import type { SoftWrapFlag } from './output';
import type { TextDecoration } from './styles';

/**
 * 每个已渲染节点的缓存布局边界（用于 blit 与清除）。
 * `top` 是 yoga 局部的 getComputedTop()——缓存它以便 ScrollBox 视口剔除
 * 能对位置未变动的干净子节点跳过 yoga 读取（首遍从 O(mounted) 降为 O(dirty)）。
 */
export type CachedLayout = {
  x: number;
  y: number;
  width: number;
  height: number;
  top?: number;
  /** 上次渲染时的有效背景色（自身 ?? 继承）。渲染器每帧比较它，
   *  因此背景变化会拒绝 prevScreen blit——否则子节点会复活陈旧的颜色
   *  （卡住的悬停高亮）。 */
  bg?: string;
  /** 节点是否填满其整个矩形（自身 backgroundColor 或
   *  `opaque`）。只有这样的绝对定位节点才能“覆盖”先前
   *  浮层腾出的单元格；透明节点会让它们保持陈旧（参见
   *  hasOverlayVacatedCells）。 */
  opaque?: boolean;
};

/** 按渲染节点缓存的布局边界，用于 blit 和清除。 */
export const nodeCache = new WeakMap<DOMElement, CachedLayout>();

/** 一段共享 noSelect 宽度的连续行，使用节点相对行。 */
export type TextNoSelectRun = {
  /** 第一个装饰行（0 = 绘制了头部行时的头部行）。 */
  offset: number;
  height: number;
  /** 该连续段中每行要从选区中排除的开头列。 */
  width: number;
};

/** 仅缓存当前已准备文本：滚动改变其位置，而不改变其行。
 * Weak 键释放已卸载节点；变更会丢弃上一版本。
 * `decoration` 参与命中检查（生产者对对象做 memo）；
 * `noSelectRuns` 每帧重新推送——写入也发生在命中
 * 路径上，但屏幕位图每帧重置。 */
export const textPaintCache = new WeakMap<
  DOMElement,
  {
    maxWidth: number;
    background: string | undefined;
    paddingLeft: number;
    paddingTop: number;
    /** 命中校验用的原始文本（节点子树 #text 拼接）。缓存按节点键控、不按文本，
     *  命中时必须比对它，避免漏 markDirty 的变更返还旧文本（残影）。 */
    source: string;
    text: string;
    lines: readonly string[];
    softWrap: SoftWrapFlag[] | undefined;
    decoration: TextDecoration | undefined;
    noSelectRuns: readonly TextNoSelectRun[] | undefined;
  }
>();

/** 已移除子节点需要在下次渲染时清除的矩形 */
export const pendingClears = new WeakMap<DOMElement, Rectangle[]>();

/**
 * 当为绝对定位节点添加 pendingClear 时设置。
 * 通知渲染器下一帧禁用 blit：被移除的节点可能曾绘制在非兄弟节点之上
 * （例如树序中较早的 ScrollBox 之上的覆盖层），因此从 prevScreen blit 它们
 * 会恢复覆盖层的像素。正常流的移除已由父级的 hasRemovedChild 处理；
 * 只有绝对定位会跨子树绘制。每次渲染开始时重置。
 */
let absoluteNodeRemoved = false;

/**
 * 注册已移除子节点的矩形以便在下一次渲染时清除，并在
 * 已移除节点为绝对定位时标记下一帧。
 * @param parent - 要记录其已移除子节点矩形的父节点。
 * @param rect - 已移除子节点最后已知的边界。
 * @param isAbsolute - 已移除子节点是否为绝对定位；为真时禁用下一帧的位块传输。
 */
export function addPendingClear(parent: DOMElement, rect: Rectangle, isAbsolute: boolean): void {
  const existing = pendingClears.get(parent);
  if (existing) {
    existing.push(rect);
  } else {
    pendingClears.set(parent, [rect]);
  }
  if (isAbsolute) {
    absoluteNodeRemoved = true;
  }
}

/**
 * 读取并清除由 addPendingClear 设置的绝对定位移除标志。
 * @returns 自上次渲染以来是否移除了绝对定位节点。
 */
export function consumeAbsoluteRemovedFlag(): boolean {
  const had = absoluteNodeRemoved;
  absoluteNodeRemoved = false;
  return had;
}
