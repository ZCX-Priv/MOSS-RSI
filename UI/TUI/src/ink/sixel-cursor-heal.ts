// UI/TUI/src/ink/sixel-cursor-heal.ts
import { cursorPosition, type TerminalQuerier } from './terminal-querier';

const REPLY_TIMEOUT_MS = 500;
const RECOVERY_WINDOW_MS = 10_000;
const COOLDOWN_MS = 60_000;

/** 一个有序的停放前探测，具有有界恢复和生命周期取消。 */
export class SixelCursorHeal {
  private pending: { cancel: () => void } | undefined;
  private recoveredAt: number[] = [];
  private quietUntil = 0;
  private disposed = false;

  constructor(
    private readonly recover: () => void,
    private readonly log: (message: string) => void,
    private readonly now: () => number = Date.now,
  ) {}

  /** 返回紧跟在最后一个 sixel 负载之后、CUP 之前追加的字节。 */
  prepare(querier: TerminalQuerier, expected: { row: number; col: number }): string {
    if (
      this.disposed ||
      this.pending !== undefined ||
      this.now() < this.quietUntil ||
      querier.isSuspended
    )
      return '';
    const query = querier.prepare(cursorPosition(), REPLY_TIMEOUT_MS);
    if (query.request === '') return '';
    this.pending = query;
    void query.response.then((reply) => {
      if (this.pending !== query || this.disposed) return;
      this.pending = undefined;
      if (reply === undefined) {
        // 私有 CPR 没有请求 id。避免将过晚的回复归因于
        // 在超时或 DA1 屏障拒绝后到下一帧。
        this.quietUntil = this.now() + COOLDOWN_MS;
        this.log('sixel cursor probe unanswered; pausing probes for 60s');
        return;
      }
      if (reply.row === expected.row && reply.col === expected.col) return;
      const now = this.now();
      this.recoveredAt = this.recoveredAt.filter((time) => now - time < RECOVERY_WINDOW_MS);
      this.recoveredAt.push(now);
      if (this.recoveredAt.length >= 3) this.quietUntil = now + COOLDOWN_MS;
      this.log(
        `sixel cursor drift expected=${expected.row},${expected.col} actual=${reply.row},${reply.col}; recovery ${this.recoveredAt.length}/3`,
      );
      this.recover();
    });
    return query.request;
  }

  /** 调整大小/交接会使几何失效，并隔离已在传输中的回复。 */
  reset(): void {
    const pending = this.pending;
    this.pending = undefined;
    pending?.cancel();
    this.quietUntil = Math.max(this.quietUntil, this.now() + REPLY_TIMEOUT_MS);
  }

  dispose(): void {
    this.disposed = true;
    this.reset();
    this.recoveredAt = [];
  }
}
