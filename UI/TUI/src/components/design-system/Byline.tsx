// UI/TUI/src/components/design-system/Byline.tsx
import React, { Children, isValidElement } from 'react';

import { FIELD_SEPARATOR } from '../../terminal-utils/figures';
import { ThemedText as Text } from './ThemedText';

type Props = {
  /** 用间隔号分隔符连接的项 */
  children: React.ReactNode;
};

/**
 * 使用间隔号分隔符（" · "）连接子元素，用于行内元数据展示
 * （MOSS 视觉语言）。自动过滤
 * null/undefined/false 子元素，仅在有效
 * 元素之间渲染分隔符。
 */
export function Byline({ children }: Props): React.ReactNode {
  // Children.toArray 已经过滤掉 null、undefined 和布尔值
  const validChildren = Children.toArray(children);

  if (validChildren.length === 0) {
    return null;
  }

  return (
    <>
      {validChildren.map((child, index) => (
        <React.Fragment key={isValidElement(child) ? (child.key ?? index) : index}>
          {index > 0 && <Text dimColor>{FIELD_SEPARATOR}</Text>}
          {child}
        </React.Fragment>
      ))}
    </>
  );
}
