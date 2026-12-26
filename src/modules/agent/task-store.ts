// src/modules/agent/task-store.ts
// 任务持久化存储（v4 体系）：
//   ~/.moss/task.json                            总管：分组定义 + task↔session 索引（调度入口）
//   ~/.moss/tasks/<groupId>/task.json            组内任务元信息（TaskItem[]）
//   ~/.moss/tasks/<groupId>/<sessionId>.json     组内各任务的消息历史（由 SessionStore 写入）
// TaskItem.id 即 sessionId（简化模型，1 task ↔ 1 session）
// 旧版单文件 tasks.json + sessions/ 目录在启动时一次性迁移并删除（可重入/幂等）。

import {
  existsSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmdirSync,
  rmSync,
  unlinkSync,
} from 'node:fs';
import { join } from 'node:path';

import { t } from '../../core/i18n';
import type { Environment, Logger } from '../../core/types';
import { readJsonStore, writeJsonStore } from '../filesys/store-io';

export interface TaskItem {
  id: string;
  title: string;
  groupId: string;
  createdAt: string;
  updatedAt: string;
  active?: boolean;
  /** 关联的 sessionId（task.id 即 sessionId） */
  sessionId?: string;
  /** 分组内排序权重（小→前）；缺失视为最后，回退 createdAt 倒序 */
  order?: number;
  /** 侧边对话所属主对话 id（仅隐藏 sidechat 分组任务使用） */
  sideChatParentId?: string;
  /** 侧边对话状态（open = 标签页打开；closed = 仅保留记录） */
  sideChatStatus?: 'open' | 'closed';
}

export interface TaskGroup {
  id: string;
  name: string;
  expanded?: boolean;
  taskCount?: number;
  /** 分组来源：folder = 按工作目录自动创建（空时自动销毁）；manual = 手动新建（允许空状态）。旧数据无该字段视为 manual */
  source?: 'folder' | 'manual';
  /** 相对存储目录（tasks/ 下）：main/<groupId> / subagent / im */
  dir?: string;
  /** 隐藏分组：其会话不出现在侧边栏列表（subagent 衍生会话），但可经卡片/任务页进入 */
  hidden?: boolean;
}

/** 总管 task.json 结构 */
interface TaskRootStore {
  /**
   * 数据版本：4 = 分散存储体系（总管 + 按组目录）；
   * 5 = 分组 expanded 状态后端化；
   * 6 = 类别目录布局：tasks/main/<groupId>、tasks/subagent、tasks/im
   */
  version?: number;
  groups: TaskGroup[];
  /** taskId → { groupId, sessionId }（调度索引：不读组文件即可解析归属） */
  index: Record<string, { groupId: string; sessionId: string }>;
}

/** 旧版单文件结构（仅迁移时读取） */
interface LegacyTaskStore {
  version?: number;
  groups: TaskGroup[];
  tasks: TaskItem[];
}

const STORE_VERSION = 6;
const DEFAULT_GROUP_ID = 'default';
const DEFAULT_GROUP_NAME = '默认任务';
const SUBAGENT_GROUP_ID = 'subagent';
const SIDE_CHAT_GROUP_ID = 'sidechat';
const SIDE_CHAT_GROUP_NAME = 'Side Chat';
const SIDE_CHAT_TITLE = '侧边对话';
const IM_GROUP_ID = 'im';
const IM_GROUP_NAME = 'IM 连接';
/** 普通分组的类别目录（分组目录 = main/<groupId>） */
const MAIN_CATEGORY = 'main';
/** 组内任务元信息文件名（与根总管 task.json 同名，不同层级） */
const GROUP_TASKS_FILE = 'task.json';

/** 组目录名清洗：UUID 与 'default' 均满足；防 `../` 等路径穿越 */
function safeGroupId(id: string): string {
  return id.replace(/[^a-zA-Z0-9_-]/g, '');
}

/**
 * 相对目录清洗：按 `/`（或 `\`）分段清洗，每段仅保留 [a-zA-Z0-9_-]，
 * 丢弃空段（含 `.`/`..`），防路径穿越。用于自定义嵌套分组目录。
 */
function safeRelDir(dir: string): string {
  return dir
    .split(/[\\/]+/)
    .map((s) => s.replace(/[^a-zA-Z0-9_-]/g, ''))
    .filter((s) => s.length > 0)
    .join('/');
}

export class TaskStore {
  /** 总管：~/.moss/task.json */
  private readonly rootPath: string;
  /** 旧版单文件：~/.moss/tasks.json（迁移源，迁移后删除） */
  private readonly legacyPath: string;
  /** 任务根目录：~/.moss/tasks */
  private readonly tasksDir: string;
  /** 旧版会话目录：~/.moss/sessions（迁移源，迁移后删除） */
  private readonly legacySessionsDir: string;
  private readonly logger: Logger;
  private groups!: TaskGroup[];
  private index!: Record<string, { groupId: string; sessionId: string }>;
  /** groupId → 该组任务列表 */
  private readonly tasksByGroup = new Map<string, TaskItem[]>();
  /** 后台分组加载 promise（惰性启动） */
  private readyPromise: Promise<void> | null = null;
  /** 磁盘重载防重入（外部文件热同步） */
  private reloadPromise: Promise<void> | null = null;

  constructor(env: Environment, logger: Logger) {
    this.rootPath = join(env.dataDir, 'task.json');
    this.legacyPath = join(env.dataDir, 'tasks.json');
    this.tasksDir = join(env.dataDir, 'tasks');
    this.legacySessionsDir = join(env.dataDir, 'sessions');
    this.logger = logger;
    this.migrateFromLegacy();
    // 启动只同步读总管 task.json（小文件）；分组扫描与自愈加到 whenReady() 后台执行
    this.loadRootOnly();
  }

  /** 分组索引就绪（后台异步扫描；agent warmup / 任务列表路由触发） */
  whenReady(): Promise<void> {
    if (!this.readyPromise) this.readyPromise = this.loadGroupsAsync();
    return this.readyPromise;
  }

  /** 只读总管：分组定义 + task↔session 索引；各分组任务列表留空待后台填充 */
  private loadRootOnly(): void {
    const root = readJsonStore<Partial<TaskRootStore>>(
      this.rootPath,
      {} as Partial<TaskRootStore>,
      this.logger,
    );
    this.groups = Array.isArray(root.groups) ? root.groups.map((g) => ({ ...g })) : [];
    this.index = root.index && typeof root.index === 'object' ? { ...root.index } : {};
    const needsMigration = root.version !== STORE_VERSION;
    if (needsMigration) {
      this.migrateLayoutV6();
    } else {
      this.normalizeGroupDirs();
    }
    this.tasksByGroup.clear();
    for (const g of this.groups) {
      if (!this.tasksByGroup.has(g.id)) this.tasksByGroup.set(g.id, []);
    }
    // 迁移结果落盘（saveRoot 内部写 STORE_VERSION）；仅在版本不符时触发，后续启动零开销
    if (needsMigration) this.saveRoot();
  }

  /** 分组相对目录：main/<groupId> / subagent / sidechat / im（类别目录布局） */
  private dirForGroup(group: TaskGroup): string {
    // sidechat 必须先于通用 hidden 分支：隐藏分组默认落 subagent，但侧边对话需要独立目录
    if (group.id === SIDE_CHAT_GROUP_ID) return SIDE_CHAT_GROUP_ID;
    if (group.id === SUBAGENT_GROUP_ID || group.hidden === true) return SUBAGENT_GROUP_ID;
    if (group.id === IM_GROUP_ID) return IM_GROUP_ID;
    return `${MAIN_CATEGORY}/${safeGroupId(group.id) || DEFAULT_GROUP_ID}`;
  }

  /** 按分组 id 推导目录（分组定义缺失时的兜底） */
  private dirForId(id: string): string {
    if (id === SIDE_CHAT_GROUP_ID) return SIDE_CHAT_GROUP_ID;
    if (id === SUBAGENT_GROUP_ID) return SUBAGENT_GROUP_ID;
    if (id === IM_GROUP_ID) return IM_GROUP_ID;
    return `${MAIN_CATEGORY}/${safeGroupId(id) || DEFAULT_GROUP_ID}`;
  }

  /** v6 存档规整：补齐类别目录、统一 IM/subagent/sidechat/default 语义 */
  private normalizeGroupDirs(): void {
    for (const g of this.groups) {
      if (g.id === DEFAULT_GROUP_ID) g.source = 'folder';
      if (g.id === SUBAGENT_GROUP_ID) g.hidden = true;
      if (g.id === SIDE_CHAT_GROUP_ID) g.hidden = true;
      if (g.id === IM_GROUP_ID) {
        g.source = 'folder';
        g.hidden = false;
      }
      g.dir = this.dirForGroup(g);
    }
  }

  /**
   * v5 → v6 迁移：把旧分组目录搬入 main/<groupId>、subagent、im 三类。
   * 可重入：源目录不存在或目标已存在时跳过，不丢数据；task.json 冲突按任务 id 合并。
   */
  private migrateLayoutV6(): void {
    // 1) 历史 IM 分组（名称“IM 连接”但 id 随机）统一为 id=im
    const imGroup = this.groups.find((g) => g.name === IM_GROUP_NAME);
    if (imGroup && imGroup.id !== IM_GROUP_ID) {
      const oldId = imGroup.id;
      const already = this.groups.find((g) => g.id === IM_GROUP_ID && g !== imGroup);
      if (already) {
        // 已有规范 im 分组：先合并旧目录内容，再丢弃重复定义
        const oldDir = imGroup.dir ? safeRelDir(imGroup.dir) : safeGroupId(oldId);
        if (oldDir && oldDir !== IM_GROUP_ID) this.moveDirContents(oldDir, IM_GROUP_ID);
        this.groups = this.groups.filter((g) => g !== imGroup);
      } else {
        imGroup.id = IM_GROUP_ID;
      }
      for (const entry of Object.values(this.index)) {
        if (entry.groupId === oldId) entry.groupId = IM_GROUP_ID;
      }
    }

    // 2) 普通分组：旧目录 → 类别目录
    const kept: TaskGroup[] = [];
    const claimedDirs = new Set<string>();
    for (const g of this.groups) {
      if (g.id === DEFAULT_GROUP_ID) {
        g.source = 'folder';
        g.expanded = true;
      } else {
        g.expanded = g.expanded ?? false;
      }
      if (g.id === SUBAGENT_GROUP_ID) g.hidden = true;
      if (g.id === IM_GROUP_ID) {
        g.source = 'folder';
        g.hidden = false;
      }

      const newDir = this.dirForGroup(g);
      const oldDir = g.dir ? safeRelDir(g.dir) : safeGroupId(g.id);
      if (oldDir && oldDir !== newDir) this.moveDirContents(oldDir, newDir);
      g.dir = newDir;

      const taskCount = this.countTasksInDir(newDir);
      const autoGroup = g.source === 'folder' || g.hidden === true || g.id === DEFAULT_GROUP_ID;
      if (taskCount === 0 && autoGroup) {
        this.removeGroupDir(newDir);
        continue;
      }
      if (!existsSync(join(this.tasksDir, newDir))) {
        if (g.source === 'manual' && g.hidden !== true) {
          // 手动空分组：补齐空目录，保证“有文件夹才显示”
          this.writeEmptyGroup(newDir);
        } else {
          continue;
        }
      }
      if (claimedDirs.has(newDir)) continue;
      claimedDirs.add(newDir);
      kept.push(g);
    }
    this.groups = kept;
  }

  /** 读取某目录 task.json 的任务数（不存在视为 0） */
  private countTasksInDir(relDir: string): number {
    const file = join(this.tasksDir, relDir, GROUP_TASKS_FILE);
    if (!existsSync(file)) return 0;
    return readJsonStore<TaskItem[]>(file, [] as TaskItem[], this.logger).filter(
      (tk) => typeof tk?.id === 'string',
    ).length;
  }

  /** 写空组文件（manual 空分组可见性依赖目录存在） */
  private writeEmptyGroup(relDir: string): void {
    try {
      writeJsonStore(join(this.tasksDir, relDir, GROUP_TASKS_FILE), []);
    } catch (err) {
      this.logger.warn('agent: task store create empty group failed', {
        dir: relDir,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** 搬移旧目录中的组文件到新类别目录；目标同名文件按任务 id 合并 */
  private moveDirContents(fromRel: string, toRel: string): void {
    if (!fromRel || fromRel === toRel) return;
    const fromAbs = join(this.tasksDir, fromRel);
    if (!existsSync(fromAbs)) return;
    const toAbs = join(this.tasksDir, toRel);
    try {
      mkdirSync(toAbs, { recursive: true });
      for (const entry of readdirSync(fromAbs, { withFileTypes: true })) {
        if (!entry.isFile()) continue;
        const src = join(fromAbs, entry.name);
        const dest = join(toAbs, entry.name);
        if (existsSync(dest)) {
          if (entry.name === GROUP_TASKS_FILE) this.mergeTaskFiles(dest, src);
          continue;
        }
        renameSync(src, dest);
      }
      rmdirSync(fromAbs);
    } catch {
      // 源目录非空/被占用：保留，下次启动继续迁移（幂等）
    }
    this.pruneEmptyParentDirs(fromRel);
  }

  /** 合并两份组任务文件（按任务 id 去重，目标优先） */
  private mergeTaskFiles(destFile: string, srcFile: string): void {
    try {
      const destTasks = readJsonStore<TaskItem[]>(destFile, [] as TaskItem[], this.logger);
      const srcTasks = readJsonStore<TaskItem[]>(srcFile, [] as TaskItem[], this.logger);
      const byId = new Map<string, TaskItem>();
      for (const tk of [...destTasks, ...srcTasks]) {
        if (typeof tk?.id === 'string' && !byId.has(tk.id)) byId.set(tk.id, tk);
      }
      writeJsonStore(destFile, [...byId.values()]);
      unlinkSync(srcFile);
    } catch (err) {
      this.logger.warn('agent: task store merge group failed', {
        dest: destFile,
        src: srcFile,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** 删除空分组目录（若仍有会话文件则保留，避免误删数据） */
  private removeGroupDir(relDir: string): void {
    const abs = join(this.tasksDir, relDir);
    if (!existsSync(abs)) return;
    try {
      const remaining = readdirSync(abs).filter((name) => name !== GROUP_TASKS_FILE);
      if (remaining.length > 0) return;
      const taskFile = join(abs, GROUP_TASKS_FILE);
      if (existsSync(taskFile)) unlinkSync(taskFile);
      rmdirSync(abs);
      this.pruneEmptyParentDirs(relDir);
    } catch {
      // 被占用/非空：保留，下一轮清理
    }
  }

  /** 重新从磁盘加载总管与分组（外部文件变化热同步用；防重入） */
  async reloadFromDisk(): Promise<void> {
    if (this.reloadPromise) return this.reloadPromise;
    this.reloadPromise = (async () => {
      this.loadRootOnly();
      await this.loadGroupsAsync();
    })().finally(() => {
      this.reloadPromise = null;
    });
    return this.reloadPromise;
  }

  /**
   * 后台加载各分组 task.json + 以文件为真相源自愈索引。
   * 每个一级分组扫描后让出事件循环，避免阻塞首条消息。
   */
  private async loadGroupsAsync(): Promise<void> {
    try {
      if (existsSync(this.tasksDir)) {
        for (const entry of readdirSync(this.tasksDir, { withFileTypes: true })) {
          if (!entry.isDirectory()) continue;
          const d1 = safeGroupId(entry.name);
          if (!d1) continue;
          this.loadGroupDir(d1);
          for (const sub of readdirSync(join(this.tasksDir, entry.name), { withFileTypes: true })) {
            if (!sub.isDirectory()) continue;
            const d2 = safeGroupId(sub.name);
            if (!d2) continue;
            this.loadGroupDir(`${d1}/${d2}`);
          }
          await new Promise<void>((resolve) => setImmediate(resolve));
        }
      }
      // 确保每个分组都有任务列表
      for (const g of this.groups) {
        if (!this.tasksByGroup.has(g.id)) this.tasksByGroup.set(g.id, []);
      }
      this.rebuildIndexFromDisk();
    } catch (err) {
      this.logger.warn('agent: task store background load failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** 以磁盘任务为准自愈索引（有变化回写总管），并清理空文件夹分组 */
  private rebuildIndexFromDisk(): void {
    let dirty = false;
    for (const [gid, tasks] of this.tasksByGroup) {
      for (const tk of tasks) {
        if (!this.index[tk.id] || this.index[tk.id].groupId !== gid) {
          this.index[tk.id] = { groupId: gid, sessionId: tk.sessionId ?? tk.id };
          dirty = true;
        }
      }
    }
    for (const id of Object.keys(this.index)) {
      if (!this.findTask(id)) {
        delete this.index[id];
        dirty = true;
      }
    }
    if (dirty) this.saveRoot();
    this.pruneEmptyFolderGroups();
  }

  // ==========================================================================
  // 任务 CRUD
  // ==========================================================================

  listTasks(): TaskItem[] {
    return this.allTasks()
      .map((tk) => ({ ...tk }))
      .sort((a, b) => {
        const oa = a.order ?? Number.MAX_SAFE_INTEGER;
        const ob = b.order ?? Number.MAX_SAFE_INTEGER;
        if (oa !== ob) return oa - ob;
        // order 相同（含均缺失）时回退 createdAt 倒序
        return b.createdAt.localeCompare(a.createdAt);
      });
  }

  /**
   * 某分组内任务（组内排序：order asc → createdAt desc），可分页。
   * 与 listTasks() 排序口径一致，但**仅本组**——供侧边栏按分组按需加载，避免跨组全局分页
   * 把某些分组（尤其各组最旧的 order=0 任务）挤到首屏之外。
   */
  listGroupTasks(
    groupId: string,
    opts?: { limit?: number; offset?: number },
  ): { tasks: TaskItem[]; total: number } {
    const all = (this.tasksByGroup.get(groupId) ?? [])
      .map((tk) => ({ ...tk }))
      .sort((a, b) => {
        const oa = a.order ?? Number.MAX_SAFE_INTEGER;
        const ob = b.order ?? Number.MAX_SAFE_INTEGER;
        if (oa !== ob) return oa - ob;
        return b.createdAt.localeCompare(a.createdAt);
      });
    const start =
      Number.isInteger(opts?.offset) && (opts?.offset ?? 0) > 0 ? (opts!.offset as number) : 0;
    const limit =
      Number.isInteger(opts?.limit) && (opts?.limit ?? 0) > 0 ? (opts!.limit as number) : undefined;
    return limit
      ? { tasks: all.slice(start, start + limit), total: all.length }
      : { tasks: all, total: all.length };
  }

  getTask(id: string): TaskItem | null {
    const task = this.findTask(id);
    return task ? { ...task } : null;
  }

  /**
   * 查询 taskId 的存储相对目录（供 SessionStore 解析 session 文件路径）。
   * v6 布局：main/<groupId> / subagent / im。未知返回 null。
   */
  getDirOf(taskId: string): string | null {
    // 索引可能在极端时序下缺失（创建/移组与首次落盘并发）→ 回落到任务实体，
    // 避免 SessionStore 把会话文件兜底写进 default 目录。
    const gid = this.index[taskId]?.groupId ?? this.findTask(taskId)?.groupId;
    if (!gid) return null;
    return this.dirOf(gid);
  }

  /** 分组相对存储目录：group.dir（清洗）优先，否则按 id 推导类别目录 */
  private dirOf(groupId: string): string {
    const g = this.groups.find((x) => x.id === groupId);
    const cleaned = g?.dir ? safeRelDir(g.dir) : '';
    if (cleaned) return cleaned;
    return this.dirForId(groupId);
  }

  createTask(title: string, groupId?: string, id?: string): TaskItem {
    // 幂等：同 id 已存在 → 直接返回现有任务（显式给了不同合法分组则移组）。
    // 前端会先建任务再开跑，HTTP 重试 / WS 重放 / 并发创建都可能用同一 id 再次到达；
    // 旧实现会静默新建一个随机 UUID 的幽灵任务，并让调用方以为 id 未命中。
    if (id) {
      const existing = this.findTask(id);
      if (existing) {
        const gid = this.validGroupId(groupId);
        if (gid && gid !== existing.groupId) {
          const moved = this.updateTask(id, { ...(title ? { title } : {}), groupId: gid });
          if (moved) return moved;
        }
        return { ...existing };
      }
    }
    const now = new Date().toISOString();
    // 前端可预分配会话 id（乐观导航：点发送即刻进入任务页，task.id 即 sessionId）。
    // 传入且未被占用则沿用；缺失时回退新 UUID。
    const taskId = id ?? crypto.randomUUID();
    // 默认分组按需创建：只有任务确实需要落到 default 时才建立 main/default
    const gid = this.validGroupId(groupId) ?? this.ensureDefaultGroup().id;
    const groupTasks = this.tasksByGroup.get(gid) ?? [];
    // 新任务置于分组顶部：取分组内现有最小 order - 1（无任务时 0）
    const nextOrder = groupTasks.length
      ? Math.min(...groupTasks.map((tk) => tk.order ?? Number.MAX_SAFE_INTEGER)) - 1
      : 0;
    const task: TaskItem = {
      id: taskId,
      title: title || '新任务',
      groupId: gid,
      createdAt: now,
      updatedAt: now,
      sessionId: taskId, // task.id 即 sessionId
      order: nextOrder,
    };
    groupTasks.push(task);
    this.tasksByGroup.set(gid, groupTasks);
    this.index[taskId] = { groupId: gid, sessionId: taskId };
    this.saveGroupTasks(gid);
    this.saveRoot();
    this.logger.debug(t('agent.taskCreated', { id: taskId }), { title, groupId: gid });
    return { ...task };
  }

  /** 获取/创建侧边对话隐藏分组（id='sidechat'、dir='sidechat'、hidden） */
  private ensureSideChatGroup(): TaskGroup {
    const existing = this.groups.find((g) => g.id === SIDE_CHAT_GROUP_ID);
    if (existing) {
      existing.hidden = true;
      existing.dir = SIDE_CHAT_GROUP_ID;
      if (!this.tasksByGroup.has(SIDE_CHAT_GROUP_ID)) this.tasksByGroup.set(SIDE_CHAT_GROUP_ID, []);
      return existing;
    }
    return this.createGroup(SIDE_CHAT_GROUP_NAME, 'manual', {
      id: SIDE_CHAT_GROUP_ID,
      dir: SIDE_CHAT_GROUP_ID,
      hidden: true,
    });
  }

  /**
   * 创建侧边对话任务（隐藏 sidechat 分组；task.id 即 sessionId）。
   * 校验父主对话存在且自身不是侧边对话；传入 id 幂等命中同父侧边对话时返回现有任务。
   */
  createSideChat(parentId: string, id?: string): TaskItem | null {
    if (typeof parentId !== 'string' || !parentId) return null;
    const parent = this.findTask(parentId);
    if (!parent || parent.sideChatParentId) return null;
    const requestedId = typeof id === 'string' && id.trim() ? id.trim() : undefined;
    if (requestedId) {
      const existing = this.findTask(requestedId);
      if (existing) {
        if (existing.groupId === SIDE_CHAT_GROUP_ID && existing.sideChatParentId === parentId) {
          return { ...existing };
        }
        return null;
      }
    }
    const group = this.ensureSideChatGroup();
    const task = this.createTask(SIDE_CHAT_TITLE, group.id, requestedId);
    const stored = this.findTask(task.id);
    if (!stored) return null;
    stored.sideChatParentId = parentId;
    stored.sideChatStatus = 'open';
    this.saveGroupTasks(group.id);
    this.saveRoot();
    return { ...stored };
  }

  /** 某主对话下的全部侧边对话任务（按 createdAt 升序，平局按 id） */
  listSideChats(parentId: string): TaskItem[] {
    if (typeof parentId !== 'string' || !parentId) return [];
    return (this.tasksByGroup.get(SIDE_CHAT_GROUP_ID) ?? [])
      .filter((tk) => tk.sideChatParentId === parentId)
      .map((tk) => ({ ...tk }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
  }

  /** 更新侧边对话标题/状态（空标题不更新；updatedAt 仅在有效变更时刷新） */
  updateSideChat(
    id: string,
    patch: { title?: string; status?: 'open' | 'closed' },
  ): TaskItem | null {
    if (typeof id !== 'string' || !id) return null;
    const task = this.findTask(id);
    if (!task || task.groupId !== SIDE_CHAT_GROUP_ID || !task.sideChatParentId) return null;
    let changed = false;
    if (typeof patch.title === 'string') {
      const title = patch.title.trim();
      if (title) {
        task.title = title;
        changed = true;
      }
    }
    if (patch.status === 'open' || patch.status === 'closed') {
      task.sideChatStatus = patch.status;
      changed = true;
    }
    if (changed) {
      task.updatedAt = new Date().toISOString();
      this.saveGroupTasks(task.groupId);
    }
    return { ...task };
  }

  updateTask(id: string, patch: { title?: string; groupId?: string }): TaskItem | null {
    const task = this.findTask(id);
    if (!task) return null;
    const oldGid = task.groupId;
    if (patch.title !== undefined) task.title = patch.title;
    if (
      patch.groupId !== undefined &&
      this.validGroupId(patch.groupId) &&
      patch.groupId !== oldGid
    ) {
      // 移动分组：从旧组移除、加入新组，并同步搬移磁盘上的 session 文件。
      // 搬移失败（源文件存在但 renameSync 异常）时回滚内存状态，保证索引与文件不错位
      const newGid = patch.groupId;
      const oldOrder = task.order;
      const oldList = this.tasksByGroup.get(oldGid) ?? [];
      this.tasksByGroup.set(
        oldGid,
        oldList.filter((tk) => tk.id !== id),
      );
      task.groupId = newGid;
      // 移入置顶：order = 新组内最小 order - 1（空组为 0），与 createTask/touchTask 语义一致
      const newGroupOrders = (this.tasksByGroup.get(newGid) ?? []).map(
        (tk) => tk.order ?? Number.MAX_SAFE_INTEGER,
      );
      task.order = newGroupOrders.length ? Math.min(...newGroupOrders) - 1 : 0;
      const newList = this.tasksByGroup.get(newGid) ?? [];
      newList.push(task);
      this.tasksByGroup.set(newGid, newList);
      const moveResult = this.moveSessionFile(id, oldGid, newGid);
      if (moveResult === 'failed') {
        // 回滚：任务留在原组（title 更新保留），索引/组列表/顺序恢复
        this.tasksByGroup.set(
          newGid,
          (this.tasksByGroup.get(newGid) ?? []).filter((tk) => tk.id !== id),
        );
        task.groupId = oldGid;
        task.order = oldOrder;
        const rollbackList = this.tasksByGroup.get(oldGid) ?? [];
        rollbackList.push(task);
        this.tasksByGroup.set(oldGid, rollbackList);
        this.index[id] = { groupId: oldGid, sessionId: task.sessionId ?? id };
        this.logger.warn(t('agent.taskStoreCleanupFailed'), {
          taskId: id,
          reason: 'move rolled back',
        });
      } else {
        // moved / absent（新会话未落盘）均视为成功：absent 时文件由后续 saveSession 按新索引写
        this.index[id] = { groupId: newGid, sessionId: task.sessionId ?? id };
      }
      this.saveGroupTasks(oldGid);
      this.saveGroupTasks(newGid);
      this.saveRoot();
      // 移出后源组若为空文件夹分组则自动销毁
      this.pruneEmptyFolderGroups();
    } else {
      this.saveGroupTasks(oldGid);
    }
    task.updatedAt = new Date().toISOString();
    this.saveGroupTasks(task.groupId);
    return { ...task };
  }

  /**
   * 任务活跃置顶：更新 updatedAt；若非组内最前，将 order 改为组内（除自身）最小 order - 1。
   * task.id 即 sessionId，engine 在每次用户消息时调用。任务不存在返回 null。
   */
  touchTask(id: string): TaskItem | null {
    const task = this.findTask(id);
    if (!task) return null;
    task.updatedAt = new Date().toISOString();
    const groupTasks = this.tasksByGroup.get(task.groupId) ?? [];
    const minOther = groupTasks
      .filter((tk) => tk.id !== id)
      .reduce(
        (min, tk) => Math.min(min, tk.order ?? Number.MAX_SAFE_INTEGER),
        Number.MAX_SAFE_INTEGER,
      );
    if (task.order === undefined || task.order >= minOther) {
      task.order = minOther - 1;
    }
    this.saveGroupTasks(task.groupId);
    return { ...task };
  }

  deleteTask(id: string): boolean {
    const task = this.findTask(id);
    if (!task) return false;
    const gid = task.groupId;
    this.tasksByGroup.set(
      gid,
      (this.tasksByGroup.get(gid) ?? []).filter((tk) => tk.id !== id),
    );
    delete this.index[id];
    this.saveGroupTasks(gid);
    this.saveRoot();
    // 删除后源组若为空文件夹分组则自动销毁
    this.pruneEmptyFolderGroups();
    return true;
  }

  /**
   * 按给定 id 顺序重写对应任务的 order（0,1,2...）。
   * 通常入参为某分组内的全部任务 id，重排后组内顺序即入参顺序。
   * 任一 id 不存在则整体失败、不写入。返回是否全部命中。
   */
  reorderTasks(taskIds: string[]): boolean {
    const idToTask = new Map(this.allTasks().map((tk) => [tk.id, tk]));
    for (const id of taskIds) {
      if (!idToTask.has(id)) return false;
    }
    // 拖拽只改顺序，不污染 updatedAt（updatedAt 语义 = 最近活跃，由 touchTask 维护）
    const dirtyGroups = new Set<string>();
    taskIds.forEach((id, idx) => {
      const task = idToTask.get(id)!;
      task.order = idx;
      dirtyGroups.add(task.groupId);
    });
    for (const gid of dirtyGroups) this.saveGroupTasks(gid);
    return true;
  }

  /** 按标题搜索任务（大小写不敏感子串匹配） */
  searchTasks(query: string): TaskItem[] {
    const q = query.toLowerCase();
    return this.allTasks()
      .filter((tk) => tk.title.toLowerCase().includes(q))
      .map((tk) => ({ ...tk }));
  }

  // ==========================================================================
  // 分组 CRUD
  // ==========================================================================

  listGroups(): TaskGroup[] {
    // 附带 taskCount；没有任务且目录不存在的分组不返回（“有文件夹才显示”，
    // default/im 等按需分组在首次使用前不会出现在侧边栏）。
    const out: TaskGroup[] = [];
    for (const g of this.groups) {
      const taskCount = (this.tasksByGroup.get(g.id) ?? []).length;
      if (taskCount === 0 && !existsSync(join(this.tasksDir, this.dirOf(g.id)))) continue;
      out.push({ ...g, taskCount });
    }
    return out;
  }

  createGroup(
    name: string,
    source?: 'folder' | 'manual',
    opts?: { id?: string; dir?: string; hidden?: boolean },
  ): TaskGroup {
    const id = opts?.id ?? crypto.randomUUID();
    const effectiveSource = source ?? 'manual';
    // 目录式分组按名称幂等：空组可能因“有文件夹才显示”不在 listGroups 中，
    // 但同名的定义仍应复用，避免同目录反复新建随机 id 的空分组。
    if (!opts?.id && effectiveSource === 'folder') {
      const target = name.trim().toLowerCase();
      if (target) {
        const byName = this.groups.find(
          (g) => g.hidden !== true && g.name.trim().toLowerCase() === target,
        );
        if (byName) {
          if (!byName.dir) byName.dir = this.dirForGroup(byName);
          if (!this.tasksByGroup.has(byName.id)) this.tasksByGroup.set(byName.id, []);
          this.saveRoot();
          return { ...byName, taskCount: (this.tasksByGroup.get(byName.id) ?? []).length };
        }
      }
    }
    // 幂等：同 id 已存在（调用方未从 listGroups 看到它，例如空组被“有文件夹才显示”过滤）
    // 时复用定义，避免 root 里出现重复 id 的分组。
    const existing = this.groups.find((g) => g.id === id);
    if (existing) {
      if (name && name.trim()) existing.name = name;
      if (source) existing.source = source;
      if (opts?.dir) existing.dir = safeRelDir(opts.dir);
      if (opts?.hidden) existing.hidden = true;
      if (!this.tasksByGroup.has(id)) this.tasksByGroup.set(id, []);
      this.saveRoot();
      if ((existing.source ?? 'manual') === 'manual' && existing.hidden !== true) {
        this.saveGroupTasks(id);
      }
      return { ...existing, taskCount: (this.tasksByGroup.get(id) ?? []).length };
    }
    const group: TaskGroup = {
      id,
      name: name || '新分组',
      // 目录式分组（通常由新任务创建工作目录触发）默认展开：新任务必须在侧边栏立即可见；
      // 手动分组/隐藏分组保持折叠，避免无任务时触发多余加载。
      expanded: effectiveSource === 'folder' && opts?.hidden !== true,
      source: effectiveSource,
      ...(opts?.hidden ? { hidden: true } : {}),
    };
    group.dir = opts?.dir ? safeRelDir(opts.dir) : this.dirForGroup(group);
    this.groups.push(group);
    this.tasksByGroup.set(id, []);
    this.saveRoot();
    // 手动空分组立即落出目录（用户显式创建，空状态也应可见）；
    // 目录式/隐藏分组等第一个任务写入时再建目录，避免初始出现空分组。
    if (effectiveSource === 'manual' && group.hidden !== true) {
      this.saveGroupTasks(id);
    }
    return { ...group, taskCount: 0 };
  }

  /** 按需创建默认分组：不主动建目录，首个任务写入时才落出 main/default */
  private ensureDefaultGroup(): TaskGroup {
    const existing = this.groups.find((g) => g.id === DEFAULT_GROUP_ID);
    if (existing) return existing;
    const group: TaskGroup = {
      id: DEFAULT_GROUP_ID,
      name: DEFAULT_GROUP_NAME,
      expanded: true,
      source: 'folder',
      dir: this.dirForId(DEFAULT_GROUP_ID),
    };
    this.groups.push(group);
    this.tasksByGroup.set(DEFAULT_GROUP_ID, []);
    this.saveRoot();
    return group;
  }

  updateGroup(id: string, patch: { name?: string; expanded?: boolean }): TaskGroup | null {
    const group = this.groups.find((g) => g.id === id);
    if (!group) return null;
    if (patch.name !== undefined) group.name = patch.name;
    if (typeof patch.expanded === 'boolean') group.expanded = patch.expanded;
    this.saveRoot();
    return { ...group, taskCount: (this.tasksByGroup.get(id) ?? []).length };
  }

  deleteGroup(id: string, opts?: { moveTasksTo?: string; deleteTasks?: boolean }): boolean {
    // 不允许删除默认分组
    if (id === DEFAULT_GROUP_ID) return false;
    const idx = this.groups.findIndex((g) => g.id === id);
    if (idx === -1) return false;
    // 目录需在分组定义被移除前解析（dirOf 依赖 groups）；删除后 dirOf 会回退为 safeGroupId(id)
    const dir = this.dirOf(id);

    // 连任务一起删：清索引与组列表，整组目录（task.json + session 文件）一并物理删除。
    // session 文件已由 engine 层先于本方法逐个删除（依赖 index 定位），此处 rmSync 兜底清理残留
    if (opts?.deleteTasks) {
      for (const task of this.tasksByGroup.get(id) ?? []) {
        delete this.index[task.id];
      }
      this.tasksByGroup.delete(id);
      this.groups.splice(idx, 1);
      this.saveRoot();
      try {
        rmSync(join(this.tasksDir, dir), { recursive: true, force: true });
      } catch (err) {
        this.logger.warn(t('agent.taskStoreCleanupFailed'), {
          dir,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      this.pruneEmptyParentDirs(dir);
      return true;
    }

    // 迁移任务到目标分组或默认分组（组文件 + session 文件一并搬移）。
    // 空组删除不创建默认分组/目录：只有确实有任务需要迁入时才按需建立。
    const moving = this.tasksByGroup.get(id) ?? [];
    const targetGroup =
      this.validGroupId(opts?.moveTasksTo) ??
      (moving.length > 0 ? this.ensureDefaultGroup().id : DEFAULT_GROUP_ID);
    const targetList = this.tasksByGroup.get(targetGroup) ?? [];
    const now = new Date().toISOString();
    let failedMoves = 0;
    for (const task of moving) {
      task.groupId = targetGroup;
      task.updatedAt = now;
      targetList.push(task);
      this.index[task.id] = { groupId: targetGroup, sessionId: task.sessionId ?? task.id };
      // 搬移失败保留索引原指向（回退本任务的组归属，与磁盘物理位置保持一致）
      const moveResult = this.moveSessionFile(task.id, id, targetGroup);
      if (moveResult === 'failed') {
        failedMoves++;
        task.groupId = id;
        this.index[task.id] = { groupId: id, sessionId: task.sessionId ?? task.id };
      }
    }
    // 搬移失败的任务回退后仍留在原组列表（不随组删除）
    const failedTasks = targetList.filter((tk) => tk.groupId === id);
    this.tasksByGroup.set(
      targetGroup,
      targetList.filter((tk) => tk.groupId !== id),
    );
    this.tasksByGroup.set(id, failedTasks);
    if (this.tasksByGroup.get(id)!.length === 0) {
      this.tasksByGroup.delete(id);
    }
    this.groups.splice(idx, 1);
    if (moving.length > 0) this.saveGroupTasks(targetGroup);
    if (failedMoves === 0) this.saveGroupTasks(id);
    this.saveRoot();
    // 仅在全部 session 文件搬移成功时清理旧组目录；失败时保留（防物理删除未搬走的
    // session JSON），残留文件由 SessionStore.loadAll 错位自愈在下次启动归位
    if (failedMoves === 0) {
      try {
        rmSync(join(this.tasksDir, dir), { recursive: true, force: true });
      } catch (err) {
        this.logger.warn(t('agent.taskStoreCleanupFailed'), {
          dir,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      this.pruneEmptyParentDirs(dir);
    } else {
      this.logger.warn(t('agent.taskStoreCleanupFailed'), {
        dir: id,
        reason: `${failedMoves} session files failed to move; directory kept`,
      });
    }
    return true;
  }

  /**
   * 销毁空的自动分组：source='folder'、hidden=true 或 default 且无任务。
   * 任务移出/删除后即时调用；load 时兜底清理「创建后从未有任务」的残留空组。
   * 用户手动新建的 manual 空分组允许保留。
   */
  private pruneEmptyFolderGroups(): void {
    const doomed = this.groups.filter(
      (g) =>
        (g.source === 'folder' || g.hidden === true || g.id === DEFAULT_GROUP_ID) &&
        (this.tasksByGroup.get(g.id) ?? []).length === 0,
    );
    if (doomed.length === 0) return;
    // 目录须在分组定义移除前解析（dirOf 依赖 groups）
    const doomedDirs = doomed.map((g) => ({ id: g.id, dir: this.dirOf(g.id) }));
    this.groups = this.groups.filter((g) => !doomed.find((d) => d.id === g.id));
    for (const { id, dir } of doomedDirs) {
      this.tasksByGroup.delete(id);
      // 只删空目录；若仍有残留会话文件则保留磁盘数据，仅移除分组定义
      this.removeGroupDir(dir);
    }
    this.saveRoot();
  }

  /**
   * 删除嵌套分组目录后，自内向外尝试移除变为空的父目录；
   * 非空/被占用即停止向上。空目录用 rmdirSync（规避 Bun on Windows
   * 的 rmSync(recursive:false) EFAULT 先例）。
   */
  private pruneEmptyParentDirs(dir: string): void {
    const segs = dir.split('/');
    for (let i = segs.length - 1; i >= 1; i--) {
      const parent = segs.slice(0, i).join('/');
      try {
        rmdirSync(join(this.tasksDir, parent));
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'ENOENT' && code !== 'ENOTEMPTY') {
          this.logger.warn(t('agent.taskStoreCleanupFailed'), {
            dir: parent,
            error: code ?? String(err),
          });
        }
        return; // 父目录非空/不存在：停止向上
      }
    }
  }

  // ==========================================================================
  // 旧数据迁移（一次性、可重入/幂等）
  // ==========================================================================

  /**
   * 旧版（v3 及更早）：~/.moss/tasks.json（groups+tasks 单文件）+ ~/.moss/sessions/<sid>.json。
   * 迁移顺序：写各组 task.json → 写总管 task.json → 搬 sessions → 删 tasks.json → 删 sessions/。
   * 任一步中断后重启可续跑：组文件/总管重写幂等；session 目标已存在则删源；
   * sessions/ 目录仅在清空后删除；tasks.json 最后删除。
   */
  private migrateFromLegacy(): void {
    try {
      if (existsSync(this.legacyPath) && !existsSync(this.rootPath)) {
        const legacy = readJsonStore<Partial<LegacyTaskStore>>(
          this.legacyPath,
          {} as Partial<LegacyTaskStore>,
          this.logger,
        );
        if (Array.isArray(legacy.groups) && Array.isArray(legacy.tasks)) {
          const groups = [...legacy.groups];
          if (!groups.find((g) => g.id === DEFAULT_GROUP_ID)) {
            groups.unshift({ id: DEFAULT_GROUP_ID, name: DEFAULT_GROUP_NAME, expanded: true });
          }
          const byGroup = new Map<string, TaskItem[]>();
          for (const task of legacy.tasks) {
            const gid = groups.find((g) => g.id === task.groupId) ? task.groupId : DEFAULT_GROUP_ID;
            const list = byGroup.get(gid) ?? [];
            list.push({ ...task, groupId: gid });
            byGroup.set(gid, list);
          }
          for (const [gid, tasks] of byGroup) {
            writeJsonStore(join(this.tasksDir, safeGroupId(gid), GROUP_TASKS_FILE), tasks);
          }
          const index: TaskRootStore['index'] = {};
          for (const [gid, tasks] of byGroup) {
            for (const task of tasks) {
              index[task.id] = { groupId: gid, sessionId: task.sessionId ?? task.id };
            }
          }
          // 与 v5 迁移口径一致：旧版 expanded 只是默认值，迁移时统一规范化为默认折叠
          const v5Groups = groups.map((g) => ({
            ...g,
            expanded: g.id === DEFAULT_GROUP_ID,
          }));
          const root: TaskRootStore = { version: 5, groups: v5Groups, index };
          writeJsonStore(this.rootPath, root);
          this.logger.info(t('agent.taskStoreMigrated', { count: legacy.tasks.length }));
        }
      }
      this.migrateLegacySessions();
      // sessions/ 已清理但 tasks.json 仍残留（异常中断）：数据已在总管+组文件，直接删除
      if (existsSync(this.legacyPath) && !existsSync(this.legacySessionsDir)) {
        unlinkSync(this.legacyPath);
      }
    } catch (err) {
      // 迁移失败不阻断启动：下次启动重试（幂等）
      this.logger.warn(t('agent.taskStoreMigrationFailed'), {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** 搬移旧 sessions/<sid>.json → tasks/<groupId>/<sid>.json；全部完成后删除旧目录 */
  private migrateLegacySessions(): void {
    if (!existsSync(this.legacySessionsDir)) return;
    // 迁移需总管 index 就绪；总管缺失时无法定组，留待下次启动（migrateFromLegacy 前半段已写）
    if (!existsSync(this.rootPath)) return;
    const root = readJsonStore<Partial<TaskRootStore>>(
      this.rootPath,
      {} as Partial<TaskRootStore>,
      this.logger,
    );
    const index = root.index ?? {};
    const entries = readdirSync(this.legacySessionsDir);
    for (const name of entries) {
      if (!name.endsWith('.json')) continue;
      const sid = name.slice(0, -'.json'.length);
      const gid = safeGroupId(index[sid]?.groupId ?? DEFAULT_GROUP_ID);
      const src = join(this.legacySessionsDir, name);
      const destDir = join(this.tasksDir, gid);
      const dest = join(destDir, name);
      try {
        if (existsSync(dest)) {
          // 上次迁移中断残留：目标已在位，删源即完成
          unlinkSync(src);
        } else {
          mkdirSync(destDir, { recursive: true });
          renameSync(src, dest);
        }
      } catch (err) {
        this.logger.warn(t('agent.taskStoreMigrationFailed'), {
          file: name,
          error: err instanceof Error ? err.message : String(err),
        });
        return; // 有失败即中止本轮，保留旧目录下次续迁
      }
    }
    // 全部搬空：删除旧目录与旧 tasks.json
    // 注意：Bun on Windows 的 rmSync(recursive:false, force:true) 触发 EFAULT bug，空目录删除用 rmdirSync
    try {
      rmdirSync(this.legacySessionsDir);
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT') {
        this.logger.warn(t('agent.taskStoreCleanupFailed'), {
          dir: this.legacySessionsDir,
          error: code ?? String(err),
        });
      }
      return; // 目录非空或被占用：保留，下次续跑
    }
    if (existsSync(this.legacyPath)) unlinkSync(this.legacyPath);
  }

  // ==========================================================================
  // 持久化
  // ==========================================================================

  /**
   * 读取某相对目录（tasks/<relDir>）下的组任务文件。
   * 无 task.json 视为非分组目录（如嵌套分组父目录）：跳过且不补占位分组。
   */
  private loadGroupDir(relDir: string): void {
    const file = join(this.tasksDir, relDir, GROUP_TASKS_FILE);
    if (!existsSync(file)) return;
    const tasks = readJsonStore<TaskItem[]>(file, [] as TaskItem[], this.logger).filter(
      (tk) => typeof tk?.id === 'string',
    );
    const group = this.groupByDir(relDir);
    // 目录即归属：修正任务 groupId 与目录不一致的脏数据
    for (const tk of tasks) tk.groupId = group.id;
    this.tasksByGroup.set(group.id, tasks);
  }

  /**
   * 按相对目录定位分组定义；缺失则补占位分组（保留 dir，保证路径可复现）。
   * v6 目录语义：main/<groupId> / subagent / im；外部新建目录时也按此规则归组。
   */
  private groupByDir(relDir: string): TaskGroup {
    const found = this.groups.find((g) => this.dirOf(g.id) === relDir);
    if (found) return found;
    const segs = relDir.split('/');
    let id: string;
    let name: string;
    let hidden = false;
    let source: 'folder' | 'manual' = 'manual';
    if (segs[0] === MAIN_CATEGORY && segs.length > 1) {
      id = safeGroupId(segs[1]) || relDir;
      // default 是自动分组：即使目录被外部保留/重建，也按“空则销毁”处理
      name = id === DEFAULT_GROUP_ID ? DEFAULT_GROUP_NAME : id;
      if (id === DEFAULT_GROUP_ID) source = 'folder';
    } else if (relDir === SUBAGENT_GROUP_ID) {
      id = SUBAGENT_GROUP_ID;
      name = 'Subagent';
      hidden = true;
      source = 'folder';
    } else if (relDir === SIDE_CHAT_GROUP_ID) {
      id = SIDE_CHAT_GROUP_ID;
      name = SIDE_CHAT_GROUP_NAME;
      hidden = true;
      source = 'folder';
    } else if (relDir === IM_GROUP_ID) {
      id = IM_GROUP_ID;
      name = IM_GROUP_NAME;
      source = 'folder';
    } else {
      id = safeGroupId(relDir) || relDir;
      name = relDir;
    }
    // 同 id 已存在（目录被外部移动/重命名）：复用定义并校正目录
    const byId = this.groups.find((g) => g.id === id);
    if (byId) {
      byId.dir = relDir;
      return byId;
    }
    const placeholder: TaskGroup = {
      id,
      name,
      // 占位分组与普通分组一致：默认折叠（展开时才拉任务）
      expanded: false,
      source,
      dir: relDir,
      ...(hidden ? { hidden: true } : {}),
    };
    this.groups.push(placeholder);
    return placeholder;
  }

  /** 写总管 task.json（分组定义 + task↔session 索引） */
  private saveRoot(): void {
    try {
      const root: TaskRootStore = {
        version: STORE_VERSION,
        groups: this.groups,
        index: this.index,
      };
      writeJsonStore(this.rootPath, root);
    } catch (err) {
      this.logger.error(t('agent.saveTasksFailed'), {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** 写组文件 tasks/<dir>/task.json（dir 由分组定义解析，支持嵌套目录） */
  private saveGroupTasks(groupId: string): void {
    try {
      writeJsonStore(
        join(this.tasksDir, this.dirOf(groupId), GROUP_TASKS_FILE),
        this.tasksByGroup.get(groupId) ?? [],
      );
    } catch (err) {
      this.logger.error(t('agent.saveTasksFailed'), {
        groupId,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  /** 搬移磁盘 session 文件 tasks/<fromDir>/<sid>.json → tasks/<toDir>/<sid>.json。
   *  返回三态：'moved' 成功搬移 / 'absent' 源不存在（新会话未落盘，非失败） / 'failed' 搬移异常 */
  private moveSessionFile(
    sessionId: string,
    fromGid: string,
    toGid: string,
  ): 'moved' | 'absent' | 'failed' {
    try {
      const sid = sessionId;
      const src = join(this.tasksDir, this.dirOf(fromGid), `${sid}.json`);
      if (!existsSync(src)) return 'absent';
      const destDir = join(this.tasksDir, this.dirOf(toGid));
      mkdirSync(destDir, { recursive: true });
      renameSync(src, join(destDir, `${sid}.json`));
      return 'moved';
    } catch (err) {
      this.logger.warn(t('agent.taskStoreCleanupFailed'), {
        sessionId,
        error: err instanceof Error ? err.message : String(err),
      });
      return 'failed';
    }
  }

  // ==========================================================================
  // 内部工具
  // ==========================================================================

  private allTasks(): TaskItem[] {
    const out: TaskItem[] = [];
    for (const list of this.tasksByGroup.values()) out.push(...list);
    return out;
  }

  private findTask(id: string): TaskItem | null {
    const gid = this.index[id]?.groupId;
    if (gid) {
      const task = (this.tasksByGroup.get(gid) ?? []).find((tk) => tk.id === id);
      if (task) return task;
    }
    // 索引缺失兜底：线性查找（load 自愈后罕见）
    for (const list of this.tasksByGroup.values()) {
      const task = list.find((tk) => tk.id === id);
      if (task) return task;
    }
    return null;
  }

  /** groupId 合法性：必须在分组定义中存在（防路径穿越与孤儿任务） */
  private validGroupId(groupId: string | undefined): string | null {
    if (!groupId) return null;
    return this.groups.find((g) => g.id === groupId) ? groupId : null;
  }
}
