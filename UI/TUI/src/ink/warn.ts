// UI/TUI/src/ink/warn.ts
import { logForDebugging } from '../lib/debug';

/**
 * 当值存在但不是整数时记录警告。
 * @param value - 要检查的值；undefined 静默跳过。
 * @param name - 值的名称，用于警告消息。
 */
export function ifNotInteger(value: number | undefined, name: string): void {
  if (value === undefined) return;
  if (Number.isInteger(value)) return;
  logForDebugging(`${name} should be an integer, got ${value}`, {
    level: 'warn',
  });
}
