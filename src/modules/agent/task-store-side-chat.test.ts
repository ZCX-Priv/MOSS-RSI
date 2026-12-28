// src/modules/agent/task-store-side-chat.test.ts
// 验证侧边对话/子代理任务的核心持久化语义：
// - 创建校验/幂等、升序、状态/标题/keepConfirmed 更新
// - v8 聚合目录：tasks/sidechat/<父主会话ID>/、tasks/subagent/<根会话ID>/
// - 历史无血缘子代理保持原独立目录；v7→v8 迁移幂等/失败重试/self-root 合并
// - SessionStore 会话文件路径落点

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import type { Environment, Logger } from '../../core/types';
import { SessionStore } from './session';
import { type TaskItem, TaskStore } from './task-store';

const logger: Logger = {
  debug: () => {},
  info: () => {},
  warn: () => {},
  error: () => {},
  fatal: () => {},
  child: () => logger,
  setLevel: () => {},
  getLevel: () => 'info',
};

let dataDir: string;

beforeEach(() => {
  dataDir = mkdtempSync(join(tmpdir(), 'moss-side-chat-store-test-'));
});

afterEach(() => {
  try {
    rmSync(dataDir, { recursive: true, force: true });
  } catch {
    // Windows 偶发句柄延迟释放
  }
});

function makeStore(): TaskStore {
  return new TaskStore({ dataDir } as Environment, logger);
}

function readTasksFile(path: string): TaskItem[] {
  return JSON.parse(readFileSync(path, 'utf8')) as TaskItem[];
}

describe('TaskStore 侧边对话', () => {
  it('createSideChat 校验父对话并写入默认标题/状态/父子字段，首次落盘即按父会话聚合', async () => {
    const store = makeStore();
    const parent = store.createTask('主对话', undefined, 'parent-1');

    expect(store.createSideChat('', 'sc-invalid')).toBeNull();
    expect(store.createSideChat('not-exist')).toBeNull();

    const sc = store.createSideChat(parent.id, 'sc-1');
    expect(sc).not.toBeNull();
    expect(sc?.id).toBe('sc-1');
    expect(sc?.sessionId).toBe('sc-1');
    expect(sc?.title).toBe('侧边对话');
    expect(sc?.sideChatStatus).toBe('open');
    expect(sc?.sideChatKeepConfirmed).not.toBe(true);
    expect(sc?.sideChatParentId).toBe(parent.id);
    expect(sc?.groupId).toBe('sidechat');
    // 侧边对话不能再作为父对话嵌套创建
    expect(store.createSideChat('sc-1', 'sc-nested')).toBeNull();
    await store.flushWrites();

    // v8：同一父会话目录下的 task.json 数组，不再为 sc-1 建独立文件夹
    const ownerDir = join(dataDir, 'tasks', 'sidechat', 'parent-1');
    const taskFile = join(ownerDir, 'task.json');
    expect(existsSync(taskFile)).toBe(true);
    expect(existsSync(join(dataDir, 'tasks', 'sidechat', 'task.json'))).toBe(false);
    expect(existsSync(join(dataDir, 'tasks', 'sidechat', 'sc-1'))).toBe(false);
    const raw = readTasksFile(taskFile);
    expect(raw).toHaveLength(1);
    expect(raw[0]?.id).toBe('sc-1');
    expect(raw[0]?.sideChatParentId).toBe('parent-1');
    expect(store.getDirOf('sc-1')).toBe('sidechat/parent-1');
  });

  it('createSideChat 同 id 同父幂等、冲突 id 拒绝', () => {
    const store = makeStore();
    const parentA = store.createTask('A', undefined, 'parent-a');
    const parentB = store.createTask('B', undefined, 'parent-b');

    const first = store.createSideChat(parentA.id, 'sc-dup');
    expect(first?.title).toBe('侧边对话');
    // 改为不同标题后再次同 id 创建：应返回现有任务而非覆盖
    store.updateSideChat('sc-dup', { title: '已生成标题' });
    const second = store.createSideChat(parentA.id, 'sc-dup');
    expect(second?.title).toBe('已生成标题');
    // 同 id 挂到其它父对话 / 与普通任务 id 冲突：拒绝
    expect(store.createSideChat(parentB.id, 'sc-dup')).toBeNull();
    expect(store.createSideChat(parentA.id, 'parent-a')).toBeNull();
  });

  it('同一父会话多条侧边对话共享目录与 task.json；不同父会话分目录', async () => {
    const store = makeStore();
    const parentA = store.createTask('A', undefined, 'parent-a');
    const parentB = store.createTask('B', undefined, 'parent-b');

    expect(store.createSideChat(parentA.id, 'sc-a1')).not.toBeNull();
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    expect(store.createSideChat(parentA.id, 'sc-a2')).not.toBeNull();
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    expect(store.createSideChat(parentB.id, 'sc-b1')).not.toBeNull();

    expect(store.listSideChats(parentA.id).map((task) => task.id)).toEqual(['sc-a1', 'sc-a2']);
    expect(store.listSideChats(parentB.id).map((task) => task.id)).toEqual(['sc-b1']);
    expect(store.listSideChats('unknown')).toEqual([]);
    await store.flushWrites();

    const aTasks = readTasksFile(join(dataDir, 'tasks', 'sidechat', 'parent-a', 'task.json'));
    expect(aTasks.map((tk) => tk.id).sort()).toEqual(['sc-a1', 'sc-a2']);
    const bTasks = readTasksFile(join(dataDir, 'tasks', 'sidechat', 'parent-b', 'task.json'));
    expect(bTasks.map((tk) => tk.id)).toEqual(['sc-b1']);
    expect(existsSync(join(dataDir, 'tasks', 'sidechat', 'sc-a1'))).toBe(false);
    expect(existsSync(join(dataDir, 'tasks', 'sidechat', 'sc-a2'))).toBe(false);
    expect(store.getDirOf('sc-a1')).toBe('sidechat/parent-a');
    expect(store.getDirOf('sc-a2')).toBe('sidechat/parent-a');
    expect(store.getDirOf('sc-b1')).toBe('sidechat/parent-b');
  });

  it('updateSideChat 更新标题/状态并刷新 updatedAt；关闭后永久记住 keepConfirmed（重开保留）', async () => {
    const store = makeStore();
    const parent = store.createTask('主对话', undefined, 'parent-1');
    const sc = store.createSideChat(parent.id, 'sc-1');
    expect(sc).not.toBeNull();
    expect(sc?.sideChatKeepConfirmed).not.toBe(true);
    const originalUpdatedAt = sc?.updatedAt ?? '';

    const emptyTitleResult = store.updateSideChat('sc-1', { title: '   ' });
    expect(emptyTitleResult?.title).toBe('侧边对话');
    expect(emptyTitleResult?.updatedAt).toBe(originalUpdatedAt);

    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    const titled = store.updateSideChat('sc-1', { title: '  正常标题  ' });
    expect(titled?.title).toBe('正常标题');
    expect(titled?.updatedAt).not.toBe(originalUpdatedAt);

    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    const closed = store.updateSideChat('sc-1', { status: 'closed' });
    expect(closed?.sideChatStatus).toBe('closed');
    expect(closed?.sideChatKeepConfirmed).toBe(true);
    expect(closed?.updatedAt).not.toBe(titled?.updatedAt);

    const reopened = store.updateSideChat('sc-1', { status: 'open' });
    expect(reopened?.sideChatStatus).toBe('open');
    // 已确认保留：重开后标记仍在，再次关闭不询问
    expect(reopened?.sideChatKeepConfirmed).toBe(true);

    // 主对话不是侧边对话：返回 null；不存在 id：返回 null
    expect(store.updateSideChat(parent.id, { title: 'x' })).toBeNull();
    expect(store.updateSideChat('not-exist', { status: 'closed' })).toBeNull();

    // 重启恢复 keepConfirmed
    await store.flushWrites();
    const reloaded = makeStore();
    await reloaded.whenReady();
    expect(reloaded.getTask('sc-1')?.sideChatKeepConfirmed).toBe(true);
    expect(reloaded.getTask('sc-1')?.sideChatStatus).toBe('open');
  });

  it('updateTask（自动标题链路）保留侧边对话父子字段、状态与 keepConfirmed', () => {
    const store = makeStore();
    const parent = store.createTask('主对话', undefined, 'parent-1');
    store.createSideChat(parent.id, 'sc-1');
    store.updateSideChat('sc-1', { status: 'closed' });
    store.updateSideChat('sc-1', { status: 'open' });
    const updated = store.updateTask('sc-1', { title: '自动生成标题' });
    expect(updated?.title).toBe('自动生成标题');
    expect(updated?.sideChatParentId).toBe(parent.id);
    expect(updated?.sideChatStatus).toBe('open');
    expect(updated?.sideChatKeepConfirmed).toBe(true);
    expect(store.listSideChats(parent.id).map((task) => task.title)).toEqual(['自动生成标题']);
  });

  it('删除单条侧边对话保留同父其它条目；删除最后一条回收目录与隐藏分组', async () => {
    const store = makeStore();
    const parent = store.createTask('主对话', undefined, 'parent-1');
    store.createSideChat(parent.id, 'sc-1');
    store.createSideChat(parent.id, 'sc-2');
    await store.flushWrites();

    expect(store.deleteTask('sc-1')).toBe(true);
    await store.flushWrites();
    const ownerDir = join(dataDir, 'tasks', 'sidechat', 'parent-1');
    expect(existsSync(ownerDir)).toBe(true);
    expect(readTasksFile(join(ownerDir, 'task.json')).map((tk) => tk.id)).toEqual(['sc-2']);

    expect(store.deleteTask('sc-2')).toBe(true);
    await store.flushWrites();
    expect(store.listSideChats(parent.id)).toEqual([]);
    expect(store.listGroups().some((g) => g.id === 'sidechat')).toBe(false);
    expect(existsSync(ownerDir)).toBe(false);
    expect(existsSync(join(dataDir, 'tasks', 'sidechat'))).toBe(false);
  });

  it('SessionStore 在聚合目录中正确落盘/索引/删除会话文件及 journal', async () => {
    const store = makeStore();
    const parent = store.createTask('主对话', undefined, 'parent-1');
    store.createSideChat(parent.id, 'sc-1');
    const sessions = new SessionStore({ dataDir } as Environment, logger, {
      resolveSessionDir: (sid) => store.getDirOf(sid),
    });
    const session = sessions.getOrCreate('sc-1');
    sessions.persistSession(session);
    await store.flushWrites();
    const sessionFile = join(dataDir, 'tasks', 'sidechat', 'parent-1', 'sc-1.json');
    const journalFile = join(dataDir, 'tasks', 'sidechat', 'parent-1', 'sc-1.tools.ndjson');
    expect(existsSync(sessionFile)).toBe(true);
    // 新布局可被启动索引扫描（两级目录：sidechat/<父会话ID>/<scId>.json）命中并加载
    const indexed = new SessionStore({ dataDir } as Environment, logger, {
      resolveSessionDir: (sid) => store.getDirOf(sid),
    });
    await indexed.whenIndexed();
    expect(indexed.get('sc-1')?.id).toBe('sc-1');
    writeFileSync(journalFile, '');
    indexed.delete('sc-1');
    sessions.delete('sc-1');
    expect(existsSync(sessionFile)).toBe(false);
    expect(existsSync(journalFile)).toBe(false);
    // 任务元信息仍保留，直到 TaskStore 删除任务
    expect(existsSync(join(dataDir, 'tasks', 'sidechat', 'parent-1', 'task.json'))).toBe(true);
    expect(store.deleteTask('sc-1')).toBe(true);
    await store.flushWrites();
    expect(existsSync(join(dataDir, 'tasks', 'sidechat', 'parent-1'))).toBe(false);
  });
});

describe('TaskStore 子代理聚合目录', () => {
  it('同一根会话的子代理共享 task.json 数组与目录；不同根会话分目录', async () => {
    const store = makeStore();
    const group = store.createGroup('Subagent', 'manual', {
      id: 'subagent',
      dir: 'subagent',
      hidden: true,
    });
    store.createTask('Subagent · agent', group.id, 'sub-1', { rootSessionId: 'root-a' });
    store.createTask('Subagent · planner', group.id, 'sub-2', { rootSessionId: 'root-a' });
    store.createTask('Subagent · reviewer', group.id, 'sub-3', { rootSessionId: 'root-b' });
    await store.flushWrites();

    const rootADir = join(dataDir, 'tasks', 'subagent', 'root-a');
    const rootBDir = join(dataDir, 'tasks', 'subagent', 'root-b');
    expect(existsSync(join(dataDir, 'tasks', 'subagent', 'task.json'))).toBe(false);
    expect(
      readTasksFile(join(rootADir, 'task.json'))
        .map((tk) => tk.id)
        .sort(),
    ).toEqual(['sub-1', 'sub-2']);
    expect(readTasksFile(join(rootBDir, 'task.json')).map((tk) => tk.id)).toEqual(['sub-3']);
    expect(existsSync(join(dataDir, 'tasks', 'subagent', 'sub-1'))).toBe(false);
    expect(existsSync(join(dataDir, 'tasks', 'subagent', 'sub-2'))).toBe(false);
    expect(store.getDirOf('sub-1')).toBe('subagent/root-a');
    expect(store.getDirOf('sub-2')).toBe('subagent/root-a');
    expect(store.getDirOf('sub-3')).toBe('subagent/root-b');

    const rootBBefore = readFileSync(join(rootBDir, 'task.json'), 'utf8');
    await new Promise<void>((resolve) => setTimeout(resolve, 5));
    store.touchTask('sub-1');
    store.updateTask('sub-1', { title: '改名后的子代理' });
    await store.flushWrites();
    const rootATasks = readTasksFile(join(rootADir, 'task.json'));
    expect(rootATasks).toHaveLength(2);
    expect(rootATasks.find((tk) => tk.id === 'sub-1')?.title).toBe('改名后的子代理');
    // 未涉及的另一个根目录保持原内容
    expect(readFileSync(join(rootBDir, 'task.json'), 'utf8')).toBe(rootBBefore);

    expect(store.deleteTask('sub-1')).toBe(true);
    await store.flushWrites();
    expect(readTasksFile(join(rootADir, 'task.json')).map((tk) => tk.id)).toEqual(['sub-2']);
    expect(existsSync(rootADir)).toBe(true);
    expect(store.deleteTask('sub-2')).toBe(true);
    await store.flushWrites();
    expect(existsSync(rootADir)).toBe(false);
    expect(existsSync(rootBDir)).toBe(true);

    const reloaded = makeStore();
    await reloaded.whenReady();
    await reloaded.flushWrites();
    expect(reloaded.getTask('sub-3')?.groupId).toBe('subagent');
    expect(reloaded.getTask('sub-3')?.subagentRootSessionId).toBe('root-b');
    expect(reloaded.listGroupTasks('subagent').tasks.map((tk) => tk.id)).toEqual(['sub-3']);
    expect(reloaded.getDirOf('sub-3')).toBe('subagent/root-b');
  });

  it('无父会话的子代理回落自身 ID 独立目录（兼容旧调用）', async () => {
    const store = makeStore();
    const group = store.createGroup('Subagent', 'manual', {
      id: 'subagent',
      dir: 'subagent',
      hidden: true,
    });
    const solo = store.createTask('Subagent · solo', group.id, 'sub-solo');
    await store.flushWrites();
    expect(store.getDirOf(solo.id)).toBe('subagent/sub-solo');
    const soloFile = join(dataDir, 'tasks', 'subagent', 'sub-solo', 'task.json');
    expect(existsSync(soloFile)).toBe(true);
    expect(readTasksFile(soloFile).map((tk) => tk.id)).toEqual(['sub-solo']);
  });
});

describe('TaskStore v7 → v8 启动迁移', () => {
  function writeLegacyRoot(version: number, index: Record<string, { groupId: string }>): void {
    writeFileSync(
      join(dataDir, 'task.json'),
      JSON.stringify({
        version,
        groups: [
          {
            id: 'sidechat',
            name: 'Side Chat',
            expanded: false,
            source: 'manual',
            dir: 'sidechat',
            hidden: true,
          },
          {
            id: 'subagent',
            name: 'Subagent',
            expanded: false,
            source: 'manual',
            dir: 'subagent',
            hidden: true,
          },
        ],
        index,
      }),
    );
  }

  function writePerSessionDir(
    category: 'sidechat' | 'subagent',
    sid: string,
    task: TaskItem,
    opts?: { session?: boolean; journal?: boolean },
  ): string {
    const dir = join(dataDir, 'tasks', category, sid);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'task.json'), JSON.stringify([task]));
    if (opts?.session !== false) {
      writeFileSync(
        join(dir, `${sid}.json`),
        JSON.stringify({
          id: sid,
          messages: [],
          createdAt: task.createdAt,
          updatedAt: task.updatedAt,
          totalTokens: 0,
          contextFiles: [],
        }),
      );
    }
    if (opts?.journal) writeFileSync(join(dir, `${sid}.tools.ndjson`), '{"v":1}\n');
    return dir;
  }

  it('sidechat 按父会话聚合、可识别 subagent 按总线根聚合，无血缘目录原样保留且幂等', async () => {
    const sc1: TaskItem = {
      id: 'sc-1',
      title: '侧边对话一',
      groupId: 'sidechat',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:01.000Z',
      sessionId: 'sc-1',
      sideChatParentId: 'parent-1',
      sideChatStatus: 'open',
    };
    const sc2: TaskItem = {
      ...sc1,
      id: 'sc-2',
      title: '侧边对话二',
      sessionId: 'sc-2',
      createdAt: '2026-01-01T00:00:02.000Z',
      updatedAt: '2026-01-01T00:00:03.000Z',
      sideChatStatus: 'closed',
    };
    const subMapped: TaskItem = {
      id: 'sub-mapped',
      title: 'Subagent · agent',
      groupId: 'subagent',
      createdAt: '2026-01-02T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
      sessionId: 'sub-mapped',
    };
    const subUnknown: TaskItem = {
      id: 'sub-unknown',
      title: 'Subagent · explorer',
      groupId: 'subagent',
      createdAt: '2026-01-03T00:00:00.000Z',
      updatedAt: '2026-01-03T00:00:00.000Z',
      sessionId: 'sub-unknown',
    };
    writeLegacyRoot(7, {
      'sc-1': { groupId: 'sidechat' },
      'sc-2': { groupId: 'sidechat' },
      'sub-mapped': { groupId: 'subagent' },
      'sub-unknown': { groupId: 'subagent' },
    });
    const oldSc1Dir = writePerSessionDir('sidechat', 'sc-1', sc1, { journal: true });
    const oldSc2Dir = writePerSessionDir('sidechat', 'sc-2', sc2);
    const oldSubMappedDir = writePerSessionDir('subagent', 'sub-mapped', subMapped);
    const oldSubUnknownDir = writePerSessionDir('subagent', 'sub-unknown', subUnknown);
    const unknownTaskFile = join(oldSubUnknownDir, 'task.json');
    const unknownRaw = readFileSync(unknownTaskFile, 'utf8');

    // agent-bus 账本：仅 sub-mapped 能反查到 root-1（含坏行验证容错）
    const busDir = join(dataDir, 'agent-bus');
    mkdirSync(busDir, { recursive: true });
    writeFileSync(
      join(busDir, 'root-1.members.jsonl'),
      [
        'not-json',
        JSON.stringify({
          agentId: 'a1',
          sessionId: 'sub-mapped',
          kind: 'subagent',
          rootSessionId: 'root-1',
        }),
      ].join('\n'),
    );

    const store = makeStore();
    await store.whenReady();
    await store.flushWrites();
    // 根版本升级
    const root = JSON.parse(readFileSync(join(dataDir, 'task.json'), 'utf8')) as {
      version: number;
      index: Record<string, { groupId: string; ownerId?: string }>;
    };
    expect(root.version).toBe(8);
    expect(root.index['sc-1']?.ownerId).toBe('parent-1');
    expect(root.index['sc-2']?.ownerId).toBe('parent-1');
    expect(root.index['sub-mapped']?.ownerId).toBe('root-1');
    expect(root.index['sub-unknown']?.ownerId).toBe('sub-unknown');

    // sidechat 聚合
    const sideOwnerDir = join(dataDir, 'tasks', 'sidechat', 'parent-1');
    const sideTasks = readTasksFile(join(sideOwnerDir, 'task.json'));
    expect(sideTasks.map((tk) => tk.id).sort()).toEqual(['sc-1', 'sc-2']);
    expect(existsSync(join(sideOwnerDir, 'sc-1.json'))).toBe(true);
    expect(existsSync(join(sideOwnerDir, 'sc-1.tools.ndjson'))).toBe(true);
    expect(existsSync(join(sideOwnerDir, 'sc-2.json'))).toBe(true);
    expect(existsSync(oldSc1Dir)).toBe(false);
    expect(existsSync(oldSc2Dir)).toBe(false);
    expect(existsSync(join(dataDir, 'tasks', 'sidechat', 'task.json'))).toBe(false);

    // subagent 按总线根聚合；无血缘保持独立目录原样
    const subRootDir = join(dataDir, 'tasks', 'subagent', 'root-1');
    const mappedTasks = readTasksFile(join(subRootDir, 'task.json'));
    expect(mappedTasks.map((tk) => tk.id)).toEqual(['sub-mapped']);
    expect(mappedTasks[0]?.subagentRootSessionId).toBe('root-1');
    expect(existsSync(join(subRootDir, 'sub-mapped.json'))).toBe(true);
    expect(existsSync(oldSubMappedDir)).toBe(false);
    expect(existsSync(unknownTaskFile)).toBe(true);
    expect(readFileSync(unknownTaskFile, 'utf8')).toBe(unknownRaw);
    expect(existsSync(join(oldSubUnknownDir, 'sub-unknown.json'))).toBe(true);

    expect(store.getDirOf('sc-1')).toBe('sidechat/parent-1');
    expect(store.getDirOf('sc-2')).toBe('sidechat/parent-1');
    expect(store.getDirOf('sub-mapped')).toBe('subagent/root-1');
    expect(store.getDirOf('sub-unknown')).toBe('subagent/sub-unknown');

    await store.whenReady();
    expect(
      store
        .listSideChats('parent-1')
        .map((tk) => tk.id)
        .sort(),
    ).toEqual(['sc-1', 'sc-2']);
    expect(store.getTask('sc-2')?.sideChatKeepConfirmed).toBe(true);
    expect(
      store
        .listGroupTasks('subagent')
        .tasks.map((tk) => tk.id)
        .sort(),
    ).toEqual(['sub-mapped', 'sub-unknown']);
    expect(
      store.listGroups().filter((g) => g.id === 'sidechat' || g.id === 'subagent'),
    ).toHaveLength(2);

    // 幂等：再次启动不重复也不丢文件
    const reloaded = makeStore();
    await reloaded.whenReady();
    expect(
      reloaded
        .listSideChats('parent-1')
        .map((tk) => tk.id)
        .sort(),
    ).toEqual(['sc-1', 'sc-2']);
    expect(
      reloaded
        .listGroupTasks('subagent')
        .tasks.map((tk) => tk.id)
        .sort(),
    ).toEqual(['sub-mapped', 'sub-unknown']);
    expect(readTasksFile(join(sideOwnerDir, 'task.json'))).toHaveLength(2);
    expect(readTasksFile(join(subRootDir, 'task.json'))).toHaveLength(1);
    expect(readFileSync(unknownTaskFile, 'utf8')).toBe(unknownRaw);
  });

  it('迁移失败保留源目录/源 task.json，解除阻塞后下次启动续迁', async () => {
    const sc1: TaskItem = {
      id: 'sc-1',
      title: '可迁移',
      groupId: 'sidechat',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      sessionId: 'sc-1',
      sideChatParentId: 'parent-1',
      sideChatStatus: 'open',
    };
    const sc2: TaskItem = { ...sc1, id: 'sc-2', title: '被阻塞', sessionId: 'sc-2' };
    writeLegacyRoot(7, {
      'sc-1': { groupId: 'sidechat' },
      'sc-2': { groupId: 'sidechat' },
    });
    const oldSc1Dir = writePerSessionDir('sidechat', 'sc-1', sc1);
    const oldSc2Dir = writePerSessionDir('sidechat', 'sc-2', sc2);
    const targetOwnerDir = join(dataDir, 'tasks', 'sidechat', 'parent-1');
    mkdirSync(targetOwnerDir, { recursive: true });
    // 用同名目录阻塞 sc-2.json 的目标路径，模拟迁移失败（Windows/Unix 均稳定失败）
    const blockedPath = join(targetOwnerDir, 'sc-2.json');
    mkdirSync(blockedPath, { recursive: true });

    const store = makeStore();
    await store.whenReady();
    await store.flushWrites();
    expect(existsSync(oldSc1Dir)).toBe(false);
    expect(existsSync(join(targetOwnerDir, 'sc-1.json'))).toBe(true);
    expect(readTasksFile(join(targetOwnerDir, 'task.json')).map((tk) => tk.id)).toEqual(['sc-1']);
    expect(existsSync(oldSc2Dir)).toBe(true);
    expect(existsSync(join(oldSc2Dir, 'task.json'))).toBe(true);
    expect(existsSync(join(oldSc2Dir, 'sc-2.json'))).toBe(true);

    // 解除阻塞后再次启动续迁
    rmdirSync(blockedPath);
    const retried = makeStore();
    await retried.whenReady();
    await retried.flushWrites();
    expect(existsSync(oldSc2Dir)).toBe(false);
    expect(existsSync(join(targetOwnerDir, 'sc-2.json'))).toBe(true);
    expect(
      readTasksFile(join(targetOwnerDir, 'task.json'))
        .map((tk) => tk.id)
        .sort(),
    ).toEqual(['sc-1', 'sc-2']);
    expect(
      retried
        .listSideChats('parent-1')
        .map((tk) => tk.id)
        .sort(),
    ).toEqual(['sc-1', 'sc-2']);
  });

  it('self-root 场景：目标目录已有自身任务时合并子代理，不覆盖自身', async () => {
    const rootSelf: TaskItem = {
      id: 'root-self',
      title: 'Subagent · root',
      groupId: 'subagent',
      createdAt: '2026-02-01T00:00:00.000Z',
      updatedAt: '2026-02-01T00:00:00.000Z',
      sessionId: 'root-self',
    };
    const child: TaskItem = {
      id: 'child-1',
      title: 'Subagent · child',
      groupId: 'subagent',
      createdAt: '2026-02-02T00:00:00.000Z',
      updatedAt: '2026-02-02T00:00:00.000Z',
      sessionId: 'child-1',
    };
    writeLegacyRoot(7, {
      'root-self': { groupId: 'subagent' },
      'child-1': { groupId: 'subagent' },
    });
    const rootSelfDir = writePerSessionDir('subagent', 'root-self', rootSelf);
    const childDir = writePerSessionDir('subagent', 'child-1', child);
    const busDir = join(dataDir, 'agent-bus');
    mkdirSync(busDir, { recursive: true });
    writeFileSync(
      join(busDir, 'root-self.members.jsonl'),
      JSON.stringify({
        sessionId: 'child-1',
        kind: 'subagent',
        rootSessionId: 'root-self',
      }),
    );

    const store = makeStore();
    await store.whenReady();
    await store.flushWrites();
    expect(existsSync(childDir)).toBe(false);
    expect(existsSync(join(rootSelfDir, 'root-self.json'))).toBe(true);
    expect(existsSync(join(rootSelfDir, 'child-1.json'))).toBe(true);
    const merged = readTasksFile(join(rootSelfDir, 'task.json'));
    expect(merged.map((tk) => tk.id).sort()).toEqual(['child-1', 'root-self']);
    expect(store.getDirOf('root-self')).toBe('subagent/root-self');
    expect(store.getDirOf('child-1')).toBe('subagent/root-self');
    expect(
      store
        .listGroupTasks('subagent')
        .tasks.map((tk) => tk.id)
        .sort(),
    ).toEqual(['child-1', 'root-self']);
  });

  it('v6 扁平数据也能一次迁移到 v8 聚合目录', async () => {
    const sc: TaskItem = {
      id: 'sc-flat',
      title: '旧扁平侧边对话',
      groupId: 'sidechat',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-02T00:00:00.000Z',
      sessionId: 'sc-flat',
      sideChatParentId: 'parent-flat',
      sideChatStatus: 'open',
    };
    const sub: TaskItem = {
      id: 'sub-flat',
      title: 'Subagent · flat',
      groupId: 'subagent',
      createdAt: '2026-01-03T00:00:00.000Z',
      updatedAt: '2026-01-04T00:00:00.000Z',
      sessionId: 'sub-flat',
    };
    writeLegacyRoot(6, {
      'sc-flat': { groupId: 'sidechat' },
      'sub-flat': { groupId: 'subagent' },
    });
    const sideDir = join(dataDir, 'tasks', 'sidechat');
    const subDir = join(dataDir, 'tasks', 'subagent');
    mkdirSync(sideDir, { recursive: true });
    mkdirSync(subDir, { recursive: true });
    writeFileSync(join(sideDir, 'task.json'), JSON.stringify([sc]));
    writeFileSync(join(sideDir, 'sc-flat.json'), '{"id":"sc-flat"}');
    writeFileSync(join(sideDir, 'sc-flat.tools.ndjson'), '{"v":1}\n');
    writeFileSync(join(subDir, 'task.json'), JSON.stringify([sub]));
    writeFileSync(join(subDir, 'sub-flat.json'), '{"id":"sub-flat"}');
    const busDir = join(dataDir, 'agent-bus');
    mkdirSync(busDir, { recursive: true });
    writeFileSync(
      join(busDir, 'root-flat.members.jsonl'),
      JSON.stringify({ sessionId: 'sub-flat', kind: 'subagent', rootSessionId: 'root-flat' }),
    );

    const store = makeStore();
    await store.whenReady();
    await store.flushWrites();
    expect(existsSync(join(sideDir, 'task.json'))).toBe(false);
    expect(existsSync(join(sideDir, 'parent-flat', 'task.json'))).toBe(true);
    expect(existsSync(join(sideDir, 'parent-flat', 'sc-flat.json'))).toBe(true);
    expect(existsSync(join(sideDir, 'parent-flat', 'sc-flat.tools.ndjson'))).toBe(true);
    expect(existsSync(join(subDir, 'task.json'))).toBe(false);
    expect(existsSync(join(subDir, 'root-flat', 'task.json'))).toBe(true);
    expect(existsSync(join(subDir, 'root-flat', 'sub-flat.json'))).toBe(true);
    expect(store.getDirOf('sc-flat')).toBe('sidechat/parent-flat');
    expect(store.getDirOf('sub-flat')).toBe('subagent/root-flat');
    expect(store.listSideChats('parent-flat').map((tk) => tk.id)).toEqual(['sc-flat']);
    expect(store.listGroupTasks('subagent').tasks.map((tk) => tk.id)).toEqual(['sub-flat']);
  });
});
