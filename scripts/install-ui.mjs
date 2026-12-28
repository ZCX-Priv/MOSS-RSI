// scripts/install-ui.mjs
// 目的：让根目录的一条 `npm install` 就装齐「后端（根） + UI/WebUI + UI/TUI + UI/ServerUI」四棵依赖树。
// 全异步：fs/promises 检查 + 异步子进程（不再使用 spawnSync 阻塞）。

import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(__dirname, '..');
const isWin = process.platform === 'win32';

/** 待安装的 UI 依赖树（按顺序）。 */
const TARGETS = [
  { name: 'WebUI', dir: join(ROOT, 'UI', 'WebUI') },
  { name: 'TUI', dir: join(ROOT, 'UI', 'TUI') },
  { name: 'ServerUI', dir: join(ROOT, 'UI', 'ServerUI') },
];

function log(msg) {
  console.log(`[install-ui] ${msg}`);
}

async function pathExists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

function runNpmInstall(cwd) {
  return new Promise((resolvePromise) => {
    const args = ['install', '--no-audit', '--no-fund'];
    const child = isWin
      ? spawn(`npm ${args.join(' ')}`, {
          cwd,
          stdio: 'inherit',
          windowsHide: true,
          shell: true,
        })
      : spawn('npm', args, {
          cwd,
          stdio: 'inherit',
          windowsHide: true,
          shell: false,
        });
    child.on('error', (err) => resolvePromise({ ok: false, error: err }));
    child.on('close', (code) => resolvePromise(code === 0 ? { ok: true } : { ok: false, code }));
  });
}

async function installOne(target) {
  if (!(await pathExists(resolve(target.dir, 'package.json')))) {
    log(`skipped ${target.name}: package.json not found (installed-as-dependency case)`);
    return true;
  }
  log(`installing ${target.name} dependencies (npm install in ${target.name}/)...`);
  const result = await runNpmInstall(target.dir);
  if (!result.ok) {
    const reason = result.error
      ? `${result.error.code ?? result.error.name}: ${result.error.message}`
      : `exit ${result.code}`;
    console.error(`[install-ui] ERROR: npm install failed in ${target.name}/ (${reason})`);
    if (result.error?.code === 'ENOENT') {
      console.error(
        '[install-ui] npm not found on PATH. Termux: `pkg install nodejs`; then retry.',
      );
    }
    return false;
  }
  log(`${target.name} dependencies installed.`);
  return true;
}

if (process.env.MOSS_SKIP_UI_INSTALL === '1' || process.env.MOSS_SKIP_WEBUI_INSTALL === '1') {
  log('skipped (MOSS_SKIP_UI_INSTALL=1)');
  process.exit(0);
}

for (const target of TARGETS) {
  if (!(await installOne(target))) process.exit(1);
}
