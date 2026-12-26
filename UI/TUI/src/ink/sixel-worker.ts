// UI/TUI/src/ink/sixel-worker.ts
import { parentPort } from 'node:worker_threads';

import type { SixelWorkerRequest } from './sixel-codec';
import { SixelEncoderCache } from './sixel-codec';

const cache = new SixelEncoderCache();
parentPort?.on('message', async (request: SixelWorkerRequest) => {
  try {
    parentPort?.postMessage(await cache.render(request));
  } catch {
    // 不要将图像内容、路径或原生解码器诊断信息发送到 TTY。
    parentPort?.postMessage({ error: true });
  }
});
