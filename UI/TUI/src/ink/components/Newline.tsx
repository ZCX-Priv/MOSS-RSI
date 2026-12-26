// UI/TUI/src/ink/components/Newline.tsx
export type Props = { readonly count?: number };

/** 在文本容器内插入行分隔符。 */
export function Newline({ count = 1 }: Props) {
  return <ink-text>{'\n'.repeat(count)}</ink-text>;
}
