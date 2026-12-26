// electron/gui/paths.ts
// GUI 路径解析：打包态 / 开发态统一入口。

import { createHash } from 'node:crypto';
import { existsSync, renameSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';

export interface GuiPaths {
  dataDir: string;
  guiDir: string;
  profileDir: string;
  backendRoot: string;
  mainEntry: string;
  mossJsPath: string;
  bunPath: string | null;
  pidFile: string;
  guiStateFile: string;
  windowStateFile: string;
  logFile: string;
  logsDir: string;
  assetDir: string;
  isPackaged: boolean;
  appRoot: string;
  devRoot: string;
  version: string;
}

interface ResolvePathsOptions {
  isPackaged: boolean;
  resourcesPath?: string;
  devRoot?: string;
  version: string;
  dataDir?: string;
}

function resolveDataDir(override?: string): string {
  const fromOption = override?.trim();
  if (fromOption) return resolve(fromOption);
  const fromEnv = process.env.MOSS_DATA_DIR?.trim();
  if (fromEnv) return resolve(fromEnv);
  return join(homedir(), '.moss');
}

function resolveBunPath(packagedRuntimeDir: string | null): string | null {
  const exe = process.platform === 'win32' ? 'bun.exe' : 'bun';
  const candidates: string[] = [];

  const explicit = process.env.MOSS_BUN_BINARY?.trim();
  if (explicit) candidates.push(resolve(explicit));

  if (packagedRuntimeDir) candidates.push(join(packagedRuntimeDir, exe));

  if (process.versions.bun && process.execPath) candidates.push(process.execPath);

  if (process.env.BUN_INSTALL) candidates.push(join(process.env.BUN_INSTALL, 'bin', exe));
  candidates.push(join(homedir(), '.bun', 'bin', exe));

  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    candidates.push(join(dir, exe));
    candidates.push(join(dir, 'node_modules', 'bun', 'bin', exe));
  }

  if (process.platform === 'win32') {
    const appData = process.env.APPDATA;
    if (appData) {
      candidates.push(join(appData, 'npm', 'node_modules', 'bun', 'bin', exe));
      candidates.push(join(appData, 'npm', 'node_modules', '@oven', 'bun', 'bin', exe));
    }
  }

  for (const candidate of candidates) {
    try {
      if (existsSync(candidate)) return candidate;
    } catch {
      // 继续下一个候选
    }
  }
  return null;
}

/**
 * 兼容旧版桌面命名布局：~/.moss/desktop → ~/.moss/gui，
 * 并清理旧的运行态状态文件 ~/.moss/desktop.json（ControlServer 启动后会重写 ~/.moss/gui.json）。
 * 迁移失败不阻塞启动（保留旧目录，后续按新路径继续运行）。
 */
export function migrateLegacyGuiLayout(dataDir: string): void {
  try {
    const legacyDir = join(dataDir, 'desktop');
    const guiDir = join(dataDir, 'gui');
    if (existsSync(legacyDir) && !existsSync(guiDir)) {
      renameSync(legacyDir, guiDir);
    }
  } catch {
    // 迁移失败（跨设备/占用等）：保留旧目录，不阻塞启动
  }
  try {
    const legacyState = join(dataDir, 'desktop.json');
    if (existsSync(legacyState)) {
      rmSync(legacyState, { force: true });
    }
  } catch {
    // 旧状态文件清理失败不影响运行
  }
}

export function resolveGuiPaths(options: ResolvePathsOptions): GuiPaths {
  const devRoot = options.devRoot ?? resolve(__dirname, '..');
  const dataDir = resolveDataDir(options.dataDir);
  const guiDir = join(dataDir, 'gui');
  const profileDir = join(guiDir, 'profile');

  const backendRoot = options.isPackaged ? join(options.resourcesPath ?? '', 'moss') : devRoot;

  const assetDir = options.isPackaged
    ? join(options.resourcesPath ?? '', 'assets')
    : join(devRoot, 'electron', 'assets');

  return {
    dataDir,
    guiDir,
    profileDir,
    backendRoot,
    mainEntry: join(backendRoot, 'dist', 'main.js'),
    mossJsPath: join(backendRoot, 'bin', 'moss.js'),
    bunPath: resolveBunPath(
      options.isPackaged ? join(options.resourcesPath ?? '', 'runtime') : null,
    ),
    pidFile: join(dataDir, 'moss.pid'),
    guiStateFile: join(dataDir, 'gui.json'),
    windowStateFile: join(guiDir, 'window-state.json'),
    logFile: join(dataDir, 'logs', 'gui.log'),
    logsDir: join(dataDir, 'logs'),
    assetDir,
    isPackaged: options.isPackaged,
    appRoot: options.isPackaged ? process.execPath : devRoot,
    devRoot,
    version: options.version,
  };
}

/** 控制通道地址：Windows 命名管道 / POSIX UDS。 */
export function resolveControlPipePath(dataDir: string): string {
  const hash = createHash('sha1').update(dataDir).digest('hex').slice(0, 12);
  if (process.platform === 'win32') {
    return `\\\\.\\pipe\\moss-gui-${hash}`;
  }
  const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
  return join(tmpdir(), `moss-gui-${uid}-${hash}.sock`);
}
