// src/modules/server/ws-handler.ts
// WebSocket 消息分发：处理前端 WS 消息，转发 Agent 事件到客户端。

import { release } from 'node:os';

import { ErrorCode } from '../../core/error-codes';
import { t } from '../../core/i18n';
import type { Environment, Logger, ServiceRegistry } from '../../core/types';
import { ServiceNames } from '../../core/types';
import type { AutomationService } from '../automation';
import type {
  AgentEngine,
  AgentEvent,
  GuidanceMessage,
  InterpreterKind,
  TerminalService,
} from '../contracts';
import { SYSTEM_SCOPE } from '../filesys/roots';
import type { ModelArchiveService } from '../model-archive/types';
import { type InsightEvent, type InsightKind, runInsightDiagnose } from './insight-diagnose';
import type { WSConnection, WSMessage, WSMessageHandler } from './types';
import { VoiceSessionHost } from './voice-session-host';

/** 从语音指令 payload 读取可选 modelId（缺省用服务端默认模型） */
function readVoiceModelId(msg: WSMessage): string | undefined {
  const payload = (msg as { payload?: { modelId?: unknown } }).payload;
  return typeof payload?.modelId === 'string' && payload.modelId ? payload.modelId : undefined;
}

interface ConnectionState {
  conn: WSConnection;
  /** 最近一次订阅/操作的 session（兼容展示语义；事件投递以下方 subscribedSessions 为准） */
  sessionId?: string;
  /** 该连接订阅的全部 session：agent 事件按 sessionId 路由到所有订阅连接 */
  subscribedSessions: Set<string>;
  /** 慢客户端保护：当前统计窗口的起始时刻与已发送字节数 */
  bytesWindowStart: number;
  bytesSent: number;
  /** 持续背压起始时刻（0 = 当前无背压）：仅持续超过阈值才主动断开，避免输出高峰误杀连接 */
  backpressureSince: number;
  /** 该连接发起的模型建档请求（连接断开时一并取消，避免无人接收仍消耗 token） */
  archiveRequests: Set<string>;
}

/**
 * 高频流式事件合帧器：assistant-text / assistant-thinking / tool-call-delta
 * 按 key 拼接缓冲，30ms 定时冲刷（消息量从每 token 一条降到每秒 ~33 条）。
 * 保序：任何非缓冲事件发送前先 flush（见 WsHandler.sendEvent）；
 * 前端 useWebSocket 对这些类型为字符串累加语义，合帧天然兼容。
 */
const BATCH_INTERVAL_MS = 30;
/** 单 key 拼接上限：超过立即 flush（防极端大文本滞留缓冲） */
const BATCH_MAX_CHARS = 256 * 1024;

interface BatchedEvent {
  type:
    'assistant-text' | 'assistant-thinking' | 'assistant-thinking-translation' | 'tool-call-delta';
  sessionId: string;
  runId?: string;
  /** 本轮流式消息 id：合帧只能在「同一轮」内进行（跨轮 offset 空间重置，禁止合并） */
  messageId?: string;
  /** 合帧后首个分片的起始偏移（保持 offset 语义：合并块 = content[offset, total)） */
  offset?: number;
  /** 合帧后最后分片的累计长度 */
  total?: number;
  /** assistant-text / assistant-thinking 拼接文本 */
  text?: string;
  /** tool-call-delta 专属 */
  toolCallId?: string;
  argumentsDelta?: string;
}

class EventBatcher {
  private readonly buffer = new Map<string, BatchedEvent>();
  private timer: ReturnType<typeof setTimeout> | null = null;
  private readonly flushOut: (msg: Record<string, unknown>) => void;

  constructor(flushOut: (msg: Record<string, unknown>) => void) {
    this.flushOut = flushOut;
  }

  isBatchable(type: string): boolean {
    return (
      type === 'assistant-text' ||
      type === 'assistant-thinking' ||
      type === 'assistant-thinking-translation' ||
      type === 'tool-call-delta'
    );
  }

  /** 缓冲一条高频事件（同 key 且同轮拼接 text / argumentsDelta，保留首尾 offset） */
  push(msg: { type: string; sessionId: string; payload: Record<string, unknown> }): void {
    const p = msg.payload;
    const runId = typeof p.runId === 'string' ? p.runId : undefined;
    const messageId = typeof p.messageId === 'string' ? p.messageId : undefined;
    const offset = typeof p.offset === 'number' ? p.offset : undefined;
    const total = typeof p.total === 'number' ? p.total : undefined;
    if (msg.type === 'tool-call-delta') {
      const toolCallId = String(p.toolCallId ?? '');
      const key = `${msg.sessionId}|d|${toolCallId}`;
      const delta = String(p.argumentsDelta ?? '');
      const existing = this.buffer.get(key);
      if (existing && existing.runId === runId && existing.messageId === messageId) {
        existing.argumentsDelta = (existing.argumentsDelta ?? '') + delta;
        if (total !== undefined) existing.total = total;
      } else {
        // 同 key 但轮次/run 不同（打断竞态 / 跨轮 30ms 窗口）：
        // 先冲刷旧条目再缓冲新条目——直接 set 覆盖会把旧分片**静默丢弃**，
        // 前端出现缺口后所有后续分片被按重复丢弃（回复终止的传输侧根因）。
        if (existing) this.flush();
        this.buffer.set(key, {
          type: 'tool-call-delta',
          sessionId: msg.sessionId,
          runId,
          messageId,
          offset,
          total,
          toolCallId,
          argumentsDelta: delta,
        });
      }
    } else {
      // 't' = 文本，'k' = 思考，'tr' = 思考翻译
      // （同轮三类文本交替时不互相污染；译文单独成 key，避免与原文混流）
      const kind =
        msg.type === 'assistant-text' ? 't' : msg.type === 'assistant-thinking' ? 'k' : 'tr';
      const key = `${msg.sessionId}|${kind}`;
      const text = String(p.text ?? '');
      const existing = this.buffer.get(key);
      // 合并条件必须含 messageId：同一 run 内跨轮（新一轮 offset 从 0 开始）不可合并，
      // 否则前端会把它当成同一轮的延续，造成文本错位。
      if (existing && existing.runId === runId && existing.messageId === messageId) {
        existing.text = (existing.text ?? '') + text;
        if (total !== undefined) existing.total = total;
      } else {
        // 同 key 但轮次/run 不同：先冲刷旧条目再缓冲，绝不覆盖丢片（理由同上）
        if (existing) this.flush();
        this.buffer.set(key, {
          type: msg.type as BatchedEvent['type'],
          sessionId: msg.sessionId,
          runId,
          messageId,
          offset,
          total,
          text,
        });
      }
    }

    // 超限立即冲刷
    for (const e of this.buffer.values()) {
      if ((e.text ?? e.argumentsDelta ?? '').length > BATCH_MAX_CHARS) {
        this.flush();
        break;
      }
    }

    if (this.timer === null) {
      this.timer = setTimeout(() => {
        this.timer = null;
        this.flush();
      }, BATCH_INTERVAL_MS);
    }
  }

  /**
   * 丢弃某会话的全部缓冲（不发送）。
   * 用户停止/中断时必须调用：否则 30ms 合帧窗口内的残流会在 finally 被 flush 出去，
   * 前端表现为「点了停止，内容还在继续吐」。
   */
  discard(sessionId: string): void {
    for (const key of Array.from(this.buffer.keys())) {
      if (key.startsWith(`${sessionId}|`)) this.buffer.delete(key);
    }
  }

  /** 冲刷全部缓冲（保序：按插入顺序发送） */
  flush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    if (this.buffer.size === 0) return;
    const events = Array.from(this.buffer.values());
    this.buffer.clear();
    for (const e of events) {
      if (e.type === 'tool-call-delta') {
        const delta = e.argumentsDelta ?? '';
        this.flushOut({
          type: 'tool-call-delta',
          sessionId: e.sessionId,
          payload: {
            type: 'tool-call-delta',
            sessionId: e.sessionId,
            toolCallId: e.toolCallId,
            argumentsDelta: delta,
            runId: e.runId,
            messageId: e.messageId,
            offset: e.offset,
            total: e.total ?? (e.offset !== undefined ? e.offset + delta.length : undefined),
          },
        });
      } else {
        const text = e.text ?? '';
        this.flushOut({
          type: e.type,
          sessionId: e.sessionId,
          payload: {
            type: e.type,
            sessionId: e.sessionId,
            text,
            runId: e.runId,
            messageId: e.messageId,
            offset: e.offset,
            total: e.total ?? (e.offset !== undefined ? e.offset + text.length : undefined),
          },
        });
      }
    }
  }
}

export class WsHandler {
  private readonly states = new Map<string, ConnectionState>();
  private readonly messageHandlers: WSMessageHandler[] = [];
  private readonly logger: Logger;
  private readonly services: ServiceRegistry;
  private readonly env: Environment;
  /**
   * 运行中任务：sessionId → AbortController（handler 级，与连接解耦）。
   * WS 断连不再中止任务（弱网闪断/心跳重连曾直接杀死后台任务且前端无从感知——
   * 长程任务「回复/思考/工具调用卡死」的根因）；仅 task.abort 显式中断。
   */
  private readonly activeRuns = new Map<string, AbortController>();
  /** 运行中的 runId（sessionId → runId）：session.subscribe 快照回复用（前端事件隔离对齐） */
  private readonly activeRunIds = new Map<string, string>();
  /**
   * 已被显式中止的 runId（sessionId → 最近 N 个）。
   * abort 之后到达的该 run 事件一律丢弃（除 task.aborted 本身），
   * 避免 engine 收尾/合帧窗口里的残流继续发往前端。
   */
  private readonly abortedRunIds = new Map<string, Set<string>>();
  /** 每个 session 保留的已中止 runId 上限 */
  private static readonly MAX_ABORTED_RUN_IDS = 4;
  /**
   * 终态事件：即使所属 run 已被显式中止也必须送达客户端。
   * 否则「用户停止恰好撞上引导续跑」时，携带 nextRunId 的 task.done 会被
   * isRunAborted 过滤掉，前端永远接不到新 run，表现为永久「响应中」。
   */
  private static readonly TERMINAL_EVENT_TYPES = new Set(['task.aborted', 'task.done', 'error']);
  /** 引导消息数组（可变引用，传给 engine.run；handleTaskGuide 在运行期间向其 push 消息） */
  private readonly guideMessageArrays = new Map<string, GuidanceMessage[]>();
  /** 引导消息对应的 runId 队列（前端为每条引导消息生成 runId，用于新 run 的事件隔离） */
  private readonly guideRunIds = new Map<string, string[]>();
  /**
   * task.stream 幂等：同一身份（clientMessageId 优先，其次 runId）在窗口内重复到达时忽略。
   * 覆盖 WS 重复帧 / 重连补发 / 双击发送：旧实现会 abort 当前 run 后再跑一遍。
   */
  private readonly recentStreamIdentities = new Map<string, { key: string; at: number }>();
  private static readonly STREAM_DEDUPE_WINDOW_MS = 15_000;
  /** 引导消息幂等：同一 session 已受理的 clientMessageId（防重复追加） */
  private readonly recentGuideIds = new Map<string, Set<string>>();
  private readonly batcher: EventBatcher;
  /** 语音会话宿主（每条连接一个流式识别会话） */
  private readonly voiceHost: VoiceSessionHost;
  /** AI 诊断运行中的请求：requestId → AbortController（前端关闭弹窗可取消） */
  private readonly insightRuns = new Map<string, AbortController>();
  /** 模型建档生成中的请求：requestId → AbortController */
  private readonly archiveRuns = new Map<string, AbortController>();

  constructor(services: ServiceRegistry, logger: Logger, env: Environment) {
    this.services = services;
    this.logger = logger;
    this.env = env;
    this.batcher = new EventBatcher((msg) => {
      this.sendToSubscribers(String(msg.sessionId), msg);
    });
    this.voiceHost = new VoiceSessionHost(services, logger);
  }

  onWSMessage(handler: WSMessageHandler): void {
    this.messageHandlers.push(handler);
  }

  /** 订阅索引：sessionId → 订阅连接集合，sendToSubscribers 从 O(连接数) 降为 O(订阅者数) */
  private readonly sessionSubscribers = new Map<string, Set<ConnectionState>>();

  private subscribe(state: ConnectionState, sessionId: string): void {
    if (state.subscribedSessions.has(sessionId)) return;
    state.subscribedSessions.add(sessionId);
    let set = this.sessionSubscribers.get(sessionId);
    if (!set) {
      set = new Set();
      this.sessionSubscribers.set(sessionId, set);
    }
    set.add(state);
  }

  /** 注册新连接 */
  registerConnection(conn: WSConnection): void {
    this.states.set(conn.id, {
      conn,
      subscribedSessions: new Set(),
      bytesWindowStart: Date.now(),
      bytesSent: 0,
      backpressureSince: 0,
      archiveRequests: new Set(),
    });
    // 预置语音启动前缓冲：voice.start 被延迟时音频帧也不会丢
    this.voiceHost.prepare(conn.id);
    this.logger.debug(t('server.wsConnected', { id: conn.id }));
  }

  /** 移除连接：只清订阅，不中止任务（任务与连接解耦，断连后继续跑，重连可恢复）；建档任务随连接取消 */
  unregisterConnection(id: string): void {
    const state = this.states.get(id);
    if (state) {
      for (const requestId of state.archiveRequests) {
        this.archiveRuns.get(requestId)?.abort();
        this.archiveRuns.delete(requestId);
      }
      state.archiveRequests.clear();
      // 清理订阅索引，避免断连连接残留导致内存泄漏/无效遍历
      for (const sessionId of state.subscribedSessions) {
        const set = this.sessionSubscribers.get(sessionId);
        if (!set) continue;
        set.delete(state);
        if (set.size === 0) this.sessionSubscribers.delete(sessionId);
      }
      state.subscribedSessions.clear();
    }
    this.voiceHost.dispose(id);
    this.states.delete(id);
    this.logger.debug(t('server.wsDisconnected', { id }));
  }

  /** 处理来自客户端的消息（string = JSON 指令；Buffer = 语音二进制音频帧） */
  async handleMessage(connId: string, raw: string | Buffer): Promise<void> {
    const state = this.states.get(connId);
    if (!state) return;

    // 二进制帧：语音音频流（PCM int16 LE @16kHz）
    if (typeof raw !== 'string') {
      this.voiceHost.acceptBinary(connId, raw);
      return;
    }

    let msg: WSMessage;
    try {
      msg = JSON.parse(raw) as WSMessage;
    } catch {
      state.conn.send({ type: 'error', payload: { message: ErrorCode.WS_INVALID_JSON } });
      return;
    }

    // 语音控制消息必须最先处理：不能排在异步 messageHandlers 之后，
    // 否则模型加载/慢 handler 期间到达的音频帧会因尚未登记 starting 而被丢弃。
    if (msg.type === 'voice.start') {
      return this.voiceHost.start(connId, (m) => state.conn.send(m), readVoiceModelId(msg));
    }
    if (msg.type === 'voice.stop') {
      return this.voiceHost.stop(connId);
    }

    // 1. 通知注册的 handler
    for (const h of this.messageHandlers) {
      try {
        await h(msg);
      } catch (err) {
        this.logger.error(t('server.wsHandlerFailed'), {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    // 2. 内置消息处理
    switch (msg.type) {
      case 'task.stream':
        return this.handleTaskStream(state, msg);
      case 'task.guide':
        return this.handleTaskGuide(state, msg);
      case 'task.abort':
        return this.handleTaskAbort(state, msg);
      case 'session.subscribe':
        return this.handleSessionSubscribe(state, msg);
      case 'tool.ask.reply':
        return this.handleAskReply(state, msg);
      case 'tool.confirm.reply':
        return this.handleConfirmReply(state, msg);
      case 'task.create':
        return this.handleTaskCreate(state, msg);
      case 'task.switch':
        return this.handleTaskSwitch(state, msg);
      case 'permission.set':
        return this.handlePermissionSet(state, msg);
      case 'automation.run':
        return this.handleAutomationRun(state, msg);
      case 'terminal.list':
        return this.handleTerminalList(state, msg);
      case 'terminal.create':
        return this.handleTerminalCreate(state, msg);
      case 'terminal.subscribe':
        return this.handleTerminalSubscribe(state, msg);
      case 'terminal.input':
        return this.handleTerminalInput(state, msg);
      case 'terminal.resize':
        return this.handleTerminalResize(state, msg);
      case 'terminal.close':
        return this.handleTerminalClose(state, msg);
      case 'terminal.interrupt':
        return this.handleTerminalInterrupt(state, msg);
      case 'ping':
        // 前端心跳探活，回 pong 确认连接存活
        state.conn.send({ type: 'pong' });
        return;
      case 'insight.diagnose':
        return this.handleInsightDiagnose(state, msg);
      case 'insight.diagnose.cancel':
        return this.handleInsightDiagnoseCancel(msg);
      case 'model.archive.generate':
        return this.handleModelArchiveGenerate(state, msg);
      case 'model.archive.cancel':
        return this.handleModelArchiveCancel(msg);
      default:
        return;
    }
  }

  /** 广播消息到所有连接 */
  broadcast(message: unknown): void {
    const text = JSON.stringify(message);
    for (const state of this.states.values()) {
      state.conn.send(text);
    }
  }

  /** 发送消息到指定 session 的全部订阅连接 */
  sendToSession(sessionId: string, message: unknown): void {
    this.sendToSubscribers(sessionId, message);
  }

  /**
   * 外部发起的 run（MCP 派发 / 自动化）转发 agent 事件到 session 订阅者。
   * 与 handleTaskStream 的 sendEvent 同构：高频流式类型（assistant-text /
   * assistant-thinking / tool-call-delta）自动进合帧缓冲，其余先冲刷再发（保序）。
   * payload 形状与 task.stream 一致（{ ...event, runId }），前端 stream-buffer 可直接消费。
   */
  sendAgentEvent(sessionId: string, event: AgentEvent): void {
    this.sendEvent(sessionId, {
      type: event.type,
      sessionId,
      payload: { ...event, ...(event.runId ? { runId: event.runId } : {}) },
    });
  }

  /** 注册外部发起的活跃 run（automation 等不经 task.stream 的运行）：
   *  session.subscribe/task.switch 的 running 判定包含该 session；task.abort 可中断。
   *  若该 session 已有活跃 run，语义与 task.stream 的「打断发送」一致：旧 run 被 abort 后自行收尾 */
  registerExternalRun(sessionId: string, controller: AbortController): void {
    const prevController = this.activeRuns.get(sessionId);
    const wasRunning = prevController !== undefined;
    this.activeRuns.set(sessionId, controller);
    if (prevController && prevController !== controller) {
      prevController.abort();
    }
    // 运行态变化 → 广播（侧边栏实时转圈，刷新后也不丢）。
    // 外部 run（automation/MCP）没有 runId 身份，activeRunIds 里的值可能是上一次用户 run
    // 的残留 → 此处刻意不传身份，避免前端把本地 run 对齐到一个已结束的 id。
    if (!wasRunning) this.broadcastTaskRunning(sessionId, true);
  }

  /** 注销外部活跃 run（仅当注册的 controller 仍是当前活跃 run 时移除，防误删用户新 run） */
  unregisterExternalRun(sessionId: string, controller: AbortController): void {
    if (this.activeRuns.get(sessionId) === controller) {
      // 外部 run 没有身份（activeRunIds 可能是上次用户 run 的残留），故不携带 runId：
      // 前端对无身份空闲广播走「宽松期 + 权威对账」分支，不会误终止刚发起的新 run。
      this.activeRuns.delete(sessionId);
      this.activeRunIds.delete(sessionId);
      this.broadcastTaskRunning(sessionId, false);
    }
  }

  /** 该会话是否仍有任务在跑（权威运行态：含 task.stream 与外部注册的 run） */
  isSessionRunning(sessionId: string): boolean {
    return this.activeRuns.has(sessionId);
  }

  /**
   * 广播任务运行态变化（task.updated）。
   * 所有客户端（含新开的标签页）据此实时更新侧边栏转圈 / 空闲态，无需轮询或刷新。
   * task 元信息由 agent 引擎补齐；隐藏会话（subagent 等）取不到时仅发 taskId + running。
   */
  private broadcastTaskRunning(
    sessionId: string,
    running: boolean,
    runId?: string,
    errorOverride?: boolean,
  ): void {
    try {
      const agent = this.services.tryResolve<
        AgentEngine & {
          getTask?: (id: string) => unknown;
          getSessionLastError?: (id: string) => { message: string; at: string } | undefined;
        }
      >(ServiceNames.AGENT_ENGINE);
      const task = agent?.getTask?.(sessionId) ?? null;
      // 错误态单一事实源：running=true 表示新一轮开始 → 清错误；
      // running=false 时读取会话持久化的 lastError（成功/中止为空，失败有值）。
      const error = running
        ? false
        : (errorOverride ?? Boolean(agent?.getSessionLastError?.(sessionId)));
      this.broadcast({
        type: 'task.updated',
        // runId 是运行态广播的身份：前端据此只终止「该 run」，绝不把刚发起的新 run
        // 当作被终止对象（否则新 runId 会进终止集合，其全部事件被永久丢弃）。
        payload: {
          taskId: sessionId,
          running,
          error,
          ...(runId ? { runId } : {}),
          ...(task ? { task } : {}),
        },
      });
    } catch {
      // 广播失败不影响任务
    }
  }

  /** 每个连接每秒的发送字节预算：超过后丢弃流式文本帧（缺口由前端 resync 补齐） */
  private static readonly SLOW_CLIENT_BYTES_PER_SEC = 512 * 1024;
  /**
   * 持续背压断开阈值（ms）：仅当客户端持续消费不过来超过该时长才主动断开，
   * 避免长任务输出高峰/前端渲染繁忙时 2 秒内连续背压就误杀正常连接（频繁断联根因）。
   */
  private static readonly BACKPRESSURE_CLOSE_MS = 30_000;

  /** 发送消息到订阅该 session 的所有活跃连接（无订阅者时静默丢弃） */
  private sendToSubscribers(sessionId: string, message: unknown): void {
    const text = JSON.stringify(message);
    const bytes = text.length;
    const now = Date.now();
    const isStreamChunk =
      (message as { type?: string }).type === 'assistant-text' ||
      (message as { type?: string }).type === 'assistant-thinking' ||
      (message as { type?: string }).type === 'assistant-thinking-translation' ||
      (message as { type?: string }).type === 'tool-call-delta';
    const subscribers = this.sessionSubscribers.get(sessionId);
    if (!subscribers || subscribers.size === 0) return;
    for (const state of subscribers) {
      if (!this.states.has(state.conn.id)) continue;
      // 慢客户端预算窗口（1s）：超预算时丢弃流式分片，避免把浏览器/内核缓冲无限塞满。
      // 丢弃帧不计入断连判定：缺口由前端 offset 校验 + resync 自愈，不因输出高峰断开连接。
      if (now - state.bytesWindowStart >= 1000) {
        state.bytesWindowStart = now;
        state.bytesSent = 0;
      }
      if (isStreamChunk && state.bytesSent > this.slowClientBudget()) {
        continue;
      }
      state.bytesSent += bytes;
      const result = state.conn.send(text);
      // Bun 的 send 返回 -1（背压丢帧）/0（连接异常被丢弃）
      if (typeof result === 'number' && result < 0) {
        if (state.backpressureSince === 0) state.backpressureSince = now;
        if (now - state.backpressureSince > WsHandler.BACKPRESSURE_CLOSE_MS) {
          this.logger.warn('server: 慢客户端持续背压，主动断开', {
            connId: state.conn.id,
            backpressureMs: now - state.backpressureSince,
          });
          state.backpressureSince = 0;
          try {
            state.conn.close();
          } catch {
            // 已关闭
          }
        }
      } else if (typeof result === 'number' && result > 0) {
        state.backpressureSince = 0;
      }
      // result === 0：连接已关闭，等待 close 事件 unregister，无需额外处理
    }
  }

  /** 慢客户端预算（实例方法便于未来按配置调整；当前固定） */
  private slowClientBudget(): number {
    return WsHandler.SLOW_CLIENT_BYTES_PER_SEC;
  }

  /**
   * 发送 agent 事件：高频流式类型进合帧缓冲，其余类型先冲刷缓冲再发（保序）。
   * 已中止 run 的**非终态**事件直接丢弃，杜绝停止后的残流；终态事件必须送达，
   * 否则引导续跑的 nextRunId 交接会丢失（前端永久「响应中」）。
   */
  private sendEvent(
    sessionId: string,
    msg: { type: string; sessionId: string; payload: Record<string, unknown> },
  ): void {
    const runId = typeof msg.payload.runId === 'string' ? msg.payload.runId : undefined;
    if (
      runId &&
      this.isRunAborted(sessionId, runId) &&
      !WsHandler.TERMINAL_EVENT_TYPES.has(msg.type)
    ) {
      return;
    }
    if (this.batcher.isBatchable(msg.type)) {
      this.batcher.push(msg);
    } else {
      this.batcher.flush();
      this.sendToSubscribers(sessionId, msg);
    }
  }

  /** 标记 run 为已中止（FIFO 截断；无需变更时保持原集合） */
  private markRunAborted(sessionId: string, runId: string | undefined): void {
    if (!sessionId || !runId) return;
    const cur = this.abortedRunIds.get(sessionId) ?? new Set<string>();
    if (!cur.has(runId)) cur.add(runId);
    while (cur.size > WsHandler.MAX_ABORTED_RUN_IDS) {
      const first = cur.values().next().value as string | undefined;
      if (first === undefined) break;
      cur.delete(first);
    }
    this.abortedRunIds.set(sessionId, cur);
  }

  private isRunAborted(sessionId: string, runId: string): boolean {
    return this.abortedRunIds.get(sessionId)?.has(runId) === true;
  }

  // ========================================================================
  // 内置消息处理
  // ========================================================================

  /**
   * task.stream 幂等判定：同 session 的同一身份在窗口内重复到达 → 重复。
   * 无身份（旧客户端）时不参与判定，保持兼容。
   */
  private isDuplicateStream(sessionId: string, identity: string): boolean {
    if (!identity) return false;
    const now = Date.now();
    if (this.recentStreamIdentities.size > 256) {
      for (const [sid, entry] of this.recentStreamIdentities) {
        if (now - entry.at > WsHandler.STREAM_DEDUPE_WINDOW_MS)
          this.recentStreamIdentities.delete(sid);
      }
    }
    const prev = this.recentStreamIdentities.get(sessionId);
    const duplicate =
      prev !== undefined &&
      prev.key === identity &&
      now - prev.at < WsHandler.STREAM_DEDUPE_WINDOW_MS;
    // 无论是否重复都刷新时间戳：连续的重复帧不会在窗口边界后重新触发一轮
    this.recentStreamIdentities.set(sessionId, { key: identity, at: now });
    return duplicate;
  }

  private async handleTaskStream(state: ConnectionState, msg: WSMessage): Promise<void> {
    const agent = this.services.tryResolve<AgentEngine>('agent.engine');
    if (!agent) {
      state.conn.send({
        type: 'error',
        sessionId: msg.sessionId,
        payload: { message: ErrorCode.WS_AGENT_ENGINE_UNAVAILABLE },
      });
      return;
    }

    const payload = (msg.payload ?? {}) as {
      message?: string;
      /** 本轮附件绝对路径（纯路径引用；随用户消息持久化，供前端渲染卡片） */
      attachments?: string[];
      model?: string;
      cwd?: string;
      runId?: string;
      agentId?: string;
      /** 当前工作台 ID（非 general 时按工作台清单隔离 Skill/MCP 并追加提示词） */
      workspaceId?: string;
      /** 权限模式（前端 PermissionModeSelector 会话级传递）：ask/auto/skip；缺省=会话记忆/全局默认 */
      permissionMode?: 'ask' | 'auto' | 'skip';
      /** 前端为这条消息生成的稳定 id（随用户消息持久化；前端据此与本地乐观副本对齐去重） */
      clientMessageId?: string;
    };

    if (!payload.message) {
      state.conn.send({
        type: 'error',
        sessionId: msg.sessionId,
        payload: { message: ErrorCode.WS_MESSAGE_REQUIRED },
      });
      return;
    }

    const sessionId =
      msg.sessionId || `sess_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    state.sessionId = sessionId;
    // 发起连接自动订阅该 session（事件按 session 路由；断连后任务继续，重连可恢复接收）
    this.subscribe(state, sessionId);

    // 幂等：同一 clientMessageId/runId 的重复 task.stream 直接忽略（不 abort 当前 run、不重跑）
    const streamIdentity = payload.clientMessageId
      ? `c:${payload.clientMessageId}`
      : payload.runId
        ? `r:${payload.runId}`
        : '';
    if (this.isDuplicateStream(sessionId, streamIdentity)) {
      this.logger.debug('server: 忽略重复的 task.stream', { sessionId, identity: streamIdentity });
      return;
    }

    // 引导消息：可变数组引用，传给 engine.run()；handleTaskGuide 在运行期间向其 push 消息。
    // engine 在工具调用完成后检查此数组，若有内容则返回 guideInterrupt。
    let currentMessage = payload.message;
    let currentAttachments = payload.attachments;
    let currentRunId = payload.runId;
    // 本 run 对应的前端消息 id（引导续跑时由引导消息自带，保证每次 run 都写入正确身份）
    let currentClientMessageId = payload.clientMessageId;
    let currentGuideMessages: GuidanceMessage[] = [];
    this.guideMessageArrays.set(sessionId, currentGuideMessages);

    while (true) {
      // 中断控制（handler 级，与连接解耦）。同 session 发起新 run 时中止旧 run：
      // 「打断发送」语义——旧 run 的残余事件由前端 runId 过滤丢弃
      const abortController = new AbortController();
      const prevController = this.activeRuns.get(sessionId);
      const wasRunning = prevController !== undefined;
      this.activeRuns.set(sessionId, abortController);
      if (currentRunId) this.activeRunIds.set(sessionId, currentRunId);
      if (prevController) {
        prevController.abort();
      }
      // 首次进入运行态 → 广播（侧边栏实时转圈；引导续跑不重复广播）。
      // 携带本轮 runId：其它标签页/客户端据此把本地 run 对齐到真实身份，避免事件被过滤。
      if (!wasRunning) this.broadcastTaskRunning(sessionId, true, currentRunId);

      const onEvent = (event: AgentEvent) => {
        // 用户已停止：不再把 engine 收尾阶段的分片/工具事件发往前端。
        // （终态由外层统一发送 task.aborted；即使这里漏掉，sendEvent 也会按 runId 过滤）
        if (abortController.signal.aborted) return;
        // 错误事件附带 task 元信息：前端据此把错误态同步到会话所在分组（含折叠未加载分组）
        const task =
          event.type === 'error'
            ? ((agent as { getTask?: (id: string) => unknown }).getTask?.(sessionId) ?? null)
            : null;
        this.sendEvent(sessionId, {
          type: event.type,
          sessionId: event.sessionId,
          payload: { ...event, runId: currentRunId, ...(task ? { task } : {}) },
        });
      };

      try {
        const result = await agent.run({
          sessionId,
          userMessage: currentMessage,
          attachments: currentAttachments,
          model: payload.model,
          agentId: payload.agentId,
          workspaceId: payload.workspaceId,
          // 空工作目录 = 本机（全盘访问）；不能回退 process.cwd，否则工具会被限制在 MOSS 安装目录
          cwd: payload.cwd || SYSTEM_SCOPE,
          onEvent,
          signal: abortController.signal,
          runId: currentRunId,
          // 前端消息 id：随用户消息持久化，供前端与本地乐观副本按身份去重
          clientMessageId: currentClientMessageId,
          // 权限模式透传（会话级；缺省时 engine 回退会话记忆/全局默认）
          permissionMode: payload.permissionMode,
          // 引导消息数组（可变引用，运行期间 handleTaskGuide 可向其 push）
          guideMessages: currentGuideMessages,
        });

        // 引导中断：engine 在工具调用完成后检测到引导消息，主动中止并返回
        if (result.guideInterrupt && result.guideMessage) {
          // 移除已被 engine 消费的消息（engine 取 guideMessages[0]）——先取出其身份
          const consumedGuide = currentGuideMessages[0];
          if (currentGuideMessages.length > 0) {
            currentGuideMessages.shift();
          }
          // 新 run 身份先算出来：task.done 必须携带 nextRunId，前端才能在旧 run 收尾的同一刻
          // 切换到新 run（否则新 run 的流式分片会被前端旧 runId 过滤全部丢弃）。
          const runIdArr = this.guideRunIds.get(sessionId);
          const nextRunId =
            runIdArr?.shift() ?? `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          if (runIdArr && runIdArr.length === 0) {
            this.guideRunIds.delete(sessionId);
          }
          // 发送旧 run 的 task.done，前端据此结束旧 run 的流式状态并承接新 run
          this.sendEvent(sessionId, {
            type: 'task.done',
            sessionId: result.sessionId,
            payload: {
              finishReason: 'aborted',
              finalText: result.finalText,
              runId: currentRunId,
              nextRunId,
            },
          });
          currentRunId = nextRunId;
          currentMessage = result.guideMessage;
          currentAttachments = result.guideAttachments;
          // 新 run 的消息身份：取被消费的那条引导消息自带的 id（避免沿用上一条消息的 id）
          currentClientMessageId = consumedGuide?.clientMessageId;
          // 复用同一 guideMessages 数组，剩余引导消息在新 run 中继续被检测
          continue;
        }

        // 正常完成：检查是否有迟到的引导消息（engine 最后一轮未检测到）
        if (!abortController.signal.aborted && currentGuideMessages.length > 0) {
          const guideMsg = currentGuideMessages.shift()!;
          const runIdArr = this.guideRunIds.get(sessionId);
          const nextRunId =
            runIdArr?.shift() ?? `run_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
          if (runIdArr && runIdArr.length === 0) {
            this.guideRunIds.delete(sessionId);
          }
          this.sendEvent(sessionId, {
            type: 'task.done',
            sessionId: result.sessionId,
            payload: {
              finishReason: result.finishReason,
              finalText: result.finalText,
              runId: currentRunId,
              nextRunId,
            },
          });
          currentRunId = nextRunId;
          currentMessage = guideMsg.message;
          currentAttachments = guideMsg.attachments;
          currentClientMessageId = guideMsg.clientMessageId;
          continue;
        }

        if (abortController.signal.aborted) {
          this.sendEvent(sessionId, {
            type: 'task.aborted',
            sessionId: result.sessionId,
            payload: { runId: currentRunId },
          });
        } else {
          this.sendEvent(sessionId, {
            type: 'task.done',
            sessionId: result.sessionId,
            payload: {
              finishReason: result.finishReason,
              finalText: result.finalText,
              runId: currentRunId,
            },
          });
        }
        break;
      } catch (err) {
        if (abortController.signal.aborted) {
          this.sendEvent(sessionId, {
            type: 'task.aborted',
            sessionId,
            payload: { runId: currentRunId },
          });
        } else {
          this.sendEvent(sessionId, {
            type: 'error',
            sessionId,
            payload: {
              message: err instanceof Error ? err.message : String(err),
              runId: currentRunId,
            },
          });
        }
        break;
      } finally {
        // 仅当当前记录的仍是自己时才清除，避免误清新流的 controller
        if (this.activeRuns.get(sessionId) === abortController) {
          this.activeRuns.delete(sessionId);
          // 同步清 runId：否则 run 正常结束后 sessionSnapshot 仍向重连客户端
          // 返回已结束的旧 runId（前端事件隔离对齐被污染）
          this.activeRunIds.delete(sessionId);
        }
        // 收尾：正常完成冲净残余缓冲（保序）；用户中止则直接丢弃缓冲，
        // 否则 30ms 合帧窗口里的残流会在停止后一次性吐给前端。
        if (abortController.signal.aborted) {
          this.batcher.discard(sessionId);
        } else {
          this.batcher.flush();
        }
      }
    }

    // while 结束 = 本次运行收尾；若期间没有新 run 顶替则广播空闲态
    // （放在循环外：引导续跑会 continue，避免每次续跑都抖动一次运行态广播）
    // 广播必须带身份：running=true 指向当前活跃 run，running=false 指向本 handler 最后结束的 run。
    const stillRunning = this.activeRuns.has(sessionId);
    this.broadcastTaskRunning(
      sessionId,
      stillRunning,
      stillRunning ? this.activeRunIds.get(sessionId) : currentRunId,
    );

    // 清理引导消息相关状态
    this.guideMessageArrays.delete(sessionId);
    this.guideRunIds.delete(sessionId);
  }

  /**
   * 处理引导模式消息：将消息推入当前 run 的 guideMessages 数组。
   * engine 在工具调用完成后检查此数组，若有内容则中止当前 run 并返回 guideInterrupt，
   * 随后 handleTaskStream 的 while 循环自动用引导消息启动新 run。
   */
  private handleTaskGuide(_state: ConnectionState, msg: WSMessage): void {
    const sessionId = msg.sessionId;
    if (!sessionId) return;

    const payload = (msg.payload ?? {}) as {
      message?: string;
      runId?: string;
      attachments?: string[];
      /** 前端为这条引导消息生成的稳定 id（续跑的 run 持久化时写入） */
      clientMessageId?: string;
    };
    if (!payload.message) return;

    // 幂等：同一 clientMessageId 的引导消息重复到达时忽略（避免续跑两次）
    if (
      payload.clientMessageId &&
      this.recentGuideIds.get(sessionId)?.has(payload.clientMessageId)
    ) {
      this.logger.debug('server: 忽略重复的 task.guide', { sessionId });
      return;
    }

    const guideArr = this.guideMessageArrays.get(sessionId);
    if (guideArr !== undefined) {
      guideArr.push({
        message: payload.message,
        attachments: payload.attachments,
        ...(payload.clientMessageId ? { clientMessageId: payload.clientMessageId } : {}),
      });
      if (payload.clientMessageId) {
        const seen = this.recentGuideIds.get(sessionId) ?? new Set<string>();
        seen.add(payload.clientMessageId);
        if (seen.size > 64) {
          const oldest = seen.values().next().value;
          if (oldest) seen.delete(oldest);
        }
        this.recentGuideIds.set(sessionId, seen);
        // 会话数量上限治理：避免长期运行后 Map 无界增长
        if (this.recentGuideIds.size > 512) {
          const oldestSession = this.recentGuideIds.keys().next().value;
          if (oldestSession) this.recentGuideIds.delete(oldestSession);
        }
      }
      if (payload.runId) {
        const runIds = this.guideRunIds.get(sessionId) ?? [];
        runIds.push(payload.runId);
        this.guideRunIds.set(sessionId, runIds);
      }
    } else {
      this.logger.warn(`Guide message received but no active run for session ${sessionId}`);
    }
  }

  private handleTaskAbort(_state: ConnectionState, msg: WSMessage): void {
    const sid = msg.sessionId ?? '';
    const controller = this.activeRuns.get(sid);
    const runId = this.activeRunIds.get(sid);
    if (!controller) return; // 没有活跃 run：幂等空操作（避免误发终态终止新一轮）

    // 1) 先标记 run 已中止：此后该 run 的任何事件（含 engine 收尾）都不会发往前端
    this.markRunAborted(sid, runId);
    // 2) 丢弃合帧缓冲中的残流
    this.batcher.discard(sid);
    // 3) 中断后端 run
    controller.abort();
    // 3.5) 立即释放权威运行态：否则引擎收尾前 activeRuns 仍存在，
    //      isSessionRunning / 分组快照继续返回 running=true——用户切页再回来
    //      会把已手动停止的任务重新点亮成转圈。若期间已有新 run 顶替则不动。
    if (this.activeRuns.get(sid) === controller) {
      this.activeRuns.delete(sid);
      this.activeRunIds.delete(sid);
    }
    this.broadcastTaskRunning(sid, false, runId);
    this.logger.info(t('server.taskAborted', { sessionId: sid }));

    // 4) 立即向前端确认停止（不等 engine 收尾），避免「停止转圈永远不恢复」。
    //    直接发送（不进合帧），保证先于任何残留事件到达。
    this.sendToSubscribers(sid, {
      type: 'task.aborted',
      sessionId: sid,
      payload: { runId },
    });
  }

  /**
   * AI 诊断（链路式流式）：不落会话消息，事件仅回本连接。
   * 前端按 requestId 订阅 insight.diagnose.event；kind=cause/harness/resource 各为一次独立生成。
   */
  private handleInsightDiagnose(state: ConnectionState, msg: WSMessage): void {
    const payload = (msg.payload ?? {}) as {
      requestId?: string;
      kind?: InsightKind;
      sessionId?: string;
      providerError?: string;
    };
    const requestId = payload.requestId;
    const kind = payload.kind;
    if (!requestId || (kind !== 'cause' && kind !== 'harness' && kind !== 'resource')) {
      state.conn.send({ type: 'error', payload: { message: ErrorCode.WS_MESSAGE_REQUIRED } });
      return;
    }
    // 同一 requestId 重复发起：中止旧流
    this.insightRuns.get(requestId)?.abort();
    const controller = new AbortController();
    this.insightRuns.set(requestId, controller);

    const emit = (e: InsightEvent): void => {
      state.conn.send({ type: 'insight.diagnose.event', payload: e });
    };

    void runInsightDiagnose(
      { services: this.services, env: this.env, logger: this.logger },
      {
        requestId,
        kind,
        ...(payload.sessionId ? { sessionId: payload.sessionId } : {}),
        ...(payload.providerError ? { providerError: payload.providerError } : {}),
      },
      emit,
      controller.signal,
    ).finally(() => {
      // 仅当仍为本次请求时清理（避免被同 id 新请求覆盖后误删）
      if (this.insightRuns.get(requestId) === controller) {
        this.insightRuns.delete(requestId);
      }
    });
  }

  /** 取消 AI 诊断（前端关闭弹窗） */
  private handleInsightDiagnoseCancel(msg: WSMessage): void {
    const requestId = ((msg.payload ?? {}) as { requestId?: string }).requestId;
    if (!requestId) return;
    const controller = this.insightRuns.get(requestId);
    if (controller) {
      controller.abort();
      this.insightRuns.delete(requestId);
    }
  }

  /**
   * 模型建档生成：调用建档智能体，过程事件与结果只回发给发起连接。
   * 前端用 requestId 隔离多个并发建档。
   */
  private async handleModelArchiveGenerate(state: ConnectionState, msg: WSMessage): Promise<void> {
    const payload = (msg.payload ?? {}) as {
      requestId?: unknown;
      providerId?: unknown;
      apiModel?: unknown;
      modelName?: unknown;
      modelId?: unknown;
      userNote?: unknown;
      contextWindowTokens?: unknown;
      maxOutputTokens?: unknown;
    };
    const requestId = typeof payload.requestId === 'string' ? payload.requestId.trim() : '';
    const providerId = typeof payload.providerId === 'string' ? payload.providerId.trim() : '';
    const apiModel = typeof payload.apiModel === 'string' ? payload.apiModel.trim() : '';
    const send = (message: unknown): void => {
      try {
        state.conn.send(message);
      } catch {
        // 连接已断开：静默
      }
    };
    if (!requestId || !providerId || !apiModel) {
      send({
        type: 'model.archive.error',
        payload: { requestId, error: 'providerId / apiModel / requestId 不能为空' },
      });
      return;
    }
    if (this.archiveRuns.has(requestId)) return;
    const service = this.services.tryResolve<ModelArchiveService>(ServiceNames.MODEL_ARCHIVE);
    if (!service) {
      send({
        type: 'model.archive.error',
        payload: { requestId, error: '模型档案服务不可用' },
      });
      return;
    }

    const controller = new AbortController();
    this.archiveRuns.set(requestId, controller);
    state.archiveRequests.add(requestId);
    try {
      const archive = await service.generate(
        {
          providerId,
          apiModel,
          ...(typeof payload.modelName === 'string' && payload.modelName.trim()
            ? { modelName: payload.modelName.trim() }
            : {}),
          ...(typeof payload.modelId === 'string' && payload.modelId.trim()
            ? { modelId: payload.modelId.trim() }
            : {}),
          ...(typeof payload.userNote === 'string' && payload.userNote.trim()
            ? { userNote: payload.userNote.trim() }
            : {}),
          ...(typeof payload.contextWindowTokens === 'number' &&
          Number.isFinite(payload.contextWindowTokens)
            ? { contextWindowTokens: payload.contextWindowTokens }
            : {}),
          ...(typeof payload.maxOutputTokens === 'number' &&
          Number.isFinite(payload.maxOutputTokens)
            ? { maxOutputTokens: payload.maxOutputTokens }
            : {}),
        },
        (event) => send({ type: 'model.archive.event', payload: { requestId, event } }),
        controller.signal,
      );
      send({ type: 'model.archive.done', payload: { requestId, archive } });
    } catch (err) {
      send({
        type: 'model.archive.error',
        payload: {
          requestId,
          error: err instanceof Error ? err.message : String(err),
        },
      });
    } finally {
      state.archiveRequests.delete(requestId);
      if (this.archiveRuns.get(requestId) === controller) {
        this.archiveRuns.delete(requestId);
      }
    }
  }

  /** 取消模型建档（前端关闭设置弹窗/点停止） */
  private handleModelArchiveCancel(msg: WSMessage): void {
    const requestId = ((msg.payload ?? {}) as { requestId?: string }).requestId;
    if (!requestId) return;
    const controller = this.archiveRuns.get(requestId);
    if (controller) {
      controller.abort();
      this.archiveRuns.delete(requestId);
    }
  }

  /**
   * 会话状态快照：订阅 / task.switch 的回复载荷（与 GET /api/session/:id/state 同构）。
   * - running：权威运行态（含外部注册的 run：automation / MCP）
   * - runId：当前 run（前端事件隔离对齐）
   * - totalMessages / newestIndex：消息总数与最新游标（前端判断是否需要尾部补齐）
   * - liveDraft：进行中的流式草稿（含 messageId + 内容长度，前端据此续接 offset）
   */
  private sessionSnapshot(sessionId: string): Record<string, unknown> {
    const agent = this.services.tryResolve<
      AgentEngine & {
        getHistoryPage?: (
          id: string,
          opts?: { limit?: number },
        ) => { total: number; newestIndex: number } | undefined;
        getLiveDraft?: (id: string) => unknown;
        getSessionLastError?: (id: string) => { message: string; at: string } | undefined;
        getRunPhase?: (id: string) => 'selecting-model' | 'responding' | undefined;
      }
    >(ServiceNames.AGENT_ENGINE);
    let total = 0;
    let newestIndex = -1;
    try {
      const page = agent?.getHistoryPage?.(sessionId, { limit: 1 });
      total = page?.total ?? 0;
      newestIndex = page?.newestIndex ?? -1;
    } catch {
      // 会话不存在 / 引擎异常：返回空态
    }
    let liveDraft: unknown = null;
    try {
      liveDraft = agent?.getLiveDraft?.(sessionId) ?? null;
    } catch {
      liveDraft = null;
    }
    const runId = this.activeRunIds.get(sessionId);
    const running = this.activeRuns.has(sessionId);
    // 运行中一律视为无错误：新 run 已开始，engine 清 lastError 可能有毫秒级窗口
    const error = running ? false : Boolean(agent?.getSessionLastError?.(sessionId));
    // 阶段仅运行中有意义（选择模型中 / 响应中）；供刷新/重连恢复占位文案
    const phase = running ? agent?.getRunPhase?.(sessionId) : undefined;
    return {
      running,
      error,
      ...(runId ? { runId } : {}),
      ...(phase ? { phase } : {}),
      totalMessages: total,
      newestIndex,
      ...(liveDraft ? { liveDraft } : {}),
    };
  }

  private handleSessionSubscribe(state: ConnectionState, msg: WSMessage): void {
    if (msg.sessionId) {
      state.sessionId = msg.sessionId;
      this.subscribe(state, msg.sessionId);
      // 状态快照先行（同步发送，先于后续任何合帧冲刷）：
      // running 权威运行态 + 最新 index 游标 + 进行中的流式草稿。
      // 前端据此恢复「运行中」标记与半截回复，并按 offset 无缝续接后续分片。
      state.conn.send({
        type: 'session.subscribed',
        sessionId: msg.sessionId,
        payload: this.sessionSnapshot(msg.sessionId),
      });

      // WS 重连恢复 pending asks：查询该 session 的待答列表，逐条发送 ask 事件（携带完整提问载荷），
      // 前端 useWebSocket 的 ask 处理器会将其加入 store.pendingAsks。
      const agent = this.services.tryResolve<
        AgentEngine & {
          getPendingAsks?: (sessionId: string) => Array<{
            toolCallId: string;
            sessionId: string;
            payload: {
              questions: Array<{
                id: string;
                question: string;
                answerType?: string;
                options?: Array<{ value: string; label: string; description?: string }>;
                defaultAnswer?: string;
                formSchema?: Record<string, unknown>;
                attachments?: string[];
              }>;
            };
          }>;
          getPendingConfirms?: (sessionId: string) => Array<{
            toolCallId: string;
            sessionId: string;
            question: string;
            ruleSuggestion?: string;
          }>;
        }
      >('agent.engine');
      const asks = agent?.getPendingAsks?.(msg.sessionId) ?? [];
      for (const ask of asks) {
        state.conn.send({
          type: 'ask',
          sessionId: ask.sessionId,
          payload: {
            type: 'ask',
            sessionId: ask.sessionId,
            toolCallId: ask.toolCallId,
            questions: ask.payload.questions,
          },
        });
      }
      // WS 重连恢复 pending confirms：查询该 session 的待确认列表，逐条发送 confirm-required 事件（含规则建议）
      const confirms = agent?.getPendingConfirms?.(msg.sessionId) ?? [];
      for (const cf of confirms) {
        state.conn.send({
          type: 'confirm-required',
          sessionId: cf.sessionId,
          payload: {
            type: 'confirm-required',
            sessionId: cf.sessionId,
            toolCallId: cf.toolCallId,
            toolName: '',
            question: cf.question,
            ruleSuggestion: cf.ruleSuggestion,
          },
        });
      }
    }
  }

  /** 处理前端对 ask 工具的回复（accept=结构化回答 / cancel=取消提问） */
  private handleAskReply(state: ConnectionState, msg: WSMessage): void {
    const agent = this.services.tryResolve<AgentEngine>('agent.engine');
    if (!agent) {
      state.conn.send({
        type: 'error',
        payload: { message: ErrorCode.WS_AGENT_ENGINE_UNAVAILABLE },
      });
      return;
    }
    const payload = (msg.payload ?? {}) as {
      toolCallId?: string;
      action?: 'accept' | 'cancel';
      /** 逐题回答（answers[i] 与 toolCall 的 questions[i] 按下标对齐） */
      answers?: Array<{
        selectedValues?: string[];
        selectedLabels?: string[];
        editedLabels?: Record<string, string>;
        otherText?: string;
        text?: string;
        form?: Record<string, string | number | boolean>;
        attachments?: string[];
      }>;
      /** @deprecated 单题兼容：旧前端只回传 answer */
      answer?: {
        selectedValues?: string[];
        selectedLabels?: string[];
        editedLabels?: Record<string, string>;
        otherText?: string;
        text?: string;
        form?: Record<string, string | number | boolean>;
        attachments?: string[];
      };
    };
    if (!payload.toolCallId || (payload.action !== 'accept' && payload.action !== 'cancel')) {
      state.conn.send({
        type: 'error',
        payload: { message: ErrorCode.WS_TOOLCALLID_ANSWER_REQUIRED },
      });
      return;
    }
    // 兼容旧前端：仅回传 answer → 归一化为 answers[0]
    const answers = payload.answers ?? (payload.answer ? [payload.answer] : undefined);
    if (payload.action === 'accept' && (!answers || answers.length === 0)) {
      state.conn.send({
        type: 'error',
        payload: { message: ErrorCode.WS_TOOLCALLID_ANSWER_REQUIRED },
      });
      return;
    }
    // 会话 ID 必填：pending ask 以 session+toolCallId 为键，缺失时不匹配任何会话
    const ok = msg.sessionId
      ? agent.resolveAsk(msg.sessionId, payload.toolCallId, {
          action: payload.action,
          ...(payload.action === 'accept' && answers ? { answers } : {}),
        })
      : false;
    if (!ok) {
      // 该提问已被其他端回答或已超时：只做幂等的卡片移除，绝不作为 agent 错误污染运行态
      state.conn.send({
        type: 'tool.ask.accepted',
        sessionId: msg.sessionId,
        toolCallId: payload.toolCallId,
        payload: { stale: true },
      });
      return;
    }
    state.conn.send({
      type: 'tool.ask.accepted',
      sessionId: msg.sessionId,
      toolCallId: payload.toolCallId,
    });
  }

  /** 处理前端对 confirm 确认的回复 */
  private handleConfirmReply(state: ConnectionState, msg: WSMessage): void {
    const agent = this.services.tryResolve<AgentEngine>('agent.engine');
    if (!agent) {
      state.conn.send({
        type: 'error',
        payload: { message: ErrorCode.WS_AGENT_ENGINE_UNAVAILABLE },
      });
      return;
    }
    const payload = (msg.payload ?? {}) as {
      toolCallId?: string;
      ok?: boolean;
      remember?: 'session' | 'project' | 'global';
    };
    if (!payload.toolCallId || typeof payload.ok !== 'boolean') {
      state.conn.send({
        type: 'error',
        payload: { message: ErrorCode.WS_TOOLCALLID_ANSWER_REQUIRED },
      });
      return;
    }
    const ok = msg.sessionId
      ? agent.resolveConfirm(msg.sessionId, payload.toolCallId, payload.ok, payload.remember)
      : false;
    if (!ok) {
      // 该确认已被其他端处理或已超时：只做幂等的卡片移除，绝不作为 agent 错误污染运行态
      state.conn.send({
        type: 'tool.confirm.accepted',
        sessionId: msg.sessionId,
        toolCallId: payload.toolCallId,
        payload: { stale: true },
      });
      return;
    }
    state.conn.send({
      type: 'tool.confirm.accepted',
      sessionId: msg.sessionId,
      toolCallId: payload.toolCallId,
    });
  }

  /**
   * 阶段5.2：处理 task.create 入站消息。
   * 调 agent.createTask 创建任务，返回 task.created。
   * TaskItem.id 即 sessionId（计划假设3），前端可直接用该 id 订阅 session。
   */
  private handleTaskCreate(state: ConnectionState, msg: WSMessage): void {
    const agent = this.services.tryResolve<
      AgentEngine & {
        createTask?: (title: string, groupId?: string, id?: string) => unknown;
      }
    >(ServiceNames.AGENT_ENGINE);
    if (!agent?.createTask) {
      state.conn.send({
        type: 'error',
        payload: { message: ErrorCode.WS_CREATE_TASK_UNAVAILABLE },
      });
      return;
    }
    const payload = (msg.payload ?? {}) as { title?: string; groupId?: string; id?: string };
    if (!payload.title || typeof payload.title !== 'string') {
      state.conn.send({ type: 'error', payload: { message: ErrorCode.WS_TITLE_REQUIRED } });
      return;
    }
    try {
      const task = agent.createTask(payload.title, payload.groupId, payload.id);
      state.conn.send({ type: 'task.created', payload: { task } });
      this.logger.info(t('server.taskCreatedViaWs', { id: (task as { id?: string }).id ?? '' }));
    } catch (err) {
      state.conn.send({
        type: 'error',
        payload: { message: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  /**
   * 阶段5.2：处理 task.switch 入站消息。
   * 设置 state.sessionId 为 task 对应 sessionId，返回 session.subscribed。
   * TaskItem.id 即 sessionId（计划假设3）。
   */
  private handleTaskSwitch(state: ConnectionState, msg: WSMessage): void {
    const payload = (msg.payload ?? {}) as { taskId?: string };
    const taskId = payload.taskId ?? msg.sessionId;
    if (!taskId) {
      state.conn.send({ type: 'error', payload: { message: ErrorCode.WS_TASK_ID_REQUIRED } });
      return;
    }
    state.sessionId = taskId;
    this.subscribe(state, taskId);
    state.conn.send({
      type: 'session.subscribed',
      sessionId: taskId,
      payload: this.sessionSnapshot(taskId),
    });
    this.logger.debug(t('server.wsTaskSwitched', { id: taskId }));
  }

  /**
   * 前端顶部权限选择器实时切换会话权限模式。
   * 会话尚未创建（例如新任务还没发消息）时 ok=false，不报错：
   * 本地模式仍会在下一次 task.stream 中携带。
   */
  private handlePermissionSet(state: ConnectionState, msg: WSMessage): void {
    const payload = (msg.payload ?? {}) as { permissionMode?: unknown };
    const mode = payload.permissionMode;
    if (mode !== 'ask' && mode !== 'auto' && mode !== 'skip') return;
    const sessionId = msg.sessionId ?? state.sessionId;
    if (!sessionId) return;
    const engine = this.services.tryResolve<AgentEngine>(ServiceNames.AGENT_ENGINE);
    const ok = engine?.setSessionPermissionMode?.(sessionId, mode) ?? false;
    state.conn.send({
      type: 'permission.updated',
      sessionId,
      payload: { permissionMode: mode, ok },
    });
  }

  /**
   * 阶段5.2：处理 automation.run 入站消息。
   * 调 automation.trigger(id)，返回 automation.started。
   * automation 模块未加载时返回 error。
   */
  private handleAutomationRun(state: ConnectionState, msg: WSMessage): void {
    const automation = this.services.tryResolve<AutomationService>(ServiceNames.AUTOMATION_SERVICE);
    if (!automation) {
      state.conn.send({
        type: 'error',
        payload: { message: ErrorCode.WS_AUTOMATION_SERVICE_UNAVAILABLE },
      });
      return;
    }
    const payload = (msg.payload ?? {}) as { automationId?: string };
    if (!payload.automationId) {
      state.conn.send({ type: 'error', payload: { message: ErrorCode.WS_AUTOMATION_ID_REQUIRED } });
      return;
    }
    try {
      const { runId } = automation.trigger(payload.automationId);
      state.conn.send({
        type: 'automation.started',
        payload: { automationId: payload.automationId, runId },
      });
      this.logger.info(t('server.automationTriggeredWs', { id: payload.automationId, runId }));
    } catch (err) {
      state.conn.send({
        type: 'error',
        payload: { message: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  // ========================================================================
  // 终端（持久 PTY）：人类交互入口；输出经 TerminalService 的 emitter 按会话广播
  // ========================================================================

  private terminalService(): TerminalService | null {
    return this.services.tryResolve<TerminalService>(ServiceNames.TERMINAL);
  }

  /**
   * Windows ConPTY 兼容信息：xterm 的 `windowsPty` 启发式仅在提供 buildNumber 时生效
   * （缺 buildNumber 会静默退回「reflow 启用」的错误默认，正是终端回显错乱/重复的根因）。
   * 非 Windows 或解析失败 → 不下发（保持原行为）。
   */
  private ptyBackendInfo(): { backend: 'conpty'; buildNumber: number } | undefined {
    if (!this.env.isWindows) return undefined;
    const build = Number(release().split('.')[2]);
    return Number.isFinite(build) ? { backend: 'conpty', buildNumber: build } : undefined;
  }

  /** 列出会话终端（连接先订阅该会话，保证后续 terminal.data 可达） */
  private handleTerminalList(state: ConnectionState, msg: WSMessage): void {
    const sessionId = msg.sessionId ?? state.sessionId ?? '';
    if (sessionId) this.subscribe(state, sessionId);
    const svc = this.terminalService();
    const terminals = svc ? svc.list(sessionId) : [];
    const ptyBackend = this.ptyBackendInfo();
    state.conn.send({
      type: 'terminal.list',
      sessionId,
      // ptyBackend 与终端列表同帧到达 → 前端创建 xterm 前即可拿到 windowsPty 参数
      payload: { sessionId, terminals, ...(ptyBackend ? { ptyBackend } : {}) },
    });
  }

  private async handleTerminalCreate(state: ConnectionState, msg: WSMessage): Promise<void> {
    const svc = this.terminalService();
    if (!svc) {
      state.conn.send({
        type: 'error',
        sessionId: msg.sessionId,
        payload: { message: t('terminal.moduleInitialized') },
      });
      return;
    }
    const payload = (msg.payload ?? {}) as {
      sessionId?: string;
      cwd?: string;
      cols?: number;
      rows?: number;
      title?: string;
      interpreter?: InterpreterKind;
      creator?: 'user' | 'ai';
    };
    const sessionId = payload.sessionId ?? msg.sessionId ?? state.sessionId ?? '';
    if (!sessionId) {
      state.conn.send({ type: 'error', payload: { message: ErrorCode.WS_TASK_ID_REQUIRED } });
      return;
    }
    // 先订阅该会话：terminal.created / terminal.data 才能路由到本连接
    this.subscribe(state, sessionId);
    try {
      await svc.create({
        sessionId,
        cwd: payload.cwd,
        cols: payload.cols,
        rows: payload.rows,
        title: payload.title,
        interpreter: payload.interpreter,
        // 前端创建一律视为人类来源（AI 经 terminal 工具创建，自带 creator='ai'）
        creator: payload.creator === 'ai' ? 'ai' : 'user',
      });
      // terminal.created 由 TerminalService 的 emitter 广播（本连接已订阅）
    } catch (err) {
      state.conn.send({
        type: 'error',
        sessionId,
        payload: { message: err instanceof Error ? err.message : String(err) },
      });
    }
  }

  /** 订阅单个终端：先按客户端当前网格校正 PTY/镜像尺寸，再回送快照（避免前端按旧尺寸 reflow） */
  private async handleTerminalSubscribe(state: ConnectionState, msg: WSMessage): Promise<void> {
    const payload = (msg.payload ?? {}) as { terminalId?: string; cols?: number; rows?: number };
    const terminalId = payload.terminalId;
    const svc = this.terminalService();
    if (!svc || !terminalId) return;
    const { cols, rows } = payload;
    // 客户端带上当前 xterm 网格：先 resize 再序列化 → 快照与前端屏幕同尺寸，reset+write 不再触发重排
    if (
      typeof cols === 'number' &&
      typeof rows === 'number' &&
      Number.isFinite(cols) &&
      Number.isFinite(rows) &&
      cols > 0 &&
      rows > 0
    ) {
      svc.resize(terminalId, cols, rows);
    }
    const data = await svc.snapshotAsync(terminalId);
    if (data !== undefined) {
      state.conn.send({ type: 'terminal.snapshot', payload: { terminalId, data } });
    }
  }

  private handleTerminalInput(_state: ConnectionState, msg: WSMessage): void {
    const payload = (msg.payload ?? {}) as { terminalId?: string; data?: string };
    if (!payload.terminalId || typeof payload.data !== 'string') return;
    this.terminalService()?.write(payload.terminalId, payload.data);
  }

  private handleTerminalResize(_state: ConnectionState, msg: WSMessage): void {
    const payload = (msg.payload ?? {}) as { terminalId?: string; cols?: number; rows?: number };
    const { terminalId, cols, rows } = payload;
    if (!terminalId || typeof cols !== 'number' || typeof rows !== 'number') return;
    // 边界校验：NaN/Infinity/非正数会被 clamp 原样带进 PTY（NaN 会让 pty.resize 传 NaN）
    if (!Number.isFinite(cols) || !Number.isFinite(rows) || cols <= 0 || rows <= 0) return;
    this.terminalService()?.resize(terminalId, cols, rows);
  }

  private handleTerminalClose(_state: ConnectionState, msg: WSMessage): void {
    const payload = (msg.payload ?? {}) as { terminalId?: string };
    if (!payload.terminalId) return;
    this.terminalService()?.close(payload.terminalId);
  }

  /** 停止单条命令：按 toolCallId 找终端/可中断 run 并中断；ack 回传结果驱动前端按钮 */
  private handleTerminalInterrupt(state: ConnectionState, msg: WSMessage): void {
    const payload = (msg.payload ?? {}) as { toolCallId?: string };
    if (!payload.toolCallId) return;
    const result = this.terminalService()?.interruptRun(payload.toolCallId) ?? {
      ok: false,
      reason: 'terminal-service-unavailable',
    };
    state.conn.send({
      type: 'terminal.interrupt.ack',
      payload: { toolCallId: payload.toolCallId, ...result },
    });
  }
}
