// UI/TUI/src/components/Select.tsx
import React from 'react';

import { Box } from '../ink/components/Box';
import type { ClickEvent } from '../ink/events/click-event';
import { ListItem } from './design-system/ListItem';

export type SelectOption = {
  value: string;
  /** 行内容；纯字符串内联渲染，更丰富的行可携带色块。 */
  label: React.ReactNode;
  description?: string;
};

/**
 * 单选选择列表，采用标准 MOSS 视觉处理：
 * ListItem 行带 ❯ 焦点指针、✓ 选中标记、描述、滚动箭头。
 * 键盘导航由父对话框负责，由其回传焦点/选中索引。
 */
export function Select({
  options,
  focusIndex,
  selectedValue,
  visibleOptionCount = 5,
  onPick,
}: {
  options: readonly SelectOption[];
  /** 键盘聚焦行的索引（显示 ❯ 指针）。 */
  focusIndex: number;
  /** 所选行的值（显示 ✓ 勾选标记）。 */
  selectedValue: string | undefined;
  visibleOptionCount?: number;
  /**
   * 鼠标选择处理函数（全屏）。点击某行会报告该行的
   * 绝对索引——父级通常用与键盘 Enter 相同的代码
   * 路径应用它。缺失 → 行不可点击。
   */
  onPick?: (index: number, value: string, event: ClickEvent) => void;
}): React.ReactNode {
  // 围绕聚焦行的窗口，边缘带滚动提示。
  const startIndex = Math.max(
    0,
    Math.min(focusIndex - Math.floor(visibleOptionCount / 2), options.length - visibleOptionCount),
  );
  const endIndex = Math.min(startIndex + visibleOptionCount, options.length);
  const visible = options.slice(startIndex, endIndex);

  return (
    <Box flexDirection="column">
      {visible.map((option, index) => {
        const absoluteIndex = startIndex + index;
        return (
          <ListItem
            key={option.value}
            isFocused={absoluteIndex === focusIndex}
            isSelected={option.value === selectedValue}
            description={option.description}
            showScrollUp={absoluteIndex === startIndex && startIndex > 0}
            showScrollDown={absoluteIndex === endIndex - 1 && endIndex < options.length}
            onClick={onPick ? (event) => onPick(absoluteIndex, option.value, event) : undefined}
          >
            {option.label}
          </ListItem>
        );
      })}
    </Box>
  );
}
