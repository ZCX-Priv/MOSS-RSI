// UI/TUI/src/components/SearchBox.tsx
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';

import type { DOMElement } from '../ink/dom';
import { useDeclaredCursor, useNativeCursor } from '../ink/hooks/useDeclaredCursor';
import { useTerminalSize } from '../ink/hooks/useTerminalSize';
import { measureElement } from '../ink/measure-element';
import { stringWidth } from '../ink/string-width';
import type { Color } from '../ink/styles';
import { cursorGlyphColor, getTheme } from '../theme';
import { type ImageTokenSpan, snapOffImageToken } from './composer-image-tokens';
import { ThemedBox as Box } from './design-system/ThemedBox';
import { ThemedText as Text } from './design-system/ThemedText';
import { useTheme } from './design-system/ThemeProvider';

/**
 * 在单行查询中围绕光标开窗，使可见切片适配 `avail` 显示单元（CJK 显示宽度，
 * 码点安全——`[...s]` 迭代码点而非 UTF-16 单元）。光标字符本身始终留在窗口内：
 * 先丢弃前导字符直到光标前文本 + 光标能放下，然后光标后文本填充剩余空间。
 * `offset` 以 UTF-16 单元到达（调用方按按键数移动光标）；代理对中间的偏移
 * 会拆分 emoji，因此先回弹到该对的开头。
 */
function windowQuery(
  query: string,
  offset: number,
  avail: number,
  imageSpans: readonly ImageTokenSpan[],
): {
  before: string;
  at: string;
  after: string;
  caretColumn: number;
  start: number;
  caret: number;
} {
  const budget = Math.max(avail, 1);
  let caret = Math.max(0, Math.min(offset, query.length));
  if (
    caret > 0 &&
    caret < query.length &&
    query.charCodeAt(caret - 1) >= 0xd800 &&
    query.charCodeAt(caret - 1) <= 0xdbff &&
    query.charCodeAt(caret) >= 0xdc00 &&
    query.charCodeAt(caret) <= 0xdfff
  ) {
    caret--; // 代理项中间：对齐到 emoji 的起始位置
  }
  caret = snapOffImageToken(imageSpans, caret, 'nearest');
  const beforeChars = [...query.slice(0, caret)];
  const tokenAtCaret = imageSpans.find((span) => span.start === caret);
  const at =
    tokenAtCaret !== undefined
      ? tokenAtCaret.token
      : caret < query.length
        ? [...query.slice(caret)][0]!
        : ' ';
  const atWidth = Math.max(1, stringWidth(at));
  let caretColumn = 0;
  for (const ch of beforeChars) caretColumn += stringWidth(ch);
  let start = 0;
  while (start < beforeChars.length && caretColumn + atWidth > budget) {
    caretColumn -= stringWidth(beforeChars[start]!);
    start++;
  }
  const before = beforeChars.slice(start).join('');
  const rawStart = caret - before.length;
  const windowStart = snapOffImageToken(imageSpans, rawStart, 'end');
  caretColumn -= stringWidth(query.slice(rawStart, windowStart));
  let rest = budget - caretColumn - atWidth;
  let after = '';
  for (const ch of [...query.slice(caret + at.length)]) {
    const w = stringWidth(ch);
    if (w > rest) break;
    after += ch;
    rest -= w;
  }
  const end = snapOffImageToken(imageSpans, caret + at.length + after.length, 'start');
  return {
    before: query.slice(windowStart, caret),
    at,
    after: query.slice(caret + at.length, end),
    caretColumn,
    start: windowStart,
    caret,
  };
}

/**
 * 圆角边框盒子中的单行搜索输入：`⌕ ` 前缀和位于 `cursorOffset` 的原生光标。
 * 静态快照保留主题绘制的光标。为空且左对齐占位符时，光标位于其第一个字符上；
 * 文本留在原位，IME 预编辑使用相同的原生锚点。
 *
 * 查询行严格为单行：过长的查询围绕光标开窗（水平滚动）而不是换行，
 * 因此下面的原生光标声明对任意长度的查询都保持精确。
 */
export function SearchBox({
  query,
  placeholder = 'Search...',
  isFocused,
  isTerminalFocused,
  prefix = '?',
  width,
  cursorOffset,
  borderless = false,
  caretBlink = true,
  declareCursor = true,
  placeholderAlign = 'right',
  imageSpans = [],
}: {
  query: string;
  placeholder?: string;
  isFocused: boolean;
  isTerminalFocused: boolean;
  prefix?: string;
  width?: number | string;
  cursorOffset?: number;
  borderless?: boolean;
  /** 由能力支持的图像芯片，共享聊天 composer 的原子几何。 */
  imageSpans?: readonly ImageTokenSpan[];
  /**
   * 空输入 + 焦点态那一行里占位文案的对齐：
   * `right`（缺省，历史行为）贴框右缘；`left` 紧跟前缀。
   * 共享组件——不传此 prop 时渲染与从前逐字节一致。
   */
  placeholderAlign?: 'left' | 'right';
  /**
   * 无原生光标的呈现环境使用的闪烁相位（仅切换样式，不增删字符）。
   * TTY 光标的闪烁与动画由终端配置控制。
   */
  caretBlink?: boolean;
  /** 当另一区域拥有原生光标时，保持实时字段的样式。 */
  declareCursor?: boolean;
}): React.ReactNode {
  const [themeName] = useTheme();
  const nativeCursor = useNativeCursor();
  const cursorTheme = getTheme(themeName);
  const cursorColor = cursorTheme.cursor ?? '';
  const cursorGlyph = cursorGlyphColor(cursorTheme);
  const caretCell = (text: string, image = false): React.ReactNode =>
    !image && (nativeCursor || !caretBlink) ? (
      <Text>{text}</Text>
    ) : cursorColor === '' ? (
      <Text inverse>{text}</Text>
    ) : (
      <Text backgroundColor={cursorColor as Color} color={cursorGlyph}>
        {text}
      </Text>
    );
  const offset = cursorOffset ?? query.length;
  const borderStyle = borderless ? undefined : 'round';
  const borderColor = isFocused ? 'suggestion' : undefined;
  const borderDimColor = !isFocused;
  // 空的左对齐输入停驻在占位符的第一个字符上；
  // 终端窗口失去焦点时由终端决定光标外观。
  const inlineCaret = isFocused && query === '';

  // 框的内容宽度（以显示单元格计）。在……之后从 yoga 测量
  // 布局（resize 会在没有任何 prop/state 变化的情况下重新布局，因此要在
  // 每次提交——宽度不变时 setState 是空操作）；
  // 终端列数估算只覆盖第一帧。
  const { columns } = useTerminalSize();
  const chrome = borderless ? 0 : 4; // 2 个边框单元格 + paddingX 2
  const [measuredWidth, setMeasuredWidth] = useState<number | null>(null);
  const contentWidth = measuredWidth ?? Math.max(8, columns - chrome - 2);

  const prefixText = prefix === '' ? '' : `${prefix} `;
  const prefixWidth = stringWidth(prefixText);
  const win = windowQuery(query, offset, contentWidth - prefixWidth, imageSpans);
  const renderQueryPart = (text: string, start: number): React.ReactNode => {
    if (imageSpans.length === 0) return <Text>{text}</Text>;
    const pieces: React.ReactNode[] = [];
    let pos = start;
    for (const span of imageSpans) {
      if (span.start < start || span.end > start + text.length) continue;
      if (pos < span.start)
        pieces.push(<Text key={`text-${pos}`}>{query.slice(pos, span.start)}</Text>);
      pieces.push(
        <Text key={`image-${span.start}`} color="suggestion">
          {span.token}
        </Text>,
      );
      pos = span.end;
    }
    if (pos < start + text.length)
      pieces.push(<Text key={`text-${pos}`}>{query.slice(pos, start + text.length)}</Text>);
    return pieces.length === 0 ? <Text>{text}</Text> : <>{pieces}</>;
  };

  // 将原生终端光标停驻在光标处，使 IME 预编辑（拼音）
  // 在输入处内联渲染，而不是屏幕底行（与
  // 与 PromptInput 相同的机制）。该声明挂在外层 Box 上——
  // 内容保持为单个 Text（将其拆分为 flex 兄弟节点
  // 在窄宽度下重排/丢弃字形），因此位置是计算得出的：
  // 有边框时每边 border (1) + paddingX (1)，然后 `prefix `
  // 段以及光标前的窗口文本，全部以显示单元格计。
  const showCaret = isFocused && (nativeCursor || isTerminalFocused);
  // 钳制到盒子的内容区域：在极其狭窄的布局中
  // 仅前缀就可能达到或超过内容宽度，而停驻必须
  // 绝不落在框的矩形之外。
  const edge = borderless ? 0 : 2;
  const maxColumn = edge + Math.max(0, contentWidth - 1);
  const caretColumn = Math.min(edge + prefixWidth + win.caretColumn, maxColumn);
  const declarationRef = useDeclaredCursor({
    line: borderless ? 0 : 1,
    column: caretColumn,
    active: showCaret && declareCursor,
    visible: nativeCursor,
  });
  const boxNodeRef = useRef<DOMElement | null>(null);
  const boxRef = useCallback(
    (node: DOMElement | null) => {
      boxNodeRef.current = node;
      const cleanup = declarationRef(node);
      if (node === null) return;
      return () => {
        if (typeof cleanup === 'function') cleanup();
        if (boxNodeRef.current === node) boxNodeRef.current = null;
      };
    },
    [declarationRef],
  );
  useLayoutEffect(() => {
    const node = boxNodeRef.current;
    if (!node) return;
    // 布局在布局 effect 之前运行（reconciler resetAfterCommit），因此
    // 零原始宽度意味着真正的零宽盒子——但零内容
    // 宽度（装饰占满整个框）是真实的必须钳制情况。
    const raw = measureElement(node).width;
    if (raw > 0) {
      const w = Math.max(0, raw - chrome);
      setMeasuredWidth((prev) => (prev === w ? prev : w));
    }
  });

  let content: React.ReactNode;
  if (isFocused) {
    if (query) {
      // 保持可见文本不变；只有绘制的回退内容改变
      // 插入符字形的样式随其闪烁阶段推进。
      content = (
        <>
          {renderQueryPart(win.before, win.start)}
          {caretCell(
            win.at,
            imageSpans.some((span) => span.start === win.caret),
          )}
          {win.after !== '' && renderQueryPart(win.after, win.caret + win.at.length)}
        </>
      );
    }
  } else {
    content = query ? renderQueryPart(query, 0) : <Text>{placeholder}</Text>;
  }

  return (
    <Box
      ref={boxRef}
      flexShrink={0}
      borderStyle={borderStyle}
      borderColor={borderColor}
      borderDimColor={borderDimColor}
      paddingX={borderless ? 0 : 1}
      width={width}
    >
      {inlineCaret ? (
        placeholderAlign === 'left' ? (
          <Box flexDirection="row" width="100%">
            <Text>{prefixText}</Text>
            {/* An empty placeholder still reserves a blank caret cell
                so the input row cannot collapse. */}
            <Text dimColor wrap="truncate">
              {caretCell(placeholder.slice(0, 1) || ' ')}
              {placeholder.slice(1)}
            </Text>
          </Box>
        ) : (
          <Box flexDirection="row" width="100%">
            <Text>{prefixText}</Text>
            {/* A right-aligned placeholder leaves a blank caret cell at
                the input origin. */}
            {caretCell(' ')}
            <Box flexGrow={1} />
            <Text dimColor wrap="truncate">
              {placeholder}
            </Text>
          </Box>
        )
      ) : (
        <Text dimColor={!isFocused} wrap="truncate-end">
          {prefixText}
          {content}
        </Text>
      )}
    </Box>
  );
}
