// src/modules/tools/shared/workspace-access.ts
// 工作台能力边界：Skill / MCP 工具在运行时按当前工作台清单过滤。
// 通用工作台（general）与无工作台的运行（IM/自动化/外部 MCP）不限制。

import { ServiceNames } from '../../../core/types';
import type { ToolContext } from '../types';
import type { WorkspaceRegistry } from './workspace-registry';

function allowedNames(ctx: ToolContext, kind: 'skill' | 'mcp'): Set<string> | null {
  const id = ctx.workspaceId;
  if (!id || id === 'general') return null;
  const registry = ctx.services.tryResolve<WorkspaceRegistry>(ServiceNames.WORKSPACE_REGISTRY);
  const entry = registry?.get(id);
  if (!entry || !entry.installed || entry.unrestricted) return null;
  return new Set(
    kind === 'skill' ? entry.skills.map((skill) => skill.name) : entry.mcps.map((mcp) => mcp.name),
  );
}

/** 当前工作台允许的 Skill 名称；null = 不限制 */
export function allowedSkillNames(ctx: ToolContext): Set<string> | null {
  return allowedNames(ctx, 'skill');
}

/** 当前工作台允许的 MCP 服务器名称；null = 不限制 */
export function allowedMcpNames(ctx: ToolContext): Set<string> | null {
  return allowedNames(ctx, 'mcp');
}
