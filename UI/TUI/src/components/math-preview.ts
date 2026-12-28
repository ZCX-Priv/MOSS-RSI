// UI/TUI/src/components/math-preview.ts
/**
 * 公式图像预览。
 *
 * 转录宿主（Chat）在挂载期间发布打开器，
 * 数学组件在点击公式图像时调用它。模块级注册表
 * ——与实时显示设置使用的形状相同——
 * 将该回调排除在 MessageList → Markdown 的 prop 链之外，
 * 否则它会被逐层传递到每个消息行。
 */
import React from 'react';

import type { TerminalImageSource } from '../ink/terminal-image';
import { loadSharp } from '../lib/sharp';
import type { MathRenderRequest } from '../math/renderer';

/** 点击公式图像时交给预览宿主的内容。 */
export interface MathPreviewRequest {
  /** 公式的 TeX（不含定界符）；卡片将其显示为标题。 */
  readonly tex: string;
  /** 生成当前屏幕上光栅的请求。 */
  readonly request: MathRenderRequest;
  /** 这些像素，在无法生成更清晰的栅格图时按原样使用。 */
  readonly source: TerminalImageSource;
}

type MathPreviewOpener = (request: MathPreviewRequest) => void;

let opener: MathPreviewOpener | undefined;
const listeners = new Set<() => void>();

/** 由 transcript host 发布；在其卸载时清除。 */
export function setMathPreviewOpener(next: MathPreviewOpener | undefined): void {
  if (opener === next) return;
  opener = next;
  for (const listener of listeners) listener();
}

function getMathPreviewOpener(): MathPreviewOpener | undefined {
  return opener;
}

function subscribeMathPreviewOpener(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** 宿主的打开器，无法显示预览卡片时为 undefined。 */
export function useMathPreviewOpener(): MathPreviewOpener | undefined {
  return React.useSyncExternalStore(subscribeMathPreviewOpener, getMathPreviewOpener);
}

/**
 * RGBA 光栅 → PNG 字节，即图片预览卡片解码的形式。Sharp 已
 * 是运行时依赖（Sixel 编码使用它）且为可选，因此
 * 缺少构建时会 reject 而不是返回损坏的字节串。
 */
export async function rasterToPng(source: TerminalImageSource): Promise<Uint8Array> {
  const sharp = await loadSharp();
  if (sharp === undefined) throw new Error('image encoder unavailable');
  const buffer = await sharp(Buffer.from(source.data), {
    raw: { width: source.width, height: source.height, channels: 4 },
  })
    .png()
    .toBuffer();
  return new Uint8Array(buffer);
}
