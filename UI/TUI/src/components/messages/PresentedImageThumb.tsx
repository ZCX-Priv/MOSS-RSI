// UI/TUI/src/components/messages/PresentedImageThumb.tsx
/**
 * 一张已交付的图片，内联绘制在其文件行下方。
 *
 * 卡片决定何时显示它（`AssistantToolUseMessage` 中
 * `deliveredImages.length === 1`：单个图片交付物、终端足够宽、
 * 非极简 UI）；本组件负责 file → facade 探测、有界缩略图解码
 * 以及图形回退。没有终端图形协议时它不渲染任何内容：交付回执
 * 不得为终端无法绘制的图片增加占位符。
 *
 * 解码与 backing 与对话记录缩略图完全一致——相同的
 * 有界档位（`loadTranscriptImageThumb`）和相同的
 * `moss-tui.imageBacking` 处理——因此交付的截图与发送的截图
 * 开销相同。
 */
import React from 'react';

import { getLang, subscribeLang, t } from '../../i18n';
import type { TerminalImageSource } from '../../ink/terminal-image';
import { getImageBacking, subscribeImageBacking } from '../../tui-display-prefs';
import {
  Box,
  Image,
  Text,
  useTerminalImageCapability,
  useTerminalImageCellSize,
  useTerminalImages,
} from '../../ui';
import type { TranscriptImage } from '../../view/transcript-images';
import { useTerminalBackground } from '../design-system/ThemeProvider';
import { presentedImageFacade } from './presented-image';
import { loadTranscriptImageThumb } from './TranscriptImages';

/** 内联缩略图的最大宽度：交付卡片是回执，不是画廊。 */
const MAX_COLUMNS = 32;
/** 比记录缩略图的 12 行更扁平，使卡片保持紧凑。 */
const MAX_ROWS = 9;
/** 比这更窄时，图片不值得占用它所花费的行数。 */
const MIN_COLUMNS = 12;

interface ThumbnailBox {
  readonly columns: number;
  readonly rows: number;
}

/** 多图条带中的一块瓦片：采用转录网格的单元格尺寸，使
 *  已交付与已发送的画廊读感一致。光栅在内部加黑边适配。 */
const STRIP_BOX: ThumbnailBox = { columns: 10, rows: 5 };
/** 交付卡片最多显示这么多平铺块；其余只计数。 */
const PRESENT_STRIP_MAX = 8;

/**
 * 单个内联缩略图的显示单元格：`availableColumns`
 * 允许的最宽盒子，上限为 32×9，并通过测得的单元格几何
 * 适配图像宽高比（终端尚未报告像素前使用常规的
 * 1:2 单元格）。当结果窄到无法阅读时为 Undefined。
 */
function thumbnailCells(
  image: { readonly width: number; readonly height: number },
  availableColumns: number,
  cell: { readonly width: number; readonly height: number } | undefined,
): ThumbnailBox | undefined {
  const maxColumns = Math.min(MAX_COLUMNS, Math.floor(availableColumns));
  if (maxColumns < MIN_COLUMNS) return undefined;
  const ratio = Math.max(0.1, Math.min(10, image.width / image.height));
  const cellRatio = cell === undefined ? 2 : cell.height / cell.width;
  let columns = maxColumns;
  let rows = Math.max(1, Math.round(columns / (cellRatio * ratio)));
  if (rows > MAX_ROWS) {
    rows = MAX_ROWS;
    columns = Math.max(1, Math.min(maxColumns, Math.round(cellRatio * rows * ratio)));
  }
  return columns >= MIN_COLUMNS ? { columns, rows } : undefined;
}

export function PresentedImageThumb({
  path,
  availableColumns,
  box: fixedBox,
  onPreview,
  suppressGraphics = false,
  spacer = false,
}: {
  readonly path: string;
  /** 卡片主体宽度，以单元格计（已扣除边沟和内边距）。用于
   *  适配单图缩略图；给出 `box` 时忽略。 */
  readonly availableColumns?: number;
  /** 确切的单元格框（多图像条带的统一网格）。 */
  readonly box?: ThumbnailBox;
  /** 与文件行相同的操作：打开共享预览。 */
  readonly onPreview?: (path: string) => void;
  /** 模态预览拥有终端图像预算：保留单元格框（使
   *  卡片永不重排）但不绘制任何内容。 */
  readonly suppressGraphics?: boolean;
  /** 此缩略图之后的间隔空行，仅在缩略图
   *  自身渲染时才渲染。父级无法知道（文件探测是
   *  异步的，且终端可能不支持图形），因此间距放在此处。 */
  readonly spacer?: boolean;
}): React.ReactNode {
  const cell = useTerminalImageCellSize();
  const graphicsAvailable = useTerminalImages(!suppressGraphics);
  const [image, setImage] = React.useState<TranscriptImage | null>(null);
  // 解码后的像素以门面的 id 为键：为
  // 另一张图像（或在文件变更后被替换）绝不能绘制其
  // 前一帧的上一任光栅。
  const [decoded, setDecoded] = React.useState<{ id: string; source: TerminalImageSource } | null>(
    null,
  );

  React.useEffect(() => {
    setImage(null);
    setDecoded(null);
    let live = true;
    void presentedImageFacade(path).then(
      (facade) => {
        if (live && facade !== undefined) setImage(facade);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [path]);

  React.useEffect(() => {
    if (image === null || !graphicsAvailable) return;
    let live = true;
    const controller = new AbortController();
    void loadTranscriptImageThumb(image, controller.signal).then(
      (source) => {
        if (live) setDecoded({ id: image.id, source });
      },
      () => {},
    );
    return () => {
      live = false;
      controller.abort();
    };
  }, [image, graphicsAvailable]);

  // 光栅背后的内容遵循 `moss-tui.imageBacking`，与
  // 转录缩略图完全一致：照片可以透明悬浮或合成到
  // 终端颜色。
  const backing = React.useSyncExternalStore(subscribeImageBacking, getImageBacking);
  const terminalBackground = useTerminalBackground();

  const box =
    fixedBox ??
    (image === null || availableColumns === undefined
      ? undefined
      : thumbnailCells(image, availableColumns, cell));
  if (image === null || box === undefined) return null;
  const source =
    graphicsAvailable && decoded !== null && decoded.id === image.id ? decoded.source : undefined;
  if (source === undefined) {
    // 仅在抑制此卡片实际绘制的栅格时才保留该框
    // 在模态框打开之前。没有图形协议，或一个从未
    // 已解码，当时没有预留空间，现在也绝不能预留：否则
    // 打开任何预览都会在该行下方长出空白 5–9 行的盒子。
    if (!suppressGraphics || decoded === null || decoded.id !== image.id) return null;
    return withSpacer(<Box width={box.columns} height={box.rows} />, spacer);
  }
  const composited = backing === 'terminal';
  const preview = (
    <Box backgroundColor={composited ? terminalBackground : undefined}>
      <Image
        {...(composited ? {} : { transparent: true })}
        presentation="transcript"
        source={source}
        width={box.columns}
        height={box.rows}
        // 装饰性：正上方的文件行已命名它，且非空 alt
        // 在光栅无法绘制时会被绘制为其单元格回退。
        alt=""
      />
    </Box>
  );
  if (onPreview === undefined) return withSpacer(preview, spacer);
  return withSpacer(
    <Box
      onClick={(event) => {
        // 与行名称相同的动作；绝不折叠卡片或开始
        // 下方的对话记录选择。
        event.stopImmediatePropagation();
        onPreview(path);
      }}
    >
      {preview}
    </Box>,
    spacer,
  );
}

/** 将分隔行保留在缩略图自身的输出中，这样不渲染任何内容的
 *  缩略图也不会贡献空行。 */
function withSpacer(node: React.ReactNode, spacer: boolean | undefined): React.ReactNode {
  if (spacer !== true) return node;
  return (
    <Box flexDirection="column">
      {node}
      <Box height={1} />
    </Box>
  );
}

/**
 * 多图像交付面板：文件行下方一行换行的统一磁贴。
 * 磁贴不带说明文字——正上方的行按相同顺序列出相同
 * 文件，而 10 单元格的说明会把每个长名称都截成
 * 相同前缀。超过 {@link PRESENT_STRIP_MAX} 后，面板会统计
 * 省略了多少，而不是再增长一行。
 */
export function PresentedImageStrip({
  paths,
  onPreview,
  suppressGraphics,
  spacer = false,
}: {
  readonly paths: readonly string[];
  readonly onPreview?: (path: string) => void;
  readonly suppressGraphics?: boolean;
  /** 磁贴前的分隔空行，仅当 sheet
   *  本身渲染时才渲染（见 {@link PresentedImageThumb.spacer}）。 */
  readonly spacer?: boolean;
}): React.ReactNode {
  React.useSyncExternalStore(subscribeLang, getLang);
  const paintable = useTerminalImageCapability();
  // 下面的瓦片通常是发起图形探测的一方，但它们
  // 仅在 `paintable` 翻转后挂载。也在此请求它，否则冷
  // 如果终端中的会话记录没有其他图像消费者，就永远不会探测，
  // 表单从不出现。抑制会交出预算但保留
  // 表格已占用的单元格。
  useTerminalImages(paths.length > 0 && !suppressGraphics);
  const shown = paths.slice(0, PRESENT_STRIP_MAX);
  const hidden = paths.length - shown.length;
  // 纯文本终端永远无法绘制任何平铺块，因此该表格——包括
  // 其分隔行及其“N more”计数——是幽灵界面元素。抑制
  // 仍在支持的终端上运行：瓦片占据其单元格，而
  // 模态框打开期间，面板自身高度不得变化。
  if (!paintable) return null;
  return (
    <Box flexDirection="column">
      {spacer && <Box height={1} />}
      <Box flexDirection="row" flexWrap="wrap" gap={1}>
        {shown.map((path) => (
          <PresentedImageThumb
            key={path}
            path={path}
            box={STRIP_BOX}
            onPreview={onPreview}
            suppressGraphics={suppressGraphics}
          />
        ))}
      </Box>
      {hidden > 0 && <Text dimColor>{t('present-strip-more', { count: hidden })}</Text>}
    </Box>
  );
}
