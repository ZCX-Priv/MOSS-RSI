// scripts/dev-gui.mjs
// GUI / ServerUI 开发入口：
//   node scripts/dev-gui.mjs --ui=gui     （npm run dev:gui）
//   node scripts/dev-gui.mjs --ui=webui   （npm run dev:serverui）
//
// - GUI：Bun watch 后端 + Vite dev server(:3000) + Electron 完整桌面端（加载 Vite，支持 HMR）。
// - ServerUI：Bun watch 后端 + Electron ServerUI 窗口（加载后端托管的 /server-ui/，构建产物来自 dist/server-ui）。

import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildElectron } from './build-electron.mjs';
import { buildServerUi } from './build-server-ui.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const IS_WIN = process.platform === 'win32';
const children = [];
let reusingBackend = false;
let shuttingDown = false;

function parseUiMode(argv) {
  let mode = 'gui';
  for (const arg of argv) {
    if (arg === '--ui=gui') {
      mode = 'gui';
    } else if (arg === '--ui=webui') {
      mode = 'webui';
    } else {
      console.error(`[dev-gui] 未知参数：${arg}（仅支持 --ui=gui | --ui=webui）`);
      process.exit(1);
    }
  }
  return mode;
}

const uiMode = parseUiMode(process.argv.slice(2));
const isGui = uiMode === 'gui';
const label = isGui ? 'dev:gui' : 'dev:serverui';

function log(tag, message) {
  console.log(`[${label}] [${tag}] ${message}`);
}

async function readConfiguredPort() {
  const candidates = [
    ...(process.env.MOSS_DATA_DIR?.trim()
      ? [join(resolve(process.env.MOSS_DATA_DIR.trim()), 'config', 'config.json')]
      : []),
    join(homedir(), '.moss', 'config', 'config.json'),
    join(ROOT, 'config', 'config.json'),
  ];
  for (const file of candidates) {
    try {
      const cfg = JSON.parse(await readFile(file, 'utf8'));
      const port = cfg?.server?.port;
      if (Number.isInteger(port) && port > 0 && port <= 65535) return port;
    } catch {
      // 继续下一个候选
    }
  }
  return 7766;
}

function resolveBunExecutable() {
  const exe = IS_WIN ? 'bun.exe' : 'bun';
  const candidates = [];
  if (process.env.MOSS_BUN_BINARY) candidates.push(resolve(process.env.MOSS_BUN_BINARY));
  if (process.env.BUN_INSTALL) candidates.push(join(process.env.BUN_INSTALL, 'bin', exe));
  candidates.push(join(homedir(), '.bun', 'bin', exe));
  for (const dir of (process.env.PATH ?? '').split(delimiter)) {
    if (!dir) continue;
    candidates.push(join(dir, exe));
    candidates.push(join(dir, 'node_modules', 'bun', 'bin', exe));
  }
  if (IS_WIN && process.env.APPDATA) {
    candidates.push(join(process.env.APPDATA, 'npm', 'node_modules', 'bun', 'bin', exe));
  }
  return (
    candidates.find((candidate) => {
      try {
        return existsSync(candidate);
      } catch {
        return false;
      }
    }) ?? null
  );
}

async function isBackendReady(port) {
  try {
    const resp = await fetch(`http://127.0.0.1:${port}/api/health`, {
      signal: AbortSignal.timeout(800),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

async function waitForUrl(url, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const resp = await fetch(url, { signal: AbortSignal.timeout(800) });
      if (resp.ok) return true;
    } catch {
      // 继续等待
    }
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 200));
  }
  return false;
}

function spawnChild(name, command, args, options) {
  log(name, `${command} ${args.join(' ')}`);
  const child = spawn(command, args, {
    stdio: 'inherit',
    windowsHide: true,
    ...options,
  });
  children.push({ name, child });
  child.on('exit', (code, signal) => {
    log(name, `exited code=${code} signal=${signal}`);
  });
  return child;
}

function killChildren() {
  if (shuttingDown) return Promise.resolve();
  shuttingDown = true;
  const kills = children.map(
    ({ child }) =>
      new Promise((resolvePromise) => {
        try {
          if (IS_WIN) {
            const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], {
              windowsHide: true,
              stdio: 'ignore',
            });
            killer.on('error', () => resolvePromise());
            killer.on('close', () => resolvePromise());
          } else {
            child.kill('SIGTERM');
            resolvePromise();
          }
        } catch {
          resolvePromise();
        }
      }),
  );
  return Promise.all(kills).finally(() => process.exit(0));
}

async function main() {
  log(
    'mode',
    isGui ? 'GUI（Electron 完整 GUI 客户端 + Vite HMR）' : 'ServerUI（WebUI 后端管理面板 + 托盘）',
  );
  await buildElectron();
  if (!isGui) {
    await buildServerUi();
  }

  const backendPort = await readConfiguredPort();
  const backendReady = await isBackendReady(backendPort);
  if (backendReady) {
    reusingBackend = true;
    log('backend', `reuse running backend on :${backendPort}`);
  } else {
    const bun = resolveBunExecutable();
    if (!bun) {
      console.error(`[${label}] bun not found. Install Bun >= 1.1.0.`);
      process.exit(1);
    }
    spawnChild(
      'backend',
      bun,
      [
        'run',
        '--watch',
        join(ROOT, 'src', 'main.ts'),
        'start',
        '--foreground',
        '--log-level',
        'debug',
      ],
      {
        cwd: ROOT,
        env: { ...process.env, MOSS_DEV: '1' },
      },
    );
  }

  if (isGui) {
    const viteBin = join(ROOT, 'UI', 'WebUI', 'node_modules', 'vite', 'bin', 'vite.js');
    if (!existsSync(viteBin)) {
      console.error(`[${label}] vite not installed. Run: cd UI/WebUI && npm install`);
      process.exit(1);
    }
    spawnChild('vite', process.execPath, [viteBin, '--strictPort', '--port', '3000'], {
      cwd: join(ROOT, 'UI', 'WebUI'),
      env: { ...process.env, MOSS_DEV: '1', MOSS_BACKEND_PORT: String(backendPort) },
    });

    const okBackend = await waitForUrl(`http://127.0.0.1:${backendPort}/api/health`, 30_000);
    const okVite = await waitForUrl('http://127.0.0.1:3000/', 30_000);
    if (!okVite) {
      console.error(`[${label}] Vite dev server not ready on :3000`);
      void killChildren();
      return;
    }
    if (!okBackend) {
      log('backend', 'health not ready yet; Electron will retry');
    }
  } else {
    log(
      'serverui',
      'WebUI 模式会按产品行为打开浏览器与托盘；修改 UI/ServerUI 或 main/preload 后请重启本脚本',
    );
    const okBackend = await waitForUrl(`http://127.0.0.1:${backendPort}/api/health`, 30_000);
    if (!okBackend) {
      log('backend', 'health not ready yet; Electron will retry');
    }
  }

  let electronPath;
  try {
    const { createRequire } = await import('node:module');
    const require = createRequire(import.meta.url);
    electronPath = require('electron');
  } catch {
    electronPath = join(
      ROOT,
      'node_modules',
      'electron',
      'dist',
      IS_WIN ? 'electron.exe' : 'electron',
    );
  }
  if (!existsSync(electronPath)) {
    console.error(`[${label}] Electron binary missing. Run: node node_modules/electron/install.js`);
    process.exit(1);
  }

  const electron = spawnChild(
    'electron',
    electronPath,
    [join(ROOT, 'electron-dist', 'main.cjs'), `--ui=${uiMode}`],
    {
      cwd: ROOT,
      env: {
        ...process.env,
        MOSS_GUI_DEV: '1',
        ...(isGui ? { MOSS_GUI_DEV_URL: 'http://127.0.0.1:3000' } : {}),
        MOSS_BOOT_AT: String(Date.now()),
      },
    },
  );

  electron.on('exit', () => {
    if (!reusingBackend) void killChildren();
    else process.exit(0);
  });
}

process.on('SIGINT', () => void killChildren());
process.on('SIGTERM', () => void killChildren());

main().catch((err) => {
  console.error(`[${label}] failed:`, err instanceof Error ? err.message : err);
  void killChildren();
});
