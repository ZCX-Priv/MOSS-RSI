// electron/gui/win32-devtools-helper.ts
// Windows 常驻 Win32 辅助进程客户端：预编译 win32-devtools-icon.ps1（-Server 模式），
// 通过 stdin/stdout 逐行命令即时操作 DevTools 原生窗口（图标 / 标题栏深浅），
// 避免每次调用临时启动 PowerShell 导致的数百毫秒延迟与初始默认图标闪烁。

import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';
import { createInterface, type Interface as ReadlineInterface } from 'node:readline';

export interface Win32DevToolsHelperOptions {
  scriptPath: string;
  powershellPath: string;
  spawnTimeoutMs?: number;
}

export interface NativeChromeTargetParams {
  sourceHwnd: string;
  titleHex: string;
  setIcon: boolean;
  dark: 'light' | 'dark' | null;
}

const DEFAULT_SPAWN_TIMEOUT_MS = 6000;
const APPLY_TIMEOUT_MS = 2500;
const DISPOSE_KILL_DELAY_MS = 500;

interface PendingCommand {
  resolve: (line: string) => void;
  reject: (error: Error) => void;
}

interface ReadyWaiter {
  resolve: () => void;
  reject: (error: Error) => void;
}

export class Win32DevToolsHelper {
  private readonly options: Win32DevToolsHelperOptions;
  private readonly spawnTimeoutMs: number;
  private child: ChildProcessWithoutNullStreams | null = null;
  private stdoutReader: ReadlineInterface | null = null;
  private ready = false;
  private disposed = false;
  private queue: Promise<void> = Promise.resolve();
  private pending: PendingCommand | null = null;
  private readyWaiters: ReadyWaiter[] = [];

  constructor(options: Win32DevToolsHelperOptions) {
    this.options = options;
    this.spawnTimeoutMs = options.spawnTimeoutMs ?? DEFAULT_SPAWN_TIMEOUT_MS;
  }

  /** 提前启动常驻进程并完成 C# 编译；失败忽略，后续命令会自动重试或由调用方回退 */
  prewarm(): void {
    if (this.disposed) return;
    void this.ensureProcess().catch(() => {
      // 预热失败不阻塞：后续 apply/watch 会再次尝试启动
    });
  }

  /** 把主窗口图标写入窗口类，让同窗口类的新窗口优先继承 MOSS 图标 */
  setClassIcon(sourceHwnd: string): void {
    if (this.disposed || !/^\d+$/.test(sourceHwnd)) return;
    void this.enqueue('SETCLASS ' + sourceHwnd, APPLY_TIMEOUT_MS).catch(() => {
      // 窗口类图标继承属于优化项：失败不影响后续显式 APPLY/WATCH
    });
  }

  async applyChrome(params: NativeChromeTargetParams): Promise<boolean> {
    if (this.disposed) return false;
    const line = [
      'APPLY',
      String(process.pid),
      params.sourceHwnd,
      params.titleHex,
      params.setIcon ? '1' : '0',
      params.dark === null ? '-1' : params.dark === 'dark' ? '1' : '0',
    ].join(' ');
    try {
      const result = await this.enqueue(line, APPLY_TIMEOUT_MS);
      return result.startsWith('ok');
    } catch {
      return false;
    }
  }

  async watchNewWindow(params: NativeChromeTargetParams & { timeoutMs: number }): Promise<boolean> {
    if (this.disposed) return false;
    const timeoutMs = Math.max(200, Math.min(10000, Math.round(params.timeoutMs)));
    const line = [
      'WATCH',
      String(process.pid),
      params.sourceHwnd,
      params.titleHex,
      params.dark === 'dark' ? '1' : '0',
      String(timeoutMs),
    ].join(' ');
    try {
      const result = await this.enqueue(line, timeoutMs + 1500);
      return result.startsWith('ok');
    } catch {
      return false;
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    const child = this.child;
    this.rejectPending(new Error('helper disposed'));
    this.rejectReadyWaiters(new Error('helper disposed'));
    this.detachProcess();
    if (!child) return;
    try {
      child.stdin.write('QUIT\n');
      child.stdin.end();
    } catch {
      // 忽略
    }
    const killTimer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // 忽略
      }
    }, DISPOSE_KILL_DELAY_MS);
    child.once('exit', () => clearTimeout(killTimer));
  }

  private ensureProcess(): Promise<void> {
    if (this.disposed) return Promise.reject(new Error('helper disposed'));
    if (this.child && this.ready) return Promise.resolve();
    if (!this.child) this.spawnProcess();
    return new Promise<void>((resolve, reject) => {
      let timer: ReturnType<typeof setTimeout> | undefined;
      const waiter: ReadyWaiter = {
        resolve: () => {
          if (timer) clearTimeout(timer);
          resolve();
        },
        reject: (error: Error) => {
          if (timer) clearTimeout(timer);
          reject(error);
        },
      };
      timer = setTimeout(() => {
        // 启动超时：清理子进程并拒绝所有等待者（包括当前 waiter）
        this.failProcess(new Error('helper ready timeout'));
      }, this.spawnTimeoutMs);
      this.readyWaiters.push(waiter);
    });
  }

  private spawnProcess(): void {
    const child = spawn(
      this.options.powershellPath,
      [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-WindowStyle',
        'Hidden',
        '-File',
        this.options.scriptPath,
        '-Server',
      ],
      { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
    );
    this.child = child;
    this.ready = false;
    child.stdin.on('error', () => {
      // 子进程退出时的 EPIPE 由 exit/error 事件统一处理
    });
    child.stderr.on('data', () => {
      // 丢弃辅助进程错误输出，避免污染主进程日志
    });
    const reader = createInterface({ input: child.stdout });
    this.stdoutReader = reader;
    reader.on('line', (line) => this.handleLine(line));
    child.on('error', (error) => this.handleExit(child, error));
    child.on('exit', () => this.handleExit(child));
  }

  private handleLine(rawLine: string): void {
    const line = rawLine.trim();
    if (!line) return;
    if (!this.ready) {
      if (line === 'ready') {
        this.ready = true;
        const waiters = this.readyWaiters.splice(0);
        for (const waiter of waiters) waiter.resolve();
      }
      return;
    }
    const pending = this.pending;
    if (!pending) return;
    this.pending = null;
    pending.resolve(line);
  }

  private handleExit(child: ChildProcessWithoutNullStreams, error?: Error): void {
    if (this.child !== child) return;
    this.detachProcess();
    const reason = error ?? new Error('helper exited');
    this.rejectPending(reason);
    this.rejectReadyWaiters(reason);
  }

  private failProcess(error: Error): void {
    const child = this.child;
    this.detachProcess();
    if (child) {
      try {
        child.kill();
      } catch {
        // 忽略
      }
    }
    this.rejectPending(error);
    this.rejectReadyWaiters(error);
  }

  private detachProcess(): void {
    const reader = this.stdoutReader;
    this.stdoutReader = null;
    if (reader) {
      try {
        reader.close();
      } catch {
        // 忽略
      }
    }
    const child = this.child;
    this.child = null;
    this.ready = false;
    if (child) {
      try {
        child.removeAllListeners();
      } catch {
        // 忽略
      }
    }
  }

  private rejectPending(error: Error): void {
    const pending = this.pending;
    this.pending = null;
    if (pending) pending.reject(error);
  }

  private rejectReadyWaiters(error: Error): void {
    const waiters = this.readyWaiters.splice(0);
    for (const waiter of waiters) waiter.reject(error);
  }

  private enqueue(line: string, timeoutMs: number): Promise<string> {
    const task = async (): Promise<string> => {
      await this.ensureProcess();
      return await this.sendLine(line, timeoutMs);
    };
    const result = this.queue.then(task, task);
    this.queue = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  private sendLine(line: string, timeoutMs: number): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const child = this.child;
      if (!child || !this.ready) {
        reject(new Error('helper not ready'));
        return;
      }
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const entry: PendingCommand = {
        resolve: (result: string) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (this.pending === entry) this.pending = null;
          resolve(result);
        },
        reject: (error: Error) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          if (this.pending === entry) this.pending = null;
          reject(error);
        },
      };
      timer = setTimeout(() => {
        const error = new Error('helper command timeout');
        entry.reject(error);
        this.failProcess(error);
      }, timeoutMs);
      this.pending = entry;
      try {
        child.stdin.write(line + '\n');
      } catch (error) {
        entry.reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  }
}
