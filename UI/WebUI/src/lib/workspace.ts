// UI/WebUI/src/lib/workspace.ts
// 工作台前端常量与查找工具。
// 通用工作台现在是 agent/workspace 中的真实定义，不再在前端硬编码对象。

import type { WorkspaceSummary } from '../types/api';

/** 首次启动的初始选择；实际是否可用由 API 列表与安装状态决定 */
export const DEFAULT_WORKSPACE_ID = 'general';

/** 按 id 查找当前已安装的工作台；未安装或不存在返回 null */
export function findInstalledWorkspace(
  list: WorkspaceSummary[],
  id: string | undefined | null,
): WorkspaceSummary | null {
  if (!id) return null;
  return list.find((item) => item.id === id && item.installed) ?? null;
}
