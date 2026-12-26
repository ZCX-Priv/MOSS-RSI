// UI/ServerUI/src/App.tsx
import { useCallback, useEffect, useState } from 'react';

import { AppShell } from './components/layout/AppShell';
import type { AppView } from './components/layout/Sidebar';
import { OverviewPage } from './components/overview/OverviewPage';
import { SettingsPage } from './components/settings/SettingsPage';
import { useConfig } from './hooks/useConfig';
import { useOverviewData } from './hooks/useOverviewData';
import { useServiceStatus } from './hooks/useServiceStatus';
import { type ThemeMode, useTheme } from './hooks/useTheme';

function parseViewFromHash(): AppView {
  return window.location.hash.replace(/^#\/?/, '').startsWith('settings') ? 'settings' : 'overview';
}

const NEXT_THEME: Record<ThemeMode, ThemeMode> = {
  light: 'dark',
  dark: 'system',
  system: 'light',
};

export function App() {
  const theme = useTheme();
  const service = useServiceStatus();
  const overview = useOverviewData(service.ready, service.origin);
  const configState = useConfig(service.ready);
  const [view, setView] = useState<AppView>(parseViewFromHash);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    const onHashChange = (): void => setView(parseViewFromHash());
    window.addEventListener('hashchange', onHashChange);
    if (!window.location.hash) window.location.hash = '#/overview';
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  const navigate = useCallback((next: AppView) => {
    window.location.hash = next === 'settings' ? '#/settings' : '#/overview';
    setView(next);
  }, []);

  const handleRefresh = useCallback(async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      if (view === 'overview') {
        await overview.refresh(true);
      } else {
        await configState.reload();
      }
    } finally {
      setRefreshing(false);
    }
  }, [configState, overview, refreshing, view]);

  const version = overview.version?.version ?? service.info?.version ?? '—';

  return (
    <AppShell
      view={view}
      onNavigate={navigate}
      ready={service.ready}
      busyAction={service.busyAction}
      version={version}
      themeMode={theme.mode}
      onCycleTheme={(origin) => theme.setMode(NEXT_THEME[theme.mode], origin)}
      onRefresh={() => void handleRefresh()}
      refreshing={refreshing}
    >
      {view === 'overview' ? (
        <OverviewPage
          service={service}
          data={overview}
          refreshing={refreshing}
          onRefresh={() => void handleRefresh()}
          onNavigate={navigate}
        />
      ) : (
        <SettingsPage
          config={configState.config}
          loading={configState.loading}
          saving={configState.saving}
          error={configState.error}
          serviceReady={service.ready}
          theme={theme}
          reload={configState.reload}
          savePatch={configState.savePatch}
        />
      )}
    </AppShell>
  );
}
