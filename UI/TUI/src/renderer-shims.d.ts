// UI/TUI/src/renderer-shims.d.ts
/**
 * 自渲染器的 JSX 内置元素声明（MOSS 版）。
 *
 * 本文件是模块（顶层 import），每个 `declare module` 都是模块合并；
 * 全局脚本文件会遮蔽真实声明而不是合并。
 */
import type {} from 'react';

declare module 'react' {
  namespace JSX {
    interface IntrinsicElements {
      'ink-box': unknown;
      'ink-text': unknown;
      'ink-link': unknown;
      'ink-image': unknown;
      'ink-raw': unknown;
      'ink-raw-ansi': unknown;
    }
  }
}
