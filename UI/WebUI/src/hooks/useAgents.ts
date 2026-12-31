// UI/WebUI/src/hooks/useAgents.ts
// Agent 管理 hook：挂载时拉取 agents 列表写入 store；
// 提供 create/update/delete/setDefault CRUD。

import { useCallback, useEffect } from 'react';
import { toast } from 'sonner';

import { api } from '../api/http';
import { loadBootstrap } from '../lib/bootstrap';
import { runWhenIdle } from '../lib/idle';
import { withRetry } from '../lib/retry';
import { useStore } from '../store';
import type { AgentDetail } from '../types/api';

export function useAgents() {
  const setAgents = useStore((s) => s.setAgents);

  const loadFromApi = useCallback(async () => {
    try {
      // 首屏不等待后端就绪：启动窗口 503 退避重试
      const { agents } = await withRetry(() => api.listAgents());
      setAgents(agents);
    } catch (err) {
      console.warn('useAgents load failed:', err);
    }
  }, [setAgents]);

  const load = useCallback(async () => {
    const snapshot = await loadBootstrap();
    const bootstrapAgents = snapshot?.payload.agents;
    if (bootstrapAgents) {
      setAgents(bootstrapAgents.agents);
      return;
    }
    await loadFromApi();
  }, [loadFromApi, setAgents]);

  useEffect(() => {
    // 首屏非关键：/@ 菜单数据空闲时再拉
    runWhenIdle(() => void load());
  }, [load]);

  const createAgent = useCallback(
    async (data: { name: string; systemPrompt?: string; model?: string; tools?: string[] }) => {
      try {
        const agent = await api.createAgent(data);
        await load(); // 重新拉取列表
        return agent;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
        throw err;
      }
    },
    [load],
  );

  const updateAgent = useCallback(
    async (id: string, patch: Partial<AgentDetail>) => {
      try {
        const agent = await api.updateAgent(id, patch);
        await load();
        return agent;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
        throw err;
      }
    },
    [load],
  );

  const deleteAgent = useCallback(
    async (id: string) => {
      try {
        await api.deleteAgent(id);
        await load();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
        throw err;
      }
    },
    [load],
  );

  const setDefaultAgent = useCallback(
    async (id: string) => {
      try {
        await api.setDefaultAgent(id);
        await load();
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
        throw err;
      }
    },
    [load],
  );

  return {
    agents: useStore((s) => s.agents),
    reload: load,
    createAgent,
    updateAgent,
    deleteAgent,
    setDefaultAgent,
  };
}
