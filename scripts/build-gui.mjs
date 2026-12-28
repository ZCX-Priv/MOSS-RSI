// scripts/build-gui.mjs
// 组装 Electron GUI 应用 + 后端包根 + 内置 Bun 运行时，供 electron-builder 打包。
//
// 产物：
//   build/gui/app/                  Electron 应用（asar 内容）
//   build/gui/resources/moss/       后端包根（dist/config/skills/agent/node_modules/bin）
//   build/gui/resources/runtime/    内置 Bun
//   build/gui/resources/assets/     图标资源
//
// 全链路异步：fs/promises + 异步子进程；重复构建（electron/图标）按产物存在性跳过。

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  access,
  chmod,
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  unlink,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { buildElectron } from './build-electron.mjs';
import { generateGuiIcons } from './build-gui-icons.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const BUILD = path.join(ROOT, 'build', 'gui');
const APP = path.join(BUILD, 'app');
const RESOURCES = path.join(BUILD, 'resources');
const MOSS_STAGE = path.join(RESOURCES, 'moss');
const RUNTIME_STAGE = path.join(RESOURCES, 'runtime');
const ASSETS_STAGE = path.join(RESOURCES, 'assets');
const ELECTRON_DIST = path.join(ROOT, 'electron-dist');
const INSTALLER_TEMPLATE = path.join(ROOT, 'scripts', 'installer', 'installer.nsh.template');
const INSTALLER_HELPER = path.join(ROOT, 'scripts', 'installer', 'moss-check-running.ps1');
const INSTALLER_NSH = path.join(ROOT, 'build', 'installer.nsh');
const IS_WIN = process.platform === 'win32';
const TOTAL_STEPS = 10;

let currentStep = 0;

function log(message) {
  console.log(`[build-gui] ${message}`);
}

function logStep(name) {
  currentStep += 1;
  console.log(`[build-gui] step ${currentStep}/${TOTAL_STEPS} ${name}`);
}

function fail(message) {
  console.error(`[build-gui] ERROR: ${message}`);
  process.exit(1);
}

async function pathExists(target) {
  try {
    await access(target);
    return true;
  } catch {
    return false;
  }
}

async function resolveBunExecutable() {
  const exe = IS_WIN ? 'bun.exe' : 'bun';
  const candidates = [];
  if (process.env.MOSS_BUN_BINARY) candidates.push(path.resolve(process.env.MOSS_BUN_BINARY));
  if (process.env.BUN_INSTALL) candidates.push(path.join(process.env.BUN_INSTALL, 'bin', exe));
  candidates.push(path.join(os.homedir(), '.bun', 'bin', exe));
  for (const dir of (process.env.PATH ?? '').split(path.delimiter)) {
    if (!dir) continue;
    candidates.push(path.join(dir, exe));
    candidates.push(path.join(dir, 'node_modules', 'bun', 'bin', exe));
  }
  if (IS_WIN) {
    const appData = process.env.APPDATA;
    if (appData) {
      candidates.push(path.join(appData, 'npm', 'node_modules', 'bun', 'bin', exe));
      candidates.push(path.join(appData, 'npm', 'node_modules', '@oven', 'bun', 'bin', exe));
    }
  }
  for (const candidate of candidates) {
    if (await pathExists(candidate)) return candidate;
  }
  return null;
}

async function copyDir(src, dest, filter) {
  await mkdir(dest, { recursive: true });
  await cp(src, dest, {
    recursive: true,
    force: true,
    ...(filter ? { filter } : {}),
  });
}

async function cleanStage() {
  await Promise.all([
    rm(APP, { recursive: true, force: true }),
    rm(ASSETS_STAGE, { recursive: true, force: true }),
    rm(RUNTIME_STAGE, { recursive: true, force: true }),
    ...[
      'dist',
      'config',
      'skills',
      'agent',
      'browser-extension',
      'bin',
      'mcps',
      'package.json',
      'package-lock.json',
    ].map((name) => rm(path.join(MOSS_STAGE, name), { recursive: true, force: true })),
  ]);
  await Promise.all([
    mkdir(APP, { recursive: true }),
    mkdir(MOSS_STAGE, { recursive: true }),
    mkdir(RUNTIME_STAGE, { recursive: true }),
    mkdir(ASSETS_STAGE, { recursive: true }),
  ]);
}

async function writeAppPackageJson(version) {
  const pkg = {
    name: 'moss-gui',
    productName: 'MOSS',
    version,
    description: 'MOSS安装程序',
    author: 'MOSS',
    main: 'electron-dist/main.cjs',
    type: 'commonjs',
    // 显式空依赖：阻止 electron-builder 回退扫描仓库根 node_modules
    dependencies: {},
  };
  await writeFile(path.join(APP, 'package.json'), JSON.stringify(pkg, null, 2), 'utf8');
}

async function copyAppFiles() {
  if (
    !(await pathExists(path.join(ELECTRON_DIST, 'main.cjs'))) ||
    !(await pathExists(path.join(ELECTRON_DIST, 'preload.cjs')))
  ) {
    fail('electron-dist 不完整，请先运行 npm run build');
  }
  await copyDir(ELECTRON_DIST, path.join(APP, 'electron-dist'));
  await copyDir(path.join(ROOT, 'electron', 'assets'), path.join(APP, 'assets'));
  await copyDir(path.join(ROOT, 'electron', 'assets'), ASSETS_STAGE);
  // DevTools 原生窗口图标/标题栏辅助脚本：必须放在 asar 外的 resources/assets
  await copyFile(
    path.join(ROOT, 'electron', 'gui', 'win32-devtools-icon.ps1'),
    path.join(ASSETS_STAGE, 'win32-devtools-icon.ps1'),
  );
}

/** NSIS 双引号字符串转义：$ → $$，双引号 → $\"。 */
function escapeNsisString(value) {
  return value.replace(/\$/g, () => '$$').replace(/"/g, () => '$\\"');
}

/** 生成 build/installer.nsh：注入标题与安装前进程清理脚本（PowerShell 逐行 FileWrite）。 */
async function generateInstallerNsh() {
  if (!(await pathExists(INSTALLER_TEMPLATE))) fail(`缺少 NSIS 模板：${INSTALLER_TEMPLATE}`);
  if (!(await pathExists(INSTALLER_HELPER))) fail(`缺少安装器辅助脚本：${INSTALLER_HELPER}`);
  const helper = (await readFile(INSTALLER_HELPER, 'utf8')).replace(/\r\n/g, '\n');
  if (/[^\x00-\x7F]/.test(helper)) {
    fail('moss-check-running.ps1 必须为纯 ASCII（NSIS FileWrite 与 PowerShell 5.1 兼容）');
  }
  const writes = helper
    .split('\n')
    .map((line) => `  FileWrite $R9 "${escapeNsisString(line)}$\\r$\\n"`)
    .join('\n');
  const template = await readFile(INSTALLER_TEMPLATE, 'utf8');
  const placeholder = '/*__MOSS_HELPER_WRITES__*/';
  if (!template.includes(placeholder)) fail(`NSIS 模板缺少占位符 ${placeholder}`);
  const output = template.replace(placeholder, () => writes);
  await mkdir(path.dirname(INSTALLER_NSH), { recursive: true });
  await writeFile(INSTALLER_NSH, output, 'utf8');
  log(`installer script: ${INSTALLER_NSH}`);
}

async function copyBackendFiles() {
  await copyDir(path.join(ROOT, 'dist'), path.join(MOSS_STAGE, 'dist'));
  for (const name of ['config', 'skills', 'agent', 'browser-extension', 'mcps']) {
    const src = path.join(ROOT, name);
    if (await pathExists(src)) await copyDir(src, path.join(MOSS_STAGE, name));
  }
  await mkdir(path.join(MOSS_STAGE, 'bin'), { recursive: true });
  await copyFile(path.join(ROOT, 'bin', 'moss.js'), path.join(MOSS_STAGE, 'bin', 'moss.js'));
  await copyFile(path.join(ROOT, 'package.json'), path.join(MOSS_STAGE, 'package.json'));
  await copyFile(path.join(ROOT, 'package-lock.json'), path.join(MOSS_STAGE, 'package-lock.json'));
}

async function runNpmCi(cwd) {
  return new Promise((resolvePromise) => {
    const args = [
      'ci',
      '--omit=dev',
      '--ignore-scripts',
      '--prefer-offline',
      '--no-audit',
      '--no-fund',
    ];
    const child = IS_WIN
      ? spawn(`npm ${args.join(' ')}`, {
          cwd,
          stdio: 'inherit',
          windowsHide: true,
          shell: true,
          env: { ...process.env, npm_config_audit: 'false', npm_config_fund: 'false' },
        })
      : spawn('npm', args, {
          cwd,
          stdio: 'inherit',
          windowsHide: true,
          shell: false,
          env: { ...process.env, npm_config_audit: 'false', npm_config_fund: 'false' },
        });
    child.on('error', () => resolvePromise(-1));
    child.on('close', (code) => resolvePromise(code ?? -1));
  });
}

async function installProductionDeps() {
  const lockPath = path.join(ROOT, 'package-lock.json');
  const pkgPath = path.join(ROOT, 'package.json');
  const hash = createHash('sha1')
    .update(await readFile(lockPath))
    .update(await readFile(pkgPath))
    .update(process.platform)
    .update(process.arch)
    .digest('hex');
  const stampPath = path.join(MOSS_STAGE, '.deps-stamp');
  const nodeModules = path.join(MOSS_STAGE, 'node_modules');
  let existing = '';
  try {
    existing = (await readFile(stampPath, 'utf8')).trim();
  } catch {
    existing = '';
  }
  if ((await pathExists(nodeModules)) && existing === hash) {
    log('production deps up-to-date, skip npm ci');
    return;
  }

  await rm(nodeModules, { recursive: true, force: true });
  await rm(path.join(MOSS_STAGE, '.prune-stamp'), { force: true });
  log('installing production dependencies (npm ci --omit=dev)...');
  const code = await runNpmCi(MOSS_STAGE);
  if (code !== 0) {
    fail(`npm ci failed with code ${code}`);
  }
  await writeFile(stampPath, hash, 'utf8');
}

/**
 * 清理 node_modules 中运行期不需要的文件（异步分片）：
 * - 所有 *.map source map（约 59MB）
 * - officeparser 的浏览器 bundle（browser / slim / native-pdf，约 35MB；Node/Bun 走 dist/index.js|mjs）
 * 显著减少打包压缩体积，不改变运行时行为。
 */
async function pruneNodeModules() {
  const nodeModules = path.join(MOSS_STAGE, 'node_modules');
  const stamp = path.join(MOSS_STAGE, '.prune-stamp');
  if ((await pathExists(stamp)) && (await pathExists(nodeModules))) {
    log('node_modules prune up-to-date, skip');
    return;
  }
  if (!(await pathExists(nodeModules))) {
    fail('node_modules 不存在，无法清理冗余文件');
  }
  let removedBytes = 0;
  let removedFiles = 0;
  let visited = 0;
  const stack = [nodeModules];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        stack.push(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const isSourceMap = entry.name.endsWith('.map');
      const isOfficeBrowserBundle =
        full.includes(`${path.sep}officeparser${path.sep}dist${path.sep}`) &&
        entry.name.startsWith('officeparser.browser');
      if (!isSourceMap && !isOfficeBrowserBundle) continue;
      try {
        const info = await stat(full);
        await unlink(full);
        removedBytes += info.size;
        removedFiles += 1;
      } catch {
        // 单个文件失败忽略
      }
    }
    visited += 1;
    if (visited % 20 === 0) await new Promise((resolve) => setImmediate(resolve));
  }
  await writeFile(stamp, '1', 'utf8');
  log(`pruned node_modules: ${removedFiles} files, ${(removedBytes / 1024 / 1024).toFixed(1)} MB`);
}

async function copyBunRuntime() {
  const bun = await resolveBunExecutable();
  if (!bun) {
    fail('未找到 bun 可执行文件。请安装 Bun >= 1.1.0，或设置 MOSS_BUN_BINARY。');
  }
  const target = path.join(RUNTIME_STAGE, IS_WIN ? 'bun.exe' : 'bun');
  await copyFile(bun, target);
  if (!IS_WIN) await chmod(target, 0o755);
  log(`bun runtime: ${bun} -> ${target}`);
}

async function verify() {
  const required = [
    path.join(APP, 'package.json'),
    path.join(APP, 'electron-dist', 'main.cjs'),
    path.join(APP, 'electron-dist', 'preload.cjs'),
    path.join(APP, 'electron-dist', 'server-ui-preload.cjs'),
    path.join(APP, 'assets', 'tray-32.png'),
    path.join(ASSETS_STAGE, 'win32-devtools-icon.ps1'),
    path.join(MOSS_STAGE, 'dist', 'main.js'),
    path.join(MOSS_STAGE, 'dist', 'webui', 'index.html'),
    path.join(MOSS_STAGE, 'dist', 'server-ui', 'index.html'),
    path.join(MOSS_STAGE, 'dist', 'server-ui', 'assets'),
    path.join(MOSS_STAGE, 'bin', 'moss.js'),
    path.join(MOSS_STAGE, 'package.json'),
    path.join(MOSS_STAGE, 'node_modules'),
    path.join(RUNTIME_STAGE, IS_WIN ? 'bun.exe' : 'bun'),
  ];
  for (const item of required) {
    if (!(await pathExists(item))) fail(`缺少产物：${item}`);
  }
  if (!(await pathExists(INSTALLER_NSH))) fail(`缺少 NSIS 安装器脚本：${INSTALLER_NSH}`);
  const installerNsh = await readFile(INSTALLER_NSH, 'utf8');
  if (
    !installerNsh.includes('customCheckAppRunning') ||
    !installerNsh.includes('Caption "MOSS安装程序"')
  ) {
    fail('build/installer.nsh 内容不完整（缺少标题或 customCheckAppRunning）');
  }
}

async function main() {
  log('starting');
  if (
    !(await pathExists(path.join(DIST, 'main.js'))) ||
    !(await pathExists(path.join(DIST, 'webui', 'index.html'))) ||
    !(await pathExists(path.join(DIST, 'server-ui', 'index.html')))
  ) {
    fail(
      '缺少 dist/main.js、dist/webui/index.html 或 dist/server-ui/index.html，请先运行 npm run build',
    );
  }

  logStep('确保 Electron 产物');
  const electronReady =
    (await pathExists(path.join(ELECTRON_DIST, 'main.cjs'))) &&
    (await pathExists(path.join(ELECTRON_DIST, 'preload.cjs'))) &&
    (await pathExists(path.join(ELECTRON_DIST, 'server-ui-preload.cjs')));
  if (!electronReady) {
    log('electron-dist 缺失，重新构建 Electron 产物');
    await buildElectron();
  }

  logStep('确保图标资源');
  if (!(await pathExists(path.join(ROOT, 'electron', 'assets', 'icon.png')))) {
    await generateGuiIcons();
  }

  logStep('清理暂存目录');
  const rootPkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
  await cleanStage();
  await writeAppPackageJson(rootPkg.version);

  logStep('拷贝 Electron 应用文件');
  await copyAppFiles();

  logStep('拷贝后端文件');
  await copyBackendFiles();

  logStep('安装生产依赖（stamp 命中则跳过）');
  await installProductionDeps();

  logStep('清理 node_modules 冗余文件（source map / 浏览器 bundle）');
  await pruneNodeModules();

  logStep('拷贝 Bun 运行时');
  await copyBunRuntime();

  logStep('生成安装器脚本');
  await generateInstallerNsh();

  logStep('校验暂存产物');
  await verify();

  log('done');
  log(`app:       ${APP}`);
  log(`backend:   ${MOSS_STAGE}`);
  log(`runtime:   ${RUNTIME_STAGE}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error('[build-gui] failed:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}
