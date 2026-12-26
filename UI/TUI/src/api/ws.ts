// UI/TUI/src/api/ws.ts
// MOSS WebSocket 客户端：心跳、指数退避重连、订阅恢复、消息分发。
import WebSocket from 'ws';

import type { MossWsInbound, MossWsOutbound } from './protocol';

/** 连接状态。 */
type MossWsStatus = 'connecting' | 'open' | 'closed';

/** 客户端选项。 */
interface MossWsOptions {
  readonly url: string;
  readonly onMessage: (message: MossWsInbound) => void;
  readonly onStatus?: (status: MossWsStatus) => void;
  /** 重连后回调（用于重新订阅当前会话）。 */
  readonly onReconnect?: () => void;
}

const HEARTBEAT_INTERVAL_MS = 15_000;
const HEARTBEAT_TIMEOUT_MS = 35_000;
const MAX_RECONNECT_DELAY_MS = 15_000;

/** MOSS WS 客户端。 */
export class MossWsClient {
  private readonly options: MossWsOptions;
  private socket: WebSocket | undefined;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private lastPong = 0;
  private attempts = 0;
  private closedByUser = false;
  private hadOpen = false;

  constructor(options: MossWsOptions) {
    this.options = options;
  }

  /** 建立连接（幂等）。 */
  connect(): void {
    this.closedByUser = false;
    if (
      this.socket !== undefined &&
      (this.socket.readyState === WebSocket.OPEN || this.socket.readyState === WebSocket.CONNECTING)
    ) {
      return;
    }
    this.options.onStatus?.('connecting');
    const socket = new WebSocket(this.options.url);
    this.socket = socket;

    socket.on('open', () => {
      this.attempts = 0;
      this.lastPong = Date.now();
      this.options.onStatus?.('open');
      this.startHeartbeat();
      if (this.hadOpen) this.options.onReconnect?.();
      this.hadOpen = true;
    });

    socket.on('message', (data) => {
      this.lastPong = Date.now();
      const text = typeof data === 'string' ? data : data.toString();
      try {
        const message = JSON.parse(text) as MossWsInbound;
        if (typeof message.type === 'string') this.options.onMessage(message);
      } catch {
        // 非 JSON 帧（理论上不存在）：忽略，不打断连接
      }
    });

    socket.on('error', () => {
      // 由 close 路径统一重连
    });

    socket.on('close', () => {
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
    return this.socket !== undefined && this.socket.readyState === WebSocket.OPEN;
  }

  /**
   * 发送一条消息。
   * @param message - 出站帧。
   * @returns true 已写入连接；false 表示未连接或写入失败（由调用方提示）。
   */
  send(message: MossWsOutbound): boolean {
    const socket = this.socket;
    if (socket === undefined || socket.readyState !== WebSocket.OPEN) return false;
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
