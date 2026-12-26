// electron/gui/cli-registration.ts
// Electron 侧 CLI 注册适配器：复用 src/cli/cli-registration 的跨平台注册实现。

import {
  registerShellCommands,
  type ShellRegistrationResult,
} from '../../src/cli/cli-registration';

interface CliRegistrationOptions {
  isPackaged: boolean;
  bunPath: string | null;
  mossJsPath: string;
  electronExe: string;
  appRoot: string;
  /** 开发态：Electron 入口文件（electron-dist/main.cjs）；打包态为空。 */
  appMain?: string;
  iconPath?: string;
}

export type CliRegistrationResult = ShellRegistrationResult;

export function ensureCliRegistered(options: CliRegistrationOptions): CliRegistrationResult {
  if (!options.bunPath) {
    return {
      ok: false,
      shimPath: null,
      pathUpdated: false,
      message: '未找到 Bun 运行时，无法注册 moss 命令',
    };
  }
  return registerShellCommands({
    mossJsPath: options.mossJsPath,
    bunPath: options.bunPath,
    electronExe: options.electronExe,
    appRoot: options.appRoot,
    ...(options.appMain ? { appMain: options.appMain } : {}),
    ...(options.iconPath ? { iconPath: options.iconPath } : {}),
    isPackaged: options.isPackaged,
  });
}
