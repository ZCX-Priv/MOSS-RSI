// src/modules/terminal/persistence.ts
// 终端持久化：把「终端元数据 + 输出缓冲」落盘到 ~/.moss/terminal/sessions/<session>.json。
// 目的：终端本体在后端进程内存，进程重启即丢失；落盘后 terminal.list / terminal.snapshot
// 仍能还原标签与历史（还原项标记为 offline 只读）。
// - 高频输出走 scheduleSave（去抖）；创建/退出/关闭/删除会话走 save。
// - 全部写入为**异步 + 串行写链**：定时器里不做同步序列化/同步磁盘 IO，
//   避免大历史（数百 KB）每 3 秒阻塞事件循环（终端输出卡顿、命令返回慢的根因之一）。
// - 单会话最多保留 MAX_PERSISTED_PER_SESSION 条；单条缓冲截断到 MAX_PERSIST_CHARS。
// - 任何读写/解析失败均静默降级（不阻塞终端运行）。

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmdirSync,
  rmSync,
} from 'node:fs';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

import type { Logger } from '../../core/types';
import { atomicWriteFileAsync } from '../../utils/fs-atomic';
import { type TerminalInfo } from './types';

/** 单个持久化终端条目 */
export interface PersistedTerminal {
  info: TerminalInfo;
  /** 输出历史：**@xterm/addon-serialize 序列化串**（行导向、带 ANSI 颜色、可回放/可回滚）；
   *  serialize 依赖不可用时降级为原始流。 */
  buffer: string;
}

interface PersistedFile {
  sessionId: string;
  terminals: PersistedTerminal[];
}

/** 高频输出落盘间隔（ms）：固定周期而非「持续输出就永远不写」，避免长命令期间内存态无落盘 */
const SAVE_DEBOUNCE_MS = 3000;
/** 单会话最多保留的终端条目数（含离线历史项） */
const MAX_PERSISTED_PER_SESSION = 12;
/** 单条序列化历史字符上限（超限在"行边界"截尾——序列化串不可从中间硬截断，否则回放损坏） */
const MAX_PERSIST_CHARS = 400_000;

/**
 * 序列化历史超限截尾：序列化串是「行导向 + 光标定位」序列，**不能从中间硬切**（会破坏回放）。
 * 只在行边界（\r\n）截断并保留尾部；仅当整串超限时才丢最早的行（超大历史的降级）。
 */
function clipHistory(s: string): string {
  if (s.length <= MAX_PERSIST_CHARS) return s;
  const tail = s.slice(-MAX_PERSIST_CHARS);
  const nl = tail.indexOf('\r\n');
  return nl >= 0 ? tail.slice(nl + 2) : tail;
}

export class TerminalPersistence {
  /** 终端持久化目录：<dataDir>/terminal/sessions */
  private readonly dir: string;
  /** sessionId → (terminalId → 条目) */
  private readonly cache = new Map<string, Map<string, PersistedTerminal>>();
  /** 待写盘的去抖定时器（按会话） */
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  /** 每会话的写链：串行化写盘，避免并发 rename 互相覆盖 */
  private readonly writes = new Map<string, Promise<void>>();
  /** 已尝试惰性加载过的会话（避免每次 list 都读不存在的文件） */
  private readonly sessionLoaded = new Set<string>();
  /** 后台全量载入是否已完成（完成后按 terminalId 全局查找可用） */
  private loadedAll = false;

  constructor(dataDir: string) {
    this.dir = join(dataDir, 'terminal', 'sessions');
  }

  /** 会话文件路径（sessionId 编码为文件名安全形式） */
  private fileOf(sessionId: string): string {
    return join(this.dir, `${encodeURIComponent(sessionId)}.json`);
  }

  /**
   * 启动时全量载入（保留给同步调用/测试；**内核初始化不再调用**）。
   * 终端历史单条可达 400KB×12，同步全量读盘是低配机器启动最大单点之一。
   */
  loadAll(): void {
    if (this.loadedAll) return;
    this.loadedAll = true;
    try {
      if (!existsSync(this.dir)) return;
      for (const name of readdirSync(this.dir)) {
        if (!name.endsWith('.json')) continue;
        this.loadOneFileSync(join(this.dir, name));
      }
    } catch {
      // 目录不可读：忽略
    }
  }

  /**
   * 后台异步全量载入：不阻塞内核启动；完成后 getById 可按 terminalId 全局查找。
   * 与惰性 list 同时发生时以「后写覆盖」也无害（文件内容一致）。
   */
  async loadAllAsync(): Promise<void> {
    if (this.loadedAll) return;
    this.loadedAll = true;
    try {
      if (!existsSync(this.dir)) return;
      const names = await readdir(this.dir);
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        try {
          const raw = JSON.parse(await readFile(join(this.dir, name), 'utf8')) as PersistedFile;
          this.adoptParsed(raw);
        } catch {
          // 单文件损坏：忽略
        }
      }
    } catch {
      // 目录不可读：忽略
    }
  }

  /**
   * 惰性加载单个会话（list 首次访问；文件不存在则记一笔不再重试）。
   * 即使后台全量载入尚未完成也必须读：否则打开任务会短暂看到空终端列表。
   */
  private ensureSessionLoaded(sessionId: string): void {
    if (this.cache.has(sessionId) || this.sessionLoaded.has(sessionId)) return;
    this.sessionLoaded.add(sessionId);
    const file = this.fileOf(sessionId);
    if (!existsSync(file)) return;
    this.loadOneFileSync(file);
  }

  private loadOneFileSync(file: string): void {
    try {
      const raw = JSON.parse(readFileSync(file, 'utf8')) as PersistedFile;
      this.adoptParsed(raw);
    } catch {
      // 单文件损坏：忽略
    }
  }

  private adoptParsed(raw: PersistedFile): void {
    if (!raw || typeof raw.sessionId !== 'string' || !Array.isArray(raw.terminals)) return;
    const map = new Map<string, PersistedTerminal>();
    for (const t of raw.terminals) {
      if (t && t.info && typeof t.info.id === 'string') map.set(t.info.id, t);
    }
    this.cache.set(raw.sessionId, map);
  }

  /** 某会话的条目（快照，按插入序）；未全量载入时惰性读取该会话文件 */
  list(sessionId: string): PersistedTerminal[] {
    this.ensureSessionLoaded(sessionId);
    return Array.from(this.cache.get(sessionId)?.values() ?? []);
  }

  /** 按 terminalId 全局查找（snapshot 还原用） */
  getById(terminalId: string): PersistedTerminal | undefined {
    for (const map of this.cache.values()) {
      const hit = map.get(terminalId);
      if (hit) return hit;
    }
    return undefined;
  }

  /** 覆盖式写入某会话全部条目（截断缓冲 + 限条数）并异步落盘 */
  async save(sessionId: string, entries: PersistedTerminal[]): Promise<void> {
    const trimmed = this.trim(entries);
    this.cache.set(sessionId, new Map(trimmed.map((e) => [e.info.id, e])));
    await this.writeFile(sessionId, trimmed);
  }

  /**
   * 高频输出：去抖落盘。构建函数 `build` 只在去抖到期时执行一次，且允许异步
   * （调用方先等待 headless 解析完成再序列化）。
   *
   * build 必须是惰性的：调用方（TerminalManager.onData）会为**每个输出分片**调用本方法，
   * 若在此处就把 entries 构建好（复制整会话全部终端缓冲），输出量大时呈
   * O(分片数 × 缓冲长度) 的二次开销，是「长命令/脚本特别慢」的放大因素之一。
   */
  scheduleSave(
    sessionId: string,
    build: () => PersistedTerminal[] | Promise<PersistedTerminal[]>,
  ): void {
    // 已有定时器就不重置：输出持续不断时也必须按固定周期落盘（否则等于永不落盘）
    if (this.timers.has(sessionId)) return;
    this.timers.set(
      sessionId,
      setTimeout(() => {
        this.timers.delete(sessionId);
        void (async () => {
          try {
            const trimmed = this.trim(await build());
            // 会话可能已在构建期间被删除：不再写回
            if (!this.cache.has(sessionId)) return;
            this.cache.set(sessionId, new Map(trimmed.map((e) => [e.info.id, e])));
            await this.writeFile(sessionId, trimmed);
          } catch {
            // 单次落盘失败不影响终端运行；下一次定时器会重试
          }
        })();
      }, SAVE_DEBOUNCE_MS),
    );
  }

  /** 等待写盘完成（进程退出/会话删除前尽力 flush，避免丢最后一次写入） */
  async flush(sessionId?: string): Promise<void> {
    if (sessionId) {
      await (this.writes.get(sessionId) ?? Promise.resolve());
      return;
    }
    await Promise.allSettled(Array.from(this.writes.values()));
  }

  /** 删除某会话的持久化（文件 + 缓存 + 待写定时器） */
  remove(sessionId: string): void {
    const t = this.timers.get(sessionId);
    if (t) {
      clearTimeout(t);
      this.timers.delete(sessionId);
    }
    this.cache.delete(sessionId);
    try {
      rmSync(this.fileOf(sessionId), { force: true });
    } catch {
      // 静默
    }
  }

  // ── 内部 ──

  /** 限条数（保留最新）+ 超限历史「行边界截尾」 */
  private trim(entries: PersistedTerminal[]): PersistedTerminal[] {
    return entries.slice(-MAX_PERSISTED_PER_SESSION).map((e) => ({
      info: e.info,
      buffer: clipHistory(e.buffer),
    }));
  }

  /** 异步写文件（按会话串行；同一会话的新写会排在旧写之后） */
  private writeFile(sessionId: string, entries: PersistedTerminal[]): Promise<void> {
    const prev = this.writes.get(sessionId) ?? Promise.resolve();
    const next = prev
      .then(async () => {
        // 排队期间会话被删除 → 放弃写
        if (!this.cache.has(sessionId)) return;
        try {
          await mkdir(this.dir, { recursive: true });
          const body: PersistedFile = { sessionId, terminals: entries };
          await atomicWriteFileAsync(this.fileOf(sessionId), JSON.stringify(body));
        } catch {
          // 落盘失败不致命（内存缓存仍然可用）
        }
      })
      .finally(() => {
        if (this.writes.get(sessionId) === next) this.writes.delete(sessionId);
      });
    this.writes.set(sessionId, next);
    return next;
  }
}

// ============================================================================
// 旧目录布局迁移（terminal-output/ + terminal-cmds/ + terminals/ → terminal/）
// ============================================================================

/**
 * 递归移动目录内容：目标已存在同名文件时保留源文件（不覆盖），
 * 搬空后尝试删除源目录（非空/被占用则保留，下次启动重试）。
 */
function moveTree(from: string, to: string, logger?: Logger): void {
  try {
    mkdirSync(to, { recursive: true });
    for (const entry of readdirSync(from, { withFileTypes: true })) {
      const src = join(from, entry.name);
      const dest = join(to, entry.name);
      if (entry.isDirectory()) {
        moveTree(src, dest, logger);
      } else if (!existsSync(dest)) {
        try {
          renameSync(src, dest);
        } catch (err) {
          logger?.warn('terminal: legacy layout move failed', {
            src,
            error: err instanceof Error ? err.message : String(err),
          });
        }
      }
    }
  } catch {
    // 目录不可读：保留旧目录，下次启动重试
  }
  // 空目录删除用 rmdirSync（规避 Bun on Windows 的 rmSync 空目录 EFAULT 先例）
  try {
    rmdirSync(from);
  } catch {
    // 非空/被占用：保留
  }
}

/**
 * 一次性迁移旧终端目录到统一的 ~/.moss/terminal/ 布局（幂等、失败不阻断启动）：
 *   terminal-output/**  → terminal/output/**
 *   terminal-cmds/**    → terminal/cmds/**
 *   terminals/rc/**     → terminal/rc/**
 *   terminals/*.json    → terminal/sessions/*.json
 * 迁移完成搬空的旧目录即删除；有失败时保留旧目录，下次启动续迁。
 */
export function migrateLegacyTerminalLayout(dataDir: string, logger?: Logger): void {
  const root = join(dataDir, 'terminal');

  const legacyOutput = join(dataDir, 'terminal-output');
  if (existsSync(legacyOutput)) moveTree(legacyOutput, join(root, 'output'), logger);

  const legacyCmds = join(dataDir, 'terminal-cmds');
  if (existsSync(legacyCmds)) moveTree(legacyCmds, join(root, 'cmds'), logger);

  const legacyTerminals = join(dataDir, 'terminals');
  if (!existsSync(legacyTerminals)) return;
  // rc 子目录先搬（避免与 *.json 文件处理交错）
  const legacyRc = join(legacyTerminals, 'rc');
  if (existsSync(legacyRc)) moveTree(legacyRc, join(root, 'rc'), logger);
  try {
    const sessionsDir = join(root, 'sessions');
    for (const name of readdirSync(legacyTerminals)) {
      if (!name.endsWith('.json')) continue;
      const src = join(legacyTerminals, name);
      const dest = join(sessionsDir, name);
      if (existsSync(dest)) continue;
      mkdirSync(sessionsDir, { recursive: true });
      renameSync(src, dest);
    }
  } catch (err) {
    logger?.warn('terminal: legacy sessions move failed', {
      dir: legacyTerminals,
      error: err instanceof Error ? err.message : String(err),
    });
  }
  try {
    rmdirSync(legacyTerminals);
  } catch {
    // 非空/被占用：保留，下次启动重试
  }
}
