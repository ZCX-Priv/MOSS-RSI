// electron/gui/control-server.ts
// 本地控制通道：Windows 命名管道 / POSIX UDS。
// 供 moss CLI 做热聚焦、状态查询与退出，避免热启动再拉起一个 Electron 进程。

import { randomBytes } from 'node:crypto';
import { chmodSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server, type Socket } from 'node:net';
import { join } from 'node:path';

import {
  type ControlRequest,
  type ControlResponse,
  parseControlRequest,
  serializeControlResponse,
} from './control-protocol';

interface ControlHandlers {
  show: () => void;
  showGui: () => void;
  showWebui: () => void;
  hide: () => void;
  status: () => Record<string, unknown>;
  quit: () => void;
}

export type GuiWindowMode = 'gui' | 'webui';

interface ControlServerOptions {
  dataDir: string;
  pipePath: string;
  version: string;
  getBackendPort: () => number;
  getModes?: () => GuiWindowMode[];
}

interface GuiState {
  pid: number;
  pipe: string;
  token: string;
  startedAt: string;
  backendPort: number;
  version: string;
  modes: GuiWindowMode[];
}

const MAX_REQUEST_BYTES = 64 * 1024;

export class ControlServer {
  private readonly options: ControlServerOptions;
  private readonly token = randomBytes(24).toString('hex');
  private readonly startedAt = Date.now();
  private backendPort: number;
  private modes: GuiWindowMode[];
  private server: Server | null = null;
  private handlers: ControlHandlers | null = null;

  constructor(options: ControlServerOptions) {
    this.options = options;
    this.backendPort = options.getBackendPort();
    this.modes = options.getModes?.() ?? [];
  }

  async start(handlers: ControlHandlers): Promise<void> {
    this.handlers = handlers;
    if (process.platform !== 'win32') {
      try {
        rmSync(this.options.pipePath, { force: true });
      } catch {
        // 忽略残留 socket
      }
    }

    const server = createServer((socket) => this.onConnection(socket));
    this.server = server;
    await new Promise<void>((resolve, reject) => {
      const onError = (err: Error): void => {
        server.off('listening', onListening);
        reject(err);
      };
      const onListening = (): void => {
        server.off('error', onError);
        resolve();
      };
      server.once('error', onError);
      server.once('listening', onListening);
      server.listen(this.options.pipePath);
    });

    // listen 成功后仍需保留 error 监听，避免运行期错误变成未捕获异常。
    server.on('error', (err) => {
      console.error('[moss-gui] control server error:', err.message);
    });

    if (process.platform !== 'win32') {
      try {
        chmodSync(this.options.pipePath, 0o600);
      } catch {
        // 权限设置失败不影响连接
      }
    }

    this.writeState();
  }

  updateBackendPort(port: number): void {
    if (!Number.isInteger(port) || port <= 0) return;
    this.backendPort = port;
    this.writeState();
  }

  updateModes(modes: GuiWindowMode[]): void {
    this.modes = [...modes];
    this.writeState();
  }

  stop(): void {
    this.server?.close();
    this.server = null;
    try {
      rmSync(join(this.options.dataDir, 'gui.json'), { force: true });
    } catch {
      // 忽略
    }
    if (process.platform !== 'win32') {
      try {
        rmSync(this.options.pipePath, { force: true });
      } catch {
        // 忽略
      }
    }
  }

  private writeState(): void {
    const state: GuiState = {
      pid: process.pid,
      pipe: this.options.pipePath,
      token: this.token,
      startedAt: new Date(this.startedAt).toISOString(),
      backendPort: this.backendPort,
      version: this.options.version,
      modes: this.modes,
    };
    try {
      mkdirSync(this.options.dataDir, { recursive: true });
      const filePath = join(this.options.dataDir, 'gui.json');
      writeFileSync(filePath, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 });
      if (process.platform !== 'win32') {
        try {
          chmodSync(filePath, 0o600);
        } catch {
          // 忽略
        }
      }
    } catch {
      // 状态文件写入失败时 CLI 只能回退到 PID 检查
    }
  }

  private onConnection(socket: Socket): void {
    socket.setTimeout(3000, () => socket.destroy());
    socket.setEncoding('utf8');

    let buffer = '';
    let handled = false;

    const respond = (response: ControlResponse, close: boolean): void => {
      if (handled) return;
      handled = true;
      try {
        socket.write(serializeControlResponse(response));
      } catch {
        // 连接已断
      }
      if (close) {
        socket.end();
      }
    };

    socket.on('data', (chunk: Buffer | string) => {
      buffer += chunk.toString();
      if (buffer.length > MAX_REQUEST_BYTES) {
        respond({ ok: false, error: 'request too large' }, true);
        return;
      }
      const index = buffer.indexOf('\n');
      if (index < 0) return;
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      const request = parseControlRequest(line);
      if (!request) {
        respond({ ok: false, error: 'invalid request' }, true);
        return;
      }
      if (request.token !== this.token) {
        respond({ ok: false, error: 'invalid token' }, true);
        return;
      }
      this.handle(request, respond);
    });

    socket.on('error', () => {
      socket.destroy();
    });
  }

  private handle(
    request: ControlRequest,
    respond: (response: ControlResponse, close: boolean) => void,
  ): void {
    const handlers = this.handlers;
    if (!handlers) {
      respond({ ok: false, error: 'control server not ready' }, true);
      return;
    }

    switch (request.command) {
      case 'ping':
        respond({ ok: true, data: { pong: true } }, true);
        return;
      case 'show':
        handlers.show();
        respond({ ok: true, data: { shownAt: Date.now() } }, true);
        return;
      case 'show-gui':
        handlers.showGui();
        respond({ ok: true, data: { shownAt: Date.now(), mode: 'gui' } }, true);
        return;
      case 'show-webui':
        handlers.showWebui();
        respond({ ok: true, data: { shownAt: Date.now(), mode: 'webui' } }, true);
        return;
      case 'hide':
        handlers.hide();
        respond({ ok: true, data: { hiddenAt: Date.now() } }, true);
        return;
      case 'status':
        respond({ ok: true, data: handlers.status() }, true);
        return;
      case 'quit':
        respond({ ok: true, data: { quitting: true } }, true);
        setTimeout(() => handlers.quit(), 30);
        return;
      default:
        respond({ ok: false, error: 'unsupported command' }, true);
    }
  }
}
