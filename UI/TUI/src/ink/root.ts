// UI/TUI/src/ink/root.ts
import { Stream } from 'node:stream';

import type { ReactNode } from 'react';

import { logForDebugging } from '../lib/debug';
import type { FrameEvent } from './frame';
import { Ink, type Options as InkOptions } from './ink';
import { instances } from './instances';
import { registerShutdownInput, type ShutdownInput } from './shutdown-input';

/** 挂载 Ink 应用的选项。 */
export type RenderOptions = {
  /**
   * 应用渲染到的输出流。
   *
   * @default process.stdout
   */
  stdout?: NodeJS.WriteStream;
  /**
   * 应用监听输入所用的输入流。
   *
   * @default process.stdin
   */
  stdin?: NodeJS.ReadStream;
  /** 自定义 stdin 的有界同步设备排空；仅在拥有时调用。 */
  drainStdin?: () => void;
  /**
   * 错误流。
   * @default process.stderr
   */
  stderr?: NodeJS.WriteStream;
  /**
   * 配置 Ink 是否应监听 Ctrl+C 键盘输入并退出应用。当 `process.stdin` 处于原始模式时需要此项，因为此时 Ctrl+C 默认被忽略，需要由进程手动处理。
   *
   * @default true
   */
  exitOnCtrlC?: boolean;

  /**
   * 补丁 console 方法，确保 console 输出不与 Ink 输出混杂。
   *
   * @default true
   */
  patchConsole?: boolean;

  /** 允许图像探测和渲染。在此根的整个生命周期内固定；默认为 true。 */
  terminalImages?: boolean;

  /**
   * 每帧渲染后调用，携带计时和闪烁信息。
   */
  onFrame?: (event: FrameEvent) => void;
};

/**
 * renderSync 为正在渲染的 Ink 应用返回的句柄。
 */
export type Instance = {
  /**
   * 用新根节点替换先前的根节点，或更新当前根节点的 props。
   */
  rerender: Ink['render'];
  /**
   * 手动卸载整个 Ink 应用。
   */
  unmount: Ink['unmount'];
  /**
   * 返回一个 promise，在应用卸载时 resolve。
   */
  waitUntilExit: Ink['waitUntilExit'];
  /**
   * 为进程级关闭而分离 Ink 运行时：锁存 isUnmounted（拦截所有
   * 鼠标/备用屏幕的重新声明）、取消待处理的渲染、释放 TTY 处理器
   * 和 stdin raw 模式、销毁 querier，并在不关闭备用屏幕的情况下
   * 卸载 React。在释放 UI 能力之前先等待其结果；在 React 提交期间
   * 触发的退出会把 effect 清理推迟到该提交让出之后。
   * 在句柄上暴露，使关闭代码即使在全局实例表查找未命中时
   * （stdout 标识漂移，issue #522）也能锁存运行时——否则，
   * 清理与自愈之间的窗口会在 DISABLE_MOUSE_TRACKING 已写入后
   * 重新启用鼠标跟踪。
   */
  detachForShutdown: Ink['detachForShutdown'];
  /**
   * 在将终端交给继承它的子进程之前，完全分离 stdin
   * （/update 和 /restart 交接）。监听器/泵语义见 Ink 自身的
   * 方法。
   */
  detachStdinForHandoff: Ink['detachStdinForHandoff'];
  /** 清理后仅排空此渲染器仍拥有的输入。 */
  drainStdin: Ink['drainStdin'];
  /** 记录已恢复的致命错误并重新调度安全重绘。 */
  recoverFromError: Ink['recoverFromError'];
  readonly shutdownInput: ShutdownInput;
  cleanup: () => void;
};

/**
 * 受管理的 Ink 根，类似 react-dom 的 createRoot API。
 * 将实例创建与渲染分离，使同一个根
 * 可在多个连续屏幕间复用。
 */
export type Root = {
  /** 包装 unmount 方法时保留此租约。 */
  readonly shutdownInput: ShutdownInput;
  render: (node: ReactNode) => void;
  unmount: () => void;
  waitUntilExit: () => Promise<void>;
};

/**
 * 挂载组件并渲染输出。
 * @param node - 要渲染的 React 元素。
 * @param options - 输出流或渲染选项。
 * @returns 运行中应用的实例句柄。
 */
export const renderSync = (
  node: ReactNode,
  options?: NodeJS.WriteStream | RenderOptions,
): Instance => {
  const opts = getOptions(options);
  const inkOptions: InkOptions = {
    stdout: process.stdout,
    stdin: process.stdin,
    stderr: process.stderr,
    exitOnCtrlC: true,
    patchConsole: true,
    ...opts,
  };

  const instance: Ink = getInstance(inkOptions.stdout, () => new Ink(inkOptions));

  instance.render(node);

  const handle: Instance = {
    rerender: instance.render,
    unmount() {
      instance.unmount();
    },
    waitUntilExit: instance.waitUntilExit,
    detachForShutdown: () => instance.detachForShutdown(),
    detachStdinForHandoff: () => instance.detachStdinForHandoff(),
    drainStdin: () => instance.drainStdin(),
    recoverFromError: (error: unknown) => instance.recoverFromError(error),
    shutdownInput: instance.shutdownInput,
    cleanup: () => instances.delete(inkOptions.stdout),
  };
  registerShutdownInput(handle.unmount, instance.shutdownInput);
  return handle;
};

/**
 * 异步渲染入口，在首次同步渲染前保留一个微任务边界，
 * 让异步启动工作得以稳定。
 * @param node - 要渲染的 React 元素。
 * @param options - 输出流或渲染选项。
 * @returns 挂载完成后解析为实例句柄的 promise。
 */
const wrappedRender = async (
  node: ReactNode,
  options?: NodeJS.WriteStream | RenderOptions,
): Promise<Instance> => {
  // 保留 `await loadYoga()` 过去提供的微任务边界。
  // 没有它，首次渲染会在异步启动工作之前同步触发
  // （例如 useReplBridge 通知状态）稳定之前触发，随后 Static
  // 写入会覆盖回滚区，而不是追加到 logo 下方。
  await Promise.resolve();
  const instance = renderSync(node, options);
  logForDebugging(
    `[render] first ink render: ${Math.round(process.uptime() * 1000)}ms since process start`,
  );
  return instance;
};

export { wrappedRender };

/**
 * 创建一个尚未渲染任何内容的 Ink root。
 * 类似 react-dom 的 createRoot——调用 root.render() 来挂载树。
 * @param options - 渲染选项；默认值与 renderSync 的默认值一致。
 * @returns 解析为受管理 root 的 promise。
 */
export async function createRoot(options: RenderOptions = {}): Promise<Root> {
  const {
    stdout = process.stdout,
    stdin = process.stdin,
    stderr = process.stderr,
    exitOnCtrlC = true,
    patchConsole = true,
    terminalImages = true,
    drainStdin,
    onFrame,
  } = options;
  // 见 wrappedRender——保留旧 WASM await 的微任务边界。
  await Promise.resolve();
  const instance = new Ink({
    stdout,
    stdin,
    stderr,
    exitOnCtrlC,
    patchConsole,
    terminalImages,
    drainStdin,
    onFrame,
  });

  // 在 instances 映射中注册，以便查找 Ink 的代码
  // 通过 stdout 的实例（例如外部编辑器暂停/恢复）可以找到它。
  instances.set(stdout, instance);

  const handle: Root = {
    shutdownInput: instance.shutdownInput,
    render: (node) => instance.render(node),
    unmount: () => instance.unmount(),
    waitUntilExit: () => instance.waitUntilExit(),
  };
  registerShutdownInput(handle.unmount, instance.shutdownInput);
  return handle;
}

const getOptions = (stdout: NodeJS.WriteStream | RenderOptions | undefined = {}): RenderOptions => {
  if (stdout instanceof Stream) {
    return {
      stdout,
      stdin: process.stdin,
    };
  }

  return stdout;
};

const getInstance = (stdout: NodeJS.WriteStream, createInstance: () => Ink): Ink => {
  let instance = instances.get(stdout);

  if (!instance) {
    instance = createInstance();
    instances.set(stdout, instance);
  }

  return instance;
};
