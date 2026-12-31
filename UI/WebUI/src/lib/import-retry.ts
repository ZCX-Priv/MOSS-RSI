// UI/WebUI/src/lib/import-retry.ts
/**
 * 动态 import 失败（后端短暂重启/连接瞬断）时延迟重试一次。
 * 仍失败则继续抛出，由路由级错误边界展示。
 */
export async function importWithRetry<T>(loader: () => Promise<T>): Promise<T> {
  try {
    return await loader();
  } catch {
    await new Promise<void>((resolve) => setTimeout(resolve, 300));
    return loader();
  }
}
