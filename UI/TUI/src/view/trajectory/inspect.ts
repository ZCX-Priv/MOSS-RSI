// UI/TUI/src/view/trajectory/inspect.ts
/**
 * 检查器详情——完整内容，按需解析。
 *
 * 投影不存储消息正文：节点只保留 `seq`（和 `endSeq`），
 * 不保存其他内容信息，因此一万行的会话只花费几百
 * KB 的索引，而不是对话记录的第二份副本。
 * 代价是打开一行必须回到日志——这是免费的，
 * 因为日志就是折叠所读取的同一个内存中不可变数组。
 *
 * 这也是本模块位于适配器中的原因：它是唯一
 * 为显示而读取原始事件载荷的地方，边界门禁将其留在这里。
 * 场景渲染返回的分段，而无需知道事件是什么。
 */

import { t } from '../../i18n';
import { asRawEvents, type RawTrajEvent, readApprovalAsked, readRetry } from './guards';
import type { TrajNode } from './types';

/** 一个带标题的完整内容块。 */
export interface InspectSection {
  readonly title: string;
  /** 原始正文；视图截断到自身盒内。 */
  readonly body: string;
  /** 渲染提示：失败用 `error`，辅助材料用 `dim`。 */
  readonly tone?: 'error' | 'dim';
}

/** 检查器为一行显示的所有内容。 */
export interface InspectDetail {
  readonly title: string;
  /** 渲染在标题行上的简短 `key value` 事实。 */
  readonly facts: readonly string[];
  readonly sections: readonly InspectSection[];
  /**
   * 当该行所属事件无法从日志中重新读取时（括号已被压缩移除、lane 已被裁剪）
   * 为 true：上方的头部事实仍然有效，但完整内容会显示为不可用
   * （`trajectory-inspect-unavailable`），而不是静默留空。
   */
  readonly unresolved?: boolean;
}

/** 按 seq 二分查找事件；日志按 seq 单调递增。 */
function findBySeq(events: readonly RawTrajEvent[], seq: number): RawTrajEvent | undefined {
  let low = 0;
  let high = events.length - 1;
  while (low <= high) {
    const mid = (low + high) >> 1;
    const candidate = events[mid]!;
    if (candidate.seq === seq) return candidate;
    if (candidate.seq < seq) low = mid + 1;
    else high = mid - 1;
  }
  return undefined;
}

/** 美化打印 JSON 字符串；不是 JSON 时原样返回输入。 */
function prettyJson(text: string): string {
  const trimmed = text.trim();
  if (!trimmed.startsWith('{') && !trimmed.startsWith('[')) return text;
  try {
    return JSON.stringify(JSON.parse(trimmed), null, 2);
  } catch {
    return text;
  }
}

/** 连接消息内容数组中的每个文本块。 */
function allText(content: unknown): string {
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (typeof block !== 'object' || block === null) continue;
    const record = block as Record<string, unknown>;
    if (typeof record.text === 'string') parts.push(record.text);
    else if (record.type === 'image') parts.push('[image]');
  }
  return parts.join('\n');
}

/**
 * 与问题的 `callId` 配对的 ask 工具结果中的答案文本。
 *
 * 已结算的问卷只报告其 `requestId`；用户选择的答案会作为 ask 工具自身的
 * 结果落盘，通过一次反向扫描找到；缺失则保持缺失。
 */
function pairedResultText(events: readonly RawTrajEvent[], callId: string): string | undefined {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]!;
    if (event.type !== 'tool/result') continue;
    const message = (event.data as Record<string, unknown> | undefined)?.message;
    const source =
      typeof message === 'object' && message !== null
        ? (message as Record<string, unknown>).source
        : undefined;
    if (typeof source !== 'object' || source === null) continue;
    if ((source as Record<string, unknown>).callId !== callId) continue;
    const body = allText((message as Record<string, unknown>).content);
    return body === '' ? undefined : body;
  }
  return undefined;
}

/**
 * 解析单条账本行的完整详情。
 *
 * @param node - 当前聚焦的行。
 * @param events - 会话当前的事件快照。
 * @returns 可直接显示的各个区块。总会成功：即使某行所属事件已被压缩移除，
 *   仍会产出其头部事实。
 */
export function inspectNode(node: TrajNode, events: readonly RawTrajEvent[]): InspectDetail {
  const raw = asRawEvents(events);
  const open = findBySeq(raw, node.seq);
  const close = node.endSeq === undefined ? undefined : findBySeq(raw, node.endSeq);
  const data = open?.data as Record<string, unknown> | undefined;

  const facts: string[] = [];
  if (node.turn > 0)
    facts.push(
      node.step === undefined ? `turn ${node.turn}` : `turn ${node.turn} | step ${node.step}`,
    );
  if (node.callId !== undefined) facts.push(node.callId.slice(0, 12));
  if (node.tokens !== undefined) {
    const { input, output, think, cacheRead } = node.tokens;
    facts.push(
      `in ${input} | out ${output}${think > 0 ? ` | think ${think}` : ''}${cacheRead > 0 ? ` | cache ${cacheRead}` : ''}`,
    );
  }
  // 中立的 AgentEvent 源会打戳那些信封
  // 时间来自 trace 时钟而非后端："这是当
  // 我们看到它的时间”，而非“发生的时间”。MOSS 事件从不携带
  // 时间戳，因此它们的事实不变。
  if ((data as Record<string, unknown> | undefined)?.observed === true) {
    facts.push(t('trajectory-time-observed'));
  }

  const sections: InspectSection[] = [];

  switch (node.kind) {
    case 'tool':
    case 'subtool': {
      const args = node.detail;
      if (args !== undefined && args !== '')
        sections.push({ title: 'input', body: prettyJson(args) });
      const message = (close?.data as Record<string, unknown> | undefined)?.message;
      const body =
        typeof message === 'object' && message !== null
          ? allText((message as Record<string, unknown>).content)
          : (node.outcome ?? '');
      if (body !== '')
        sections.push({
          title: 'output',
          body,
          tone: node.status === 'error' ? 'error' : undefined,
        });
      if (node.errorCode !== undefined)
        sections.push({ title: 'error', body: node.errorCode, tone: 'error' });
      break;
    }

    case 'retry': {
      const payload = open === undefined ? undefined : readRetry(open.data);
      if (payload !== undefined) {
        facts.push(`${node.attempts ?? 1} attempts`);
        if (payload.provider !== undefined) facts.push(payload.provider);
        sections.push({
          title: 'cause',
          body: `${payload.code ?? 'unknown'} - ${payload.message ?? ''}`.trim(),
          tone: 'error',
        });
      }
      // 此序列的每次尝试，因此退避阶梯可见。
      const ladder: string[] = [];
      for (const event of raw) {
        if (event.type !== 'llm/retry') continue;
        const attempt = readRetry(event.data);
        if (attempt === undefined || payload === undefined || attempt.retryId !== payload.retryId)
          continue;
        ladder.push(`#${attempt.retry} > ${Math.round(attempt.delayMs)}ms`);
      }
      if (ladder.length > 0) sections.push({ title: 'backoff', body: ladder.join('  ') });
      break;
    }

    case 'approval': {
      // 审批/问卷的等待时长在表头右侧（已结束）或检视器的 live 行（等待
      // 中）呈现；这里补上响应与来源。settled 事件只带 outcome，来源与
      // 可选项只在 asked 载荷里。
      if (node.detail !== undefined) sections.push({ title: 'reason', body: node.detail });
      if (node.outcome !== undefined) {
        sections.push({
          title: 'outcome',
          body: node.outcome,
          tone: node.status === 'error' ? 'error' : undefined,
        });
      }
      const ask = readApprovalAsked(open?.data);
      if (ask !== undefined) {
        // 问卷的 settled 只报 requestId；答案在 callId 配对的 ask 工具结果里，
        // 找不到就不显示。
        if (ask.ask === 'question') {
          const answer = ask.callId === undefined ? undefined : pairedResultText(raw, ask.callId);
          if (answer !== undefined) {
            sections.push({ title: 'response', body: answer });
          }
        }
        const source: string[] = [];
        if (ask.agentId !== undefined) source.push(`agent ${ask.agentId.slice(0, 12)}`);
        if (ask.title !== undefined && ask.title !== ask.reason) source.push(ask.title);
        if (ask.command !== undefined) source.push(`command: ${ask.command}`);
        if (ask.blockedPath !== undefined) source.push(`blocked: ${ask.blockedPath}`);
        if (ask.options !== undefined && ask.options.length > 0)
          source.push(`options: ${ask.options.join(' | ')}`);
        if (source.length > 0)
          sections.push({ title: 'source', body: source.join('\n'), tone: 'dim' });
        if (ask.questions !== undefined && ask.questions.length > 0) {
          const lines = ask.questions.map((question, index) => {
            const head = question.header === undefined ? '' : `[${question.header}] `;
            const options =
              question.options.length === 0 ? '' : `  (${question.options.join(' | ')})`;
            return `${index + 1}. ${head}${question.question}${options}`;
          });
          sections.push({ title: 'questions', body: lines.join('\n') });
        }
      }
      break;
    }

    case 'user':
    case 'assistant':
    case 'thinking':
    case 'context': {
      const content =
        data?.content ?? (data?.message as Record<string, unknown> | undefined)?.content;
      const body = allText(content);
      sections.push({ title: node.kind, body: body === '' ? (node.detail ?? '') : body });
      break;
    }

    default: {
      if (node.detail !== undefined && node.detail !== '')
        sections.push({ title: 'detail', body: node.detail });
      if (node.outcome !== undefined && node.outcome !== '')
        sections.push({ title: 'outcome', body: node.outcome });
      break;
    }
  }

  if (node.burst !== undefined) {
    sections.unshift({
      title: `${node.burst.members.length} calls`,
      body: node.burst.members
        .map(
          (member, position) =>
            `${position + 1}. ${(member.detail ?? '').replace(/\s+/g, ' ').slice(0, 120)}`,
        )
        .join('\n'),
      tone: 'dim',
    });
  }

  const title = node.label === '' ? node.kind : node.label;
  return { title, facts, sections, ...(open === undefined ? { unresolved: true } : {}) };
}
