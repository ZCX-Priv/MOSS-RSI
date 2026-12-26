// UI/WebUI/src/hooks/useUiPreference.ts
// 默认 UI 配置 hook：读取宿主机能力矩阵，只暴露当前环境支持的 UI。

import { useCallback, useEffect, useState } from 'react';

import { api } from '../api/http';
import type { AppConfig, UiKind } from '../types/api';

const UI_PRIORITY: readonly UiKind[] = ['gui', 'tui', 'webui'];

function resolveEffective(saved: UiKind | undefined, supported: readonly UiKind[]): UiKind | null {
  if (saved && supported.includes(saved)) return saved;
  for (const kind of UI_PRIORITY) {
    if (supported.includes(kind)) return kind;
  }
  return null;
}

export function useUiPreference(
  appConfig: AppConfig | null,
  updateAppConfig: (patch: Partial<AppConfig>) => Promise<unknown>,
) {
  const [supported, setSupported] = useState<UiKind[]>([]);
  const [capabilityDefault, setCapabilityDefault] = useState<UiKind | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    void api
      .getUiCapabilities()
      .then((caps) => {
        if (cancelled) return;
        setSupported(caps.supported);
        setCapabilityDefault(caps.defaultUi);
        setLoading(false);
      })
      .catch(() => {
        if (cancelled) return;
        setSupported([]);
        setCapabilityDefault(null);
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const saved = appConfig?.ui?.default;
  const effectiveDefault = resolveEffective(saved, supported) ?? capabilityDefault;

  const saveDefaultUi = useCallback(
    async (kind: UiKind) => {
      if (!supported.includes(kind)) return;
      await updateAppConfig({ ui: { default: kind } });
    },
    [supported, updateAppConfig],
  );

  return {
    supported,
    value: effectiveDefault && supported.includes(effectiveDefault) ? effectiveDefault : null,
    loading,
    saveDefaultUi,
  };
}
