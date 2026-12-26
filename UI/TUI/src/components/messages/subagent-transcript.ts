// UI/TUI/src/components/messages/subagent-transcript.ts
/**
 * 子代理转录的折叠、分页和实时合并辅助函数，由
 * 子代理 Detail 场景和主屏 AgentTranscriptScene 共享，使
 * 子代理行无论在何处显示都读起来一致。
 */
import React from 'react';

import type { SubagentTranscriptView, ToolRow } from '../../view/contracts/channel-view';
import type { SubagentTranscriptWindow } from '../../view/contracts/capabilities';
import type { AgentEvent } from '../../view/contracts/events';
import { ARGS_PREVIEW_LIMIT, preview, RESULT_PREVIEW_LIMIT } from '../../channel/transcript';
import type { SubagentOutputLine, SubagentState } from '../../view/subagents';
import type { AgentMessageView } from './agent-team';

/** 子代理 transcript 中的一个折叠叶子：thinking（真实正文，或仅签名/仅计数
 *  块降级成的如实 "body unavailable" 标记）、文本与工具卡——即共享叶子
 *  渲染器所绘制的词汇，因此子行读起来与主行完全一致。 */
type TranscriptLeaf =
  | { kind: 'thinking'; key: string; text: string }
  | { kind: 'thinking-unavailable'; key: string; tokens: number | undefined }
  | { kind: 'text'; key: string; text: string }
  | { kind: 'tool'; key: string; tool: ToolRow }
  | { kind: 'agent-message'; key: string; message: AgentMessageView };

/** 在此处也绝不会获得重复卡片的呈现（主投影器的
 *  规则）：嵌套委派渲染为子代理卡片，
 *  todo 写入位于 todo 面板，问题位于其对话框。 */
const TRANSCRIPT_SUPPRESSED_CARDS: ReadonlySet<string> = new Set(['subagent', 'todo', 'question']);

/** 一个历史页在诸页中的位置，用于放置 agent
 *  消息流：`olderPagesRemain` = 该页不是最旧的一页，因此
 *  在其首个事件之前观察到的消息属于更旧的一页；
 *  `before` = 已折叠的较新页的起点（该页持有
 *  从那里开始的消息）。 */
interface TranscriptPagePlacement {
  readonly olderPagesRemain?: boolean;
  readonly before?: number;
  /** 收集调用不在此页上的工具结果（调用位于
   *  更早页面），以调用 id 为键。 */
  readonly orphans?: Map<string, ToolResultEvent>;
}

type ToolResultEvent = Extract<AgentEvent, { type: 'tool.result' }>;

/** 用记录的结果结算工具卡片。 */
function applyToolResult(tool: ToolRow, event: ToolResultEvent): void {
  tool.durationMs = Math.max(0, event.time - tool.startedAt);
  if (event.isError) {
    tool.status = 'error';
    tool.errorText = event.errorText ?? '';
  } else {
    tool.status = 'ok';
    tool.resultText = event.text !== '' ? preview(event.text, RESULT_PREVIEW_LIMIT) : undefined;
    tool.resultFull = event.text !== '' ? event.text : undefined;
    tool.resultView = event.presentation as ToolRow['resultView'];
  }
}

/** 将一页历史的通道事件折叠为叶子行（最早的在前；
 *  `into` 可能已包含更早页面的行）。工具结果若其调用
 *  不在本页，则进入 `page.orphans`（若没有该容器则丢弃），
 *  直到包含该调用的更早页面被折叠；同一 API 消息的连续块
 *  会合并（store 将一条消息拆分为共享锚点的逐块条目）。
 *
 *  `messages`（本子 agent 的 agent↔agent 消息流，最新的在最后）
 *  按 observedAt 交错：每条在首个观测时间不早于它的事件之前
 *  作为 `agent-message` 叶子刷出。只放置落在本页跨度内的
 *  消息（见 TranscriptPagePlacement），
 *  因此加载更早页面绝不重复。返回本页所取跨度的下界——
 *  即下一页更早页面的 `before`。 */
function foldTranscriptLeaves(
  events: readonly AgentEvent[],
  into: TranscriptLeaf[],
  messages: readonly AgentMessageView[] = [],
  page: TranscriptPagePlacement = {},
): number {
  const start = events.find((event) => eventTime(event) !== undefined);
  const from =
    page.olderPagesRemain === true && start !== undefined
      ? eventTime(start)!
      : Number.NEGATIVE_INFINITY;
  const until = page.before ?? Number.POSITIVE_INFINITY;
  const own = messages.filter(
    (message) => message.observedAt >= from && message.observedAt < until,
  );
  let next = 0;
  const flushMessages = (before: number): void => {
    while (next < own.length && own[next]!.observedAt <= before) {
      const message = own[next]!;
      into.push({ kind: 'agent-message', key: `am-${message.messageId}`, message });
      next += 1;
    }
  };
  for (const event of events) {
    const at = eventTime(event);
    if (at !== undefined) flushMessages(at);
    if (event.type === 'tool.call') {
      if (
        event.presentation !== undefined &&
        TRANSCRIPT_SUPPRESSED_CARDS.has(event.presentation.card)
      )
        continue;
      into.push({
        kind: 'tool',
        key: event.callId,
        tool: {
          callId: event.callId,
          name: event.name,
          argsText: preview(event.argsJson, ARGS_PREVIEW_LIMIT),
          argsFull: event.argsJson,
          status: 'running',
          callView: event.presentation as ToolRow['callView'],
          startedAt: event.time,
        },
      });
      continue;
    }
    if (event.type === 'tool.result') {
      let row: Extract<TranscriptLeaf, { kind: 'tool' }> | undefined;
      for (let i = into.length - 1; i >= 0; i -= 1) {
        const leaf = into[i]!;
        if (leaf.kind === 'tool' && leaf.tool.callId === event.callId) {
          row = leaf;
          break;
        }
      }
      if (row === undefined) {
        page.orphans?.set(event.callId, event);
        continue;
      }
      applyToolResult(row.tool, event);
      continue;
    }
    if (event.type === 'assistant.message') {
      for (const block of event.blocks) {
        if (block.type === 'reasoning') {
          const last = into.at(-1);
          if (last !== undefined && last.kind === 'thinking' && last.key === event.anchor)
            last.text = last.text === '' ? (block.text ?? '') : `${last.text}\n${block.text ?? ''}`;
          else into.push({ kind: 'thinking', key: event.anchor, text: block.text ?? '' });
          continue;
        }
        if (block.type === 'reasoning-tokens' || block.type === 'reasoning-signature') {
          into.push({
            kind: 'thinking-unavailable',
            key: `${event.anchor}:ua`,
            tokens:
              block.type === 'reasoning-tokens' && Number.isFinite(Number(block.text))
                ? Number(block.text)
                : undefined,
          });
          continue;
        }
        if (block.type === 'text') {
          const last = into.at(-1);
          if (last !== undefined && last.kind === 'text' && last.key === event.anchor)
            last.text = `${last.text}\n${block.text ?? ''}`;
          else into.push({ kind: 'text', key: event.anchor, text: block.text ?? '' });
        }
      }
    }
  }
  flushMessages(Number.POSITIVE_INFINITY);
  return from;
}

const eventTime = (event: AgentEvent): number | undefined =>
  event.type === 'tool.call' || event.type === 'tool.result' || event.type === 'assistant.message'
    ? event.time
    : undefined;

/** 转录页面的加载状态。`ready` 在较新页面重载（落定）
   *  以及较旧窗口前插期间保留其行。 */
type TranscriptState =
  { status: 'idle' } | { status: 'loading' } | { status: 'unavailable' } | ReadyTranscript;

/** 已加载的转录。`messagesFrom` 是已放置代理消息的
 *  起始位置（下一个更旧页面取它之前的内容）；`orphanResults`
 *  是已加载页面上其调用尚在未加载页面的结果。 */
interface ReadyTranscript {
  readonly status: 'ready';
  readonly agentId: string;
  readonly leaves: TranscriptLeaf[];
  readonly parentAgentId: string | null;
  readonly hasOlder: boolean;
  readonly skippedFromStart: number;
  /** 当来源未暴露计数时使用的原生不透明分页游标。 */
  readonly sourceCursor?: string;
  readonly loadingOlder: boolean;
  readonly messagesFrom: number;
  readonly orphanResults: ReadonlyMap<string, ToolResultEvent>;
}

/** 子节点 transcript 的最新页，已折叠。 */
function foldNewestPage(
  agentId: string,
  page: SubagentTranscriptView,
  messages: readonly AgentMessageView[],
): ReadyTranscript {
  const leaves: TranscriptLeaf[] = [];
  const orphans = new Map<string, ToolResultEvent>();
  const messagesFrom = foldTranscriptLeaves(page.events, leaves, messages, {
    olderPagesRemain: page.hasOlder,
    orphans,
  });
  // 最新一页本身可能重复一个锚点（同一……的文本、工具、文本
  // 消息）：其行从一开始就带有唯一的渲染键。
  return {
    status: 'ready',
    agentId,
    leaves: uniqueRenderKeys(leaves),
    parentAgentId: page.parentAgentId,
    hasOlder: page.hasOlder,
    skippedFromStart: page.skippedFromStart,
    ...(page.sourceCursor === undefined ? {} : { sourceCursor: page.sourceCursor }),
    loadingOlder: false,
    messagesFrom,
    orphanResults: orphans,
  };
}

/** 折叠到已加载转录前方的一个更旧页面：其代理
 *  消息位于已加载区间之前，较新页面为其调用
 *  保留的结果用于结算这些调用的卡片。 */
function foldOlderPage(
  current: ReadyTranscript,
  page: SubagentTranscriptView,
  messages: readonly AgentMessageView[],
): ReadyTranscript {
  const fresh: TranscriptLeaf[] = [];
  const orphans = new Map<string, ToolResultEvent>();
  const messagesFrom = foldTranscriptLeaves(page.events, fresh, messages, {
    olderPagesRemain: page.hasOlder,
    before: current.messagesFrom,
    orphans,
  });
  const carried = new Map(current.orphanResults);
  for (const leaf of fresh) {
    if (leaf.kind !== 'tool') continue;
    const result = carried.get(leaf.tool.callId);
    if (result === undefined) continue;
    applyToolResult(leaf.tool, result);
    carried.delete(leaf.tool.callId);
  }
  for (const [callId, result] of orphans) carried.set(callId, result);
  const { sourceCursor: previousCursor, ...previous } = current;
  return {
    ...previous,
    leaves: prependOlderLeaves(fresh, current.leaves),
    hasOlder: page.hasOlder,
    skippedFromStart: page.skippedFromStart,
    ...(page.sourceCursor === undefined ? {} : { sourceCursor: page.sourceCursor }),
    loadingOlder: false,
    messagesFrom,
    orphanResults: carried,
  };
}

/** 一个加载更早消息的窗口（消息数；与后端最新一页一致）。 */
export const TRANSCRIPT_OLDER_CHUNK = 400;

/** 两个存储（channel/activity.ts 和
 *  view/subagents.ts）保留的输出窗口：此大小的尾部是一个窗口，
 *  当没有转录来源能显示其余内容时，输出页面会说明这一点。 */
export const OUTPUT_WINDOW_CAP = 160;

/** 转录页在历史下方渲染的实时尾行。 */
type LiveLeaf = { kind: 'live'; line: SubagentOutputLine };

/** 渲染键必须在每行唯一：存储按条目分块的拆分可能
 *  在一页内重复同一个锚点（一条消息中的文本、工具和另一段文本），
 *  因此重复的键会获得序号后缀；叶子绝不会
 *  因为键而被丢弃。首次出现保留其键，后续的
 *  则被复制。 */
function uniqueRenderKeys(leaves: readonly TranscriptLeaf[]): TranscriptLeaf[] {
  const seen = new Map<string, number>();
  return leaves.map((leaf) => {
    const n = seen.get(leaf.key) ?? 0;
    seen.set(leaf.key, n + 1);
    return n === 0 ? leaf : { ...leaf, key: `${leaf.key}#${n + 1}` };
  });
}

/** 前置一个更早分页的已折叠叶子。存储会把一条 API 消息拆成
 *  共享锚点的按块条目，因此一个块只能在分页边界处被切开：
 *  更早分页的最后一个叶子与当前列表的第一个叶子。当二者共享 key 且
 *  text/thinking 类型相同时会合并（折叠已经合并了
 *  分页内所有连续项）。其他每个叶子都按更早分页的顺序保留
 *  自己的行：同一 key 下不同类型会保留，一条消息两个
 *  文本部分之间的工具会留在它们之间。不会修改任何当前叶子。 */
function prependOlderLeaves(
  fresh: readonly TranscriptLeaf[],
  current: readonly TranscriptLeaf[],
): TranscriptLeaf[] {
  let older: readonly TranscriptLeaf[] = fresh;
  let head = current;
  const last = fresh.at(-1);
  const first = current[0];
  if (
    last !== undefined &&
    first !== undefined &&
    (first.kind === 'text' || first.kind === 'thinking') &&
    first.kind === last.kind &&
    first.key === last.key
  ) {
    // 同一消息的同类边界块：一个连续块
    // 分页切片处——较早的文本在前，按写入顺序排列。
    head = [{ ...first, text: `${last.text}\n${first.text}` }, ...current.slice(1)];
    older = fresh.slice(0, -1);
  }
  return uniqueRenderKeys([...older, ...head]);
}

const capLike = (line: string): string => (line.length > 400 ? `${line.slice(0, 400)}...` : line);

/** 将通道的实时窗口合并进已折叠的历史：工具记录
 *  按调用 id 配对（磁盘尚未记录结果时，实时状态/预览优先；
 *  历史从未见过的调用会作为实时记录追加），
 *  已加载历史已经绘制的文本/思考尾部行会被抑制——
 *  已结算块的行在两侧完全相同——因此历史与实时
 *  既不会重复一行，也不会丢掉尾部。 */
export function mergeLiveWindow(
  leaves: readonly TranscriptLeaf[],
  subagent: SubagentState,
  hasHistory: boolean,
): (TranscriptLeaf | LiveLeaf)[] {
  const rows: (TranscriptLeaf | LiveLeaf)[] = [...leaves];
  subagent.toolCalls.forEach((call, callIndex) => {
    let at = -1;
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const row = rows[i]!;
      if (row.kind === 'tool' && row.tool.callId === call.id) {
        at = i;
        break;
      }
    }
    if (at >= 0) {
      const leaf = rows[at] as Extract<TranscriptLeaf, { kind: 'tool' }>;
      // 一份副本：历史叶子是转录状态，在……时再次读取
      // 每次渲染 —— 实时状态仅在此处覆盖它们。
      if (leaf.tool.status === 'running' && call.status !== 'running') {
        rows[at] = {
          ...leaf,
          tool: {
            ...leaf.tool,
            status: call.status === 'failed' ? 'error' : 'ok',
            errorText: call.error,
            resultText: call.resultPreview,
            ...(call.endedAt !== undefined
              ? { durationMs: Math.max(0, call.endedAt - leaf.tool.startedAt) }
              : {}),
          },
        };
      }
      return;
    }
    rows.push({
      kind: 'tool',
      key: call.id ?? `live-call-${callIndex}`,
      tool: {
        callId: call.id ?? call.name,
        name: call.name,
        argsText: call.argsPreview ?? '',
        status: call.status === 'failed' ? 'error' : call.status === 'running' ? 'running' : 'ok',
        startedAt: call.startedAt,
        ...(call.endedAt !== undefined
          ? { durationMs: Math.max(0, call.endedAt - call.startedAt) }
          : {}),
        ...(call.resultPreview !== undefined ? { resultText: call.resultPreview } : {}),
        ...(call.error !== undefined ? { errorText: call.error } : {}),
      },
    });
  });
  if (!hasHistory) {
    for (const line of subagent.outputEvents) rows.push({ kind: 'live', line });
    return rows;
  }
  const seen = new Set<string>();
  for (const leaf of leaves) {
    if (leaf.kind !== 'text' && leaf.kind !== 'thinking') continue;
    for (const line of leaf.text.split('\n')) if (line.trim() !== '') seen.add(capLike(line));
  }
  for (const line of subagent.outputEvents) {
    if (line.text.trim() !== '' && seen.has(capLike(line.text))) continue;
    rows.push({ kind: 'live', line });
  }
  return rows;
}

export type TranscriptLoader = (
  agentId: string,
  window?: SubagentTranscriptWindow,
) => Promise<SubagentTranscriptView | null>;

/**
 * 单个子代理的分页历史：在 `active` 时加载最新页，
 * 在 `reloadKey` 变化时重新加载一次（结算使磁盘副本成为最终版本），
 * 并按需在前面添加更早的窗口。
 *
 * 加载器和消息流经由 ref 传递：channel UI 代理每次读取都会生成新的加载器，
 * 而重新加载必须以发生变化的内容（子代理、激活、结算）为键，
 * 而不是以不断变化的身份为键。当请求旧窗口所依据的状态已不存在
 * （视图切换到另一个代理，或重新加载把最新页移到了它下面）时，
 * 该旧窗口被丢弃。
 */
export function useSubagentTranscript(
  loadTranscript: TranscriptLoader | undefined,
  agentId: string,
  active: boolean,
  reloadKey: unknown,
  messages: readonly AgentMessageView[],
): { readonly transcript: TranscriptState; loadOlder(): void } {
  const [transcript, setTranscript] = React.useState<TranscriptState>({ status: 'idle' });
  const loaderRef = React.useRef(loadTranscript);
  loaderRef.current = loadTranscript;
  const messagesRef = React.useRef(messages);
  messagesRef.current = messages;
  React.useEffect(() => {
    const load = loaderRef.current;
    if (!active || load === undefined) return;
    let alive = true;
    setTranscript((prev) =>
      prev.status === 'ready' && prev.agentId === agentId ? prev : { status: 'loading' },
    );
    load(agentId).then(
      (loaded) => {
        if (!alive) return;
        setTranscript(
          loaded === null
            ? { status: 'unavailable' }
            : foldNewestPage(agentId, loaded, messagesRef.current),
        );
      },
      () => {
        if (alive) setTranscript({ status: 'unavailable' });
      },
    );
    return () => {
      alive = false;
    };
  }, [active, agentId, reloadKey]);

  const loadOlder = (): void => {
    const load = loaderRef.current;
    if (
      transcript.status !== 'ready' ||
      !transcript.hasOlder ||
      transcript.loadingOlder ||
      load === undefined
    )
      return;
    const requestedFor = transcript;
    const count =
      requestedFor.sourceCursor === undefined
        ? Math.min(TRANSCRIPT_OLDER_CHUNK, requestedFor.skippedFromStart)
        : TRANSCRIPT_OLDER_CHUNK;
    setTranscript((prev) => (prev === requestedFor ? { ...prev, loadingOlder: true } : prev));
    const current = (prev: TranscriptState): prev is ReadyTranscript =>
      prev.status === 'ready' &&
      prev.agentId === requestedFor.agentId &&
      prev.skippedFromStart === requestedFor.skippedFromStart &&
      prev.sourceCursor === requestedFor.sourceCursor;
    load(requestedFor.agentId, {
      count,
      skipFromStart: requestedFor.skippedFromStart,
      ...(requestedFor.sourceCursor === undefined
        ? {}
        : { sourceCursor: requestedFor.sourceCursor }),
    }).then(
      (older) => {
        setTranscript((prev) => {
          if (!current(prev)) return prev;
          if (older === null) return { ...prev, loadingOlder: false };
          return foldOlderPage(prev, older, messagesRef.current);
        });
      },
      () => {
        setTranscript((prev) => (current(prev) ? { ...prev, loadingOlder: false } : prev));
      },
    );
  };

  return { transcript, loadOlder };
}
