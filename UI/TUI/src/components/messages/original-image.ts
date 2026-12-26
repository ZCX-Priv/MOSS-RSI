// UI/TUI/src/components/messages/original-image.ts
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import type { TranscriptImage } from '../../view/transcript-images';
import { IMAGE_ORIGINAL_MAX_BYTES } from './image-inspection';

const exportsByImage = new WeakMap<TranscriptImage, Promise<string>>();
let directory: Promise<string> | undefined;

/** 由签名推导的扩展名：绝不让附件名称选择程序。 */
function originalExtension(data: Uint8Array): string {
  const head = Buffer.from(data.buffer, data.byteOffset, Math.min(data.byteLength, 12));
  if (head.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) return 'png';
  if (head[0] === 255 && head[1] === 216 && head[2] === 255) return 'jpg';
  if (
    head.subarray(0, 6).toString('ascii') === 'GIF87a' ||
    head.subarray(0, 6).toString('ascii') === 'GIF89a'
  )
    return 'gif';
  if (
    head.subarray(0, 4).toString('ascii') === 'RIFF' &&
    head.subarray(8, 12).toString('ascii') === 'WEBP'
  )
    return 'webp';
  throw new Error('Unsupported original image format');
}

/**
 * 解析外部查看器可打开此图像的路径，仅在显式打开动作时
 * 调用。附件字节会复制到操作系统临时存储 —— 在
 * TUI 关闭后查看器仍可读取 —— 使用由签名派生的
 * 名称；基于文件的图像（`pathIsOriginal`）本身就是该文件，
 * 原地打开。
 */
export async function exportOriginalImage(
  image: TranscriptImage,
  signal?: AbortSignal,
): Promise<string> {
  signal?.throwIfAborted();
  // 文件支撑的图片本身就是其原始字节（见 `pathIsOriginal`）：没有
  // 需要导出的东西。将其复制到临时目录中的哈希文件名会打开一个
  // 用户无法识别，而且源文件本来就比 TUI 活得久。
  if (image.pathIsOriginal === true && image.path !== undefined) return image.path;
  let pending = exportsByImage.get(image);
  if (!pending) {
    pending = (async () => {
      const data = await image.read(signal);
      signal?.throwIfAborted();
      if (data.byteLength > IMAGE_ORIGINAL_MAX_BYTES)
        throw new Error('Original image byte budget exceeded');
      const extension = originalExtension(data);
      const digest = createHash('sha256').update(data).digest('hex');
      directory ??= mkdtemp(join(tmpdir(), 'moss-tui-original-'))
        .then(async (path) => {
          await chmod(path, 0o700);
          return path;
        })
        .catch((error) => {
          directory = undefined;
          throw error;
        });
      const path = join(await directory, `${digest}.${extension}`);
      signal?.throwIfAborted();
      try {
        await writeFile(path, data, { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      }
      return path;
    })();
    exportsByImage.set(image, pending);
    void pending.catch(() => {
      if (exportsByImage.get(image) === pending) exportsByImage.delete(image);
    });
  }
  const path = await pending;
  signal?.throwIfAborted();
  return path;
}
