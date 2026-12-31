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
import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import {
  copyFile,
  cp,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildElectron } from './build-electron.mjs';
import { buildServerUi } from './build-server-ui.mjs';
import {
  fingerprintPaths,
  isTargetFresh,
  loadBuildManifest,
  recordTarget,
  saveBuildManifest,
} from './lib/build-cache.mjs';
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
const READ_WORKER_OUT = resolve(DIST, 'read-parse-worker.js');
const GREP_WORKER_OUT = resolve(DIST, 'grep-worker.js');
const PRESERVED_WORKER_FILES = new Set([
  'voice-engine-worker.js',
  'read-parse-worker.js',
  'grep-worker.js',
]);
const UI_ENV_OUT = resolve(DIST, 'ui-environment.mjs');
const CLI_REG_OUT = resolve(DIST, 'cli-registration.mjs');
const BUILD_GUI_SCRIPT = resolve(ROOT, 'scripts', 'build-gui.mjs');
const ELECTRON_BUILDER_CLI = resolve(ROOT, 'node_modules', 'electron-builder', 'cli.js');
const RELEASE_DIR = resolve(ROOT, 'release');
const SKIP_PACKAGE = process.argv.includes('--no-package');
/** 强制全量构建（清理 dist/release 并忽略增量缓存） */
const CLEAN_BUILD = process.argv.includes('--clean');
/** app 归档 7z 压缩级别（基准实测后由用户确认：-mx=5，体积 +4.6%、耗时约 -63%；不降低压缩率） */
const APP_ARCHIVE_COMPRESSION_LEVEL = 5;
/**
 * 7za 线程上限：7za 为 x86 LAA（4GB 地址空间），本机 8 核 / 16GB 实测（-mx=5 -mf=BCJ）：
 * - -mmt=4：239.3s / 归档 195,357,916 字节
 * - -mmt=8：186.2s / 归档 195,357,916 字节（工作集约 2.07GB，稳定；体积与 4 线程逐字节一致）
 * 压缩率不变的前提下 -mmt=8 提速约 22%。
 */
const APP_ARCHIVE_MMT = 8;
/** 增量分组归档缓存版本：分组规则/压缩参数变化时递增，使旧 base 缓存失效 */
const ARCHIVE_BASE_VERSION = '1';
const ARCHIVE_CACHE_DIR = resolve(ROOT, '.cache', 'build', 'nsis-app-base');
const INSTALLER_ASSETS_DIR = resolve(ROOT, 'build', 'installer-assets');
const INSTALLER_BASE_CACHE_DIR = resolve(ROOT, '.cache', 'build', 'nsis-installer-base');
const INSTALLER_ASSETS_VERSION = '1';
const BUILDER_HOOK_PREFIX = '[moss-builder-hook] ';
const GUI_STAGE_INPUTS = [
  'dist',
  'electron-dist',
  'electron/assets',
  'electron/installer-ui',
  'electron/gui/win32-devtools-icon.ps1',
  'LICENSE',
  'config',
  'skills',
  'agent',
  'browser-extension',
  'mcps',
  'bin/moss.js',
  'package.json',
  'package-lock.json',
  'scripts/build-gui.mjs',
  'scripts/build-electron.mjs',
  'scripts/build-gui-icons.mjs',
  'scripts/installer',
];
/** 增量构建清单（.cache/build/manifest.json） */
let buildManifest = { version: 1, targets: {} };

const IS_WIN = process.platform === 'win32';
const IS_MAC = process.platform === 'darwin';
const IS_LINUX = process.platform === 'linux';
const VERBOSE = process.env.MOSS_BUILD_VERBOSE === '1';
const STARTED_AT = Date.now();

const progress = new BuildProgress([
  { id: 'clean', label: '清理 dist', weight: 1 },
  { id: 'backend', label: 'backend (bun)', weight: 6 },
  { id: 'voice', label: 'voice worker (bun)', weight: 3 },
  { id: 'readWorker', label: 'read worker (bun)', weight: 2 },
  { id: 'grepWorker', label: 'grep worker (bun)', weight: 2 },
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
      // 7za 等工具的高频百分比进度不写入失败尾部缓冲，避免挤掉真正的错误上下文
      if (!/^\s*\d{1,3}%\s/.test(line)) {
        tail.push(line);
        if (tail.length > 200) tail.shift();
      }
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
      let buffered = '';
      stream.setEncoding('utf8');
      stream.on('data', (chunk) => {
        buffered += chunk;
        const parts = buffered.split(/\r\n|\r|\n/);
        buffered = parts.pop() ?? '';
        for (const part of parts) pushLine(part.trimEnd());
        if (buffered.length > 65536) {
          pushLine(buffered.trimEnd());
          buffered = '';
        }
      });
      stream.on('end', () => {
        if (buffered) {
          pushLine(buffered.trimEnd());
          buffered = '';
        }
      });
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
  // 清理上一轮后端产物（dist 根目录 .js chunk），避免增量构建残留旧 chunk；
  // 保留 voice worker 与其他目标产物。
  try {
    const entries = await readdir(DIST, { withFileTypes: true });
    await Promise.all(
      entries
        .filter((e) => e.isFile() && e.name.endsWith('.js') && !PRESERVED_WORKER_FILES.has(e.name))
        .map((e) => rm(resolve(DIST, e.name), { force: true })),
    );
  } catch {
    // dist 尚不存在：忽略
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

/** 构建 Read 重文档解析 Worker（独立单文件入口；重依赖保持 external 由运行时解析） */
async function buildReadWorker() {
  const entry = resolve(ROOT, 'src', 'modules', 'tools', 'read', 'parse-worker.ts');
  if (!(await pathExists(entry))) {
    throw new BuildFailure(`Read worker entry not found: ${entry}`);
  }
  const args = [
    'build',
    entry,
    '--outfile',
    READ_WORKER_OUT,
    '--target',
    'bun',
    '--format',
    'esm',
    '--minify-syntax',
    '--minify-whitespace',
    '--minify-identifiers',
    '--external',
    'pdf-parse',
    '--external',
    'mammoth',
    '--external',
    '@e965/xlsx',
    '--external',
    'word-extractor',
    '--external',
    'officeparser',
    '--external',
    'jszip',
    '--external',
    'cheerio',
  ];
  await runBunTask('read worker (bun)', args);
  if (!(await pathExists(READ_WORKER_OUT))) {
    throw new BuildFailure(`Read worker output not found: ${READ_WORKER_OUT}`);
  }
}

/** 构建 Grep 大扫描 Worker（独立单文件入口；与主线程共用 scanFileForGrep） */
async function buildGrepWorker() {
  const entry = resolve(ROOT, 'src', 'modules', 'tools', 'grep', 'worker.ts');
  if (!(await pathExists(entry))) {
    throw new BuildFailure(`Grep worker entry not found: ${entry}`);
  }
  const args = [
    'build',
    entry,
    '--outfile',
    GREP_WORKER_OUT,
    '--target',
    'bun',
    '--format',
    'esm',
    '--minify-syntax',
    '--minify-whitespace',
    '--minify-identifiers',
  ];
  await runBunTask('grep worker (bun)', args);
  if (!(await pathExists(GREP_WORKER_OUT))) {
    throw new BuildFailure(`Grep worker output not found: ${GREP_WORKER_OUT}`);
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
      // 先清掉该目录旧副本，避免源文件删除后 dist 残留陈旧文件
      await rm(resolve(DIST, dir), { recursive: true, force: true });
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
  const webuiInputs = [
    'UI/WebUI/src',
    // App.tsx 静态引用 GUI 桥（../../GUI/src/index），GUI 改动必须触发 WebUI 重建
    'UI/GUI/src',
    'UI/WebUI/public',
    'UI/WebUI/scripts',
    'UI/WebUI/compat',
    'UI/WebUI/index.html',
    'UI/WebUI/package.json',
    'UI/WebUI/package-lock.json',
    'UI/WebUI/vite.config.ts',
    'UI/WebUI/tsconfig.json',
    'UI/WebUI/tsconfig.node.json',
  ];
  const webuiHash = await fingerprintPaths(ROOT, webuiInputs);
  const viteFresh =
    !CLEAN_BUILD &&
    (await isTargetFresh(buildManifest, 'webui-vite', webuiHash, [
      resolve(WEBUI_DIST, 'index.html'),
    ]));
  const tscFresh = !CLEAN_BUILD && (await isTargetFresh(buildManifest, 'webui-tsc', webuiHash, []));
  const viteTask = (async () => {
    progress.begin('webuiVite');
    const started = Date.now();
    if (viteFresh) {
      log('webui (vite) skipped (inputs unchanged)');
    } else {
      await runTask('webui (vite)', process.execPath, [viteBin, 'build'], { cwd: WEBUI });
      recordTarget(buildManifest, 'webui-vite', webuiHash);
    }
    progress.finish('webuiVite', Date.now() - started);
  })();
  const tscTask = (async () => {
    progress.begin('webuiTsc');
    const started = Date.now();
    if (tscFresh) {
      log('webui typecheck (tsc) skipped (inputs unchanged)');
    } else {
      await runTask('webui typecheck (tsc)', process.execPath, [tscBin, '--noEmit'], {
        cwd: WEBUI,
      });
      recordTarget(buildManifest, 'webui-tsc', webuiHash);
    }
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
  const hash = await fingerprintPaths(ROOT, [
    'UI/TUI/src',
    'UI/TUI/scripts',
    'UI/TUI/package.json',
    'UI/TUI/package-lock.json',
    'UI/TUI/tsconfig.json',
  ]);
  if (!CLEAN_BUILD && (await isTargetFresh(buildManifest, 'tui', hash, [TUI_OUT]))) {
    log('tui (esbuild) skipped (inputs unchanged)');
    return;
  }
  await runTask('tui (esbuild)', process.execPath, [buildScript], { cwd: TUI });
  if (!(await pathExists(TUI_OUT))) {
    throw new BuildFailure(`TUI build output not found: ${TUI_OUT}`);
  }
  recordTarget(buildManifest, 'tui', hash);
}

// ============================================================================
// 步骤 5: 校验关键产物
// ============================================================================
async function verifyArtifacts() {
  const required = [
    BACKEND_OUT,
    VOICE_WORKER_OUT,
    READ_WORKER_OUT,
    GREP_WORKER_OUT,
    UI_ENV_OUT,
    CLI_REG_OUT,
    WEBUI_DIST,
    resolve(WEBUI_DIST, 'index.html'),
    TUI_OUT,
    resolve(ROOT, 'electron-dist', 'main.cjs'),
    resolve(ROOT, 'electron-dist', 'app-main.cjs'),
    resolve(ROOT, 'electron-dist', 'installer-ui-main.cjs'),
    resolve(ROOT, 'electron-dist', 'installer-ui-preload.cjs'),
    resolve(ROOT, 'electron-dist', 'preload.cjs'),
    resolve(ROOT, 'electron-dist', 'server-ui-preload.cjs'),
    resolve(DIST, 'server-ui', 'index.html'),
    resolve(DIST, 'server-ui', 'assets'),
  ];
  const missing = [];
  for (let i = 0; i < required.length; i += 1) {
    const p = required[i];
    if (!(await pathExists(p))) missing.push(p);
    progress.setFraction('verifyArtifacts', (i + 1) / required.length);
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
  const requiredBackendPaths = IS_WIN
    ? [
        join(RELEASE_DIR, 'win-unpacked', 'resources', 'moss', 'dist', 'core', 'i18n.ts'),
        join(RELEASE_DIR, 'win-unpacked', 'resources', 'moss', 'dist', 'utils', 'fs.ts'),
        join(
          RELEASE_DIR,
          'win-unpacked',
          'resources',
          'moss',
          'dist',
          'modules',
          'tools',
          '_tools.json',
        ),
        join(RELEASE_DIR, 'win-unpacked', 'resources', 'moss', 'node_modules'),
      ]
    : [];
  const totalChecks = expected.length + requiredBackendPaths.length;
  let checked = 0;
  for (const artifact of expected) {
    if (!(await pathExists(artifact))) {
      throw new BuildFailure(`Missing release artifact: ${artifact}`);
    }
    const info = await stat(artifact);
    if (info.size <= 0) {
      throw new BuildFailure(`Empty release artifact: ${artifact}`);
    }
    log(`release artifact: ${artifact} (${(info.size / 1024 / 1024).toFixed(2)} MB)`);
    checked += 1;
    progress.setFraction('releaseVerify', checked / Math.max(1, totalChecks));
  }
  for (const item of requiredBackendPaths) {
    if (!(await pathExists(item))) {
      throw new BuildFailure(`Missing packaged backend resource: ${item}`);
    }
    checked += 1;
    progress.setFraction('releaseVerify', checked / Math.max(1, totalChecks));
  }
  progress.setFraction('releaseVerify', 1);
}

async function computeGuiStageHash() {
  return fingerprintPaths(ROOT, GUI_STAGE_INPUTS);
}

/**
 * 打包输入指纹：GUI staging 的源/产物指纹 + 打包配置/脚本指纹。
 * 不再遍历 build/gui（约 8000 文件）的 mtime，避免 staging 重拷贝导致缓存失真。
 */
async function computePackagingHash(guiStageHash) {
  const configHash = await fingerprintPaths(ROOT, [
    'electron-builder.yml',
    'scripts/build.mjs',
    'scripts/lib/builder-hooks.cjs',
    'scripts/lib/build-progress.mjs',
    'scripts/build-gui.mjs',
    'scripts/build-electron.mjs',
    'scripts/installer',
    'package.json',
  ]);
  return createHash('sha1').update(guiStageHash).update(':').update(configHash).digest('hex');
}

async function stageGui(precomputedHash) {
  progress.begin('guiStage');
  const started = Date.now();
  const guiStageHash = precomputedHash ?? (await computeGuiStageHash());
  const requiredStageOutputs = [
    resolve(ROOT, 'build', 'gui', 'app', 'package.json'),
    resolve(ROOT, 'build', 'gui', 'app', 'electron-dist', 'main.cjs'),
    resolve(ROOT, 'build', 'gui', 'app', 'electron-dist', 'app-main.cjs'),
    resolve(ROOT, 'build', 'gui', 'app', 'installer-ui', 'index.html'),
    resolve(ROOT, 'build', 'gui', 'resources', 'moss', 'dist', 'main.js'),
    resolve(ROOT, 'build', 'gui', 'resources', 'runtime'),
    resolve(ROOT, 'build', 'installer.nsi'),
    resolve(ROOT, 'build', 'moss-common.nsh'),
    resolve(ROOT, 'build', 'moss-install-section.nsh'),
    resolve(ROOT, 'build', 'moss-install-functions.nsh'),
    resolve(ROOT, 'build', 'moss-uninstaller.nsh'),
  ];
  if (
    !CLEAN_BUILD &&
    (await isTargetFresh(buildManifest, 'gui-stage', guiStageHash, requiredStageOutputs))
  ) {
    log('GUI staging skipped (inputs unchanged)');
    progress.finish('guiStage', Date.now() - started);
    return;
  }
  let stepTotal = 10;
  const result = await spawnTask(process.execPath, [BUILD_GUI_SCRIPT], {
    cwd: ROOT,
    onLine: (line) => {
      const stepMatch = /^\[build-gui\] step (\d+)\/(\d+) (.+)$/.exec(line);
      if (stepMatch) {
        if (line.includes(' done in ')) return;
        stepTotal = Number(stepMatch[2]) || stepTotal;
        const step = Number(stepMatch[1]) || 0;
        progress.setFraction('guiStage', Math.max(0, step - 1) / stepTotal);
        progress.setLabel('guiStage', `GUI 组装：${stepMatch[3]}`);
        return;
      }
      const progMatch = /^\[build-gui\] progress (\d+(?:\.\d+)?)\s*(.*)$/.exec(line);
      if (progMatch) {
        const pct = Math.max(0, Math.min(100, Number(progMatch[1])));
        progress.setFraction('guiStage', pct / 100);
        if (progMatch[2]) progress.setLabel('guiStage', `GUI 组装：${progMatch[2]}`);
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
  recordTarget(buildManifest, 'gui-stage', guiStageHash);
}

function builderProgressParser(onFraction) {
  return (line) => {
    const lower = line.toLowerCase();
    let fraction = null;
    if (lower.includes('electron-builder') && lower.includes('version')) fraction = 0.05;
    else if (lower.includes('loaded configuration')) fraction = 0.08;
    else if (lower.includes('packaging')) fraction = 0.2;
    else if (lower.includes('copying') || lower.includes('extraresources')) fraction = 0.5;
    else if (lower.includes('building')) fraction = 0.75;
    else if (lower.includes('block map')) fraction = 0.85;
    else if (lower.includes('building target')) fraction = 0.95;
    if (fraction !== null) onFraction(fraction);
  };
}

function parseBuilderHook(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith(BUILDER_HOOK_PREFIX)) return null;
  try {
    const payload = JSON.parse(trimmed.slice(BUILDER_HOOK_PREFIX.length));
    return payload && typeof payload === 'object' ? payload : null;
  } catch {
    return null;
  }
}

/** 按 electron-builder 钩子事件推进打包子步骤进度（真实里程碑，无假进度） */
function handleBuilderHook(payload, phase = 'targets') {
  if (!payload || typeof payload.event !== 'string') return;
  if (phase === 'dir') {
    if (payload.event === 'beforePack') {
      progress.setFraction('packaging', 0.04);
      progress.setLabel('packaging', '打包：复制 Electron 运行时');
      return;
    }
    if (payload.event === 'afterExtract') {
      progress.setFraction('packaging', 0.1);
      progress.setLabel('packaging', '打包：组装应用资源');
      return;
    }
    if (payload.event === 'afterPack') {
      progress.setFraction('packaging', 0.16);
      progress.setLabel('packaging', '打包：收尾 unpacked 目录');
      return;
    }
  }
  const target = String(payload.target || '').toLowerCase();
  if (payload.event === 'artifactBuildStarted') {
    if (target === 'nsis') {
      progress.setFraction('packaging', 0.86);
      progress.setLabel('packaging', '打包：生成安装程序（NSIS）');
    } else if (target === 'portable') {
      progress.setFraction('packaging', 0.93);
      progress.setLabel('packaging', '打包：生成便携版（portable）');
    }
    return;
  }
  if (payload.event === 'artifactBuildCompleted') {
    if (target === 'nsis') {
      progress.setFraction('packaging', 0.92);
      progress.setLabel('packaging', '打包：生成便携版（portable）');
    } else if (target === 'portable') {
      progress.setFraction('packaging', 0.99);
    }
  }
}

function builderLineHandler(fallback, phase = 'targets') {
  return (line) => {
    const hook = parseBuilderHook(line);
    if (hook) {
      handleBuilderHook(hook, phase);
      return;
    }
    if (fallback) fallback(line);
  };
}

/** --prepackaged 阶段的无钩子关键词兜底（钩子不可用时仍能推进到真实里程碑） */
function prepackagedFallbackParser(line) {
  const lower = line.toLowerCase();
  if (lower.includes('target=nsis')) {
    progress.setFraction('packaging', 0.86);
    progress.setLabel('packaging', '打包：生成安装程序（NSIS）');
  } else if (lower.includes('target=portable')) {
    progress.setFraction('packaging', 0.93);
    progress.setLabel('packaging', '打包：生成便携版（portable）');
  } else if (lower.includes('skipped archiving')) {
    progress.setFraction('packaging', 0.85);
    progress.setLabel('packaging', '打包：准备安装包');
  }
}

async function runElectronBuilder(args, opts = {}) {
  return spawnTask(process.execPath, [ELECTRON_BUILDER_CLI, ...args], {
    cwd: ROOT,
    env: {
      ...process.env,
      CSC_IDENTITY_AUTO_DISCOVERY: 'false',
      MOSS_BUILD_HOOKS: '1',
      ELECTRON_BUILDER_COMPRESSION_LEVEL: String(APP_ARCHIVE_COMPRESSION_LEVEL),
    },
    ...opts,
  });
}

/** 回退路径：单次完整 electron-builder 调用（由 electron-builder 自行压缩与打包） */
async function runElectronBuilderFallback() {
  progress.setFraction('packaging', 0.2);
  progress.setLabel('packaging', '打包：完整打包（fallback）');
  const keywordParser = builderProgressParser((f) =>
    progress.setFraction('packaging', Math.min(0.84, 0.2 + f * 0.64)),
  );
  const result = await runElectronBuilder(['--publish', 'never'], {
    onLine: builderLineHandler(keywordParser, 'targets'),
  });
  if (result.code !== 0) {
    printTail('electron-builder', result);
    throw new BuildFailure(`electron-builder failed (exit ${result.code})`);
  }
  progress.setFraction('packaging', 0.99);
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

function parse7zPercent(line) {
  const match = /^\s*(\d{1,3})%/.exec(line);
  if (!match) return null;
  return Math.max(0, Math.min(100, Number(match[1])));
}

function sevenZipAddArgs(archivePath, listSpec, threads) {
  return [
    'a',
    `-mx=${APP_ARCHIVE_COMPRESSION_LEVEL}`,
    `-mmt=${threads}`,
    '-bsp1',
    '-mtc=off',
    '-mf=BCJ',
    '-mtm=off',
    '-mta=off',
    '-scsUTF-8',
    archivePath,
    listSpec,
  ];
}

/** 分组归档规则：大且不随代码变化的运行时/依赖进 base 缓存；每次 build 只压缩变化的应用文件 */
function isStableArchiveFile(rel) {
  const norm = rel.replace(/\\/g, '/');
  if (norm === 'resources/app.asar') return false;
  if (norm.startsWith('resources/moss/node_modules/')) return true;
  if (norm.startsWith('resources/moss/')) return false;
  if (norm.startsWith('resources/assets/')) return false;
  if (norm.startsWith('resources/runtime/')) return true;
  if (norm.startsWith('locales/')) return true;
  return !norm.includes('/');
}

async function collectArchiveFiles(rootDir, currentDir, out) {
  let entries = [];
  try {
    entries = await readdir(currentDir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(currentDir, entry.name);
    if (entry.isDirectory()) {
      await collectArchiveFiles(rootDir, full, out);
    } else if (entry.isFile()) {
      const info = await stat(full);
      out.push({ rel: relative(rootDir, full), abs: full, size: info.size });
    }
  }
}

function hashFileSha1(filePath) {
  return new Promise((resolvePromise, reject) => {
    const hash = createHash('sha1');
    const stream = createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolvePromise(hash.digest('hex')));
    stream.on('error', reject);
  });
}

async function runPool(items, limit, worker) {
  if (items.length === 0) return;
  const count = Math.max(1, Math.min(limit, items.length));
  let index = 0;
  await Promise.all(
    Array.from({ length: count }, async () => {
      while (index < items.length) {
        const current = index;
        index += 1;
        await worker(items[current], current);
      }
    }),
  );
}

/** 整包压缩（保持 -mx=5/-mf=BCJ 等原参数），用于增量归档失败时回退 */
async function buildFullAppArchive({ sevenZip, winUnpackedDir, archivePath, threads, report }) {
  await rm(archivePath, { force: true }).catch(() => {});
  const started = Date.now();
  const result = await spawnTask(sevenZip, sevenZipAddArgs(archivePath, '.', threads), {
    cwd: winUnpackedDir,
    onLine: (line) => {
      const pct = parse7zPercent(line);
      if (pct !== null) {
        report(pct, `打包：压缩应用归档 7z ${pct.toFixed(1)}%`);
      }
    },
  });
  if (result.code !== 0) {
    printTail('7za (full archive)', result);
    return false;
  }
  log(
    `app archive built (-mx=${APP_ARCHIVE_COMPRESSION_LEVEL}, -mmt=${threads}) in ${((Date.now() - started) / 1000).toFixed(1)}s`,
  );
  return true;
}

/**
 * 增量分组归档：
 * - stable 部分（Electron 运行时 / bun / node_modules 等，约 684MB）按内容 sha1 缓存为 base-<key>.7z；
 * - mutable 部分（resources/moss 非 node_modules、app.asar、resources/assets，约 88MB）每次追加压缩；
 * - 注意：MOSS.exe 属于 stable 且按内容哈希，因为其内嵌 ElectronAsarIntegrity 的 app.asar SHA256；
 *   app.asar 变化会让 MOSS.exe 变化并触发 base 重建（保证完整性校验一致）；只改后端/WebUI 时
 *   app.asar 不变，base 缓存可跨构建复用；
 * - 压缩参数与整包完全一致（-mx=5/-mf=BCJ/默认字典），只改变 solid 分组边界；
 * - 体积守卫实测（同一 win-unpacked，-mmt=8）：分组归档 193,442,213 字节 < 整包 195,357,916 字节
 *   （-0.98%，满足 ≤0.5% 增幅约束）；warm 构建仅追加 87.6MB mutable：51.8s（整包 186.2s）。
 */
async function buildIncrementalAppArchive({
  sevenZip,
  winUnpackedDir,
  archivePath,
  threads,
  report,
}) {
  const timings = { collectMs: 0, hashMs: 0, baseMs: 0, appendMs: 0, testMs: 0 };
  const collectStarted = Date.now();
  const files = [];
  await collectArchiveFiles(winUnpackedDir, winUnpackedDir, files);
  timings.collectMs = Date.now() - collectStarted;
  if (files.length === 0) return false;
  const stable = [];
  const mutable = [];
  let stableBytes = 0;
  let mutableBytes = 0;
  for (const file of files) {
    if (isStableArchiveFile(file.rel)) {
      stable.push(file);
      stableBytes += file.size;
    } else {
      mutable.push(file);
      mutableBytes += file.size;
    }
  }
  if (stable.length === 0 || mutable.length === 0) return false;
  const totalBytes = stableBytes + mutableBytes;
  const stableShare = totalBytes > 0 ? stableBytes / totalBytes : 0;

  // base key：绑定压缩参数 + 稳定分组全部文件路径/大小/内容哈希
  const hashStarted = Date.now();
  const hashes = new Array(stable.length);
  try {
    await runPool(
      stable.map((file, index) => ({ file, index })),
      4,
      async ({ file, index }) => {
        hashes[index] = await hashFileSha1(file.abs);
      },
    );
  } catch {
    return false;
  }
  timings.hashMs = Date.now() - hashStarted;
  const keyHash = createHash('sha1')
    .update(ARCHIVE_BASE_VERSION)
    .update('|')
    .update(`mx=${APP_ARCHIVE_COMPRESSION_LEVEL};mf=BCJ;mtc=off;mtm=off;mta=off`)
    .update('|');
  for (let i = 0; i < stable.length; i += 1) {
    keyHash
      .update(stable[i].rel)
      .update('|')
      .update(String(stable[i].size))
      .update('|')
      .update(hashes[i])
      .update('\n');
  }
  const baseKey = keyHash.digest('hex');
  const basePath = join(ARCHIVE_CACHE_DIR, `base-${baseKey}.7z`);

  await mkdir(ARCHIVE_CACHE_DIR, { recursive: true });
  const baseStarted = Date.now();
  let baseCached = false;
  if (await pathExists(basePath)) {
    baseCached = true;
    report(
      stableShare * 100,
      `打包：复用基础运行时压缩缓存 ${(stableBytes / 1024 / 1024).toFixed(0)}MB`,
    );
  } else {
    const listPath = join(ARCHIVE_CACHE_DIR, `base-list-${process.pid}.txt`);
    const tmpBase = `${basePath}.tmp-${process.pid}`;
    await rm(tmpBase, { force: true }).catch(() => {});
    await writeFile(listPath, `${stable.map((f) => f.rel).join('\r\n')}\r\n`, 'utf8');
    const baseResult = await spawnTask(
      sevenZip,
      sevenZipAddArgs(tmpBase, `@${listPath}`, threads),
      {
        cwd: winUnpackedDir,
        onLine: (line) => {
          const pct = parse7zPercent(line);
          if (pct !== null) {
            const overall = stableShare * pct;
            report(overall, `打包：压缩基础运行时 7z ${pct.toFixed(1)}%`);
          }
        },
      },
    );
    await rm(listPath, { force: true }).catch(() => {});
    if (baseResult.code !== 0) {
      printTail('7za (base archive)', baseResult);
      await rm(tmpBase, { force: true }).catch(() => {});
      return false;
    }
    await rename(tmpBase, basePath);
    const cached = await readdir(ARCHIVE_CACHE_DIR).catch(() => []);
    await Promise.all(
      cached
        .filter(
          (name) =>
            name.startsWith('base-') && name.endsWith('.7z') && name !== `base-${baseKey}.7z`,
        )
        .map((name) => rm(join(ARCHIVE_CACHE_DIR, name), { force: true }).catch(() => {})),
    );
  }
  timings.baseMs = Date.now() - baseStarted;
  const appendStarted = Date.now();

  // 组装：复制 base → 追加 mutable 分组（7za a 对既有归档只压缩新增文件）
  await copyFile(basePath, archivePath);
  const appendListPath = join(ARCHIVE_CACHE_DIR, `append-list-${process.pid}.txt`);
  await writeFile(appendListPath, `${mutable.map((f) => f.rel).join('\r\n')}\r\n`, 'utf8');
  const appendResult = await spawnTask(
    sevenZip,
    sevenZipAddArgs(archivePath, `@${appendListPath}`, threads),
    {
      cwd: winUnpackedDir,
      onLine: (line) => {
        const pct = parse7zPercent(line);
        if (pct !== null) {
          const overall = stableShare * 100 + (1 - stableShare) * pct;
          report(overall, `打包：压缩应用更新 7z ${pct.toFixed(1)}%`);
        }
      },
    },
  );
  await rm(appendListPath, { force: true }).catch(() => {});
  timings.appendMs = Date.now() - appendStarted;
  if (appendResult.code !== 0) {
    printTail('7za (append mutable)', appendResult);
    await rm(archivePath, { force: true }).catch(() => {});
    return false;
  }
  const testStarted = Date.now();
  const testResult = await spawnTask(sevenZip, ['t', '-bd', '-y', archivePath], { cwd: ROOT });
  timings.testMs = Date.now() - testStarted;
  if (testResult.code !== 0) {
    printTail('7za test (assembled archive)', testResult);
    await rm(archivePath, { force: true }).catch(() => {});
    return false;
  }
  log(
    `archive increment timings: collect=${timings.collectMs}ms hash=${timings.hashMs}ms base=${(timings.baseMs / 1000).toFixed(1)}s(${baseCached ? 'cached' : 'built'}) append=${(timings.appendMs / 1000).toFixed(1)}s test=${(timings.testMs / 1000).toFixed(1)}s`,
  );
  report(100, '打包：应用归档就绪');
  return true;
}

/** 判断文件是否属于安装界面运行时组（与 NSIS 启动清单一致）。 */
function isUiRuntimeFile(rel) {
  const norm = rel.replace(/\\/g, '/');
  if (norm === 'LICENSES.chromium.html') return false;
  if (norm === 'resources/app.asar') return true;
  if (norm === 'locales/zh-CN.pak' || norm === 'locales/en-US.pak') return true;
  if (!norm.includes('/')) return true;
  return false;
}

/** 拆包归档的稳定分组规则：运行时/依赖等大文件按内容缓存，小文件每次追加。 */
function isStableInstallerFile(rel, group) {
  const norm = rel.replace(/\\/g, '/');
  if (group === 'ui') {
    return norm !== 'resources/app.asar';
  }
  if (norm.startsWith('resources/moss/node_modules/')) return true;
  if (norm.startsWith('resources/runtime/')) return true;
  if (norm.startsWith('locales/')) return true;
  return false;
}

/** 构建一组（ui/payload）拆包归档：stable 基础缓存 + mutable 追加。 */
async function buildInstallerGroupArchive({
  sevenZip,
  winUnpackedDir,
  archivePath,
  files,
  group,
  threads,
  report,
}) {
  if (files.length === 0) return false;
  const stable = [];
  const mutable = [];
  let stableBytes = 0;
  let mutableBytes = 0;
  for (const file of files) {
    if (isStableInstallerFile(file.rel, group)) {
      stable.push(file);
      stableBytes += file.size;
    } else {
      mutable.push(file);
      mutableBytes += file.size;
    }
  }
  const totalBytes = stableBytes + mutableBytes;
  const stableShare = totalBytes > 0 ? stableBytes / totalBytes : 0;

  const compressList = async (list, targetPath, baseFraction, spanFraction, label) => {
    if (list.length === 0) return { code: 0, tail: [] };
    const listPath = join(INSTALLER_BASE_CACHE_DIR, `${group}-list-${process.pid}.txt`);
    await mkdir(INSTALLER_BASE_CACHE_DIR, { recursive: true });
    await writeFile(listPath, `${list.map((f) => f.rel).join('\r\n')}\r\n`, 'utf8');
    try {
      return await spawnTask(sevenZip, sevenZipAddArgs(targetPath, `@${listPath}`, threads), {
        cwd: winUnpackedDir,
        onLine: (line) => {
          const pct = parse7zPercent(line);
          if (pct !== null) {
            report(baseFraction * 100 + spanFraction * pct, `${label} ${pct.toFixed(1)}%`);
          }
        },
      });
    } finally {
      await rm(listPath, { force: true }).catch(() => {});
    }
  };

  if (stable.length === 0 || mutable.length === 0) {
    await rm(archivePath, { force: true }).catch(() => {});
    const result = await compressList(files, archivePath, 0, 1, `打包：压缩 ${group} 7z`);
    return result.code === 0;
  }

  const hashes = new Array(stable.length);
  try {
    await runPool(
      stable.map((file, index) => ({ file, index })),
      4,
      async ({ file, index }) => {
        hashes[index] = await hashFileSha1(file.abs);
      },
    );
  } catch {
    return false;
  }
  const keyHash = createHash('sha1')
    .update(INSTALLER_ASSETS_VERSION)
    .update('|')
    .update(group)
    .update('|')
    .update(`mx=${APP_ARCHIVE_COMPRESSION_LEVEL};mf=BCJ;mtc=off;mtm=off;mta=off`)
    .update('|');
  for (let i = 0; i < stable.length; i += 1) {
    keyHash
      .update(stable[i].rel)
      .update('|')
      .update(String(stable[i].size))
      .update('|')
      .update(hashes[i])
      .update('\n');
  }
  const baseKey = keyHash.digest('hex');
  const basePath = join(INSTALLER_BASE_CACHE_DIR, `${group}-base-${baseKey}.7z`);
  await mkdir(INSTALLER_BASE_CACHE_DIR, { recursive: true });

  let baseCached = false;
  if (await pathExists(basePath)) {
    baseCached = true;
    report(stableShare * 100, `打包：复用 ${group} 基础缓存`);
  } else {
    const tmpBase = `${basePath}.tmp-${process.pid}`;
    await rm(tmpBase, { force: true }).catch(() => {});
    const baseResult = await compressList(
      stable,
      tmpBase,
      stableShare,
      1,
      `打包：压缩 ${group} 基础 7z`,
    );
    if (baseResult.code !== 0) {
      printTail(`7za (${group} base)`, baseResult);
      await rm(tmpBase, { force: true }).catch(() => {});
      return false;
    }
    await rename(tmpBase, basePath);
    const cached = await readdir(INSTALLER_BASE_CACHE_DIR).catch(() => []);
    await Promise.all(
      cached
        .filter(
          (name) =>
            name.startsWith(`${group}-base-`) &&
            name.endsWith('.7z') &&
            name !== `${group}-base-${baseKey}.7z`,
        )
        .map((name) => rm(join(INSTALLER_BASE_CACHE_DIR, name), { force: true }).catch(() => {})),
    );
  }

  await rm(archivePath, { force: true }).catch(() => {});
  await copyFile(basePath, archivePath);
  const appendResult = await compressList(
    mutable,
    archivePath,
    stableShare,
    1 - stableShare,
    `打包：压缩 ${group} 更新 7z`,
  );
  if (appendResult.code !== 0) {
    printTail(`7za (${group} append)`, appendResult);
    await rm(archivePath, { force: true }).catch(() => {});
    return false;
  }
  log(`installer ${group} archive ready (${(await stat(archivePath)).size} bytes, base=${baseCached ? 'cached' : 'built'})`);
  report(100, `打包：${group} 归档就绪`);
  return true;
}

/**
 * 预生成安装器拆包归档（moss-ui.7z / moss-payload.7z）与 7za 工具。
 * ui 组只含界面启动所需 Electron 运行时 + app.asar；payload 组为其余应用文件。
 */
async function prebuildInstallerArchives(winUnpackedDir, onProgress) {
  const sevenZip = await find7za();
  if (!sevenZip) {
    throw new BuildFailure('未找到 7za.exe（electron-builder 缓存），无法生成安装器拆包归档');
  }
  const report = (pct, label) => {
    if (onProgress) onProgress(pct, label);
  };
  await rm(INSTALLER_ASSETS_DIR, { recursive: true, force: true });
  await mkdir(INSTALLER_ASSETS_DIR, { recursive: true });

  const allFiles = [];
  await collectArchiveFiles(winUnpackedDir, winUnpackedDir, allFiles);
  if (allFiles.length === 0) {
    throw new BuildFailure('win-unpacked 为空，无法生成安装器归档');
  }
  const uiFiles = [];
  const payloadFiles = [];
  let uiBytes = 0;
  let payloadBytes = 0;
  for (const file of allFiles) {
    if (isUiRuntimeFile(file.rel)) {
      uiFiles.push(file);
      uiBytes += file.size;
    } else {
      payloadFiles.push(file);
      payloadBytes += file.size;
    }
  }
  if (uiFiles.length === 0 || payloadFiles.length === 0) {
    throw new BuildFailure('安装器拆包分组为空（ui 或 payload 缺少文件）');
  }
  const threads = Math.max(2, Math.min(os.cpus().length, APP_ARCHIVE_MMT));
  const uiArchive = join(INSTALLER_ASSETS_DIR, 'moss-ui.7z');
  const payloadArchive = join(INSTALLER_ASSETS_DIR, 'moss-payload.7z');

  const uiOk = await buildInstallerGroupArchive({
    sevenZip,
    winUnpackedDir,
    archivePath: uiArchive,
    files: uiFiles,
    group: 'ui',
    threads,
    report: (pct, label) => report(pct * 0.4, label),
  });
  if (!uiOk) throw new BuildFailure('生成 moss-ui.7z 失败');
  const payloadOk = await buildInstallerGroupArchive({
    sevenZip,
    winUnpackedDir,
    archivePath: payloadArchive,
    files: payloadFiles,
    group: 'payload',
    threads,
    report: (pct, label) => report(40 + pct * 0.55, label),
  });
  if (!payloadOk) throw new BuildFailure('生成 moss-payload.7z 失败');

  for (const [archivePath, label] of [
    [uiArchive, 'moss-ui.7z'],
    [payloadArchive, 'moss-payload.7z'],
  ]) {
    const testResult = await spawnTask(sevenZip, ['t', '-bd', '-y', archivePath], { cwd: ROOT });
    if (testResult.code !== 0) {
      printTail(`7za test (${label})`, testResult);
      throw new BuildFailure(`${label} 校验失败`);
    }
  }

  await copyFile(sevenZip, join(INSTALLER_ASSETS_DIR, '7za.exe'));
  const sevenZipDir = dirname(sevenZip);
  for (const name of ['LICENSE.txt', 'COPYING']) {
    const licensePath = join(sevenZipDir, name);
    if (await pathExists(licensePath)) {
      await copyFile(licensePath, join(INSTALLER_ASSETS_DIR, '7za-license.txt'));
      break;
    }
  }
  await writeFile(
    join(INSTALLER_ASSETS_DIR, 'meta.json'),
    JSON.stringify(
      {
        version: INSTALLER_ASSETS_VERSION,
        ui: { files: uiFiles.length, bytes: uiBytes },
        payload: { files: payloadFiles.length, bytes: payloadBytes },
      },
      null,
      2,
    ),
    'utf8',
  );
  report(100, '打包：安装器归档就绪');
  log(
    `installer assets ready: ui=${uiFiles.length} files/${(uiBytes / 1024 / 1024).toFixed(1)}MB payload=${payloadFiles.length} files/${(payloadBytes / 1024 / 1024).toFixed(1)}MB`,
  );
  return true;
}

/**
 * 预生成 NSIS/portable 共用的 app 压缩包（保持 -mx=5 压缩率不变）。
 * electron-builder 的 archive() 在归档文件 mtime 新于 win-unpacked 时会跳过重复压缩；
 * 后续 --prepackaged 单次调用会复用该归档（electron-builder.yml 已对齐两目标 cacheKey）。
 */
async function prebuildAppArchive(winUnpackedDir, onProgress) {
  const sevenZip = await find7za();
  if (!sevenZip) return false;
  const appPkg = JSON.parse(
    await readFile(join(ROOT, 'build', 'gui', 'app', 'package.json'), 'utf8'),
  );
  const name = String(appPkg.name ?? '').replace(/[^A-Za-z0-9._-]/g, '-');
  const version = String(appPkg.version ?? '');
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
  const archivePath = join(RELEASE_DIR, `${name}-${version}-${arch}.nsis.7z`);
  const threads = Math.max(2, Math.min(os.cpus().length, APP_ARCHIVE_MMT));
  const started = Date.now();
  const report = (pct, label) => {
    if (onProgress) onProgress(pct, label);
  };
  const incrementalOk = await buildIncrementalAppArchive({
    sevenZip,
    winUnpackedDir,
    archivePath,
    threads,
    report,
  });
  if (incrementalOk) {
    log(
      `app archive assembled incrementally (-mx=${APP_ARCHIVE_COMPRESSION_LEVEL}, -mmt=${threads}) in ${((Date.now() - started) / 1000).toFixed(1)}s`,
    );
    return true;
  }
  log('WARNING: incremental archive failed, falling back to full archive compression');
  await rm(ARCHIVE_CACHE_DIR, { recursive: true, force: true }).catch(() => {});
  return buildFullAppArchive({ sevenZip, winUnpackedDir, archivePath, threads, report });
}

async function packageGui() {
  if (SKIP_PACKAGE) {
    log('Skipping GUI staging and packaging (--no-package)');
    return;
  }

  const guiStageHash = await computeGuiStageHash();
  const packageHash = await computePackagingHash(guiStageHash);
  const version = await readRootVersion();
  const expectedArtifacts = expectedReleaseArtifacts(version);
  if (
    !CLEAN_BUILD &&
    (await isTargetFresh(buildManifest, 'packaging', packageHash, expectedArtifacts))
  ) {
    log('GUI staging + electron-builder packaging skipped (inputs unchanged, artifacts present)');
    progress.finish('guiStage', 0);
    progress.begin('packaging');
    progress.finish('packaging', 0);
    progress.begin('releaseVerify');
    const verifyStart = Date.now();
    await verifyReleaseArtifacts();
    progress.finish('releaseVerify', Date.now() - verifyStart);
    return;
  }

  await stageGui(guiStageHash);

  if (!(await pathExists(ELECTRON_BUILDER_CLI))) {
    throw new BuildFailure(`electron-builder CLI not found: ${ELECTRON_BUILDER_CLI}`);
  }

  log('Cleaning release directory...');
  await rm(RELEASE_DIR, { recursive: true, force: true });

  progress.begin('packaging', '打包：准备应用目录');
  const packStart = Date.now();
  try {
    if (IS_WIN) {
      // 1) 先产出 win-unpacked（不压缩）
      const dirStart = Date.now();
      const dirKeywordParser = builderProgressParser((f) =>
        progress.setFraction('packaging', f * 0.2),
      );
      const dirResult = await runElectronBuilder(['--dir', '--publish', 'never'], {
        onLine: builderLineHandler(dirKeywordParser, 'dir'),
      });
      if (dirResult.code !== 0) {
        printTail('electron-builder --dir', dirResult);
        throw new BuildFailure(`electron-builder --dir failed (exit ${dirResult.code})`);
      }
      log(`electron-builder --dir done in ${((Date.now() - dirStart) / 1000).toFixed(2)}s`);
      progress.setFraction('packaging', 0.2);
      progress.setLabel('packaging', '打包：压缩应用归档（7z）');
      const winUnpacked = join(RELEASE_DIR, 'win-unpacked');
      // 2) 预生成共享 app 归档（增量分组缓存 + -mmt=8），让 electron-builder 跳过内置 7z 压缩
      const archiveStart = Date.now();
      const archiveOk = await prebuildAppArchive(winUnpacked, (pct, label) => {
        progress.setFraction('packaging', 0.2 + (pct / 100) * 0.25);
        if (label) progress.setLabel('packaging', label);
      });
      progress.setLabel('packaging', '打包：生成安装器拆包归档');
      await prebuildInstallerArchives(winUnpacked, (pct, label) => {
        progress.setFraction('packaging', 0.45 + (pct / 100) * 0.38);
        if (label) progress.setLabel('packaging', label);
      });
      progress.setFraction('packaging', 0.83);
      if (archiveOk) {
        log(
          `app archive step done in ${((Date.now() - archiveStart) / 1000).toFixed(2)}s (fallback reuses archive)`,
        );
        progress.setFraction('packaging', 0.84);
        progress.setLabel('packaging', '打包：准备安装包');
        const prepackStart = Date.now();
        progress.setFraction('packaging', 0.85);
        const prepackResult = await runElectronBuilder(
          ['--prepackaged', winUnpacked, '--win', 'nsis', 'portable', '--publish', 'never'],
          {
            onLine: builderLineHandler(prepackagedFallbackParser, 'targets'),
          },
        );
        if (prepackResult.code === 0) {
          log(
            `electron-builder --prepackaged done in ${((Date.now() - prepackStart) / 1000).toFixed(2)}s`,
          );
          progress.setFraction('packaging', 0.99);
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
  recordTarget(buildManifest, 'packaging', packageHash);
}

// ============================================================================
// 主流程
// ============================================================================
async function runCompileStage() {
  const tasks = [
    [
      'backend',
      async () => {
        const hash = await fingerprintPaths(ROOT, [
          'src',
          'package.json',
          'tsconfig.json',
          'scripts/build.mjs',
        ]);
        if (!CLEAN_BUILD && (await isTargetFresh(buildManifest, 'backend', hash, [BACKEND_OUT]))) {
          log('backend (bun) skipped (inputs unchanged)');
          return;
        }
        await buildBackend();
        recordTarget(buildManifest, 'backend', hash);
      },
    ],
    [
      'voice',
      async () => {
        const hash = await fingerprintPaths(ROOT, [
          'src/modules/voice',
          'src/core',
          'src/utils',
          'package.json',
          'scripts/build.mjs',
        ]);
        if (
          !CLEAN_BUILD &&
          (await isTargetFresh(buildManifest, 'voice', hash, [VOICE_WORKER_OUT]))
        ) {
          log('voice worker (bun) skipped (inputs unchanged)');
          return;
        }
        await buildVoiceWorker();
        recordTarget(buildManifest, 'voice', hash);
      },
    ],
    [
      'readWorker',
      async () => {
        const hash = await fingerprintPaths(ROOT, [
          'src/modules/tools/read',
          'src/modules/tools/types.ts',
          'src/core',
          'src/utils',
          'package.json',
          'scripts/build.mjs',
        ]);
        if (
          !CLEAN_BUILD &&
          (await isTargetFresh(buildManifest, 'readWorker', hash, [READ_WORKER_OUT]))
        ) {
          log('read worker (bun) skipped (inputs unchanged)');
          return;
        }
        await buildReadWorker();
        recordTarget(buildManifest, 'readWorker', hash);
      },
    ],
    [
      'grepWorker',
      async () => {
        const hash = await fingerprintPaths(ROOT, [
          'src/modules/tools/grep',
          'src/modules/tools/shared',
          'src/core',
          'src/utils',
          'package.json',
          'scripts/build.mjs',
        ]);
        if (
          !CLEAN_BUILD &&
          (await isTargetFresh(buildManifest, 'grepWorker', hash, [GREP_WORKER_OUT]))
        ) {
          log('grep worker (bun) skipped (inputs unchanged)');
          return;
        }
        await buildGrepWorker();
        recordTarget(buildManifest, 'grepWorker', hash);
      },
    ],
    [
      'cli',
      async () => {
        const hash = await fingerprintPaths(ROOT, [
          'src/core',
          'src/utils',
          'src/cli',
          'package.json',
          'scripts/build.mjs',
        ]);
        if (
          !CLEAN_BUILD &&
          (await isTargetFresh(buildManifest, 'cli', hash, [UI_ENV_OUT, CLI_REG_OUT]))
        ) {
          log('cli helpers (bun) skipped (inputs unchanged)');
          return;
        }
        await buildCliHelpers();
        recordTarget(buildManifest, 'cli', hash);
      },
    ],
    ['webui', buildFrontend],
    ['tui', buildTui],
    [
      'electron',
      async () => {
        const hash = await fingerprintPaths(
          ROOT,
          [
            'electron',
            'scripts/build-electron.mjs',
            'scripts/build-gui-icons.mjs',
            'UI/WebUI/public/MOSS.png',
          ],
          { exclude: ['assets'] },
        );
        const required = [
          resolve(ROOT, 'electron-dist', 'main.cjs'),
          resolve(ROOT, 'electron-dist', 'app-main.cjs'),
          resolve(ROOT, 'electron-dist', 'installer-ui-main.cjs'),
          resolve(ROOT, 'electron-dist', 'installer-ui-preload.cjs'),
          resolve(ROOT, 'electron-dist', 'preload.cjs'),
          resolve(ROOT, 'electron-dist', 'server-ui-preload.cjs'),
        ];
        if (!CLEAN_BUILD && (await isTargetFresh(buildManifest, 'electron', hash, required))) {
          log('electron (esbuild) skipped (inputs unchanged)');
          return;
        }
        await buildElectron();
        recordTarget(buildManifest, 'electron', hash);
      },
    ],
    [
      'serverUi',
      async () => {
        const hash = await fingerprintPaths(ROOT, [
          'UI/ServerUI/src',
          'UI/ServerUI/package.json',
          'UI/ServerUI/package-lock.json',
          'UI/ServerUI/vite.config.ts',
          'UI/ServerUI/tsconfig.json',
          'scripts/build-server-ui.mjs',
        ]);
        const required = [resolve(DIST, 'server-ui', 'index.html')];
        if (!CLEAN_BUILD && (await isTargetFresh(buildManifest, 'serverUi', hash, required))) {
          log('serverui (vite+tsc) skipped (inputs unchanged)');
          return;
        }
        await buildServerUi();
        recordTarget(buildManifest, 'serverUi', hash);
      },
    ],
    [
      'assets',
      async () => {
        const hash = await fingerprintPaths(ROOT, [
          'src/core',
          'src/utils',
          'src/types',
          'src/modules',
          'browser-extension',
          'agent',
          'scripts/build.mjs',
        ]);
        const required = [
          resolve(DIST, 'core', 'i18n.ts'),
          resolve(DIST, 'utils', 'fs.ts'),
          resolve(DIST, 'modules', 'tools', '_tools.json'),
          resolve(DIST, 'agent', 'prompt', 'main', 'system.md'),
        ];
        if (!CLEAN_BUILD && (await isTargetFresh(buildManifest, 'assets', hash, required))) {
          log('assets copy skipped (inputs unchanged)');
          return;
        }
        // 先复制源码树（含 dist/modules），再生成工具清单，避免与 cp 并发创建同名目录冲突
        await Promise.all([copyRuntimeSources(), copyBrowserExtension(), copyAgentPrompts()]);
        const toolCount = await generateToolConfigManifest();
        log(`Tool manifests written: ${toolCount} tools -> ${resolve(DIST, 'modules', 'tools')}`);
        recordTarget(buildManifest, 'assets', hash);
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
    buildManifest = CLEAN_BUILD ? { version: 1, targets: {} } : await loadBuildManifest(ROOT);
    progress.begin('clean');
    const cleanStart = Date.now();
    if (CLEAN_BUILD) {
      await cleanDist();
      await rm(RELEASE_DIR, { recursive: true, force: true });
    } else {
      await mkdir(DIST, { recursive: true });
    }
    progress.finish('clean', Date.now() - cleanStart);

    await runCompileStage();
    await saveBuildManifest(ROOT, buildManifest);

    progress.begin('verifyArtifacts');
    const verifyStart = Date.now();
    await verifyArtifacts();
    progress.finish('verifyArtifacts', Date.now() - verifyStart);

    await packageGui();
    await saveBuildManifest(ROOT, buildManifest);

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
