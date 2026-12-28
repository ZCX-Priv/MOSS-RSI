// src/modules/subagent/templates.ts
// 内置 Agent 模板（精简四件套：explorer / planner / coder / reviewer）。
// 以注册表 builtIn agent 形式存在（不可删除），临时 subagent 直接以模板 id 运行。
// 提示词外置：systemPrompt 从 agent/prompt/subagent/templates/<name>.md 加载。
// tools 为默认工具白名单（引擎会并集统一 agent 工具）；空 = 全部工具。

import type { Environment } from '../../core/types';
import { loadPromptFileOrNull, loadPromptFileOrNullAsync } from '../context/prompt-loader';
import type { AgentDetail } from './types';

/** 内置模板元数据（id/名称/描述 + 提示词路径 + 默认执行配置） */
interface TemplateMeta {
  id: string;
  name: string;
  description: string;
  /** 提示词文件相对 agent/ 的路径 */
  promptPath: string;
  /** 默认工具白名单 */
  tools: string[];
  /** 默认最大轮数（统一 200；agent 工具支持运行级覆盖，最低 200） */
  maxTurns: number;
}

/** 内置模板 agent 定义（提示词从文件加载后填充） */
interface TemplateDef {
  id: string;
  name: string;
  description: string;
  systemPrompt: string;
  tools: string[];
  maxTurns: number;
}

/** 内置模板元数据表（提示词路径固定；内容可被用户编辑） */
const BUILTIN_TEMPLATE_META: readonly TemplateMeta[] = [
  {
    id: 'agent_explorer',
    name: 'Explorer',
    description: '代码库探索专家：只读优先，快速定位结构与关键文件',
    promptPath: 'subagent/templates/explorer.md',
    tools: [
      'read',
      'glob',
      'grep',
      'web',
      'skill',
      'documents',
      'memory',
      'todo',
      'context',
      'agent',
    ],
    maxTurns: 200,
  },
  {
    id: 'agent_planner',
    name: 'Planner',
    description: '任务规划专家：拆解目标为带依赖与验收标准的任务 DAG',
    promptPath: 'subagent/templates/planner.md',
    tools: ['read', 'glob', 'grep', 'todo', 'skill', 'documents', 'memory', 'context', 'agent'],
    maxTurns: 200,
  },
  {
    id: 'agent_coder',
    name: 'Coder',
    description: '编码实现专家：最小改动实现，完成后自验证',
    promptPath: 'subagent/templates/coder.md',
    tools: [
      'read',
      'write',
      'edit',
      'glob',
      'grep',
      'terminal',
      'run_code',
      'todo',
      'skill',
      'documents',
      'memory',
      'context',
      'browser',
      'computer',
      'wait',
      'agent',
    ],
    maxTurns: 200,
  },
  {
    id: 'agent_reviewer',
    name: 'Reviewer',
    description: '对抗性审查专家：从第一性原理揪出所有 bug',
    promptPath: 'subagent/templates/reviewer.md',
    tools: [
      'read',
      'glob',
      'grep',
      'terminal',
      'run_code',
      'todo',
      'skill',
      'documents',
      'memory',
      'context',
      'web',
      'browser',
      'agent',
    ],
    maxTurns: 200,
  },
];

/** 加载内置模板定义（systemPrompt 读文件；缺失时为空串降级） */
function buildBuiltinTemplateDefs(env: Environment): readonly TemplateDef[] {
  return BUILTIN_TEMPLATE_META.map((meta) => ({
    id: meta.id,
    name: meta.name,
    description: meta.description,
    systemPrompt: loadPromptFileOrNull(env, meta.promptPath) ?? '',
    tools: [...meta.tools],
    maxTurns: meta.maxTurns,
  }));
}

/** 构造模板 AgentDetail（注册表合并用；不指定 model → 继承全局默认） */
export function buildTemplateAgents(env: Environment): AgentDetail[] {
  return buildBuiltinTemplateDefs(env).map((d) => ({
    id: d.id,
    name: d.name,
    description: d.description,
    systemPrompt: d.systemPrompt,
    tools: d.tools,
    maxTurns: d.maxTurns,
    builtIn: true,
    default: false,
  }));
}

/** 异步构造模板 AgentDetail（启动路径使用：fs/promises 读取模板提示词，不阻塞事件循环） */
export async function buildTemplateAgentsAsync(env: Environment): Promise<AgentDetail[]> {
  const defs = await Promise.all(
    BUILTIN_TEMPLATE_META.map(async (meta) => ({
      id: meta.id,
      name: meta.name,
      description: meta.description,
      systemPrompt: (await loadPromptFileOrNullAsync(env, meta.promptPath)) ?? '',
      tools: [...meta.tools],
      maxTurns: meta.maxTurns,
    })),
  );
  return defs.map((d) => ({
    id: d.id,
    name: d.name,
    description: d.description,
    systemPrompt: d.systemPrompt,
    tools: d.tools,
    maxTurns: d.maxTurns,
    builtIn: true,
    default: false,
  }));
}
