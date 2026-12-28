// scripts/build.mjs
// MOSS 构建脚本：构建后端 (Bun) + 前端 (Vite) + 静态资产拷贝 + GUI 资源组装 + 打包。
// 使用：node scripts/build.mjs
//
// 设计：
// - 全链路异步：fs/promises + 异步 spawn（pipe 读取输出），不使用 *Sync 文件 IO / spawnSync；
// - 编译阶段各任务并行，按阶段权重输出总进度条（TTY 单行刷新，非 TTY 逐行）；
// - 子进程输出按行捕获到环形缓冲，失败时打印尾部，避免刷屏干扰进度条；
// - 打包阶段单次调用 electron-builder：nsis 与 portable 共享同一份 app 压缩包（只压缩一次）；
// - 产物校验完成后显式 process.exit(0)。

import { spawn } from 'node:child_process';
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import { dirname, join, resolve } from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

import { buildElectron } from './build-electron.mjs';
import { buildServerUi } from './build-server-ui.mjs';
import { BuildProgress } from './lib/build-progress.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const ROOT = resolve(__dirname, '..');

const DIST = resolve(ROOT, 'dist');
const WEBUI = resolve(ROOT, 'UI', 'WebUI');
const WEBUI_DIST = resolve(DIST, 'webui');
const TUI = resolve(ROOT, 'UI', 'TUI');
const TUI_OUT = resolve(DIST, 'tui', 'index.mjs');
const BACKEND_OUT = resolve(DIST, 'main.js');
const VOICE_WORKER_OUT = resolve(DIST, 'voice-engine-worker.js');
const UI_ENV_OUT = resolve(DIST, 'ui-environment.mjs');
const CLI_REG_OUT = resolve(DIST, 'cli-registration.mjs');
const BUILD_GUI_SCRIPT = resolve(ROOT, 'scripts', 'build-gui.mjs');
const ELECTRON_BUILDER_CLI = resolve(ROOT, 'node_modules', 'electron-builder', 'cli.js');
const RELEASE_DIR = resolve(ROOT, 'release');
const SKIP_PACKAGE = process.argv.includes('--no-package');

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const IS_LINUX = process.platform === 'linux';
const VERBOSE = process.env.MOSS_BUILD_VERBOSE === '1';
const STARTED_AT = Date.now();

const progress = new BuildProgress([
  { id: 'clean', label: '清理 dist', weight: 1 },
  { id: 'backend', label: 'backend (bun)', weight: 6 },
  { id: 'voice', label: 'voice worker (bun)', weight: 3 },
  { id: 'cli', label: 'cli helpers (bun)', weight: 2 },
  { id: 'webuiVite', label: 'webui (vite)', weight: 14 },
  { id: 'webuiTsc', label: 'webui typecheck (tsc)', weight: 7 },
  { id: 'tui', label: 'tui (esbuild)', weight: 3 },
  { id: 'electron', label: 'electron (esbuild)', weight: 2 },
  { id: 'serverUi', label: 'serverui (vite+tsc)', weight: 3 },
  { id: 'assets', label: 'assets copy', weight: 2 },
  { id: 'verifyArtifacts', label: '产物校验', weight: 2 },
  { id: 'guiStage', label: 'GUI 资源组装', weight: 20 },
  { id: 'packaging', label: 'electron-builder 打包', weight: 30 },
  { id: 'releaseVerify', label: 'release 校验', weight: 3 },
]);

function elapsed() {
  return ((Date.now() - STARTED_AT) / 1000).toFixed(2);
}

function log(msg) {
  progress.log(`[build +${elapsed()}s] ${msg}`);
}

function error(msg) {
  progress.stop();
  console.error(`[build +${elapsed()}s] ERROR: ${msg}`);
}

class BuildFailure extends Error {}

async function pathExists(path) {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * 异步执行子进程：实时按行读取 stdout/stderr（防止管道满死锁），保存环形缓冲；
 * 正常输出不刷屏（verbose 时实时透传），失败时由调用方打印缓冲尾部。
 */
function spawnTask(command, args, opts = {}) {
  const { cwd = ROOT, env, shell = false, onLine } = opts;
  return new Promise((resolvePromise) => {
    let child;
    try {
      child = spawn(command, args, {
        cwd,
        env,
        shell,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
    } catch (err) {
      resolvePromise({ code: -1, error: err, tail: [] });
      return;
    }
    const tail = [];
    const pushLine = (line) => {
      if (!line) return;
      tail.push(line);
      if (tail.length > 200) tail.shift();
      if (VERBOSE) progress.log(`  │ ${line}`);
      if (onLine) {
        try {
          onLine(line);
        } catch {
          // 进度解析失败不影响构建
        }
      }
    };
    const wire = (stream) => {
      if (!stream) return;
      const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
      rl.on('line', (line) => pushLine(line.trimEnd()));
    };
    wire(child.stdout);
    wire(child.stderr);
    child.on('error', (err) => resolvePromise({ code: -1, error: err, tail }));
    child.on('close', (code, signal) => resolvePromise({ code: code ?? -1, signal, tail }));
  });
}

function printTail(label, result) {
  const lines = result.tail ?? [];
  if (lines.length > 0) {
    console.error(`\n----- ${label} 输出（末尾 ${lines.length} 行）-----`);
    for (const line of lines) console.error(line);
    console.error(`----- ${label} 输出结束 -----\n`);
  }
}

async function runTask(label, command, args, opts = {}) {
  const taskStart = Date.now();
  const result = await spawnTask(command, args, opts);
  const cost = ((Date.now() - taskStart) / 1000).toFixed(2);
  if (result.error) {
    throw new BuildFailure(`${label} failed to spawn: ${result.error.message}`);
  }
  if (result.code !== 0) {
    printTail(label, result);
    throw new BuildFailure(
      `${label} exited with ${result.code === -1 ? `signal ${result.signal ?? 'unknown'}` : `code ${result.code}`}`,
    );
  }
  log(`${label} done in ${cost}s`);
  return cost;
}

/** 解析 bun 真实可执行文件路径（Windows 上 npm 全局 shim 需找 bun.exe） */
async function resolveBunExecutable() {
  const exe = IS_WIN ? 'bun.exe' : 'bun';
  const candidates = [];
  if (process.env.BUN_INSTALL) candidates.push(join(process.env.BUN_INSTALL, 'bin', exe));
  candidates.push(join(os.homedir(), '.bun', 'bin', exe));
  for (const dir of (process.env.PATH ?? '').split(process.platform === 'win32' ? ';' : ':')) {
    if (!dir) continue;
    candidates.push(join(dir, exe));
    candidates.push(join(dir, 'node_modules', 'bun', 'bin', exe));
  }
  for (const candidate of candidates) {
    if (await pathExists(candidate)) return candidate;
  }
  return null;
}

async function runBunTask(label, args) {
  const bunPath = await resolveBunExecutable();
  if (bunPath) return runTask(label, bunPath, args);
  if (IS_WIN) {
    return runTask(label, `bun ${args.map(shellQuote).join(' ')}`, [], { shell: true });
  }
  return runTask(label, 'bun', args);
}

function shellQuote(arg) {
  return /^[A-Za-z0-9_@%+=:,./\\-]+$/.test(arg) ? arg : `"${arg.replace(/"/g, '\\"')}"`;
}

// ============================================================================
// 步骤 1: 清理 dist
// ============================================================================
async function cleanDist() {
  await rm(DIST, { recursive: true, force: true });
  await mkdir(DIST, { recursive: true });
}

// ============================================================================
// 步骤 2: 构建后端 (Bun build -> dist/main.js)
// ============================================================================
async function buildBackend() {
  const entry = resolve(ROOT, 'src/main.ts');
  if (!(await pathExists(entry))) {
    throw new BuildFailure(`Backend entry not found: ${entry}`);
  }
  const args = [
    'build',
    entry,
    '--outdir',
    DIST,
    '--target',
    'bun',
    '--format',
    'esm',
    '--minify-syntax',
    '--minify-whitespace',
    '--minify-identifiers',
    '--splitting',
    '--external',
    'sherpa-onnx-node',
    '--external',
    'sharp',
    '--external',
    '@tencent-connect/qqbot-nodejs',
    '--external',
    '@tencent-connect/qqbot-connector',
  ];
  await runBunTask('backend (bun)', args);
  if (!(await pathExists(BACKEND_OUT))) {
    throw new BuildFailure(`Backend build output not found: ${BACKEND_OUT}`);
  }
}

/** 构建语音识别 Worker（独立单文件入口） */
async function buildVoiceWorker() {
  const entry = resolve(ROOT, 'src', 'modules', 'voice', 'engine-worker.ts');
  if (!(await pathExists(entry))) {
    throw new BuildFailure(`Voice worker entry not found: ${entry}`);
  }
  const args = [
    'build',
    entry,
    '--outfile',
    VOICE_WORKER_OUT,
    '--target',
    'bun',
    '--format',
    'esm',
    '--minify-syntax',
    '--minify-whitespace',
    '--minify-identifiers',
    '--external',
    'sherpa-onnx-node',
  ];
  await runBunTask('voice worker (bun)', args);
  if (!(await pathExists(VOICE_WORKER_OUT))) {
    throw new BuildFailure(`Voice worker output not found: ${VOICE_WORKER_OUT}`);
  }
}

/** 构建公开 CLI 依赖的独立 Node 模块（ui-environment / cli-registration） */
async function buildCliHelpers() {
  const targets = [
    {
      entry: resolve(ROOT, 'src', 'core', 'ui-environment.ts'),
      out: UI_ENV_OUT,
      label: 'cli helper (ui-environment)',
    },
    {
      entry: resolve(ROOT, 'src', 'cli', 'cli-registration.ts'),
      out: CLI_REG_OUT,
      label: 'cli helper (cli-registration)',
    },
  ];
  for (const target of targets) {
    if (!(await pathExists(target.entry))) {
      throw new BuildFailure(`CLI helper entry not found: ${target.entry}`);
    }
    const args = [
      'build',
      target.entry,
      '--outfile',
      target.out,
      '--target',
      'node',
      '--format',
      'esm',
      '--minify-syntax',
      '--minify-whitespace',
      '--minify-identifiers',
    ];
    await runBunTask(target.label, args);
    if (!(await pathExists(target.out))) {
      throw new BuildFailure(`Missing artifact: ${target.out}`);
    }
  }
}

// ============================================================================
// 步骤 3: 复制 tools / 扩展 / prompts，并生成工具清单（全异步）
// ============================================================================
async function generateToolConfigManifest() {
  const src = resolve(ROOT, 'src', 'modules', 'tools');
  const destDir = resolve(DIST, 'modules', 'tools');
  let entries = [];
  try {
    entries = await readdir(src, { withFileTypes: true });
  } catch {
    entries = [];
  }
  const manifests = (
    await Promise.all(
      entries
        .filter((entry) => entry.isDirectory())
        .map(async (entry) => {
          const toolJson = resolve(src, entry.name, 'tool.json');
          try {
            const manifest = JSON.parse(await readFile(toolJson, 'utf8'));
            if (typeof manifest.name !== 'string') return null;
            return { dir: entry.name, manifest };
          } catch {
            return null;
          }
        }),
    )
  ).filter(Boolean);
  const tools = manifests.map(({ manifest }) => ({ name: manifest.name, config: manifest.config }));
  await mkdir(destDir, { recursive: true });
  await Promise.all([
    writeFile(
      resolve(destDir, '_tools.json'),
      JSON.stringify({ version: 1, tools: manifests }, null, 2),
      'utf8',
    ),
    writeFile(
      resolve(destDir, '_config-manifest.json'),
      JSON.stringify({ version: 1, tools }, null, 2),
      'utf8',
    ),
  ]);
  return tools.length;
}

async function copyRuntimeSources() {
  const srcRoot = resolve(ROOT, 'src');
  const dirs = ['core', 'utils', 'types', 'modules'];
  await Promise.all(
    dirs.map(async (dir) => {
      const src = resolve(srcRoot, dir);
      if (!(await pathExists(src))) {
        throw new BuildFailure(`Runtime source directory not found: ${src}`);
      }
      await cp(src, resolve(DIST, dir), {
        recursive: true,
        filter: (srcPath) => !srcPath.endsWith('.test.ts'),
      });
    }),
  );
}

async function copyBrowserExtension() {
  const src = resolve(ROOT, 'browser-extension');
  if (!(await pathExists(src))) {
    throw new BuildFailure(`Browser extension source not found: ${src}`);
  }
  await cp(src, resolve(DIST, 'browser-extension'), { recursive: true });
}

async function copyAgentPrompts() {
  const src = resolve(ROOT, 'agent');
  const dest = resolve(DIST, 'agent');
  if (!(await pathExists(src))) {
    throw new BuildFailure(`Agent prompts source not found: ${src}`);
  }
  await rm(dest, { recursive: true, force: true });
  await cp(src, dest, { recursive: true });
}

// ============================================================================
// 步骤 4: 构建前端 (Vite build -> dist/webui/) + 类型检查（并行）
// ============================================================================
function resolveWebuiBin(relativePath) {
  return resolve(WEBUI, relativePath);
}

async function buildFrontend() {
  const viteBin = resolveWebuiBin('node_modules/vite/bin/vite.js');
  const tscBin = resolveWebuiBin('node_modules/typescript/bin/tsc');
  if (!(await pathExists(resolve(WEBUI, 'package.json')))) {
    throw new BuildFailure(`WebUI directory not found: ${WEBUI}`);
  }
  const viteTask = (async () => {
    progress.begin('webuiVite');
    const started = Date.now();
    await runTask('webui (vite)', process.execPath, [viteBin, 'build'], { cwd: WEBUI });
    progress.finish('webuiVite', Date.now() - started);
  })();
  const tscTask = (async () => {
    progress.begin('webuiTsc');
    const started = Date.now();
    await runTask('webui typecheck (tsc)', process.execPath, [tscBin, '--noEmit'], { cwd: WEBUI });
    progress.finish('webuiTsc', Date.now() - started);
  })();
  await Promise.all([viteTask, tscTask]);
  if (!(await pathExists(WEBUI_DIST))) {
    throw new BuildFailure(`WebUI build output not found: ${WEBUI_DIST}`);
  }
}

// ============================================================================
// 步骤 4b: 构建 TUI（esbuild 单文件 → dist/tui/index.mjs）
// ============================================================================
async function buildTui() {
  const buildScript = resolve(TUI, 'scripts', 'build.mjs');
  if (!(await pathExists(resolve(TUI, 'package.json')))) {
    throw new BuildFailure(`TUI directory not found: ${TUI}`);
  }
  if (!(await pathExists(buildScript))) {
    throw new BuildFailure(`TUI build script not found: ${buildScript}`);
  }
  await runTask('tui (esbuild)', process.execPath, [buildScript], { cwd: TUI });
  if (!(await pathExists(TUI_OUT))) {
    throw new BuildFailure(`TUI build output not found: ${TUI_OUT}`);
  }
}

// ============================================================================
// 步骤 5: 校验关键产物
// ============================================================================
async function verifyArtifacts() {
  const required = [
    BACKEND_OUT,
    VOICE_WORKER_OUT,
    UI_ENV_OUT,
    CLI_REG_OUT,
    WEBUI_DIST,
    resolve(WEBUI_DIST, 'index.html'),
    TUI_OUT,
    resolve(ROOT, 'electron-dist', 'main.cjs'),
    resolve(ROOT, 'electron-dist', 'preload.cjs'),
    resolve(ROOT, 'electron-dist', 'server-ui-preload.cjs'),
    resolve(DIST, 'server-ui', 'index.html'),
    resolve(DIST, 'server-ui', 'assets'),
  ];
  const missing = [];
  for (const p of required) {
    if (!(await pathExists(p))) missing.push(p);
  }
  if (missing.length > 0) {
    throw new BuildFailure(`Missing artifact: ${missing.join(', ')}`);
  }
  const serverUiAssets = await readdir(resolve(DIST, 'server-ui', 'assets'));
  if (
    !serverUiAssets.some((name) => name.endsWith('.js')) ||
    !serverUiAssets.some((name) => name.endsWith('.css'))
  ) {
    throw new BuildFailure('ServerUI assets incomplete (need .js and .css)');
  }
}

// ============================================================================
// 步骤 6: GUI 资源组装 + electron-builder 打包 + release 产物校验
// ============================================================================
async function readRootVersion() {
  const pkgPath = resolve(ROOT, 'package.json');
  const pkg = JSON.parse(await readFile(pkgPath, 'utf8'));
  if (typeof pkg.version !== 'string' || !pkg.version) {
    throw new BuildFailure(`Missing version in ${pkgPath}`);
  }
  return pkg.version;
}

function expectedReleaseArtifacts(version) {
  if (IS_WIN) {
    return [
      join(RELEASE_DIR, `MOSS-${version}-win-x64-setup.exe`),
      join(RELEASE_DIR, `MOSS-${version}-win-x64-portable.exe`),
      join(RELEASE_DIR, 'win-unpacked', 'MOSS.exe'),
    ];
  }
  if (IS_MAC) {
    return [
      join(RELEASE_DIR, `MOSS-${version}-mac-${process.arch}.dmg`),
      join(RELEASE_DIR, `MOSS-${version}-mac-${process.arch}.zip`),
    ];
  }
  if (IS_LINUX) {
    return [
      join(RELEASE_DIR, `MOSS-${version}-linux-x64.AppImage`),
      join(RELEASE_DIR, `MOSS-${version}-linux-x64.deb`),
    ];
  }
  throw new BuildFailure(`Unsupported packaging platform: ${process.platform}`);
}

async function verifyReleaseArtifacts() {
  const version = await readRootVersion();
  const expected = expectedReleaseArtifacts(version);
  for (const artifact of expected) {
    if (!(await pathExists(artifact))) {
      throw new BuildFailure(`Missing release artifact: ${artifact}`);
    }
    const info = await stat(artifact);
    if (info.size <= 0) {
      throw new BuildFailure(`Empty release artifact: ${artifact}`);
    }
    log(`release artifact: ${artifact} (${(info.size / 1024 / 1024).toFixed(2)} MB)`);
  }
  if (IS_WIN) {
    const backendRoot = join(RELEASE_DIR, 'win-unpacked', 'resources', 'moss');
    const requiredBackendPaths = [
      join(backendRoot, 'dist', 'core', 'i18n.ts'),
      join(backendRoot, 'dist', 'utils', 'fs.ts'),
      join(backendRoot, 'dist', 'modules', 'tools', '_tools.json'),
      join(backendRoot, 'node_modules'),
    ];
    for (const item of requiredBackendPaths) {
      if (!(await pathExists(item))) {
        throw new BuildFailure(`Missing packaged backend resource: ${item}`);
      }
    }
  }
}

async function stageGui() {
  progress.begin('guiStage');
  const started = Date.now();
  let stepTotal = 9;
  const result = await spawnTask(process.execPath, [BUILD_GUI_SCRIPT], {
    cwd: ROOT,
    onLine: (line) => {
      const match = /^\[build-gui\] step (\d+)\/(\d+) (.+)$/.exec(line);
      if (match) {
        stepTotal = Number(match[2]) || stepTotal;
        const step = Number(match[1]) || 0;
        const name = match[3];
        const entry = progress.active.get('guiStage');
        if (entry) entry.label = `GUI 组装：${name}`;
        progress.setFraction('guiStage', Math.min(0.95, step / stepTotal));
      }
    },
  });
  if (result.code !== 0) {
    printTail('build-gui', result);
    throw new BuildFailure(
      `GUI staging failed (exit ${result.code}${result.signal ? `, signal ${result.signal}` : ''})`,
    );
  }
  progress.finish('guiStage', Date.now() - started);
}

function builderProgressParser(onFraction) {
  return (line) => {
    const lower = line.toLowerCase();
    let fraction = null;
    if (lower.includes('electron-builder') && lower.includes('version')) fraction = 0.05;
    else if (lower.includes('loaded configuration')) fraction = 0.08;
    else if (lower.includes('packaging')) fraction = 0.2;
    else if (lower.includes('copying') || lower.includes('extraresources')) fraction = 0.35;
    else if (lower.includes('building')) fraction = 0.55;
    else if (lower.includes('block map')) fraction = 0.75;
    else if (lower.includes('building target')) fraction = 0.85;
    if (fraction !== null) onFraction(fraction);
  };
}

async function runElectronBuilder(args, opts = {}) {
  return spawnTask(process.execPath, [ELECTRON_BUILDER_CLI, ...args], {
    cwd: ROOT,
    env: { ...process.env, CSC_IDENTITY_AUTO_DISCOVERY: 'false' },
    ...opts,
  });
}

/** 回退路径：单次完整 electron-builder 调用（由 electron-builder 自行压缩与打包） */
async function runElectronBuilderFallback() {
  const result = await runElectronBuilder(['--publish', 'never'], {
    onLine: builderProgressParser((f) => progress.setFraction('packaging', 0.1 + f * 0.85)),
  });
  if (result.code !== 0) {
    printTail('electron-builder', result);
    throw new BuildFailure(`electron-builder failed (exit ${result.code})`);
  }
}

async function find7za() {
  const cacheRoot = join(
    process.env.LOCALAPPDATA ?? join(os.homedir(), 'AppData', 'Local'),
    'electron-builder',
    'Cache',
  );
  const stack = [cacheRoot];
  while (stack.length > 0) {
    const dir = stack.pop();
    let entries = [];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) stack.push(full);
      else if (entry.isFile() && entry.name.toLowerCase() === '7za.exe') return full;
    }
  }
  return null;
}

/**
 * 预生成 NSIS/portable 共用的 app 压缩包（-mx=9 不变，仅启用多线程 -mmt）。
 * electron-builder 的 archive() 在归档文件 mtime 新于 win-unpacked 时会跳过重复压缩；
 * 后续 --prepackaged 单次调用会复用该归档（differentialPackage: false 使两目标共享同一归档）。
 */
async function prebuildAppArchive(winUnpackedDir) {
  const sevenZip = await find7za();
  if (!sevenZip) return false;
  const appPkg = JSON.parse(
    await readFile(join(ROOT, 'build', 'gui', 'app', 'package.json'), 'utf8'),
  );
  const name = String(appPkg.name ?? '').replace(/[^A-Za-z0-9._-]/g, '-');
  const version = String(appPkg.version ?? '');
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const archivePath = join(RELEASE_DIR, `${name}-${version}-${arch}.nsis.7z`);
  const threads = Math.max(2, os.cpus().length);
  const args = [
    'a',
    '-mx=9',
    `-mmt=${threads}`,
    '-mtc=off',
    '-mf=BCJ',
    '-mtm=off',
    '-mta=off',
    archivePath,
    '.',
  ];
  const started = Date.now();
  const result = await spawnTask(sevenZip, args, {
    cwd: winUnpackedDir,
    onLine: (line) => {
      const match = /(\d{1,3})%/.exec(line);
      if (match) {
        const pct = Number(match[1]);
        progress.setFraction('packaging', 0.15 + (pct / 100) * 0.55);
      }
    },
  });
  if (result.code !== 0) {
    printTail('7za (prebuild archive)', result);
    return false;
  }
  log(
    `app archive prebuilt with -mmt=${threads} in ${((Date.now() - started) / 1000).toFixed(1)}s`,
  );
  progress.setFraction('packaging', 0.72);
  return true;
}

async function packageGui() {
  if (SKIP_PACKAGE) {
    log('Skipping GUI staging and packaging (--no-package)');
    return;
  }

  await stageGui();

  if (!(await pathExists(ELECTRON_BUILDER_CLI))) {
    throw new BuildFailure(`electron-builder CLI not found: ${ELECTRON_BUILDER_CLI}`);
  }

  log('Cleaning release directory...');
  await rm(RELEASE_DIR, { recursive: true, force: true });

  progress.begin('packaging');
  const packStart = Date.now();
  try {
    if (IS_WIN) {
      // 1) 先产出 win-unpacked（不压缩）
      const dirResult = await runElectronBuilder(['--dir', '--publish', 'never'], {
        onLine: builderProgressParser((f) => progress.setFraction('packaging', f * 0.14)),
      });
      if (dirResult.code !== 0) {
        printTail('electron-builder --dir', dirResult);
        throw new BuildFailure(`electron-builder --dir failed (exit ${dirResult.code})`);
      }
      const winUnpacked = join(RELEASE_DIR, 'win-unpacked');
      // 2) 预生成共享 app 归档（-mx=9 + 多线程），让 electron-builder 跳过单线程 7z 压缩
      const archiveOk = await prebuildAppArchive(winUnpacked);
      if (archiveOk) {
        const prepackResult = await runElectronBuilder(
          ['--prepackaged', winUnpacked, '--win', 'nsis', 'portable', '--publish', 'never'],
          {
            onLine: builderProgressParser((f) => progress.setFraction('packaging', 0.72 + f * 0.26)),
          },
        );
        if (prepackResult.code === 0) {
          progress.setFraction('packaging', 0.98);
          progress.finish('packaging', Date.now() - packStart);
        } else {
          log('WARNING: prepackaged packaging failed, falling back to full electron-builder run');
          printTail('electron-builder --prepackaged', prepackResult);
          await rm(RELEASE_DIR, { recursive: true, force: true });
          await runElectronBuilderFallback();
          progress.finish('packaging', Date.now() - packStart);
        }
      } else {
        log('WARNING: prebuilt archive unavailable, falling back to full electron-builder run');
        await rm(RELEASE_DIR, { recursive: true, force: true });
        await runElectronBuilderFallback();
        progress.finish('packaging', Date.now() - packStart);
      }
    } else {
      await runElectronBuilderFallback();
      progress.finish('packaging', Date.now() - packStart);
    }
  } catch (err) {
    progress.stop();
    throw err;
  }

  progress.begin('releaseVerify');
  const verifyStart = Date.now();
  await verifyReleaseArtifacts();
  progress.finish('releaseVerify', Date.now() - verifyStart);
}

// ============================================================================
// 主流程
// ============================================================================
async function runCompileStage() {
  const tasks = [
    ['backend', buildBackend],
    ['voice', buildVoiceWorker],
    ['cli', buildCliHelpers],
    ['webui', buildFrontend],
    ['tui', buildTui],
    ['electron', buildElectron],
    ['serverUi', buildServerUi],
    [
      'assets',
      async () => {
        // 先复制源码树（含 dist/modules），再生成工具清单，避免与 cp 并发创建同名目录冲突
        await Promise.all([copyRuntimeSources(), copyBrowserExtension(), copyAgentPrompts()]);
        const toolCount = await generateToolConfigManifest();
        log(`Tool manifests written: ${toolCount} tools -> ${resolve(DIST, 'modules', 'tools')}`);
      },
    ],
  ];
  const results = await Promise.allSettled(
    tasks.map(async ([id, fn]) => {
      if (id === 'webui') {
        // frontend 内部按 vite/tsc 拆分阶段
        await fn();
        return;
      }
      progress.begin(id);
      const started = Date.now();
      await fn();
      progress.finish(id, Date.now() - started);
    }),
  );
  const failures = results.filter((r) => r.status === 'rejected');
  if (failures.length > 0) {
    throw failures[0].reason instanceof Error
      ? failures[0].reason
      : new BuildFailure(String(failures[0].reason));
  }
}

async function main() {
  console.log('=========================================');
  console.log(
    SKIP_PACKAGE ? ' MOSS Build (compile only)' : ' MOSS Build (artifacts + portable + installer)',
  );
  console.log('=========================================');
  progress.start();

  try {
    progress.begin('clean');
    const cleanStart = Date.now();
    await cleanDist();
    progress.finish('clean', Date.now() - cleanStart);

    await runCompileStage();

    progress.begin('verifyArtifacts');
    const verifyStart = Date.now();
    await verifyArtifacts();
    progress.finish('verifyArtifacts', Date.now() - verifyStart);

    await packageGui();

    progress.stop();
    console.log('=========================================');
    console.log(` Build complete in ${elapsed()}s`);
    console.log('=========================================');
    if (process.env.MOSS_BUILD_DEBUG === '1') {
      const handles =
        typeof process._getActiveHandles === 'function' ? process._getActiveHandles() : [];
      const requests =
        typeof process._getActiveRequests === 'function' ? process._getActiveRequests() : [];
      console.log(`[build] active handles=${handles.length} requests=${requests.length}`);
    }
    process.exit(0);
  } catch (err) {
    progress.fail();
    error(err instanceof Error ? err.message : String(err));
    process.exit(1);
  }
}

void main();
