// UI/ServerUI/src/components/settings/types.ts
import type { ResolvedTheme, ThemeMode } from '../../hooks/useTheme';
import type { AppConfig, ConfigPatch } from '../../types/api';

export interface SettingsTheme {
  mode: ThemeMode;
  resolved: ResolvedTheme;
  setMode: (mode: ThemeMode) => void;
}

export interface SettingsSectionProps {
  config: AppConfig;
  savePatch: (patch: ConfigPatch) => Promise<AppConfig>;
  saving: boolean;
  serviceReady: boolean;
  theme: SettingsTheme;
  onDirtyChange: (dirty: boolean) => void;
}
