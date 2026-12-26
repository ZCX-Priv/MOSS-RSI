// UI/TUI/src/components/messages/presented-image.ts
/**
 * 通过共享图片预览渲染的 `present` 交付物。
 *
 * 预览浮层使用 `TranscriptImage` 接口：一个由附件支撑的门面，
 * 其尺寸在第一帧之前就已知（卡片据此确定图片框大小），
 * 字节按需惰性读取。交付的图片是磁盘上的普通文件，因此本模块围绕它
 * 构建同样的形态——尺寸来自仅读取头部的探测，字节来自文件本身——
 * 浮层、其缩放/平移检查以及失败状态均原样适用。
 *
 * 设计上尽力而为：文件缺失或非常规文件、源不可读或过大、
 * 解码器无法读取的格式，或根本没有解码器时返回 undefined，
 * 调用方保留文件操作菜单。`present` 对交付物
 * 不设硬性大小限制，因此字节预算与预览自身的原图读取预算
 * （IMAGE_ORIGINAL_MAX_BYTES）一致。
 */
import { readFile, stat } from 'node:fs/promises';
import { basename, isAbsolute } from 'node:path';

import { imagePathMediaType } from '../../lib/pasted-image-path';
import type { ToolPresentedFile } from '../../view/runtime';
import type { TranscriptImage } from '../../view/transcript-images';
import { IMAGE_ORIGINAL_MAX_BYTES, probeImageFile } from './image-inspection';

/** 编辑器暂存的栅格类型对应的解码器格式名。 */
const FORMAT_MEDIA_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
};

/**
 * 每个 (path, size, mtime) 对应一个 facade。这样重新打开交付物时会复用
 * 预览的解码层（以 facade 身份为键），而不必再次读取
 * 并解码文件；被重写的文件会因 size/mtime 不匹配而失效。有界是因为
 * 一个会话可能呈现许多图像；每个条目只持有闭包。
 */
const facades = new Map<string, TranscriptImage>();
const FACADE_CACHE_MAX = 8;

function remember(id: string, image: TranscriptImage): TranscriptImage {
  facades.set(id, image);
  for (const key of facades.keys()) {
    if (facades.size <= FACADE_CACHE_MAX) break;
    if (key !== id) facades.delete(key);
  }
  return image;
}

/**
 * 为一张已交付的图片构建预览外观对象，叠加层无法显示它时
 * 返回 undefined。
 * @param path - 绝对路径（调用方负责解析相对卡片目标）。
 */
export async function presentedImageFacade(path: string): Promise<TranscriptImage | undefined> {
  // 卡片只标记编辑器接受的四种栅格扩展名
  // （`imagePathMediaType`）；其他一切归文件操作菜单。
  const declaredType = imagePathMediaType(path);
  if (declaredType === undefined) return undefined;
  let size: number;
  let mtimeMs: number;
  try {
    const info = await stat(path);
    // 空文件无法解码，且预览自身……之上没有任何东西
    // 预算值得首先交给解码器。
    if (!info.isFile() || info.size <= 0 || info.size > IMAGE_ORIGINAL_MAX_BYTES) return undefined;
    size = info.size;
    mtimeMs = info.mtimeMs;
  } catch {
    return undefined;
  }
  const id = `present:${path}#${mtimeMs}:${size}`;
  const cached = facades.get(id);
  if (cached !== undefined) return cached;
  const probed = await probeImageFile(path);
  if (probed === undefined) return undefined;
  // 命名错误的文件（保存为 .png 的 JPEG）仍可预览，且标题
  // 报告字节实际是什么，而非名称所声称的。
  const detectedType = probed.format === undefined ? undefined : FORMAT_MEDIA_TYPES[probed.format];
  const mediaType = detectedType ?? declaredType;
  return remember(id, {
    id,
    width: probed.width,
    height: probed.height,
    name: basename(path),
    mediaType,
    bytes: size,
    path,
    // 上述字节正是此文件本身：预览的“打开原文件”打开的是
    // 原地处理它，而不是在哈希名称下导出临时副本。
    pathIsOriginal: true,
    async read(signal) {
      signal?.throwIfAborted();
      // 读取时重新检查：文件可能已增长或被替换
      // 自点击以来，而 readFile 会把整个文件拉入内存
      // 在任何字节检查运行之前。
      const info = await stat(path);
      if (!info.isFile() || info.size > IMAGE_ORIGINAL_MAX_BYTES) {
        throw new Error('presented image changed or exceeds the preview budget');
      }
      const data = await readFile(path, signal === undefined ? undefined : { signal });
      if (data.byteLength > IMAGE_ORIGINAL_MAX_BYTES) {
        throw new Error('presented image exceeds the preview budget');
      }
      return data;
    },
  });
}

/**
 * 卡片可绘制的所有已交付图像，按交付顺序排列。
 *
 * 单张图像会成为其行下方的内联缩略图；多张图像则成为
 * 行下方的缩略图条。只有绝对路径符合条件——卡片没有
 * 会话 cwd，因此相对目标点击时仍可正确打开（由 Chat
 * 解析），但无法在此绘制。重复路径会合并为
 * 一个图块：即使卡片两次列出同一文件，也只会显示一次。
 */
export function previewableImages(files: readonly ToolPresentedFile[]): readonly string[] {
  const seen = new Set<string>();
  const images: string[] = [];
  for (const file of files) {
    const path = file.target ?? file.path;
    if (imagePathMediaType(path) === undefined || !isAbsolute(path) || seen.has(path)) continue;
    seen.add(path);
    images.push(path);
  }
  return images;
}
