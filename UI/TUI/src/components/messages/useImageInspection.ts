// UI/TUI/src/components/messages/useImageInspection.ts
import React from 'react';

import type { DragEvent } from '../../ink/events/drag-event';
import type { TerminalCellSize, TerminalImageSource } from '../../ink/terminal-image';
import type { TranscriptImage } from '../../view/transcript-images';
import {
  type ImageCenter,
  type ImageDimensions,
  ImageInspectionSession,
  inspectionRegion,
} from './image-inspection';
import { loadTranscriptImageFull } from './TranscriptImages';

// 附件通过 `image.id`（内容哈希）标识，绝不用
// 门面对象：调用方可能为同一附件在每次
// 每次渲染，而对该对象做 effects 或 memo 的键会导致重启
// 会话并在每次 commit 重新请求像素——渲染循环（#885）。
export function useImageInspection(
  image: TranscriptImage,
  available: boolean,
  columns: number,
  rows: number,
  cell: TerminalCellSize | undefined,
  zoom: number,
) {
  const imageId = image.id;
  // 下方加载器的已提交门面。写在 layout effect 中，而非
  // 在渲染期间：被中断的渲染绝不能将其门面泄漏到
  // 较早提交已调度的定时器。
  const latestImage = React.useRef(image);
  React.useLayoutEffect(() => {
    latestImage.current = image;
  }, [image]);
  const session = React.useRef<ImageInspectionSession | null>(null);
  const [position, setPosition] = React.useState<{ imageId: string; center: ImageCenter } | null>(
    null,
  );
  const center = position?.imageId === imageId ? position.center : undefined;
  const dimensions = React.useRef<ImageDimensions | null>(null);
  React.useEffect(() => {
    const current = new ImageInspectionSession(latestImage.current);
    session.current = current;
    dimensions.current = null;
    setPosition(null);
    return () => {
      current.dispose();
      session.current = null;
    };
  }, [imageId]);
  const request = React.useMemo(
    () => ({ imageId, available, columns, rows, cell, zoom, center }),
    [imageId, available, columns, rows, cell, zoom, center],
  );
  const [result, setResult] = React.useState<{
    request: typeof request;
    source?: TerminalImageSource;
    failed?: boolean;
  } | null>(null);
  React.useEffect(() => {
    if (!available || (zoom > 0 && !cell)) return;
    const controller = new AbortController();
    const current = session.current!;
    // 在启动原生工作前合并拖拽/滚轮突发。共享
    // 调度器也会限制在请求取消时已在运行的任务。
    const timer = setTimeout(
      () => {
        void (async () => {
          if (zoom === 0) return loadTranscriptImageFull(latestImage.current, controller.signal);
          const size = await current.metadata();
          controller.signal.throwIfAborted();
          dimensions.current = size;
          return current.render(
            { width: columns * cell!.width, height: rows * cell!.height },
            zoom,
            center ?? { x: size.width / 2, y: size.height / 2 },
            controller.signal,
          );
        })().then(
          (source) => {
            if (!controller.signal.aborted) setResult({ request, source });
          },
          () => {
            if (!controller.signal.aborted) setResult({ request, failed: true });
          },
        );
      },
      zoom === 0 ? 0 : 100,
    );
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [request]);

  const clampedCenter = React.useCallback(
    (value?: ImageCenter): ImageCenter | undefined => {
      const size = dimensions.current;
      if (!size || !cell || zoom === 0) return undefined;
      const crop = inspectionRegion(
        size,
        { width: columns * cell.width, height: rows * cell.height },
        zoom,
        value ?? center ?? { x: size.width / 2, y: size.height / 2 },
      );
      return { x: crop.left + crop.width / 2, y: crop.top + crop.height / 2 };
    },
    [center, cell, columns, rows, zoom],
  );
  const move = React.useCallback(
    (x: number, y: number, origin?: ImageCenter) => {
      const previous = origin ?? clampedCenter();
      if (!previous) return;
      const next = clampedCenter({ x: previous.x + x, y: previous.y + y });
      if (next)
        setPosition((old) =>
          old?.imageId === imageId && old.center.x === next.x && old.center.y === next.y
            ? old
            : { imageId, center: next },
        );
    },
    [clampedCenter, imageId],
  );
  const dragOrigin = React.useRef<ImageCenter | undefined>(undefined);
  const drag = React.useCallback(
    (event: DragEvent) => {
      event.stopImmediatePropagation();
      if (!cell || zoom === 0) return;
      if (event.type === 'dragstart') dragOrigin.current = clampedCenter();
      if (dragOrigin.current)
        move(
          ((event.startCol - event.col) * cell.width) / zoom,
          ((event.startRow - event.row) * cell.height) / zoom,
          dragOrigin.current,
        );
      if (event.type === 'dragend') dragOrigin.current = undefined;
    },
    [cell, zoom, clampedCenter, move],
  );
  // 平移时保留之前的像素，但绝不拉伸陈旧像素
  // 跨新的几何、缩放、终端单元格尺寸或附件。
  const reusable =
    result?.request.imageId === imageId &&
    result.request.zoom === zoom &&
    result.request.columns === columns &&
    result.request.rows === rows &&
    result.request.cell === cell;
  return {
    source: available && reusable ? result?.source : undefined,
    failed: result?.request === request && result.failed === true,
    pan: (x: number, y: number): void =>
      move(
        (x * columns * (cell?.width ?? 1)) / Math.max(1, zoom) / 4,
        (y * rows * (cell?.height ?? 1)) / Math.max(1, zoom) / 4,
      ),
    drag,
  };
}
