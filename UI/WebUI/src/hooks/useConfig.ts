// UI/WebUI/src/hooks/useConfig.ts
// 配置 hook：挂载时拉取 appConfig + apiConfig 写入 store；
// 提供 updateAppConfig / updateApiConfig；
// 订阅 config.changed WS 事件自动重拉配置。

import { useCallback, useEffect } from 'react';
import { toast } from 'sonner';

import { api } from '../api/http';
import { wsClient } from '../api/ws';
import { withRetry } from '../lib/retry';
import { useStore } from '../store';
import type { ApiConfig, AppConfig } from '../types/api';

export function useConfig() {
  const setAppConfig = useStore((s) => s.setAppConfig);
  const setApiConfig = useStore((s) => s.setApiConfig);
  const setCurrentModel = useStore((s) => s.setCurrentModel);

  const loadConfig = useCallback(async () => {
    // appConfig 与 apiConfig 各自独立异步到达：appConfig 先到即可推进 Splash 配置里程碑，
    // 不被较慢的 apiConfig 拖住（两者均带 503 退避重试）。
    const appTask = withRetry(() => api.getAppConfig(), { attempts: 3, baseDelayMs: 200 })
      .then((app) => {
        setAppConfig(app);
        if (app.agent?.defaultModel) setCurrentModel(app.agent.defaultModel);
        if (app.agent?.workingDirectory && !useStore.getState().workingDirectory) {
          useStore.getState().setWorkingDirectory(app.agent.workingDirectory);
        }
      })
      .catch((err) => {
        console.warn('loadConfig(app) failed:', err);
      });
    const apiTask = withRetry(() => api.getApiConfig(), { attempts: 3, baseDelayMs: 200 })
      .then((apiCfg) => setApiConfig(apiCfg))
      .catch((err) => {
        console.warn('loadConfig(api) failed:', err);
      });
    await Promise.all([appTask, apiTask]);
  }, [setAppConfig, setApiConfig, setCurrentModel]);

  useEffect(() => {
    void loadConfig();
    // 订阅 config.changed WS 事件自动重拉
    const unsub = wsClient.onMessage((msg) => {
      if (msg.type === 'config.changed') {
        void loadConfig();
      }
    });
    return unsub;
  }, [loadConfig]);

  const updateAppConfig = useCallback(
    async (patch: Partial<AppConfig>) => {
      try {
        const updated = await api.updateAppConfig(patch);
        setAppConfig(updated);
        if (updated.agent?.defaultModel) {
          setCurrentModel(updated.agent.defaultModel);
        }
        return updated;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
        throw err;
      }
    },
    [setAppConfig, setCurrentModel],
  );

  const updateApiConfig = useCallback(
    async (patch: Partial<ApiConfig>) => {
      try {
        const updated = await api.updateApiConfig(patch);
        setApiConfig(updated);
        return updated;
      } catch (err) {
        toast.error(err instanceof Error ? err.message : String(err));
        throw err;
      }
    },
    [setApiConfig],
  );

  return {
    appConfig: useStore((s) => s.appConfig),
    apiConfig: useStore((s) => s.apiConfig),
    updateAppConfig,
    updateApiConfig,
    reload: loadConfig,
  };
}
