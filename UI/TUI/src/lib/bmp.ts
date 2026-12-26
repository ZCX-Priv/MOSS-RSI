// UI/TUI/src/lib/bmp.ts
/**
 * 用于剪贴板截图的零依赖 BMP → PNG 转换。WSLg（及某些 X11 所有者）
 * 将 Windows 位图复制暴露为 `image/bmp`，该格式不被附件配置接受，
 * 且 `sharp` 的预构建 libvips 无法解码。只处理截图工具产生的形态：
 * 未压缩的 24/32 位像素（BI_RGB、BI_BITFIELDS、BI_ALPHABITFIELDS），
 * 自底向上或自顶向下。其他任何情况返回 null，调用方保留其“格式不支持”路径。
 */

import { promisify } from 'node:util';
import { constants, crc32, deflate } from 'node:zlib';

const deflateAsync = promisify(deflate);

/** 在分配像素缓冲区之前拒绝荒谬的尺寸。 */
const MAX_PIXELS = 100_000_000;

const BI_RGB = 0;
const BI_BITFIELDS = 3;
const BI_ALPHABITFIELDS = 6;

interface Channel {
  readonly mask: number;
  readonly shift: number;
  readonly max: number;
}

function channel(mask: number): Channel {
  if (mask === 0) return { mask: 0, shift: 0, max: 0 };
  let shift = 0;
  while (((mask >>> shift) & 1) === 0) shift += 1;
  return { mask, shift, max: mask >>> shift };
}

function scale(px: number, c: Channel): number {
  if (c.max === 0) return 0;
  const v = (px & c.mask) >>> c.shift;
  return c.max === 255 ? v : Math.round((v * 255) / c.max);
}

function pngChunk(type: string, data: Buffer): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

async function encodePng(
  width: number,
  height: number,
  channels: 3 | 4,
  pixels: Buffer,
): Promise<Buffer> {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = channels === 4 ? 6 : 2;
  const idat = await deflateAsync(pixels, { level: constants.Z_BEST_SPEED });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/** 位图可携带的 DIB 头大小：OS/2 核心头（12）、
 *  BITMAPINFOHEADER（40）、其三个 V2/V3 扩展（52/56/64）以及 V4/V5
 *  头（108/124）。 */
const DIB_HEADER_SIZES = new Set([12, 40, 52, 56, 64, 108, 124]);

/**
 * 这些字节是否以位图形式开头：`BM` 文件，或无文件头的 DIB——
 * 即 X11 或 Windows 剪贴板所有者交付的形态。仅做结构判断；
 * {@link bmpToPng} 仍会做真正的校验，因此误报最多只多一次被拒绝的转换。
 */
export function looksLikeBitmap(bytes: Uint8Array): boolean {
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d) return true;
  if (bytes.length < 16) return false;
  const headerSize = (bytes[0]! | (bytes[1]! << 8) | (bytes[2]! << 16) | (bytes[3]! << 24)) >>> 0;
  if (!DIB_HEADER_SIZES.has(headerSize)) return false;
  // OS/2 核心头是 12 字节，其 planes/depth 位置比
  // Windows 头文件的做法。所有真实位图中 Planes 都是 1，且 depth 必须
  // 是 BMP 所定义的。
  const windowsHeader = headerSize !== 12;
  const planes = windowsHeader ? bytes[12]! | (bytes[13]! << 8) : bytes[8]! | (bytes[9]! << 8);
  const bpp = windowsHeader ? bytes[14]! | (bytes[15]! << 8) : bytes[10]! | (bytes[11]! << 8);
  return (
    planes === 1 && (bpp === 1 || bpp === 4 || bpp === 8 || bpp === 16 || bpp === 24 || bpp === 32)
  );
}

/**
 * 将 BMP 字节（`BM` 文件或无文件头 DIB）转换为 PNG。
 * @param bmp - 原始剪贴板字节。
 * @returns PNG 字节；位图格式错误或使用不支持的布局
 *   （调色板、RLE、16 位、OS/2 核心头）时返回 null。
 */
export async function bmpToPng(bmp: Buffer): Promise<Buffer | null> {
  const hasFileHeader = bmp.length >= 14 && bmp[0] === 0x42 && bmp[1] === 0x4d;
  const dib = hasFileHeader ? 14 : 0;
  if (bmp.length < dib + 40) return null;
  const headerSize = bmp.readUInt32LE(dib);
  if (headerSize < 40 || bmp.length < dib + headerSize) return null;

  const width = bmp.readInt32LE(dib + 4);
  const rawHeight = bmp.readInt32LE(dib + 8);
  const bpp = bmp.readUInt16LE(dib + 14);
  const compression = bmp.readUInt32LE(dib + 16);
  const height = Math.abs(rawHeight);
  if (width <= 0 || height === 0 || width * height > MAX_PIXELS) return null;
  if (bpp !== 24 && bpp !== 32) return null;
  // 高位色 DIB 仍可能携带颜色表。没有文件头
  // 其长度有歧义；BMP 文件则通过 bfOffBits 定位像素。
  if (!hasFileHeader && bmp.readUInt32LE(dib + 32) !== 0) return null; // biClrUsed
  if (compression !== BI_RGB && compression !== BI_BITFIELDS && compression !== BI_ALPHABITFIELDS)
    return null;
  if (bpp === 24 && compression !== BI_RGB) return null;

  // 通道掩码：BI_RGB 时用默认值，否则使用三个（或四个）DWORD，
  // 跟随 40 字节头，或在 V4/V5 头中位于相同偏移处。
  let redMask = 0x00ff0000;
  let greenMask = 0x0000ff00;
  let blueMask = 0x000000ff;
  let alphaMask = 0;
  let maskBytes = 0;
  if (bpp === 32 && compression !== BI_RGB) {
    const masksEnd = dib + 40 + (compression === BI_ALPHABITFIELDS ? 16 : 12);
    if (bmp.length < masksEnd) return null;
    redMask = bmp.readUInt32LE(dib + 40);
    greenMask = bmp.readUInt32LE(dib + 44);
    blueMask = bmp.readUInt32LE(dib + 48);
    if (headerSize >= 56 || compression === BI_ALPHABITFIELDS)
      alphaMask = bmp.readUInt32LE(dib + 52);
    if (headerSize === 40) maskBytes = compression === BI_ALPHABITFIELDS ? 16 : 12;
  }
  if (bpp === 32 && (redMask === 0 || greenMask === 0 || blueMask === 0)) return null;

  const declaredOffset = hasFileHeader ? bmp.readUInt32LE(10) : 0;
  const minimumOffset = dib + headerSize + maskBytes;
  if (hasFileHeader && declaredOffset < minimumOffset) return null;
  const pixelOffset = hasFileHeader ? declaredOffset : minimumOffset;
  const stride = Math.floor((bpp * width + 31) / 32) * 4;
  if (pixelOffset + stride * height > bmp.length) return null;

  const red = channel(redMask);
  const green = channel(greenMask);
  const blue = channel(blueMask);
  const alpha = channel(alphaMask);
  const bottomUp = rawHeight > 0;

  // 仅当掩码存在且至少一个像素使用它时 Alpha 才生效：
  // 剪贴板 DIB 通常带有无效的 alpha 字节 0，这会使
  // 整个截图透明。
  let useAlpha = false;
  if (bpp === 32 && alpha.max !== 0) {
    scan: for (let y = 0; y < height; y += 1) {
      const row = pixelOffset + y * stride;
      for (let x = 0; x < width; x += 1) {
        if (scale(bmp.readUInt32LE(row + x * 4), alpha) !== 0) {
          useAlpha = true;
          break scan;
        }
      }
    }
  }

  const channels = useAlpha ? 4 : 3;
  const rowBytes = width * channels;
  const out = Buffer.alloc((rowBytes + 1) * height);
  for (let y = 0; y < height; y += 1) {
    const src = pixelOffset + (bottomUp ? height - 1 - y : y) * stride;
    let dst = y * (rowBytes + 1);
    out[dst++] = 0;
    if (bpp === 24) {
      for (let x = 0; x < width; x += 1) {
        const p = src + x * 3;
        out[dst++] = bmp[p + 2];
        out[dst++] = bmp[p + 1];
        out[dst++] = bmp[p];
      }
    } else {
      for (let x = 0; x < width; x += 1) {
        const px = bmp.readUInt32LE(src + x * 4);
        out[dst++] = scale(px, red);
        out[dst++] = scale(px, green);
        out[dst++] = scale(px, blue);
        if (useAlpha) out[dst++] = scale(px, alpha);
      }
    }
  }
  return encodePng(width, height, channels, out);
}
