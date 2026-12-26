// UI/TUI/src/components/side-panel/files-request.ts
// 跨面板「打开文件预览」请求：摘要面板点上下文文件时，把目标路径交给文件面板
// （面板不能直接互相调用；这里做一个模块级一次性信箱）。
let pendingPath: string | null = null;
const listeners = new Set<() => void>();

/** 请求文件面板打开某个文件的预览。 */
export function requestFilePreview(path: string): void {
  pendingPath = path;
  for (const listener of [...listeners]) listener();
}

/** 取出并清空待打开的预览路径（文件面板消费）。 */
export function consumeFilePreview(): string | null {
  const path = pendingPath;
  pendingPath = null;
  return path;
}

/** 订阅新请求（文件面板在可见时监听）。 */
export function subscribeFilePreview(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
