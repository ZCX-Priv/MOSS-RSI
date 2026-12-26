// UI/TUI/src/ink/sixel-graphics.ts
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';

import { findPackageRoot } from '../lib/package-root';
import { backgroundOpenCode } from './colorize';
import type { DOMElement } from './dom';
import type { Diff } from './frame';
import { cellAt, clearRegion, type Screen } from './screen';
import type {
  SixelEncodeRequest,
  SixelRaster,
  SixelWorkerRequest,
  SixelWorkerResponse,
} from './sixel-codec';
import { stringWidth } from './string-width';
import type { Color } from './styles';
import {
  DEFAULT_TERMINAL_CELL_SIZE,
  normalizeTerminalCellSize,
  SIXEL_CACHE_BYTES,
  SIXEL_CACHE_ENTRIES,
  SIXEL_MAX_ENCODED_BYTES,
  SIXEL_THUMBNAIL_FRAME_BYTES,
  TERMINAL_IMAGE_MAX_BYTES,
  TERMINAL_IMAGE_MAX_EDGE,
  TERMINAL_IMAGE_PREVIEW_MAX_BYTES,
  TERMINAL_IMAGE_PREVIEW_MAX_EDGE,
  type TerminalCellSize,
  type TerminalImagePlacement,
} from './terminal-image';

function resolveSixelWorkerUrl(): URL {
  const sibling = new URL('./sixel-worker.js', import.meta.url);
  if (existsSync(fileURLToPath(sibling))) return sibling;
  const root = findPackageRoot(import.meta.url);
  if (root !== undefined) {
    for (const rel of ['lib/bundle/ink/sixel-worker.js', 'lib/types/ink/sixel-worker.js']) {
      const candidate = join(root, rel);
      if (existsSync(candidate)) return pathToFileURL(candidate);
    }
  }
  return sibling;
}

type Rect = { x: number; y: number; columns: number; rows: number };
type Variant = {
  key: string;
  assetKey: string;
  request: SixelEncodeRequest;
  rect: Rect;
  placement: TerminalImagePlacement;
  ready: boolean;
};
type Displayed = Rect & {
  key: string;
  raster: SixelRaster;
  /** 这些像素所处的表面颜色；矩形被擦除时恢复。 */
  background?: string;
  /** 因其替换待定或被覆盖而保留在屏幕上。 */
  held?: boolean;
  /** 已为此矩形擦除的覆盖矩形集合的键。 */
  covered?: string;
};
type Encoder = (request: SixelEncodeRequest) => Promise<SixelRaster>;

function overlaps(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.columns && a.x + a.columns > b.x && a.y < b.y + b.rows && a.y + a.rows > b.y;
}

/** 两个单元格矩形的交集，不重叠时为 undefined。 */
function intersectRects(a: Rect, b: Rect): Rect | undefined {
  const x = Math.max(a.x, b.x);
  const y = Math.max(a.y, b.y);
  const right = Math.min(a.x + a.columns, b.x + b.columns);
  const bottom = Math.min(a.y + a.rows, b.y + b.rows);
  if (right <= x || bottom <= y) return undefined;
  return { x, y, columns: right - x, rows: bottom - y };
}

/** 视口拥有的像素。编码共享；放置/擦除按 DOM 节点进行。 */
export class SixelGraphicsManager {
  private cell: TerminalCellSize = DEFAULT_TERMINAL_CELL_SIZE;
  private readonly ids = new WeakMap<Uint8Array, number>();
  private nextId = 1;
  private readonly cache = new Map<string, SixelRaster | null>();
  private cachedBytes = 0;
  private readyBytes = 0;
  private active: Variant | undefined;
  private pending: Variant[] = [];
  private readonly frame = new Map<DOMElement, Variant>();
  private desired = new Set<string>();
  private displayed = new Map<DOMElement, Displayed>();
  private nextDisplay = new Map<DOMElement, Displayed>();
  /** 本帧保留在屏幕上的矩形（等待替换或被覆盖）。 */
  private readonly held = new Map<DOMElement, Displayed>();
  private readonly repaint = new Set<DOMElement>();
  private worker: Worker | undefined;
  private workerKeys = new Set<string>();
  private workerReject: ((reason: Error) => void) | undefined;
  private disposed = false;
  private dirty = false;
  private columns = 0;
  private rows = 0;
  private displayModeSet = false;
  private readonly cursorOffsets = new WeakMap<SixelRaster, number>();
  /** WT 会将光标留在最后一个 sixel 带所在行及起始列。 */
  cursorAfterPaint: { row: number; col: number } | undefined;

  constructor(
    private readonly onReady: () => void,
    private readonly encoder?: Encoder,
  ) {}

  get hasImage(): boolean {
    return this.displayed.size > 0 || this.nextDisplay.size > 0;
  }

  setDisplayMode(enabled: boolean): void {
    this.displayModeSet = enabled;
    this.invalidateAll();
  }

  setCellSize(cell: TerminalCellSize): boolean {
    const next = normalizeTerminalCellSize(cell);
    if (next.width === this.cell.width && next.height === this.cell.height) return false;
    this.cell = next;
    this.invalidateAll();
    return true;
  }

  beginFrame(columns: number, rows: number): void {
    this.columns = columns;
    this.rows = rows;
    this.frame.clear();
    this.readyBytes = 0;
  }

  readonly prepare = (placement: TerminalImagePlacement): boolean => {
    if (
      this.disposed ||
      (placement.presentation !== 'preview' && placement.presentation !== 'transcript')
    )
      return false;
    const variant = this.variant(placement);
    if (!variant) return false;
    const raster = this.cache.get(variant.key);
    const budget =
      placement.presentation === 'preview' ? SIXEL_MAX_ENCODED_BYTES : SIXEL_THUMBNAIL_FRAME_BYTES;
    variant.ready = !!raster && this.readyBytes + raster.data.length <= budget;
    if (variant.ready) {
      this.readyBytes += raster!.data.length;
      this.cache.delete(variant.key);
      this.cache.set(variant.key, raster!);
    }
    this.frame.set(placement.node, variant);
    return variant.ready;
  };

  private variant(placement: TerminalImagePlacement): Variant | undefined {
    let id = this.ids.get(placement.source.data);
    if (id === undefined) {
      id = this.nextId++;
      this.ids.set(placement.source.data, id);
    }
    const pixelWidth = placement.columns * this.cell.width;
    const pixelHeight = placement.rows * this.cell.height;
    const maxEdge =
      placement.presentation === 'preview'
        ? TERMINAL_IMAGE_PREVIEW_MAX_EDGE
        : TERMINAL_IMAGE_MAX_EDGE;
    const maxPixels =
      (placement.presentation === 'preview'
        ? TERMINAL_IMAGE_PREVIEW_MAX_BYTES
        : TERMINAL_IMAGE_MAX_BYTES) / 4;
    // 适配像素而非单元格盒子：编码后的信箱留白会变成不透明
    // 当终端背景本身透明时出现黑条。
    const scale = Math.min(
      pixelWidth / placement.source.width,
      pixelHeight / placement.source.height,
      maxEdge / Math.max(placement.source.width, placement.source.height),
      Math.sqrt(maxPixels / (placement.source.width * placement.source.height)),
    );
    let width = Math.max(1, Math.round(placement.source.width * scale));
    let height = Math.max(1, Math.round(placement.source.height * scale));
    if (width * height > maxPixels) {
      if (width >= height) width = Math.floor(maxPixels / height);
      else height = Math.floor(maxPixels / width);
    }
    const canvasColumns = Math.ceil(width / this.cell.width);
    const canvasRows = Math.ceil(height / this.cell.height);
    const originX = placement.x + Math.floor((placement.columns - canvasColumns) / 2);
    const originY = placement.y + Math.floor((placement.rows - canvasRows) / 2);
    const clip = placement.clip ?? placement;
    const x = Math.max(0, originX, clip.x);
    const y = Math.max(0, originY, clip.y);
    const right = Math.min(this.columns, originX + canvasColumns, clip.x + clip.columns);
    const bottom = Math.min(this.rows - 1, originY + canvasRows, clip.y + clip.rows);
    if (right <= x || bottom <= y) return undefined;
    const left = (x - originX) * this.cell.width;
    const top = (y - originY) * this.cell.height;
    const cropWidth = Math.min((right - x) * this.cell.width, width - left);
    const cropHeight = Math.min(
      (bottom - y) * this.cell.height,
      height - top,
      Math.floor(((this.rows - y) * this.cell.height) / 6) * 6,
    );
    if (cropWidth <= 0 || cropHeight <= 0) return undefined;
    // undefined 保持栅格透明（仅绘制墨迹像素）；
    // 颜色压平到其上，用于位于已绘制表面上的图像。
    const background = placement.background;
    const assetKey = `${id}:${placement.source.width}:${placement.source.height}:${width}:${height}:${placement.transparent === true ? 'transparent' : (background ?? 'default')}${placement.lineArt === true ? ':lineart' : ''}`;
    const key = `${assetKey}:${left}:${top}:${cropWidth}:${cropHeight}`;
    return {
      assetKey,
      key,
      placement,
      ready: false,
      rect: {
        x,
        y,
        columns: Math.ceil(cropWidth / this.cell.width),
        rows: Math.ceil(cropHeight / this.cell.height),
      },
      request: {
        source: placement.source,
        width,
        height,
        ...(background === undefined ? {} : { background }),
        ...(placement.transparent === true ? { transparent: true } : {}),
        ...(placement.lineArt === true ? { lineArt: true } : {}),
        presentation: placement.presentation,
        crop: { left, top, width: cropWidth, height: cropHeight },
      },
    };
  }

  /**
   * 在 diff 前协调*所有*旧矩形，仅使用一份基线副本。
   *
   * 仅当本帧替换某矩形（以新键/几何绘制就绪光栅，在同一写入中擦除并绘制）
   * 或完全丢弃它时才擦除该矩形。
   * 替换仍在编码中的矩形，或将被后续绘制覆盖的矩形，会被保留：
   * 擦除它们却不在同一帧绘制替代内容，正是滚动时看到的黑闪
   * 以及叠加层下图像消失的原因。{@link paint} 将保留的矩形折回
   * `displayed`，最终替换其中之一的帧通过 `held` 标记强制重绘。
   *
   * 被叠加层*部分*覆盖的保留矩形仍必须让出被覆盖的单元格：
   * 其像素比单元格写入更持久（仅背景的空格单元格在 diff 中视为未变，
   * 因此帧从不重写它），否则会透过叠加层显现。
   * 这些子矩形使用放置项的表面色擦除。
   */
  reconcile(
    screen: Screen,
    previous: Screen,
    placements?: readonly TerminalImagePlacement[],
  ): { erase: string; baseline: Screen } {
    const actual = placements ? new Map(placements.map((p) => [p.node, p])) : undefined;
    const visible: Variant[] = [];
    this.desired = new Set();
    this.nextDisplay.clear();
    this.held.clear();
    this.repaint.clear();
    // 本帧丢弃其光栅的节点（绘制不再注册一个
    // 图像，或后续绘制覆盖每个可见单元格）：它们的像素必须
    // 被擦除，不同于仅保留在下方的内容。
    const dropped = new Set<DOMElement>();
    for (const [node, variant] of this.frame) {
      const placement = actual?.get(node);
      if (actual && !placement) {
        dropped.add(node);
        continue;
      }
      if (placement?.occludedFully) {
        dropped.add(node);
        continue;
      }
      visible.push(variant);
      this.desired.add(variant.key);
      // 被部分覆盖：绘制会穿透覆盖它的覆盖层，因此
      // 保留屏幕上已有的像素，等待遮盖清除。
      if (placement?.occluded) continue;
      const raster = this.cache.get(variant.key);
      if (
        variant.ready &&
        raster &&
        placement?.graphicsReady !== false &&
        this.isUncovered(variant.rect, screen)
      ) {
        const background = variant.placement.background;
        this.nextDisplay.set(node, {
          ...variant.rect,
          key: variant.key,
          raster,
          ...(background === undefined ? {} : { background }),
        });
      }
    }
    const unique = new Map<string, Variant>();
    for (const variant of visible) {
      if (!this.cache.has(variant.key) && this.active?.key !== variant.key)
        unique.set(variant.key, variant);
    }
    this.pending = [...unique.values()].sort(
      (a, b) =>
        Number(b.placement.presentation === 'preview') -
        Number(a.placement.presentation === 'preview'),
    );
    this.drain();

    const erased: Displayed[] = [];
    let coverErase = '';
    for (const [node, old] of this.displayed) {
      const next = this.nextDisplay.get(node);
      if (next !== undefined) {
        if (this.dirty || old.key !== next.key || old.x !== next.x || old.y !== next.y)
          erased.push(old);
        continue;
      }
      // 本帧仍被请求，但其替换栅格尚未就绪
      // （滚动会逐行重新裁剪且编码器是异步的）或之后的绘制
      // 覆盖它。在此擦除会留下一个洞，而同一……没有绘制
      // 帧——滚动时的黑闪以及在下……消失的图像
      // 一个提示框。保留屏幕上已有的像素，直到替代品可以
      // 在同一次写入中绘制。
      if (!this.dirty && this.frame.has(node) && !dropped.has(node)) {
        const placement = actual?.get(node);
        const coveredRects = placement?.coveredRects;
        const coveredKey =
          coveredRects === undefined || coveredRects.length === 0
            ? undefined
            : coveredRects
                .map((rect) => `${rect.x},${rect.y},${rect.width},${rect.height}`)
                .join(';');
        if (coveredKey !== undefined && coveredKey !== old.covered) {
          // 覆盖层绘制这些单元格，但仅绘制样式
          // 变化才会写入：未变化的仅背景空格保留
          // 光栅的像素。擦除被覆盖的单元格（用表面颜色，
          // 使它们匹配单元格模型）并保持其余部分不变。
          const visibleRect: Rect = { x: old.x, y: old.y, columns: old.columns, rows: old.rows };
          for (const rect of coveredRects!) {
            const clipped = intersectRects(visibleRect, {
              x: rect.x,
              y: rect.y,
              columns: rect.width,
              rows: rect.height,
            });
            if (clipped !== undefined) coverErase += this.erase(clipped, old.background);
          }
        }
        this.held.set(
          node,
          coveredKey === undefined
            ? { ...old, held: true }
            : { ...old, held: true, covered: coveredKey },
        );
        continue;
      }
      erased.push(old);
    }
    for (const [node, next] of this.nextDisplay) {
      const old = this.displayed.get(node);
      if (
        !old ||
        this.dirty ||
        old.held === true ||
        old.key !== next.key ||
        old.x !== next.x ||
        old.y !== next.y ||
        erased.some((rect) => overlaps(rect, next))
      )
        this.repaint.add(node);
    }
    if (erased.length === 0) {
      return coverErase === ''
        ? { erase: '', baseline: previous }
        : { erase: coverErase + '\x1b[H', baseline: previous };
    }
    const cells = previous.cells.slice();
    const baseline: Screen = {
      ...previous,
      cells,
      cells64: new BigInt64Array(cells.buffer),
      noSelect: previous.noSelect.slice(),
    };
    let erase = '';
    for (const rect of erased) {
      clearRegion(baseline, rect.x, rect.y, rect.columns, rect.rows);
      // 按终端默认值擦除，绝不用 placement 的表面色：
      // clearRegion 刚把这些单元格在模型中重置为默认空白，因此
      // 帧会写回它必须显示的所有内容，其余保持
      // 单独——用表面颜色填充的擦除会保留该颜色
      // 在屏幕上且没有写入可修正它（已关闭的……的白色卡片
      // 浅色主题预览，只有无关文本滚过时才清除）。
      erase += this.erase(rect);
    }
    return { erase: coverErase + erase + '\x1b[H', baseline };
  }

  /** 未变化的图像传输成本为零，包括不相关的文本 tick。 */
  paint(diff: Diff): string {
    this.cursorAfterPaint = undefined;
    let damage: Rect[] | null | undefined;
    let draw = '';
    for (const [node, next] of this.nextDisplay) {
      if (!this.dirty && !this.repaint.has(node)) {
        if (damage === undefined) damage = this.textDamage(diff);
        if (damage !== null && !damage.some((rect) => overlaps(rect, next))) continue;
      }
      draw += `\x1b[${next.y + 1};${next.x + 1}H${next.raster.data}`;
      // WT SixelParser::_updateTextCursor 保留 X 并使用最后一个带
      // (microsoft/terminal src/terminal/adapter/SixelParser.cpp).
      // 从实际编码的控制路径推导最后一个带，而不是 CPR
      // 采样或光栅高度（末尾的 '-' 会再推进一个 sixel 带）。
      let offset = this.cursorOffsets.get(next.raster);
      if (offset === undefined) {
        offset = 0;
        for (const byte of next.raster.data) if (byte === '-') offset += 6;
        this.cursorOffsets.set(next.raster, offset);
      }
      const row = next.y + Math.floor(offset / this.cell.height) + 1;
      this.cursorAfterPaint = row <= this.rows ? { row, col: next.x + 1 } : undefined;
    }
    this.displayed = new Map(this.nextDisplay);
    // 本帧持有的矩形保留在屏幕上：它们既未被擦除也未被
    // 重绘，因此终端仍会显示它们。
    for (const [node, entry] of this.held) this.displayed.set(node, entry);
    this.dirty = false;
    if (draw === '') return '';
    return this.displayModeSet ? `\x1b[?80l${draw}\x1b[?80h` : draw;
  }

  invalidateAll(): void {
    this.dirty = true;
  }

  clear(): string {
    const output = [...this.displayed.values()].map((rect) => this.erase(rect)).join('');
    this.displayed.clear();
    this.nextDisplay.clear();
    this.held.clear();
    this.frame.clear();
    this.desired.clear();
    this.pending = [];
    return output === '' ? '' : output + '\x1b[H';
  }

  dispose(): string {
    const output = this.clear();
    this.disposed = true;
    this.cache.clear();
    this.cachedBytes = 0;
    this.workerReject?.(new Error('Sixel worker disposed'));
    this.workerReject = undefined;
    void this.worker?.terminate();
    this.worker = undefined;
    this.workerKeys.clear();
    return output;
  }

  private erase(rect: Rect, background?: string): string {
    const columns = Math.min(rect.columns, this.columns - rect.x);
    const rows = Math.min(rect.rows, this.rows - rect.y);
    if (columns <= 0 || rows <= 0) return '';
    // Erase-Character 会用单元格当前背景填充，并且是唯一
    // 丢弃帧从不重写的像素的方法。表面颜色用于
    // 一个矩形，该帧之后无法修正——稍后绘制会覆盖的单元格
    // 覆盖同时保留其样式（见 reconcile）；每个调用方
    // 将这些单元格交回 diff，不传递颜色。
    // placement 携带原始颜色字符串；Color 是其渲染器形式。
    const open = background === undefined ? '' : backgroundOpenCode(background as Color);
    let data = `\x1b[0m${open}`;
    for (let y = rect.y; y < rect.y + rows; y++)
      data += `\x1b[${y + 1};${rect.x + 1}H\x1b[${columns}X`;
    if (open !== '') data += '\x1b[0m';
    return data;
  }

  private isUncovered(rect: Rect, screen: Screen): boolean {
    // 栅格下方任何可见字形都会阻挡它；仅有背景的单元格
    // 不。在 Sixel 模式下，图像拥有的单元格携带表面背景（一个
    // 那里需要不透明底层），并与空白……比较
    // 样式会拒绝光栅自身的底层。
    for (let y = rect.y; y < rect.y + rect.rows; y++) {
      for (let x = rect.x; x < rect.x + rect.columns; x++) {
        const cell = cellAt(screen, x, y);
        if (cell && cell.char !== ' ' && cell.char !== '') return false;
      }
    }
    return true;
  }

  private textDamage(diff: Diff): Rect[] | null {
    const regions: Rect[] = [];
    let x = 0;
    let y = 0;
    for (const patch of diff) {
      if (patch.type === 'clear' || patch.type === 'clearTerminal') return null;
      if (patch.type === 'cursorMove') {
        x += patch.x;
        y += patch.y;
      } else if (patch.type === 'cursorTo') x = patch.col;
      else if (patch.type === 'carriageReturn') x = 0;
      else if (patch.type === 'stdout') {
        if (patch.content.includes('\x1b')) return null;
        for (const line of patch.content.split(/(?<=\n)/u)) {
          const width = stringWidth(line.replace(/[\r\n]/gu, ''));
          if (width) regions.push({ x, y, columns: width, rows: 1 });
          x += width;
          if (x > this.columns) return null;
          if (line.includes('\r')) x = 0;
          if (line.endsWith('\n')) {
            y++;
            x = 0;
          }
        }
      }
    }
    return regions;
  }

  private drain(): void {
    if (this.active || this.disposed) return;
    const job = this.pending.shift();
    if (!job) return;
    if (!this.desired.has(job.key) || this.cache.has(job.key)) {
      this.drain();
      return;
    }
    this.active = job;
    void (this.encoder ? this.encoder(job.request) : this.encodeInWorker(job))
      .then(
        (raster) => this.complete(job, raster),
        () => this.complete(job, null),
      )
      .finally(() => {
        this.active = undefined;
        this.drain();
      });
  }

  private complete(job: Variant, raster: SixelRaster | null): void {
    if (this.disposed) return;
    this.cachedBytes -= this.cache.get(job.key)?.data.length ?? 0;
    this.cache.delete(job.key);
    this.cache.set(job.key, raster);
    this.cachedBytes += raster?.data.length ?? 0;
    while (this.cache.size > SIXEL_CACHE_ENTRIES || this.cachedBytes > SIXEL_CACHE_BYTES) {
      const key = this.cache.keys().next().value!;
      this.cachedBytes -= this.cache.get(key)?.data.length ?? 0;
      this.cache.delete(key);
    }
    if (this.desired.has(job.key)) this.onReady();
  }

  private encodeInWorker(job: Variant): Promise<SixelRaster> {
    return new Promise((resolve, reject) => {
      if (!this.worker) {
        this.workerKeys.clear();
        this.worker = new Worker(resolveSixelWorkerUrl(), {
          stdout: true,
          stderr: true,
          resourceLimits: { maxOldGenerationSizeMb: 256 },
        });
        const worker = this.worker;
        const forget = (): void => {
          if (this.worker === worker) {
            this.worker = undefined;
            this.workerKeys.clear();
          }
        };
        worker.on('error', forget);
        worker.once('exit', forget);
        worker.stdout?.resume();
        worker.stderr?.resume();
      }
      const worker = this.worker;
      worker.ref();
      let retried = false;
      const finish = (error?: Error, raster?: SixelRaster): void => {
        clearTimeout(timeout);
        worker.removeListener('message', onMessage);
        worker.removeListener('error', onError);
        worker.removeListener('exit', onExit);
        this.workerReject = undefined;
        if (error) {
          if (this.worker === worker) {
            this.worker = undefined;
            this.workerKeys.clear();
          }
          void worker.terminate();
          reject(error);
        } else {
          worker.unref();
          resolve(raster!);
        }
      };
      const send = (includeSource: boolean): void => {
        const { source, ...request } = job.request;
        const message: SixelWorkerRequest = { assetKey: job.assetKey, request };
        if (includeSource) {
          // 只复制这些像素，绝不分离共享 Buffer 或克隆其池。
          const data = new Uint8Array(source.data);
          worker.postMessage({ ...message, request: { ...request, source: { ...source, data } } }, [
            data.buffer,
          ]);
        } else worker.postMessage(message);
      };
      const onMessage = (message: SixelWorkerResponse): void => {
        if (message.missing && !retried) {
          retried = true;
          try {
            send(true);
          } catch {
            finish(new Error('Sixel worker unavailable'));
          }
          return;
        }
        const r = message.raster;
        const expected = job.request.crop ?? job.request;
        if (
          !r ||
          r.width !== expected.width ||
          r.height !== expected.height ||
          typeof r.data !== 'string' ||
          r.data.length > SIXEL_MAX_ENCODED_BYTES
        ) {
          finish(new Error('Sixel encoding failed'));
        } else {
          this.workerKeys = new Set(message.preparedKeys ?? []);
          finish(undefined, r);
        }
      };
      const onError = (error: Error): void => finish(error);
      const onExit = (): void => finish(new Error('Sixel worker exited'));
      const timeout = setTimeout(() => finish(new Error('Sixel encoding timed out')), 30_000);
      this.workerReject = onError;
      worker.on('message', onMessage);
      worker.once('error', onError);
      worker.once('exit', onExit);
      try {
        send(!this.workerKeys.has(job.assetKey));
      } catch {
        finish(new Error('Sixel worker unavailable'));
      }
    });
  }
}
