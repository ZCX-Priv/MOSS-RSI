// UI/TUI/src/ink/shutdown-input.ts
/** 渲染器持有的输入租约，保留至终端清理完成。 */
export type ShutdownInput = {
  readonly stdout: NodeJS.WriteStream;
  ownsInput: () => boolean;
  drain: () => void;
  release: () => void;
};

const owners = new WeakMap<NodeJS.ReadStream | NodeJS.WriteStream, { revoke?: () => void }>();
const handles = new WeakMap<() => void, ShutdownInput>();

/** 独占共享 TTY 输入；无输入的根按输出各自独立。 */
export function claimShutdownInput(
  stdin: NodeJS.ReadStream,
  stdout: NodeJS.WriteStream,
  drain: () => void,
  revoke?: () => void,
): ShutdownInput {
  // 非 TTY stdin 没有原始模式/可读所有者；render() 根使用 stdout 身份。
  const key = stdin.isTTY ? stdin : stdout;
  const previous = owners.get(key);
  const token = { revoke };
  owners.set(key, token);
  // 在锁存旧渲染器之前撤销，使其清理无法触及我们的。
  previous?.revoke?.();
  const ownsInput = () => owners.get(key) === token;
  return {
    stdout,
    ownsInput,
    drain: () => {
      if (ownsInput() && stdin.isTTY && !stdin.destroyed) drain();
    },
    release: () => {
      if (owners.get(key) === token) owners.delete(key);
    },
  };
}

/** 即使旧式包装只保留 unmount()，也保留该租约。 */
export function registerShutdownInput(unmount: () => void, input: ShutdownInput): void {
  handles.set(unmount, input);
}
