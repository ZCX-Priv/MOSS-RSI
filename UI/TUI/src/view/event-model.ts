// UI/TUI/src/view/event-model.ts
// MOSS → AgentEvent 翻译器：把 MOSS 的 WS 事件与会话历史映射成 MOSS-TUI 的
// 后端中立事件词汇表，从而原样复用 view/projection 的视图折叠。
import { readFile } from 'node:fs/promises';

import type { TranscriptImage } from './contracts/channel-view';
import type { AgentEvent, TurnEndReason } from './contracts/events';
import { sanitizeToolLine, sanitizeToolText } from '../channel/sanitize';
import type { MossAgentEvent, MossMessage } from '../api/protocol';

/** 一次翻译产出：事件 + 帧紧迫度。 */
interface Translated {
  readonly events: readonly AgentEvent[];
  readonly wake: 'sync' | 'frame' | 'none';
}

const EMPTY: Translated = { events: [], wake: 'none' };

/** 把本地附件路径包成可懒加载的转录图片。 */
function imageRefOf(path: string, index: number): TranscriptImage {
  return {
    id: `moss-img-${index}-${path}`,
    width: 0,
    height: 0,
    name: path.split(/[\\/]/).pop() ?? path,
    path,
    pathIsOriginal: true,
    async read(): Promise<Uint8Array> {
      return new Uint8Array(await readFile(path));
    },
  };
}

/** 文本块。 */
function textBlocks(text: string): readonly { readonly type: 'text'; readonly text: string }[] {
  return text === '' ? [] : [{ type: 'text', text }];
}

/**
 * 把后端 ToolResult.content 还原为展示文本。
 * MOSS 后端的 result.content 是 `{type:'text',text}[]`（见 tools/types.ts）；
 * 直接 JSON.stringify 会把换行/引号转义成字面量 `\n` / `\"`，整段内容变成一行
 * JSON 乱码。与 engine.ts 的 resultText 同口径：文本块按换行拼接，图片块转为
 * `[image: mime]` 占位（WS 推送前后端通常已把图片转成文本占位）。
 */
function toolResultText(result: { content?: unknown }): string {
  const content = result.content;
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) {
    return content === undefined || content === null ? '' : JSON.stringify(content);
  }
  return content
    .map((part: unknown): string => {
      if (typeof part === 'string') return part;
      if (part === null || typeof part !== 'object') return '';
      const block = part as { type?: unknown; text?: unknown; source?: { mimeType?: unknown } };
      if (block.type === 'text' && typeof block.text === 'string') return block.text;
      if (block.type === 'image') {
        const mime = typeof block.source?.mimeType === 'string' ? block.source.mimeType : 'unknown';
        return `[image: ${mime}]`;
      }
      return '';
    })
    .filter((part) => part !== '')
    .join('\n');
}

/** 统一时间戳解析。 */
function timeOf(value: string | undefined, fallback: number): number {
  if (value === undefined) return fallback;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

/** 递归清洗提问结构里的字符串（问题/选项文本来自模型/后端，可能带乱码）。 */
function sanitizeQuestionValues(value: unknown): unknown {
  if (typeof value === 'string') return sanitizeToolLine(value);
  if (Array.isArray(value)) return value.map(sanitizeQuestionValues);
  if (typeof value === 'object' && value !== null) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) out[key] = sanitizeQuestionValues(item);
    return out;
  }
  return value;
}

/** 命令注入块哨兵（与 WebUI `inject-block.ts` 同一格式）。 */
const INJECT_SENTINEL = '<<<MOSS-INJECT>>>';

/**
 * 剥离尾部命令注入块（模板正文只给模型看，界面只显示用户原文）。
 * 与 WebUI 同口径：块尾部锚定，取最后一个哨兵行之前的内容。
 */
export function stripInjectBlock(content: string): string {
  if (typeof content !== 'string' || content === '') return content;
  const marker = `\n\n${INJECT_SENTINEL}\n`;
  const index = content.lastIndexOf(marker);
  if (index >= 0) return content.slice(0, index);
  if (content.startsWith(`${INJECT_SENTINEL}\n`)) return '';
  return content;
}

/**
 * 历史消息占用的 turn 数量（与 {@link translateHistory} 的编号规则一致：每条
 * user 消息推进一个 turn）。resume 之后必须把实时翻译器的 turn 基数对齐到该值，
 * 否则新回复的 (turn=1, step=1) 会命中历史重放留在投影里的 assistant 行。
 * @param messages - MOSS 会话历史消息。
 * @returns 历史已使用的最大 turn 编号（无消息时为 0）。
 */
export function countHistoryTurns(messages: readonly MossMessage[]): number {
  let turn = 0;
  for (const message of messages) {
    if (message.role === 'user') turn++;
  }
  return turn;
}

/** MOSS 会话历史 → 重放事件。 */
export function translateHistory(messages: readonly MossMessage[], now = Date.now()): AgentEvent[] {
  const events: AgentEvent[] = [];
  let seq = 0;
  let turn = 0;
  const callArgs = new Map<string, string>();
  messages.forEach((message, index) => {
    const time = timeOf(message.timestamp, now);
    if (message.role === 'user') {
      turn++;
      const id = message.clientMessageId ?? `moss-u-${index}`;
      const visibleText = stripInjectBlock(message.content);
      events.push({
        type: 'user.message',
        id,
        anchor: `moss:${index}`,
        seq,
        turn,
        time,
        source: 'user',
        text: visibleText,
        blocks: textBlocks(visibleText),
        images: (message.attachments ?? []).map((path, i) => imageRefOf(path, i)),
      });
      seq++;
      if (message.todoSnapshot !== undefined) {
        events.push({ type: 'todo.write', items: message.todoSnapshot as never });
      }
      return;
    }
    if (message.role === 'assistant') {
      const blocks: { type: string; text?: string }[] = [];
      if (message.thinking !== undefined && message.thinking !== '') {
        blocks.push({ type: 'reasoning', text: message.thinking });
      }
      if (message.content !== '') blocks.push({ type: 'text', text: message.content });
      events.push({
        type: 'assistant.message',
        seq,
        anchor: `moss:${index}`,
        turn,
        step: 1,
        attemptId: `moss-hist-${index}`,
        time,
        blocks,
        images: (message.images ?? []).map((path, i) => imageRefOf(path, i)),
        canonical: true,
      });
      seq++;
      for (const [j, call] of (message.toolCalls ?? []).entries()) {
        callArgs.set(call.id, call.arguments);
        events.push({
          type: 'tool.call',
          seq,
          anchor: `moss:${index}`,
          turn,
          step: 2 + j,
          callId: call.id,
          name: call.name,
          // 与实时链路一致：历史工具参数也可能带乱码/控制字符，渲染前清洗。
          argsJson: sanitizeToolText(call.arguments),
          time,
        });
        seq++;
      }
      if (message.todoSnapshot !== undefined) {
        events.push({ type: 'todo.write', items: message.todoSnapshot as never });
      }
      return;
    }
    if (message.role === 'tool') {
      const callId = message.toolCallId ?? '';
      // 历史工具输出同样走渲染前清洗（乱码字节/ANSI/零宽组合符不得进入布局）。
      const toolText = sanitizeToolText(message.content);
      events.push({
        type: 'tool.result',
        seq,
        turn,
        step: 2,
        callId,
        isError: message.isError === true,
        time,
        content: textBlocks(toolText),
        text: toolText,
        ...(message.isError === true ? { errorText: toolText } : {}),
        images: (message.images ?? []).map((path, i) => imageRefOf(path, i)),
        structured: message.metadata,
      });
      seq++;
    }
  });
  return events;
}

/** 单条 MOSS 实时事件 → AgentEvent。 */
export class MossLiveTranslator {
  private turn = 0;
  private step = 0;
  private seq = 1_000_000;
  private messageId: string | undefined;
  private attemptId: string | undefined;
  private text = '';
  private thinking = '';
  private readonly toolArgs = new Map<string, string>();
  /** 当前是否有本轮 live turn 在进行（beginTurn 置位，done/error/reset 清除）。 */
  private turnActive = false;

  reset(): void {
    this.turn = 0;
    this.step = 0;
    this.seq = 1_000_000;
    this.messageId = undefined;
    this.attemptId = undefined;
    this.text = '';
    this.thinking = '';
    this.toolArgs.clear();
    this.turnActive = false;
  }

  /** 当前 live turn 是否仍活跃。 */
  isTurnActive(): boolean {
    return this.turnActive;
  }

  /**
   * 对齐 turn 基数（会话恢复后调用）：历史重放占用了 1..N，实时翻译从 N+1 开始。
   * 调用前应先 `reset()`，这里只调整计数起点，不触碰其他状态。
   * @param turn - 历史已使用的最大 turn 编号。
   */
  setTurnBase(turn: number): void {
    this.turn = turn;
  }

  /** 丢弃当前活跃 turn 的翻译状态但不产生事件（发送失败/旧外部 run 收尾用）。 */
  abortTurn(): void {
    this.step = 0;
    this.messageId = undefined;
    this.attemptId = undefined;
    this.text = '';
    this.thinking = '';
    this.toolArgs.clear();
    this.turnActive = false;
  }

  /**
   * 新的一轮用户提交：推进 turn，并返回对应的 `turn.start` AgentEvent，
   * 供 channel 立即应用到共享投影（投影据此把 working/turnStart/spinnerMode
   * 置为运行态；否则首条流式事件会把运行态覆盖回 idle）。
   */
  beginTurn(time = Date.now()): AgentEvent {
    this.turn++;
    this.step = 0;
    this.messageId = undefined;
    this.attemptId = undefined;
    this.text = '';
    this.thinking = '';
    this.toolArgs.clear();
    this.turnActive = true;
    return {
      type: 'turn.start',
      turn: this.turn,
      origin: 'user',
      time,
    };
  }

  /** 翻译一条实时事件。 */
  translate(event: MossAgentEvent): Translated {
    const time = Date.now();
    switch (event.type) {
      case 'user-message': {
        const content = stripInjectBlock(typeof event.content === 'string' ? event.content : '');
        const attachments = Array.isArray(event.attachments) ? (event.attachments as string[]) : [];
        return {
          wake: 'sync',
          events: [
            {
              type: 'user.message',
              id:
                typeof event.clientMessageId === 'string'
                  ? event.clientMessageId
                  : `moss-live-${this.seq}`,
              anchor: `moss-live:${this.seq}`,
              seq: this.seq++,
              turn: this.turn,
              time: timeOf(typeof event.timestamp === 'string' ? event.timestamp : undefined, time),
              source: 'user',
              text: content,
              blocks: textBlocks(content),
              images: attachments.map((path, i) => imageRefOf(path, i)),
            },
          ],
        };
      }
      case 'assistant-text': {
        const messageId =
          typeof event.messageId === 'string' ? event.messageId : `moss-msg-${this.turn}`;
        const delta = typeof event.text === 'string' ? event.text : '';
        const start = this.ensureAttempt(messageId, time);
        this.text += delta;
        return start === undefined
          ? { wake: 'frame', events: [this.textDelta(delta, time)] }
          : { wake: 'frame', events: [...start, this.textDelta(delta, time)] };
      }
      case 'assistant-thinking': {
        const messageId =
          typeof event.messageId === 'string' ? event.messageId : `moss-msg-${this.turn}`;
        const delta = typeof event.text === 'string' ? event.text : '';
        const start = this.ensureAttempt(messageId, time);
        this.thinking += delta;
        const deltaEvent: AgentEvent = {
          type: 'assistant.delta',
          attemptId: this.attemptId ?? `moss-attempt-${this.turn}`,
          index: this.thinking.length - delta.length,
          time,
          delta: { kind: 'reasoning', text: delta },
        };
        return start === undefined
          ? { wake: 'frame', events: [deltaEvent] }
          : { wake: 'frame', events: [...start, deltaEvent] };
      }
      case 'tool-call-start': {
        const callId = String(event.toolCallId ?? '');
        // 工具参数可能带乱码字节（替换符+组合符、控制字符），在进入投影前清洗，
        // 避免脏字节进入渲染链/高度缓存（ANSI 也会被当作样式解析）。
        // 后端流式 start 的 args 是空字符串（随后由 tool-call-delta 增量补齐）：
        // 字符串参数保持原样，只有对象参数才序列化，避免空串变成 `""`。
        const args =
          event.args === undefined
            ? ''
            : sanitizeToolText(
                typeof event.args === 'string' ? event.args : JSON.stringify(event.args),
              );
        this.toolArgs.set(callId, args);
        this.step++;
        return {
          wake: 'sync',
          events: [
            {
              type: 'tool.call',
              seq: this.seq++,
              turn: this.turn,
              step: this.step,
              callId,
              name: String(event.toolName ?? 'tool'),
              argsJson: args,
              time,
            },
          ],
        };
      }
      case 'tool-call-delta': {
        const callId = String(event.toolCallId ?? '');
        const delta = String(event.argumentsDelta ?? '');
        const next = (this.toolArgs.get(callId) ?? '') + delta;
        this.toolArgs.set(callId, next);
        return {
          wake: 'frame',
          events: [
            {
              type: 'assistant.delta',
              attemptId: this.attemptId ?? `moss-attempt-${this.turn}`,
              index: next.length - delta.length,
              time,
              delta: { kind: 'tool-args', callId, partialJson: delta },
            },
          ],
        };
      }
      case 'tool-call-executing':
        return {
          wake: 'sync',
          events: [{ type: 'tool.progress', callId: String(event.toolCallId ?? ''), elapsedMs: 0 }],
        };
      case 'tool-call-end': {
        const callId = String(event.toolCallId ?? '');
        const result = (event.result ?? {}) as {
          content?: unknown;
          isError?: boolean;
          metadata?: Record<string, unknown>;
          images?: string[];
        };
        const rawText = toolResultText(result);
        // 进程输出（PowerShell stderr 等）可能含 GBK/UTF-8 乱码与控制字符：
        // 渲染前统一清洗，防止零宽/组合字符在 ConPTY 中打乱行列。
        const text = sanitizeToolText(rawText);
        const isError = result.isError === true;
        this.step++;
        return {
          wake: 'sync',
          events: [
            {
              type: 'tool.result',
              seq: this.seq++,
              turn: this.turn,
              step: this.step,
              callId,
              isError,
              time,
              content: textBlocks(text),
              text,
              ...(isError ? { errorText: text } : {}),
              images: (result.images ?? []).map((path, i) => imageRefOf(path, i)),
              structured: result.metadata,
            },
          ],
        };
      }
      case 'ask': {
        const questions = Array.isArray(event.questions)
          ? (sanitizeQuestionValues(event.questions) as never[])
          : [];
        return {
          wake: 'sync',
          events: [
            {
              type: 'question.request',
              request: {
                requestId: String(event.toolCallId ?? ''),
                callId: String(event.toolCallId ?? ''),
                questions: questions as never,
              },
            },
          ],
        };
      }
      case 'ask-timeout':
        return {
          wake: 'sync',
          events: [{ type: 'question.settled', requestId: String(event.toolCallId ?? '') }],
        };
      case 'confirm-required': {
        const toolCallId = String(event.toolCallId ?? '');
        return {
          wake: 'sync',
          events: [
            {
              type: 'permission.request',
              request: {
                requestId: toolCallId,
                callId: toolCallId,
                toolName: String(event.toolName ?? ''),
                title:
                  typeof event.question === 'string' ? sanitizeToolLine(event.question) : undefined,
                description:
                  typeof event.ruleSuggestion === 'string'
                    ? sanitizeToolLine(event.ruleSuggestion)
                    : undefined,
                options: [
                  { id: 'allow-once', kind: 'allow-once' },
                  { id: 'allow-always', kind: 'allow-always' },
                  { id: 'reject', kind: 'reject' },
                ],
              },
            },
          ],
        };
      }
      case 'confirm-cancel':
        return {
          wake: 'sync',
          events: [
            {
              type: 'permission.settled',
              requestId: String(event.toolCallId ?? ''),
              outcome: 'cancelled',
            },
          ],
        };
      case 'run-phase': {
        const phase = event.phase === 'selecting-model' ? 'selecting-model' : 'responding';
        return {
          wake: 'sync',
          events: [
            {
              type: 'notice',
              level: 'info',
              text: phase === 'selecting-model' ? 'selecting-model' : 'responding',
              key: 'run-phase',
            },
          ],
        };
      }
      case 'done': {
        const finishReason = String(event.finishReason ?? 'stop');
        const reason: TurnEndReason =
          finishReason === 'aborted'
            ? { kind: 'aborted' }
            : finishReason === 'error'
              ? { kind: 'error', message: 'error' }
              : { kind: 'completed' };
        this.turnActive = false;
        return {
          wake: 'sync',
          events: [
            ...this.closeAttempt(),
            {
              type: 'turn.end',
              turn: this.turn,
              reason,
              time,
            },
          ],
        };
      }
      case 'error': {
        const message = String(event.message ?? 'error');
        this.turnActive = false;
        return {
          wake: 'sync',
          events: [
            ...this.closeAttempt(),
            { type: 'turn.end', turn: this.turn, reason: { kind: 'error', message }, time },
            { type: 'notice', level: 'error', text: message },
          ],
        };
      }
      case 'stats-updated':
        return EMPTY;
      default:
        return EMPTY;
    }
  }

  private ensureAttempt(messageId: string, time: number): AgentEvent[] | undefined {
    if (this.messageId === messageId && this.attemptId !== undefined) return undefined;
    this.messageId = messageId;
    this.attemptId = `moss-attempt-${this.turn}-${this.seq}`;
    this.seq++;
    this.step++;
    return [
      {
        type: 'assistant.attempt.start',
        attemptId: this.attemptId,
        turn: this.turn,
        step: this.step,
        firstTokenTime: time,
      },
    ];
  }

  private textDelta(delta: string, time: number): AgentEvent {
    return {
      type: 'assistant.delta',
      attemptId: this.attemptId ?? `moss-attempt-${this.turn}`,
      index: this.text.length - delta.length,
      time,
      delta: { kind: 'text', text: delta },
    };
  }

  private closeAttempt(): AgentEvent[] {
    if (this.attemptId === undefined) return [];
    const attemptId = this.attemptId;
    const blocks: { type: string; text?: string }[] = [];
    if (this.thinking !== '') blocks.push({ type: 'reasoning', text: this.thinking });
    if (this.text !== '') blocks.push({ type: 'text', text: this.text });
    this.attemptId = undefined;
    this.messageId = undefined;
    return [
      { type: 'assistant.attempt.end', attemptId, outcome: 'committed' },
      {
        type: 'assistant.message',
        seq: this.seq++,
        anchor: `moss-live:${this.seq}`,
        turn: this.turn,
        step: this.step,
        attemptId,
        time: Date.now(),
        blocks,
        canonical: true,
      },
    ];
  }
}
