// electron/gui/backend.ts
// Bun 内核的发现、启动、健康等待、崩溃重启与停止。
// 不修改后端源码；复用 moss.pid + /api/health 作为唯一发现依据。

import { type ChildProcess, spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import {
  createWriteStream,
  existsSync,
  mkdirSync,
  readFileSync,
  unlinkSync,
  type WriteStream,
} from 'node:fs';
import { dirname, join } from 'node:path';

import type { GuiPaths } from './paths';

interface PidFileInfo {
  pid?: unknown;
  port?: unknown;
  startedAt?: unknown;
}

interface BackendStatus {
  owned: boolean;
  ready: boolean;
  port: number;
  pid: number | null;
}

const HEALTH_TIMEOUT_MS = 300;
const ATTACH_HEALTH_TIMEOUT_MS = 150;
const READY_TIMEOUT_MS = 30_000;
const MAX_RESTARTS = 3;
const RESTART_DELAY_MS = 1000;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 等待子进程真正退出（带超时兜底），避免 quitting 复位早于 exit 事件导致自动重启竞态。 */
function waitForChildExit(child: ChildProcess, timeoutMs: number): Promise<void> {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    child.once('exit', finish);
  });
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function readPidInfo(pidFile: string): PidFileInfo | null {
  try {
    if (!existsSync(pidFile)) return null;
    const parsed: unknown = JSON.parse(readFileSync(pidFile, 'utf8'));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function readPort(info: PidFileInfo | null): number {
  if (!info) return 0;
  const port = info.port;
  return typeof port === 'number' && Number.isInteger(port) && port > 0 && port <= 65535 ? port : 0;
}

function isProcessAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return isRecord(err) && err.code === 'EPERM';
  }
}

export class BackendManager extends EventEmitter {
  private readonly paths: GuiPaths;
  private readonly fallbackPort: () => number;
  private child: ChildProcess | null = null;
  private logStream: WriteStream | null = null;
  private owned = false;
  private ready = false;
  private port = 0;
  private quitting = false;
  /** 面板手动停止标记：即使 exit 事件晚于 quitting 复位到达，也禁止自动重启。 */
  private manualStopped = false;
  private starting: Promise<boolean> | null = null;
  private restartTimer: NodeJS.Timeout | null = null;
  private restartCount = 0;
  private readyAt = 0;

  constructor(paths: GuiPaths, fallbackPort: () => number) {
    super();
    this.paths = paths;
    this.fallbackPort = fallbackPort;
  }

  getPort(): number {
    return this.port || this.fallbackPort();
  }

  getOrigin(): string {
    return `http://127.0.0.1:${this.getPort()}`;
  }

  isReady(): boolean {
    return this.ready;
  }

  isOwned(): boolean {
    return this.owned;
  }

  getStatus(): BackendStatus {
    return {
      owned: this.owned,
      ready: this.ready,
      port: this.getPort(),
      pid: this.child?.pid ?? null,
    };
  }

  async start(): Promise<boolean> {
    if (this.starting) return this.starting;
    this.starting = this.doStart();
    try {
      return await this.starting;
    } finally {
      this.starting = null;
    }
  }

  private async doStart(): Promise<boolean> {
    if (this.quitting) return false;
    this.manualStopped = false;
    // 主动 start() 接管重启：取消 onChildExit 排期的自动重启，避免并发拉起/所有权错乱
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    if (await this.tryAttach()) {
      this.ready = true;
      this.owned = false;
      this.readyAt = Date.now();
      this.emit('ready', { port: this.port, owned: false });
      return true;
    }

    return this.spawnBackend();
  }

  private async tryAttach(): Promise<boolean> {
    const info = readPidInfo(this.paths.pidFile);
    const pid = info && typeof info.pid === 'number' ? info.pid : 0;
    if (pid > 0 && !isProcessAlive(pid)) return false;

    const pidPort = readPort(info);
    if (pidPort <= 0) {
      // 无 PID 端口线索：对配置端口做一次快速探活（连接拒绝会立即返回）。
      const candidate = this.fallbackPort();
      if (candidate > 0 && (await this.health(candidate, ATTACH_HEALTH_TIMEOUT_MS))) {
        this.port = candidate;
        this.owned = false;
        return true;
      }
      return false;
    }

    // 有 PID 线索时给已在启动中的后端最多 300ms 的握手窗口。
    for (let attempt = 0; attempt < 2; attempt++) {
      if (pidPort > 0 && (await this.health(pidPort, ATTACH_HEALTH_TIMEOUT_MS))) {
        this.port = pidPort;
        this.owned = false;
        return true;
      }
      await sleep(150);
    }
    return false;
  }

  private health(port: number, timeoutMs = HEALTH_TIMEOUT_MS): Promise<boolean> {
    return fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
      cache: 'no-store',
    })
      .then(async (resp) => {
        if (!resp.ok) return false;
        // 端口监听早于 agent 等关键模块注册：健康接口 200 但 agentReady=false 时继续等待。
        // 旧后端无 agentReady 字段时按可用处理。
        try {
          const data: unknown = await resp.json();
          if (isRecord(data) && data.agentReady === false) return false;
        } catch {
          // 非 JSON 响应按 HTTP 状态判定
        }
        return true;
      })
      .catch(() => false);
  }

  private spawnBackend(): Promise<boolean> {
    if (!this.paths.bunPath) {
      this.emit('error', new Error('未找到 Bun 运行时（内置 runtime/bun 或系统 bun）'));
      return Promise.resolve(false);
    }
    if (!existsSync(this.paths.mainEntry)) {
      this.emit('error', new Error(`后端入口不存在：${this.paths.mainEntry}`));
      return Promise.resolve(false);
    }

    try {
      mkdirSync(dirname(this.paths.logFile), { recursive: true });
      this.logStream = createWriteStream(this.paths.logFile, { flags: 'a' });
      this.logStream.write(`\n===== MOSS GUI backend spawn ${new Date().toISOString()} =====\n`);
      this.logStream.on('error', () => {
        this.logStream = null;
      });
    } catch {
      this.logStream = null;
    }

    const env: NodeJS.ProcessEnv = {
      ...process.env,
      MOSS_GUI: '1',
      MOSS_BOOT_AT: String(Date.now()),
    };
    delete env.ELECTRON_RUN_AS_NODE;

    let child: ChildProcess;
    try {
      child = spawn(this.paths.bunPath, [this.paths.mainEntry, 'start', '--foreground'], {
        cwd: this.paths.backendRoot,
        windowsHide: true,
        shell: false,
        stdio: ['ignore', 'pipe', 'pipe'],
        env,
      });
    } catch (err) {
      this.emit('error', err instanceof Error ? err : new Error(String(err)));
      return Promise.resolve(false);
    }

    this.child = child;
    this.owned = true;
    this.ready = false;
    this.port = 0;

    child.stdout?.on('data', (chunk: Buffer) => {
      this.logStream?.write(chunk);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      this.logStream?.write(chunk);
    });
    child.once('error', (err) => {
      this.emit('error', err);
    });
    child.once('exit', (code, signal) => {
      this.onChildExit(code, signal);
    });

    return this.waitForReady(READY_TIMEOUT_MS).then((ok) => {
      if (ok) {
        this.emit('ready', { port: this.port, owned: true });
      } else if (!this.quitting) {
        this.emit('unavailable', { port: this.getPort() });
      }
      return ok;
    });
  }

  private async waitForReady(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    const childPid = this.child?.pid;
    while (Date.now() < deadline && !this.quitting) {
      const info = readPidInfo(this.paths.pidFile);
      const pidMatches =
        childPid !== undefined &&
        info !== null &&
        typeof info.pid === 'number' &&
        info.pid === childPid;
      const candidate = readPort(info) || this.fallbackPort();
      // 自建内核：PID 文件是本进程子进程写出的，且写入发生在 server 监听之后。
      // 直接采信端口，避免主进程繁忙时 HTTP 探活被延迟数秒。
      if (pidMatches && candidate > 0) {
        this.port = candidate;
        this.ready = true;
        this.readyAt = Date.now();
        return true;
      }
      // 兜底：PID 文件暂时不可读但端口已经可服务（例如旧版内核）。
      if (candidate > 0 && (await this.health(candidate))) {
        this.port = candidate;
        this.ready = true;
        this.readyAt = Date.now();
        return true;
      }
      if (!this.child && !this.owned) return false;
      await sleep(50);
    }
    return false;
  }

  private onChildExit(code: number | null, signal: NodeJS.Signals | null): void {
    const wasReadyLongEnough = this.readyAt > 0 && Date.now() - this.readyAt > 60_000;
    this.child = null;
    this.ready = false;
    this.port = 0;
    this.emit('down', { code, signal });

    if (this.quitting || this.manualStopped) return;
    if (wasReadyLongEnough) this.restartCount = 0;
    if (this.restartCount >= MAX_RESTARTS) {
      this.emit('fatal', { code, signal, restarts: this.restartCount });
      return;
    }

    this.restartCount += 1;
    if (this.restartTimer) clearTimeout(this.restartTimer);
    this.restartTimer = setTimeout(() => {
      this.restartTimer = null;
      void this.start();
    }, RESTART_DELAY_MS);
  }

  /**
   * 等待内核就绪（供 GUI 直连 HTTP 页面与 ServerUI 加载使用）。
   * 已就绪立即返回；未启动时主动触发 start()。
   */
  async whenReady(timeoutMs: number): Promise<boolean> {
    if (this.ready) return true;
    if (!this.starting) void this.start();

    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (this.ready) return true;
      await sleep(50);
    }
    return this.ready;
  }

  /**
   * 等待内核 HTTP 真正可响应（/api/health 返回 200）：
   * PID 文件写出时 deferred 模块可能正占用事件循环，TUI 过早连接会健康检查超时/握手失败。
   */
  async whenResponsive(timeoutMs: number): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await this.health(this.getPort(), 500)) return true;
      await sleep(100);
    }
    return false;
  }

  /** 手动重启「本进程拉起」的内核；复用外部内核时返回 false，由调用方提示用户。 */
  async restart(): Promise<boolean> {
    if (!this.owned) return false;
    this.quitting = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const child = this.child;
    const exited = child ? waitForChildExit(child, 2000) : Promise.resolve();
    await this.killOwnedChild();
    await exited;
    this.child = null;
    this.cleanupStalePidFile(child?.pid);
    this.quitting = false;
    this.owned = false;
    this.ready = false;
    this.port = 0;
    this.restartCount = 0;
    return this.start();
  }

  /**
   * ServerUI 面板的「停止服务」：停止后端但保持面板可再次启动。
   * - 自有子进程：kill 后等待 exit 事件再复位 quitting，避免 onChildExit 自动拉起；
   * - 外部附着进程：调用后端 CLI stop（复用 PID 身份校验），等待健康检查失败。
   */
  async stopService(): Promise<{ ok: boolean; error?: string }> {
    if (!this.ready && !this.child) {
      this.owned = false;
      this.port = 0;
      return { ok: true };
    }

    this.quitting = true;
    this.manualStopped = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }

    try {
      if (this.owned && this.child) {
        const child = this.child;
        const exited = waitForChildExit(child, 2000);
        await this.killOwnedChild();
        await exited;
        // onChildExit 在 quitting=true 期间已清理状态并触发 down；这里做兜底复位
        this.child = null;
        this.cleanupStalePidFile(child.pid);
        this.ready = false;
        this.port = 0;
        this.owned = false;
        this.restartCount = 0;
        this.logStream?.end();
        this.logStream = null;
        return { ok: true };
      }

      const stopped = await this.stopExternalProcess();
      this.cleanupStalePidFile();
      if (!stopped) {
        return { ok: false, error: '无法停止外部后端进程' };
      }
      this.ready = false;
      this.port = 0;
      this.owned = false;
      this.restartCount = 0;
      this.emit('down', { code: 0, signal: null, manual: true });
      return { ok: true };
    } finally {
      this.quitting = false;
    }
  }

  /** 面板「重启服务」：自有子进程复用 restart；外部附着则 stopService + start。 */
  async restartService(): Promise<boolean> {
    if (this.owned) return this.restart();
    const stopped = await this.stopService();
    if (!stopped.ok) return false;
    return this.start();
  }

  /** 停止外部附着的后端：调用后端 CLI stop，避免在 Electron 中重复实现进程身份校验。 */
  private async stopExternalProcess(): Promise<boolean> {
    const port = this.port || this.fallbackPort();
    const bun = this.paths.bunPath;
    if (!bun) return false;
    const entry = existsSync(this.paths.mainEntry)
      ? this.paths.mainEntry
      : join(this.paths.backendRoot, 'src', 'main.ts');
    if (!existsSync(entry)) return false;

    const code = await new Promise<number | null>((resolve) => {
      let child: ChildProcess;
      try {
        child = spawn(bun, [entry, 'stop'], {
          cwd: this.paths.backendRoot,
          windowsHide: true,
          shell: false,
          stdio: 'ignore',
          env: { ...process.env, MOSS_DATA_DIR: this.paths.dataDir },
        });
      } catch {
        resolve(null);
        return;
      }
      const timer = setTimeout(() => {
        try {
          child.kill();
        } catch {
          // 忽略
        }
        resolve(null);
      }, 8000);
      child.once('error', () => {
        clearTimeout(timer);
        resolve(null);
      });
      child.once('exit', (exitCode) => {
        clearTimeout(timer);
        resolve(exitCode);
      });
    });
    if (code !== 0) return false;

    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (!(await this.health(port, 300))) return true;
      await sleep(150);
    }
    return false;
  }

  async stop(): Promise<void> {
    this.quitting = true;
    this.manualStopped = true;
    if (this.restartTimer) {
      clearTimeout(this.restartTimer);
      this.restartTimer = null;
    }
    const ownedChild = this.child;
    if (ownedChild) {
      const exited = waitForChildExit(ownedChild, 5000);
      await this.killOwnedChild();
      await exited;
      this.child = null;
    } else if (this.ready || this.port > 0 || existsSync(this.paths.pidFile)) {
      // 附着的外部守护后端同样在退出时停止，避免残留 daemon 及其子进程。
      await this.stopExternalProcess();
    }
    this.ready = false;
    this.port = 0;
    this.owned = false;
    this.restartCount = 0;
    this.logStream?.end();
    this.logStream = null;
    this.cleanupStalePidFile(ownedChild?.pid);
  }

  /** 清理残留 moss.pid：仅当 PID 匹配已停止子进程或该 PID 已不存活时删除。 */
  private cleanupStalePidFile(expectedPid?: number): void {
    const info = readPidInfo(this.paths.pidFile);
    if (!info) return;
    const pid = typeof info.pid === 'number' ? info.pid : 0;
    const matchesExpected = expectedPid !== undefined && pid === expectedPid;
    if (!matchesExpected && pid > 0 && isProcessAlive(pid)) return;
    try {
      unlinkSync(this.paths.pidFile);
    } catch {
      // 忽略
    }
  }

  private async killOwnedChild(): Promise<void> {
    const child = this.child;
    const pid = child?.pid;
    if (!pid) return;

    if (process.platform === 'win32') {
      for (let attempt = 0; attempt < 3; attempt++) {
        spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        await sleep(250);
        if (!isProcessAlive(pid)) return;
      }
      return;
    }

    try {
      child.kill('SIGTERM');
    } catch {
      return;
    }
    const deadline = Date.now() + 5000;
    while (Date.now() < deadline) {
      if (!isProcessAlive(pid)) return;
      await sleep(100);
    }
    try {
      child.kill('SIGKILL');
    } catch {
      // 已退出
    }
  }
}
