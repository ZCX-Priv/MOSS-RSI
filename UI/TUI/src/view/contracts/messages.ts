// UI/TUI/src/view/contracts/messages.ts
/**
 * Agent 域中针对 agent 消息模型的纯辅助函数：投递状态
 * 排序、中性视图折叠、MOSS 持久中继来源形态，以及
 * 两个适配器共享的稳定提示失败映射。类型来自
 * UI 端口；无 I/O、不导入后端，因此同一折叠既服务于实时
 * 流量也服务于回放。
 */
import type { AgentMessageState, AgentMessageView } from './channel-view';

/**
 * 各投递状态在单调折叠中的等级（状态只前进）。
 * `issued` = 请求进入了可观测路径；`queued` = 收件箱
 * 接受了它；四种显式结果与 `unknown` 均为终态。
 * 未识别或缺失的结果最终为 `unknown`（“无投递事实”），
 * 而不是猜测的结果。
 */
const AGENT_MESSAGE_STATE_RANK: Readonly<Record<AgentMessageState, number>> = Object.freeze({
  issued: 0,
  queued: 1,
  delivered: 2,
  held: 2,
  refused: 2,
  expired: 2,
  unknown: 2,
});

/** 一个通道保留多少个已观测消息视图；最旧的被丢弃。 */
const MAX_AGENT_MESSAGES = 200;

/**
 * 将一条观察结果折叠进有序视图列表。`messageId` 是
 * 身份标识：重复观察（工具调用之后的结果、重放
 * 的事件）会更新同一行，而不是追加第二行。状态
 * 永不回退（排名更低或同排名但不同状态会被
 * 丢弃），`observedAt` 仅在接受的更新时刷新，并且
 * 空的 `next.text`（结算不携带文本）会保留该行的文本。
 */
export function foldAgentMessage(views: AgentMessageView[], next: AgentMessageView): void {
  const index = views.findIndex((view) => view.messageId === next.messageId);
  if (index === -1) {
    views.push(next);
    if (views.length > MAX_AGENT_MESSAGES) views.splice(0, views.length - MAX_AGENT_MESSAGES);
    return;
  }
  const current = views[index]!;
  const rank = AGENT_MESSAGE_STATE_RANK;
  if (rank[next.state] < rank[current.state]) return;
  if (rank[next.state] === rank[current.state] && next.state !== current.state) return;
  views[index] = {
    ...current,
    state: next.state,
    observedAt: next.observedAt,
    ...(next.text === '' ? {} : { text: next.text }),
  };
}
