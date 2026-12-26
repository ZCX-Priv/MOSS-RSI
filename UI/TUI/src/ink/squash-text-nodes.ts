// UI/TUI/src/ink/squash-text-nodes.ts
import type { DOMElement } from './dom';
import type { TextStyles } from './styles';

/**
 * 一段带关联样式的文本。
 * 用于无需 ANSI 字符串变换的结构化渲染。
 */
export type StyledSegment = {
  text: string;
  styles: TextStyles;
  hyperlink?: string;
};

/**
 * 将文本节点压平为带样式的片段，并将样式沿树向下传播。
 * 这样无需依赖 ANSI 字符串转换即可实现结构化样式。
 * @param node - 收集其文本节点的子树根。
 * @param inheritedStyles - 从祖先继承的样式，与节点自身样式合并。
 * @param inheritedHyperlink - 从祖先 ink-link 元素继承的超链接。
 * @param out - 片段追加到的数组；默认为新数组。
 * @returns 包含每个非空文本节点一个片段的 `out`。
 */
export function squashTextNodesToSegments(
  node: DOMElement,
  inheritedStyles: TextStyles = {},
  inheritedHyperlink?: string,
  out: StyledSegment[] = [],
): StyledSegment[] {
  const mergedStyles = node.textStyles
    ? { ...inheritedStyles, ...node.textStyles }
    : inheritedStyles;

  for (const childNode of node.childNodes) {
    if (childNode === undefined) {
      continue;
    }

    if (childNode.nodeName === '#text') {
      if (childNode.nodeValue.length > 0) {
        out.push({
          text: childNode.nodeValue,
          styles: mergedStyles,
          hyperlink: inheritedHyperlink,
        });
      }
    } else if (childNode.nodeName === 'ink-text' || childNode.nodeName === 'ink-virtual-text') {
      squashTextNodesToSegments(childNode, mergedStyles, inheritedHyperlink, out);
    } else if (childNode.nodeName === 'ink-link') {
      const href = childNode.attributes['href'] as string | undefined;
      squashTextNodesToSegments(childNode, mergedStyles, href || inheritedHyperlink, out);
    }
  }

  return out;
}

/**
 * 将文本节点压平为普通字符串（不含样式）。
 * 用于布局计算中的文本测量。
 * @param node - 其文本节点被拼接的子树根。
 * @returns 子树中所有文本节点拼接后的文本内容。
 */
function squashTextNodes(node: DOMElement): string {
  let text = '';

  for (const childNode of node.childNodes) {
    if (childNode === undefined) {
      continue;
    }

    if (childNode.nodeName === '#text') {
      text += childNode.nodeValue;
    } else if (childNode.nodeName === 'ink-text' || childNode.nodeName === 'ink-virtual-text') {
      text += squashTextNodes(childNode);
    } else if (childNode.nodeName === 'ink-link') {
      text += squashTextNodes(childNode);
    }
  }

  return text;
}

export { squashTextNodes };
