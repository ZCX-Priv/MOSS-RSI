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
  utimes,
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
const INSTALLER_UI_RENDERER = path.join(ROOT, 'electron', 'installer-ui', 'renderer');
const INSTALLER_UI_STAGE = path.join(APP, 'installer-ui');
const INSTALLER_TEMPLATE = path.join(ROOT, 'scripts', 'installer', 'installer.nsi.template');
const COMMON_TEMPLATE = path.join(ROOT, 'scripts', 'installer', 'common.nsh.template');
const INSTALLER_CHECK_HELPER = path.join(ROOT, 'scripts', 'installer', 'moss-check-running.ps1');
const INSTALLER_PIN_HELPER = path.join(ROOT, 'scripts', 'installer', 'moss-pin-taskbar.ps1');
const INSTALLER_EXTRACT_HELPER = path.join(
  ROOT,
  'scripts',
  'installer',
  'moss-extract-progress.ps1',
);
const INSTALLER_COPY_HELPER = path.join(ROOT, 'scripts', 'installer', 'moss-copy-runtime.ps1');
const INSTALL_SECTION_TEMPLATE = path.join(
  ROOT,
  'scripts',
  'installer',
  'install-section.nsh.template',
);
const INSTALL_FUNCTIONS_TEMPLATE = path.join(
  ROOT,
  'scripts',
  'installer',
  'install-functions.nsh.template',
);
const UNINSTALLER_TEMPLATE = path.join(ROOT, 'scripts', 'installer', 'uninstaller.nsh.template');
const INSTALLER_NSI = path.join(ROOT, 'build', 'installer.nsi');
const MOSS_COMMON_NSH = path.join(ROOT, 'build', 'moss-common.nsh');
const MOSS_ASSISTED_NSH = path.join(ROOT, 'build', 'moss-assisted-installer.nsh');
const MOSS_INSTALL_SECTION_NSH = path.join(ROOT, 'build', 'moss-install-section.nsh');
const MOSS_INSTALL_FUNCTIONS_NSH = path.join(ROOT, 'build', 'moss-install-functions.nsh');
const MOSS_UNINSTALLER_NSH = path.join(ROOT, 'build', 'moss-uninstaller.nsh');
const PRUNE_STAMP_VERSION = '2';
const IS_WIN = process.platform === 'win32';
const TOTAL_STEPS = 10;

let currentStep = 0;
let currentStepName = '';
let currentStepStartedAt = 0;
let lastReportedTenths = -1;

function log(message) {
  console.log(`[build-gui] ${message}`);
}

function finishStepTiming() {
  if (!currentStepName) return;
  const cost = ((Date.now() - currentStepStartedAt) / 1000).toFixed(1);
  console.log(`[build-gui] step ${currentStep}/${TOTAL_STEPS} ${currentStepName} done in ${cost}s`);
  currentStepName = '';
  currentStepStartedAt = 0;
}

function logStep(name) {
  finishStepTiming();
  currentStep += 1;
  currentStepName = name;
  currentStepStartedAt = Date.now();
  lastReportedTenths = -1;
  console.log(`[build-gui] step ${currentStep}/${TOTAL_STEPS} ${name}`);
}

/** 上报当前步骤内部进度（0..1），换算为整次 GUI 组装的 0.1% 进度行供 build.mjs 解析 */
function reportProgress(fraction, label) {
  if (currentStep <= 0) return;
  const clamped = Math.max(0, Math.min(1, Number.isFinite(fraction) ? fraction : 0));
  const tenths = Math.round(((currentStep - 1 + clamped) / TOTAL_STEPS) * 1000);
  if (tenths === lastReportedTenths) return;
  lastReportedTenths = tenths;
  console.log(`[build-gui] progress ${(tenths / 10).toFixed(1)} ${label}`);
}

async function countFilesRecursive(target) {
  let info;
  try {
    info = await stat(target);
  } catch {
    return 0;
  }
  if (info.isFile()) return 1;
  if (!info.isDirectory()) return 0;
  const entries = await readdir(target, { withFileTypes: true }).catch(() => []);
  // 注意：不能在并发回调里对共享变量做 `total += await ...`，否则 await 恢复后会互相覆盖
  const counts = await Promise.all(
    entries.map(async (entry) => {
      if (entry.isFile()) return 1;
      if (entry.isDirectory()) return countFilesRecursive(path.join(target, entry.name));
      return 0;
    }),
  );
  return counts.reduce((sum, count) => sum + count, 0);
}

async function countDirectories(target) {
  let total = 1;
  const entries = await readdir(target, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.isDirectory()) total += await countDirectories(path.join(target, entry.name));
  }
  return total;
}

/** 有界并发的异步任务池（用于文件拷贝，不改变结果） */
async function runWithLimit(items, limit, worker) {
  if (items.length === 0) return;
  const count = Math.max(1, Math.min(limit, items.length));
  let index = 0;
  const runners = Array.from({ length: count }, async () => {
    while (index < items.length) {
      const current = index;
      index += 1;
      await worker(items[current], current);
    }
  });
  await Promise.all(runners);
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

/** 目标文件与源文件 size/mtime 一致则跳过拷贝；写入后保留源 mtime 供下次比较 */
async function copyFileIfChanged(src, dest) {
  const [srcInfo, destInfo] = await Promise.all([stat(src), stat(dest).catch(() => null)]);
  if (
    destInfo &&
    destInfo.isFile() &&
    destInfo.size === srcInfo.size &&
    Math.abs(destInfo.mtimeMs - srcInfo.mtimeMs) <= 2
  ) {
    return false;
  }
  await copyFile(src, dest);
  await utimes(dest, srcInfo.atime, srcInfo.mtime);
  return true;
}

/**
 * 增量同步目录：源里没有的目标条目删除；文件按 size/mtime 跳过未变化的拷贝。
 * 避免每次 GUI 组装都删除并重写 dist（约 82MB）等大目录。
 */
async function syncDir(src, dest, onFile) {
  const srcInfo = await stat(src).catch(() => null);
  if (!srcInfo) return;
  if (!srcInfo.isDirectory()) {
    await copyFileIfChanged(src, dest);
    if (onFile) onFile();
    return;
  }
  const destInfo = await stat(dest).catch(() => null);
  if (destInfo && !destInfo.isDirectory()) {
    await rm(dest, { recursive: true, force: true });
  }
  await mkdir(dest, { recursive: true });
  const srcEntries = await readdir(src, { withFileTypes: true });
  const srcNames = new Set();
  const dirs = [];
  const files = [];
  const others = [];
  for (const entry of srcEntries) {
    srcNames.add(entry.name);
    if (entry.isDirectory()) dirs.push(entry);
    else if (entry.isFile()) files.push(entry);
    else others.push(entry);
  }
  // 文件并行拷贝（有界并发 8）；目录递归逐个处理；回调按处理完成的文件数上报进度
  await runWithLimit(files, 8, async (entry) => {
    await copyFileIfChanged(path.join(src, entry.name), path.join(dest, entry.name));
    if (onFile) onFile();
  });
  for (const entry of dirs) {
    await syncDir(path.join(src, entry.name), path.join(dest, entry.name), onFile);
  }
  for (const entry of others) {
    const srcPath = path.join(src, entry.name);
    const destPath = path.join(dest, entry.name);
    // 符号链接等非常规条目：清掉旧目标后按 cp 语义复制
    await rm(destPath, { recursive: true, force: true });
    await cp(srcPath, destPath, { recursive: true, force: true });
    if (onFile) onFile();
  }
  const destEntries = await readdir(dest, { withFileTypes: true });
  await runWithLimit(
    destEntries.filter((entry) => !srcNames.has(entry.name)),
    4,
    async (entry) => {
      await rm(path.join(dest, entry.name), { recursive: true, force: true });
    },
  );
}

const MOSS_STAGE_KEEP = new Set([
  'dist',
  'config',
  'skills',
  'agent',
  'browser-extension',
  'mcps',
  'node_modules',
  'package.json',
  'package-lock.json',
  '.deps-stamp',
  '.prune-stamp',
]);

async function cleanStage() {
  // APP/ASSETS 体积很小，仍整目录重建；MOSS_STAGE 的大目录与 node_modules/stamp 保留，
  // 由 syncDir / copyFileIfChanged 增量更新并清理陈旧条目。
  reportProgress(0, '清理暂存目录');
  await Promise.all([
    rm(APP, { recursive: true, force: true }),
    rm(ASSETS_STAGE, { recursive: true, force: true }),
  ]);
  await Promise.all([
    mkdir(APP, { recursive: true }),
    mkdir(MOSS_STAGE, { recursive: true }),
    mkdir(RUNTIME_STAGE, { recursive: true }),
    mkdir(ASSETS_STAGE, { recursive: true }),
  ]);
  const stageEntries = await readdir(MOSS_STAGE, { withFileTypes: true }).catch(() => []);
  await Promise.all(
    stageEntries
      .filter((entry) => !MOSS_STAGE_KEEP.has(entry.name))
      .map((entry) => rm(path.join(MOSS_STAGE, entry.name), { recursive: true, force: true })),
  );
  reportProgress(1, '清理暂存目录完成');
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
  const requiredElectronDist = [
    'main.cjs',
    'app-main.cjs',
    'installer-ui-main.cjs',
    'installer-ui-preload.cjs',
    'preload.cjs',
    'server-ui-preload.cjs',
  ];
  for (const name of requiredElectronDist) {
    if (!(await pathExists(path.join(ELECTRON_DIST, name)))) {
      fail(`electron-dist 不完整（缺少 ${name}），请先运行 npm run build`);
    }
  }
  const dirTasks = [
    { src: ELECTRON_DIST, dest: path.join(APP, 'electron-dist') },
    { src: path.join(ROOT, 'electron', 'assets'), dest: path.join(APP, 'assets') },
    { src: path.join(ROOT, 'electron', 'assets'), dest: ASSETS_STAGE },
    // 安装/卸载自绘界面静态资源（打包进 app.asar）
    { src: INSTALLER_UI_RENDERER, dest: INSTALLER_UI_STAGE },
  ];
  // 许可协议文本 + DevTools 原生窗口图标/标题栏辅助脚本（后者必须在 asar 外的 resources/assets）
  const singleFiles = [
    { src: path.join(ROOT, 'LICENSE'), dest: path.join(INSTALLER_UI_STAGE, 'LICENSE.txt') },
    {
      src: path.join(ROOT, 'electron', 'gui', 'win32-devtools-icon.ps1'),
      dest: path.join(ASSETS_STAGE, 'win32-devtools-icon.ps1'),
    },
  ];
  let total = singleFiles.length;
  for (const task of dirTasks) total += await countFilesRecursive(task.src);
  let done = 0;
  const onFile = () => {
    done += 1;
    reportProgress(done / Math.max(1, total), `拷贝 Electron 应用文件 ${done}/${total}`);
  };
  reportProgress(0, `拷贝 Electron 应用文件 0/${total}`);
  await Promise.all(dirTasks.map((task) => syncDir(task.src, task.dest, onFile)));
  for (const file of singleFiles) {
    await copyFile(file.src, file.dest);
    onFile();
  }
  reportProgress(1, '拷贝 Electron 应用文件完成');
}

/** 递归统计目录总字节数（用于 ESTIMATED_SIZE，跳过运行期 GetSize 遍历） */
async function dirSizeBytes(target) {
  let info;
  try {
    info = await stat(target);
  } catch {
    return 0;
  }
  if (info.isFile()) return info.size;
  if (!info.isDirectory()) return 0;
  const entries = await readdir(target, { withFileTypes: true }).catch(() => []);
  const sizes = await Promise.all(
    entries.map((entry) => {
      const full = path.join(target, entry.name);
      if (entry.isFile()) {
        return stat(full)
          .then((item) => item.size)
          .catch(() => 0);
      }
      if (entry.isDirectory()) return dirSizeBytes(full);
      return Promise.resolve(0);
    }),
  );
  return sizes.reduce((sum, size) => sum + size, 0);
}

/** 生成 build/installer.nsi 与配套 .nsh（由 scripts/installer/*.template 直接复制） */
async function generateInstallerNsh() {
  const requiredInputs = [
    ['安装器脚本模板', INSTALLER_TEMPLATE],
    ['公共脚本模板', COMMON_TEMPLATE],
    ['安装节模板', INSTALL_SECTION_TEMPLATE],
    ['安装函数模板', INSTALL_FUNCTIONS_TEMPLATE],
    ['卸载器模板', UNINSTALLER_TEMPLATE],
    ['进程检查脚本', INSTALLER_CHECK_HELPER],
    ['任务栏固定脚本', INSTALLER_PIN_HELPER],
    ['解压进度脚本', INSTALLER_EXTRACT_HELPER],
    ['复制进度脚本', INSTALLER_COPY_HELPER],
  ];
  for (const [label, filePath] of requiredInputs) {
    if (!(await pathExists(filePath))) fail(`缺少${label}：${filePath}`);
  }
  for (const [label, filePath] of [
    ['moss-check-running.ps1', INSTALLER_CHECK_HELPER],
    ['moss-pin-taskbar.ps1', INSTALLER_PIN_HELPER],
    ['moss-extract-progress.ps1', INSTALLER_EXTRACT_HELPER],
    ['moss-copy-runtime.ps1', INSTALLER_COPY_HELPER],
  ]) {
    const content = await readFile(filePath, 'utf8');
    if (/[^\x00-\x7F]/.test(content)) {
      fail(`${label} 必须为纯 ASCII（PowerShell 5.1 与 NSIS 兼容）`);
    }
  }
  const [installerNsiRaw, commonNsh, installSectionNsh, installFunctionsNsh, uninstallerNsh] =
    await Promise.all([
      readFile(INSTALLER_TEMPLATE, 'utf8'),
      readFile(COMMON_TEMPLATE, 'utf8'),
      readFile(INSTALL_SECTION_TEMPLATE, 'utf8'),
      readFile(INSTALL_FUNCTIONS_TEMPLATE, 'utf8'),
      readFile(UNINSTALLER_TEMPLATE, 'utf8'),
    ]);
  if (!installerNsiRaw.includes('__MOSS_ESTIMATED_SIZE__')) {
    fail('installer.nsi.template 缺少 __MOSS_ESTIMATED_SIZE__ 占位符');
  }
  const estimatedBytes =
    (await dirSizeBytes(APP)) +
    (await dirSizeBytes(RESOURCES)) +
    (await dirSizeBytes(path.join(ROOT, 'node_modules', 'electron', 'dist')));
  const estimatedKb = Math.max(1, Math.ceil(estimatedBytes / 1024));
  const installerNsi = installerNsiRaw.replace('__MOSS_ESTIMATED_SIZE__', String(estimatedKb));
  log(`estimated install size: ${estimatedKb} KB`);
  await mkdir(path.dirname(INSTALLER_NSI), { recursive: true });
  await Promise.all([
    writeFile(INSTALLER_NSI, installerNsi, 'utf8'),
    writeFile(MOSS_COMMON_NSH, commonNsh, 'utf8'),
    writeFile(MOSS_INSTALL_SECTION_NSH, installSectionNsh, 'utf8'),
    writeFile(MOSS_INSTALL_FUNCTIONS_NSH, installFunctionsNsh, 'utf8'),
    writeFile(MOSS_UNINSTALLER_NSH, uninstallerNsh, 'utf8'),
  ]);
  // 旧版 MUI 页面脚本已废弃，清理历史生成物
  await rm(MOSS_ASSISTED_NSH, { force: true });
  log(`installer nsi: ${INSTALLER_NSI}`);
  log(`common: ${MOSS_COMMON_NSH}`);
  log(`install section: ${MOSS_INSTALL_SECTION_NSH}`);
  log(`install functions: ${MOSS_INSTALL_FUNCTIONS_NSH}`);
  log(`uninstaller script: ${MOSS_UNINSTALLER_NSH}`);
  reportProgress(1, '安装器脚本生成完成');
}

async function copyBackendFiles() {
  // 各目标互不重叠：并行增量同步；未变化文件按 size/mtime 跳过，源目录消失时清理陈旧副本
  const dirNames = ['dist', 'config', 'skills', 'agent', 'browser-extension', 'mcps'];
  const dirTasks = [];
  const removeTasks = [];
  let total = 3; // bin/moss.js + package.json + package-lock.json
  for (const name of dirNames) {
    const src = path.join(ROOT, name);
    const dest = path.join(MOSS_STAGE, name);
    if (await pathExists(src)) {
      dirTasks.push({ src, dest });
      total += await countFilesRecursive(src);
    } else {
      removeTasks.push(rm(dest, { recursive: true, force: true }));
    }
  }
  let done = 0;
  const onFile = () => {
    done += 1;
    reportProgress(done / Math.max(1, total), `拷贝后端文件 ${done}/${total}`);
  };
  reportProgress(0, `拷贝后端文件 0/${total}`);
  const tasks = dirTasks.map((task) => syncDir(task.src, task.dest, onFile));
  tasks.push(
    (async () => {
      await mkdir(path.join(MOSS_STAGE, 'bin'), { recursive: true });
      await copyFileIfChanged(
        path.join(ROOT, 'bin', 'moss.js'),
        path.join(MOSS_STAGE, 'bin', 'moss.js'),
      );
      onFile();
    })(),
  );
  tasks.push(
    (async () => {
      await copyFileIfChanged(
        path.join(ROOT, 'package.json'),
        path.join(MOSS_STAGE, 'package.json'),
      );
      onFile();
    })(),
  );
  tasks.push(
    (async () => {
      await copyFileIfChanged(
        path.join(ROOT, 'package-lock.json'),
        path.join(MOSS_STAGE, 'package-lock.json'),
      );
      onFile();
    })(),
  );
  await Promise.all([...tasks, ...removeTasks]);
  reportProgress(1, '拷贝后端文件完成');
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
    reportProgress(1, '生产依赖已是最新');
    return;
  }

  reportProgress(0.05, '安装生产依赖（npm ci）');
  await rm(nodeModules, { recursive: true, force: true });
  await rm(path.join(MOSS_STAGE, '.prune-stamp'), { force: true });
  log('installing production dependencies (npm ci --omit=dev)...');
  const code = await runNpmCi(MOSS_STAGE);
  if (code !== 0) {
    fail(`npm ci failed with code ${code}`);
  }
  await writeFile(stampPath, hash, 'utf8');
  reportProgress(1, '生产依赖安装完成');
}

/**
 * 清理 node_modules 中运行期不需要的文件（异步分片）：
 * - 所有 *.map source map（约 59MB）
 * - officeparser 的浏览器 bundle（browser / slim / native-pdf，约 35MB；Node/Bun 走 dist/index.js|mjs）
 * - *.d.ts / *.d.cts / *.d.mts 类型声明（约 1800+ 文件；运行期不加载）
 * - zod/src 下的 TypeScript 源码（运行期 exports 走 *.js/*.cjs）
 * 显著减少打包体积与安装解压文件数，不改变运行时行为。
 */
async function pruneNodeModules() {
  const nodeModules = path.join(MOSS_STAGE, 'node_modules');
  const stamp = path.join(MOSS_STAGE, '.prune-stamp');
  let stampValue = '';
  try {
    stampValue = (await readFile(stamp, 'utf8')).trim();
  } catch {
    stampValue = '';
  }
  if (stampValue === PRUNE_STAMP_VERSION && (await pathExists(nodeModules))) {
    log('node_modules prune up-to-date, skip');
    reportProgress(1, 'node_modules 无需清理');
    return;
  }
  if (!(await pathExists(nodeModules))) {
    fail('node_modules 不存在，无法清理冗余文件');
  }
  const totalDirs = Math.max(1, await countDirectories(nodeModules));
  reportProgress(0.02, '清理 node_modules 冗余文件');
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
      const isDeclaration = /\.(?:d\.ts|d\.cts|d\.mts)$/i.test(entry.name);
      const isZodSource = full.includes(
        `${path.sep}node_modules${path.sep}zod${path.sep}src${path.sep}`,
      );
      if (!isSourceMap && !isOfficeBrowserBundle && !isDeclaration && !isZodSource) continue;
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
    if (visited % 10 === 0) {
      reportProgress(
        Math.min(0.98, visited / totalDirs),
        `清理 node_modules 冗余文件（${Math.min(visited, totalDirs)}/${totalDirs} 目录）`,
      );
    }
    if (visited % 20 === 0) await new Promise((resolve) => setImmediate(resolve));
  }
  await writeFile(stamp, PRUNE_STAMP_VERSION, 'utf8');
  log(`pruned node_modules: ${removedFiles} files, ${(removedBytes / 1024 / 1024).toFixed(1)} MB`);
  reportProgress(1, '清理 node_modules 冗余文件完成');
}

async function copyBunRuntime() {
  const bun = await resolveBunExecutable();
  if (!bun) {
    fail('未找到 bun 可执行文件。请安装 Bun >= 1.1.0，或设置 MOSS_BUN_BINARY。');
  }
  reportProgress(0.05, '拷贝 Bun 运行时');
  const target = path.join(RUNTIME_STAGE, IS_WIN ? 'bun.exe' : 'bun');
  const changed = await copyFileIfChanged(bun, target);
  if (!IS_WIN) await chmod(target, 0o755);
  log(changed ? `bun runtime: ${bun} -> ${target}` : 'bun runtime up-to-date, skip copy');
  reportProgress(1, changed ? 'Bun 运行时拷贝完成' : 'Bun 运行时已是最新');
}

async function verify() {
  const required = [
    path.join(APP, 'package.json'),
    path.join(APP, 'electron-dist', 'main.cjs'),
    path.join(APP, 'electron-dist', 'app-main.cjs'),
    path.join(APP, 'electron-dist', 'installer-ui-main.cjs'),
    path.join(APP, 'electron-dist', 'installer-ui-preload.cjs'),
    path.join(APP, 'electron-dist', 'preload.cjs'),
    path.join(APP, 'electron-dist', 'server-ui-preload.cjs'),
    path.join(APP, 'installer-ui', 'index.html'),
    path.join(APP, 'installer-ui', 'styles.css'),
    path.join(APP, 'installer-ui', 'app.js'),
    path.join(APP, 'installer-ui', 'LICENSE.txt'),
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
  for (let i = 0; i < required.length; i += 1) {
    const item = required[i];
    if (!(await pathExists(item))) fail(`缺少产物：${item}`);
    if (i === 0 || (i + 1) % 5 === 0 || i === required.length - 1) {
      reportProgress(((i + 1) / required.length) * 0.6, `校验暂存产物 ${i + 1}/${required.length}`);
    }
  }

  const entryCjs = await readFile(path.join(APP, 'electron-dist', 'main.cjs'), 'utf8');
  if (
    !entryCjs.includes("require('./installer-ui-main.cjs')") ||
    !entryCjs.includes("require('./app-main.cjs')")
  ) {
    fail('electron-dist/main.cjs 入口分发器内容不完整');
  }

  for (const [label, filePath] of [
    ['NSIS 安装脚本', INSTALLER_NSI],
    ['公共 NSIS 脚本', MOSS_COMMON_NSH],
    ['安装节脚本', MOSS_INSTALL_SECTION_NSH],
    ['安装函数脚本', MOSS_INSTALL_FUNCTIONS_NSH],
    ['卸载器脚本', MOSS_UNINSTALLER_NSH],
  ]) {
    if (!(await pathExists(filePath))) fail(`缺少${label}：${filePath}`);
  }
  if (await pathExists(MOSS_ASSISTED_NSH)) {
    fail(`旧版 MUI 页面脚本未清理：${MOSS_ASSISTED_NSH}`);
  }

  const installerNsi = await readFile(INSTALLER_NSI, 'utf8');
  if (
    !installerNsi.includes('ManifestDPIAware true') ||
    !installerNsi.includes('RequestExecutionLevel admin') ||
    !installerNsi.includes('moss-common.nsh') ||
    !installerNsi.includes('moss-install-functions.nsh') ||
    !installerNsi.includes('moss-install-section.nsh') ||
    !installerNsi.includes('moss-uninstaller.nsh') ||
    !installerNsi.includes('Caption "MOSS 安装程序"') ||
    !installerNsi.includes('SimpChinese.nlf') ||
    !installerNsi.includes('moss-worker') ||
    !installerNsi.includes('moss-prefetch') ||
    !installerNsi.includes('moss-cleanup') ||
    !installerNsi.includes('MOSS_LaunchUiBootstrap') ||
    !installerNsi.includes('MOSS_PrefetchPayload') ||
    !installerNsi.includes('MOSS_Cleanup') ||
    !installerNsi.includes('ESTIMATED_SIZE') ||
    installerNsi.includes('__MOSS_ESTIMATED_SIZE__') ||
    installerNsi.includes('Page instfiles') ||
    installerNsi.includes('moss-app.7z')
  ) {
    fail(
      'build/installer.nsi 内容不完整（缺少 DPI/管理员权限、自绘启动或 worker/prefetch/cleanup 路由）',
    );
  }

  const commonNsh = await readFile(MOSS_COMMON_NSH, 'utf8');
  if (
    !commonNsh.includes('Icon "${MUI_ICON}"') ||
    !commonNsh.includes('UninstallIcon') ||
    !commonNsh.includes('ShowUninstDetails hide') ||
    !commonNsh.includes('nsProcess::_FindProcess') ||
    !commonNsh.includes('customCheckAppRunning') ||
    !commonNsh.includes('moss-check-running.ps1') ||
    !commonNsh.includes('moss-check.status') ||
    !commonNsh.includes('mossWorkDir') ||
    !commonNsh.includes('mossOldDir') ||
    commonNsh.includes('ShowInstDetails show') ||
    commonNsh.includes('nevershow')
  ) {
    fail('build/moss-common.nsh 内容不完整（缺少图标/快速进程检查或仍保留原生解压详情）');
  }

  const installFunctions = await readFile(MOSS_INSTALL_FUNCTIONS_NSH, 'utf8');
  if (
    !installFunctions.includes('Function MOSS_Install') ||
    !installFunctions.includes('Function MOSS_LaunchUiBootstrap') ||
    !installFunctions.includes('Function MOSS_PrefetchPayload') ||
    !installFunctions.includes('Function MOSS_Cleanup') ||
    !installFunctions.includes('Function MOSS_WriteProgress') ||
    !installFunctions.includes('Function MOSS_Fail') ||
    !installFunctions.includes('Function MOSS_ApplyShortcuts') ||
    !installFunctions.includes('Function MOSS_ApplyDataDirEnv') ||
    !installFunctions.includes('Function MOSS_PinTaskbarIfNeeded') ||
    !installFunctions.includes('Function MOSS_PrepareTargetDir') ||
    !installFunctions.includes('Function MOSS_PostInstall') ||
    !installFunctions.includes('Function MOSS_ValidatePayload') ||
    !installFunctions.includes('Function MOSS_NormalizeDir') ||
    !installFunctions.includes('moss-ui.7z') ||
    !installFunctions.includes('moss-payload.7z') ||
    !installFunctions.includes('moss-extract-progress.ps1') ||
    !installFunctions.includes('moss-copy-runtime.ps1') ||
    !installFunctions.includes('7za.exe') ||
    !installFunctions.includes('target-touched.flag') ||
    !installFunctions.includes('WriteUninstaller') ||
    !installFunctions.includes('MOSS_DATA_DIR') ||
    !installFunctions.includes('--moss-installer-ui') ||
    !installFunctions.includes('-Dest "$INSTDIR"') ||
    installFunctions.includes('Rename "$mossStageDir"') ||
    installFunctions.includes('Nsis7z::ExtractWithDetails') ||
    installFunctions.includes('MOSS_InteractiveSetup') ||
    installFunctions.includes('moss-splash') ||
    installFunctions.includes('installer-splash.bmp') ||
    installFunctions.includes('MOSS_StopSplash')
  ) {
    fail('build/moss-install-functions.nsh 内容不完整或仍包含已废弃的原生解压/启动画面逻辑');
  }

  const uninstallerNsh = await readFile(MOSS_UNINSTALLER_NSH, 'utf8');
  if (
    !uninstallerNsh.includes('Function un.MOSS_UninstallCore') ||
    !uninstallerNsh.includes('Function un.MOSS_LaunchUninstallUi') ||
    !uninstallerNsh.includes('--moss-uninstaller-ui') ||
    !uninstallerNsh.includes('ui-exit.flag') ||
    !uninstallerNsh.includes('customCheckAppRunning') ||
    !uninstallerNsh.includes('MOSS_DATA_DIR') ||
    !uninstallerNsh.includes('moss-pid-file') ||
    !uninstallerNsh.includes('MOSS_RemoveDirFast') ||
    uninstallerNsh.includes('!insertmacro CHECK_APP_RUNNING') ||
    uninstallerNsh.includes('moss-splash') ||
    uninstallerNsh.includes('installer-splash-un.bmp') ||
    uninstallerNsh.includes('MOSS_StopSplash')
  ) {
    fail('build/moss-uninstaller.nsh 内容不完整或仍包含已废弃的启动画面逻辑');
  }

  const installSection = await readFile(MOSS_INSTALL_SECTION_NSH, 'utf8');
  if (
    !installSection.includes('Call MOSS_Install') ||
    installSection.includes('installApplicationFiles')
  ) {
    fail('build/moss-install-section.nsh 未改为单指令 Call MOSS_Install');
  }
  reportProgress(1, '暂存产物校验通过');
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
    (await pathExists(path.join(ELECTRON_DIST, 'app-main.cjs'))) &&
    (await pathExists(path.join(ELECTRON_DIST, 'installer-ui-main.cjs'))) &&
    (await pathExists(path.join(ELECTRON_DIST, 'installer-ui-preload.cjs'))) &&
    (await pathExists(path.join(ELECTRON_DIST, 'preload.cjs'))) &&
    (await pathExists(path.join(ELECTRON_DIST, 'server-ui-preload.cjs')));
  if (!electronReady) {
    log('electron-dist 缺失，重新构建 Electron 产物');
    await buildElectron();
  }
  reportProgress(1, 'Electron 产物就绪');

  logStep('确保图标资源');
  if (!(await pathExists(path.join(ROOT, 'electron', 'assets', 'icon.png')))) {
    await generateGuiIcons();
  }
  reportProgress(1, '图标资源就绪');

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

  finishStepTiming();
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
