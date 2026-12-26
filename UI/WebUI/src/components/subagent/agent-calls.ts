// UI/WebUI/src/components/subagent/agent-calls.ts
// 对话流中 agent（一次性子代理）工具调用的统一识别与结果解析。
//
// 卡片分派不只靠工具名：历史会话 / 命名空间化 / Provider 改写都可能改变名称，
// 参数结构（template + task）作为兜底。长耗时工具的结果消息会落在会话很后面，
// 必须在整条消息列表上按 toolCallId 匹配，而不是只看邻近消息。

import type { TaskMessage, ToolCall, ToolResult } from '../../types/api';

/** agent 工具参数（宽松解析，未知字段忽略） */
interface AgentCallArgs {
  /** 合并后的统一 action：缺省=delegate；status/message/manage 不是子代理派发 */
  action?: string;
  /** 历史会话可能带 mode；已废弃的 agenteam 模式据此排除 */
  mode?: string;
  /** subagent：模板 agent id */
  template?: string;
  /** subagent：任务描述 */
  task?: string;
}

/** 容错解析工具调用参数；非对象或解析失败返回 null */
export function parseAgentArgs(tc: ToolCall): AgentCallArgs | null {
  try {
    const parsed = JSON.parse(tc.arguments || '{}') as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;
    return parsed as AgentCallArgs;
  } catch {
    return null;
  }
}

/**
 * 是否属于 agent 工具的调用（渲染为专属卡片）。
 * 已废弃的 agenteam 模式（历史会话）不再进入专属卡片，回落到通用工具折叠卡。
 */
export function isAgentCall(tc: ToolCall): boolean {
  const args = parseAgentArgs(tc);
  if (args?.mode === 'agenteam') return false;
  // 合并工具：仅 delegate（缺省）渲染为子代理专属卡片；status/message/manage 回落通用工具卡
  if (args?.action !== undefined && args.action !== 'delegate') return false;
  if (tc.name === 'agent') return true;
  if (!args) return false;
  return typeof args.template === 'string' && typeof args.task === 'string';
}

/** 工具结果解析产物 */
export interface ToolResultEntry {
  text: string;
  isError: boolean;
  /** 分页历史轻量投影：展开卡片时需按 toolCallId 拉取完整结果 */
  lazy?: boolean;
  /** agent 工具结果里的模板显示名（运行时新建的自定义 Agent 也能显示名称） */
  agentName?: string;
  /** agent 工具结果里的持久化终态（刷新后总线成员缺失时兜底，避免"失败变成功"） */
  agentStatus?: 'running' | 'completed' | 'failed' | 'aborted';
}

/** 单条工具结果 → 索引项（统一提取文本/错误/懒加载/agent 名称与状态） */
export function toToolResultEntry(result: ToolResult): ToolResultEntry {
  const text = result.content
    .filter((c) => c.type === 'text')
    .map((c) => (c.type === 'text' ? c.text : ''))
    .join('\n');
  const meta = result.metadata as
    | {
        agentRun?: { name?: unknown; status?: unknown };
      }
    | undefined;
  const rawName = meta?.agentRun?.name;
  const agentName = typeof rawName === 'string' ? rawName.trim() : '';
  const rawStatus = meta?.agentRun?.status;
  const agentStatus =
    rawStatus === 'running' ||
    rawStatus === 'completed' ||
    rawStatus === 'failed' ||
    rawStatus === 'aborted'
      ? rawStatus
      : undefined;
  return {
    text,
    isError: result.isError === true,
    ...(result.metadata?.__mossLazy ? { lazy: true } : {}),
    ...(agentName ? { agentName } : {}),
    ...(agentStatus ? { agentStatus } : {}),
  };
}

/**
 * 跨整条消息列表建立 toolCallId → 结果索引。
 * 长耗时工具的结果消息不保证紧邻其 assistant 消息，必须全局匹配。
 */
export function buildToolResultIndex(
  messages: readonly TaskMessage[],
): Map<string, ToolResultEntry> {
  const index = new Map<string, ToolResultEntry>();
  for (const message of messages) {
    const results = message.toolResults;
    if (!results || results.length === 0) continue;
    for (const entry of results) {
      if (!entry.toolCallId || index.has(entry.toolCallId)) continue;
      index.set(entry.toolCallId, toToolResultEntry(entry.result));
    }
  }
  return index;
}
