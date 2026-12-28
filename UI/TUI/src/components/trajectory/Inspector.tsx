// UI/TUI/src/components/trajectory/Inspector.tsx
import React from 'react';

import { t } from '../../i18n';
import { formatDuration } from '../../trajectory/format';
import { Box, Text } from '../../ui';
import type { InspectDetail, InspectSection } from '../../view/trajectory';
import type { TrajNode } from '../../view/types';

const redundantHeading = (detail: InspectDetail, section: InspectSection): boolean =>
  detail.sections.length === 1 && section.title.toLowerCase() === detail.title.toLowerCase();

/** 裁剪前的显示行，包括等待/不可用行。场景仅在
 * 展开时记忆此值；普通动画 tick 不会
 * 再次扫描详情正文。分页沿用同一标题规则。 */
export function inspectorLineCount(
  node: TrajNode | undefined,
  detail: InspectDetail | undefined,
): number {
  if (node === undefined || detail === undefined) return 0;
  let count = node.kind === 'approval' && node.status === 'running' ? 1 : 0;
  if (detail.unresolved === true) count += 1;
  for (const section of detail.sections) {
    if (!redundantHeading(detail, section)) count += 1;
    count += section.body.split('\n').length;
  }
  return count;
}

/**
 * 检查器——在固定高度的槽位中显示聚焦行的完整详情。
 *
 * 有两点比它显示什么更重要：
 *
 * **它无需按键即可跟随光标。** 向下移动即更新；
 * 没有“打开”这一步。这从该视图最常见的操作中省去一个决策，
 * 也是可以按住 ↓ 逐行分诊、而无需逐个打开关闭的原因。
 *
 * **其高度永不变化。** 随内容增长的窗格会在每次光标移动时
 * 改变帧尺寸——而这正是让内联渲染走上缩小帧路径的那种动作。
 * 固定几何意味着移动光标只发出样式字节，别无其他。
 * `Enter` 以全高页面打开相同内容，这是一次刻意为之、每次检查仅一次的
 * 尺寸变化。
 */
export function Inspector({
  node,
  detail,
  height,
  width,
  expanded,
  scroll,
}: {
  node: TrajNode | undefined;
  detail: InspectDetail | undefined;
  /** 此窗格占用的行数，含边框。绝不随内容变化。 */
  height: number;
  width: number;
  /** 当 `Enter` 已将窗格提升为全高阅读页面时为 true。 */
  expanded: boolean;
  /** 要显示的首个正文行，用于分页已展开的面板。 */
  scroll: number;
}): React.ReactNode {
  const bodyHeight = Math.max(1, height - 1);

  if (node === undefined || detail === undefined) {
    return (
      <Box flexDirection="column" height={height} flexShrink={0}>
        <Text color="subtle">-</Text>
      </Box>
    );
  }

  // 预先将每个分区展平为显示行，这样分页和
  // 裁剪作用于统一的列表。
  const lines: { text: string; tone?: 'error' | 'dim'; head?: boolean }[] = [];
  // 还在等的审批/问卷行没有 durationMs，这里按渲染时刻算已等待时长；
  // 场景与侧栏都在动画帧上重渲染，这行会随等待走动。
  if (node.kind === 'approval' && node.status === 'running') {
    lines.push({
      text: t('trajectory-wait-elapsed', {
        duration: formatDuration(Math.max(0, Date.now() - node.time)),
      }),
    });
  }
  if (detail.unresolved === true) {
    lines.push({ text: t('trajectory-inspect-unavailable'), tone: 'dim' });
  }
  for (const section of detail.sections) {
    // 标题重复窗格标题的单独节（消息行的
    // `assistant` 下的 `assistant`）浪费一行什么都没说。
    if (!redundantHeading(detail, section))
      lines.push({ text: section.title, tone: section.tone, head: true });
    for (const raw of section.body.split('\n')) {
      // 制表符会破坏窗格内的列对齐。
      lines.push({ text: raw.replace(/\t/g, '  '), tone: section.tone });
    }
  }

  // 该面板始终恰好绘制 `height` 行：一个 header 加上 bodyHeight
  // 主体行，当内容……时最后一行成为溢出标记
  // 超出槽位，否则为空白填充。任何
  // 在此改变行数会导致每次光标移动都调整框的大小。
  const overflow = lines.length - scroll > bodyHeight;
  const visibleCount = overflow ? bodyHeight - 1 : bodyHeight;
  const clipped = lines.slice(scroll, scroll + visibleCount);
  const hidden = lines.length - scroll - visibleCount;
  const body: ((typeof lines)[number] | null)[] = Array.from(
    { length: bodyHeight },
    (_, index) => clipped[index] ?? null,
  );
  const status =
    node.status === 'error' ? 'error' : node.status === 'running' ? 'success' : 'inactive';

  return (
    <Box flexDirection="column" height={height} flexShrink={0}>
      <Box flexDirection="row" gap={1} width="100%">
        <Text color={status} bold>
          {'▎'}
          {detail.title}
        </Text>
        <Box flexGrow={1} flexShrink={1} overflow="hidden">
          <Text wrap="truncate" color="subtle">
            {detail.facts.join(' | ')}
          </Text>
        </Box>
        <Box flexShrink={0}>
          <Text color={status}>
            {node.durationMs === undefined ? '' : formatDuration(node.durationMs)}
          </Text>
        </Box>
      </Box>
      {body.map((line, index) => {
        const isMarker = overflow && index === bodyHeight - 1;
        if (isMarker) {
          return (
            <Box key="more" width="100%" overflow="hidden">
              <Text color="subtle" wrap="truncate">
                {`    ...${hidden} more | ${expanded ? 'j/k' : 'enter'}`}
              </Text>
            </Box>
          );
        }
        if (line === null) {
          return (
            <Box key={index} width="100%">
              <Text> </Text>
            </Box>
          );
        }
        return (
          <Box key={index} width="100%" overflow="hidden">
            <Text
              wrap="truncate"
              bold={line.head}
              color={
                line.head
                  ? line.tone === 'error'
                    ? 'error'
                    : 'permission'
                  : line.tone === 'error'
                    ? 'error'
                    : line.tone === 'dim'
                      ? 'subtle'
                      : 'inactiveShimmer'
              }
            >
              {line.head ? `  ${line.text}` : `    ${line.text.slice(0, Math.max(0, width - 6))}`}
            </Text>
          </Box>
        );
      })}
    </Box>
  );
}
