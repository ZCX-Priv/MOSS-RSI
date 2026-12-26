// UI/TUI/src/components/Tooltip.tsx
import React from 'react';
import stripAnsi from 'strip-ansi';

import type { PointerEvent } from '../ink/events/pointer-event';
import { useSelection } from '../ink/hooks/useSelection';
import { useTerminalFocus } from '../ink/hooks/useTerminalFocus';
import { hasSelection } from '../ink/selection';
import { stringWidth } from '../ink/string-width';
import { getGraphemeSegmenter } from '../lib/intl';
import { Box, Text, useTerminalSize } from '../ui';
import { PageInsetContext } from './PageMargin';

/**
 * Tooltip 悬停系统——终端中等价于 HTML `title` 属性的机制。将
 * {@link useTooltip} 属性附加到可见文本可能被截断的任意 Box
 * （工具调用头部路径、换行提示、状态行字段）；悬停约 600ms 后，
 * 完整内容会在锚定于指针的浮动卡片中弹出，指针离开的瞬间消失。
 *
 * 仅在文本确实被隐藏时才附加它：重复指针旁已可见内容的浮动卡片是噪音，
 * 而非细节（工具调用头部正是因此以折叠/裁剪后的内容为条件）。
 *
 * Tooltip 与文本选择互斥：拖拽复制读取的是已绘制屏幕，而卡片会*替换*其覆盖的
 * 单元格，因此 {@link TooltipLayer} 在选区拖拽或存在活动选区时隐藏所有
 * tooltip（见其对选区变更的订阅）。
 *
 * 悬停事件仅存在于全屏（alternate screen + 鼠标追踪）；内联模式从不触发
 * 这些处理器，因此 store 只能从活跃的全屏树写入。
 */

/** 提示出现前的默认停留时间（GUI `title` 约定）。 */
const DEFAULT_TOOLTIP_DELAY_MS = 600;

/** 提示内容：固定字符串或在显示时解析的 getter。 */
type TooltipContent = string | (() => string);

type TooltipOptions = {
  /** 工具提示出现前的停留时间。默认 600ms。 */
  delayMs?: number;
};

/** 由 {@link useTooltip} 返回的悬停 props；展开到 Box 上。 */
type TooltipHoverProps = {
  onMouseEnter: (event?: PointerEvent) => void;
  onMouseLeave: () => void;
};

/**
 * 每个挂载点的所有者：标识哪个元素的计时器在等待，
 * 以及哪个元素拥有当前显示的提示（因此一个元素的离开
 * 绝不会隐藏另一个元素的提示）。
 */
type TooltipOwner = { timer: ReturnType<typeof setTimeout> | null };

type TooltipState = {
  owner: TooltipOwner;
  anchorCol: number;
  anchorRow: number;
  content: string;
};

// 模块级 store（`src/ink/instances.ts` 的单实例模式）：
// 写入者是悬停处理函数，唯一读取者是 TooltipLayer。
let state: TooltipState | null = null;
let invalidationGeneration = 0;
const listeners = new Set<() => void>();

function notify(): void {
  for (const listener of listeners) listener();
}

/** 订阅提示框显示/隐藏；返回一个取消订阅函数。 */
function subscribeTooltip(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 供 useSyncExternalStore 使用的稳定快照（变化前保持同一引用）。 */
function getTooltipSnapshot(): TooltipState | null {
  return state;
}

function showTooltip(owner: TooltipOwner, col: number, row: number, content: string): void {
  state = { owner, anchorCol: col, anchorRow: row, content };
  notify();
}

function hideTooltip(owner: TooltipOwner): void {
  if (state !== null && state.owner === owner) {
    state = null;
    notify();
  }
}

/** 隐藏已显示的内容，并使所有待处理的停留计时器失效。 */
function clearTooltip(): void {
  invalidationGeneration++;
  if (state !== null) {
    state = null;
    notify();
  }
}

/**
 * 在停留一段时间后弹出包含完整内容的提示的悬停属性。
 *
 * 指针位置（屏幕列/行）取自渲染器传给 `onMouseEnter` 的
 * PointerEvent——运行时始终会传一个，即使
 * 属性类型是 `() => void`，这就是处理器的参数
 * 可选的原因（`() => void` 属性接受仅有可选参数的
 * 函数）。
 */
export function useTooltip(content: TooltipContent, opts?: TooltipOptions): TooltipHoverProps {
  const ownerRef = React.useRef<TooltipOwner | null>(null);
  if (ownerRef.current === null) ownerRef.current = { timer: null };
  const owner = ownerRef.current;
  // 在显示时解析函数内容，以便调用方传入的 getter 能够
  // 读取实时通道状态而无需重新绑定处理程序。
  const contentRef = React.useRef<TooltipContent>(content);
  contentRef.current = content;
  const delayMs = opts?.delayMs ?? DEFAULT_TOOLTIP_DELAY_MS;
  React.useEffect(
    () => () => {
      // 卸载会清除待定计时器和我们的提示——屏幕切换必须
      // 不留下锚定在已不存在几何上的幽灵。
      if (owner.timer !== null) clearTimeout(owner.timer);
      hideTooltip(owner);
    },
    [owner],
  );
  return React.useMemo(
    () => ({
      onMouseEnter: (event?: PointerEvent): void => {
        const col = event?.col ?? 0;
        const row = event?.row ?? 0;
        if (owner.timer !== null) clearTimeout(owner.timer);
        const generationAtEnter = invalidationGeneration;
        owner.timer = setTimeout(() => {
          owner.timer = null;
          if (generationAtEnter !== invalidationGeneration) return;
          const resolved =
            typeof contentRef.current === 'function' ? contentRef.current() : contentRef.current;
          if (resolved === '') return;
          showTooltip(owner, col, row, resolved);
        }, delayMs);
      },
      onMouseLeave: (): void => {
        if (owner.timer !== null) {
          clearTimeout(owner.timer);
          owner.timer = null;
        }
        hideTooltip(owner);
      },
    }),
    [owner, delayMs],
  );
}

/**
 * 由数据构建的列表行的便捷包装（组件边界
 * 使按条目调用 hook 合法）。渲染一个携带悬停属性、
 * 包裹 `children` 的普通 Box。
 */
export function TooltipTarget({
  content,
  children,
}: {
  content: TooltipContent;
  children: React.ReactNode;
}): React.ReactNode {
  const hover = useTooltip(content);
  return <Box {...hover}>{children}</Box>;
}

/**
 * 单例浮动层：订阅 tooltip 存储，并渲染
 * 锚点行上方的圆角卡片（没有空间时在下方），
 * 水平钳制在终端内。挂载一次，位于树中最后，使
 * 它绘制在其他一切之上。终端尺寸调整会隐藏 tooltip——
 * 其锚点是刚刚过期的屏幕几何。
 */
export function TooltipLayer({
  invalidationKey,
  subscribeInvalidation,
}: {
  /** 当模态/屏幕几何过渡使锚点过期时变化。 */
  invalidationKey?: unknown;
  /** 滚动/视口订阅；每次通知都会使锚点失效。 */
  subscribeInvalidation?: (listener: () => void) => () => void;
} = {}): React.ReactNode {
  const { columns, rows } = useTerminalSize();
  const inset = React.useContext(PageInsetContext);
  const terminalFocused = useTerminalFocus();
  const tooltip = React.useSyncExternalStore(subscribeTooltip, getTooltipSnapshot);
  // 文本选区与浮动 tooltip 互斥：复制
  // 读取的是 PAINTED 屏幕，而 tooltip 卡片会替换其所在位置的单元格
  // 它覆盖的文本——在显示的提示框上拖动（或让一个弹出
  // 通过其停留计时器在拖动中途）会把 tooltip 片段放入剪贴板
  // 而不是消息文本。每次选区变更（拖动开始、每次
  // 移动事件、释放、清除）都会汇入此通知，因此
  // 拖拽一开始该层就变暗，并保持变暗直到
  // 选区稳定。下方的渲染守卫是双保险：
  // 在两个移动事件之间触发的停留仍绝不能绘制。
  const selection = useSelection();
  const selectionBusy = React.useSyncExternalStore(
    selection.subscribe,
    () => {
      const state = selection.getState();
      return state !== null && (state.isDragging || hasSelection(state));
    },
    () => false,
  );
  React.useEffect(() => {
    return selection.subscribe(() => {
      // 每次选区变更（拖动开始、移动、释放、清除）都会重置
      // 整个 tooltip 系统：忙碌时卡片绝不能绘制，
      // 且结算还必须使变暗期间武装的停留定时器失效，
      // 以便完成的复制不会紧接着出现意外卡片。
      clearTooltip();
    });
  }, [selection]);
  // 重新挂载与模态/屏幕切换会使已显示和待显示的 tip 均失效。
  React.useEffect(() => {
    clearTooltip();
  }, [invalidationKey]);
  React.useEffect(() => {
    if (!terminalFocused) clearTooltip();
  }, [terminalFocused]);
  React.useEffect(() => {
    if (subscribeInvalidation === undefined) return;
    return subscribeInvalidation(clearTooltip);
  }, [subscribeInvalidation]);
  const prevSize = React.useRef({ columns, rows });
  React.useEffect(() => {
    if (prevSize.current.columns !== columns || prevSize.current.rows !== rows) {
      prevSize.current = { columns, rows };
      clearTooltip();
    }
  }, [columns, rows]);

  if (tooltip === null) return null;
  // 绝不在活动拖动/选区上绘制（见上方订阅）。
  if (selectionBusy) return null;
  // 带边框的卡片至少需要一个内容单元格加两个边框单元格。
  // 低于该值时，隐藏比创建比其更宽/更高的几何更安全
  // 终端（在 1–2 列/行调整状态时 Yoga 会不可预测地裁剪）。
  if (columns < 3 || rows < 3) return null;
  const maxWidth = Math.max(3, columns - 4);
  // 与 PromptInput 的 wrapToWidth 一致的字素感知换行：码点
  // 迭代会把 ZWJ emoji 和组合序列拆分到多行，留下
  // 在行边缘断开的两半。换行符的处理与 wrapWidth 相同。
  let lines = wrapTooltipContent(tooltip.content, maxWidth - 2);
  // 比终端还高的工具提示毫无用处；保留头部。
  const maxLines = Math.max(1, rows - 2);
  if (lines.length > maxLines) lines = lines.slice(0, maxLines);
  const innerWidth = Math.min(maxWidth - 2, Math.max(1, ...lines.map(stringWidth)));
  const width = innerWidth + 2;
  const height = lines.length + 2;
  // 优先停靠在锚点上方的一行；当没有空间时
  // （锚定在屏幕顶部），落到其下方，钳制在屏幕内。
  // 锚点是 SCREEN 几何（指针事件），而绝对框是
  // 相对于内缩内容区原点放置，且 useTerminalSize()
  // 已报告内容尺寸：将锚点转换为内容
  // 先计算坐标，再在内容区内钳制。加上内缩
  // （早先的缺陷）按页面边距移动了整个卡片——使用
  // 默认外边距向下偏一行、向右偏两列，因此其底部边框
  // 落在悬停行上，且该行的字形显示在卡片旁边。
  const anchorRow = tooltip.anchorRow - inset.y;
  const anchorCol = tooltip.anchorCol - inset.x;
  const topAbove = anchorRow - height;
  const top = Math.max(
    0,
    Math.min(topAbove >= 0 ? topAbove : anchorRow + 1, Math.max(0, rows - height)),
  );
  const left = Math.max(0, Math.min(anchorCol, Math.max(0, columns - width)));
  return (
    <Box
      position="absolute"
      left={left}
      top={top}
      width={width}
      height={height}
      flexDirection="column"
      flexShrink={0}
      borderStyle="round"
      borderColor="permission"
      backgroundColor="toolCardBackground"
    >
      {lines.map((line, index) => (
        <Text key={index} wrap="truncate-end">
          {line === '' ? ' ' : line}
        </Text>
      ))}
    </Box>
  );
}

/**
 * 按显示宽度为提示内容换行，仅在字素簇之间断行
 * （ZWJ emoji、组合序列和 CJK 宽单元格保持完整）。
 * 输入中的换行符会被保留。与 PromptInput.wrapToWidth 的
 * 断行规则一致，使提示显示的文本与输入框换行结果完全相同。
 */
function wrapTooltipContent(text: string, width: number): string[] {
  const rows: string[] = [];
  if (width <= 0) return rows;
  // Tooltip 内容仅用于显示：在字素处理前移除 ANSI/C0 控制符
  // 分段，使 CSI 序列不会被拆分并计为可见
  // 列。换行保持结构性；制表符变为确定的空格。
  text = stripAnsi(text)
    .replace(/\t/gu, '        ')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu, '');
  const segmenter = getGraphemeSegmenter();
  for (const line of text.split('\n')) {
    if (line === '') {
      rows.push('');
      continue;
    }
    let current = '';
    let used = 0;
    for (const { segment } of segmenter.segment(line)) {
      const w = stringWidth(segment);
      if (used + w > width && current !== '') {
        rows.push(current);
        current = segment;
        used = w;
      } else {
        current += segment;
        used += w;
      }
    }
    rows.push(current);
  }
  return rows;
}
