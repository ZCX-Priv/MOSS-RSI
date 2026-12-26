// UI/TUI/src/ink/components/ScrollBox.tsx
import React, {
  type PropsWithChildren,
  type Ref,
  useCallback,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import type { Except } from 'type-fest';

import { markScrollActivity } from '../../bootstrap/state';
import { FRAME_INTERVAL_MS } from '../constants';
import type { DOMElement } from '../dom';
import { markDirty, scheduleRenderFrom } from '../dom';
import type { WheelEvent } from '../events/wheel-event';
import { noteFrameCause } from '../geometry-trace';
import { markCommitStart } from '../reconciler';
import type { Styles } from '../styles';
import { swallowNestedUpdateOverflow } from '../update-overflow-guard';
import { Box } from './Box';
export type ScrollBoxHandle = {
  scrollTo: (y: number) => void;
  scrollBy: (dy: number) => void;
  /**
   * 滚动使 `el` 的顶部位于视口顶部（加上 `offset`）。不同于
   * scrollTo 预先写入一个在节流渲染触发时已过时的数字，
   * 这会将位置读取推迟到渲染时——
   * render-node-to-output 在计算 scrollHeight 的同一次 Yoga 过程中
   * 读取 `el.yogaNode.getComputedTop()`。确定性。一次性。
   */
  scrollToElement: (el: DOMElement, offset?: number) => void;
  scrollToBottom: () => void;
  getScrollTop: () => number;
  getPendingDelta: () => number;
  getScrollHeight: () => number;
  /**
   * 类似 getScrollHeight，但直接读取 Yoga，而不是使用
   * render-node-to-output 写入的缓存值（经节流，最多陈旧 16ms）。
   * 当需要在使内容增长的 React 提交之后的 useLayoutEffect 中
   * 获取最新值时使用。开销略高（原生 Yoga 调用）。
   */
  getFreshScrollHeight: () => number;
  getViewportHeight: () => number;
  /**
   * 第一条可见内容行的屏幕缓冲区绝对行号（位于内边距
   * 内）。用于拖拽滚动的边缘检测。
   */
  getViewportTop: () => number;
  /**
   * 当滚动固定到底部时为 true。由 scrollToBottom、
   * 初始 stickyScroll 属性以及渲染器在位置跟随触发时
   * 设置（scrollTop 处于 prevMax，内容增长）。由
   * scrollTo/scrollBy 清除。这是 "at bottom" 的稳定信号，不依赖
   * 布局值（不同于 scrollTop+viewportH >= scrollHeight）。
   */
  isSticky: () => boolean;
  /**
   * 订阅命令式滚动变化（scrollTo/scrollBy/scrollToBottom）。
   * 不会为 Ink 渲染器所做的 stickyScroll 更新触发 —— 那些
   * 发生在 React 提交之后 Ink 的渲染阶段。关心 sticky 情况的
   * 调用方应将“位于底部”作为回退依据。
   */
  subscribe: (listener: () => void) => () => void;
  /**
   * 将渲染时的 scrollTop 钳制范围设为当前已挂载子节点的
   * 覆盖跨度。由 useVirtualScroll 在计算范围后调用；
   * render-node-to-output 将 scrollTop 钳制到 [min, max]，使那些抢在 React 异步重渲染
   * 之前越过的突发 scrollTo 调用显示已挂载内容的边缘，
   * 而不是空白占位。传入 undefined 可禁用（粘性、
   * 冷启动）。
   */
  setClampBounds: (min: number | undefined, max: number | undefined) => void;
  /**
   * 滚动锚定修正：将已提交位置偏移 `delta` 行，因为视口上方的内容在
   * 从未移动的 scrollTop 下改变了尺寸（折叠卡片、失效的高度估算、延迟的测量）。
   * 这是对已提交布局的几何修正，不是滚轮债务：无待处理排空、无粘性清除、
   * 无订阅者通知（通知会因我们自己的写入而再次提交 React）。
   */
  anchorBy: (delta: number) => void;
};
export type ScrollBoxProps = Except<Styles, 'textWrap' | 'overflow' | 'overflowX' | 'overflowY'> & {
  ref?: Ref<ScrollBoxHandle>;
  /**
   * 为 true 时，内容增长时自动将滚动位置固定在
   * 底部。通过 scrollTo/scrollBy 手动取消以打破这种粘性。
   */
  stickyScroll?: boolean;
  /**
   * 为 false 时，内容增长永不将视口重新固定到新底部（渲染器的位置性在底部跟随）。
   * 显式滚动——滚轮、键盘、scrollTo/scrollToBottom——不变。默认为 true。
   *
   * 对于内容可能从恰好适应视口变为溢出的列表（后台刷新），位置性跟随会把
   * scrollTop 0 且 maxScroll 0 视为“在底部”并跳到新尾部。
   */
  followBottom?: boolean;
};

/**
 * 一个带有 `overflow: scroll` 和命令式滚动 API 的 Box。
 *
 * 子元素在受约束的容器内按 Yoga 计算出的完整高度
 * 进行布局。渲染时，只渲染与可见窗口
 * （scrollTop..scrollTop+height）相交的子元素（视口
 * 裁剪）。内容按 -scrollTop 平移，并裁剪到盒子边界。
 *
 * 在全屏（高度受约束的根）Ink 树中效果最佳。
 */
function ScrollBox({
  children,
  ref,
  stickyScroll,
  followBottom,
  ...style
}: PropsWithChildren<ScrollBoxProps>): React.ReactNode {
  const domRef = useRef<DOMElement>(null);
  // scrollTo/scrollBy 绕过 React：它们直接修改 DOM 节点上的 scrollTop，
  // 将其标记为脏，并直接调用根的节流 scheduleRender。
  // Ink 渲染器从节点读取 scrollTop——无需 React state，
  // 每次滚轮事件都没有 reconciler 开销。微任务延迟会合并
  // 一个输入批次（discreteUpdates）中的多次 scrollBy 调用为一次
  // 渲染——否则 scheduleRender 的前沿会在第一次
  // 事件，之后的事件再修改 scrollTop。scrollToBottom 仍然
  // 会强制一次 React 渲染：sticky 通过属性观察，没有纯 DOM 路径。
  const [, forceRender] = useState(0);
  const listenersRef = useRef(new Set<() => void>());
  const renderQueuedRef = useRef(false);
  // 命令式句柄，保存在 ref 中，使下面的 onWheel 处理器可以
  // 通过完整公共路径调用 scrollBy（钳制边界、sticky
  // 清除、订阅者通知），而不是重复其逻辑。
  const handleRef = useRef<ScrollBoxHandle | null>(null);
  const notify = () => {
    // #185 自愈：滚动订阅者驱动 React 状态（setScrollTick）；
    // 此处抛出的溢出会重置 React 的嵌套计数器——吸收它。
    for (const l of listenersRef.current) {
      try {
        l();
      } catch (error) {
        if (!swallowNestedUpdateOverflow(error, 'scrollbox.notify')) throw error;
      }
    }
  };
  // 输入边缘意图合并（16ms 滚轮合并、入队前过滤）：订阅者驱动 React 状态（MessageList 的挂载
  // 窗口、Chat 的 sticky 标志、时间线轨道），因此每次滚轮都通知
  // EVENT 每个事件都会执行一次完整 React 提交——快速轻扫是 10-30
  // 事件，每个都在大……上重新运行 offsets/window/timeline 循环
  // 会话。scrollTop 变更和 ink 渲染已经
  // 按帧节流；这会让 React 提交对齐到同一帧
  // 预算。两端都推迟到微任务：剩余的输入事件
  // 同一 stdin 批次随后会在任何提交之前落地，而一次提交
  // 覆盖整个批次（同步前沿过去会执行一次完整的
  // 在滚轮派发内部提交——纯输入延迟）。
  const notifyQueuedRef = useRef(false);
  const lastNotifyAtRef = useRef(-Infinity);
  const notifyCoalesced = () => {
    const since = performance.now() - lastNotifyAtRef.current;
    if (!notifyQueuedRef.current && since >= FRAME_INTERVAL_MS) {
      notifyQueuedRef.current = true;
      lastNotifyAtRef.current = performance.now();
      queueMicrotask(() => {
        notifyQueuedRef.current = false;
        notify();
      });
      return;
    }
    if (notifyQueuedRef.current) return;
    notifyQueuedRef.current = true;
    setTimeout(
      () => {
        notifyQueuedRef.current = false;
        lastNotifyAtRef.current = performance.now();
        notify();
      },
      Math.max(0, FRAME_INTERVAL_MS - since),
    );
  };
  function scrollMutated(el: DOMElement): void {
    // 标记后台间隔（IDE 轮询、LSP 轮询、GCS 拉取、孤立
    // 检查）以跳过它们的下一个 tick——它们竞争事件循环并
    // 导致滚动排空期间出现 1402ms 的最大帧间隔。
    markScrollActivity();
    noteFrameCause('scroll');
    markDirty(el);
    markCommitStart();
    notifyCoalesced();
    queueRender(el);
  }
  function queueRender(el: DOMElement): void {
    if (renderQueuedRef.current) return;
    renderQueuedRef.current = true;
    queueMicrotask(() => {
      renderQueuedRef.current = false;
      scheduleRenderFrom(el);
    });
  }
  useImperativeHandle(
    ref,
    (): ScrollBoxHandle => {
      const handle: ScrollBoxHandle = {
        scrollTo(y: number) {
          const el = domRef.current;
          if (!el) return;
          // 显式 false 覆盖 DOM 属性，以便手动滚动
          // 破坏粘性。渲染代码检查 ?? 优先级。
          el.stickyScroll = false;
          el.pendingScrollDelta = undefined;
          el.scrollFollowPending = false;
          // 下一次绘制会在跳转目标处建立新的跟随基线，
          // 因此同一输入批次中的滚轮无法包含跳跃距离。
          el.scrollPaintedTop = undefined;
          el.scrollAnchor = undefined;
          el.scrollTop = Math.max(0, Math.floor(y));
          scrollMutated(el);
        },
        scrollToElement(el: DOMElement, offset = 0) {
          const box = domRef.current;
          if (!box) return;
          box.stickyScroll = false;
          box.pendingScrollDelta = undefined;
          box.scrollFollowPending = false;
          box.scrollPaintedTop = undefined;
          box.scrollAnchor = {
            el,
            offset,
          };
          scrollMutated(box);
        },
        scrollBy(dy: number) {
          const el = domRef.current;
          if (!el) return;
          const dyFloor = Math.floor(dy);
          // 在顶部没有可向上揭示的内容。保留 sticky chrome
          // 不变，但允许向上刻度取消待处理输入或一个
          // 下一帧提交其位置之前的进行中锚点寻址。
          if (
            dyFloor < 0 &&
            (el.scrollTop ?? 0) <= 0 &&
            (el.pendingScrollDelta ?? 0) <= 0 &&
            !el.scrollAnchor
          ) {
            return;
          }
          // 当视图已位于底部时，向下滚轮 / 向下滚动
          // 纯粹的过度滚动：已无可揭示内容。完全忽略它——不
          // 粘性清除、无待处理增量、无脏标记、无订阅者
          // 通知。旧路径会让每个刻度都经过粘性中断 → 排空 →
          // 重新固定，这（在流式内容下）会让粘性标志来回翻转
          // 逐帧，重新挂载了虚拟化窗口（isSticky 是
          // React 状态），在用户……时闪现“↓ 返回底部”胶囊
          // 原本在底部，让排空在……时越过 maxScroll
          // 测量帧，并按刻度重绘转录区（闪烁）。
          // 关卡：
          //  - sticky === true：渲染器将 scrollTop 钉在
          //    每帧的 maxScroll — 向下滚轮绝不可取消钉住
          //    （离开底部是向上滚轮的任务）。
          //  - 否则按位置位于底部或越过底部（收缩冻结的
          //    scrollTop 可能位于缓存的 maxScroll 之上）：scrollTop >=
          //    maxScroll 且没有进行中的向上滚动（pending >= 0）。
          //    pending < 0 意味着更早的向上滚轮尚未排空：一个
          //    向下刻度必须落到……以便累加器抵消（向上滚动
          //    随后向下滚动会自然抵消 —— 参见
          //    下方的累积注释）。
          //  - 来自上方的刻度（scrollTop < maxScroll）不受门控 —
          //    包括本应完成最后一行的落地刻度：
          //    ±1 行的调用方（面板 ↑/↓ 键）和 scrollTo/seek 落点可能
          //    停在 maxScroll - 1，在此设门控会留下最后
          //    行不可达，且永不触发渲染器的位于底部
          //    重新固定（需要 scrollTop >= maxScroll）。落地
          //    刻度排空到底部，重新固定恢复 sticky /
          //    在该帧清除新消息胶囊。没有 epsilon
          //    所需 —— 整条链都是整数行。
          if (dyFloor > 0) {
            const sticky = el.stickyScroll ?? Boolean(el.attributes['stickyScroll']);
            const pending = el.pendingScrollDelta ?? 0;
            const maxScroll = Math.max(0, (el.scrollHeight ?? 0) - (el.scrollViewportHeight ?? 0));
            if (sticky || ((el.scrollTop ?? 0) >= maxScroll && pending >= 0)) {
              return;
            }
          }
          el.stickyScroll = false;
          // 滚轮输入取消任何进行中的锚点定位——用户覆盖。
          el.scrollAnchor = undefined;
          // 累积到 pendingScrollDelta；渲染器以有上限的速率将其排空
          // 速率，使快速轻扫显示中间帧。纯累加器：
          // 向上滚动后接向下滚动会自然抵消。
          el.pendingScrollDelta = (el.pendingScrollDelta ?? 0) + dyFloor;
          scrollMutated(el);
        },
        scrollToBottom() {
          const el = domRef.current;
          if (!el) return;
          el.scrollAnchor = undefined;
          const viewportH = el.scrollViewportHeight ?? 0;
          const maxScroll = Math.max(0, (el.scrollHeight ?? 0) - viewportH);
          el.pendingScrollDelta = undefined;
          el.scrollFollowPending = false;
          el.scrollPaintedTop = undefined;
          el.stickyScroll = true;
          // 跳转意图不是滚轮欠账：挂载当前……的并集
          // 位置，而过大的待处理增量会破坏虚拟化。MessageList 的
          // sticky 尾部遍历直接挂载目的地，即使只有估算的
          // 高度。在通知前发布 sticky + target；渲染器随后
          // 在这些尾部行被测量时钉到新的 maxScroll。
          el.scrollTop = maxScroll;
          scrollMutated(el);
          forceRender((n) => n + 1);
        },
        getScrollTop() {
          const el = domRef.current;
          if (!el) return 0;
          // 反映尚未消费的 scrollToElement 定位目标，以便虚拟化
          // 子节点（MessageList）在节流绘制帧之前重新渲染
          // 保持目标行挂载，而不是对照旧的……修剪它
          // scrollTop 并将锚点遗留在已释放的 Yoga 节点上。
          const anchor = el.scrollAnchor;
          if (anchor !== undefined) {
            const anchorTop = anchor.el.yogaNode?.getComputedTop();
            if (anchorTop != null) return Math.max(0, Math.floor(anchorTop + anchor.offset));
          }
          return el.scrollTop ?? 0;
        },
        getPendingDelta() {
          // 已累积但尚未排空的增量。useVirtualScroll 需要
          // 挂载并集 [committed, committed+pending] 范围——
          // 否则中间排空帧找不到子节点（空白）。
          return domRef.current?.pendingScrollDelta ?? 0;
        },
        getScrollHeight() {
          return domRef.current?.scrollHeight ?? 0;
        },
        getFreshScrollHeight() {
          const content = domRef.current?.childNodes[0] as DOMElement | undefined;
          return content?.yogaNode?.getComputedHeight() ?? domRef.current?.scrollHeight ?? 0;
        },
        getViewportHeight() {
          return domRef.current?.scrollViewportHeight ?? 0;
        },
        getViewportTop() {
          return domRef.current?.scrollViewportTop ?? 0;
        },
        isSticky() {
          const el = domRef.current;
          if (!el) return false;
          return el.stickyScroll ?? Boolean(el.attributes['stickyScroll']);
        },
        subscribe(listener: () => void) {
          listenersRef.current.add(listener);
          return () => listenersRef.current.delete(listener);
        },
        setClampBounds(min, max) {
          const el = domRef.current;
          if (!el) return;
          if (el.scrollClampMin === min && el.scrollClampMax === max) return;
          el.scrollClampMin = min;
          el.scrollClampMax = max;
          // 布局 effect 在 resetAfterCommit 之后发布新的挂载窗口
          // 可能已用先前的边界绘制。热行不需要测量
          // tick，否则该次绘制可能会一直停留在空白占位符上。
          // 使 blit 失效并调度绘制，而不通知 React
          // 订阅者（窗口已提交）。
          markDirty(el);
          queueRender(el);
        },
        anchorBy(delta) {
          const el = domRef.current;
          if (!el || delta === 0) return;
          const current = el.scrollTop ?? 0;
          const next = Math.max(0, Math.round(current + delta));
          if (next === current) return;
          el.scrollTop = next;
          // 将已绘制基线保持在同一内容坐标中，而不
          // 消费仍等待在挂载钳制之后的滚轮余量。
          if (el.scrollPaintedTop !== undefined) {
            el.scrollPaintedTop += next - current;
          }
          // 这移动的是内容坐标，而不是用户意图。将可信的
          // 底部按已应用的增量，以便正的重测结果不会显得
          // 像是滚过旧的最大值并意外恢复 sticky。
          if (el.scrollPrevMax !== undefined) {
            el.scrollPrevMax = Math.max(0, el.scrollPrevMax + next - current);
          }
          // 与 setClampBounds 相同的约定：此布局的挂载窗口是
          // 已提交，因此将 blit 标记为脏并安排绘制
          // 而不通知订阅者（该修正不得反馈到
          // React 提交）。noteFrameCause 为几何追踪提供来源。
          noteFrameCause('reanchor');
          markDirty(el);
          queueRender(el);
        },
      };
      handleRef.current = handle;
      return handle;
    },
    // notify/scrollMutated 是内联的（没有 useCallback），但只闭包了
    // refs + imports——稳定。空依赖可避免在……时重建句柄
    // 每次渲染（重新注册 ref = 频繁变动）。
    [],
  );

  // 按位置路由的滚轮事件（指针位于此盒上方）滚动此盒
  // 经由公共 scrollBy 路径——钳制边界、清除 sticky，以及
  // 订阅者通知都会生效。水平滚轮（deltaX）没有渲染器
  // 尚不支持（DOM 模型中没有 scrollLeft）并被忽略。
  const handleWheel = useCallback((e: WheelEvent) => {
    if (e.deltaY !== 0) handleRef.current?.scrollBy(e.deltaY);
  }, []);
  // 在更新之间保持宿主 ref 附着。新的回调会分离
  // 它，早于子节点的布局 effect 发布其钳制边界，从而使
  // setClampBounds 会静默错过提交（子 effect 先运行）。
  const attachNode = useCallback((el: DOMElement | null) => {
    domRef.current = el;
    if (el) {
      el.scrollTop ??= 0;
      el.onStickyRestore = notify;
      el.onScrollDrainEnd = notifyCoalesced;
      // 自上次布局过程以来视口高度变化，意味着每个
      // 读取几何的订阅者绘制了先前的边界（
      // 渲染器拥有写入，且此过程本来静默）。接通
      // 它到与滚动变更相同的订阅者通知，合并到
      // 帧预算：终端尺寸调整风暴或落地时的链式
      // chrome 卸载各产生一趟，合并它们可限制
      // React 提交而不丢弃最终状态——notifyCoalesced
      // 总是运行排队的通知，订阅者重新读取句柄
      // （电平触发），因此合并后的处理仍能看到最新边界。
      el.onViewportHeightChange = notifyCoalesced;
    }
    // notify/notifyCoalesced 只闭包引用，与命令式句柄
    // 上方。
  }, []);

  // 结构：外部视口（overflow:scroll，受限高度）>
  // 内部内容（flexGrow:1、flexShrink:0——至少填满视口
  // 但高内容时会超出它）。flexGrow:1 让子节点使用
  // 用 spacer 将元素固定在滚动区域底部。Yoga 的
  // Overflow.Scroll 阻止视口增长以适应内容。
  // 渲染器从内容盒计算 scrollHeight 并剔除
  // 基于 scrollTop 的内容子节点。
  //
  // stickyScroll 作为 DOM 属性传递（直接通过 ink-box），因此它
  // 在首次渲染时可用——ref 回调在初始……之后触发
  // 提交，这对第一帧来说太晚了。
  return (
    <ink-box
      ref={attachNode}
      onWheel={handleWheel}
      style={{
        flexWrap: 'nowrap',
        flexDirection: style.flexDirection ?? 'row',
        flexGrow: style.flexGrow ?? 0,
        flexShrink: style.flexShrink ?? 1,
        ...style,
        overflowX: 'scroll',
        overflowY: 'scroll',
      }}
      {...(stickyScroll
        ? {
            stickyScroll: true,
          }
        : {})}
      {...(followBottom === false
        ? {
            followBottom: false,
          }
        : {})}
    >
      <Box flexDirection="column" flexGrow={1} flexShrink={0} width="100%">
        {children}
      </Box>
    </ink-box>
  );
}
export { ScrollBox };
