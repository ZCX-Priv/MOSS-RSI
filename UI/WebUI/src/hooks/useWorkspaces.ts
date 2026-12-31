// UI/WebUI/src/hooks/useWorkspaces.ts
// 工作台列表 hook：首屏空闲拉取 + WS 资源变化刷新。
// 当前工作台是否仍然有效由 store.setWorkspaces 统一校验。

import { useCallback, useEffect } from 'react';

import { api } from '../api/http';
import { wsClient } from '../api/ws';
import { loadBootstrap } from '../lib/bootstrap';
import { runWhenIdle } from '../lib/idle';
import { withRetry } from '../lib/retry';
import { useStore } from '../store';

export function useWorkspaces() {
  const setWorkspaces = useStore((s) => s.setWorkspaces);
  const setCurrentWorkspace = useStore((s) => s.setCurrentWorkspace);

  const loadFromApi = useCallback(async () => {
    try {
      const { workspaces } = await withRetry(() => api.listWorkspaces());
      setWorkspaces(workspaces);
    } catch (err) {
      console.warn('useWorkspaces load failed:', err);
    }
  }, [setWorkspaces]);

  const load = useCallback(async () => {
    const snapshot = await loadBootstrap();
    const bootstrapWorkspaces = snapshot?.payload.workspaces;
    if (bootstrapWorkspaces) {
      setWorkspaces(bootstrapWorkspaces.workspaces);
      return;
    }
    await loadFromApi();
  }, [loadFromApi, setWorkspaces]);

  useEffect(() => {
    // 首屏非关键：空闲时再拉，避免与消息/任务列表争抢
    runWhenIdle(() => void load());
    const unsub = wsClient.onMessage((msg) => {
      if (msg.type !== 'resources.changed') return;
      const payload = msg.payload as { kind?: string } | undefined;
      if (payload?.kind === 'workspace' || payload?.kind === 'skill') {
        void loadFromApi();
      }
    });
    return unsub;
  }, [load, loadFromApi]);

  return {
    workspaces: useStore((s) => s.workspaces),
    currentWorkspaceId: useStore((s) => s.currentWorkspaceId),
    reload: load,
    setCurrentWorkspace,
  };
}
