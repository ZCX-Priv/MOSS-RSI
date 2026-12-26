// src/core/ui-environment.ts
// 多形态 UI 的单一事实源：环境能力判定、默认 UI 解析与显式 UI 路由。
// 纯逻辑 + 可注入探针，供后端 API、Electron 主进程、公开 CLI 分发器与单测共用。

import { existsSync } from 'node:fs';
import { join, resolve } from 'node:path';

export type UiKind = 'tui' | 'gui' | 'webui';

/** 未保存默认值或保存值不受支持时的回退优先级。 */
const UI_PRIORITY: readonly UiKind[] = ['gui', 'tui', 'webui'];

/** 指定启动不受支持 UI 时的唯一错误文案。 */
export const UI_UNSUPPORTED_ERROR = '错误：当前环境不支持该类型的UI';

const UI_COMMAND_TOKENS: Readonly<Record<string, UiKind>> = {
  tui: 'tui',
  gui: 'gui',
  webui: 'webui',
};

export interface UiCapabilities {
  cli: boolean;
  gui: boolean;
  supported: UiKind[];
}

export type UiRouteResult =
  | { kind: 'run'; ui: UiKind }
  | { kind: 'unsupported'; ui: UiKind; error: string }
  | { kind: 'no-environment'; error: string };

interface UiEnvironmentProbeOptions {
  platform?: NodeJS.Platform | 'other';
  env?: NodeJS.ProcessEnv;
  packageRoot?: string;
  hasShell?: () => boolean;
  hasGraphicalSession?: () => boolean;
  hasGuiRuntime?: () => boolean;
}

export function isUiKind(value: unknown): value is UiKind {
  return value === 'tui' || value === 'gui' || value === 'webui';
}

/** 仅识别空格子命令字面量（`moss tui` / `moss gui` / `moss webui`）。 */
export function parseUiCommandToken(token: string): UiKind | null {
  return UI_COMMAND_TOKENS[token] ?? null;
}

export function resolveSupportedUis(cli: boolean, gui: boolean): UiKind[] {
  if (cli && gui) return ['tui', 'gui', 'webui'];
  if (cli) return ['tui', 'webui'];
  if (gui) return ['gui', 'webui'];
  return [];
}

export function resolveEffectiveDefault(
  saved: UiKind | undefined,
  supported: readonly UiKind[],
): UiKind | null {
  if (saved && supported.includes(saved)) return saved;
  for (const candidate of UI_PRIORITY) {
    if (supported.includes(candidate)) return candidate;
  }
  return null;
}

export function routeUiIntent(input: {
  explicit?: UiKind | null;
  saved?: UiKind;
  capabilities: UiCapabilities;
}): UiRouteResult {
  const { explicit, saved, capabilities } = input;
  if (capabilities.supported.length === 0) {
    return {
      kind: 'no-environment',
      error: '错误：当前宿主环境既不支持 CLI 也不支持 GUI',
    };
  }
  if (explicit) {
    if (capabilities.supported.includes(explicit)) {
      return { kind: 'run', ui: explicit };
    }
    return { kind: 'unsupported', ui: explicit, error: UI_UNSUPPORTED_ERROR };
  }
  const effective = resolveEffectiveDefault(saved, capabilities.supported);
  if (!effective) {
    return {
      kind: 'no-environment',
      error: '错误：当前宿主环境既不支持 CLI 也不支持 GUI',
    };
  }
  return { kind: 'run', ui: effective };
}

function probeHasShell(platform: NodeJS.Platform | 'other', env: NodeJS.ProcessEnv): boolean {
  if (platform === 'win32') {
    const comspec = env.COMSPEC?.trim();
    if (comspec && existsSync(comspec)) return true;
    const systemRoot = env.SystemRoot?.trim() || env.windir?.trim();
    if (systemRoot) {
      if (existsSync(join(systemRoot, 'System32', 'cmd.exe'))) return true;
      if (existsSync(join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'))) {
        return true;
      }
    }
    return false;
  }
  if (platform === 'darwin' || platform === 'linux' || platform === 'android') {
    const shell = env.SHELL?.trim();
    if (shell) return true;
    return existsSync('/bin/sh') || existsSync('/bin/bash') || existsSync('/usr/bin/env');
  }
  return false;
}

function probeHasGraphicalSession(
  platform: NodeJS.Platform | 'other',
  env: NodeJS.ProcessEnv,
): boolean {
  if (platform === 'win32') {
    const session = env.SESSIONNAME?.trim().toLowerCase();
    return session !== 'services';
  }
  if (platform === 'darwin') return true;
  if (platform === 'linux') {
    return Boolean(env.DISPLAY?.trim() || env.WAYLAND_DISPLAY?.trim());
  }
  return false;
}

function probeHasGuiRuntime(
  platform: NodeJS.Platform | 'other',
  env: NodeJS.ProcessEnv,
  packageRoot: string,
): boolean {
  // Electron GUI 主进程拉起的后端子进程会注入 MOSS_GUI=1。
  if (env.MOSS_GUI === '1') return true;

  const explicitExe = env.MOSS_GUI_EXE?.trim();
  if (explicitExe && existsSync(explicitExe)) return true;

  const root = resolve(packageRoot);
  const devMain = join(root, 'electron-dist', 'main.cjs');
  const devElectron = join(root, 'node_modules', 'electron');
  if (existsSync(devMain) && existsSync(devElectron)) return true;

  // 打包态：后端位于 resources/moss，桌面可执行文件位于安装根。
  const installRoot = resolve(root, '..', '..');
  if (platform === 'win32') {
    if (existsSync(join(installRoot, 'MOSS.exe'))) return true;
  } else if (platform === 'darwin') {
    if (existsSync(join(installRoot, 'MacOS', 'MOSS'))) return true;
  } else if (platform === 'linux') {
    if (existsSync(join(installRoot, 'moss'))) return true;
  }
  return false;
}

export function detectHostUiCapabilities(options: UiEnvironmentProbeOptions = {}): UiCapabilities {
  const platform = options.platform ?? process.platform;
  const env = options.env ?? process.env;
  const packageRoot = options.packageRoot ?? process.cwd();

  const cli = options.hasShell ? options.hasShell() : probeHasShell(platform, env);
  const graphicalSession = options.hasGraphicalSession
    ? options.hasGraphicalSession()
    : probeHasGraphicalSession(platform, env);
  const guiRuntime = options.hasGuiRuntime
    ? options.hasGuiRuntime()
    : probeHasGuiRuntime(platform, env, packageRoot);
  const gui = graphicalSession && guiRuntime;

  return { cli, gui, supported: resolveSupportedUis(cli, gui) };
}
