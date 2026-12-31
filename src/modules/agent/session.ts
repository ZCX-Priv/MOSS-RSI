// src/modules/agent/session.ts
// 会话状态与历史存储（上下文视图构建/裁剪/配对修复已迁入 context 引擎）。
// 持久化：每个 session 存为 ~/.moss/tasks/<dir>/<sessionId>.json（相对目录由
// TaskStore 总管索引解析，engine 注入 resolveSessionDir；v8 下 sidechat/subagent 的
// <dir> 为 <category>/<父或根会话ID>，即 tasks/sidechat/<主会话id>/<scId>.json、
// tasks/subagent/<根会话id>/<subId>.json；历史无血缘子代理回落 subagent/<subId>/），
// 启动时按需加载到内存。

import {
  type Dirent,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
} from 'node:fs';
import {
  readdir as readdirAsync,
  readFile as readFileAsync,
  rename as renameAsync,
  stat as statAsync,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { t } from '../../core/i18n';
import type { Environment, Logger } from '../../core/types';
import { mapWithConcurrency } from '../../utils/concurrency';
import { atomicWriteFileAsync } from '../../utils/fs-atomic';
import {
  getExistingStateDb,
  getOrCreateStateDb,
  type StateDb,
  type StoredSession,
  type StoredSessionRow,
} from '../../utils/state-db';
import { SYSTEM_ERROR_MSG_NAME } from '../context/compiler/view-builder';
import type {
  CompactionGuard,
  CompactionRecord,
  ContextBlock,
  ContextNudgeState,
  ContextPressureState,
  ContextUsageAnchor,
  EnvContextInfo,
  SessionContextTelemetry,
  SessionMemoryState,
  SessionRulesState,
} from '../context/types';
import type { AgentMessage, RunStats } from '../contracts';
import { safeSessionId, writeJsonStore } from '../filesys/store-io';
import type { PermissionMode } from '../safety/types';
import type { TodoItem } from '../tools/todo/shared/store';
import {
  appendToolResultJournal,
  clearToolResultJournal,
  moveToolResultJournal,
  readToolResultJournal,
  readToolResultJournalAsync,
  recoverDanglingFromJournal,
  removeToolResultJournal,
  toolJournalPath,
} from './tool-result-journal';
import { extractUsageEntry, loadSkillNamesSync } from './usage-extract';

/** 上下文文件轨迹（与前端 ContextFile 对齐） */
export interface ContextFile {
  path: string;
  tokens?: number;
  reason?: 'read' | 'edit' | 'write' | 'grep' | 'glob' | 'delete' | 'move' | 'copy';
  /** 运行时存在性标记（engine 出口校验磁盘后附加；不持久化，前端据此显示灰色删除线） */
  missing?: boolean;
}

/** 旧格式 session 记录（含已废弃的全量提示词字段），仅用于加载时的类型窄化与主动清理检测 */
interface LegacySessionRecord {
  systemPrompt?: string;
  /** 旧单槽撤回窗口（现用 lastTruncations 栈，加载时自动包装） */
  lastTruncation?: TruncationInfo;
}

export interface Session {
  id: string;
  /** 任务历史（不含系统提示词，仅 user/assistant/tool） */
  messages: AgentMessage[];
  /** 可见消息缓存版本：软删除/恢复时递增（避免每次分页全量 filter） */
  visibilityVersion?: number;
  /** 创建时间 */
  createdAt: string;
  /** 最后活跃时间 */
  updatedAt: string;
  /** 累计 token 用量（估算） */
  totalTokens: number;
  /** 上下文文件轨迹（read/edit/write/grep/glob 工具累积），随 session 持久化 */
  contextFiles: ContextFile[];
  /** 最近一次 run 的工作目录（相对路径的存在性校验与归一化匹配基准；旧记录无此字段时回退 process.cwd()） */
  lastCwd?: string;
  /** 会话级权限模式（ask/auto/skip；前端 PermissionModeSelector 切换，随 run 持久化，刷新恢复） */
  permissionMode?: PermissionMode;
  /** 会话是否处于自动选模模式（选择器内"自动"Switch） */
  autoModelEnabled?: boolean;
  /** 自动模式首次选定的模型实例 id（锁定沿用） */
  autoModelId?: string;
  /** 自动选择的推理挡位 effort（同一会话后续轮次可在同模型内变化） */
  autoReasoningEffort?: string;
  /** 推理挡位显示名（来自模型 thinkingLevels） */
  autoReasoningLabel?: string;
  /** 自动选模理由（前端展示） */
  autoModelReason?: string;
  autoModelSelectedAt?: string;
  /** 本次自动选模是否走了回退（默认模型/第一个可用模型） */
  autoModelFallback?: boolean;
  /** 环境上下文锚定信息（context 引擎：会话首条 env-context 消息的生成时间/日期快照） */
  envContext?: EnvContextInfo;
  /** 压缩历史（context 引擎：每次压缩的记录，含摘要全文；前端压缩卡片数据源） */
  compactions?: CompactionRecord[];
  /** 上下文块（折叠产物；摘要 + 覆盖 refs；随 session 落盘） */
  contextBlocks?: ContextBlock[];
  /** ref 单调序号（永不复用；随 session 落盘） */
  contextRefSeq?: number;
  /** 真实 usage 锚点（最近一次成功请求；上下文占用/阈值真源） */
  contextUsageAnchor?: ContextUsageAnchor;
  /** 软 nudge 水位（增长门控；随 session 落盘） */
  contextNudgeState?: ContextNudgeState;
  /** 持久化上下文遥测（context 引擎：真实 usage + 命中样本；重启恢复侧边栏/指标栏数据） */
  contextTelemetry?: SessionContextTelemetry;
  /** 规则引擎注入状态（paths 规则去重水位；随 session 落盘） */
  rulesState?: SessionRulesState;
  /** 记忆引擎状态（L1 注入标记 / 召回去重 / 蒸馏水位；随 session 落盘） */
  memoryState?: SessionMemoryState;
  /** 压力提醒水位（context 引擎：避免占用 ≥ 阈值后每轮重复注入） */
  pressureState?: ContextPressureState;
  /** 压缩冷却水位（context 引擎：重启后仍生效） */
  compactionGuard?: CompactionGuard;
  /** 派生会话的父会话 id（子代理出生时记录） */
  derivedFrom?: string;
  /** 最近一次 run 的运行统计（run 级口径：每次发送消息重置；中控台指标栏刷新恢复用） */
  lastRunStats?: RunStats;
  /**
   * 最近一次 run 的失败信息（新 run 开始/成功/中止时清空）。
   * 用于刷新/重启后仍能在侧边栏与分组标题恢复错误态。
   */
  lastError?: { message: string; at: string };
  /** 消息撤回（截断）恢复窗口栈（尾部为最近窗口；支持连续撤回后按栈序逐层恢复） */
  lastTruncations?: TruncationInfo[];
  /**
   * 会话级消息序号（单调递增；每 turn 消耗一个，用于生成 `<sessionId>#<msgSeq>`）。
   * 刻意独立于 messages.length：压缩折叠 / 撤回恢复 / healDanglingToolCalls 都会中部
   * splice 使 length 回落，用它派生 id 会与历史已落盘的 id 相撞（前端错位替换的根因）。
   * 首次访问时由 nextMsgSeq 按历史最大 # 后缀惰性初始化。
   */
  msgSeq?: number;
}

/** 消息撤回（截断）恢复窗口：栈式存储，支持连续撤回多条消息后逐层恢复 */
interface TruncationInfo {
  /** 截断起点时间戳（目标用户消息的 timestamp；恢复时仅清除该时刻之后的软删除） */
  truncatedBeforeTimestamp: string;
  /** 文件回滚产生的 rollback entry id 列表（file-history redo 备份） */
  rollbackEntryIds: string[];
}

/**
 * 相对目录清洗：按 `/`（或 `\`）分段清洗，每段仅保留 [a-zA-Z0-9_-]，
 * 丢弃空段（含 `.`/`..`），防路径穿越。与 TaskStore.safeRelDir 语义一致。
 */
function safeRelDir(dir: string): string {
  return dir
    .split(/[\\/]+/)
    .map((s) => s.replace(/[^a-zA-Z0-9_-]/g, ''))
    .filter((s) => s.length > 0)
    .join('/');
}

/** 未知归属会话的兜底目录：保持在 main 类别内，不创建顶层 default */
const FALLBACK_SESSION_DIR = 'main/default';

export class SessionStore {
  private readonly sessions = new Map<string, Session>();
  /**
   * 运行中会话钉住表：sessionId → { 权威对象, 引用计数 }。
   * 钉住期间该会话绝不被 LRU 淘汰、外部失效（invalidate）或磁盘重载替换：
   * Agent run 主循环与工具结果写入必须始终操作同一个 Session 对象，
   * 否则会出现「assistant 写在旧对象、tool 结果写进重载出的新对象、落盘互相覆盖」。
   */
  private readonly pinnedSessions = new Map<string, { session: Session; count: number }>();
  /**
   * 启动时只建立「sessionId → 文件路径」轻量索引，不读 JSON。
   * 原实现启动即全量 JSON.parse 全部会话（实测 231 个文件 / 45.5MB，agent 模块因此耗时 6s）；
   * 现改为按需 loadFromDisk，未访问的会话零启动成本。
   */
  private readonly sessionFiles = new Map<string, { dir: string; filePath: string }>();
  private readonly logger: Logger;
  /** session 持久化根目录：~/.moss/tasks（session 文件按分组相对目录存于 tasks/<dir>/） */
  private readonly tasksDir: string;
  /** sessionId → 存储相对目录解析器（TaskStore 总管索引；未注入/未知返回 null → 兜底扫描/默认组） */
  private readonly resolveSessionDir: (sessionId: string) => string | null;

  // ========================================================================
  // 写盘降载（面向小时级长程任务）：消息级写入只标脏，防抖批量刷盘。
  // 原实现每条消息全量重写 session 文件 + fsync，长任务下写盘量 O(M²) 平方级增长；
  // 现改为 2s 防抖 + 10 条消息硬上限，崩溃窗口内丢失的尾部消息由
  // loadFromDisk 的悬挂 tool_calls 自愈兜底（防 provider 400）。
  // ========================================================================
  /** 脏 session 集：sessionId → { session, 脏期间新增消息数 } */
  private readonly dirtySessions = new Map<string, { session: Session; msgCount: number }>();
  /** 防抖刷盘定时器 */
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  /** dispose 后不再走防抖（直接写盘） */
  private disposed = false;
  /** 防抖刷盘延迟（ms） */
  private static readonly FLUSH_DELAY_MS = 2000;
  /** 脏期间新增消息数硬上限（超限立即刷，限制崩溃丢失窗口） */
  private static readonly FLUSH_MSG_THRESHOLD = 10;
  /**
   * 异步落盘队列（按文件路径串行）。
   * 旧实现 writeFileSync 写整份 session：大会话（数 MB）会阻塞事件循环，
   * 导致其他会话的流式/停止/WS 心跳一起卡住（1 核低主频机器尤其明显）。
   */
  private readonly writeQueues = new Map<string, Promise<void>>();
  /** 在途/待写入的会话（dispose 时同步兜底；也是合并重复写入的最新对象来源） */
  private readonly pendingSessions = new Map<string, Session>();
  /** 写入期间又有新请求 → 当前写完后补写一次（避免每个工具结果都全量序列化） */
  private readonly resaveRequested = new Set<string>();
  /** 后台会话索引 promise（惰性启动，仅扫描目录不读 JSON） */
  private indexPromise: Promise<void> | null = null;
  /** 内存中最多保留的会话数（1GB 低内存机必须限制） */
  private static readonly MAX_CACHED_SESSIONS = 8;
  /** 超过该估算体积的会话切换到 SQLite 增量存储（小会话保留 JSON，兼容旧工具与测试） */
  private static readonly DB_SWITCH_BYTES = 128 * 1024;
  private readonly env: Environment;
  /** DB 会话的持久化状态：稳定 mid、顺序、上次落盘 JSON（用于只写变化行） */
  private readonly dbStates = new Map<
    string,
    { nextMid: number; order: number[]; lastJson: Map<number, string>; lastMetaJson: string }
  >();
  /** 内存消息对象 → 稳定 mid（对象插入/中间插入都不影响其他行） */
  private readonly messageMid = new WeakMap<AgentMessage, number>();
  /** 技能名集合缓存（用量快照用，技能目录很小） */
  private skillNamesCache: Set<string> | null = null;
  /** 用量快照延迟写定时器（合并短时间多次 persistSession，避免主线程同步全量提取） */
  private readonly usageSnapshotTimers = new Map<string, ReturnType<typeof setTimeout>>();

  constructor(
    env: Environment,
    logger: Logger,
    opts?: { resolveSessionDir?: (sessionId: string) => string | null },
  ) {
    this.env = env;
    this.logger = logger;
    this.tasksDir = join(env.dataDir, 'tasks');
    this.resolveSessionDir = opts?.resolveSessionDir ?? (() => null);
    // 启动路径不再扫描目录：索引延迟到 whenIndexed()（warmup / 会话列表路由触发）
  }

  /** 会话磁盘索引就绪（后台异步扫描；未完成时按需 loadFromDisk 仍可工作） */
  whenIndexed(): Promise<void> {
    if (!this.indexPromise) this.indexPromise = this.indexSessionFilesAsync();
    return this.indexPromise;
  }

  /**
   * 异步启动索引（两级目录规则，覆盖 tasks/main/<groupId>/<sid>.json 与
   * tasks/sidechat|subagent/<父或根会话ID>/<sid>.json）：
   * 只记录 sessionId → 文件路径，不读 JSON；每扫完一个分组让出事件循环。
   */
  private async indexSessionFilesAsync(): Promise<void> {
    try {
      let top: Dirent[] = [];
      try {
        top = await readdirAsync(this.tasksDir, { withFileTypes: true });
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code !== 'ENOENT') throw err;
      }
      const topDirs = top.filter((entry) => entry.isDirectory());
      // 一级分组有界并发扫描；每个分组内二级目录并发 readdir，结果按原顺序合并保证索引确定性
      const scanned = await mapWithConcurrency(topDirs, 8, async (entry) => {
        const d1 = entry.name;
        const d1Abs = join(this.tasksDir, d1);
        let entries: Dirent[];
        try {
          entries = await readdirAsync(d1Abs, { withFileTypes: true });
        } catch {
          return [] as Array<{ sid: string; dir: string; filePath: string }>;
        }
        const records: Array<{ sid: string; dir: string; filePath: string }> = [];
        for (const item of entries) {
          if (item.isDirectory()) continue;
          if (!item.name.endsWith('.json') || item.name === 'task.json') continue;
          records.push({
            sid: item.name.slice(0, -'.json'.length),
            dir: d1,
            filePath: join(d1Abs, item.name),
          });
        }
        const subDirs = entries.filter((sub) => sub.isDirectory());
        const subResults = await Promise.all(
          subDirs.map(async (sub) => {
            const relDir = `${d1}/${sub.name}`;
            const subAbs = join(d1Abs, sub.name);
            let subEntries: Dirent[];
            try {
              subEntries = await readdirAsync(subAbs, { withFileTypes: true });
            } catch {
              return [] as Array<{ sid: string; dir: string; filePath: string }>;
            }
            const out: Array<{ sid: string; dir: string; filePath: string }> = [];
            for (const item of subEntries) {
              if (!item.name.endsWith('.json') || item.name === 'task.json') continue;
              out.push({
                sid: item.name.slice(0, -'.json'.length),
                dir: relDir,
                filePath: join(subAbs, item.name),
              });
            }
            return out;
          }),
        );
        for (const subRecords of subResults) records.push(...subRecords);
        return records;
      });
      for (const records of scanned) {
        for (const rec of records) {
          this.sessionFiles.set(rec.sid, { dir: rec.dir, filePath: rec.filePath });
        }
      }
      // DB 中可能存在未落 JSON 的会话（大 session 切换 SQLite 后），补入索引
      const db = getExistingStateDb(this.env);
      if (db) {
        for (const sessionId of db.listSessionIds()) {
          const sid = safeSessionId(sessionId);
          if (this.sessionFiles.has(sid)) continue;
          const indexedDir = this.resolveSessionDir(sessionId);
          const rel = indexedDir
            ? safeRelDir(indexedDir) || FALLBACK_SESSION_DIR
            : FALLBACK_SESSION_DIR;
          this.sessionFiles.set(sid, {
            dir: rel,
            filePath: join(this.tasksDir, rel, `${sid}.json`),
          });
        }
      }
      this.logger.debug(t('agent.loadedSessions', { count: this.sessionFiles.size }));
    } catch (err) {
      this.logger.warn(t('agent.scanSessionsDirFailed'), {
        dir: this.tasksDir,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** 全量加载（仅在真正需要遍历所有会话时触发：跨 session 检索 / MCP 列表 / 旧版兜底） */
  private ensureAllLoaded(): void {
    for (const sessionId of [...this.sessionFiles.keys()]) {
      // 运行中会话已钉住：绝不为了“全量加载”把它替换成磁盘重载的新对象
      if (this.pinnedSessions.has(sessionId)) continue;
      if (!this.sessions.has(sessionId)) this.loadFromDisk(sessionId);
    }
  }

  /** 估算会话 JSON 体积（不序列化整份，用于决定是否切换 SQLite 增量存储） */
  private estimateSessionBytes(session: Session): number {
    let bytes = 512;
    for (const m of session.messages) {
      bytes += 256 + (m.content?.length ?? 0) + (m.thinking?.length ?? 0);
      if (m.toolCalls) {
        for (const tc of m.toolCalls) {
          bytes += 128 + (tc.arguments?.length ?? 0) + (tc.name?.length ?? 0);
        }
      }
    }
    return bytes;
  }

  private shouldUseDb(session: Session): boolean {
    if (this.dbStates.has(session.id)) return true;
    if (process.env.MOSS_STORAGE === 'json') return false;
    const existing = getExistingStateDb(this.env);
    if (existing?.hasSession(session.id)) return true;
    return this.estimateSessionBytes(session) >= SessionStore.DB_SWITCH_BYTES;
  }

  /**
   * 增量写 SQLite：只 upsert 内容变化的 message 行 + 变化的元数据/顺序。
   * 大会话不再整份 stringify/write/fsync，写放大与磁盘磨损从 O(total) 降为 O(delta)。
   */
  private saveSessionToDb(session: Session): boolean {
    const db = getOrCreateStateDb(this.env);
    if (!db) return false;
    let state = this.dbStates.get(session.id);
    const deletedMids: number[] = [];
    if (!state) {
      const stored = db.loadSession(session.id);
      if (stored) {
        // 未通过 load 建立 mid 映射（例如外部直接构造同 id 会话）：清掉旧行后全量重建，
        // 避免旧 mid 残留在 messages 表里被 loadSession 当作尾部消息补回。
        for (const row of stored.rows) deletedMids.push(row.mid);
      }
      const maxOld = deletedMids.reduce((max, mid) => Math.max(max, mid), 0);
      state = {
        nextMid: maxOld + 1,
        order: [],
        lastJson: new Map(),
        lastMetaJson: '',
      };
      this.dbStates.set(session.id, state);
    }

    const newOrder: number[] = [];
    const seen = new Set<number>();
    const upserts: StoredSessionRow[] = [];
    for (const message of session.messages) {
      let mid = this.messageMid.get(message);
      if (mid === undefined) {
        mid = state.nextMid++;
        this.messageMid.set(message, mid);
      }
      newOrder.push(mid);
      seen.add(mid);
      const json = JSON.stringify(message);
      if (state.lastJson.get(mid) !== json) {
        upserts.push({ mid, json });
        state.lastJson.set(mid, json);
      }
    }
    for (const mid of state.order) {
      if (!seen.has(mid)) deletedMids.push(mid);
    }
    const uniqueDeleted = [...new Set(deletedMids)];
    for (const mid of uniqueDeleted) state.lastJson.delete(mid);
    const orderChanged =
      newOrder.length !== state.order.length ||
      newOrder.some((mid, index) => mid !== state.order[index]);
    const { messages: _messages, ...meta } = session;
    const metaJson = JSON.stringify(meta);
    const metaChanged = metaJson !== state.lastMetaJson;
    if (metaChanged || orderChanged || upserts.length > 0 || uniqueDeleted.length > 0) {
      db.saveSession(
        session.id,
        metaChanged ? metaJson : null,
        orderChanged ? newOrder : null,
        upserts,
        uniqueDeleted,
      );
      state.lastMetaJson = metaJson;
      state.order = newOrder;
    }
    return true;
  }

  /** 把单个 session 立即持久化到磁盘/DB。
   * 关键路径专用：run 结束 / 撤回 / 压缩持久化 / 启动迁移 / dispose 后写入 */
  private saveSessionNow(session: Session): boolean {
    try {
      if (this.shouldUseDb(session)) {
        return this.saveSessionToDb(session);
      }
      writeJsonStore(this.sessionFilePath(session.id), session);
      return true;
    } catch (err) {
      this.logger.error(t('agent.saveSessionFailed'), {
        sessionId: session.id,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  /** 防抖标脏：消息级写入（user/assistant/tool/contextFiles 等）只标记待写，
   * 由定时器（2s）或消息计数硬上限（10 条）统一刷盘 */
  private markDirty(session: Session): void {
    if (this.disposed) {
      this.saveSessionNow(session);
      return;
    }
    const cur = this.dirtySessions.get(session.id);
    if (cur) {
      cur.msgCount++;
      if (cur.msgCount >= SessionStore.FLUSH_MSG_THRESHOLD) {
        this.dirtySessions.delete(session.id);
        this.enqueueSave(session);
        return;
      }
    } else {
      this.dirtySessions.set(session.id, { session, msgCount: 1 });
    }
    if (!this.flushTimer) {
      this.flushTimer = setTimeout(() => {
        this.flushTimer = null;
        this.flushAllDirty();
      }, SessionStore.FLUSH_DELAY_MS);
    }
  }

  /** 批量刷盘：遍历所有脏 session 入异步队列（不阻塞事件循环） */
  private flushAllDirty(): void {
    if (this.dirtySessions.size === 0) return;
    for (const [id, entry] of Array.from(this.dirtySessions.entries())) {
      this.dirtySessions.delete(id);
      this.enqueueSave(entry.session);
    }
  }

  /**
   * 释放资源（engine.destroy 调用链）：停定时器并**同步**刷盘全部脏 session。
   * 进程退出路径不能用异步（事件循环即将结束），这里的同步写是最后兜底；
   * 运行期高频落盘已全部走 enqueueSave。
   */
  dispose(): void {
    this.disposed = true;
    if (this.flushTimer) {
      clearTimeout(this.flushTimer);
      this.flushTimer = null;
    }
    // 先把队列里尚未开写的数据也同步落盘（避免退出时丢最近 2s 的更新）
    for (const [id, entry] of Array.from(this.dirtySessions.entries())) {
      this.dirtySessions.delete(id);
      if (this.saveSessionNow(entry.session)) {
        clearToolResultJournal(toolJournalPath(this.sessionFilePath(entry.session.id)));
      }
    }
    // 立即落盘路径（工具结果）可能还在异步队列中：同步兜底一次，成功后清空 journal
    for (const session of Array.from(this.pendingSessions.values())) {
      if (this.saveSessionNow(session)) {
        clearToolResultJournal(toolJournalPath(this.sessionFilePath(session.id)));
      }
    }
    this.pendingSessions.clear();
    this.resaveRequested.clear();
    for (const timer of this.usageSnapshotTimers.values()) clearTimeout(timer);
    this.usageSnapshotTimers.clear();
  }

  /**
   * 运行期归位：把磁盘上错位的 session 文件搬回索引目录。
   * 触发场景：索引缺失期间文件被兜底写进 default / 移组与首次落盘并发 / 旧版本遗留。
   * 索引缺失（任务已删/孤儿文件）或目标已存在时不动。返回是否已归位。
   */
  relocate(sessionId: string): boolean {
    const indexedDir = this.resolveSessionDir(sessionId);
    if (!indexedDir) return false;
    const sid = safeSessionId(sessionId);
    const rel = safeRelDir(indexedDir) || FALLBACK_SESSION_DIR;
    const dest = join(this.tasksDir, rel, `${sid}.json`);
    if (existsSync(dest)) return true;
    const diskDir = this.findDirOnDisk(sid);
    if (!diskDir || diskDir === rel) return false;
    try {
      mkdirSync(join(this.tasksDir, rel), { recursive: true });
      const from = join(this.tasksDir, diskDir, `${sid}.json`);
      renameSync(from, dest);
      // journal 跟随会话移动，否则崩溃恢复会在旧目录找不到工具结果
      moveToolResultJournal(from, dest);
      this.sessionFiles.set(sid, { dir: rel, filePath: dest });
      this.logger.info(t('agent.taskStoreMigrated', { count: 1 }), {
        sessionId,
        from: diskDir,
        to: rel,
      });
      return true;
    } catch (err) {
      // 目标被占用/跨盘等：保留原位，后续读写仍按磁盘位置兜底
      this.logger.warn(t('agent.taskStoreCleanupFailed'), {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
      return false;
    }
  }

  /**
   * session 文件路径：tasks/<dir>/<sessionId>.json（dir 为分组相对存储目录，支持嵌套）。
   * 解析顺序：索引目录有文件 → 原地读写；否则运行期归位（把错位文件搬回索引目录）；
   * 磁盘无既有文件的新 session 直接落索引目录（绝不兜底 default——那正是「先归 default
   * 再被移走」的根因）。索引缺失时回退磁盘扫描 / 默认组。sessionId 经清洗防路径穿越。
   */
  private sessionFilePath(sessionId: string): string {
    const sid = safeSessionId(sessionId);
    // 启动索引命中：文件仍在原地则直接使用（避免每次 IO 都重新扫描目录）
    const known = this.sessionFiles.get(sid);
    if (known && existsSync(known.filePath)) return known.filePath;
    const indexedDir = this.resolveSessionDir(sessionId);
    if (indexedDir) {
      const rel = safeRelDir(indexedDir) || FALLBACK_SESSION_DIR;
      const indexed = join(this.tasksDir, rel, `${sid}.json`);
      if (existsSync(indexed)) {
        this.sessionFiles.set(sid, { dir: rel, filePath: indexed });
        return indexed;
      }
      this.relocate(sessionId);
      this.sessionFiles.set(sid, { dir: rel, filePath: indexed });
      return indexed;
    }
    const diskDir = this.findDirOnDisk(sid);
    const fallbackDir = diskDir ?? FALLBACK_SESSION_DIR;
    const filePath = join(this.tasksDir, fallbackDir, `${sid}.json`);
    this.sessionFiles.set(sid, { dir: fallbackDir, filePath });
    return filePath;
  }

  /** 兜底扫描：在分组目录（一级 / 二级嵌套）定位 <sid>.json 既有文件，返回相对目录名；未找到返回 null */
  private findDirOnDisk(sid: string): string | null {
    try {
      if (!existsSync(this.tasksDir)) return null;
      for (const entry of readdirSync(this.tasksDir, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const d1Abs = join(this.tasksDir, entry.name);
        if (existsSync(join(d1Abs, `${sid}.json`))) return entry.name;
        for (const sub of readdirSync(d1Abs, { withFileTypes: true })) {
          if (!sub.isDirectory()) continue;
          if (existsSync(join(d1Abs, sub.name, `${sid}.json`))) {
            return `${entry.name}/${sub.name}`;
          }
        }
      }
    } catch {
      // 扫描失败交由调用方回退默认组
    }
    return null;
  }

  /**
   * 损坏会话隔离：原文件改名为 .corrupt-<ts> 保留证据，索引移除。
   * 绝不能让 getOrCreate 随后用空会话覆盖原文件——那是历史永久丢失。
   */
  private quarantineCorruptSession(sessionId: string, filePath: string, err: unknown): void {
    const message = err instanceof Error ? err.message : String(err);
    this.logger.error('agent: session file unreadable; quarantined', {
      sessionId,
      filePath,
      error: message,
    });
    try {
      if (filePath && existsSync(filePath)) {
        renameSync(filePath, `${filePath}.corrupt-${Date.now()}`);
      }
    } catch (renameErr) {
      this.logger.warn('agent: failed to quarantine corrupt session file', {
        sessionId,
        filePath,
        error: renameErr instanceof Error ? renameErr.message : String(renameErr),
      });
    }
    this.sessionFiles.delete(safeSessionId(sessionId));
  }

  /** 损坏会话隔离（异步版）：改名留档并移除索引，不阻塞事件循环 */
  private async quarantineCorruptSessionAsync(
    sessionId: string,
    filePath: string,
    err: unknown,
  ): Promise<void> {
    const message = err instanceof Error ? err.message : String(err);
    this.logger.error('agent: session file unreadable; quarantined', {
      sessionId,
      filePath,
      error: message,
    });
    try {
      if (filePath) {
        await statAsync(filePath);
        await renameAsync(filePath, `${filePath}.corrupt-${Date.now()}`);
      }
    } catch (renameErr) {
      this.logger.warn('agent: failed to quarantine corrupt session file', {
        sessionId,
        filePath,
        error: renameErr instanceof Error ? renameErr.message : String(renameErr),
      });
    }
    this.sessionFiles.delete(safeSessionId(sessionId));
  }

  /**
   * 异步确保会话已加载（首屏/HTTP 路由使用）：已缓存直接返回；未缓存则异步读盘 + journal。
   * 磁盘 IO 全部走 fs/promises，避免同步读数 MB 会话文件阻塞事件循环。
   */
  async ensureLoaded(sessionId: string): Promise<void> {
    const pinned = this.pinnedSessions.get(sessionId);
    if (pinned) {
      this.sessions.set(sessionId, pinned.session);
      return;
    }
    if (this.sessions.has(sessionId)) {
      this.touchSession(sessionId);
      return;
    }
    await this.loadFromDiskAsync(sessionId);
  }

  /** 异步按需加载单个会话（fs/promises + 异步 journal 读取） */
  private async loadFromDiskAsync(sessionId: string): Promise<Session | null> {
    const pinned = this.pinnedSessions.get(sessionId);
    if (pinned) {
      this.sessions.set(sessionId, pinned.session);
      return pinned.session;
    }
    let filePath = '';
    try {
      await this.whenIndexed();
      filePath = await this.sessionFilePathAsync(sessionId);
      // 优先从 SQLite 加载（大会话增量存储；JSON 文件可能只是历史回退副本）
      const db = getExistingStateDb(this.env);
      if (db?.hasSession(sessionId)) {
        const stored = db.loadSession(sessionId);
        if (stored) {
          const journal = await readToolResultJournalAsync(toolJournalPath(filePath));
          return this.hydrateFromStoredSession(sessionId, filePath, stored, journal, true);
        }
      }
      let raw: string;
      try {
        raw = await readFileAsync(filePath, 'utf8');
      } catch (err) {
        if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
        throw err;
      }
      const journal = await readToolResultJournalAsync(toolJournalPath(filePath));
      return this.hydrateLoadedSession(sessionId, filePath, raw, journal, true);
    } catch (err) {
      await this.quarantineCorruptSessionAsync(sessionId, filePath, err);
      return null;
    }
  }

  /** 从磁盘按需加载单个 session（同步兜底：同步 getter 兼容；关键路径请先 ensureLoaded） */
  private loadFromDisk(sessionId: string): Session | null {
    // 运行中会话已钉住：直接返回权威对象，绝不读盘、绝不用 healDanglingToolCalls
    // 给“实际可能已成功”的工具调用补写错误结果。
    const pinned = this.pinnedSessions.get(sessionId);
    if (pinned) {
      this.sessions.set(sessionId, pinned.session);
      return pinned.session;
    }
    let filePath = '';
    try {
      filePath = this.sessionFilePath(sessionId);
      const db = getExistingStateDb(this.env);
      if (db?.hasSession(sessionId)) {
        const stored = db.loadSession(sessionId);
        if (stored) {
          const journal = readToolResultJournal(toolJournalPath(filePath));
          return this.hydrateFromStoredSession(sessionId, filePath, stored, journal, false);
        }
      }
      if (!existsSync(filePath)) return null;
      const raw = readFileSync(filePath, 'utf8');
      const journal = readToolResultJournal(toolJournalPath(filePath));
      return this.hydrateLoadedSession(sessionId, filePath, raw, journal, false);
    } catch (err) {
      this.quarantineCorruptSession(sessionId, filePath, err);
      return null;
    }
  }

  /** SQLite 行 → 内存 Session（重建稳定 mid 映射，后续保存只写变化行） */
  private hydrateFromStoredSession(
    sessionId: string,
    filePath: string,
    stored: StoredSession,
    journal: { records: Map<string, unknown>; badLines: number },
    asyncPersist: boolean,
  ): Session | null {
    let meta: Partial<Session>;
    try {
      meta = JSON.parse(stored.metaJson) as Partial<Session>;
    } catch {
      return null;
    }
    if (meta.id !== sessionId) {
      this.logger.error('agent: state db session id mismatch', {
        sessionId,
        storedId: meta.id,
      });
      return null;
    }
    const messages: AgentMessage[] = [];
    const lastJson = new Map<number, string>();
    let maxMid = 0;
    for (const row of stored.rows) {
      try {
        const message = JSON.parse(row.json) as AgentMessage;
        messages.push(message);
        this.messageMid.set(message, row.mid);
        lastJson.set(row.mid, row.json);
        if (row.mid > maxMid) maxMid = row.mid;
      } catch {
        // 单行损坏跳过，其余消息仍可恢复
      }
    }
    this.dbStates.set(sessionId, {
      nextMid: maxMid + 1,
      order: stored.rows.map((r) => r.mid),
      lastJson,
      lastMetaJson: stored.metaJson,
    });
    const parsed = { ...meta, messages } as Partial<Session> & LegacySessionRecord;
    return this.hydrateParsedSession(sessionId, filePath, parsed, journal, asyncPersist);
  }

  /** 会话 JSON + journal → 内存 Session（同步/异步加载共用的纯解析与自愈逻辑） */
  private hydrateLoadedSession(
    sessionId: string,
    filePath: string,
    raw: string,
    journal: { records: Map<string, unknown>; badLines: number },
    asyncPersist: boolean,
  ): Session | null {
    const parsed = JSON.parse(raw) as Partial<Session> & LegacySessionRecord;
    return this.hydrateParsedSession(sessionId, filePath, parsed, journal, asyncPersist);
  }

  private hydrateParsedSession(
    sessionId: string,
    filePath: string,
    parsed: Partial<Session> & LegacySessionRecord,
    journal: { records: Map<string, unknown>; badLines: number },
    asyncPersist: boolean,
  ): Session | null {
    if (!(typeof parsed.id === 'string' && Array.isArray(parsed.messages))) return null;
    // 会话内容 id 与文件名不一致：可能是复制/改名/损坏，继续加载会跨会话覆盖
    if (parsed.id !== sessionId) {
      const mismatch = new Error(`session id mismatch: file=${sessionId}, content=${parsed.id}`);
      if (asyncPersist) void this.quarantineCorruptSessionAsync(sessionId, filePath, mismatch);
      else this.quarantineCorruptSession(sessionId, filePath, mismatch);
      return null;
    }
    // 旧数据一次性清理：删除已废除的 skill 模式锚定消息
    const hasSkillInject = parsed.messages.some(
      (m) => m.role === 'system' && m.name === 'skill-inject',
    );
    const cleanMessages = hasSkillInject
      ? parsed.messages.filter((m) => !(m.role === 'system' && m.name === 'skill-inject'))
      : parsed.messages;
    const dirty = parsed.systemPrompt !== undefined || hasSkillInject;
    const session: Session = {
      id: parsed.id,
      messages: cleanMessages,
      createdAt: parsed.createdAt ?? new Date().toISOString(),
      updatedAt: parsed.updatedAt ?? new Date().toISOString(),
      totalTokens: parsed.totalTokens ?? 0,
      contextFiles: Array.isArray(parsed.contextFiles) ? parsed.contextFiles : [],
      ...(parsed.permissionMode ? { permissionMode: parsed.permissionMode } : {}),
      ...(typeof parsed.autoModelEnabled === 'boolean'
        ? { autoModelEnabled: parsed.autoModelEnabled }
        : {}),
      ...(typeof parsed.autoModelId === 'string' && parsed.autoModelId
        ? { autoModelId: parsed.autoModelId }
        : {}),
      ...(typeof parsed.autoReasoningEffort === 'string'
        ? { autoReasoningEffort: parsed.autoReasoningEffort }
        : {}),
      ...(typeof parsed.autoReasoningLabel === 'string'
        ? { autoReasoningLabel: parsed.autoReasoningLabel }
        : {}),
      ...(typeof parsed.autoModelReason === 'string'
        ? { autoModelReason: parsed.autoModelReason }
        : {}),
      ...(typeof parsed.autoModelSelectedAt === 'string'
        ? { autoModelSelectedAt: parsed.autoModelSelectedAt }
        : {}),
      ...(parsed.autoModelFallback === true ? { autoModelFallback: true } : {}),
      ...(parsed.envContext ? { envContext: parsed.envContext } : {}),
      ...(Array.isArray(parsed.compactions) ? { compactions: parsed.compactions } : {}),
      // 上下文块 / ref 水位 / usage 锚点 / nudge 水位：随 session 恢复，否则压缩后失忆
      ...(Array.isArray(parsed.contextBlocks) ? { contextBlocks: parsed.contextBlocks } : {}),
      ...(typeof parsed.contextRefSeq === 'number' && Number.isFinite(parsed.contextRefSeq)
        ? { contextRefSeq: parsed.contextRefSeq }
        : {}),
      ...(parsed.contextUsageAnchor ? { contextUsageAnchor: parsed.contextUsageAnchor } : {}),
      ...(parsed.contextNudgeState ? { contextNudgeState: parsed.contextNudgeState } : {}),
      ...(parsed.lastRunStats ? { lastRunStats: parsed.lastRunStats } : {}),
      ...(parsed.lastError &&
      typeof parsed.lastError.message === 'string' &&
      typeof parsed.lastError.at === 'string'
        ? { lastError: parsed.lastError }
        : {}),
      // 上下文遥测（usageTotals / usageDaily / cacheHits）：重启后恢复，否则再次落盘会丢累计数据
      ...(parsed.contextTelemetry ? { contextTelemetry: parsed.contextTelemetry } : {}),
      ...(Array.isArray(parsed.lastTruncations)
        ? { lastTruncations: parsed.lastTruncations }
        : parsed.lastTruncation
          ? // 旧单对象格式兼容：包装为单元素数组（栈）
            { lastTruncations: [parsed.lastTruncation] }
          : {}),
      ...(typeof parsed.msgSeq === 'number' && Number.isFinite(parsed.msgSeq)
        ? { msgSeq: parsed.msgSeq }
        : {}),
    };
    // 存量修复：用户中断工具时旧实现把结果追加到用户消息之后，
    // 形成 assistant(tool_calls) → user → tool 的错位（摘要请求会 HTTP 400）。
    // 先把已有结果搬回所属 assistant 之后，再对仍缺失的结果补错误消息。
    const reordered = repairToolPairOrder(session.messages);
    if (journal.badLines > 0) {
      this.logger.warn('agent: tool journal has malformed lines (skipped)', {
        sessionId,
        badLines: journal.badLines,
      });
    }
    const recoveredCount = recoverDanglingFromJournal(
      session.messages,
      journal.records as Parameters<typeof recoverDanglingFromJournal>[1],
    );
    if (recoveredCount > 0) {
      this.logger.warn('agent: recovered tool results from journal', {
        sessionId,
        recovered: recoveredCount,
      });
    }
    // 剩余缺失才补错误占位，恢复配对（否则 session 复用时 provider 报 HTTP 400）
    const healedCount = healDanglingToolCalls(session.messages);
    if (healedCount > 0) {
      this.logger.warn(t('agent.healedDanglingToolCalls', { count: healedCount }), {
        sessionId,
      });
    }
    this.sessionFiles.set(session.id, {
      dir: this.sessionFiles.get(session.id)?.dir ?? FALLBACK_SESSION_DIR,
      filePath,
    });
    this.sessions.set(session.id, session);
    this.evictSessions();
    if (dirty || healedCount > 0 || reordered > 0 || recoveredCount > 0) {
      // 重写瘦身：旧 systemPrompt 等废弃字段不再写入，自然消失；自愈/恢复结果落盘
      if (asyncPersist) this.enqueueSave(session);
      else this.saveSessionNow(session);
    }
    return session;
  }

  /** session 文件路径（异步版）：优先内存索引/总管索引，未命中才异步扫描目录 */
  private async sessionFilePathAsync(sessionId: string): Promise<string> {
    const sid = safeSessionId(sessionId);
    const known = this.sessionFiles.get(sid);
    if (known) {
      try {
        await statAsync(known.filePath);
        return known.filePath;
      } catch {
        // 文件已不在原位置：继续走索引/扫描
      }
    }
    const indexedDir = this.resolveSessionDir(sessionId);
    if (indexedDir) {
      const rel = safeRelDir(indexedDir) || FALLBACK_SESSION_DIR;
      const indexed = join(this.tasksDir, rel, `${sid}.json`);
      this.sessionFiles.set(sid, { dir: rel, filePath: indexed });
      return indexed;
    }
    const diskDir = await this.findDirOnDiskAsync(sid);
    const fallbackDir = diskDir ?? FALLBACK_SESSION_DIR;
    const filePath = join(this.tasksDir, fallbackDir, `${sid}.json`);
    this.sessionFiles.set(sid, { dir: fallbackDir, filePath });
    return filePath;
  }

  /** 兜底扫描（异步）：在分组目录（一级 / 二级嵌套）定位 <sid>.json 既有文件 */
  private async findDirOnDiskAsync(sid: string): Promise<string | null> {
    try {
      const top = await readdirAsync(this.tasksDir, { withFileTypes: true });
      for (const entry of top) {
        if (!entry.isDirectory()) continue;
        const d1Abs = join(this.tasksDir, entry.name);
        try {
          await statAsync(join(d1Abs, `${sid}.json`));
          return entry.name;
        } catch {
          // 一级目录无此文件：继续检查二级目录
        }
        let subs;
        try {
          subs = await readdirAsync(d1Abs, { withFileTypes: true });
        } catch {
          continue;
        }
        for (const sub of subs) {
          if (!sub.isDirectory()) continue;
          try {
            await statAsync(join(d1Abs, sub.name, `${sid}.json`));
            return `${entry.name}/${sub.name}`;
          } catch {
            // 继续扫描
          }
        }
      }
    } catch {
      // 扫描失败交由调用方回退默认组
    }
    return null;
  }

  /**
   * 钉住运行中的会话：pin 后该会话的引用被锁定——
   * `get`/`getOrCreate` 恒返回同一对象，`evictSessions`/`invalidate`/`loadFromDisk` 均跳过。
   * 引用计数支持同一会话的并发 run（引导续跑等）；最后一个 unpin 才真正解除。
   */
  pin(sessionId: string, session: Session): void {
    const cur = this.pinnedSessions.get(sessionId);
    if (cur) {
      cur.session = session;
      cur.count += 1;
    } else {
      this.pinnedSessions.set(sessionId, { session, count: 1 });
    }
    this.sessions.set(sessionId, session);
  }

  /** 解除钉住（引用计数归零后会话重新参与 LRU 淘汰） */
  unpin(sessionId: string): void {
    const cur = this.pinnedSessions.get(sessionId);
    if (!cur) return;
    if (cur.count <= 1) this.pinnedSessions.delete(sessionId);
    else cur.count -= 1;
  }

  /** 把内存条目重新指向权威会话（运行中每轮调用；不做磁盘 IO） */
  adopt(sessionId: string, session: Session): void {
    this.sessions.set(sessionId, session);
  }

  /** 只读内存条目，不触发 loadFromDisk（运行中身份诊断用） */
  peek(sessionId: string): Session | undefined {
    return this.sessions.get(sessionId);
  }

  /** 只读钉住表中的权威对象（run 收尾用；未钉住返回 undefined） */
  pinnedSession(sessionId: string): Session | undefined {
    return this.pinnedSessions.get(sessionId)?.session;
  }

  /** 获取或创建会话（系统提示词不持久化，每次 run 由 engine 实时构建并拼接进发送视图） */
  getOrCreate(sessionId: string): Session {
    const pinned = this.pinnedSessions.get(sessionId);
    if (pinned) {
      // 运行中会话：绝不从磁盘重载出第二个对象
      this.sessions.set(sessionId, pinned.session);
      return pinned.session;
    }
    let session: Session | null = this.sessions.get(sessionId) ?? null;
    if (!session) {
      // 冗余保护：尝试从磁盘加载
      session = this.loadFromDisk(sessionId);
    }
    if (!session) {
      session = {
        id: sessionId,
        messages: [],
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        totalTokens: 0,
        contextFiles: [],
      };
      this.sessions.set(sessionId, session);
      this.markDirty(session);
      this.logger.debug(t('agent.sessionCreated', { sessionId }));
    }
    return session;
  }

  get(sessionId: string): Session | null {
    const pinned = this.pinnedSessions.get(sessionId);
    if (pinned) {
      // 运行中会话：即使 map 条目被外部删除/替换，也返回 run 的权威对象
      this.sessions.set(sessionId, pinned.session);
      this.touchSession(sessionId);
      return pinned.session;
    }
    let session = this.sessions.get(sessionId) ?? null;
    if (!session) {
      // 冗余保护：尝试从磁盘加载
      session = this.loadFromDisk(sessionId);
    } else {
      this.touchSession(sessionId);
    }
    return session;
  }

  /**
   * 外部文件变化：丢弃内存缓存与待刷盘标记，下次访问从磁盘重新加载。
   * 只用于非运行中的会话（运行中由流式事件维护，避免与落盘并发冲突）。
   */
  invalidate(sessionId: string): void {
    const sid = safeSessionId(sessionId);
    // 运行中会话已钉住：文件监听/外部删除都不得丢弃内存权威对象
    if (this.pinnedSessions.has(sessionId) || this.pinnedSessions.has(sid)) return;
    this.sessions.delete(sid);
    this.dirtySessions.delete(sid);
    // 丢弃待写入引用：外部已改动文件，继续用旧对象回写会覆盖外部修改
    this.pendingSessions.delete(sid);
    // 一并丢弃路径索引：文件可能已被外部删除，保留旧路径会在下次写入时把文件重新建出来
    this.sessionFiles.delete(sid);
  }

  /**
   * 会话文件是否仍存在于任务目录（外部删除判定用）。
   * 覆盖「文件被内部移组/归位」：旧路径删除事件不代表任务消失，只要新路径仍有文件即为存在。
   */
  hasSessionFile(sessionId: string): boolean {
    const sid = safeSessionId(sessionId);
    if (getExistingStateDb(this.env)?.hasSession(sessionId)) return true;
    const known = this.sessionFiles.get(sid);
    if (known && existsSync(known.filePath)) return true;
    return this.findDirOnDisk(sid) !== null;
  }

  /**
   * 可见消息缓存：分页每次 getHistory 都全量 filter 在大会话上是 pure waste。
   * 以「messages.length + 软删除版本」为 key，软删除/恢复/追加时自动失效。
   */
  private readonly visibleCache = new WeakMap<Session, { key: string; list: AgentMessage[] }>();

  getVisibleMessages(session: Session): AgentMessage[] {
    const key = `${session.messages.length}:${session.visibilityVersion ?? 0}`;
    const cached = this.visibleCache.get(session);
    if (cached && cached.key === key) return cached.list;
    const list = session.messages.filter((m) => !m.deletedAt);
    this.visibleCache.set(session, { key, list });
    return list;
  }

  /** LRU 触碰：把最近访问的会话移到 Map 末尾（淘汰从头部开始） */
  private touchSession(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;
    this.sessions.delete(sessionId);
    this.sessions.set(sessionId, session);
  }

  /** 内存会话数超限时淘汰最久未访问且非脏、且未被钉住的会话（1GB 低内存机防 OOM） */
  private evictSessions(): void {
    while (this.sessions.size > SessionStore.MAX_CACHED_SESSIONS) {
      let victim: string | null = null;
      for (const id of this.sessions.keys()) {
        // 运行中会话：绝不淘汰
        if (this.pinnedSessions.has(id)) continue;
        // 脏会话尚未落盘：跳过，继续找下一个可淘汰者（不能直接 return，否则一个脏会话会卡死整个淘汰）
        if (this.dirtySessions.has(id)) continue;
        victim = id;
        break;
      }
      if (!victim) return;
      this.sessions.delete(victim);
    }
  }

  list(): Session[] {
    // 全量遍历才加载全部会话（跨 session 检索 / MCP 列表 / 旧版兜底）；
    // 正常 UI 首屏不会走到这里，避免启动时 45MB JSON 解析。
    this.ensureAllLoaded();
    // 钉住但不在 map 的会话（例如刚好被外部失效）补进返回值
    for (const [id, entry] of this.pinnedSessions) {
      if (!this.sessions.has(id)) this.sessions.set(id, entry.session);
    }
    return Array.from(this.sessions.values());
  }

  delete(sessionId: string): void {
    this.sessions.delete(sessionId);
    this.dirtySessions.delete(sessionId);
    this.pendingSessions.delete(sessionId);
    this.dbStates.delete(sessionId);
    const usageTimer = this.usageSnapshotTimers.get(sessionId);
    if (usageTimer) {
      clearTimeout(usageTimer);
      this.usageSnapshotTimers.delete(sessionId);
    }
    this.sessionFiles.delete(safeSessionId(sessionId));
    try {
      getExistingStateDb(this.env)?.deleteSession(sessionId);
    } catch {
      // DB 删除失败不阻塞 JSON 清理
    }
    try {
      const filePath = this.sessionFilePath(sessionId);
      // journal 与会话同生命周期：先删 journal 再删会话文件
      removeToolResultJournal(filePath);
      if (existsSync(filePath)) {
        unlinkSync(filePath);
      }
    } catch (err) {
      this.logger.warn(t('agent.deleteSessionFailed'), {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  // ========================================================================
  // 上下文文件轨迹（供 WS context-updated 推送使用）
  // ========================================================================

  /** 追加/更新上下文文件轨迹（归一化匹配：相对/绝对形态指向同一文件视为同一条记录，更新 reason 不改 path） */
  addContextFile(sessionId: string, file: ContextFile): void {
    const session = this.get(sessionId);
    if (!session) return;
    const list = session.contextFiles;
    const base = session.lastCwd ?? process.cwd();
    const key = this.pathKey(file.path, base);
    const existing = list.find((f) => this.pathKey(f.path, base) === key);
    if (existing) {
      existing.reason = file.reason;
    } else {
      // 显式字段拷贝：防止调用方传入的运行时字段（missing）被持久化进 session
      list.push({ path: file.path, reason: file.reason, tokens: file.tokens });
    }
    this.markDirty(session);
  }

  /**
   * move 迁移：轨迹中解析后等于 oldAbs 的记录（相对/绝对形态统一匹配）更新为新路径
   * （保持原记录的相对/绝对形态），reason 置 'move'；无匹配时新增新路径记录（旧版行为）。
   * 匹配多条（相对+绝对双形态并存）时合并为一条，防止旧路径残留被误判为丢失。
   */
  migrateContextFilesForMove(sessionId: string, oldAbs: string, newAbs: string): void {
    const session = this.get(sessionId);
    if (!session) return;
    const list = session.contextFiles;
    const base = session.lastCwd ?? process.cwd();
    const oldKey = this.pathKey(oldAbs, base);
    const matched = list.filter((f) => this.pathKey(f.path, base) === oldKey);
    if (matched.length === 0) {
      list.push({ path: newAbs, reason: 'move' });
    } else {
      const first = matched[0];
      first.path = this.sameFormPath(first.path, newAbs, base);
      first.reason = 'move';
      for (let i = list.length - 1; i >= 0; i--) {
        if (list[i] !== first && this.pathKey(list[i].path, base) === oldKey) {
          list.splice(i, 1);
        }
      }
    }
    this.markDirty(session);
  }

  /** 记录最近一次 run 的工作目录（变化时持久化；相对路径校验/匹配的基准） */
  setLastCwd(session: Session, cwd: string): void {
    if (!cwd || session.lastCwd === cwd) return;
    session.lastCwd = cwd;
    this.markDirty(session);
  }

  /** 路径归一化键：相对路径基于 base 解析为绝对路径；Windows 下大小写不敏感（对齐 roots.ts 先例） */
  private pathKey(p: string, base: string): string {
    try {
      const abs = isAbsolute(p) ? p : resolve(base, p);
      return process.platform === 'win32' ? abs.toLowerCase() : abs;
    } catch {
      return process.platform === 'win32' ? p.toLowerCase() : p;
    }
  }

  /** 形态保持：旧记录为相对路径且新绝对路径仍在 base 下时，新路径转相对形态；否则用绝对路径 */
  private sameFormPath(oldPath: string, newAbs: string, base: string): string {
    if (!isAbsolute(oldPath)) {
      try {
        const rel = relative(base, newAbs);
        if (rel && !rel.startsWith('..') && !isAbsolute(rel)) return rel;
      } catch {
        // 转换失败回退绝对路径
      }
    }
    return newAbs;
  }

  /** 获取某 session 的上下文文件列表 */
  getContextFiles(sessionId: string): ContextFile[] {
    const session = this.get(sessionId);
    return session ? [...session.contextFiles] : [];
  }

  /** 估算某 session 上下文文件的累计 token 数（粗略：path 长度 / 2） */
  estimateContextTokens(sessionId: string): number {
    const session = this.get(sessionId);
    if (!session) return 0;
    return session.contextFiles.reduce(
      (sum, f) => sum + Math.ceil((f.path.length + (f.tokens ?? 0)) / 2),
      0,
    );
  }

  /**
   * 添加用户消息（clientMessageId 幂等：同一身份重复到达时不再追加）。
   * @param attachments 附件绝对路径（为空/缺省时不写该字段，保持旧数据紧凑）
   * @param clientMessageId 前端生成的消息 id（前端据此与本地乐观副本对齐去重；缺省不写）
   * @returns 实际存在于会话中的用户消息（新建或已存在的同身份消息）
   */
  addUserMessage(
    session: Session,
    content: string,
    attachments?: string[],
    clientMessageId?: string,
  ): AgentMessage {
    // 纵深防御：WS 重复帧/重连补发可能让同一条消息到达两次；
    // 已有同身份用户消息时直接复用，避免历史出现两份相同提问（模型复读/上下文错乱）。
    if (clientMessageId) {
      const existing = session.messages.find(
        (m) => m.role === 'user' && m.clientMessageId === clientMessageId,
      );
      if (existing) return existing;
    }
    const message: AgentMessage = {
      role: 'user',
      content,
      ...(attachments && attachments.length > 0 ? { attachments } : {}),
      ...(clientMessageId ? { clientMessageId } : {}),
      timestamp: new Date().toISOString(),
    };
    session.messages.push(message);
    session.updatedAt = message.timestamp ?? new Date().toISOString();
    this.markDirty(session);
    return message;
  }

  /** 设置会话级权限模式（变化时持久化；引擎每次 run 解析后调用） */
  setPermissionMode(session: Session, mode: PermissionMode): void {
    if (session.permissionMode === mode) return;
    session.permissionMode = mode;
    session.updatedAt = new Date().toISOString();
    this.markDirty(session);
  }

  /** 切换会话自动选模开关（开启时清空旧的锁定，等待下一轮重新选择） */
  setAutoModelEnabled(session: Session, enabled: boolean): void {
    session.autoModelEnabled = enabled;
    delete session.autoModelId;
    delete session.autoReasoningEffort;
    delete session.autoReasoningLabel;
    delete session.autoModelReason;
    delete session.autoModelSelectedAt;
    delete session.autoModelFallback;
    session.updatedAt = new Date().toISOString();
    this.markDirty(session);
  }

  /** 写入自动选模结果（锁定/沿用模型 + 挡位 + 理由 + 是否回退） */
  setAutoModelSelection(
    session: Session,
    selection: {
      modelId: string;
      reasoningEffort: string;
      reasoningLabel?: string;
      reason: string;
      fallback: boolean;
    },
  ): void {
    session.autoModelEnabled = true;
    session.autoModelId = selection.modelId;
    session.autoReasoningEffort = selection.reasoningEffort;
    if (selection.reasoningLabel) session.autoReasoningLabel = selection.reasoningLabel;
    else delete session.autoReasoningLabel;
    session.autoModelReason = selection.reason;
    session.autoModelSelectedAt = new Date().toISOString();
    if (selection.fallback) session.autoModelFallback = true;
    else delete session.autoModelFallback;
    session.updatedAt = new Date().toISOString();
    this.markDirty(session);
  }

  /**
   * 追加一条内部智能体消息（多智能体总线注入）。
   * 采用 role='user' + name 的既有 harness 约定（与 env-context / 时间提示一致），
   * 兼容所有 provider；前端按 name 不渲染为用户消息，模型视图照常可见。
   */
  addAgentMessage(session: Session, content: string, name: string): void {
    session.messages.push({
      role: 'user',
      name,
      content,
      timestamp: new Date().toISOString(),
    });
    session.updatedAt = new Date().toISOString();
    this.markDirty(session);
  }

  /** 写入最近一次 run 统计（不落盘，由调用方按需 persistSession） */
  setLastRunStats(session: Session, stats: RunStats): void {
    session.lastRunStats = stats;
  }

  /** 记录最近一次 run 的失败（侧边栏/分组错误态的唯一事实源） */
  setLastError(session: Session, message: string): void {
    const text = message.trim().slice(0, 2000) || 'error';
    session.lastError = { message: text, at: new Date().toISOString() };
    session.updatedAt = session.lastError.at;
    this.markDirty(session);
  }

  /** 清空最近一次 run 的失败（无值时跳过，避免无意义落盘） */
  clearLastError(session: Session): void {
    if (!session.lastError) return;
    delete session.lastError;
    session.updatedAt = new Date().toISOString();
    this.markDirty(session);
  }

  /**
   * 按当前可见历史重算 lastError（撤回/恢复后调用）：
   * 最后一条可见消息是错误卡片 → 保留错误；否则清空。
   */
  recomputeLastError(session: Session): void {
    const visible = session.messages.filter((m) => !m.deletedAt);
    const last = visible[visible.length - 1];
    if (last?.isError) this.setLastError(session, last.content);
    else this.clearLastError(session);
  }

  /**
   * 消耗并返回下一个会话级消息序号（engine 逐 turn 取号，拼成 `<sessionId>#<msgSeq>`）。
   * 首次调用时做旧数据初始化：取「当前消息数」与「历史 messageId 的最大 # 后缀」的较大值，
   * 保证旧会话（`#<turn>` 每 run 从 1 计数留下的重复 id / `#<length+turn>` 时代的 id）
   * 之后的新 id 严格大于一切已存在的 id，永不回撞。
   */
  nextMsgSeq(session: Session): number {
    if (
      typeof session.msgSeq !== 'number' ||
      !Number.isFinite(session.msgSeq) ||
      session.msgSeq < 0
    ) {
      let max = session.messages.length;
      for (const m of session.messages) {
        if (typeof m.messageId !== 'string') continue;
        const suffix = Number(m.messageId.split('#').pop());
        if (Number.isFinite(suffix) && suffix > max) max = suffix;
      }
      session.msgSeq = max;
    }
    session.msgSeq += 1;
    this.markDirty(session);
    return session.msgSeq;
  }

  /** 添加 assistant 消息（含可能的 tool_calls）；messageId = 本轮流式身份（`<sessionId>#<msgSeq>`） */
  addAssistantMessage(
    session: Session,
    content: string,
    toolCalls?: AgentMessage['toolCalls'],
    thinking?: string,
    messageId?: string,
    thinkingMs?: number,
    thinkingSignature?: string,
  ): void {
    session.messages.push({
      role: 'assistant',
      content,
      toolCalls,
      thinking,
      messageId,
      ...(thinkingMs != null ? { thinkingMs } : {}),
      ...(thinkingSignature ? { thinkingSignature } : {}),
      timestamp: new Date().toISOString(),
    });
    session.updatedAt = new Date().toISOString();
    this.markDirty(session);
  }

  /**
   * 添加工具结果消息。
   *
   * 必须紧跟所属 assistant（而不是无条件 append 到数组尾部）：
   * 用户在长耗时工具执行中插话时，尾部 append 会形成
   * `assistant(tool_calls) → user → tool` 的错位，导致：
   *   - 发送视图 sanitize 丢弃该工具结果（模型看不到中止/结果）；
   *   - 摘要请求缺少 tool_result 配对 → provider HTTP 400（压缩反复失败）。
   * 插入点 = 所属 assistant 之后、其已有连续 tool 结果之后；找不到 owner 才回退 append。
   */
  addToolMessage(
    session: Session,
    toolCallId: string,
    content: string,
    name?: string,
    extra?: {
      isError?: boolean;
      metadata?: Record<string, unknown>;
      images?: string[];
      /** 原始完整结果（summary 模式下 content 是摘要，journal 必须留原文以便恢复） */
      originalContent?: string;
    },
  ): void {
    // 1. 先同步写恢复日志：工具结果产生的这一刻就落盘，进程崩溃/覆盖后可恢复
    try {
      appendToolResultJournal(toolJournalPath(this.sessionFilePath(session.id)), {
        v: 1,
        toolCallId,
        content: extra?.originalContent ?? content,
        ...(name ? { name } : {}),
        ...(extra?.isError ? { isError: true } : {}),
        ...(extra?.images && extra.images.length > 0 ? { images: extra.images } : {}),
        ...(extra?.metadata ? { metadata: extra.metadata } : {}),
        ts: new Date().toISOString(),
      });
    } catch (err) {
      this.logger.error('agent: tool journal append failed', {
        sessionId: session.id,
        toolCallId,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    const images = extra?.images;
    const toolMessage: AgentMessage = {
      role: 'tool',
      content,
      toolCallId,
      name,
      isError: extra?.isError,
      metadata: extra?.metadata,
      ...(images && images.length > 0 ? { images } : {}),
      timestamp: new Date().toISOString(),
    };

    let insertAt = -1;
    for (let i = session.messages.length - 1; i >= 0; i--) {
      const m = session.messages[i];
      if (m.role !== 'assistant' || !m.toolCalls?.some((tc) => tc.id === toolCallId)) continue;
      let j = i + 1;
      while (j < session.messages.length && session.messages[j].role === 'tool') j++;
      insertAt = j;
      break;
    }
    if (insertAt >= 0) session.messages.splice(insertAt, 0, toolMessage);
    else session.messages.push(toolMessage);

    session.updatedAt = new Date().toISOString();
    // 2. 立即入队落盘（不走 2 秒防抖）：journal 已兜底，但主文件也应尽快反映最新结果
    this.enqueueSave(session);
  }

  /**
   * 添加「模型请求失败」系统错误消息（持久化）。
   * 纯 UI 展示：name = system-error，view-builder 构建发送视图时排除，永不发给 LLM；
   * 刷新后由历史恢复渲染为红色错误卡片（不再依赖前端临时事件）。
   */
  addSystemErrorMessage(
    session: Session,
    content: string,
    metadata: { providerError: string; errorCode?: string },
    messageId?: string,
  ): void {
    session.messages.push({
      role: 'assistant',
      name: SYSTEM_ERROR_MSG_NAME,
      content,
      isError: true,
      metadata,
      ...(messageId ? { messageId } : {}),
      timestamp: new Date().toISOString(),
    });
    session.updatedAt = new Date().toISOString();
    this.markDirty(session);
  }

  // ========================================================================
  // 消息撤回（截断）与恢复（redo）
  // ========================================================================

  /**
   * 定位目标用户消息索引：
   * 1) timestamp 最接近 messageTimestamp（±5 分钟内）的未删除 user 消息；
   * 2) 回退：从后往前第一条 content 完全匹配的未删除 user 消息。
   * 找不到返回 -1。
   */
  locateUserMessage(session: Session, messageTimestamp: string, content: string): number {
    const target = Date.parse(messageTimestamp);
    let bestIdx = -1;
    let bestDelta = Number.POSITIVE_INFINITY;
    if (!Number.isNaN(target)) {
      for (let i = 0; i < session.messages.length; i++) {
        const m = session.messages[i];
        if (m.role !== 'user' || m.deletedAt) continue;
        if (!m.timestamp) continue;
        const delta = Math.abs(Date.parse(m.timestamp) - target);
        if (delta < bestDelta) {
          bestDelta = delta;
          bestIdx = i;
        }
      }
      if (bestIdx !== -1 && bestDelta <= 5 * 60 * 1000) return bestIdx;
    }
    // 回退：从后往前 content 精确匹配
    for (let i = session.messages.length - 1; i >= 0; i--) {
      const m = session.messages[i];
      if (m.role !== 'user' || m.deletedAt) continue;
      if (m.content === content) return i;
    }
    return bestIdx !== -1 && bestDelta <= 5 * 60 * 1000 ? bestIdx : -1;
  }

  /**
   * 从目标用户消息起（含其后全部）标记软删除（索引基于 session.messages 全数组）。
   * 嵌套撤回：已在更早窗口中软删除的消息保持标记（deletedAt 不覆盖）。
   * @returns 被标记的消息数量（0 表示目标索引无效或无可删）
   */
  truncateFrom(session: Session, targetIndex: number): number {
    if (targetIndex < 0 || targetIndex >= session.messages.length) return 0;
    const now = new Date().toISOString();
    let count = 0;
    for (let i = targetIndex; i < session.messages.length; i++) {
      if (!session.messages[i].deletedAt) {
        session.messages[i].deletedAt = now;
        session.visibilityVersion = (session.visibilityVersion ?? 0) + 1;
        count++;
      }
    }
    if (count > 0) {
      session.updatedAt = now;
      this.saveSessionNow(session);
    }
    return count;
  }

  /**
   * 恢复单个截断窗口：仅清除该窗口起点时间戳之后的软删除标记（嵌套窗口内层保持撤回状态）。
   * 调用方（engine）负责先 pop lastTruncations 栈顶。
   * @returns 恢复的消息数量
   */
  restoreTruncatedWindow(session: Session, beforeTimestamp: string): number {
    const fromMs = Date.parse(beforeTimestamp);
    let restored = 0;
    for (const m of session.messages) {
      if (!m.deletedAt) continue;
      const ts = m.timestamp ? Date.parse(m.timestamp) : Number.NaN;
      // 窗口起点之前的消息属于更早的撤回窗口，保持软删除（时间不可解析时保守恢复：
      // 撤回场景目标消息必有 timestamp，此处仅防御脏数据）
      if (!Number.isNaN(fromMs) && !Number.isNaN(ts) && ts < fromMs) continue;
      m.deletedAt = undefined;
      session.visibilityVersion = (session.visibilityVersion ?? 0) + 1;
      restored++;
    }
    if (restored > 0) {
      session.updatedAt = new Date().toISOString();
      this.saveSessionNow(session);
    }
    return restored;
  }

  /**
   * 公共持久化入口（供 engine 在 run 结束/截断后写入）。
   * 保持**同步**语义：关键状态（最后一轮回复/截断/恢复）必须立即落盘，
   * 调用方与测试都依赖「返回后文件已更新」。高频防抖路径（markDirty）才走异步队列。
   */
  persistSession(session: Session): void {
    if (this.saveSessionNow(session)) {
      // 会话文件已包含全部工具结果，且单实例锁保证不会被其他进程覆盖 → 清空恢复日志
      clearToolResultJournal(toolJournalPath(this.sessionFilePath(session.id)));
      this.scheduleUsageSnapshot(session);
    }
  }

  /** 合并 300ms 内的多次用量快照请求：不在 persistSession 主路径同步遍历全部消息 */
  private scheduleUsageSnapshot(session: Session): void {
    const existing = this.usageSnapshotTimers.get(session.id);
    if (existing) clearTimeout(existing);
    const timer = setTimeout(() => {
      this.usageSnapshotTimers.delete(session.id);
      this.persistUsageSnapshotNow(session);
    }, 300);
    timer.unref?.();
    this.usageSnapshotTimers.set(session.id, timer);
  }

  /**
   * 轮次边界写用量快照到 SQLite：usage 路由直接聚合小行，不再 fs.watch 重解析整份会话。
   * 仅在 DB 已存在（或本会话已切换 DB）时写；纯小 JSON 且未迁移的环境不额外创建 DB。
   */
  private persistUsageSnapshotNow(session: Session): void {
    try {
      const db = this.dbStates.has(session.id)
        ? getOrCreateStateDb(this.env)
        : getExistingStateDb(this.env);
      if (!db) return;
      if (this.skillNamesCache === null) {
        this.skillNamesCache = loadSkillNamesSync(this.env);
      }
      const dir = this.resolveSessionDir(session.id) ?? FALLBACK_SESSION_DIR;
      const entry = extractUsageEntry(session, dir, session.updatedAt, this.skillNamesCache);
      if (entry) {
        db.upsertUsage(session.id, JSON.stringify(entry), session.updatedAt);
      }
    } catch (err) {
      this.logger.debug('agent: usage snapshot persist failed', {
        sessionId: session.id,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /**
   * 入队异步落盘：同一路径串行（避免并发 rename 覆盖），JSON 序列化在队列内完成。
   * 失败只记日志（下一次防抖/关键路径会重试）。
   */
  private enqueueSave(session: Session): void {
    if (this.shouldUseDb(session)) {
      const queueKey = `db:${session.id}`;
      this.pendingSessions.set(session.id, session);
      if (this.writeQueues.has(queueKey)) {
        this.resaveRequested.add(queueKey);
        return;
      }
      const next = Promise.resolve()
        .then(() => {
          this.saveSessionToDb(session);
        })
        .catch((err) => {
          this.logger.error(t('agent.saveSessionFailed'), {
            sessionId: session.id,
            error: err instanceof Error ? err.message : String(err),
          });
        })
        .finally(() => {
          if (this.writeQueues.get(queueKey) === next) this.writeQueues.delete(queueKey);
          if (this.resaveRequested.delete(queueKey)) {
            const latest = this.pendingSessions.get(session.id);
            if (latest) {
              this.enqueueSave(latest);
              return;
            }
          }
          this.pendingSessions.delete(session.id);
        });
      this.writeQueues.set(queueKey, next);
      return;
    }
    const filePath = this.sessionFilePath(session.id);
    this.pendingSessions.set(session.id, session);
    // 目录创建是幂等的小操作（首次落盘时保证父目录存在；异步写本身不建目录）
    try {
      mkdirSync(dirname(filePath), { recursive: true });
    } catch {
      // 创建失败交由异步写报错（超时/权限等）
    }
    // 合并：已有在途写入时只登记「稍后补写一次」，避免工具结果密集时每条都全量序列化
    if (this.writeQueues.has(filePath)) {
      this.resaveRequested.add(filePath);
      return;
    }
    const next = Promise.resolve()
      .then(async () => {
        const data = JSON.stringify(session, null, 2);
        await atomicWriteFileAsync(filePath, data);
      })
      .catch((err) => {
        this.logger.error(t('agent.saveSessionFailed'), {
          sessionId: session.id,
          error: err instanceof Error ? err.message : String(err),
        });
      })
      .finally(() => {
        if (this.writeQueues.get(filePath) === next) this.writeQueues.delete(filePath);
        if (this.resaveRequested.delete(filePath)) {
          const latest = this.pendingSessions.get(session.id);
          if (latest) {
            this.enqueueSave(latest);
            return;
          }
        }
        this.pendingSessions.delete(session.id);
      });
    this.writeQueues.set(filePath, next);
  }

  /**
   * 把 todo 快照附加到包含该 toolCallId 的 assistant 消息上（持久化）。
   * 快照仅首次写入（undefined 时冻结）：保留该消息 todo 调用时刻的状态，
   * 后续变更（含全部完成后被清空为 []）不再覆盖，防止历史 todo 卡片消失。
   */
  attachTodoSnapshot(session: Session, toolCallId: string, todos: TodoItem[]): void {
    let wrote = false;
    for (let i = session.messages.length - 1; i >= 0; i--) {
      const m = session.messages[i];
      if (m.role === 'assistant' && m.toolCalls?.some((tc) => tc.id === toolCallId)) {
        if (m.todoSnapshot === undefined) {
          m.todoSnapshot = todos;
          wrote = true;
        }
        break;
      }
    }
    if (wrote) {
      session.updatedAt = new Date().toISOString();
      this.markDirty(session);
    }
  }
}

/**
 * 存量修复：把已存在的 tool 结果移动到所属 assistant 之后（assistant → tool(s) → 其他）。
 *
 * 历史 bug（用户中断工具后结果被 append 到用户消息之后）会形成
 * `assistant(tool_calls) → user → tool`：发送视图 sanitize 会丢弃该结果，
 * 摘要请求会因缺少 tool_result 配对被 provider 拒绝（HTTP 400）。
 * 本函数只做顺序修复，不增删消息；无配对 owner 的孤立 tool 结果保留在末尾。
 * @returns 位置发生变化的 tool 消息数
 */
export function repairToolPairOrder(messages: AgentMessage[]): number {
  const toolMessages = messages.filter((m) => m.role === 'tool');
  if (toolMessages.length === 0) return 0;

  const toolByCallId = new Map<string, AgentMessage[]>();
  for (const m of toolMessages) {
    if (!m.toolCallId) continue;
    const list = toolByCallId.get(m.toolCallId) ?? [];
    list.push(m);
    toolByCallId.set(m.toolCallId, list);
  }

  const consumed = new Set<AgentMessage>();
  const out: AgentMessage[] = [];
  for (const m of messages) {
    if (m.role === 'tool') continue;
    out.push(m);
    if (m.role !== 'assistant' || !m.toolCalls || m.toolCalls.length === 0) continue;
    for (const tc of m.toolCalls) {
      for (const result of toolByCallId.get(tc.id) ?? []) {
        if (consumed.has(result)) continue;
        consumed.add(result);
        out.push(result);
      }
    }
  }
  // 无 owner 的孤立 tool 结果保持（放末尾），不静默删除用户可见消息
  for (const m of toolMessages) if (!consumed.has(m)) out.push(m);

  let moved = 0;
  const previousIndex = new Map(messages.map((m, i) => [m, i]));
  const changed = out.length !== messages.length || out.some((m, i) => messages[i] !== m);
  if (changed) {
    for (const m of toolMessages) {
      if (previousIndex.get(m) !== out.indexOf(m)) moved++;
    }
    messages.splice(0, messages.length, ...out);
  }
  return moved;
}

/**
 * 崩溃自愈：修复悬挂 tool_calls（assistant 带 toolCalls 但缺少对应 tool 结果消息）。
 * 场景：防抖落盘窗口内进程崩溃丢尾部消息 / 旧版中断未补结果。
 * 为每个缺失的 toolCall 补一条 isError 错误结果（紧跟所属 assistant 消息之后），
 * 恢复 tool_use/tool_result 配对，防 session 复用时 provider 报 HTTP 400。
 * @returns 补写的消息数
 */
function healDanglingToolCalls(messages: AgentMessage[]): number {
  const answered = new Set<string>();
  for (const m of messages) {
    if (m.role === 'tool' && m.toolCallId) answered.add(m.toolCallId);
  }
  let inserted = 0;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (m.role !== 'assistant' || !m.toolCalls) continue;
    // toolCall 在本轮的顺序：恢复结果后仍有缺失时，错误占位必须插到正确位置，
    // 不能一律追加到连续 tool 末尾（否则 t3 会跑到已恢复的 t1/t2 前面）。
    const order = new Map(m.toolCalls.map((tc, idx) => [tc.id, idx]));
    for (const tc of m.toolCalls) {
      if (answered.has(tc.id)) continue;
      answered.add(tc.id);
      const want = order.get(tc.id) ?? 0;
      let j = i + 1;
      while (j < messages.length && messages[j].role === 'tool') {
        const callId = messages[j].toolCallId;
        const idx = callId ? order.get(callId) : undefined;
        if (idx !== undefined && idx > want) break;
        j++;
      }
      messages.splice(j, 0, {
        role: 'tool',
        toolCallId: tc.id,
        name: tc.name,
        content:
          tc.name === 'agent'
            ? 'Error: subagent run interrupted by app restart (result not saved). Verify the actual state before re-dispatching; the subagent may have completed part of the work.'
            : 'Error: tool result unavailable (the session was reloaded before the result was recorded). The tool may have executed successfully — verify the actual state (files/browser/todos) before retrying.',
        isError: true,
        metadata: { healed: true, reason: 'tool-result-missing' },
        timestamp: m.timestamp ?? new Date().toISOString(),
      });
      inserted++;
    }
  }
  return inserted;
}
