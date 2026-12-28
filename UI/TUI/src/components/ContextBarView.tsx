// UI/TUI/src/components/ContextBarView.tsx
import React from 'react';

import type { Color } from '../ink/styles';
import {
  barSegments,
  contextBarColumns,
  contextBarReadout,
  contextBarSegmentColors,
  contextBarUsedColor,
  contextPressureStep,
  type ContextSegments,
  FREE_SEGMENT_FILL,
  FREE_SEGMENT_TEXT,
  rightAlignBarText,
  USED_SEGMENTS,
  usedSegmentColor,
} from '../screens/status-metrics';
import { getTheme } from '../theme';
import { Box, Text, useTheme } from '../ui';
import type { ContextBreakdown } from '../view/contracts/channel-view';

/**
 * `renderContextBar` 的可悬停 JSX 孪生版本：相同的分段上下文条
 * （相同的最大余数法列分割、相同的空闲段读数），渲染为每段一个 Box，
 * 使条能响应指针。
 *
 * 已用段只有其填充色，别无他物——没有标签（关于旧版 `s`/`p`/`t` 字母的社区
 * 反馈：它们在一行本就装饰性的内容上读起来是噪音，而且本来也放不进窄段）。
 * 唯一留下的文本是空闲段右对齐的用量读数。
 *
 * 整条一个悬停目标，而非每段一个。在有空间容纳文字处标出颜色：
 * 悬停在条上任意位置，会把按内容类型的完整明细停靠在页脚的补充行。
 * 每段一个目标还会让每次跨越五个填充段都产生一对
 * enter+leave，从而每次跨越都重渲染页脚。
 *
 * 组件路径遵循 ANSI 路径的几何：它的存在是为了让条响应指针，而非重新设计样式。
 */
export function ContextBarView({
  segments,
  breakdown,
  usedTokens,
  contextWindow,
  width,
  colors,
  onHover,
}: {
  /** 按内容类型划分的本地 token 估算，仅划分已填充部分。 */
  segments: ContextSegments;
  /** MOSS 后端发布时计量器的组成；此时上面的估算
   *  只拆分其消息侧。 */
  breakdown?: ContextBreakdown | undefined;
  /** 测得的占用率，同时驱动填充长度和读数。 */
  usedTokens: number;
  /** 以 token 计的上下文窗口大小。 */
  contextWindow: number;
  /** 以终端列为单位的总条宽。 */
  width: number;
  /** 空闲段的主题覆盖（浅色主题传入自己的）。 */
  colors?: { freeFill: Color; freeText: Color };
  /** 悬停信号：指针位于条上任意位置时为 true，离开时为 false。
   *  缺少处理函数时渲染静态条（测试、无头嵌入）。 */
  onHover?: (hovered: boolean) => void;
}): React.ReactNode {
  // 五个已用填充来自调色板（contextBar* 键）；只有空闲
  // 段仍接受覆盖，因为它的明暗是浅色/深色的判断，
  // 调用点已做的。
  const [themeName] = useTheme();
  if (width <= 0 || contextWindow <= 0) return null;

  const segmentColors = contextBarSegmentColors(getTheme(themeName));
  // 组合只重新加权填充：占用率仍决定
  // 跨度，因此填充之和绝不会得到比
  // 它们右侧的读数引用。
  const columns = contextBarColumns(
    barSegments(segments, breakdown),
    usedTokens,
    contextWindow,
    width,
  );
  // 读数是该条的唯一文本，也是其唯一的压力信号：琥珀色
  // 从 80% 占用率起，红色从 95% 起（页脚共享的阈值）。
  // 主题键优先于自由文本颜色，后者保留以便舒适地
  // 占用率。
  const readout = contextBarReadout(usedTokens, contextWindow);
  const pressure = contextPressureStep((usedTokens / contextWindow) * 100);

  const nodes: React.ReactNode[] = [];
  for (const [index, segment] of USED_SEGMENTS.entries()) {
    const segmentWidth = columns.used[index] ?? 0;
    if (segmentWidth <= 0) continue;
    // 故意无子节点：渲染器用节点自身的……填充其 rect
    // backgroundColor，因此该段是纯色块（render-node-to-
    // 输出的 ownBackgroundColor 填充）。
    nodes.push(
      <Box
        key={segment.key}
        width={segmentWidth}
        height={1}
        flexShrink={0}
        backgroundColor={usedSegmentColor({
          key: segment.key,
          color: segmentColors[index] ?? segment.fallback,
        })}
      />,
    );
  }

  if (columns.unclassified > 0) {
    nodes.push(
      <Box
        key="used"
        width={columns.unclassified}
        height={1}
        flexShrink={0}
        backgroundColor={contextBarUsedColor(segmentColors)}
      />,
    );
  }

  const freeWidth = columns.free;
  if (freeWidth > 0) {
    nodes.push(
      <Box
        key="free"
        width={freeWidth}
        height={1}
        flexShrink={0}
        backgroundColor={colors?.freeFill ?? FREE_SEGMENT_FILL}
      >
        <Text color={pressure ?? colors?.freeText ?? FREE_SEGMENT_TEXT} wrap="truncate">
          {rightAlignBarText(readout, freeWidth)}
        </Text>
      </Box>,
    );
  }

  return (
    <Box
      flexDirection="row"
      flexShrink={0}
      width={width}
      onMouseEnter={onHover === undefined ? undefined : () => onHover(true)}
      onMouseLeave={onHover === undefined ? undefined : () => onHover(false)}
    >
      {nodes}
    </Box>
  );
}
