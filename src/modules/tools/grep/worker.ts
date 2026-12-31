// src/modules/tools/grep/worker.ts
// Grep 大扫描 Worker：按批接收文件列表与扫描选项，复用主线程同一 scanFileForGrep 实现。
// 协议：{ id, payload: { files, opts } } → { id, ok: true, result: FileScanResult[] } | { id, ok: false, error }
import { parentPort } from 'node:worker_threads';

import { type FileScanOptions, type FileScanResult, scanFileForGrep } from './index';

interface GrepWorkerRequest {
  files: Array<{ rel: string; abs: string }>;
  opts: FileScanOptions;
}

interface WorkerMessage {
  id?: unknown;
  payload?: unknown;
}

parentPort?.on('message', (msg: WorkerMessage) => {
  const id = msg?.id;
  void (async () => {
    try {
      const req = msg.payload as GrepWorkerRequest;
      const results: FileScanResult[] = [];
      for (const file of req.files) {
        results.push(await scanFileForGrep(file.rel, file.abs, req.opts));
      }
      parentPort?.postMessage({ id, ok: true, result: results });
    } catch (err) {
      parentPort?.postMessage({
        id,
        ok: false,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  })();
});
