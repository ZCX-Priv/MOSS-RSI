// UI/TUI/src/ink/hooks/useTerminalImages.ts
import { createContext, useContext, useEffect, useSyncExternalStore } from 'react';

import type { TerminalCellSize } from '../terminal-image';

interface TerminalImages {
  subscribe(listener: () => void): () => void;
  getSnapshot(): boolean;
  getCellSize?(): TerminalCellSize | undefined;
  getProtocol?(): TerminalImageProtocolName | undefined;
  request(): () => void;
}

/** 渲染器用于绘制图像的图形协议。 */
type TerminalImageProtocolName = 'kitty' | 'sixel';

const noCellSize = (): undefined => undefined;
const noProtocol = (): undefined => undefined;

/**
 * 用于绘制图像的协议；无图形支持时为 undefined。
 *
 * Kitty 提供持久放置；Sixel 将栅格绘制到
 * 渲染器管理的转录表面。两者都可以承载内联媒体，只要
 * 放置加入正常图像生命周期（`presentation` 为
 * `'transcript'` 或 `'preview'`），这才是真正的能力边界。
 */
export function useTerminalImageProtocol(): TerminalImageProtocolName | undefined {
  const images = useContext(TerminalImagesContext);
  return useSyncExternalStore(images.subscribe, images.getProtocol ?? noProtocol);
}

/** 只有已测量的像素才可用于原始像素（100%）图片视图。 */
export function useTerminalImageCellSize(): TerminalCellSize | undefined {
  const images = useContext(TerminalImagesContext);
  return useSyncExternalStore(images.subscribe, images.getCellSize ?? noCellSize);
}

export const TerminalImagesContext = createContext<TerminalImages>({
  subscribe: () => () => {},
  getSnapshot: () => false,
  request: () => () => {},
});

/**
 * 此渲染器能否绘制内联图像，且不请求能力探测
 * 或帧预算。用它来判断图像相关 UI 是否
 * 存在；`useTerminalImages(false)` 无法回答这一点，因为它
 * 将“未请求”（例如模态预览占用了预算）也归入 `false`。
 */
export function useTerminalImageCapability(): boolean {
  const images = useContext(TerminalImagesContext);
  return useSyncExternalStore(images.subscribe, images.getSnapshot);
}

/** 在读取或解码像素之前请求渲染器的能力探测。 */
export function useTerminalImages(requested = true): boolean {
  const images = useContext(TerminalImagesContext);
  const available = useSyncExternalStore(images.subscribe, images.getSnapshot);
  useEffect(() => {
    if (requested) return images.request();
  }, [images, requested]);
  return requested && available;
}
