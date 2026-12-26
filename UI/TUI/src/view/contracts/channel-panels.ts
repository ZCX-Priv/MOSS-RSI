// UI/TUI/src/view/contracts/channel-panels.ts
/** 宿主拥有的进程内 Channel 契约。不导入运行时或上游模块。 */

/**
 * 右侧栏 WebUI 对齐面板（任务摘要 / 文件 / 终端 / 智能体 / 文件变更）的数据与动作接缝。
 *
 * 这些类型是后端中立的数据快照（不 import 任何厂商 / 运行时类型），由
 * `TuiRuntime.panelData` 暴露给面板组件；缺省时面板显示「当前后端不支持」。
 */

/** 上下文统计快照（对应 `/api/context/:sessionId/stats` 的渲染子集）。 */
export interface PanelContextStats {
  readonly usedTokens?: number;
  readonly windowTokens?: number;
  /** 平均缓存命中率（0..1）。 */
  readonly cacheHitRate?: number;
  /** 最近一次压缩摘要正文。 */
  readonly summary?: string;
  readonly modelName?: string;
}

/** 一个已加载进上下文的文件。 */
export interface PanelContextFile {
  readonly path: string;
  readonly tokens?: number;
  readonly reason?: string;
  readonly missing?: boolean;
}

/** 上下文文件列表（对应 `/api/sessions/:id/context`）。 */
export interface PanelContextFiles {
  readonly files: readonly PanelContextFile[];
  readonly totalTokens: number;
  readonly maxTokens: number;
}

/** 目录项。 */
export interface PanelDirectoryEntry {
  readonly name: string;
  readonly path: string;
  readonly kind: 'directory' | 'file';
  readonly ext?: string;
  readonly size?: number;
  readonly mtimeMs?: number;
}

/** 目录列表（对应 `/api/filesystem/list`）。 */
export interface PanelDirectoryListing {
  readonly path: string;
  readonly root: string;
  readonly parent: string | null;
  readonly entries: readonly PanelDirectoryEntry[];
  readonly truncated?: boolean;
  readonly sep: string;
}

/** 文本文件预览（对应 `/api/filesystem/text`）。 */
export interface PanelFileText {
  readonly text: string;
  readonly truncated: boolean;
}

/** 已安装工作台（对应 `/api/workspaces` 的列表项）。 */
export interface PanelWorkspace {
  readonly id: string;
  readonly name: string;
  readonly description?: string;
  readonly installed: boolean;
  readonly icon?: string;
}

/** `/` 菜单与注入块使用的自定义命令 / 技能条目。 */
export interface PanelMentionCommand {
  readonly name: string;
  readonly source: 'command' | 'skill';
  readonly description: string;
  readonly prompt: string;
  readonly argumentHint?: string;
}

/** 终端信息（对应后端 `TerminalInfo`）。 */
export interface PanelTerminalInfo {
  readonly id: string;
  readonly sessionId: string;
  readonly title: string;
  readonly interpreterLabel: string;
  readonly interpreterKind: string;
  readonly creator: string;
  readonly cwd: string;
  readonly running: boolean;
  readonly exitCode: number | null;
  readonly createdAt: number;
  readonly pty: boolean;
  readonly offline?: boolean;
}

/** 终端画面里一段同样式文本。 */
export interface PanelTerminalRun {
  readonly text: string;
  readonly fg?: string;
  readonly bg?: string;
  readonly bold?: boolean;
  readonly dim?: boolean;
  readonly underline?: boolean;
  readonly inverse?: boolean;
}

/** 终端一帧画面（由后端 PTY 快照 / 输出解析而来）。 */
export interface PanelTerminalFrame {
  readonly cols: number;
  readonly rows: number;
  readonly lines: readonly (readonly PanelTerminalRun[])[];
  readonly cursor: { readonly x: number; readonly y: number; readonly visible: boolean };
}

/** 智能体总线成员（对应后端 `AgentBusMember`）。 */
export interface PanelAgentBusMember {
  readonly agentId: string;
  readonly sessionId: string;
  readonly kind: string;
  readonly template?: string;
  readonly name: string;
  readonly task: string;
  readonly cwd?: string;
  readonly depth: number;
  readonly parentSessionId?: string;
  readonly parentAgentId?: string;
  readonly rootSessionId: string;
  readonly status: string;
  readonly startedAt?: number;
  readonly finishedAt?: number;
  readonly finishReason?: string;
  readonly error?: string;
}

/** 智能体总线消息（对应后端 `AgentBusMessage`）。 */
export interface PanelAgentBusMessage {
  readonly id: string;
  readonly rootSessionId?: string;
  readonly fromAgentId: string;
  readonly fromName: string;
  readonly toAgentId: string | null;
  readonly toName?: string;
  readonly channel: string;
  readonly kind: string;
  readonly content: string;
  readonly createdAt: number;
  readonly boardKind?: string;
}

/** 智能体白板便签（对应后端 `AgentBoardNote`）。 */
export interface PanelAgentBoardNote {
  readonly id: string;
  readonly kind: string;
  readonly title?: string;
  readonly content: string;
  readonly authorName: string;
  readonly createdAt: number;
}

/** 智能体总线快照（对应 `/api/agent-bus/snapshot` + WS 增量）。 */
export interface PanelAgentBusState {
  readonly members: readonly PanelAgentBusMember[];
  readonly messages: readonly PanelAgentBusMessage[];
  readonly boardRules: readonly PanelAgentBoardNote[];
}

/** 净文件变更（对应后端 `NetFileChange`）。 */
export interface PanelFileChange {
  readonly absPath: string;
  readonly operation: 'create' | 'edit' | 'delete' | 'move';
  readonly diff?: string;
  readonly added: number;
  readonly removed: number;
  readonly bytesBefore?: number;
  readonly bytesAfter?: number;
  readonly reason?: string;
  readonly lastTs?: number;
  readonly entryCount?: number;
}

/** 文件历史条目（对应后端 `FileHistoryEntry` 的展示子集）。 */
export interface PanelFileHistoryEntry {
  readonly id: string;
  readonly absPath: string;
  readonly destPath?: string;
  readonly toolName: string;
  readonly operation: string;
  readonly timestamp: string;
  readonly rolledBackAt?: string;
}

/** 文件变更面板数据（对应 `/api/file-history/:sessionId`）。 */
export interface PanelFileHistoryState {
  readonly entries: readonly PanelFileHistoryEntry[];
  readonly files: readonly PanelFileChange[];
}

/** 终端创建参数。 */
export interface PanelTerminalCreateOptions {
  readonly cols: number;
  readonly rows: number;
  readonly cwd?: string;
  readonly interpreter?: string;
}

/** 右侧栏面板数据 / 动作接缝。 */
export interface ChannelPanelData {
  // ── 任务摘要 ──────────────────────────────────────────────────────────
  readonly contextStats: PanelContextStats | undefined;
  readonly contextFiles: PanelContextFiles | undefined;
  refreshContext(): Promise<void>;

  // ── 文件 ──────────────────────────────────────────────────────────────
  listDirectory(path: string): Promise<PanelDirectoryListing>;
  readFileText(path: string, maxChars?: number): Promise<PanelFileText>;

  // ── 终端 ──────────────────────────────────────────────────────────────
  readonly terminals: readonly PanelTerminalInfo[];
  subscribeTerminal(listener: () => void): () => void;
  terminalVersion(): number;
  refreshTerminals(): void;
  createTerminal(options: PanelTerminalCreateOptions): void;
  subscribeTerminalOutput(id: string, cols: number, rows: number): void;
  writeTerminal(id: string, data: string): void;
  resizeTerminal(id: string, cols: number, rows: number): void;
  closeTerminal(id: string): void;
  terminalFrame(id: string): PanelTerminalFrame | undefined;

  // ── 智能体 ────────────────────────────────────────────────────────────
  readonly agentBus: PanelAgentBusState;
  refreshAgentBus(): Promise<void>;
  cancelSubagent(sessionId: string): Promise<boolean>;

  // ── 文件变更 ──────────────────────────────────────────────────────────
  readonly fileHistory: PanelFileHistoryState;
  refreshFileHistory(): Promise<void>;

  // ── 输入触发（/ 命令、# 文件、@ 工作台） ─────────────────────────────
  readonly mentionCommands: readonly PanelMentionCommand[];
  readonly workspaces: readonly PanelWorkspace[];
  readonly currentWorkspaceId: string;
  setCurrentWorkspace(id: string): void;

  /** 文件变更 WS 事件计数：变化时面板按需防抖刷新。 */
  readonly fileChangeTick: number;
}
