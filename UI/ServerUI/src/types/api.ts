// UI/ServerUI/src/types/api.ts
// 与 MOSS 后端 REST 契约对齐的类型定义（严格类型，禁止 any）。

export type UiKind = 'tui' | 'gui' | 'webui';
export type LogLevel = 'debug' | 'info' | 'warn' | 'error' | 'fatal';

export interface ServerConfig {
  host: string;
  port: number;
  autoPort: boolean;
  locale?: string;
}

export interface GeneralConfig {
  autoTitle: {
    enabled: boolean;
    model: string;
    reasoningEffort: string;
  };
  thinkingTranslation: {
    enabled: boolean;
    main: boolean;
    subagent: boolean;
    model: string;
    reasoningEffort: string;
  };
  modelSelector: {
    model: string;
    reasoningEffort: string;
  };
}

export interface LogsConfig {
  level: LogLevel;
  retentionDays: number;
  maxFileMb: number;
}

export interface UpdateConfig {
  autoCheck: boolean;
  channel: 'stable' | 'beta';
  checkIntervalHours: number;
}

export interface CacheWarmupConfig {
  enabled: boolean;
  timeoutMs: number;
  warmedTtlMs: number;
  settleMs: number;
}

export interface PtcConfig {
  enabled: boolean;
  uiEnabled: boolean;
  allowCdn: boolean;
  timeoutMs: number;
  maxCodeChars: number;
  maxParallelSubCalls: number;
  fullAccess: boolean;
  maxNestedDepth: number;
  maxConcurrentPrograms: number;
}

export interface AgentConfig {
  defaultModel: string;
  maxTokens: number;
  maxTurns: number;
  maxParallelTools?: number;
  maxConcurrentRuns?: number;
  maxConcurrentSubagents?: number;
  maxSubagentDepth?: number;
  llmStreamIdleTimeoutMs?: number;
  workingDirectory: string;
  cacheWarmup: CacheWarmupConfig;
  ptc: PtcConfig;
}

export interface SecurityConfig {
  authToken: string;
  bindLocalhostOnly: boolean;
}

export interface RemoteConfig {
  enabled: boolean;
  lanEnabled: boolean;
  lanPasswordEnabled: boolean;
  lanIpOverride: string;
}

export interface FileHistoryConfig {
  enabled: boolean;
  maxBackupsPerFile: number;
  transcriptEnabled: boolean;
  backupRetentionDays: number;
}

export interface TerminalWatchConfig {
  enabled: boolean;
  maxFiles: number;
  timeoutMs: number;
  totalTimeoutMs: number;
}

export interface FilesysConfig {
  roots: string[];
  cacheMaxBytes: number;
  cacheMaxEntries: number;
  cacheMaxFileBytes: number;
  terminalWatch: TerminalWatchConfig;
}

export interface SafetyRulesConfig {
  allow: string[];
  deny: string[];
  ask: string[];
}

export interface SafetyReviewConfig {
  enabled: boolean;
  model: string;
  reasoningEffort: string;
  sensitivity: 'low' | 'medium' | 'high';
  timeoutMs: number;
  onReviewFailure: 'ask' | 'deny';
  cacheTtlMs: number;
  maxIntentChars: number;
}

export interface SafetyConfig {
  defaultMode: 'ask' | 'auto' | 'skip';
  confirmTimeoutMinutes: number;
  blockDangerousCommands: boolean;
  cautionPolicy: 'ask' | 'deny';
  rules: SafetyRulesConfig;
  protectedPaths: string[];
  review: SafetyReviewConfig;
}

export interface CompactionConfig {
  enabled: boolean;
  compactRatio: number;
  tailKeepRatio: number;
  summaryMaxTokens: number;
  summaryTimeoutMs?: number;
  minFoldTokens: number;
  summaryModel: string;
  maxShrinkRatio: number;
  minCompactMessages: number;
  cooldownMs: number;
  maxContextRatio: number;
  emergencyRatio: number;
  nudgeEnabled: boolean;
  toolResultMaxBytes: number;
}

export interface ContextConfig {
  compaction: CompactionConfig;
  healer: {
    enabled: boolean;
    toolNameFuzzy: boolean;
    schemaFix: boolean;
  };
  telemetry: {
    enabled: boolean;
  };
  imageOptimization: {
    enabled: boolean;
    maxEdgePx: number;
    quality: number;
    format: 'auto' | 'png' | 'jpeg' | 'webp';
    lossless: boolean;
  };
  pressureReminder: {
    enabled: boolean;
    ratio: number;
    growthTokens: number;
  };
  toolResultSummary: {
    enabled: boolean;
    model: string;
    minChars: number;
  };
  maxRequestBytes: number;
}

export interface VoiceConfig {
  enabled: boolean;
  localModel: string;
  language: string;
  languageExplicit?: boolean;
}

export interface AppearanceConfig {
  accentColor: string;
}

export interface McpConfig {
  callTimeoutMs?: number;
  allowSampling?: boolean;
}

export interface McpServerConfig {
  enabled: boolean;
  allowedTools: string[];
  responseMode?: 'json' | 'sse';
  exposeInternalTools?: boolean;
  trackSummary?: boolean;
}

export interface AppConfig {
  version: number;
  server: ServerConfig;
  daemon: { enabled: boolean };
  ui?: { default?: UiKind };
  general?: GeneralConfig;
  power: { preventSleep: boolean };
  logs: LogsConfig;
  update: UpdateConfig;
  agent: AgentConfig;
  tools: Record<string, Record<string, unknown>>;
  mcpServers: Record<string, unknown>;
  mcp?: McpConfig;
  mcpServer?: McpServerConfig;
  skills?: Record<string, { enabled?: boolean }>;
  commands?: Record<string, { enabled?: boolean }>;
  security: SecurityConfig;
  remote: RemoteConfig;
  fileHistory?: FileHistoryConfig;
  filesys?: FilesysConfig;
  safety?: SafetyConfig;
  context?: ContextConfig;
  voice?: VoiceConfig;
  appearance?: AppearanceConfig;
}

export interface HealthResponse {
  status: string;
  timestamp: string;
  services: string[];
  uptime: number;
  modules: number;
  moduleStates: Record<string, string>;
  agentReady: boolean;
}

export interface VersionResponse {
  version: string;
  channel: string;
  buildDate?: string;
  platform: string;
  arch: string;
  isAndroid?: boolean;
}

export interface UiCapabilities {
  cli: boolean;
  gui: boolean;
  supported: UiKind[];
  defaultUi: UiKind | null;
}

export type MossProcessGroup = 'server' | 'terminal' | 'child' | 'other';

export interface MossProcessInfo {
  pid: number;
  ppid: number;
  name: string;
  cpuPercent: number;
  rssBytes: number;
  isMoss: boolean;
  group: MossProcessGroup;
}

export interface ResourceSnapshot {
  cpu: { usagePercent: number; cores: number; model: string; mossPercent: number };
  memory: { totalBytes: number; usedBytes: number; usedPercent: number; mossBytes: number };
  /** 系统负载：Unix 为 loadavg 与按核数折算百分比；Windows 以 CPU 使用率近似百分比 */
  load?: { avg1: number; avg5: number; avg15: number; percent: number };
  disk: {
    drive: string;
    totalBytes: number;
    freeBytes: number;
    usedPercent: number;
    categories: Array<{ key: string; bytes: number }>;
    /** 磁盘读写速率（字节/秒） */
    io?: { readRate: number; writeRate: number };
  };
  network: {
    interfaces: Array<{
      name: string;
      address?: string;
      rxBytes: number;
      txBytes: number;
      rxRate: number;
      txRate: number;
    }>;
  };
  moss: { pid: number; processes: MossProcessInfo[] };
  sampledAt: string;
}

export type ResourceLive = Pick<ResourceSnapshot, 'cpu' | 'memory' | 'sampledAt'>;

export interface LogFileInfo {
  name: string;
  size: number;
  mtime: number;
}

export interface LogQueryResult {
  lines: string[];
  total: number;
}

export interface RemoteTunnelState {
  phase: 'idle' | 'downloading' | 'starting' | 'registering' | 'ready' | 'error';
  detail: string;
  startedAt: number | null;
}

export interface RemoteStatusSnapshot {
  enabled: boolean;
  port: number;
  lanEnabled: boolean;
  lanPasswordEnabled: boolean;
  lanIp: string | null;
  lanUrl: string | null;
  lanCandidates: string[];
  lanIpOverride: string;
  tunnel: RemoteTunnelState;
  tunnelUrl: string | null;
  publicPasswordCustomized: boolean;
}

export interface RemotePasswordsView {
  lan: string | null;
  public: string | null;
  lanPasswordEnabled: boolean;
  publicCustomized: boolean;
}

export interface RemoteToggleResult {
  rebound: boolean;
  enabled: boolean;
  hostname?: string;
}

export interface ToolConfigOption {
  value: string;
  label: string;
}

export interface ToolConfigField {
  key: string;
  type: 'boolean' | 'integer' | 'string' | 'enum';
  default: unknown;
  min?: number;
  max?: number;
  step?: number;
  options?: ToolConfigOption[];
  label?: string;
  description?: string;
  unit?: string;
}

export interface ToolItem {
  name: string;
  description: string;
  icon?: string;
  source?: string;
  annotations?: Record<string, unknown>;
  sourceDir?: string;
  enabled: boolean;
  configFields: ToolConfigField[];
  configValues: Record<string, unknown>;
}

export interface ProviderModel {
  id: string;
  name: string;
  model: string;
}

export interface ProviderConfig {
  id: string;
  name: string;
  models: ProviderModel[];
}

export interface ProvidersResponse {
  providers: ProviderConfig[];
  current: string;
}

export type ConfigPatch = Record<string, unknown>;

/** 概览统计与“应用”卡片使用的轻量摘要类型 */
export interface TaskGroupSummary {
  id: string;
  name: string;
  taskCount?: number;
  expanded?: boolean;
}

export interface AgentSummary {
  id: string;
  name: string;
  description?: string;
  icon?: string;
  builtIn: boolean;
}

export interface SkillSummary {
  id: string;
  name: string;
  description: string;
  enabled?: boolean;
}

export interface McpServerSummary {
  name: string;
  status: 'connecting' | 'connected' | 'disconnected' | 'error';
  toolCount: number;
  enabled?: boolean;
  lastError?: string;
}

export interface WorkspaceSummary {
  id: string;
  name: string;
  description: string;
  iconEmoji: string;
  iconVersion: number;
  version: string;
  installed: boolean;
  skillCount: number;
  mcpCount: number;
}
