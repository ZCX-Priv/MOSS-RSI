// UI/WebUI/src/components/pages/overview/useUsage.ts
// 设置-概览「用量」数据 hook：按日期范围请求跨会话聚合（/api/usage/overview）。
// 热更新：订阅后端 WS usage.changed（tasks 目录变化 → 后端增量索引 → 广播）后静默重拉；
// 手动刷新走 ?fresh=1 等待后端重建完成，避免 5s 缓存返回旧值。

import { useCallback, useEffect, useRef, useState } from 'react';

import { api } from '../../../api/http';
import { wsClient } from '../../../api/ws';
import type { UsageOverview, UsageRange } from '../../../types/api';

export function useUsageOverview(range: UsageRange) {
  const [data, setData] = useState<UsageOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const load = useCallback(
    async (showLoading: boolean, fresh = false) => {
      const id = seq.current + 1;
      seq.current = id;
      if (showLoading) setLoading(true);
      try {
        const next = await api.getUsageOverview(range, { fresh });
        if (seq.current !== id) return;
        setData(next);
        setError(null);
      } catch (e) {
        if (seq.current !== id) return;
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (seq.current === id) setLoading(false);
      }
    },
    [range],
  );

  useEffect(() => {
    void load(true);
  }, [load]);

  // 热更新订阅：后端 tasks 目录热监控增量更新聚合后广播 usage.changed
  useEffect(() => {
    const unsubMsg = wsClient.onMessage((msg) => {
      if (msg.type !== 'usage.changed') return;
      // 后台标签不拉取（大响应无观看价值），回到前台时统一补拉
      if (document.hidden) return;
      void load(false);
    });
    // 断线重连后补拉，覆盖断线期间错过的事件（首次连接由 load(true) 负责）
    const unsubStatus = wsClient.onStatus((info) => {
      if (info.status === 'open' && info.restored) void load(false);
    });
    const onVisible = (): void => {
      if (!document.hidden) void load(false);
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      unsubMsg();
      unsubStatus();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [load]);

  return { data, loading, error, refresh: () => void load(false, true) } as const;
}
