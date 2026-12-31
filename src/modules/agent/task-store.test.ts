// src/modules/agent/task-store.test.ts
// task-store 测试 —— 前端预分配会话 id（乐观导航）的关键行为：
//   1. 传入 id 时沿用该 id 作为 task.id 与 sessionId（task.id 即 sessionId）
//   2. 传入的 id 已被占用时幂等返回已有任务，绝不覆盖已有任务
//   3. 未传 id 时生成随机 UUID（原有行为不变）

import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import type { Environment, Logger } from '../../core/types';
import { TaskStore } from './task-store';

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
  dataDir = mkdtempSync(join(tmpdir(), 'moss-task-store-test-'));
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

describe('TaskStore.createTask（前端预分配 id）', () => {
  it('传入 id 时沿用该 id 作为 task.id 与 sessionId', () => {
    const store = makeStore();
    const task = store.createTask('标题', undefined, 'fixed-id-1');
    expect(task.id).toBe('fixed-id-1');
    expect(task.sessionId).toBe('fixed-id-1');
    expect(store.getTask('fixed-id-1')?.id).toBe('fixed-id-1');
  });

  it('传入的 id 已被占用时幂等返回已有任务（绝不覆盖已有任务）', () => {
    const store = makeStore();
    const first = store.createTask('第一个', undefined, 'dup-id');
    const second = store.createTask('第二个', undefined, 'dup-id');
    // 幂等：同 id 再次到达（HTTP 重试 / WS 重放 / 并发创建）返回原任务，不生成幽灵 UUID 任务
    expect(second.id).toBe('dup-id');
    expect(second.id).toBe(first.id);
    // 原任务保持不变（标题不被第二次调用覆盖）
    expect(store.getTask('dup-id')?.title).toBe('第一个');
  });

  it('未传 id 时生成随机 UUID（原有行为不变）', () => {
    const store = makeStore();
    const task = store.createTask('无 id');
    expect(task.id.length).toBeGreaterThan(0);
    expect(task.sessionId).toBe(task.id);
  });
});

describe('TaskStore.listGroupTasks（分组内查询 / 分页）', () => {
  it('仅返回指定分组的任务，并按组内 order asc 排序（不混入他组）', () => {
    const store = makeStore();
    const a = store.createGroup('A', 'manual');
    const b = store.createGroup('B', 'manual');
    const a1 = store.createTask('A1', a.id, 'a1'); // order 0
    const a2 = store.createTask('A2', a.id, 'a2'); // order -1
    const a3 = store.createTask('A3', a.id, 'a3'); // order -2
    store.createTask('B1', b.id, 'b1');

    const { tasks, total } = store.listGroupTasks(a.id);
    expect(total).toBe(3);
    expect(tasks.map((t) => t.id)).toEqual([a3.id, a2.id, a1.id]);
    expect(tasks.every((t) => t.groupId === a.id)).toBe(true);
  });

  it('limit/offset 切片且 total 为分组任务总数', () => {
    const store = makeStore();
    const g = store.createGroup('G', 'manual');
    const ids = ['g1', 'g2', 'g3'].map((id, i) => store.createTask(`T${i}`, g.id, id).id);
    // orders：g1=0、g2=-1、g3=-2 → 组内排序后为 [g3, g2, g1]
    const first = store.listGroupTasks(g.id, { limit: 2 });
    expect(first.tasks.map((t) => t.id)).toEqual([ids[2], ids[1]]);
    expect(first.total).toBe(3);

    const second = store.listGroupTasks(g.id, { limit: 2, offset: 2 });
    expect(second.tasks.map((t) => t.id)).toEqual([ids[0]]);
    expect(second.total).toBe(3);
  });

  it('未知分组返回空列表', () => {
    const store = makeStore();
    const { tasks, total } = store.listGroupTasks('no-such-group');
    expect(tasks).toEqual([]);
    expect(total).toBe(0);
  });
});

describe('TaskStore v6 类别目录布局', () => {
  it('v5 空默认分组迁移后不留下 tasks/default 或 tasks/main/default', async () => {
    mkdirSync(join(dataDir, 'tasks', 'default'), { recursive: true });
    writeFileSync(join(dataDir, 'tasks', 'default', 'task.json'), '[]');
    writeFileSync(
      join(dataDir, 'task.json'),
      JSON.stringify({
        version: 5,
        groups: [{ id: 'default', name: '默认任务', expanded: true }],
        index: {},
      }),
    );

    const store = makeStore();
    await store.whenReady();
    await store.flushWrites();
    expect(store.listGroups()).toEqual([]);
    expect(existsSync(join(dataDir, 'tasks', 'default'))).toBe(false);
    expect(existsSync(join(dataDir, 'tasks', 'main'))).toBe(false);
  });

  it('普通任务落在 main/<groupId>；默认分组按需创建且空时销毁', async () => {
    const store = makeStore();
    const g = store.createGroup('G', 'folder');
    store.createTask('T', g.id, 's1');
    await store.flushWrites();

    expect(existsSync(join(dataDir, 'tasks', 'main', g.id, 'task.json'))).toBe(true);
    expect(store.listGroups().some((item) => item.id === g.id)).toBe(true);

    const defTask = store.createTask('D');
    expect(defTask.groupId).toBe('default');
    await store.flushWrites();
    expect(existsSync(join(dataDir, 'tasks', 'main', 'default', 'task.json'))).toBe(true);

    store.deleteTask(defTask.id);
    await store.flushWrites();
    expect(store.listGroups().some((item) => item.id === 'default')).toBe(false);
    expect(existsSync(join(dataDir, 'tasks', 'main', 'default'))).toBe(false);
  });

  it('v5 旧分组目录与会话文件迁入 main/<groupId>', async () => {
    const gid = 'old-group';
    mkdirSync(join(dataDir, 'tasks', gid), { recursive: true });
    writeFileSync(
      join(dataDir, 'tasks', gid, 'task.json'),
      JSON.stringify([
        {
          id: 's1',
          title: 'T',
          groupId: gid,
          createdAt: '2026-01-01T00:00:00.000Z',
          updatedAt: '2026-01-01T00:00:00.000Z',
          sessionId: 's1',
        },
      ]),
    );
    writeFileSync(join(dataDir, 'tasks', gid, 's1.json'), '{}');
    writeFileSync(
      join(dataDir, 'task.json'),
      JSON.stringify({
        version: 5,
        groups: [{ id: gid, name: 'Old', expanded: false }],
        index: { s1: { groupId: gid, sessionId: 's1' } },
      }),
    );

    const store = makeStore();
    await store.whenReady();
    await store.flushWrites();
    expect(store.getDirOf('s1')).toBe(`main/${gid}`);
    expect(existsSync(join(dataDir, 'tasks', 'main', gid, 'task.json'))).toBe(true);
    expect(existsSync(join(dataDir, 'tasks', 'main', gid, 's1.json'))).toBe(true);
    expect(existsSync(join(dataDir, 'tasks', gid))).toBe(false);
    expect(store.listGroups().some((item) => item.id === gid)).toBe(true);
  });
});

describe('TaskStore 热重载与内存新建任务', () => {
  it('磁盘快照落后时 reloadFromDisk 仍保留本进程刚创建的任务（不被覆盖丢失）', async () => {
    const store = makeStore();
    await store.whenReady();
    const g = store.createGroup('G', 'folder');
    store.createTask('旧任务', g.id, 'old-id');
    await store.flushWrites();

    // 内存新建任务（写入异步队列立即入队）
    const created = store.createTask('新任务', g.id, 'new-id');
    expect(created.id).toBe('new-id');
    await store.flushWrites();

    // 构造「落后的磁盘快照」：只含旧任务、不含刚创建的新任务
    const oldSnapshot = store.getTask('old-id');
    expect(oldSnapshot).not.toBeNull();
    writeFileSync(join(dataDir, 'tasks', 'main', g.id, 'task.json'), JSON.stringify([oldSnapshot]));

    await store.reloadFromDisk();
    // 旧实现：磁盘快照直接覆盖 tasksByGroup → 新任务丢失（getTask 返回 null）
    expect(store.getTask('new-id')?.title).toBe('新任务');
    expect(store.getTask('old-id')?.id).toBe('old-id');
  });
});
