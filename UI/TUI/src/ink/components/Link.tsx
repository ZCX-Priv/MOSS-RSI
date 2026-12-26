// UI/TUI/src/ink/components/Link.tsx
import { type ReactNode } from 'react';

import { supportsHyperlinks } from '../supports-hyperlinks';
import { Text } from './Text';

type Props = { readonly children?: ReactNode; readonly url: string; readonly fallback?: ReactNode };

export function Link({ children, url, fallback }: Props) {
  const label = children ?? url;
  return (
    <Text>
      {supportsHyperlinks() ? <ink-link href={url}>{label}</ink-link> : (fallback ?? label)}
    </Text>
  );
}
