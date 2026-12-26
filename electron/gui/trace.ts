// electron/gui/trace.ts
// 启动性能里程碑：MOSS_GUI_TRACE=1 时写入 ~/.moss/logs/gui-trace.json。
// 只在开启时产生 IO，生产默认零开销。

import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

interface TraceMark {
  name: string;
  at: number;
  fromBootMs: number;
  data?: Record<string, unknown>;
}

interface TraceFile {
  bootAt: number;
  pid: number;
  version: string;
  marks: TraceMark[];
}

export class GuiTrace {
  readonly bootAt: number;
  readonly enabled: boolean;
  private readonly filePath: string;
  private readonly version: string;
  private readonly marks: TraceMark[] = [];

  constructor(logDir: string, version: string, bootAt?: number) {
    const raw = bootAt ?? Number(process.env.MOSS_BOOT_AT);
    this.bootAt = Number.isFinite(raw) && raw > 0 ? raw : Date.now();
    this.enabled = process.env.MOSS_GUI_TRACE === '1';
    this.filePath = `${logDir.replace(/[\\/]+$/, '')}/gui-trace.json`;
    this.version = version;
  }

  mark(name: string, data?: Record<string, unknown>): void {
    if (!this.enabled) return;
    this.marks.push({
      name,
      at: Date.now(),
      fromBootMs: Math.round(Date.now() - this.bootAt),
      ...(data ? { data } : {}),
    });
    this.flush();
  }

  flush(): void {
    if (!this.enabled) return;
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      const payload: TraceFile = {
        bootAt: this.bootAt,
        pid: process.pid,
        version: this.version,
        marks: this.marks,
      };
      writeFileSync(this.filePath, JSON.stringify(payload, null, 2), 'utf8');
    } catch {
      // 性能采样失败不得影响启动
    }
  }

  getPath(): string {
    return this.filePath;
  }
}
