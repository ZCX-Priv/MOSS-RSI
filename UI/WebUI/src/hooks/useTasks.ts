// UI/WebUI/src/hooks/useTasks.ts
// 任务 hook：分组全量 + 分组任务按需加载（组内分页）；WS 广播实时同步（后端 task.created/updated/deleted/changed/reordered）。
// 加载模型：
//   首载 → GET /api/task-groups 拿全量分组（标题 / taskCount），再按需拉「展开中」的分组任务；
//   展开某分组 → ensureGroupLoaded（组内第 1 页）；组内底部哨兵 → loadMoreGroup（组内续载）；
//   全量快照（WS tasks.changed / tasks.reordered、PUT reorder 响应、无参 GET /api/tasks）→ applyFullTaskSnapshot。
// 重连后的兜底刷新由 useWebSocket 负责（restored 时全量快照）。

import { startTransition, useCallback, useEffect, useRef, useState } from 'react';

import { api } from '../api/http';
import { loadBootstrap } from '../lib/bootstrap';
import { withRetry } from '../lib/retry';
import { useStore } from '../store';
import type { TaskGroup, TaskItem } from '../types/api';

/** 分组内每页条数（组内分页）：首屏更轻，滚动哨兵续载；不再一次拉 100 条 */
const TASKS_PAGE_SIZE = 30;
/** 分组首屏加载失败后的自动重试冷却（ms）：避免「关别的组」顺带触发失败组反复请求 */
const GROUP_RETRY_COOLDOWN_MS = 30_000;

export function useTasks() {
  const setTaskGroups = useStore((s) => s.setTaskGroups);
  const resetGroupTasks = useStore((s) => s.resetGroupTasks);
  const patchGroupTasksMeta = useStore((s) => s.patchGroupTasksMeta);
  const setGroupTasks = useStore((s) => s.setGroupTasks);
  const applyFullTaskSnapshot = useStore((s) => s.applyFullTaskSnapshot);

  /** 分组加载 in-flight 去重（同一组并发调用只发一个请求） */
  const groupInFlightRef = useRef<Map<string, Promise<void>>>(new Map());
  /** 分组最近一次失败时刻（冷却期内不再自动重试） */
  const groupFailedAtRef = useRef<Map<string, number>>(new Map());
  /** 是否已完成一次首载（决定 reload 是否允许清空已物化任务） */
  const loadedOnceRef = useRef(false);
  /** 全量分组请求 in-flight 单例 */
  const loadInFlightRef = useRef<Promise<void> | null>(null);
  /** 首次分组加载是否已结束（区分「加载中」与「确实没有任何分组」，避免空状态闪烁） */
  const [groupsLoaded, setGroupsLoaded] = useState(false);

  /** 加载某分组第 1 页（已加载/加载中/in-flight/冷却中则跳过） */
  const ensureGroupLoaded = useCallback(
    async (groupId: string): Promise<void> => {
      const inFlight = groupInFlightRef.current.get(groupId);
      if (inFlight) return inFlight;
      const meta = useStore.getState().groupTasksMeta[groupId];
      if (meta?.loaded || meta?.loading) return;
      const failedAt = groupFailedAtRef.current.get(groupId);
      if (failedAt !== undefined && Date.now() - failedAt < GROUP_RETRY_COOLDOWN_MS) return;

      const task = (async (): Promise<void> => {
        patchGroupTasksMeta(groupId, { loading: true });
        try {
          const { tasks, page } = await api.listTasksInGroup(groupId, { limit: TASKS_PAGE_SIZE });
          groupFailedAtRef.current.delete(groupId);
          // 低优先级写入：避免多分组任务并发到达时同一 tick 重渲染整棵侧边栏阻塞主线程
          startTransition(() => {
            setGroupTasks(
              groupId,
              tasks,
              {
                loaded: true,
                loading: false,
                hasMore: page?.hasMore ?? false,
                total: page?.total ?? tasks.length,
              },
              'replace',
            );
          });
        } catch (err) {
          console.warn('ensureGroupLoaded failed:', err);
          groupFailedAtRef.current.set(groupId, Date.now());
          patchGroupTasksMeta(groupId, { loading: false });
        } finally {
          groupInFlightRef.current.delete(groupId);
        }
      })();
      groupInFlightRef.current.set(groupId, task);
      return task;
    },
    [patchGroupTasksMeta, setGroupTasks],
  );

  /** 续载某分组下一页（组内分页；offset = 该组已物化任务数） */
  const loadMoreGroup = useCallback(
    async (groupId: string): Promise<void> => {
      const st = useStore.getState();
      const meta = st.groupTasksMeta[groupId];
      if (!meta || meta.loading || !meta.hasMore) return;
      patchGroupTasksMeta(groupId, { loading: true });
      const offset = st.tasks.filter((t) => t.groupId === groupId).length;
      try {
        const { tasks, page } = await api.listTasksInGroup(groupId, {
          limit: TASKS_PAGE_SIZE,
          offset,
        });
        setGroupTasks(
          groupId,
          tasks,
          {
            loaded: true,
            loading: false,
            hasMore: page?.hasMore ?? false,
            total: page?.total ?? offset + tasks.length,
          },
          'append',
        );
      } catch (err) {
        console.warn('loadMoreGroup failed:', err);
        patchGroupTasksMeta(groupId, { loading: false });
      }
    },
    [patchGroupTasksMeta, setGroupTasks],
  );

  /**
   * 把每个分组补全到「无更多」（进入管理模式 / 拖拽前调用）。
   * 拖拽排序依赖「分组内完整有序 id 序列」，只加载部分会写坏 order。
   */
  const ensureAllGroupsLoaded = useCallback(async (): Promise<void> => {
    const groups = useStore.getState().taskGroups;
    await Promise.all(
      groups.map(async (g) => {
        await ensureGroupLoaded(g.id);
        while (useStore.getState().groupTasksMeta[g.id]?.hasMore) {
          await loadMoreGroup(g.id);
        }
      }),
    );
  }, [ensureGroupLoaded, loadMoreGroup]);

  const load = useCallback(
    async (opts?: { preserveTasks?: boolean; useBootstrap?: boolean }): Promise<void> => {
      // 并发调用（挂载 + WS 断开兜底 + 拖拽失败）只保留一个请求
      if (loadInFlightRef.current) return loadInFlightRef.current;
      const runner = (async (): Promise<void> => {
        // 首载：分组全量 + 展开中的分组任务按需预载。
        // 首次加载优先消费 /api/bootstrap 的 taskGroups；失败/未就绪回退单端点并退避重试。
        try {
          const useBootstrap = opts?.useBootstrap ?? !loadedOnceRef.current;
          let groups: TaskGroup[] | null = null;
          let requestedAt = Date.now();
          if (useBootstrap) {
            const snapshot = await loadBootstrap();
            if (snapshot?.payload.taskGroups?.groups) {
              groups = snapshot.payload.taskGroups.groups;
              // bootstrap 请求发起时刻：保护请求期间到达的更新 running/error 事件
              requestedAt = snapshot.requestedAt;
            }
          }
          if (!groups) {
            requestedAt = Date.now();
            const resp = await withRetry(() => api.listTaskGroups(), {
              attempts: 3,
              baseDelayMs: 200,
            });
            groups = resp.groups;
          }
          // 快照防倒灌：请求发出后若有更新的 running/error 事件，整份快照会被丢弃
          useStore.getState().applyGroupRuntimeSnapshot(groups, requestedAt);
          // 关键：只有真正的首次加载才清空已物化任务。
          // 后续 reload（WS 断开兜底、移组失败等）必须保留数据 —— 否则用户会看到
          // 所有分组条目瞬间消失再重新加载（「关一个组，另一个组重新加载」的放大来源）。
          if (!opts?.preserveTasks && !loadedOnceRef.current) resetGroupTasks();
          loadedOnceRef.current = true;
          // 分组快照已到达：侧边栏「总 loading」立即消失，改为各分组自己的首屏加载态
          //（组内 loading 由 ensureGroupLoaded 置 meta.loading 后由分组行渲染）。
          setGroupsLoaded(true);
          // Splash 放行只需分组列表就绪；展开分组的任务后台渐进加载（不阻塞入场）。
          useStore.getState().markSidebarReady();
          // 只加载「展开且非空」的分组：折叠分组默认零请求（首次点击展开时才懒加载）。
          void Promise.all(
            groups
              .filter((g) => (g.expanded ?? g.id === 'default') && (g.taskCount ?? 0) > 0)
              .map((g) => ensureGroupLoaded(g.id)),
          );
          return;
        } catch {
          // 后端 tasks 路由未就绪，降级到 session 适配
        }

        // 降级：api.listSessions() 适配为 TaskItem[]（attempts 取小值：到达此处多为路由缺失而非瞬时故障）
        try {
          const { sessions } = await withRetry(() => api.listSessions(), {
            attempts: 2,
            baseDelayMs: 200,
          });
          const tasks: TaskItem[] = sessions.map((s) => ({
            id: s.id,
            title: `任务 ${s.id.slice(-6)}`,
            groupId: 'default',
            createdAt: s.createdAt,
            updatedAt: s.updatedAt,
            sessionId: s.id,
            sideChats: [],
          }));
          // 默认分组
          setTaskGroups([{ id: 'default', name: '默认', expanded: true }]);
          applyFullTaskSnapshot(tasks);
        } catch (err) {
          // 后端未启动，静默
          console.warn('useTasks load failed:', err);
        }
      })();
      loadInFlightRef.current = runner;
      try {
        await runner;
      } finally {
        loadInFlightRef.current = null;
        setGroupsLoaded(true);
        // 无论首载成功 / 降级 / 失败都放行 Splash：失败时侧边栏显示空态，
        // 避免后端异常导致首屏加载屏永久停留（Splash 侧另有 8s 兜底）。
        useStore.getState().markSidebarReady();
      }
    },
    [setTaskGroups, resetGroupTasks, ensureGroupLoaded, applyFullTaskSnapshot],
  );

  useEffect(() => {
    void load();
  }, [load]);

  const createTask = useCallback(async (title: string, groupId?: string) => {
    try {
      const { task, group } = await api.createTask(title, groupId);
      if (group) useStore.getState().addTaskGroup(group);
      useStore.getState().addTask(task);
      return task;
    } catch (err) {
      console.warn('createTask failed:', err);
      return null;
    }
  }, []);

  const updateTask = useCallback(
    async (id: string, patch: { title?: string; groupId?: string }) => {
      try {
        const sourceGroupId = useStore.getState().tasks.find((t) => t.id === id)?.groupId;
        const task = await api.updateTask(id, patch);
        useStore.getState().updateTask(id, task);
        // 移组后源组可能作为空文件夹分组被后端销毁：后端已广播最新分组列表，
        // 广播不可用（WS 未连接）时才兜底重拉
        if (patch.groupId !== undefined && sourceGroupId && sourceGroupId !== task.groupId) {
          if (useStore.getState().wsStatus !== 'open') await load({ preserveTasks: true });
        }
        return task;
      } catch (err) {
        console.warn('updateTask failed:', err);
        return null;
      }
    },
    [load],
  );

  const deleteTask = useCallback(
    async (id: string) => {
      try {
        await api.deleteTask(id);
        useStore.getState().removeTask(id);
        // 后端已广播 task.deleted + task-groups.changed（含空分组自动销毁）→ 无需重拉；
        // 仅在广播不可用（WS 未连接）时兜底刷新，避免列表与后端漂移
        if (useStore.getState().wsStatus !== 'open') await load({ preserveTasks: true });
      } catch (err) {
        console.warn('deleteTask failed:', err);
      }
    },
    [load],
  );

  const reorderTasks = useCallback(async (taskIds: string[]) => {
    try {
      // 响应为「全量可见任务」→ 走全量快照（物化全部 + 全部组标记已加载）
      const { tasks } = await api.reorderTasks(taskIds);
      useStore.getState().applyFullTaskSnapshot(tasks);
      return tasks;
    } catch (err) {
      console.warn('reorderTasks failed:', err);
      return null;
    }
  }, []);

  const createTaskGroup = useCallback(async (name: string) => {
    try {
      const group = await api.createTaskGroup(name);
      useStore.getState().addTaskGroup(group);
      return group;
    } catch (err) {
      console.warn('createTaskGroup failed:', err);
      return null;
    }
  }, []);

  const updateTaskGroup = useCallback(
    async (id: string, patch: { name?: string; expanded?: boolean }) => {
      try {
        const group = await api.updateTaskGroup(id, patch);
        if (group) {
          useStore.getState().updateTaskGroup(id, group);
        }
        return group;
      } catch (err) {
        console.warn('updateTaskGroup failed:', err);
        return null;
      }
    },
    [],
  );

  const deleteTaskGroup = useCallback(
    async (id: string, moveTasksTo?: string, deleteTasks?: boolean) => {
      try {
        await api.deleteTaskGroup(id, moveTasksTo, deleteTasks);
        useStore.getState().removeTaskGroup(id, { deleteTasks: deleteTasks === true });
        // 组内任务可能被迁移/批量删除：后端已广播完整任务+分组快照；WS 不可用时兜底重拉
        if (useStore.getState().wsStatus !== 'open') await load({ preserveTasks: true });
      } catch (err) {
        console.warn('deleteTaskGroup failed:', err);
      }
    },
    [load],
  );

  /**
   * 轻量权威对账：只拉分组快照（含 runningSessionIds），重建分组运行集合，
   * 并收敛已物化任务的 generating 态。用于切回任务路由 / 窗口恢复 / 手动停止后的兜底。
   */
  const refreshGroups = useCallback(async (): Promise<void> => {
    try {
      const requestedAt = Date.now();
      const { groups } = await api.listTaskGroups();
      useStore.getState().applyGroupRuntimeSnapshot(groups, requestedAt);
    } catch (err) {
      // 后端未就绪/瞬时失败：保持现值，不制造闪烁
      console.warn('refreshGroups failed:', err);
    }
  }, []);

  return {
    tasks: useStore((s) => s.tasks),
    taskGroups: useStore((s) => s.taskGroups),
    activeTaskId: useStore((s) => s.activeTaskId),
    /** 首次分组加载是否已完成（侧边栏空状态据此避免加载中闪烁） */
    groupsLoaded,
    /** 各分组任务加载态（按需加载 + 组内分页） */
    groupTasksMeta: useStore((s) => s.groupTasksMeta),
    reload: load,
    /** 只刷新分组与运行态（不重拉任务列表） */
    refreshGroups,
    /** 加载某分组第 1 页（展开时按需调用，幂等） */
    ensureGroupLoaded,
    /** 续载某分组下一页（组内哨兵触发） */
    loadMoreGroup,
    /** 补全所有分组到「无更多」（进入管理模式 / 拖拽前调用） */
    ensureAllGroupsLoaded,
    createTask,
    updateTask,
    deleteTask,
    reorderTasks,
    createTaskGroup,
    updateTaskGroup,
    deleteTaskGroup,
  };
}
