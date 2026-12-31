// electron/installer-ui/main.ts
// 安装/卸载自绘界面 Electron 主进程：
// - 从 asar 内 installer-ui/index.html 加载无边框透明窗口；
// - 通过 IPC 收集用户选项，拉起 NSIS worker（setup.exe --moss-worker / Uninstall MOSS.exe --moss-uninstall-worker）；
// - 轮询 ASCII 进度文件并推送进度/终态给渲染进程；
// - 退出时清理临时工作目录（延迟 PowerShell，避免删除运行中的自身目录失败）。

import { type ChildProcess, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statfsSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import {
  app,
  BrowserWindow,
  type BrowserWindowConstructorOptions,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  screen,
  Tray,
} from 'electron';

import {
  type BootstrapInfo,
  buildCleanupArgs,
  buildInstallWorkerArgs,
  buildUninstallWorkerArgs,
  checkDiskSpace,
  computeUiMetrics,
  detectSetupMode,
  displayDir,
  type FinishedPayload,
  isRetryableError,
  isRunningPhase,
  isTerminalProgress,
  normalizeDir,
  parsePayloadReady,
  parseProgress,
  parseSetupArgs,
  type ProgressPayload,
  type ProgressState,
  type SetupMode,
  type SetupRunPhase,
  shouldConfirmBeforeClose,
  shouldHideToTray,
  type StartInstallRequest,
  type StartInstallResponse,
  type StartUninstallRequest,
  type StartUninstallResponse,
  validateInstallOptions,
  verifyInstallDirFiles,
} from './core';

// ---------------------------------------------------------------------------
// 启动参数与早期路径设置（必须在 app ready 之前）
// ---------------------------------------------------------------------------

const argv = process.argv;
const mode: SetupMode = detectSetupMode(argv) ?? 'install';
const params = parseSetupArgs(argv).params;

const defaultWorkDir =
  mode === 'uninstall' ? join(tmpdir(), 'MOSS-Uninstall-UI') : join(tmpdir(), 'MOSS-Install');
const workDir = normalizeDir(params['work-dir'] ?? defaultWorkDir);
const profileDir = join(workDir, 'profile');
const uiDir = dirname(process.execPath);

const setupPath = params['setup'] ?? '';
const uninstallerPath = params['uninstaller'] ?? '';
const progressFileParam = params['progress'] ?? '';
const exitFile = params['exit-file'] ?? join(workDir, 'ui-exit.flag');
const payloadPath = join(workDir, 'payload.7z');
const payloadReadyFile = join(workDir, 'payload.ready');
const touchedFlagFile = join(workDir, 'target-touched.flag');
const uninstallPidFile = join(workDir, 'uninstall-worker.pid');
const installDirDefault =
  params['install-dir'] ?? join(process.env.ProgramFiles ?? 'C:\\Program Files', 'MOSS');
const dataDirDefault = params['data-dir'] ?? join(homedir(), '.moss');
const uninstallDir = params['dir'] ?? '';
const uninstallDataDir = params['data-dir'] ?? join(homedir(), '.moss');
const uninstallDataEnv = params['data-env'] === '1';
const existingInstall = params['existing'] === '1';
const dataLocked = params['data-locked'] === '1';
const shortcutDefaults = {
  desktop: params['shortcut-desktop'] !== '0',
  startMenu: params['shortcut-startmenu'] !== '0',
  taskbar: params['shortcut-taskbar'] !== '0',
};

try {
  mkdirSync(profileDir, { recursive: true });
  app.setPath('userData', profileDir);
  app.setPath('sessionData', profileDir);
} catch {
  // 路径设置失败时沿用 Electron 默认目录
}

let licenseText = '';
try {
  licenseText = readFileSync(join(__dirname, '..', 'installer-ui', 'LICENSE.txt'), 'utf8');
} catch {
  licenseText = '';
}

// ---------------------------------------------------------------------------
// 运行状态
// ---------------------------------------------------------------------------

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let runPhase: SetupRunPhase = 'idle';
let finishedSent = false;
let progressFile = progressFileParam || join(workDir, 'progress.txt');
let pollTimer: ReturnType<typeof setInterval> | null = null;
let watchdogTimer: ReturnType<typeof setInterval> | null = null;
let workerChild: ChildProcess | null = null;
let prefetchChild: ChildProcess | null = null;
let lastProgress: ProgressState | null = null;
let sawAnyProgress = false;
let runStartedAt = 0;
let installedDir = '';
let cleanedUp = false;
let allowClose = false;

function send(channel: string, payload: unknown): void {
  if (win && !win.isDestroyed()) {
    win.webContents.send(channel, payload);
  }
}

function stopTimers(): void {
  if (pollTimer) {
    clearInterval(pollTimer);
    pollTimer = null;
  }
  if (watchdogTimer) {
    clearInterval(watchdogTimer);
    watchdogTimer = null;
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function showWindow(): void {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

function createTray(): boolean {
  if (tray) return true;
  const iconPath = [
    join(__dirname, '..', 'assets', 'tray-32.png'),
    join(__dirname, '..', 'assets', 'icon.png'),
  ].find((item) => existsSync(item));
  if (!iconPath) return false;
  try {
    const icon = nativeImage.createFromPath(iconPath);
    if (icon.isEmpty()) return false;
    tray = new Tray(icon);
    tray.setToolTip(mode === 'uninstall' ? 'MOSS 卸载程序' : 'MOSS 安装程序');
    tray.setContextMenu(
      Menu.buildFromTemplate([
        { label: '显示主界面', click: () => showWindow() },
        {
          label: mode === 'uninstall' ? '取消卸载' : '取消安装',
          click: () => {
            if (runPhase === 'running') {
              showWindow();
              send('moss-setup:request-cancel-confirm', null);
              return;
            }
            void cancelRun();
          },
        },
      ]),
    );
    tray.on('click', () => showWindow());
    tray.on('double-click', () => showWindow());
    return true;
  } catch {
    tray = null;
    return false;
  }
}

function destroyTray(): void {
  if (!tray) return;
  tray.destroy();
  tray = null;
}

function hideToTray(): void {
  if (!createTray()) return;
  if (win && !win.isDestroyed()) win.hide();
}

function killProcessTree(child: ChildProcess | null): void {
  if (!child || child.exitCode !== null || !child.pid) return;
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.unref();
    } catch {
      try {
        child.kill();
      } catch {
        // 忽略终止失败
      }
    }
    return;
  }
  try {
    child.kill('SIGKILL');
  } catch {
    // 忽略终止失败
  }
}

function waitForChildExit(child: ChildProcess | null, timeoutMs: number): Promise<void> {
  if (!child || child.exitCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    let settled = false;
    const finish = (): void => {
      if (settled) return;
      settled = true;
      resolve();
    };
    const timer = setTimeout(finish, timeoutMs);
    child.once('exit', () => {
      clearTimeout(timer);
      finish();
    });
    child.once('error', () => {
      clearTimeout(timer);
      finish();
    });
  });
}

function runCleanup(installDir: string, touched: boolean): Promise<void> {
  const cleanupFallback = (): void => {
    if (touched && installDir) {
      try {
        rmSync(installDir, { recursive: true, force: true });
      } catch {
        // 忽略清理失败
      }
    }
  };
  if (!setupPath || !existsSync(setupPath)) {
    cleanupFallback();
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    try {
      const child = spawn(setupPath, buildCleanupArgs({ workDir, installDir, touched }), {
        cwd: dirname(setupPath),
        windowsHide: true,
        stdio: 'ignore',
      });
      const timer = setTimeout(() => {
        killProcessTree(child);
        resolve();
      }, 60_000);
      child.once('exit', () => {
        clearTimeout(timer);
        resolve();
      });
      child.once('error', () => {
        clearTimeout(timer);
        resolve();
      });
    } catch {
      cleanupFallback();
      resolve();
    }
  });
}

function payloadReadyValid(): boolean {
  try {
    if (!existsSync(payloadPath) || !existsSync(payloadReadyFile)) return false;
    const expected = parsePayloadReady(readFileSync(payloadReadyFile, 'utf8'));
    if (expected === null) return false;
    return statSync(payloadPath).size === expected;
  } catch {
    return false;
  }
}

function readUninstallWorkerPid(): number | null {
  try {
    const raw = readFileSync(uninstallPidFile, 'utf8').trim();
    if (!/^\d+$/.test(raw)) return null;
    const pid = Number.parseInt(raw, 10);
    return pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

function killPidTree(pid: number): void {
  if (!pid) return;
  if (process.platform === 'win32') {
    try {
      const killer = spawn('taskkill', ['/PID', String(pid), '/T', '/F'], {
        windowsHide: true,
        stdio: 'ignore',
      });
      killer.unref();
    } catch {
      // 忽略终止失败
    }
    return;
  }
  try {
    process.kill(pid, 'SIGKILL');
  } catch {
    // 忽略终止失败
  }
}

async function cancelRun(): Promise<void> {
  if (runPhase !== 'running') return;
  const latest = readProgressState();
  if (latest && isTerminalProgress(latest)) {
    if (latest.error) {
      finishRun({
        ok: false,
        error: latest.error,
        retryable: mode === 'install' && isRetryableError(latest.error),
      });
    } else {
      finishRun({ ok: true, installDir: installedDir });
    }
    return;
  }
  runPhase = 'canceling';
  stopTimers();
  const worker = workerChild;
  workerChild = null;
  killProcessTree(worker);
  await waitForChildExit(worker, 5000);
  if (prefetchChild) {
    killProcessTree(prefetchChild);
    prefetchChild = null;
  }
  if (mode === 'uninstall') {
    const workerPid = readUninstallWorkerPid();
    if (workerPid) {
      killPidTree(workerPid);
      await delay(800);
    }
  }
  if (mode === 'install') {
    const touched = existsSync(touchedFlagFile);
    const targetDir = installedDir || normalizeDir(installDirDefault);
    await runCleanup(targetDir, touched);
    if (touched && targetDir && existsSync(targetDir)) {
      try {
        rmSync(targetDir, { recursive: true, force: true });
      } catch {
        // 忽略兜底清理失败
      }
    }
  }
  destroyTray();
  app.quit();
}

function startPrefetch(): void {
  if (mode !== 'install' || !setupPath || !existsSync(setupPath)) return;
  if (payloadReadyValid()) return;
  if (prefetchChild) return;
  try {
    rmSync(payloadReadyFile, { force: true });
    const child = spawn(setupPath, ['/S', '--moss-prefetch', `--moss-work-dir=${workDir}`], {
      cwd: dirname(setupPath),
      windowsHide: true,
      stdio: 'ignore',
    });
    prefetchChild = child;
    child.once('exit', () => {
      if (prefetchChild === child) prefetchChild = null;
    });
    child.once('error', () => {
      if (prefetchChild === child) prefetchChild = null;
    });
  } catch {
    prefetchChild = null;
  }
}

async function ensurePayloadReady(): Promise<boolean> {
  if (payloadReadyValid()) return true;
  startPrefetch();
  const deadline = Date.now() + 300_000;
  while (Date.now() < deadline) {
    if (payloadReadyValid()) return true;
    if (!prefetchChild) break;
    await delay(150);
  }
  if (prefetchChild) {
    killProcessTree(prefetchChild);
    prefetchChild = null;
  }
  return payloadReadyValid();
}

function emitProgress(state: ProgressState): void {
  const payload: ProgressPayload = {
    percent: state.percent,
    stage: state.stage,
    ...(state.error ? { error: state.error } : {}),
  };
  send('moss-setup:progress', payload);
}

function finishRun(payload: FinishedPayload): void {
  if (finishedSent) return;
  if (runPhase === 'canceling') return;
  finishedSent = true;
  stopTimers();
  if (payload.ok) {
    runPhase = 'done';
  } else {
    runPhase = 'error';
  }
  showWindow();
  destroyTray();
  send('moss-setup:finished', payload);
}

function resetRun(): void {
  stopTimers();
  finishedSent = false;
  lastProgress = null;
  sawAnyProgress = false;
  runPhase = 'idle';
  workerChild = null;
}

function readProgressState(): ProgressState | null {
  try {
    return parseProgress(readFileSync(progressFile, 'utf8'));
  } catch {
    return null;
  }
}

function pollOnce(): void {
  if (finishedSent || runPhase !== 'running') return;
  const state = readProgressState();
  if (!state) return;
  sawAnyProgress = true;
  if (state.error) {
    emitProgress(state);
    finishRun({
      ok: false,
      error: state.error,
      retryable: mode === 'install' && isRetryableError(state.error),
    });
    return;
  }
  if (!lastProgress || state.percent > lastProgress.percent || state.stage !== lastProgress.stage) {
    lastProgress = state;
    emitProgress(state);
  }
  if (isTerminalProgress(state)) {
    finishRun({ ok: true, installDir: installedDir });
  }
}

function startPolling(): void {
  runStartedAt = Date.now();
  pollTimer = setInterval(pollOnce, 100);
  watchdogTimer = setInterval(() => {
    if (finishedSent || runPhase !== 'running') return;
    const elapsed = Date.now() - runStartedAt;
    if (mode === 'uninstall') {
      if (!sawAnyProgress && elapsed > 10_000) {
        finishRun({ ok: false, error: 'start', retryable: false });
        return;
      }
      if (elapsed > 180_000) {
        finishRun({ ok: false, error: 'timeout', retryable: false });
      }
      return;
    }
    if (elapsed > 900_000) {
      finishRun({ ok: false, error: 'timeout', retryable: false });
    }
  }, 250);
}

function mapStageToError(stage: string | undefined): string {
  if (stage === 'uninstaller' || stage === 'registry' || stage === 'shortcuts') return stage;
  if (stage === 'files' || stage === 'extract' || stage === 'data-dir') return 'files';
  return 'unknown';
}

async function handleWorkerExit(child: ChildProcess, code: number | null): Promise<void> {
  if (workerChild !== child || finishedSent || runPhase !== 'running') return;
  for (let i = 0; i < 20; i += 1) {
    const state = readProgressState();
    if (state?.error) {
      finishRun({ ok: false, error: state.error, retryable: isRetryableError(state.error) });
      return;
    }
    if (isTerminalProgress(state)) {
      finishRun({ ok: true, installDir: installedDir });
      return;
    }
    await delay(100);
  }
  if (finishedSent || runPhase !== 'running') return;
  if (code === 0 && verifyInstallDirFiles(installedDir, existsSync)) {
    finishRun({ ok: true, installDir: installedDir });
    return;
  }
  const errorCode = mapStageToError(lastProgress?.stage);
  finishRun({ ok: false, error: errorCode, retryable: true });
}

// ---------------------------------------------------------------------------
// 目录清理（退出后延迟删除 workDir）
// ---------------------------------------------------------------------------

function scheduleDirRemoval(dir: string): void {
  if (!dir) return;
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
  const psPath = join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const exe = existsSync(psPath) ? psPath : 'powershell.exe';
  const escaped = dir.replace(/'/g, "''");
  const script = [
    'Start-Sleep -Milliseconds 800',
    `$target = '${escaped}'`,
    'for ($i = 0; $i -lt 20; $i++) {',
    '  if (-not (Test-Path -LiteralPath $target)) { break }',
    '  try { Remove-Item -LiteralPath $target -Recurse -Force -ErrorAction SilentlyContinue } catch {}',
    '  if (-not (Test-Path -LiteralPath $target)) { break }',
    '  Start-Sleep -Milliseconds 300',
    '}',
  ].join('\n');
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  try {
    const child = spawn(
      exe,
      ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-EncodedCommand', encoded],
      { detached: true, stdio: 'ignore', windowsHide: true },
    );
    child.unref();
  } catch {
    // 清理失败不影响主流程
  }
}

function cleanupOnExit(): void {
  if (cleanedUp) return;
  cleanedUp = true;
  stopTimers();
  if (prefetchChild) {
    killProcessTree(prefetchChild);
    prefetchChild = null;
  }
  if (
    workerChild &&
    workerChild.exitCode === null &&
    (runPhase === 'done' || runPhase === 'error' || runPhase === 'canceling')
  ) {
    killProcessTree(workerChild);
    workerChild = null;
  }
  destroyTray();
  if (mode === 'uninstall') {
    try {
      writeFileSync(exitFile, '1', 'utf8');
    } catch {
      // 忽略
    }
  }
  for (const target of [
    progressFile,
    uninstallPidFile,
    payloadReadyFile,
    payloadPath,
    touchedFlagFile,
    join(workDir, 'stage'),
  ]) {
    try {
      rmSync(target, { recursive: true, force: true });
    } catch {
      // 忽略
    }
  }
  scheduleDirRemoval(workDir);
}

// ---------------------------------------------------------------------------
// IPC
// ---------------------------------------------------------------------------

function buildBootstrap(): BootstrapInfo {
  return {
    mode,
    version: app.getVersion(),
    archLabel: process.arch === 'x64' ? '64 位' : process.arch,
    licenseText,
    install: {
      installDir: displayDir(installDirDefault),
      dataDir: displayDir(dataDirDefault),
      defaultDataDir: displayDir(join(homedir(), '.moss')),
      existing: existingInstall,
      dataLocked,
      shortcuts: { ...shortcutDefaults },
    },
    uninstall: {
      installDir: displayDir(uninstallDir),
      dataDir: displayDir(uninstallDataDir),
      dataEnv: uninstallDataEnv,
    },
  };
}

function registerIpc(): void {
  ipcMain.handle('moss-setup:bootstrap', () => buildBootstrap());

  ipcMain.handle('moss-setup:pick-folder', async (_event, kind: unknown, current: unknown) => {
    if (!win) return null;
    const title = kind === 'data' ? '选择数据存储位置' : '选择安装位置';
    const currentStr = typeof current === 'string' ? current : '';
    const defaultPath = /^[A-Za-z]:\\/.test(normalizeDir(currentStr))
      ? normalizeDir(currentStr)
      : undefined;
    const result = await dialog.showOpenDialog(win, {
      title,
      ...(defaultPath ? { defaultPath } : {}),
      properties: ['openDirectory', 'createDirectory'],
      buttonLabel: '选择文件夹',
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  ipcMain.handle(
    'moss-setup:start-install',
    async (_event, raw: unknown): Promise<StartInstallResponse> => {
      if (mode !== 'install') return { ok: false, message: '当前不是安装模式' };
      if (runPhase === 'running') return { ok: false, message: '安装正在进行中' };
      if (runPhase === 'done') return { ok: false, message: '安装已完成' };
      if (!raw || typeof raw !== 'object') return { ok: false, message: '参数无效' };
      const rec = raw as Record<string, unknown>;
      const request: StartInstallRequest = {
        installDir: typeof rec.installDir === 'string' ? rec.installDir : '',
        dataDir: typeof rec.dataDir === 'string' ? rec.dataDir : '',
        desktop: rec.desktop === true,
        startMenu: rec.startMenu === true,
        taskbar: rec.taskbar === true,
      };
      const validation = validateInstallOptions(
        {
          installDir: request.installDir,
          dataDir: request.dataDir,
          desktop: request.desktop,
          startMenu: request.startMenu,
          taskbar: request.taskbar,
        },
        { dataLocked, lockedDataDir: dataDirDefault },
      );
      if (!validation.ok) {
        return { ok: false, field: validation.field, message: validation.message };
      }
      const diskSpace = checkDiskSpace(validation.installDir, tmpdir(), (p) => statfsSync(p));
      if (!diskSpace.ok) {
        return { ok: false, field: 'installDir', message: diskSpace.message };
      }
      if (!setupPath || !existsSync(setupPath)) {
        return { ok: false, message: '找不到安装程序文件，请重新运行安装包' };
      }

      resetRun();
      installedDir = validation.installDir;
      progressFile = join(workDir, 'progress.txt');
      try {
        rmSync(touchedFlagFile, { force: true });
        rmSync(progressFile, { force: true });
        writeFileSync(progressFile, '0|prepare\n', 'utf8');
      } catch {
        resetRun();
        return { ok: false, message: '无法初始化安装进度，请重试' };
      }
      runPhase = 'running';
      const payloadReady = await ensurePayloadReady();
      if (runPhase !== 'running') return { ok: false, message: '安装已取消' };
      const args = buildInstallWorkerArgs({
        workDir,
        installDir: validation.installDir,
        dataDir: validation.dataDir,
        shortcuts: {
          desktop: request.desktop,
          startMenu: request.startMenu,
          taskbar: request.taskbar,
        },
        progressFile,
        uiPid: process.pid,
        uiDir,
        ...(payloadReady ? { payloadPath } : {}),
      });
      try {
        const child = spawn(setupPath, args, {
          cwd: dirname(setupPath),
          windowsHide: true,
          stdio: 'ignore',
        });
        workerChild = child;
        child.on('error', () => {
          if (workerChild !== child) return;
          if (runPhase !== 'running') return;
          finishRun({ ok: false, error: 'spawn', retryable: true });
        });
        child.on('exit', (code) => {
          void handleWorkerExit(child, code);
        });
      } catch {
        finishRun({ ok: false, error: 'spawn', retryable: true });
        return { ok: false, message: '无法启动安装进程' };
      }
      startPolling();
      return { ok: true };
    },
  );

  ipcMain.handle(
    'moss-setup:start-uninstall',
    async (_event, raw: unknown): Promise<StartUninstallResponse> => {
      if (mode !== 'uninstall') return { ok: false, message: '当前不是卸载模式' };
      if (runPhase === 'running') return { ok: false, message: '卸载正在进行中' };
      if (runPhase === 'done') return { ok: false, message: '卸载已完成' };
      const request: StartUninstallRequest = {
        deleteData:
          !!raw && typeof raw === 'object' && (raw as Record<string, unknown>).deleteData === true,
      };
      if (!uninstallerPath || !existsSync(uninstallerPath)) {
        return { ok: false, message: '找不到卸载程序文件' };
      }

      resetRun();
      runPhase = 'running';
      progressFile = progressFileParam || join(workDir, 'progress.txt');
      try {
        rmSync(progressFile, { force: true });
        rmSync(uninstallPidFile, { force: true });
      } catch {
        // 忽略
      }
      const args = buildUninstallWorkerArgs({
        progressFile,
        uiPid: process.pid,
        uiDir,
        deleteData: request.deleteData,
        pidFile: uninstallPidFile,
      });
      try {
        const child = spawn(uninstallerPath, args, {
          cwd: dirname(uninstallerPath),
          windowsHide: true,
          stdio: 'ignore',
        });
        workerChild = child;
        child.on('error', () => {
          if (workerChild !== child) return;
          finishRun({ ok: false, error: 'spawn', retryable: false });
        });
      } catch {
        finishRun({ ok: false, error: 'spawn', retryable: false });
        return { ok: false, message: '无法启动卸载进程' };
      }
      startPolling();
      return { ok: true };
    },
  );

  ipcMain.handle('moss-setup:launch-app', () => {
    if (mode !== 'install' || runPhase !== 'done') return false;
    const exe = join(installedDir || normalizeDir(installDirDefault), 'MOSS.exe');
    if (!existsSync(exe)) return false;
    try {
      const child = spawn('explorer.exe', [exe], { detached: true, stdio: 'ignore' });
      child.unref();
      return true;
    } catch {
      return false;
    }
  });

  ipcMain.on('moss-setup:close', () => {
    if (shouldHideToTray(runPhase)) {
      hideToTray();
      return;
    }
    if (isRunningPhase(runPhase)) return;
    if (shouldConfirmBeforeClose(mode, runPhase)) {
      showWindow();
      send('moss-setup:request-close-confirm', null);
      return;
    }
    if (win && !win.isDestroyed()) win.close();
  });

  ipcMain.on('moss-setup:confirm-close', () => {
    if (!win || win.isDestroyed()) return;
    allowClose = true;
    win.close();
  });

  ipcMain.on('moss-setup:cancel', () => {
    void cancelRun();
  });
}

// ---------------------------------------------------------------------------
// 窗口与生命周期
// ---------------------------------------------------------------------------

function resolveUiMetrics() {
  try {
    const workArea = screen.getPrimaryDisplay().workAreaSize;
    if (workArea.width > 0 && workArea.height > 0) {
      return computeUiMetrics(workArea.width, workArea.height);
    }
  } catch {
    // 以下回退默认工作区
  }
  return computeUiMetrics(1920, 1040);
}

async function createWindow(): Promise<void> {
  Menu.setApplicationMenu(null);
  nativeTheme.themeSource = 'system';
  const iconPath = join(__dirname, '..', 'assets', 'icon.png');
  const metrics = resolveUiMetrics();
  const options: BrowserWindowConstructorOptions = {
    width: metrics.width,
    height: metrics.height,
    center: true,
    show: false,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    hasShadow: false,
    title: mode === 'uninstall' ? '卸载 MOSS' : 'MOSS 安装程序',
    ...(existsSync(iconPath) ? { icon: iconPath } : {}),
    webPreferences: {
      preload: join(__dirname, 'installer-ui-preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: false,
      zoomFactor: metrics.zoom,
    },
  };
  win = new BrowserWindow(options);
  win.setMenuBarVisibility(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith('file://')) event.preventDefault();
  });
  win.once('ready-to-show', () => {
    win?.show();
  });
  win.on('close', (event) => {
    if (allowClose) return;
    if (shouldHideToTray(runPhase)) {
      event.preventDefault();
      hideToTray();
      return;
    }
    if (shouldConfirmBeforeClose(mode, runPhase)) {
      event.preventDefault();
      showWindow();
      send('moss-setup:request-close-confirm', null);
    }
  });
  win.on('closed', () => {
    win = null;
  });
  await win.loadFile(join(__dirname, '..', 'installer-ui', 'index.html'));
  if (mode === 'install') startPrefetch();
}

registerIpc();

app.on('window-all-closed', () => {
  if (tray) return;
  app.quit();
});

app.on('will-quit', () => {
  cleanupOnExit();
});

void app
  .whenReady()
  .then(() => createWindow())
  .catch((err: unknown) => {
    console.error('[moss-setup] window init failed:', err);
    app.quit();
  });
