// scripts/build-server-ui.mjs
// 构建 UI/ServerUI（Vite 打包 + TypeScript 类型检查），产物输出到 dist/server-ui。
// 供 scripts/build.mjs、scripts/dev-gui.mjs 复用，也可直接运行：node scripts/build-server-ui.mjs

import { spawn } from 'node:child_process';
import { access, readdir } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const SERVER_UI_DIR = join(ROOT, 'UI', 'ServerUI');
const OUT_DIR = join(ROOT, 'dist', 'server-ui');
const IS_WIN = process.platform === 'win32';

function runCommand(label, command, args, options) {
  return new Promise((resolvePromise) => {
    const child = spawn(command, args, {
      cwd: SERVER_UI_DIR,
      stdio: 'inherit',
      windowsHide: true,
      shell: false,
      ...options,
    });
    child.on('error', (err) => resolvePromise({ code: -1, error: err }));
    child.on('close', (code) => resolvePromise({ code: code ?? -1 }));
  });
}

function runNpmScript(script) {
  const npmArgs = ['run', script];
  return IS_WIN
    ? runCommand(`serverui npm run ${script}`, `npm ${npmArgs.join(' ')}`, [], { shell: true })
    : runCommand(`serverui npm run ${script}`, 'npm', npmArgs, { shell: false });
}

async function pathExists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function verifyArtifacts() {
  const indexHtml = join(OUT_DIR, 'index.html');
  const assetsDir = join(OUT_DIR, 'assets');
  if (!(await pathExists(indexHtml))) {
    throw new Error(`ServerUI 产物缺失：${indexHtml}`);
  }
  if (!(await pathExists(assetsDir))) {
    throw new Error(`ServerUI 静态资源目录缺失：${assetsDir}`);
  }
  const files = await readdir(assetsDir);
  const hasJs = files.some((name) => name.endsWith('.js'));
  const hasCss = files.some((name) => name.endsWith('.css'));
  if (!hasJs || !hasCss) {
    throw new Error(`ServerUI 静态资源不完整（需要 .js 与 .css）：${assetsDir}`);
  }
}

/** 构建 ServerUI 前端并做类型检查；失败时抛出错误。 */
export async function buildServerUi() {
  const startedAt = Date.now();
  if (!(await pathExists(join(SERVER_UI_DIR, 'package.json')))) {
    throw new Error(`ServerUI 目录不存在：${SERVER_UI_DIR}`);
  }

  const viteBin = join(SERVER_UI_DIR, 'node_modules', 'vite', 'bin', 'vite.js');
  const tscBin = join(SERVER_UI_DIR, 'node_modules', 'typescript', 'bin', 'tsc');

  const viteTask = (await pathExists(viteBin))
    ? runCommand('serverui (vite)', process.execPath, [viteBin, 'build'], {})
    : runNpmScript('build');
  const tscTask = (await pathExists(tscBin))
    ? runCommand('serverui typecheck (tsc)', process.execPath, [tscBin, '--noEmit'], {})
    : runNpmScript('typecheck');

  const results = await Promise.all([viteTask, tscTask]);
  if (results.some((result) => result.error || result.code !== 0)) {
    const failed = results.find((result) => result.error || result.code !== 0);
    const reason = failed?.error
      ? `${failed.error.code ?? failed.error.name}: ${failed.error.message}`
      : `exit ${failed?.code ?? 'unknown'}`;
    throw new Error(`ServerUI 构建失败（${reason}）`);
  }

  await verifyArtifacts();
  const cost = ((Date.now() - startedAt) / 1000).toFixed(2);
  console.log(`[serverui] built dist/server-ui in ${cost}s`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  buildServerUi().catch((err) => {
    console.error('[serverui] build failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
