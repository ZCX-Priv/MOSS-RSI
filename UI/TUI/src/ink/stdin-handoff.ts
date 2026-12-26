// UI/TUI/src/ink/stdin-handoff.ts
/**
 * 将输入永久移交给替换进程，而不关闭 TTY。
 * 关闭 TTY 会把本进程保存的 termios 恢复到子进程的原始
 * 模式之上。仅靠 pause()/unref() 会让可读模式预取仍可能窃取
 * 子进程的终端响应，因此要取消原生读取并阻止重新填充。
 * 临时编辑器交接必须继续使用 suspendStdin()/resumeStdin()。
 */
export function detachHandoffStdin(
  stdin: Pick<NodeJS.ReadStream, 'removeAllListeners' | 'pause'> & {
    unref?: () => unknown;
  } = process.stdin,
): void {
  stdin.removeAllListeners('readable');
  stdin.removeAllListeners('data');
  // Node 没有公开方式能在不销毁句柄的情况下停止原生 TTY 读取
  // 句柄。_read 也需要阻塞：已排队的补充读取可能运行
  // 在 readStop() 之后。其他运行时/嵌入式流可能缺少该句柄。
  const input = stdin as typeof stdin & {
    _read?: (size: number) => void;
    _handle?: { readStop?: () => number };
  };
  if (typeof input._read === 'function') input._read = () => {};
  stdin.pause();
  input._handle?.readStop?.();
  stdin.unref?.();
}
