// src/modules/agent/task-store-side-chat.test.ts
// 验证侧边对话任务的核心持久化语义：创建校验/幂等、升序、状态与标题更新、
// 隐藏分组独立目录（tasks/sidechat）重启恢复、空分组清理。

import { existsSync, mkdtempSync, rmSync } from 'node:fs';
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

describe('TaskStore 侧边对话', () => {
  it('createSideChat 校验父对话并写入默认标题/状态/父子字段', () => {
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
    expect(sc?.sideChatParentId).toBe(parent.id);
    expect(sc?.groupId).toBe('sidechat');
    // 侧边对话不能再作为父对话嵌套创建
    expect(store.createSideChat('sc-1', 'sc-nested')).toBeNull();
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

  it('listSideChats 仅返回该父对话的侧边对话且按 createdAt 升序', async () => {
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
  });

  it('updateSideChat 更新标题/状态并刷新 updatedAt；空标题不更新', async () => {
    const store = makeStore();
    const parent = store.createTask('主对话', undefined, 'parent-1');
    const sc = store.createSideChat(parent.id, 'sc-1');
    expect(sc).not.toBeNull();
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
    expect(closed?.updatedAt).not.toBe(titled?.updatedAt);

    const reopened = store.updateSideChat('sc-1', { status: 'open' });
    expect(reopened?.sideChatStatus).toBe('open');

    // 主对话不是侧边对话：返回 null；不存在 id：返回 null
    expect(store.updateSideChat(parent.id, { title: 'x' })).toBeNull();
    expect(store.updateSideChat('not-exist', { status: 'closed' })).toBeNull();
  });

  it('updateTask（自动标题链路）保留侧边对话父子字段与状态', () => {
    const store = makeStore();
    const parent = store.createTask('主对话', undefined, 'parent-1');
    store.createSideChat(parent.id, 'sc-1');
    const updated = store.updateTask('sc-1', { title: '自动生成标题' });
    expect(updated?.title).toBe('自动生成标题');
    expect(updated?.sideChatParentId).toBe(parent.id);
    expect(updated?.sideChatStatus).toBe('open');
    expect(store.listSideChats(parent.id).map((task) => task.title)).toEqual(['自动生成标题']);
  });

  it('重启恢复：侧边对话落在独立 tasks/sidechat 目录，隐藏分组与状态正确恢复', async () => {
    const store = makeStore();
    const parent = store.createTask('主对话', undefined, 'parent-1');
    store.createSideChat(parent.id, 'sc-1');
    store.updateSideChat('sc-1', { title: '持久化标题', status: 'closed' });

    expect(existsSync(join(dataDir, 'tasks', 'sidechat', 'task.json'))).toBe(true);
    expect(existsSync(join(dataDir, 'tasks', 'subagent', 'task.json'))).toBe(false);

    const reloaded = makeStore();
    await reloaded.whenReady();
    const restored = reloaded.getTask('sc-1');
    expect(restored?.title).toBe('持久化标题');
    expect(restored?.sideChatParentId).toBe('parent-1');
    expect(restored?.sideChatStatus).toBe('closed');
    expect(restored?.groupId).toBe('sidechat');
    expect(reloaded.listSideChats('parent-1').map((task) => task.id)).toEqual(['sc-1']);

    const sideGroup = reloaded.listGroups().find((g) => g.id === 'sidechat');
    expect(sideGroup?.hidden).toBe(true);
    expect(sideGroup?.dir).toBe('sidechat');
    // 重启后目录仍为 sidechat（normalizeGroupDirs 不得把 hidden 分组搬回 subagent）
    expect(existsSync(join(dataDir, 'tasks', 'sidechat', 'task.json'))).toBe(true);
    expect(existsSync(join(dataDir, 'tasks', 'subagent'))).toBe(false);
  });

  it('删除最后一个侧边对话后清理空隐藏分组', () => {
    const store = makeStore();
    const parent = store.createTask('主对话', undefined, 'parent-1');
    store.createSideChat(parent.id, 'sc-1');
    expect(store.deleteTask('sc-1')).toBe(true);
    expect(store.listSideChats(parent.id)).toEqual([]);
    expect(store.listGroups().some((g) => g.id === 'sidechat')).toBe(false);
    expect(existsSync(join(dataDir, 'tasks', 'sidechat'))).toBe(false);
  });
});
