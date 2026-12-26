// UI/TUI/src/lib/debug.ts
import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

import { DATA_DIR } from './paths';

/**
 * 渲染器的调试日志记录器。仅在设置了 `MOSS_TUI_DEBUG` 时写入
 * stderr，因此正常运行保持安静。
 * @param message - 要记录的消息。
 * @param fields - 追加到该行的可选 JSON 序列化字段。
 */
export function logForDebugging(message: string, fields?: Record<string, unknown>): void {
  if (!process.env.MOSS_TUI_DEBUG) return;
  const suffix = fields === undefined ? '' : ` ${JSON.stringify(fields)}`;
  process.stderr.write(`[moss-tui] ${message}${suffix}\n`);
}

/**
 * 鼠标链诊断：当设置 `MOSS_TUI_DEBUG_MOUSE` 时追加到 `~/.moss/tui/mouse-debug.log`。
 * 与 logForDebugging（stderr）不同，文件使全屏 alt 屏幕不被污染，
 * 并在会话结束后留存供事后阅读。每次追加都有 try/catch 保护——诊断绝不能让 UI 崩溃。
 * @param message - 阶段名（例如 'mouse arrive'、'dispatchClick'）。
 * @param fields - 可选 JSON 序列化字段，追加到该行。
 */
export function logMouseDebug(message: string, fields?: Record<string, unknown>): void {
  if (!process.env.MOSS_TUI_DEBUG_MOUSE) return;
  const suffix = fields === undefined ? '' : ` ${JSON.stringify(fields)}`;
  try {
    const line = `${new Date().toISOString()} ${message}${suffix}\n`;
    // 创建时 0600：日志镜像 UI 活动，包括消息内容
    appendFileSync(join(DATA_DIR, 'mouse-debug.log'), line, { mode: 0o600 });
  } catch {
    // ignore — see doc comment
  }
}
