#!/usr/bin/env node
// bin/moss.js
// MOSS 公开命令行分发器。
// 公开入口仅允许：moss、moss:tui、moss:gui、moss:webui。
// 桌面/托盘图标入口由 Electron 主进程按同一默认 UI 规则路由。

import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const BUILT = path.join(ROOT, 'dist', 'main.js');
const LEGACY_BUILT = path.join(ROOT, 'dist', 'server.js');
const SRC = path.join(ROOT, 'src', 'main.ts');
const TUI_ENTRY = path.join(ROOT, 'dist', 'tui', 'index.mjs');
const UI_ENV_MODULE = path.join(ROOT, 'dist', 'ui-environment.mjs');
const CLI_REG_MODULE = path.join(ROOT, 'dist', 'cli-registration.mjs');

const DATA_DIR = process.env.MOSS_DATA_DIR?.trim()
  ? path.resolve(process.env.MOSS_DATA_DIR.trim())
  : path.join(os.homedir(), '.moss');
const CONFIG_FILE = path.join(DATA_DIR, 'config', 'config.json');
const PID_FILE = path.join(DATA_DIR, 'moss.pid');
const GUI_FILE = path.join(DATA_DIR, 'gui.json');
const ALIAS_MARKER_FILE = path.join(DATA_DIR, 'cli-aliases.json');
const BOOT_AT = String(Date.now());

function fail(message) {
  console.error(`[moss] ${message}`);
  process.exitCode = 1;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRecord(value) {
  return typeof value === 'object' && value !== null;
}

function readJson(filePath) {
  try {
    if (!fs.existsSync(filePath)) return null;
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    return isRecord(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function resolveEntry() {
  if (fs.existsSync(BUILT)) return BUILT;
  if (fs.existsSync(LEGACY_BUILT)) return LEGACY_BUILT;
  if (fs.existsSync(SRC)) return SRC;
  return null;
}

function nativeLibEnv() {
  const libDir = path.resolve(ROOT, 'node_modules', 'sherpa-onnx-node', 'lib');
  if (process.platform === 'linux') {
    return { LD_LIBRARY_PATH: `${libDir}:${process.env.LD_LIBRARY_PATH ?? ''}` };
  }
  if (process.platform === 'darwin') {
    return { DYLD_LIBRARY_PATH: `${libDir}:${process.env.DYLD_LIBRARY_PATH ?? ''}` };
  }
  return {};
}

function resolveBunExecutable() {
  const exe = process.platform === 'win32' ? 'bun.exe' : 'bun';
  const candidates = [];
  if (process.env.MOSS_BUN_BINARY?.trim())
    candidates.push(path.resolve(process.env.MOSS_BUN_BINARY.trim()));
  if (process.env.BUN_INSTALL) candidates.push(path.join(process.env.BUN_INSTALL, 'bin', exe));
  candidates.push(path.join(os.homedir(), '.bun', 'bin', exe));
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    candidates.push(path.join(dir, exe));
    candidates.push(path.join(dir, 'node_modules', 'bun', 'bin', exe));
  }
  if (process.platform === 'win32' && process.env.APPDATA) {
    candidates.push(path.join(process.env.APPDATA, 'npm', 'node_modules', 'bun', 'bin', exe));
    candidates.push(
      path.join(process.env.APPDATA, 'npm', 'node_modules', '@oven', 'bun', 'bin', exe),
    );
  }
  for (const candidate of candidates) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {
      // 继续探测
    }
  }
  return null;
}

function runtimeExecutable() {
  if (process.versions.bun && process.execPath) return process.execPath;
  return resolveBunExecutable() ?? 'bun';
}

/** 内部调用 Bun 后端入口（不通过公开命令）。 */
function runBackend(args) {
  const entry = resolveEntry();
  if (!entry) {
    fail(`未找到后端入口：${BUILT} / ${SRC}`);
    return 1;
  }
  const runtime = runtimeExecutable();
  const env = { ...process.env, ...nativeLibEnv(), MOSS_BOOT_AT: BOOT_AT };
  let result = spawnSync(runtime, [entry, ...args], {
    stdio: 'inherit',
    cwd: ROOT,
    windowsHide: true,
    shell: false,
    env,
  });
  if (result.error && result.error.code === 'ENOENT' && runtime !== 'bun') {
    result = spawnSync('bun', [entry, ...args], {
      stdio: 'inherit',
      cwd: ROOT,
      windowsHide: true,
      shell: process.platform === 'win32',
      env,
    });
  }
  if (result.error) {
    fail(`无法启动后端运行时：${result.error.message}`);
    return 1;
  }
  return result.status ?? 1;
}

function isPidAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return Boolean(err && err.code === 'EPERM');
  }
}

function readGuiState() {
  const state = readJson(GUI_FILE);
  if (!state) return null;
  if (
    typeof state.pid !== 'number' ||
    typeof state.pipe !== 'string' ||
    typeof state.token !== 'string'
  ) {
    return null;
  }
  if (!isPidAlive(state.pid)) {
    try {
      fs.unlinkSync(GUI_FILE);
    } catch {
      // 忽略
    }
    return null;
  }
  return state;
}

function queryGui(command, timeoutMs = 1200) {
  return new Promise((resolve) => {
    const state = readGuiState();
    if (!state) {
      resolve(null);
      return;
    }

    let settled = false;
    let buffer = '';
    const socket = net.connect(state.pipe);
    const finish = (value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {
        // 忽略
      }
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);

    socket.on('connect', () => {
      try {
        socket.write(`${JSON.stringify({ token: state.token, command })}\n`);
      } catch {
        finish(null);
      }
    });
    socket.on('data', (chunk) => {
      buffer += chunk.toString();
      const index = buffer.indexOf('\n');
      if (index < 0) return;
      const line = buffer.slice(0, index);
      try {
        const parsed = JSON.parse(line);
        finish(isRecord(parsed) ? parsed : null);
      } catch {
        finish(null);
      }
    });
    socket.on('error', () => finish(null));
    socket.on('close', () => finish(null));
  });
}

async function discoverBackend(timeoutMs = 600) {
  const info = readJson(PID_FILE);
  const port = info && typeof info.port === 'number' ? info.port : 0;
  if (!Number.isInteger(port) || port <= 0) return null;
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!resp.ok) return null;
    return { port, url: `http://127.0.0.1:${port}` };
  } catch {
    return null;
  }
}

async function waitForBackend(timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const backend = await discoverBackend(400);
    if (backend) return backend;
    await sleep(150);
  }
  return null;
}

/** 解析 Electron 可执行文件（打包态由 shim 注入环境变量；开发/npm 态回退 node_modules）。 */
function resolveGuiLaunch() {
  const exe = process.env.MOSS_GUI_EXE?.trim();
  const main = process.env.MOSS_GUI_MAIN?.trim();
  if (exe && fs.existsSync(exe)) {
    return { cmd: exe, args: main ? [main] : [], dev: Boolean(main) };
  }

  const devMain = path.join(ROOT, 'electron-dist', 'main.cjs');
  if (fs.existsSync(devMain)) {
    const candidates = [];
    try {
      const require = createRequire(import.meta.url);
      const electronPath = require('electron');
      if (typeof electronPath === 'string') candidates.push(electronPath);
    } catch {
      // 未安装 electron 包
    }
    candidates.push(
      path.join(
        ROOT,
        'node_modules',
        'electron',
        'dist',
        process.platform === 'win32' ? 'electron.exe' : 'electron',
      ),
    );
    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) return { cmd: candidate, args: [devMain], dev: true };
    }
  }

  // 打包态兜底：resources/moss/bin → 安装根目录
  const installRoot = path.resolve(ROOT, '..', '..');
  const packagedCandidates =
    process.platform === 'win32'
      ? [path.join(installRoot, 'MOSS.exe')]
      : process.platform === 'darwin'
        ? [path.join(installRoot, 'MacOS', 'MOSS')]
        : [path.join(installRoot, 'moss')];
  for (const candidate of packagedCandidates) {
    if (fs.existsSync(candidate)) return { cmd: candidate, args: [], dev: false };
  }

  return null;
}

function launchElectron(uiKind) {
  const launch = resolveGuiLaunch();
  if (!launch) {
    fail('未找到 Electron GUI 客户端，请先完成构建或安装。');
    return 1;
  }
  try {
    const args = [...launch.args, `--ui=${uiKind}`];
    const child = spawn(launch.cmd, args, {
      detached: true,
      stdio: 'ignore',
      windowsHide: true,
      env: {
        ...process.env,
        MOSS_BOOT_AT: BOOT_AT,
        MOSS_GUI_EXE: launch.cmd,
        MOSS_GUI_APP: ROOT,
        ...(launch.dev ? { MOSS_GUI_DEV: '1' } : {}),
      },
    });
    child.unref();
    return 0;
  } catch (err) {
    fail(`启动桌面端失败：${err instanceof Error ? err.message : String(err)}`);
    return 1;
  }
}

async function ensureBackendRunning() {
  const existing = await discoverBackend();
  if (existing) return existing;
  const code = runBackend(['start']);
  if (code !== 0) return null;
  return waitForBackend(20_000);
}

async function launchTui() {
  const backend = await ensureBackendRunning();
  if (!backend) {
    fail('后端启动超时，请查看 ~/.moss/logs');
    return 1;
  }
  if (!fs.existsSync(TUI_ENTRY)) {
    fail('TUI 尚未构建，请先运行 npm run build');
    return 1;
  }
  const runtime = process.execPath;
  return await new Promise((resolve) => {
    const child = spawn(runtime, [TUI_ENTRY, '--api', backend.url], {
      stdio: 'inherit',
      cwd: process.cwd(),
      windowsHide: false,
      env: { ...process.env, MOSS_BOOT_AT: BOOT_AT },
    });
    child.on('error', (error) => {
      fail(`启动 TUI 失败：${error.message}`);
      resolve(1);
    });
    child.on('exit', (code) => resolve(code ?? 0));
  });
}

/** 仅 CLI 环境下的 WebUI 后端：命令行形式显示，不创建托盘/窗口。 */
async function launchWebUiCli() {
  const existing = await discoverBackend();
  if (existing) {
    console.log(`WebUI: ${existing.url}`);
    return 0;
  }
  const entry = resolveEntry();
  if (!entry) {
    fail(`未找到后端入口：${BUILT} / ${SRC}`);
    return 1;
  }
  const runtime = runtimeExecutable();
  const env = { ...process.env, ...nativeLibEnv(), MOSS_BOOT_AT: BOOT_AT };
  const child = spawn(runtime, [entry, 'start', '--foreground'], {
    stdio: 'inherit',
    cwd: ROOT,
    windowsHide: false,
    shell: false,
    env,
  });

  let announced = false;
  const announce = async () => {
    const backend = await waitForBackend(25_000);
    if (backend && !announced) {
      announced = true;
      console.log(`WebUI: ${backend.url}`);
    }
  };
  void announce();

  const forwardSignal = (signal) => {
    try {
      child.kill(signal);
    } catch {
      // 忽略
    }
  };
  const onSigint = () => forwardSignal('SIGINT');
  const onSigterm = () => forwardSignal('SIGTERM');
  process.on('SIGINT', onSigint);
  process.on('SIGTERM', onSigterm);

  const result = await new Promise((resolve) => {
    child.on('error', (error) => {
      fail(`启动后端失败：${error.message}`);
      resolve(1);
    });
    child.on('exit', (code) => {
      resolve(code ?? 1);
    });
  });
  process.off('SIGINT', onSigint);
  process.off('SIGTERM', onSigterm);
  return result;
}

async function launchGui() {
  const state = readGuiState();
  if (state) {
    const response = await queryGui('show-gui', 1200);
    if (response && response.ok === true) return 0;
  }
  return launchElectron('gui');
}

async function launchWebUi(guiSupported) {
  if (!guiSupported) return launchWebUiCli();
  const state = readGuiState();
  if (state) {
    const response = await queryGui('show-webui', 1200);
    if (response && response.ok === true) return 0;
  }
  return launchElectron('webui');
}

async function loadUiEnvironment() {
  if (!fs.existsSync(UI_ENV_MODULE)) return null;
  return import(pathToFileURL(UI_ENV_MODULE).href);
}

async function registerCliAliases(uiEnv) {
  try {
    const launch = resolveGuiLaunch();
    const bunPath = runtimeExecutable();
    const resolvedBun = fs.existsSync(bunPath) ? bunPath : resolveBunExecutable();
    if (!resolvedBun) return;
    const devMain = path.join(ROOT, 'electron-dist', 'main.cjs');
    const appMain = launch?.dev && fs.existsSync(devMain) ? devMain : undefined;
    const fingerprint = {
      platform: process.platform,
      guiEnvScheme: 'MOSS_GUI',
      mossJsPath: fileURLToPath(import.meta.url),
      bunPath: resolvedBun,
      electronExe: launch?.cmd ?? '',
      appRoot: ROOT,
      appMain: appMain ?? '',
    };
    const marker = readJson(ALIAS_MARKER_FILE);
    if (marker && JSON.stringify(marker) === JSON.stringify(fingerprint)) return;
    if (!fs.existsSync(CLI_REG_MODULE)) return;
    const registration = await import(pathToFileURL(CLI_REG_MODULE).href);
    const result = registration.registerShellCommands({
      platform: process.platform,
      mossJsPath: fingerprint.mossJsPath,
      bunPath: resolvedBun,
      ...(launch?.cmd ? { electronExe: launch.cmd } : {}),
      appRoot: ROOT,
      ...(appMain ? { appMain } : {}),
      isPackaged: !launch?.dev,
    });
    if (result && result.ok) {
      try {
        fs.mkdirSync(DATA_DIR, { recursive: true });
        fs.writeFileSync(ALIAS_MARKER_FILE, JSON.stringify(fingerprint), 'utf8');
      } catch {
        // 标记失败不影响使用
      }
    }
  } catch {
    // 别名注册为 best-effort，不污染公开 UI 输出
  }
}

function printUsage() {
  console.error('用法：moss | moss:tui | moss:gui | moss:webui');
}

async function main() {
  const args = process.argv.slice(2);
  const uiEnv = await loadUiEnvironment();
  if (!uiEnv) {
    fail('尚未构建 UI 环境模块，请先运行 npm run build');
    return 1;
  }

  let explicit = null;
  if (args.length === 0) {
    explicit = null;
  } else if (args.length === 1) {
    explicit = uiEnv.parseUiCommandToken(args[0]);
    if (!explicit) {
      printUsage();
      return 1;
    }
  } else {
    printUsage();
    return 1;
  }

  const capabilities = uiEnv.detectHostUiCapabilities({ packageRoot: ROOT });
  const config = readJson(CONFIG_FILE);
  const rawSaved = config && isRecord(config.ui) ? config.ui.default : undefined;
  const saved = uiEnv.isUiKind(rawSaved) ? rawSaved : undefined;

  const route = uiEnv.routeUiIntent({ explicit, saved, capabilities });
  if (route.kind === 'no-environment' || route.kind === 'unsupported') {
    process.stderr.write(`${route.error}\n`);
    return 1;
  }

  await registerCliAliases(uiEnv);

  switch (route.ui) {
    case 'tui':
      return launchTui();
    case 'gui':
      return launchGui();
    case 'webui':
      return launchWebUi(capabilities.gui);
    default:
      return 1;
  }
}

main()
  .then((code) => {
    process.exit(typeof code === 'number' ? code : 0);
  })
  .catch((err) => {
    console.error(`[moss] ${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  });
