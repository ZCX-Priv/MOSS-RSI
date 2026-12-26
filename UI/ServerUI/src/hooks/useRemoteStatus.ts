// UI/ServerUI/src/hooks/useRemoteStatus.ts
import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '../api/client';
import type { RemotePasswordsView, RemoteStatusSnapshot } from '../types/api';

export interface RemoteState {
  status: RemoteStatusSnapshot | null;
  passwords: RemotePasswordsView | null;
  loading: boolean;
  error: string | null;
  rebinding: boolean;
  refresh: () => Promise<void>;
  enable: () => Promise<void>;
  disable: () => Promise<void>;
  setLan: (enabled: boolean) => Promise<void>;
  setLanPassword: (
    action: 'refresh' | 'custom' | 'disable' | 'enable',
    value?: string,
  ) => Promise<void>;
  setLanIp: (ip: string) => Promise<void>;
  startTunnel: (disclaimerAccepted: boolean) => Promise<void>;
  stopTunnel: () => Promise<void>;
  setTunnelPassword: (action: 'refresh' | 'custom', value?: string) => Promise<void>;
}

async function waitForHealth(timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      await api.getHealth();
      return;
    } catch {
      await new Promise((resolve) => window.setTimeout(resolve, 400));
    }
  }
  throw new Error('服务重绑超时，请稍后刷新状态');
}

export function useRemoteStatus(enabled: boolean): RemoteState {
  const [status, setStatus] = useState<RemoteStatusSnapshot | null>(null);
  const [passwords, setPasswords] = useState<RemotePasswordsView | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rebinding, setRebinding] = useState(false);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refresh = useCallback(async () => {
    if (!enabled) return;
    setLoading(true);
    try {
      const [nextStatus, nextPasswords] = await Promise.all([
        api.getRemoteStatus(),
        api.getRemotePasswords().catch(() => null),
      ]);
      if (!mountedRef.current) return;
      setStatus(nextStatus);
      if (nextPasswords) setPasswords(nextPasswords);
      setError(null);
    } catch (err) {
      if (mountedRef.current) setError(err instanceof Error ? err.message : '加载远程状态失败');
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [enabled]);

  useEffect(() => {
    void refresh();
    if (!enabled) return;
    const timer = window.setInterval(() => void refresh(), 8000);
    return () => window.clearInterval(timer);
  }, [enabled, refresh]);

  const runToggle = useCallback(
    async (nextEnabled: boolean) => {
      setRebinding(true);
      try {
        if (nextEnabled) await api.enableRemote();
        else await api.disableRemote();
        await waitForHealth();
        await refresh();
      } catch (err) {
        setError(err instanceof Error ? err.message : '切换远程访问失败');
        throw err;
      } finally {
        if (mountedRef.current) setRebinding(false);
      }
    },
    [refresh],
  );

  const enable = useCallback(() => runToggle(true), [runToggle]);
  const disable = useCallback(() => runToggle(false), [runToggle]);

  const setLan = useCallback(
    async (next: boolean) => {
      await api.setRemoteLan(next);
      await refresh();
    },
    [refresh],
  );

  const setLanPassword = useCallback(
    async (action: 'refresh' | 'custom' | 'disable' | 'enable', value?: string) => {
      await api.setRemoteLanPassword(action, value);
      await refresh();
    },
    [refresh],
  );

  const setLanIp = useCallback(
    async (ip: string) => {
      await api.setRemoteLanIp(ip);
      await refresh();
    },
    [refresh],
  );

  const startTunnel = useCallback(
    async (disclaimerAccepted: boolean) => {
      await api.startRemoteTunnel(disclaimerAccepted);
      await refresh();
    },
    [refresh],
  );

  const stopTunnel = useCallback(async () => {
    await api.stopRemoteTunnel();
    await refresh();
  }, [refresh]);

  const setTunnelPassword = useCallback(
    async (action: 'refresh' | 'custom', value?: string) => {
      await api.setRemoteTunnelPassword(action, value);
      await refresh();
    },
    [refresh],
  );

  return {
    status,
    passwords,
    loading,
    error,
    rebinding,
    refresh,
    enable,
    disable,
    setLan,
    setLanPassword,
    setLanIp,
    startTunnel,
    stopTunnel,
    setTunnelPassword,
  };
}
