// UI/TUI/src/api/ws.ts
// MOSS WebSocket 客户端：心跳、指数退避重连、订阅恢复、消息分发。
// 运行时适配：Node 使用 ws 包；Bun 使用原生 WebSocket（打包后的 ws 在 Bun 下走 node:http
// 升级会报 "Unexpected server response: 101"，导致 TUI 启动后永远离线）。
import WsWebSocket from 'ws';

import type { MossWsInbound, MossWsOutbound } from './protocol';

/** 连接状态。 */
type MossWsStatus = 'connecting' | 'open' | 'closed';

/** 客户端选项。 */
interface MossWsOptions {
  readonly url: string;
  readonly onMessage: (message: MossWsInbound) => void;
  readonly onStatus?: (status: MossWsStatus) => void;
  /** 每次连接打开（含首次）回调：调用方做幂等订阅与状态刷新（清除启动失败标记等）。 */
  readonly onReconnect?: () => void;
}

/** 最小 WebSocket 适配接口（统一 Node ws 与 Bun 原生 WebSocket）。 */
interface MossSocket {
  readonly readyState: number;
  onOpen(listener: () => void): void;
  onMessage(listener: (text: string) => void): void;
  onError(listener: () => void): void;
  onClose(listener: () => void): void;
  send(data: string): void;
  close(): void;
  terminate(): void;
}

interface NativeWebSocketLike {
  readonly readyState: number;
  binaryType: string;
  onopen: (() => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: (() => void) | null;
  onclose: (() => void) | null;
  send(data: string): void;
  close(): void;
}

type NativeWebSocketCtor = new (url: string) => NativeWebSocketLike;

const SOCKET_CONNECTING = 0;
const SOCKET_OPEN = 1;
const HEARTBEAT_INTERVAL_MS = 15_000;
const HEARTBEAT_TIMEOUT_MS = 35_000;
const MAX_RECONNECT_DELAY_MS = 15_000;

/** Node 运行时：包装 ws 包，提供统一回调接口。 */
class NodeSocketAdapter implements MossSocket {
  private readonly socket: WsWebSocket;

  constructor(url: string) {
    this.socket = new WsWebSocket(url);
  }

  get readyState(): number {
    return this.socket.readyState;
  }

  onOpen(listener: () => void): void {
    this.socket.on('open', listener);
  }

  onMessage(listener: (text: string) => void): void {
    this.socket.on('message', (data) => {
      if (typeof data === 'string') {
        listener(data);
      } else if (Buffer.isBuffer(data)) {
        listener(data.toString('utf8'));
      } else if (Array.isArray(data)) {
        listener(Buffer.concat(data).toString('utf8'));
      } else {
        listener(Buffer.from(data).toString('utf8'));
      }
    });
  }

  onError(listener: () => void): void {
    this.socket.on('error', () => listener());
  }

  onClose(listener: () => void): void {
    this.socket.on('close', () => listener());
  }

  send(data: string): void {
    this.socket.send(data);
  }

  close(): void {
    this.socket.close();
  }

  terminate(): void {
    this.socket.terminate();
  }
}

/** Bun 运行时：原生 WebSocket 适配（browser 风格事件 → 统一回调接口）。 */
class NativeSocketAdapter implements MossSocket {
  private readonly socket: NativeWebSocketLike;
  private readonly openListeners: Array<() => void> = [];
  private readonly messageListeners: Array<(text: string) => void> = [];
  private readonly errorListeners: Array<() => void> = [];
  private readonly closeListeners: Array<() => void> = [];

  constructor(url: string) {
    const ctor = (globalThis as unknown as { WebSocket?: NativeWebSocketCtor }).WebSocket;
    if (typeof ctor !== 'function') throw new Error('WebSocket runtime unavailable');
    this.socket = new ctor(url);
    try {
      this.socket.binaryType = 'arraybuffer';
    } catch {
      // 忽略
    }
    this.socket.onopen = () => {
      for (const listener of [...this.openListeners]) listener();
    };
    this.socket.onmessage = (event) => {
      const data = event.data;
      const text =
        typeof data === 'string'
          ? data
          : data instanceof ArrayBuffer
            ? Buffer.from(data).toString('utf8')
            : String(data);
      for (const listener of [...this.messageListeners]) listener(text);
    };
    this.socket.onerror = () => {
      for (const listener of [...this.errorListeners]) listener();
    };
    this.socket.onclose = () => {
      for (const listener of [...this.closeListeners]) listener();
    };
  }

  get readyState(): number {
    return this.socket.readyState;
  }

  onOpen(listener: () => void): void {
    this.openListeners.push(listener);
  }

  onMessage(listener: (text: string) => void): void {
    this.messageListeners.push(listener);
  }

  onError(listener: () => void): void {
    this.errorListeners.push(listener);
  }

  onClose(listener: () => void): void {
    this.closeListeners.push(listener);
  }

  send(data: string): void {
    this.socket.send(data);
  }

  close(): void {
    try {
      this.socket.close();
    } catch {
      // 已关闭
    }
  }

  terminate(): void {
    this.close();
  }
}

/** 按运行时创建 WebSocket：Bun 使用原生实现，Node 使用 ws 包。 */
function createSocket(url: string): MossSocket {
  const isBun = typeof (process.versions as { bun?: string }).bun === 'string';
  if (isBun && typeof (globalThis as { WebSocket?: unknown }).WebSocket === 'function') {
    return new NativeSocketAdapter(url);
  }
  return new NodeSocketAdapter(url);
}

/** MOSS WS 客户端。 */
export class MossWsClient {
  private readonly options: MossWsOptions;
  private socket: MossSocket | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private lastPong = 0;
  private attempts = 0;
  private closedByUser = false;
  private hadOpen = false;
  /** 等待 open 的临时监听（启动阶段确认实时通道就绪后进入交互界面）。 */
  private readonly openWaiters = new Set<() => void>();

  constructor(options: MossWsOptions) {
    this.options = options;
  }

  /** 建立连接（幂等）。 */
  connect(): void {
    this.closedByUser = false;
    if (
      this.socket !== undefined &&
      (this.socket.readyState === SOCKET_OPEN || this.socket.readyState === SOCKET_CONNECTING)
    ) {
      return;
    }
    this.options.onStatus?.('connecting');
    const socket = createSocket(this.options.url);
    this.socket = socket;

    socket.onOpen(() => {
      this.attempts = 0;
      this.lastPong = Date.now();
      this.options.onStatus?.('open');
      this.startHeartbeat();
      // 首次打开也回调：启动等待超时后迟到的首次连接同样需要订阅会话并清除离线状态
      this.options.onReconnect?.();
      this.hadOpen = true;
      for (const waiter of [...this.openWaiters]) waiter();
    });

    socket.onMessage((text) => {
      this.lastPong = Date.now();
      try {
        const message = JSON.parse(text) as MossWsInbound;
        if (typeof message.type === 'string') this.options.onMessage(message);
      } catch {
        // 非 JSON 帧（理论上不存在）：忽略，不打断连接
      }
    });

    socket.onError(() => {
      // 由 close 路径统一重连
    });

    socket.onClose(() => {
      this.stopHeartbeat();
      this.options.onStatus?.('closed');
      if (this.socket === socket) this.socket = undefined;
      if (!this.closedByUser) this.scheduleReconnect();
    });
  }

  /**
   * 连接是否可发送（OPEN）。
   * @returns true 表示此刻 send 会把帧真正写进 socket。
   */
  isOpen(): boolean {
    return this.socket !== undefined && this.socket.readyState === SOCKET_OPEN;
  }

  /**
   * 等待连接打开（启动阶段确认实时通道可用）。
   * @param timeoutMs - 等待上限（毫秒）。
   * @returns 打开返回 true；超时返回 false。
   */
  waitUntilOpen(timeoutMs = 10_000): Promise<boolean> {
    if (this.isOpen()) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      const finish = (ok: boolean): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.openWaiters.delete(onOpen);
        resolve(ok);
      };
      const onOpen = (): void => finish(true);
      const timer = setTimeout(() => finish(false), timeoutMs);
      this.openWaiters.add(onOpen);
    });
  }

  /**
   * 发送一条消息。
   * @param message - 出站帧。
   * @returns true 已写入连接；false 表示未连接或写入失败（由调用方提示）。
   */
  send(message: MossWsOutbound): boolean {
    const socket = this.socket;
    if (socket === undefined || socket.readyState !== SOCKET_OPEN) return false;
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      // 连接已断开：忽略
      return false;
    }
  }

  /** 主动关闭（不重连）。 */
  close(): void {
    this.closedByUser = true;
    this.stopHeartbeat();
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    try {
      this.socket?.close();
    } catch {
      // 已关闭
    }
    this.socket = undefined;
  }

  private scheduleReconnect(): void {
    if (this.reconnectTimer !== undefined) return;
    const delay = Math.min(MAX_RECONNECT_DELAY_MS, 500 * 2 ** this.attempts);
    this.attempts++;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.connect();
    }, delay);
  }

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.heartbeat = setInterval(() => {
      if (Date.now() - this.lastPong > HEARTBEAT_TIMEOUT_MS) {
        try {
          this.socket?.terminate();
        } catch {
          // 已断开
        }
        return;
      }
      this.send({ type: 'ping' });
    }, HEARTBEAT_INTERVAL_MS);
    this.heartbeat.unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeat !== undefined) {
      clearInterval(this.heartbeat);
      this.heartbeat = undefined;
    }
  }
}
