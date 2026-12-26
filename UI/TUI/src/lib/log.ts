// UI/TUI/src/lib/log.ts
let stderrErrorGuardInstalled = false;

/**
 * 防止损坏/已关闭的 stderr 管道发出未处理的 'error' 事件
 * （这会在我们已经在记录错误时表现为 uncaughtException
 * ——经典的 EPIPE → 日志 → EPIPE 循环）。
 */
function ensureStderrErrorGuard(): void {
  if (stderrErrorGuardInstalled) return;
  stderrErrorGuardInstalled = true;
  try {
    process.stderr.on('error', () => {
      // stderr is gone; there is nowhere left to report this.
    });
  } catch {
    // A revoked stream cannot take a listener; writes below are guarded too.
  }
}

/**
 * 渲染器的错误日志记录器。始终写入 stderr，使渲染失败从不静默通过；
 * stderr 已失效时降级为空操作，而不是升级成又一次崩溃。
 * @param error - 要记录的错误；可用时记录其堆栈跟踪。
 */
export function logError(error: unknown): void {
  const text = error instanceof Error ? (error.stack ?? error.message) : String(error);
  ensureStderrErrorGuard();
  try {
    if (process.stderr.destroyed || process.stderr.writableEnded) return;
    process.stderr.write(`[moss-tui] ${text}\n`);
  } catch {
    // Diagnostics must never escalate into a second failure.
  }
}
