// UI/ServerUI/src/hooks/useConfig.ts
import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '../api/client';
import type { AppConfig, ConfigPatch } from '../types/api';

export interface UseConfigState {
  config: AppConfig | null;
  loading: boolean;
  saving: boolean;
  error: string | null;
  reload: () => Promise<void>;
  savePatch: (patch: ConfigPatch) => Promise<AppConfig>;
}

export function useConfig(enabled: boolean): UseConfigState {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const reload = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    try {
      const next = await api.getConfig();
      if (mountedRef.current) {
        setConfig(next);
        setError(null);
      }
    } catch (err) {
      if (mountedRef.current) {
        setError(err instanceof Error ? err.message : '加载配置失败');
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const savePatch = useCallback(async (patch: ConfigPatch): Promise<AppConfig> => {
    setSaving(true);
    try {
      await api.updateConfig(patch);
      // 保存后重新 GET：响应可能包含未脱敏 authToken，不直接存入前端状态
      const next = await api.getConfig();
      if (mountedRef.current) {
        setConfig(next);
        setError(null);
      }
      return next;
    } catch (err) {
      const message = err instanceof Error ? err.message : '保存配置失败';
      if (mountedRef.current) setError(message);
      throw err instanceof Error ? err : new Error(message);
    } finally {
      if (mountedRef.current) setSaving(false);
    }
  }, []);

  return { config, loading, saving, error, reload, savePatch };
}
