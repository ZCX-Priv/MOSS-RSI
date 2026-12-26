// UI/ServerUI/src/components/ui/Skeleton.tsx
import type { CSSProperties } from 'react';

interface SkeletonProps {
  width?: string | number;
  height?: number;
  radius?: number;
  style?: CSSProperties;
}

export function Skeleton({ width = '100%', height = 14, radius = 6, style }: SkeletonProps) {
  return (
    <div
      className="skeleton"
      style={{ width, height, borderRadius: radius, ...style }}
      aria-hidden="true"
    />
  );
}
