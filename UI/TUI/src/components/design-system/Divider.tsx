// UI/TUI/src/components/design-system/Divider.tsx
import React, { useLayoutEffect, useRef, useState } from 'react';

import { Box } from '../../ink/components/Box';
import type { DOMElement } from '../../ink/dom';
import { useTerminalSize } from '../../ink/hooks/useTerminalSize';
import { measureElement } from '../../ink/measure-element';
import { stringWidth } from '../../ink/string-width';
import type { Theme } from '../../theme';
import { useSurfaceEdges } from '../SurfaceEdges';
import { ThemedText as Text } from './ThemedText';

type DividerProps = {
  /**
   * 分隔线宽度（字符数）。
   * 默认为可用布局宽度。
   */
  width?: number;

  /**
   * 分隔线的主题颜色。
   * 未提供时使用 dimColor。
   */
  color?: keyof Theme;

  /**
   * 用于分隔线的字符。
   * @default '─'
   */
  char?: string;

  /**
   * 从宽度中扣除的内边距（例如用于缩进）。
   * @default 0
   */
  padding?: number;

  /**
   * 显示在分隔线中间的标题。
   * 可包含 ANSI 码（例如 chalk 样式化文本）。
   */
  title?: string;

  /**
   * 全出血：将分隔线延伸进页面边距直到终端
   * 边缘（页面级结构细线——页面边距约定：
   * 文本留在内容列内，结构线出血）。仅用于
   * 屏幕级分隔线；卡片、面板或转录内的
   * 分隔线保持内容宽度。在 PageMargin 外为无操作。
   */
  bleed?: boolean;
};

// 每个终端宽度代际可应用的不同测量值的上限
// generation。收敛布局应用一或两次；不收敛的
// 上下文（内容自适应大小的 Box，或一个协商空间的同级节点，同样的
// 方式）会每次提交都不断改变测量宽度，永无止境，
// 因此在 reconciler 的 50 次嵌套更新限制之前很久就冻结。
const MAX_APPLIED_MEASUREMENTS = 8;

/**
 * 一条水平分隔线，可选在中间带标题，
 * 遵循 MOSS 视觉语言。
 *
 * 分隔线填满 Yoga 实际授予的宽度：Box 在布局后测量
 * （SearchBox 模式——尺寸变化会在没有任何 prop 变更的情况下重新布局，
 * 因此每次 commit 都测量），终端列数只用于初始化第一帧。
 * 否则一条占满终端宽度的分隔线嵌套在更窄的容器中
 * （例如双列时间轴栏旁边的对话记录）会折到第二行。
 *
 * 由于渲染出的分隔线宽度会反馈到 Yoga 授予 Box 的宽度中，
 * 测量协商按终端宽度代次设限（见下方的 MAX_APPLIED_MEASUREMENTS）：
 * 不收敛的布局会退化为冻结的截断分隔线，而不会触发 React 的最大
 * 更新深度错误（error #185，进程硬崩溃）。
 *
 * @example
 * // ─────────── Title ───────────
 * <Divider title="Title" />
 */
export function Divider({
  width,
  color,
  char = '─',
  padding = 0,
  title,
  bleed = false,
}: DividerProps): React.ReactNode {
  const { columns } = useTerminalSize();
  const edges = useSurfaceEdges();
  // 全出血：分隔线跨越 SURFACE 宽度，向左偏移
  // 允许通过负 margin 溢出（盒子伸入边距
  // 区域；父级不裁剪）。这里的 `columns` 是 SURFACE
  // 内容宽度（PageMargin 收窄 TerminalSizeContext，侧边面板
  // 再按列收窄它），而 SurfaceEdges 说明越过每条
  // 侧边 chrome 可延伸：仅 PageMargin 下是 {x, x}（整个
  // 终端）；在拆分聊天列中为 {x, 0}——分隔线止于
  // 分隔符，而不是绘制到面板中。
  const bleedLeft = bleed ? edges.left : 0;
  const bleedRight = bleed ? edges.right : 0;
  const bleedWidth = columns + bleedLeft + bleedRight;
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const boxRef = useRef<DOMElement | null>(null);
  // 测量反馈防护：从……渲染出的规则宽度
  // `measuredWidth` 反馈到 Yoga 授予 Box 的宽度，因此
  // 测量值可能会漂移或来回摆动而始终无法收敛——
  // 每次提交一个 setState 然后触发 React 的最大更新深度（错误
  // #185）并终止进程。最多应用 MAX_APPLIED_MEASUREMENTS 次
  // 每个终端宽度代际的不同宽度，并在达到……后冻结
  // 值重复（A→B→A）。truncate-end 会让过宽的冻结规则
  // 在一行上，因此冻结会优雅降级；一次 resize（columns
  // 变化）重新开启协商。
  const negotiation = useRef({ columns, applied: [] as number[], frozen: false });
  useLayoutEffect(() => {
    const node = boxRef.current;
    if (!node) return;
    const state = negotiation.current;
    if (state.columns !== columns) {
      state.columns = columns;
      state.applied = [];
      state.frozen = false;
      // 当前 Yoga 布局是根据上一个终端……渲染的
      // 宽度。清除它并让下一次渲染从新列播种；
      // 测量这次过期的过程会让变大的终端永久保持
      // 固定在其旧的窄宽度。
      setMeasuredWidth(null);
      return;
    }
    if (state.frozen) return;
    const w = measureElement(node).width;
    if (w <= 0) return;
    const applied = state.applied;
    if (w === applied[applied.length - 1]) return;
    if (applied.includes(w) || applied.length >= MAX_APPLIED_MEASUREMENTS) {
      state.frozen = true;
      return;
    }
    applied.push(w);
    setMeasuredWidth(w);
  });
  const available = measuredWidth ?? bleedWidth;
  const target = bleed ? bleedWidth : (width ?? columns);
  const lineWidth = Math.max(0, Math.min(available, target) - padding);
  const titleWidth = title ? stringWidth(title) : 0;

  let text: string;
  if (title) {
    if (titleWidth < lineWidth) {
      const lineLength = lineWidth - titleWidth;
      const leftLength = Math.floor(lineLength / 2);
      const rightLength = Math.ceil(lineLength / 2);
      text = char.repeat(leftLength) + title + char.repeat(rightLength);
    } else {
      // 标题宽于该行（窄屏上的长轮次错误通知
      // 窗口）：保留消息 —— truncate-end 会将其裁剪到
      // 可用宽度，而不是为了一条光秃秃的横线丢弃它。
      text = title;
    }
  } else {
    text = char.repeat(lineWidth);
  }

  return (
    <Box
      ref={boxRef}
      {...(bleed
        ? { width: bleedWidth, marginLeft: -bleedLeft }
        : width !== undefined
          ? { width }
          : {})}
    >
      <Text dimColor={!color} color={color} wrap="truncate-end">
        {text}
      </Text>
    </Box>
  );
}
