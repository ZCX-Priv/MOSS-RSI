// src/modules/tools/read/parse-worker.ts
// Read 重文档解析 Worker：仅处理 PDF / Office / EPUB 大文件（CPU 密集解析移出主线程）。
// 协议：{ id, payload: ParseRequest } → { id, ok: true, result } | { id, ok: false, error }
import { parentPort } from 'node:worker_threads';

import type { ToolResult } from '../types';
import { readEbook } from './handlers/ebook';
import { readOffice } from './handlers/office';
import { readPdf } from './handlers/pdf';
import type { ArtifactDir } from './shared/analysis-dir';

interface ParseRequest {
  kind: 'pdf' | 'office' | 'ebook';
  path: string;
  pages?: string;
  artifact?: ArtifactDir;
  buffer: Uint8Array;
}

interface WorkerMessage {
  id?: unknown;
  payload?: unknown;
}

async function handle(req: ParseRequest): Promise<ToolResult> {
  // structured clone 得到 Uint8Array；转回 Buffer 视图供各 handler 复用（零复制视图）
  const buf = Buffer.from(req.buffer.buffer, req.buffer.byteOffset, req.buffer.byteLength);
  if (req.kind === 'pdf') return readPdf(req.path, req.pages, buf);
  if (req.kind === 'office') return readOffice(req.path, req.artifact, buf);
  return readEbook(req.path, buf);
}

parentPort?.on('message', (msg: WorkerMessage) => {
  const id = msg?.id;
  void (async () => {
    try {
      const req = msg.payload as ParseRequest;
      const result = await handle(req);
      parentPort?.postMessage({ id, ok: true, result });
    } catch (err) {
      parentPort?.postMessage({
        id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();
});
