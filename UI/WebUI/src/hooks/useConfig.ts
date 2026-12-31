// UI/WebUI/src/hooks/useConfig.ts
// 配置 hook：挂载时拉取 appConfig + apiConfig 写入 store；
// 提供 updateAppConfig / updateApiConfig；
// 订阅 config.changed WS 事件自动重拉配置。

import { useCallback, useEffect } from 'react';
import { toast } from 'sonner';

import { api } from '../api/http';
import { wsClient } from '../api/ws';
import { loadBootstrap } from '../lib/bootstrap';
import { withRetry } from '../lib/retry';
import { useStore } from '../store';
import type { ApiConfig, AppConfig } from '../types/api';

export function useConfig() {
  const setAppConfig = useStore((s) => s.setAppConfig);
  const setApiConfig = useStore((s) => s.setApiConfig);
  const setCurrentModel = useStore((s) => s.setCurrentModel);

  const applyAppConfig = useCallback(
    (app: AppConfig) => {
      setAppConfig(app);
      if (app.agent?.defaultModel) setCurrentModel(app.agent.defaultModel);
      if (app.agent?.workingDirectory && !useStore.getState().workingDirectory) {
        useStore.getState().setWorkingDirectory(app.agent.workingDirectory);
      }
    },
    [setAppConfig, setCurrentModel],
  );

  const applyApiConfig = useCallback(
    (apiCfg: ApiConfig) => {
      setApiConfig(apiCfg);
    },
    [setApiConfig],
  );

  /** 首次加载优先消费 /api/bootstrap，缺失/失败再回退单端点 */
  const loadConfigInitial = useCallback(async () => {
    const snapshot = await loadBootstrap();
    const payload = snapshot?.payload;
    const appTask = payload?.config
      ? Promise.resolve().then(() => applyAppConfig(payload.config as AppConfig))
      : withRetry(() => api.getAppConfig(), { attempts: 3, baseDelayMs: 200 })
          .then(applyAppConfig)
          .catch((err) => {
            console.warn('loadConfig(app) failed:', err);
          });
    const apiTask = payload?.apiConfig
      ? Promise.resolve().then(() => applyApiConfig(payload.apiConfig as ApiConfig))
      : withRetry(() => api.getApiConfig(), { attempts: 3, baseDelayMs: 200 })
          .then(applyApiConfig)
          .catch((err) => {
            console.warn('loadConfig(api) failed:', err);
          });
    await Promise.all([appTask, apiTask]);
  }, [applyAppConfig, applyApiConfig]);

  /** 显式刷新/WS 配置变化：走单端点，保证拿到最新配置（不读 bootstrap 缓存） */
  const loadConfig = useCallback(async () => {
    const appTask = withRetry(() => api.getAppConfig(), { attempts: 3, baseDelayMs: 200 })
      .then(applyAppConfig)
      .catch((err) => {
        console.warn('loadConfig(app) failed:', err);
      });
    const apiTask = withRetry(() => api.getApiConfig(), { attempts: 3, baseDelayMs: 200 })
      .then(applyApiConfig)
      .catch((err) => {
        console.warn('loadConfig(api) failed:', err);
      });
    await Promise.all([appTask, apiTask]);
  }, [applyAppConfig, applyApiConfig]);

  useEffect(() => {
    void loadConfigInitial();
    // 订阅 config.changed WS 事件自动重拉
    const unsub = wsClient.onMessage((msg) => {
      if (msg.type === 'config.changed') {
        void loadConfig();
      }
    });
    return unsub;
  }, [loadConfig, loadConfigInitial]);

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
