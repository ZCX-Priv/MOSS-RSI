// UI/TUI/src/ink/kitty-graphics.ts
import { createHash, randomInt } from 'node:crypto';
import { deflateSync } from 'node:zlib';

import type { DOMElement } from './dom';
import {
  DEFAULT_TERMINAL_CELL_SIZE,
  fitTerminalImageSource,
  normalizeTerminalCellSize,
  type TerminalCellSize,
  terminalImagePixelSize,
  type TerminalImagePlacement,
  type TerminalImageSource,
} from './terminal-image';

const APC = '\u001b_G';
const ST = '\u001b\\';
const BASE64_CHUNK_CELLS = 4096;
const ID_MIN = 0x40000000;
const ID_MAX_EXCLUSIVE = 0x7fffffff;
const PLACEMENT_ID_MAX_EXCLUSIVE = 0x40000000;
// 让栅格内容位于终端文本和显式面板背景之后。
const IMAGE_Z_INDEX = -0x80000000;
/**
 * 对当前帧没有任何节点放置的上传图片的保留策略。离开视口只删除放置
 * （`d=i`），因此滚回时只需一个 `a=p` 就能重新放置终端侧数据，
 * 而不必重新适配、重新压缩并重发整个栅格——这正是协议的预期用法，
 * 也是成熟终端 UI 的做法。休眠图片超出任一上限时按最近最少使用
 * 淘汰。字节上限按解码后的 RGBA 计算（即终端保留的数据），
 * 且只占默认终端图片配额的一小部分。配置了更小配额的终端
 * 仍可能驱逐休眠图片，因此放置会报告失败（`q=1`）：ENOENT
 * 回复会将该图片标记为需要重新上传（见 handleResponse）。
 */
const DORMANT_MAX_IMAGES = 128;
const RETAINED_MAX_BYTES = 64 * 1024 * 1024;
/**
 * 重新上传同一图片后这么快就出现 ENOENT，意味着终端
 * 根本无法保留它（例如图片超出其全部配额，
 * 上传被拒绝）：停止重新上传而不是循环。
 */
const REUPLOAD_FAILURE_WINDOW_MS = 5000;

type PreparedKittyRgba = {
  readonly data: Uint8Array;
  readonly width: number;
  readonly height: number;
  readonly compressed: boolean;
};

type ImageState = {
  /** 每次重新上传都会替换，因此对旧 placement 的回复会错过它。 */
  imageId: number;
  readonly payload: PreparedKittyRgba;
  /** 终端为此图像存储的解码 RGBA 字节。 */
  readonly retainedBytes: number;
  /** 光栅适配的单元格几何参数；其他几何参数永不复用它。 */
  readonly cellSize: TerminalCellSize;
  uploaded: boolean;
  /** 最后一次放置此图像的 reconcile 轮次（用于淘汰的 LRU 顺序）。 */
  lastUsed: number;
  /** 上次 ENOENT 触发重新上传的时间（0 = 从未）。 */
  reuploadedAt: number;
  /** 终端在重新上传后立即拒绝了此图片；停止重试。 */
  abandoned: boolean;
};

type PlacementState = {
  readonly placementId: number;
  readonly zIndex: number;
  image: ImageState;
  placed: boolean;
  x: number;
  y: number;
  columns: number;
  rows: number;
  /** 上次放置的序列化源矩形（'' = 整张图片）。 */
  crop: string;
};

/** 要显示的已上传栅格的像素矩形（Kitty `x,y,w,h`）。 */
type KittySourceRect = {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
};

interface KittyGraphicsManagerOptions {
  /** 协议测试使用的确定性种子；生产环境选择随机范围。 */
  readonly firstImageId?: number;
  /** 每个单元格的物理像素；默认为常规的 8×16 单元格。 */
  readonly cellSize?: TerminalCellSize;
  /** 重新上传失败窗口的时钟；协议测试会固定它。 */
  readonly now?: () => number;
  /** 为具有不安全图形解压器的终端禁用 zlib。 */
  readonly compress?: boolean;
}

/**
 * 将渲染器的图像请求与 Kitty 图像/放置状态进行协调。
 *
 * 像素内容拥有一个图像 id，而每个 DOM 节点拥有一个放置 id。
 * 相同的不可变 RGBA 内容只上传一次，并可支撑多个节点；
 * 几何变化只替换该节点的放置，不会闪烁。没有
 * 任何节点放置的图像会在保留预算内保持已上传（休眠）状态，
 * 因此滚回视野的内容会被重新放置，而不是重新发送。
 */
export class KittyGraphicsManager {
  private readonly images = new Map<string, ImageState>();
  private readonly placements = new Map<DOMElement, PlacementState>();
  /**
   * 因重新上传而放弃的 id。触发它的 ENOENT 可能已过时
   * （期间该 id 已被重新发送），因此终端可能仍保存着旧 id 下的
   * 数据；它会在下一帧（或退出时）被删除。
   */
  private readonly retiredImageIds: number[] = [];
  private readonly contentHashes = new WeakMap<Uint8Array, string>();
  private nextImageId: number;
  private nextPlacementId = 1;
  private cellSize: TerminalCellSize;
  private pass = 0;
  private readonly now: () => number;
  private compress: boolean;

  constructor(options: KittyGraphicsManagerOptions = {}) {
    this.nextImageId = normalizeFirstId(
      options.firstImageId ?? randomInt(ID_MIN, ID_MAX_EXCLUSIVE),
    );
    this.cellSize = normalizeTerminalCellSize(options.cellSize ?? DEFAULT_TERMINAL_CELL_SIZE);
    this.now = options.now ?? Date.now;
    this.compress = options.compress ?? true;
  }

  /** 在启用终端图像之前选择上传编码。 */
  setCompression(enabled: boolean): void {
    this.compress = enabled;
  }

  /** 更新未来图像变体使用的物理单元格比例。 */
  setCellSize(cellSize: TerminalCellSize): boolean {
    const normalized = normalizeTerminalCellSize(cellSize);
    if (normalized.width === this.cellSize.width && normalized.height === this.cellSize.height) {
      return false;
    }
    this.cellSize = normalized;
    return true;
  }

  /** 上传画布的解码字节数，在分配前计算。 */
  readonly rasterBytes = (placement: TerminalImagePlacement): number => {
    const [width, height] = terminalImagePixelSize(
      placement.columns,
      placement.rows,
      this.cellSize,
      placement.presentation,
    );
    return width * height * 4;
  };

  reconcile(placements: readonly TerminalImagePlacement[]): string {
    this.pass += 1;
    const desiredNodes = new Set<DOMElement>();
    const desiredImages = new Set<ImageState>();
    const desired: Array<{
      readonly placement: TerminalImagePlacement;
      readonly image: ImageState;
    }> = [];
    const output: string[] = this.retiredImageIds.splice(0).map(deleteKittyImage);

    for (const placement of placements) {
      if (desiredNodes.has(placement.node)) continue;
      desiredNodes.add(placement.node);
      const image = this.imageFor(placement);
      image.lastUsed = this.pass;
      desiredImages.add(image);
      desired.push({ placement, image });
    }

    const obsoletePlacements: Array<{
      readonly image: ImageState;
      readonly placementId: number;
    }> = [];

    for (const { placement, image } of desired) {
      let state = this.placements.get(placement.node);
      if (state === undefined) {
        const placementId = this.allocatePlacementId();
        state = {
          image,
          placementId,
          zIndex: IMAGE_Z_INDEX + placementId - 1,
          placed: false,
          x: -1,
          y: -1,
          columns: 0,
          rows: 0,
          crop: '',
        };
        this.placements.set(placement.node, state);
      }

      if (state.image !== image) {
        obsoletePlacements.push({
          image: state.image,
          placementId: state.placementId,
        });
        state.image = image;
        state.placed = false;
      }

      if (!image.uploaded) {
        output.push(transmitPreparedKittyRgba(image.imageId, image.payload));
        image.uploaded = true;
      }

      const visible = visiblePlacement(placement, image.payload);
      const crop =
        visible.source === undefined
          ? ''
          : `${visible.source.x},${visible.source.y},${visible.source.width},${visible.source.height}`;
      const moved =
        state.x !== visible.x ||
        state.y !== visible.y ||
        state.columns !== visible.columns ||
        state.rows !== visible.rows ||
        state.crop !== crop;
      if (!state.placed || moved) {
        output.push(
          kittyPlacement(
            image.imageId,
            state.placementId,
            visible.x,
            visible.y,
            visible.columns,
            visible.rows,
            state.zIndex,
            visible.source,
          ),
        );
        state.x = visible.x;
        state.y = visible.y;
        state.columns = visible.columns;
        state.rows = visible.rows;
        state.crop = crop;
        state.placed = true;
      }
    }

    for (const [node, state] of this.placements) {
      if (desiredNodes.has(node)) continue;
      obsoletePlacements.push({
        image: state.image,
        placementId: state.placementId,
      });
      this.placements.delete(node);
    }

    // 删除图像数据也会移除其放置位置，因此被淘汰的
    // 图像无需单独的放置删除。
    const evicted = this.evictDormant(desiredImages);
    for (const obsolete of obsoletePlacements) {
      if (evicted.has(obsolete.image)) continue;
      output.push(deleteKittyPlacement(obsolete.image.imageId, obsolete.placementId));
    }
    for (const image of evicted) output.push(deleteKittyImage(image.imageId));

    return output.join('');
  }

  /**
   * 本趟没有节点放置的图片，一旦不可用（按另一单元格
   * 几何尺寸适配）或超出保留预算，就将其遗忘，最旧的优先。
   */
  private evictDormant(desiredImages: ReadonlySet<ImageState>): Set<ImageState> {
    const evicted = new Set<ImageState>();
    const dormant: Array<[string, ImageState]> = [];
    let retainedBytes = 0;
    for (const entry of this.images) {
      const image = entry[1];
      if (desiredImages.has(image)) {
        retainedBytes += image.retainedBytes;
      } else if (
        image.cellSize.width !== this.cellSize.width ||
        image.cellSize.height !== this.cellSize.height
      ) {
        evicted.add(image);
      } else {
        retainedBytes += image.retainedBytes;
        dormant.push(entry);
      }
    }
    dormant.sort((a, b) => a[1].lastUsed - b[1].lastUsed);
    let index = 0;
    while (
      index < dormant.length &&
      (dormant.length - index > DORMANT_MAX_IMAGES || retainedBytes > RETAINED_MAX_BYTES)
    ) {
      const image = dormant[index]![1];
      evicted.add(image);
      retainedBytes -= image.retainedBytes;
      index += 1;
    }
    for (const [key, image] of this.images) {
      if (evicted.has(image)) this.images.delete(key);
    }
    return evicted;
  }

  /**
   * 处理渲染器并未请求的 Kitty graphics 回复。针对我们某张图片的 ENOENT
   * 意味着终端驱逐了其数据（终端自身配额小于我们的保留预算）：
   * 重新上传该图片，并在下一帧重新放置所有显示它的节点。在重新上传后的
   * REUPLOAD_FAILURE_WINDOW_MS 内再次收到 ENOENT 意味着终端
   * 直接拒绝了该图片，因此维持现状（绝不进入上传循环）；新的内容或尺寸
   * 变体属于新图片，会再次尝试。重新上传使用新的 image id：旧 id 的
   * 每次放置仍可能返回 ENOENT，这些迟到的回复不得算作重新上传失败。
   * 返回是否需要重绘。
   */
  handleResponse(imageId: number, status: string): boolean {
    if (!status.startsWith('ENOENT')) return false;
    let image: ImageState | undefined;
    for (const candidate of this.images.values()) {
      if (candidate.imageId === imageId) image = candidate;
    }
    if (image === undefined || !image.uploaded || image.abandoned) return false;
    const now = this.now();
    if (image.reuploadedAt !== 0 && now - image.reuploadedAt < REUPLOAD_FAILURE_WINDOW_MS) {
      image.abandoned = true;
      return false;
    }
    image.reuploadedAt = now;
    this.retiredImageIds.push(image.imageId);
    image.imageId = this.allocateImageId();
    image.uploaded = false;
    for (const state of this.placements.values()) {
      if (state.image === image) state.placed = false;
    }
    return true;
  }

  /**
   * 清除/切换屏幕使终端侧数据失效；下一帧重新发送。
   * 判断废弃图像所依据的终端状态也已消失，因此它获得新的 ENOENT 预算；
   * 一次清除最多仍只换取一次重试。
   */
  invalidateAll(): void {
    for (const image of this.images.values()) {
      image.uploaded = false;
      image.abandoned = false;
      image.reuploadedAt = 0;
    }
    for (const state of this.placements.values()) {
      state.placed = false;
    }
  }

  /** 删除此渲染器拥有的每张图像并遗忘其 id。 */
  deleteAll(): string {
    const output = [
      ...this.retiredImageIds.splice(0),
      ...[...this.images.values()].map((image) => image.imageId),
    ]
      .map(deleteKittyImage)
      .join('');
    this.images.clear();
    this.placements.clear();
    return output;
  }

  private imageFor(placement: TerminalImagePlacement): ImageState {
    const digest = this.contentHash(placement.source.data);
    const key = [
      digest,
      placement.source.width,
      placement.source.height,
      placement.columns,
      placement.rows,
      this.cellSize.width,
      this.cellSize.height,
      placement.presentation,
      this.compress,
    ].join(':');
    const existing = this.images.get(key);
    if (existing !== undefined) return existing;

    const fitted = fitTerminalImageSource(
      placement.source,
      placement.columns,
      placement.rows,
      this.cellSize,
      placement.presentation,
    );
    const image: ImageState = {
      imageId: this.allocateImageId(),
      payload: prepareKittyRgba(fitted, this.compress),
      retainedBytes: fitted.width * fitted.height * 4,
      cellSize: this.cellSize,
      uploaded: false,
      lastUsed: this.pass,
      reuploadedAt: 0,
      abandoned: false,
    };
    this.images.set(key, image);
    return image;
  }

  private contentHash(data: Uint8Array): string {
    const existing = this.contentHashes.get(data);
    if (existing !== undefined) return existing;
    const digest = createHash('sha256').update(data).digest('base64url');
    this.contentHashes.set(data, digest);
    return digest;
  }

  private allocateImageId(): number {
    const id = this.nextImageId;
    this.nextImageId += 1;
    if (this.nextImageId >= ID_MAX_EXCLUSIVE) this.nextImageId = ID_MIN;
    return id;
  }

  private allocatePlacementId(): number {
    const id = this.nextPlacementId;
    this.nextPlacementId += 1;
    if (this.nextPlacementId >= PLACEMENT_ID_MAX_EXCLUSIVE) {
      this.nextPlacementId = 1;
    }
    return id;
  }
}

/**
 * 放置实际占用的单元格，以及（被裁剪时）其背后
 * 上传栅格的部分。栅格具有完整单元格框的
 * 精确物理宽高比（参见 fitTerminalImageSource），因此单元格边缘按比例映射到
 * 像素边缘；起点向下取整，终点向上取整，使
 * 部分覆盖的像素行被显示而不是丢弃。
 */
function visiblePlacement(
  placement: TerminalImagePlacement,
  payload: PreparedKittyRgba,
): { x: number; y: number; columns: number; rows: number; source?: KittySourceRect } {
  const clip = placement.clip;
  if (
    clip === undefined ||
    (clip.x === placement.x &&
      clip.y === placement.y &&
      clip.columns === placement.columns &&
      clip.rows === placement.rows)
  ) {
    return { x: placement.x, y: placement.y, columns: placement.columns, rows: placement.rows };
  }
  const left = clip.x - placement.x;
  const top = clip.y - placement.y;
  const sourceX = Math.floor((payload.width * left) / placement.columns);
  const sourceY = Math.floor((payload.height * top) / placement.rows);
  const sourceRight = Math.min(
    payload.width,
    Math.ceil((payload.width * (left + clip.columns)) / placement.columns),
  );
  const sourceBottom = Math.min(
    payload.height,
    Math.ceil((payload.height * (top + clip.rows)) / placement.rows),
  );
  return {
    x: clip.x,
    y: clip.y,
    columns: clip.columns,
    rows: clip.rows,
    source: {
      x: sourceX,
      y: sourceY,
      width: Math.max(1, sourceRight - sourceX),
      height: Math.max(1, sourceBottom - sourceY),
    },
  };
}

function prepareKittyRgba(source: TerminalImageSource, compress: boolean): PreparedKittyRgba {
  return {
    data: compress ? deflateSync(source.data, { level: 1 }) : source.data,
    width: source.width,
    height: source.height,
    compressed: compress,
  };
}

function transmitPreparedKittyRgba(imageId: number, payload: PreparedKittyRgba): string {
  const encoded = Buffer.from(
    payload.data.buffer,
    payload.data.byteOffset,
    payload.data.byteLength,
  ).toString('base64');
  const chunks: string[] = [];
  for (let offset = 0; offset < encoded.length; offset += BASE64_CHUNK_CELLS) {
    chunks.push(encoded.slice(offset, offset + BASE64_CHUNK_CELLS));
  }
  if (chunks.length === 0) chunks.push('');
  return chunks
    .map((chunk, index) => {
      const more = index + 1 < chunks.length ? 1 : 0;
      const control =
        index === 0
          ? `a=t,t=d,f=32,s=${payload.width},v=${payload.height},i=${imageId}${payload.compressed ? ',o=z' : ''},q=2,m=${more}`
          : `m=${more},q=2`;
      return kittyCommand(control, chunk);
    })
    .join('');
}

function kittyPlacement(
  imageId: number,
  placementId: number,
  x: number,
  y: number,
  columns: number,
  rows: number,
  zIndex = IMAGE_Z_INDEX,
  source?: KittySourceRect,
): string {
  const crop =
    source === undefined ? '' : `,x=${source.x},y=${source.y},w=${source.width},h=${source.height}`;
  return (
    `\u001b[${y + 1};${x + 1}H` +
    kittyCommand(
      `a=p,i=${imageId},p=${placementId},c=${columns},r=${rows}${crop},z=${zIndex},C=1,q=1`,
    )
  );
}

function deleteKittyPlacement(imageId: number, placementId: number): string {
  return kittyCommand(`a=d,d=i,i=${imageId},p=${placementId},q=2`);
}

function deleteKittyImage(imageId: number): string {
  return kittyCommand(`a=d,d=I,i=${imageId},q=2`);
}

function kittyCommand(control: string, payload = ''): string {
  return `${APC}${control};${payload}${ST}`;
}

function normalizeFirstId(value: number): number {
  if (!Number.isSafeInteger(value) || value <= 0 || value >= 0xffffffff) {
    return ID_MIN;
  }
  return value;
}
