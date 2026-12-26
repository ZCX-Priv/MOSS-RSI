// scripts/build-gui.mjs
// 组装 Electron GUI 应用 + 后端包根 + 内置 Bun 运行时，供 electron-builder 打包。
//
// 产物：
//   build/gui/app/                  Electron 应用（asar 内容）
//   build/gui/resources/moss/       后端包根（dist/config/skills/agent/node_modules/bin）
//   build/gui/resources/runtime/    内置 Bun
//   build/gui/resources/assets/     图标资源

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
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

function log(message) {
  console.log(`[build-gui] ${message}`);
}

function fail(message) {
  console.error(`[build-gui] ERROR: ${message}`);
  process.exit(1);
}

function resolveBunExecutable() {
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
  return (
    candidates.find((candidate) => {
      try {
        return fs.existsSync(candidate);
      } catch {
        return false;
      }
    }) ?? null
  );
}

function copyDir(src, dest, filter) {
  fs.mkdirSync(dest, { recursive: true });
  fs.cpSync(src, dest, {
    recursive: true,
    force: true,
    ...(filter ? { filter } : {}),
  });
}

function cleanStage() {
  fs.rmSync(APP, { recursive: true, force: true });
  fs.rmSync(ASSETS_STAGE, { recursive: true, force: true });
  fs.rmSync(RUNTIME_STAGE, { recursive: true, force: true });
  for (const name of [
    'dist',
    'config',
    'skills',
    'agent',
    'browser-extension',
    'bin',
    'mcps',
    'package.json',
    'package-lock.json',
  ]) {
    fs.rmSync(path.join(MOSS_STAGE, name), { recursive: true, force: true });
  }
  fs.mkdirSync(APP, { recursive: true });
  fs.mkdirSync(MOSS_STAGE, { recursive: true });
  fs.mkdirSync(RUNTIME_STAGE, { recursive: true });
  fs.mkdirSync(ASSETS_STAGE, { recursive: true });
}

function writeAppPackageJson(version) {
  const pkg = {
    name: 'moss-gui',
    productName: 'MOSS',
    version,
    description: 'MOSS安装程序',
    author: 'MOSS',
    main: 'electron-dist/main.cjs',
    type: 'commonjs',
    // 显式空依赖：阻止 electron-builder 回退扫描仓库根 node_modules
    // （后端生产依赖已放在 resources/moss，不需要打进 app.asar）。
    dependencies: {},
  };
  fs.writeFileSync(path.join(APP, 'package.json'), JSON.stringify(pkg, null, 2), 'utf8');
}

function copyAppFiles() {
  if (
    !fs.existsSync(path.join(ELECTRON_DIST, 'main.cjs')) ||
    !fs.existsSync(path.join(ELECTRON_DIST, 'preload.cjs'))
  ) {
    fail('electron-dist 不完整，请先运行 npm run build');
  }
  copyDir(ELECTRON_DIST, path.join(APP, 'electron-dist'));
  copyDir(path.join(ROOT, 'electron', 'assets'), path.join(APP, 'assets'));
  copyDir(path.join(ROOT, 'electron', 'assets'), ASSETS_STAGE);
  // DevTools 原生窗口图标/标题栏辅助脚本：必须放在 asar 外的 resources/assets，
  // 外部 PowerShell 进程无法读取 app.asar 内路径。
  fs.copyFileSync(
    path.join(ROOT, 'electron', 'gui', 'win32-devtools-icon.ps1'),
    path.join(ASSETS_STAGE, 'win32-devtools-icon.ps1'),
  );
}

/** NSIS 双引号字符串转义：$ → $$，双引号 → $\"。 */
function escapeNsisString(value) {
  return value.replace(/\$/g, () => '$$').replace(/"/g, () => '$\\"');
}

/** 生成 build/installer.nsh：注入标题与安装前进程清理脚本（PowerShell 逐行 FileWrite）。 */
function generateInstallerNsh() {
  if (!fs.existsSync(INSTALLER_TEMPLATE)) fail(`缺少 NSIS 模板：${INSTALLER_TEMPLATE}`);
  if (!fs.existsSync(INSTALLER_HELPER)) fail(`缺少安装器辅助脚本：${INSTALLER_HELPER}`);
  const helper = fs.readFileSync(INSTALLER_HELPER, 'utf8').replace(/\r\n/g, '\n');
  if (/[^\x00-\x7F]/.test(helper)) {
    fail('moss-check-running.ps1 必须为纯 ASCII（NSIS FileWrite 与 PowerShell 5.1 兼容）');
  }
  const writes = helper
    .split('\n')
    .map((line) => `  FileWrite $R9 "${escapeNsisString(line)}$\\r$\\n"`)
    .join('\n');
  const template = fs.readFileSync(INSTALLER_TEMPLATE, 'utf8');
  const placeholder = '/*__MOSS_HELPER_WRITES__*/';
  if (!template.includes(placeholder)) fail(`NSIS 模板缺少占位符 ${placeholder}`);
  // 用函数 replacer：避免 String.replace 把 writes 里的 $$ 当成转义 $ 吃掉。
  const output = template.replace(placeholder, () => writes);
  fs.mkdirSync(path.dirname(INSTALLER_NSH), { recursive: true });
  fs.writeFileSync(INSTALLER_NSH, output, 'utf8');
  log(`installer script: ${INSTALLER_NSH}`);
}

function copyBackendFiles() {
  copyDir(path.join(ROOT, 'dist'), path.join(MOSS_STAGE, 'dist'));
  for (const name of ['config', 'skills', 'agent', 'browser-extension', 'mcps']) {
    const src = path.join(ROOT, name);
    if (fs.existsSync(src)) copyDir(src, path.join(MOSS_STAGE, name));
  }
  fs.mkdirSync(path.join(MOSS_STAGE, 'bin'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'bin', 'moss.js'), path.join(MOSS_STAGE, 'bin', 'moss.js'));
  fs.copyFileSync(path.join(ROOT, 'package.json'), path.join(MOSS_STAGE, 'package.json'));
  fs.copyFileSync(path.join(ROOT, 'package-lock.json'), path.join(MOSS_STAGE, 'package-lock.json'));
}

function installProductionDeps() {
  const lockPath = path.join(ROOT, 'package-lock.json');
  const pkgPath = path.join(ROOT, 'package.json');
  const hash = createHash('sha1')
    .update(fs.readFileSync(lockPath))
    .update(fs.readFileSync(pkgPath))
    .update(process.platform)
    .update(process.arch)
    .digest('hex');
  const stampPath = path.join(MOSS_STAGE, '.deps-stamp');
  const nodeModules = path.join(MOSS_STAGE, 'node_modules');
  const existing = fs.existsSync(stampPath) ? fs.readFileSync(stampPath, 'utf8').trim() : '';
  if (fs.existsSync(nodeModules) && existing === hash) {
    log('production deps up-to-date, skip npm ci');
    return;
  }

  fs.rmSync(nodeModules, { recursive: true, force: true });
  log('installing production dependencies (npm ci --omit=dev)...');
  const npm = IS_WIN ? 'npm.cmd' : 'npm';
  const result = spawnSync(npm, ['ci', '--omit=dev', '--ignore-scripts'], {
    cwd: MOSS_STAGE,
    stdio: 'inherit',
    windowsHide: true,
    shell: IS_WIN,
    env: { ...process.env, npm_config_audit: 'false', npm_config_fund: 'false' },
  });
  if (result.status !== 0) {
    fail(`npm ci failed with code ${result.status ?? 'unknown'}`);
  }
  fs.writeFileSync(stampPath, hash, 'utf8');
}

function copyBunRuntime() {
  const bun = resolveBunExecutable();
  if (!bun) {
    fail('未找到 bun 可执行文件。请安装 Bun >= 1.1.0，或设置 MOSS_BUN_BINARY。');
  }
  const target = path.join(RUNTIME_STAGE, IS_WIN ? 'bun.exe' : 'bun');
  fs.copyFileSync(bun, target);
  if (!IS_WIN) fs.chmodSync(target, 0o755);
  log(`bun runtime: ${bun} -> ${target}`);
}

function verify() {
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
    if (!fs.existsSync(item)) fail(`缺少产物：${item}`);
  }
  if (!fs.existsSync(INSTALLER_NSH)) fail(`缺少 NSIS 安装器脚本：${INSTALLER_NSH}`);
  const installerNsh = fs.readFileSync(INSTALLER_NSH, 'utf8');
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
    !fs.existsSync(path.join(DIST, 'main.js')) ||
    !fs.existsSync(path.join(DIST, 'webui', 'index.html')) ||
    !fs.existsSync(path.join(DIST, 'server-ui', 'index.html'))
  ) {
    fail(
      '缺少 dist/main.js、dist/webui/index.html 或 dist/server-ui/index.html，请先运行 npm run build',
    );
  }

  await buildElectron();
  await generateGuiIcons();

  const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
  cleanStage();
  writeAppPackageJson(rootPkg.version);
  copyAppFiles();
  generateInstallerNsh();
  copyBackendFiles();
  installProductionDeps();
  copyBunRuntime();
  verify();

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
