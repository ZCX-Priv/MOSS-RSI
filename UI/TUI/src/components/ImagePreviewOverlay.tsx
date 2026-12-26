// UI/TUI/src/components/ImagePreviewOverlay.tsx
import React from 'react';

import { cleanRenderText } from '../channel/sanitize';
import { getLang, subscribeLang, t } from '../i18n';
import type { DOMElement } from '../ink/dom';
import { useApp } from '../ink/hooks/useApp';
import { measureElement } from '../ink/measure-element';
import { stringWidth } from '../ink/string-width';
import { DEFAULT_TERMINAL_CELL_SIZE } from '../ink/terminal-image';
import { truncateToWidth } from '../ink/truncate-to-width';
import { openFile } from '../lib/open-external';
import { truncateMiddle } from '../lib/truncate-middle';
import type { TranscriptImage } from '../view/transcript-images';
import { formatBytes } from '../sessions/format';
import {
  Box,
  Image,
  Text,
  useTerminalImageCellSize,
  useTerminalImages,
  useTerminalSize,
} from '../ui';
import { IMAGE_ZOOM_LEVELS, inspectionCells } from './messages/image-inspection';
import { exportOriginalImage } from './messages/original-image';
import { transcriptImageLabel } from './messages/TranscriptImages';
import { useImageInspection } from './messages/useImageInspection';
import { useTooltip } from './Tooltip';

/** 低于这些视口尺寸时卡片仅显示元数据：图像框会
 *  小到无法阅读，且边框本身都几乎放不下。 */
const MIN_GRAPHICS_COLUMNS = 40;
const MIN_GRAPHICS_ROWS = 12;
/** 卡片是浮动层，不是屏幕：其 IMAGE 最多可占其区域
 *  宽度和高度的这一比例，使对话在其周围保持
 *  可见。当标题需要空间时，卡片本身可以比图像更宽。
 *  图像框之外的卡片框架：标题行 +
 *  底部边框 + 工具栏 + 上下各 1 行内边距 = 5 行；2 列边框 +
 *  2×2 内边距 = 6 列。 */
const PREVIEW_MAX_WIDTH_RATIO = 0.95;
const PREVIEW_MAX_HEIGHT_RATIO = 0.95;
const CARD_CHROME_ROWS = 5;
const CARD_CHROME_COLS = 6;
/** 仅元数据卡片（无图像框）：标题行 + 一行主体 + 底部边框。 */
const CAPTION_ONLY_ROWS = 3;
/** 最窄卡片：为可读标题留出空间。 */
const MIN_CARD_COLUMNS = 40;
/** 缩短到少于此单元格数的文件名读起来像噪声；标题
 *  改为丢弃它（已知时路径行仍会标明文件）。 */
const MIN_TITLE_NAME_COLUMNS = 8;

/**
 * 共享的模态图像预览：在其父级可见部分之上的一层点击捕获器之上，居中一张
 * 卡片，供编辑器的 `[Image #N]` 令牌和转录缩略图使用。Chat 将其挂载在转录
 * 行内部，因此提示词、状态行和粘性头部保持可见且不受影响；只有在全屏草稿
 * 编辑器打开时它才位于根部并覆盖整个屏幕。卡片尺寸由调用方报告的区域
 * （转录视口）决定，并在后续提交中由父级可见单元格盒精化；它在层的第一帧
 * 渲染。
 *
 * 卡片标题居中位于其顶部边框中：`Image #N — PNG · 361×379 · 19.0 KB ·
 * name.png`。卡片至少与标题等宽，因此小图像绝不会挤压文件名；当连区域都
 * 太窄时，先缩短名称中部，最后才从标题中丢弃它。本进程中从文件或剪贴板
 * 暂存的图像在卡片底行显示其源路径，保留头尾、省略中部。控件位于图像下方；
 * Esc 和点击外部关闭（Chat 的按键链和捕获器）。捕获器和卡片是兄弟绝对节点
 * ——卡片为何不是捕获器的子节点见卡片处的注释。该层只绘制主题化单元格——
 * 终端图形留在宿主 `Image` 原语内部，后者保留自己的能力回退。
 */
export function ImagePreviewOverlay({
  image,
  onClose,
  region,
  title,
  navigation,
}: {
  readonly image: TranscriptImage;
  readonly onClose: () => void;
  /**
   * 该层填充区域的单元格框，调用方在首次绘制前即可知道
   * （Chat 传入转录本视口）。卡片在首帧按此尺寸
   * 渲染；若未提供，首帧回退到
   * 终端尺寸。无论哪种情况，父级的可见框都会在
   * 下一次提交时对其进行细化。
   */
  readonly region?: { readonly columns: number; readonly rows: number };
  /** 前置标题文本，例如 composer token `Image #2`。默认为
   *  通用图像标签。 */
  readonly title?: string;
  readonly navigation?: {
    readonly index: number;
    readonly total: number;
    readonly onPrevious: () => void;
    readonly onNext: () => void;
  };
}): React.ReactNode {
  // 卡片必须在该层的第一帧就存在。一个为空的帧
  // 捕获层之后跟着带卡片的帧会把捕获层标记为脏，而
  // 渲染器在重绘前清除脏绝对定位节点的整个矩形
  // 它——透明捕获层覆盖了会话记录行，因此清除
  // 抹掉了下方的对话（在……上表现为空白闪烁
  // 首次打开时，以及每次重新打开时作为空白 transcript）。
  // 每次 commit 都重新测量：transcript 行也会在以下情况改变高度
  // 底部界面元素行（spinner、pill、面板）会来来去去，不只是在
  // 终端尺寸变化。使用相等 box 的 setState 是空操作，因此这会稳定下来。
  const terminal = useTerminalSize();
  const { stdout } = useApp();
  React.useSyncExternalStore(subscribeLang, getLang);
  const catcherRef = React.useRef<DOMElement | null>(null);
  const [bounds, setBounds] = React.useState<{ columns: number; rows: number }>(
    () => region ?? { columns: terminal.columns, rows: terminal.rows },
  );
  React.useLayoutEffect(() => {
    const node = catcherRef.current;
    const parent = node?.parentNode;
    if (!node || !parent) return;
    const { width } = measureElement(node);
    const { height } = measureElement(parent);
    if (width <= 0 || height <= 0) return;
    // 内联布局会延伸到回滚区。将该层锚定到
    // 父级的可见尾部，在……时使用 Ink 额外的恢复光标行
    // 根节点溢出时。测量父级可让我们自身的高度不进入
    // 下一轮的输入。
    let bottom = height;
    let rootHeight = height;
    for (let ancestor: DOMElement | undefined = parent; ancestor; ancestor = ancestor.parentNode) {
      bottom += ancestor.yogaNode?.getComputedTop() ?? 0;
      rootHeight = ancestor.yogaNode?.getComputedHeight() ?? rootHeight;
    }
    const terminalRows = stdout.rows ?? terminal.rows;
    const viewportTop = rootHeight > terminalRows ? rootHeight - terminalRows + 1 : 0;
    const visibleHeight = Math.max(1, Math.min(height, bottom - viewportTop));
    setBounds((previous) =>
      previous.columns === width && previous.rows === visibleHeight
        ? previous
        : { columns: width, rows: visibleHeight },
    );
  });
  const columns = bounds.columns;
  const rows = bounds.rows;
  const graphicsFit = columns >= MIN_GRAPHICS_COLUMNS && rows >= MIN_GRAPHICS_ROWS;
  const graphicsAvailable = useTerminalImages(graphicsFit);
  const cell = useTerminalImageCellSize();
  // 缩放属于附件（`image.id`），而非门面对象：
  // 调用方可能在每次……为同一附件提供全新的门面
  // 渲染，而对该对象做键会在每次提交时重置视图（#885）。
  const imageId = image.id;
  const [view, setView] = React.useState({ imageId, zoom: 0 });
  React.useEffect(() => {
    setView((previous) => (previous.imageId === imageId ? previous : { imageId, zoom: 0 }));
  }, [imageId]);
  const zoom = view.imageId === imageId && cell && graphicsAvailable ? view.zoom : 0;
  const setZoom = (value: number): void => setView({ imageId, zoom: value });
  const maxImageColumns = Math.max(
    1,
    Math.min(columns - 2, Math.floor(columns * PREVIEW_MAX_WIDTH_RATIO)) - CARD_CHROME_COLS,
  );
  const navigationRows = navigation && navigation.total > 1 && rows >= 6 ? 1 : 0;
  const maxImageRows = Math.max(
    1,
    Math.min(rows - 2, Math.floor(rows * PREVIEW_MAX_HEIGHT_RATIO)) -
      CARD_CHROME_ROWS -
      1 -
      navigationRows,
  );
  const [imageWidth, imageHeight] = !graphicsFit
    ? [0, 0]
    : zoom === 0
      ? fitPreviewCells(image, maxImageColumns, maxImageRows, cell ?? DEFAULT_TERMINAL_CELL_SIZE)
      : inspectionCells(maxImageColumns, maxImageRows, cell!);
  const inspection = useImageInspection(
    image,
    graphicsAvailable,
    imageWidth,
    imageHeight,
    cell,
    zoom,
  );

  // 标题：`Image #N — PNG · 361×379 · 19.0 KB · name.png`，适配到
  // 该区域允许的最宽卡片。附件 id 是来自
  // 宿主附件存储，而不是路径，因此不显示；源
  // 当本进程暂存了该图像时，路径会得到自己的一行。
  const label = transcriptImageLabel(image);
  const format =
    image.mediaType === undefined
      ? undefined
      : image.mediaType
          .replace(/^image\//u, '')
          .replace(/\+xml$/u, '')
          .toUpperCase();
  const details = [
    format,
    `${image.width}x${image.height}`,
    formatBytes(image.bytes),
    zoom === 0 ? undefined : `${zoom * 100}%`,
  ].filter((part): part is string => part !== undefined && part !== '');
  const maxCardColumns = Math.max(1, columns);
  // 模型/工具文本以原始 `present` 路径到达此卡片。折叠控制
  // 测量前的字符和换行：名称中的 `\n` 会破坏
  // 上边框拆成两行并让宽度计算失步，而
  // 原始路径留在 `image.path` 中，以便“打开原图”仍指向该文件。
  const shownName = cleanRenderText(image.name ?? '', 240);
  const shownPath = cleanRenderText(image.path ?? '', 1024);
  const fullTitle = fitTitle(
    title ?? t('transcript-image'),
    details,
    shownName,
    Math.max(0, maxCardColumns - CARD_CHROME_COLS),
  );
  const stateLine =
    !graphicsAvailable || inspection.source !== undefined
      ? t('transcript-image-ready', { name: label })
      : inspection.failed
        ? t('transcript-image-unavailable', { name: label })
        : t('transcript-image-loading', { name: label });

  const pathRows = 1 + navigationRows;

  // 卡片手动定位，作为捕获层的绝对定位兄弟节点
  // 而非其子节点。卡片内的任何更新（图像解码完成、尺寸
  // 精化后）会将其祖先标记为脏，而渲染器会清除脏
  // 绝对节点的整个矩形，再重绘它：透明的父节点
  // 跨越转录行会抹掉下方的对话。
  // 捕获器没有子节点，因此图像解码不会使其变脏。
  // 宽度：图像加界面元素，绝不窄于标题所需。
  const cardColumns = Math.max(
    1,
    Math.min(
      maxCardColumns,
      Math.max(
        graphicsFit ? imageWidth + CARD_CHROME_COLS : 0,
        stringWidth(fullTitle) + CARD_CHROME_COLS,
        MIN_CARD_COLUMNS,
      ),
    ),
  );
  const pathLabel = t('image-preview-open-original');
  const pathRow = `${pathLabel}: ${truncateMiddle(
    shownPath || label,
    Math.max(1, cardColumns - CARD_CHROME_COLS - stringWidth(pathLabel) - 2),
  )}`;
  const cardRows = Math.max(
    1,
    Math.min(rows, (graphicsFit ? imageHeight + CARD_CHROME_ROWS : CAPTION_ONLY_ROWS) + pathRows),
  );
  const cardLeft = Math.max(0, Math.floor((columns - cardColumns) / 2));
  const cardBottom = Math.max(0, Math.ceil((rows - cardRows) / 2));
  const titleRow = borderTitleRow(fullTitle, cardColumns);

  // 稳定的点击处理器：每次渲染都产生新函数身份会被计为
  // 视为 prop 变化并使捕获器变脏。
  const onCloseRef = React.useRef(onClose);
  React.useLayoutEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);
  const closeFromCatcher = React.useCallback((event: { stopImmediatePropagation(): void }) => {
    // 点击卡片外部（捕获层任意位置）会关闭。卡片是
    // 绘制顺序中较晚的兄弟节点，因此它自己的点击永远不会到达这里。
    event.stopImmediatePropagation();
    onCloseRef.current();
  }, []);
  const swallow = React.useCallback((event: { stopImmediatePropagation(): void }) => {
    event.stopImmediatePropagation();
  }, []);

  return (
    <>
      <Box
        ref={catcherRef}
        position="absolute"
        bottom={0}
        left={0}
        width="100%"
        height={rows}
        flexShrink={0}
        overflow="hidden"
        backdrop="dim"
        onClick={closeFromCatcher}
      />
      <Box
        position="absolute"
        bottom={cardBottom}
        left={cardLeft}
        width={cardColumns}
        height={cardRows}
        flexDirection="column"
        flexShrink={0}
        overflow="hidden"
        backgroundColor="toolCardBackground"
        opaque
        onClick={swallow}
      >
        {/* Top border drawn by hand so the title can sit centered inside it. */}
        <Text color="text" wrap="truncate">
          {titleRow}
        </Text>
        <Box
          flexDirection="column"
          flexGrow={1}
          borderStyle="round"
          borderColor="inactive"
          borderTop={false}
          paddingX={2}
        >
          <Box
            flexGrow={1}
            alignItems="center"
            justifyContent="center"
            onDragStart={inspection.drag}
            onDragMove={inspection.drag}
            onDragEnd={inspection.drag}
            onWheel={(event) => {
              event.stopImmediatePropagation();
              if (zoom > 0) inspection.pan(event.deltaX, event.deltaY);
            }}
          >
            {graphicsFit ? (
              <Image
                presentation="preview"
                source={inspection.source}
                width={imageWidth}
                height={imageHeight}
                alt={label}
              >
                <Box
                  width={imageWidth}
                  height={imageHeight}
                  alignItems="center"
                  justifyContent="center"
                >
                  <Text dimColor wrap="truncate">
                    [{stateLine}]
                  </Text>
                </Box>
              </Image>
            ) : (
              <Text dimColor wrap="truncate">
                {label}
              </Text>
            )}
          </Box>
          {graphicsFit ? (
            <Box height={1} flexShrink={0}>
              <PreviewControl
                label={t('image-preview-fit')}
                title={t('image-preview-fit')}
                active={zoom === 0}
                onClick={() => setZoom(0)}
              />
              <PreviewControl
                label="100%"
                title={cell ? t('image-preview-actual') : t('image-preview-no-metrics')}
                active={zoom === 1}
                disabled={!cell || !graphicsAvailable}
                onClick={() => setZoom(1)}
              />
              <PreviewControl
                label="-"
                title={t('image-preview-zoom-out')}
                disabled={zoom <= 1}
                onClick={() => setZoom(Math.max(1, zoom / 2))}
              />
              <PreviewControl
                label="+"
                title={t('image-preview-zoom-in')}
                disabled={!cell || !graphicsAvailable || zoom >= IMAGE_ZOOM_LEVELS.at(-1)!}
                onClick={() => setZoom(zoom === 0 ? 1 : zoom * 2)}
              />
              <PreviewControl
                label="<"
                title={t('image-preview-left')}
                disabled={zoom === 0}
                onClick={() => inspection.pan(-1, 0)}
              />
              <PreviewControl
                label="^"
                title={t('image-preview-up')}
                disabled={zoom === 0}
                onClick={() => inspection.pan(0, -1)}
              />
              <PreviewControl
                label="v"
                title={t('image-preview-down')}
                disabled={zoom === 0}
                onClick={() => inspection.pan(0, 1)}
              />
              <PreviewControl
                label=">"
                title={t('image-preview-right')}
                disabled={zoom === 0}
                onClick={() => inspection.pan(1, 0)}
              />
            </Box>
          ) : null}
          {navigationRows && navigation ? (
            <Box height={1} flexShrink={0} justifyContent="center">
              <PreviewControl
                label="<"
                title={t('image-preview-previous')}
                disabled={navigation.index <= 0}
                onClick={navigation.onPrevious}
              />
              <Text>
                {navigation.index + 1}/{navigation.total}
              </Text>
              <PreviewControl
                label=">"
                title={t('image-preview-next')}
                disabled={navigation.index >= navigation.total - 1}
                onClick={navigation.onNext}
              />
            </Box>
          ) : null}
          <OriginalImageLink key={image.id} image={image} label={pathRow} />
        </Box>
      </Box>
    </>
  );
}

/**
 * 将 `lead — a · b · c · name` 适配到 `maxWidth` 个单元格。名字最先让步：
 * 先从中间缩短（保留主干开头与扩展名），当为它剩余不足
 * {@link MIN_TITLE_NAME_COLUMNS} 个单元格时再丢弃。只有在此之后才从
 * 末尾截断其余部分。
 */
function fitTitle(
  lead: string,
  details: readonly string[],
  name: string | undefined,
  maxWidth: number,
): string {
  const base = details.length === 0 ? lead : `${lead} - ${details.join(' | ')}`;
  if (name === undefined || name === '') return truncateEnd(base, maxWidth);
  const prefix = details.length === 0 ? `${lead} - ` : `${base} | `;
  const full = prefix + name;
  if (stringWidth(full) <= maxWidth) return full;
  const room = maxWidth - stringWidth(prefix);
  if (room >= MIN_TITLE_NAME_COLUMNS) return prefix + truncateMiddle(name, room);
  return truncateEnd(base, maxWidth);
}

function truncateEnd(text: string, maxWidth: number): string {
  if (stringWidth(text) <= maxWidth) return text;
  return maxWidth <= 1 ? '' : `${truncateToWidth(text, maxWidth - 3)}...`;
}

/**
 * 按卡片宽度调整的 `╭─── title ───╮`。标题已由 {@link fitTitle}
 * 适配；此处仅防护退化情况，并在两个角
 * 各保留一条短横线，使该行仍读作边框。
 */
function borderTitleRow(title: string, cardColumns: number): string {
  if (cardColumns < 2) return cardColumns === 1 ? '╭' : '';
  const inner = Math.max(0, cardColumns - 2);
  const text = truncateEnd(title, Math.max(0, inner - 4));
  const labelled = text === '' ? '' : ` ${text} `;
  const fill = Math.max(0, inner - stringWidth(labelled));
  const left = Math.floor(fill / 2);
  return `╭${'─'.repeat(left)}${labelled}${'─'.repeat(fill - left)}╮`;
}

/** 使用实测单元格像素的保持宽高比布局，不可用时使用
 *  常规 1:2 单元格。宿主独立适配实际光栅。 */
function fitPreviewCells(
  image: TranscriptImage,
  maxWidth: number,
  maxHeight: number,
  cell: { readonly width: number; readonly height: number },
): readonly [number, number] {
  const ratio = Math.max(0.1, Math.min(10, image.width / image.height));
  let width = Math.max(1, maxWidth);
  const cellRatio = cell.height / cell.width;
  let height = Math.max(1, Math.round(width / (cellRatio * ratio)));
  if (height > maxHeight) {
    height = Math.max(1, maxHeight);
    width = Math.max(1, Math.min(maxWidth, Math.round(cellRatio * height * ratio)));
  }
  return [width, height];
}

function PreviewControl({
  label,
  title,
  disabled = false,
  active = false,
  onClick,
}: {
  label: string;
  title: string;
  disabled?: boolean;
  active?: boolean;
  onClick: () => void;
}): React.ReactNode {
  const tooltip = useTooltip(title);
  return (
    <Box
      width={stringWidth(label) + 2}
      height={1}
      flexShrink={0}
      justifyContent="center"
      {...tooltip}
      onDragStart={stopControlDrag}
      onClick={(event) => {
        event.stopImmediatePropagation();
        if (!disabled) onClick();
      }}
    >
      <Text dimColor={disabled} bold={active} underline={active}>
        {label}
      </Text>
    </Box>
  );
}

// 将未修改的按下捕获为按钮手势。重复的 +/- 点击必须
// 不会变成终端选词；移出按钮会取消其点击。
function stopControlDrag(event: { stopImmediatePropagation(): void }): void {
  event.stopImmediatePropagation();
}

function OriginalImageLink({
  image,
  label,
}: {
  image: TranscriptImage;
  label: string;
}): React.ReactNode {
  const [status, setStatus] = React.useState<'idle' | 'loading' | 'failed'>('idle');
  const pending = React.useRef<AbortController | null>(null);
  React.useEffect(() => {
    setStatus('idle');
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, [image.id]);
  const tooltip = useTooltip(image.path ?? image.name ?? t('image-preview-open-original'));
  return (
    <Box
      height={1}
      flexShrink={0}
      {...tooltip}
      onDragStart={stopControlDrag}
      onClick={(event) => {
        event.stopImmediatePropagation();
        if (pending.current && !pending.current.signal.aborted) return;
        const controller = new AbortController();
        pending.current = controller;
        setStatus('loading');
        void exportOriginalImage(image, controller.signal)
          .then(
            (path) => {
              if (controller.signal.aborted) return;
              openFile(path);
              setStatus('idle');
            },
            () => {
              if (!controller.signal.aborted) setStatus('failed');
            },
          )
          .finally(() => {
            if (pending.current === controller) pending.current = null;
          });
      }}
    >
      <Text underline wrap="truncate">
        {status === 'loading'
          ? t('image-preview-opening')
          : status === 'failed'
            ? t('image-preview-open-failed')
            : label}
      </Text>
    </Box>
  );
}
