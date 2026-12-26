// UI/TUI/src/api/protocol.ts
// MOSS 协议类型：WS 入站/出站消息、HTTP DTO 子集。
// 真源：src/modules/server/ws-handler.ts、UI/WebUI/src/types/api.ts、src/modules/contracts.ts。

/** 会话消息（后端 AgentMessage 的客户端视图）。 */
export interface MossMessage {
  readonly role: 'system' | 'user' | 'assistant' | 'tool';
  readonly content: string;
  readonly messageId?: string;
  readonly attachments?: readonly string[];
  readonly images?: readonly string[];
  readonly clientMessageId?: string;
  readonly toolCalls?: readonly {
    readonly id: string;
    readonly name: string;
    readonly arguments: string;
  }[];
  readonly toolCallId?: string;
  readonly thinking?: string;
  readonly thinkingMs?: number;
  readonly name?: string;
  readonly isError?: boolean;
  readonly metadata?: Record<string, unknown>;
  readonly todoSnapshot?: readonly Record<string, unknown>[];
  readonly timestamp?: string;
  readonly deletedAt?: string;
  readonly foldedAt?: string;
  readonly compacted?: boolean;
}

/** GET /api/session/:id 的响应（分页）。 */
export interface MossSessionHistory {
  readonly messages: readonly MossMessage[];
  readonly total?: number;
  readonly newestIndex?: number;
  readonly hasMore?: boolean;
  readonly session?: {
    readonly id: string;
    readonly createdAt?: string;
    readonly updatedAt?: string;
    readonly totalTokens?: number;
    readonly lastCwd?: string;
    readonly permissionMode?: 'ask' | 'auto' | 'skip';
  };
}

/** 会话列表行。 */
export interface MossSessionSummary {
  readonly id: string;
  readonly title?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly cwd?: string;
  readonly messageCount?: number;
  readonly running?: boolean;
  readonly error?: boolean;
  readonly groupId?: string;
  readonly totalTokens?: number;
}

/** 会话状态快照（/api/session/:id/state 与 session.subscribed 同构）。 */
export interface MossSessionState {
  readonly running: boolean;
  readonly error: boolean;
  readonly runId?: string;
  readonly phase?: 'selecting-model' | 'responding';
  readonly totalMessages: number;
  readonly newestIndex: number;
  readonly liveDraft?: {
    readonly messageId?: string;
    readonly content?: string;
    readonly thinking?: string;
    readonly toolCalls?: readonly {
      readonly id: string;
      readonly name: string;
      readonly arguments: string;
    }[];
  };
}

/** Provider 下的模型（与后端 /api/providers 响应同形）。 */
interface MossProviderModel {
  readonly id: string;
  readonly name: string;
  /** 上游 API 模型名（如 `MOSS-v4-pro`）。 */
  readonly model?: string;
  /** 输入上下文窗口（token）。 */
  readonly inputTokens?: number;
  /** 输出上限（token）。 */
  readonly outputTokens?: number;
  readonly thinking?: {
    readonly enabled?: boolean;
    readonly effort?: string;
    readonly label?: string;
  };
  readonly thinkingLevels?: readonly {
    readonly id: string;
    readonly label: string;
    readonly effort: string;
  }[];
  readonly enabled?: boolean;
}

/** 一个 Provider。 */
export interface MossProvider {
  readonly id: string;
  readonly name: string;
  readonly type?: string;
  readonly enabled?: boolean;
  readonly models: readonly MossProviderModel[];
}

/** GET /api/providers 的响应。 */
export interface MossProvidersResponse {
  readonly providers: readonly MossProvider[];
}

/** GET /api/config 的子集（只取模型与界面相关字段）。 */
export interface MossAppConfig {
  readonly agent?: {
    readonly defaultModel?: string;
    readonly maxTokens?: number;
    readonly maxTurns?: number;
  };
  readonly server?: { readonly locale?: string };
}

/** 出站 WS 消息。 */
export type MossWsOutbound =
  | {
      readonly type: 'task.stream';
      readonly sessionId?: string;
      readonly payload: {
        readonly message: string;
        readonly attachments?: readonly string[];
        readonly model?: string;
        readonly cwd?: string;
        readonly runId?: string;
        readonly agentId?: string;
        readonly workspaceId?: string;
        readonly permissionMode?: 'ask' | 'auto' | 'skip';
        readonly clientMessageId?: string;
      };
    }
  | {
      readonly type: 'task.guide';
      readonly sessionId?: string;
      readonly payload: {
        readonly message: string;
        readonly runId?: string;
        readonly clientMessageId?: string;
      };
    }
  | { readonly type: 'task.abort'; readonly sessionId?: string }
  | { readonly type: 'session.subscribe'; readonly sessionId: string }
  | {
      readonly type: 'tool.ask.reply';
      readonly sessionId?: string;
      readonly payload: {
        readonly toolCallId: string;
        readonly action: 'accept' | 'cancel';
        readonly answers?: readonly Record<string, unknown>[];
      };
    }
  | {
      readonly type: 'tool.confirm.reply';
      readonly sessionId?: string;
      readonly payload: {
        readonly toolCallId: string;
        readonly ok: boolean;
        readonly remember?: 'session' | 'project' | 'global';
      };
    }
  | {
      readonly type: 'permission.set';
      readonly sessionId?: string;
      readonly payload: { readonly permissionMode: 'ask' | 'auto' | 'skip' };
    }
  | { readonly type: 'terminal.list'; readonly sessionId: string }
  | {
      readonly type: 'terminal.create';
      readonly payload: {
        readonly sessionId: string;
        readonly cwd?: string;
        readonly cols?: number;
        readonly rows?: number;
        readonly title?: string;
        readonly interpreter?: string;
        readonly creator?: 'user' | 'ai';
      };
    }
  | {
      readonly type: 'terminal.subscribe';
      readonly payload: {
        readonly terminalId: string;
        readonly cols?: number;
        readonly rows?: number;
      };
    }
  | {
      readonly type: 'terminal.input';
      readonly payload: { readonly terminalId: string; readonly data: string };
    }
  | {
      readonly type: 'terminal.resize';
      readonly payload: {
        readonly terminalId: string;
        readonly cols: number;
        readonly rows: number;
      };
    }
  | { readonly type: 'terminal.close'; readonly payload: { readonly terminalId: string } }
  | { readonly type: 'ping' };

/** 入站 WS 消息：type + 可选 sessionId + 载荷。 */
export interface MossWsInbound {
  readonly type: string;
  readonly sessionId?: string;
  readonly toolCallId?: string;
  readonly payload?: Record<string, unknown>;
}

/** 后端 AgentEvent（WS payload 原样携带）。 */
export interface MossAgentEvent {
  type: string;
  sessionId?: string;
  runId?: string;
  [key: string]: unknown;
}
