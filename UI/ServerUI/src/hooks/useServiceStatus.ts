// UI/ServerUI/src/hooks/useServiceStatus.ts
import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '../api/client';
import {
  type BackendStatusPayload,
  canControlService,
  serverUiBridge,
  type ServerUiInfo,
} from '../bridge/server-ui-bridge';
import { useToast } from '../components/ui/Toast';

export type ServiceBusyAction = 'start' | 'stop' | 'restart' | null;

export interface ServiceStatusState {
  info: ServerUiInfo | null;
  ready: boolean;
  origin: string;
  owned: boolean;
  pid: number | null;
  port: number;
  busyAction: ServiceBusyAction;
  canControl: boolean;
  start: () => Promise<void>;
  stop: () => Promise<void>;
  restart: () => Promise<void>;
  refreshInfo: () => void;
}

function fallbackOrigin(): string {
  return typeof window !== 'undefined' ? window.location.origin : 'http://127.0.0.1:7766';
}

export function useServiceStatus(): ServiceStatusState {
  const toast = useToast();
  const [info, setInfo] = useState<ServerUiInfo | null>(() => {
    if (!serverUiBridge) return null;
    try {
      return serverUiBridge.getInfo();
    } catch {
      return null;
    }
  });
  const [browserReady, setBrowserReady] = useState(false);
  const [busyAction, setBusyAction] = useState<ServiceBusyAction>(null);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const refreshInfo = useCallback(() => {
    if (!serverUiBridge) return;
    try {
      const next = serverUiBridge.getInfo();
      if (mountedRef.current) setInfo(next);
    } catch {
      // 忽略读取失败
    }
  }, []);

  // 浏览器模式：无 preload 桥，用 /api/health 探活
  useEffect(() => {
    if (serverUiBridge) return;
    let cancelled = false;
    const check = async (): Promise<void> => {
      try {
        await api.getHealth();
        if (!cancelled) setBrowserReady(true);
      } catch {
        if (!cancelled) setBrowserReady(false);
      }
    };
    void check();
    const timer = window.setInterval(() => void check(), 5000);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, []);

  // Electron：订阅主进程后端状态推送
  useEffect(() => {
    const bridge = serverUiBridge;
    if (!bridge) return;
    const unsubscribe = bridge.onBackendStatus((payload: BackendStatusPayload) => {
      try {
        const next = bridge.getInfo();
        if (mountedRef.current) setInfo(next);
      } catch {
        // 忽略
      }
      void payload;
    });
    return unsubscribe;
  }, []);

  const applyResult = useCallback(
    (
      result: { ok: boolean; error?: string; info: ServerUiInfo | null },
      okMessage: string,
      failMessage: string,
    ): boolean => {
      if (result.info && mountedRef.current) setInfo(result.info);
      else refreshInfo();
      if (result.ok) {
        toast.success(okMessage);
        return true;
      }
      toast.error(result.error ?? failMessage);
      return false;
    },
    [refreshInfo, toast],
  );

  const start = useCallback(async () => {
    if (!serverUiBridge) {
      toast.warning('请在桌面端 ServerUI 中启动服务');
      return;
    }
    if (busyAction) return;
    setBusyAction('start');
    try {
      const result = await serverUiBridge.startService();
      applyResult(result, '服务已启动', '服务启动失败');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '服务启动失败');
    } finally {
      if (mountedRef.current) setBusyAction(null);
    }
  }, [applyResult, busyAction, toast]);

  const stop = useCallback(async () => {
    if (!serverUiBridge) {
      toast.warning('请在桌面端 ServerUI 中停止服务');
      return;
    }
    if (busyAction) return;
    setBusyAction('stop');
    try {
      const result = await serverUiBridge.stopService();
      applyResult(result, '服务已停止', '服务停止失败');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '服务停止失败');
    } finally {
      if (mountedRef.current) setBusyAction(null);
    }
  }, [applyResult, busyAction, toast]);

  const restart = useCallback(async () => {
    if (!serverUiBridge) {
      toast.warning('请在桌面端 ServerUI 中重启服务');
      return;
    }
    if (busyAction) return;
    setBusyAction('restart');
    try {
      const result = await serverUiBridge.restartService();
      applyResult(result, '服务已重启', '服务重启失败');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '服务重启失败');
    } finally {
      if (mountedRef.current) setBusyAction(null);
    }
  }, [applyResult, busyAction, toast]);

  const ready = serverUiBridge ? (info?.backendReady ?? false) : browserReady;
  const origin = info?.backendOrigin ?? fallbackOrigin();
  const port =
    info?.backendPort ??
    (() => {
      try {
        return Number(new URL(origin).port) || 80;
      } catch {
        return 7766;
      }
    })();

  return {
    info,
    ready,
    origin,
    owned: info?.backendOwned ?? false,
    pid: info?.backendPid ?? null,
    port,
    busyAction,
    canControl: canControlService,
    start,
    stop,
    restart,
    refreshInfo,
  };
}
